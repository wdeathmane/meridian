import CoreLocation
import CryptoKit
import Foundation
import Security
import UIKit

/// Keychain storage for the device identity key and the pairing record.
enum Vault {
    private static let service = "app.meridian.companion"

    static func read(_ account: String) -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
        ]
        var out: CFTypeRef?
        return SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }

    static func write(_ account: String, _ data: Data) {
        delete(account)
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            // Readable in the background after first unlock; never leaves this device.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        SecItemAdd(item as CFDictionary, nil)
    }

    static func delete(_ account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

struct WatchRule: Identifiable {
    let id = UUID()
    let text: String
}

@MainActor
final class AppModel: NSObject, ObservableObject, CLLocationManagerDelegate {
    enum Link: Equatable { case unpaired, connecting, connected, offline }

    @Published private(set) var link: Link = .unpaired
    @Published private(set) var desktopName: String?
    @Published private(set) var rules: [WatchRule] = []
    @Published private(set) var lastSent: Date?
    @Published private(set) var authorization: CLAuthorizationStatus = .notDetermined
    @Published var errorText: String?
    /// The user's own switch. Nothing is sent unless this is on.
    @Published var sharing = UserDefaults.standard.bool(forKey: "sharing") {
        didSet {
            UserDefaults.standard.set(sharing, forKey: "sharing")
            applySharing()
        }
    }

    private let manager = CLLocationManager()
    private var pairing: Pairing?
    private var channel: SecureChannel?
    private var loop: Task<Void, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        manager.distanceFilter = 25
        manager.pausesLocationUpdatesAutomatically = true
        manager.showsBackgroundLocationIndicator = true // always visible when sharing in the background
        authorization = manager.authorizationStatus
        if let data = Vault.read("pairing"), let saved = try? JSONDecoder().decode(Pairing.self, from: data) {
            pairing = saved
            link = .offline
            startLoop(pairToken: nil)
        }
    }

    private var identity: Curve25519.KeyAgreement.PrivateKey {
        if let raw = Vault.read("identity"), let key = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw) {
            return key
        }
        let key = Curve25519.KeyAgreement.PrivateKey()
        Vault.write("identity", key.rawRepresentation)
        return key
    }

    // MARK: Pairing

    /// Called when the user opens a `meridian://pair?...` link (e.g. by scanning the desktop's QR code).
    func handle(url: URL) {
        guard let (newPairing, token) = Pairing.parse(url) else {
            errorText = "That is not a valid Meridian pairing code."
            return
        }
        loop?.cancel()
        channel?.close()
        pairing = newPairing
        sharing = false // pairing never turns sharing on by itself
        startLoop(pairToken: token)
    }

    /// Withdraw consent: tells the desktop to delete everything about this device, then forgets it.
    func withdraw() {
        let current = channel
        loop?.cancel()
        Task {
            try? await current?.send(["t": "revoke"])
            current?.close()
        }
        forget()
    }

    private func forget() {
        Vault.delete("pairing")
        Vault.delete("identity")
        pairing = nil
        channel = nil
        desktopName = nil
        rules = []
        sharing = false
        link = .unpaired
    }

    // MARK: Connection

    private func startLoop(pairToken: Data?) {
        loop?.cancel()
        loop = Task { [weak self] in
            var token = pairToken
            var delay: UInt64 = 2
            while !Task.isCancelled {
                guard let self, let pairing = self.pairing else { return }
                self.link = .connecting
                let channel = SecureChannel(pairing: pairing)
                do {
                    let welcome = try await channel.connect(pairing: pairing,
                                                            identity: self.identity,
                                                            name: UIDevice.current.name,
                                                            pairToken: token)
                    if token != nil, let data = try? JSONEncoder().encode(pairing) {
                        Vault.write("pairing", data) // only persist a pairing the desktop accepted
                    }
                    token = nil
                    delay = 2
                    self.channel = channel
                    self.desktopName = welcome["desktop"] as? String
                    self.link = .connected
                    self.applySharing() // also tells the desktop whether sharing is on
                    while !Task.isCancelled {
                        let message = try await channel.receive()
                        if self.handle(message: message) { return }
                    }
                } catch {
                    channel.close()
                    if Task.isCancelled { return }
                    if token != nil {
                        // First contact failed: the code was wrong, used, or expired.
                        self.errorText = "Pairing failed. Create a new code on the desktop and try again."
                        self.forget()
                        return
                    }
                }
                self.channel = nil
                self.link = .offline
                try? await Task.sleep(nanoseconds: delay * 1_000_000_000)
                delay = min(delay * 2, 60)
            }
        }
    }

    /// Returns true when the connection is finished for good.
    private func handle(message: [String: Any]) -> Bool {
        switch message["t"] as? String {
        case "rules":
            let items = message["items"] as? [[String: Any]] ?? []
            rules = items.map { item in
                let zone = item["zone"] as? String ?? "a zone"
                let radius = (item["radiusM"] as? NSNumber)?.intValue ?? 0
                switch item["type"] as? String {
                case "enter": return WatchRule(text: "When you arrive at \(zone)")
                case "leave": return WatchRule(text: "When you leave \(zone)")
                case "beyond": return WatchRule(text: "When you are more than \(radius) m from \(zone)")
                case "near": return WatchRule(text: "When you come within \(radius) m of \(zone)")
                default: return WatchRule(text: "An alert about \(zone)")
                }
            }
            return false
        case "revoked":
            errorText = "The desktop removed this device. Sharing has stopped."
            forget()
            return true
        default:
            return false
        }
    }

    // MARK: Location

    func requestPermission() {
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse: manager.requestAlwaysAuthorization()
        default: break
        }
    }

    private func applySharing() {
        let allowed = authorization == .authorizedAlways || authorization == .authorizedWhenInUse
        if sharing && allowed && pairing != nil {
            manager.allowsBackgroundLocationUpdates = authorization == .authorizedAlways
            manager.startUpdatingLocation()
            manager.startMonitoringSignificantLocationChanges() // relaunches the app after it is suspended
        } else {
            manager.stopUpdatingLocation()
            manager.stopMonitoringSignificantLocationChanges()
        }
        if let channel {
            let enabled = sharing
            Task { try? await channel.send(["t": "sharing", "enabled": enabled]) }
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor in
            self.authorization = status
            self.applySharing()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0 else { return }
        Task { @MainActor in
            guard self.sharing, let channel = self.channel else { return }
            do {
                try await channel.send([
                    "t": "loc",
                    "lat": location.coordinate.latitude,
                    "lon": location.coordinate.longitude,
                    "acc": location.horizontalAccuracy,
                    "ts": Int(location.timestamp.timeIntervalSince1970 * 1000),
                ])
                self.lastSent = Date()
            } catch {
                // The receive loop notices the broken connection and reconnects.
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
