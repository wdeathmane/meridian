import CryptoKit
import Foundation

/// Meridian companion protocol v1 — Swift side.
/// Mirrors desktop/src/core/protocol.js; change both together.
///
/// Session keys: HKDF-SHA256(DH(cEph, sStatic) || DH(cEph, sEph), salt: cEph || sEph, info: "meridian/v1")
/// Frames:       AES-256-GCM, nonce = 4 zero bytes || 64-bit big-endian counter, strictly sequential.
enum MeridianProtocol {
    static let version = 1
    static let info = Data("meridian/v1".utf8)
}

extension Data {
    init?(base64URL string: String) {
        var s = string.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while s.count % 4 != 0 { s.append("=") }
        self.init(base64Encoded: s)
    }

    var base64URL: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

extension SharedSecret {
    var data: Data { withUnsafeBytes { Data($0) } }
}

struct Pairing: Codable, Equatable {
    var host: String
    var port: Int
    var serverPub: Data

    /// Parses `meridian://pair?h=<host>&p=<port>&k=<desktop key>&t=<one-time token>`.
    static func parse(_ url: URL) -> (pairing: Pairing, token: Data)? {
        guard url.scheme == "meridian",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard let host = value("h"), !host.isEmpty,
              let port = value("p").flatMap(Int.init),
              let key = value("k").flatMap(Data.init(base64URL:)), key.count == 32,
              let token = value("t").flatMap(Data.init(base64URL:)), token.count >= 16 else { return nil }
        return (Pairing(host: host, port: port, serverPub: key), token)
    }
}

enum ChannelError: Error {
    case badHandshake
    case replay
    case notConnected
}

/// One authenticated, encrypted WebSocket connection to the paired desktop.
final class SecureChannel {
    private let task: URLSessionWebSocketTask
    private var sendKey: SymmetricKey?
    private var recvKey: SymmetricKey?
    private var sendCounter: UInt64 = 0
    private var recvCounter: UInt64 = 0

    init(pairing: Pairing) {
        var components = URLComponents()
        components.scheme = "ws"
        components.host = pairing.host
        components.port = pairing.port
        task = URLSession(configuration: .ephemeral).webSocketTask(with: components.url!)
    }

    /// Performs the handshake. Returns the desktop's `welcome` message.
    func connect(pairing: Pairing,
                 identity: Curve25519.KeyAgreement.PrivateKey,
                 name: String,
                 pairToken: Data?) async throws -> [String: Any] {
        task.resume()
        let eph = Curve25519.KeyAgreement.PrivateKey()
        let cEph = eph.publicKey.rawRepresentation
        try await sendRaw(["t": "hello", "v": MeridianProtocol.version, "eph": cEph.base64URL])

        guard case .string(let text) = try await task.receive(),
              let hello = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let sEph = (hello["eph"] as? String).flatMap(Data.init(base64URL:)), sEph.count == 32
        else { throw ChannelError.badHandshake }

        let serverStatic = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: pairing.serverPub)
        let serverEph = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: sEph)

        let ikm = try eph.sharedSecretFromKeyAgreement(with: serverStatic).data
            + eph.sharedSecretFromKeyAgreement(with: serverEph).data
        let okm = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm),
                                         salt: cEph + sEph,
                                         info: MeridianProtocol.info,
                                         outputByteCount: 64)
        let bytes = okm.withUnsafeBytes { Data($0) }
        sendKey = SymmetricKey(data: bytes.prefix(32)) // client -> server
        recvKey = SymmetricKey(data: bytes.suffix(32)) // server -> client

        // Prove possession of our static key, bound to this handshake.
        let transcript = Data(SHA256.hash(data: MeridianProtocol.info + cEph + sEph + pairing.serverPub))
        let proofKey = SymmetricKey(data: try identity.sharedSecretFromKeyAgreement(with: serverEph).data)
        let proof = Data(HMAC<SHA256>.authenticationCode(for: transcript, using: proofKey))

        var auth: [String: Any] = [
            "t": "auth",
            "pub": identity.publicKey.rawRepresentation.base64URL,
            "proof": proof.base64URL,
            "name": name,
        ]
        if let pairToken { auth["pairToken"] = pairToken.base64URL }
        try await send(auth)

        let welcome = try await receive()
        guard welcome["t"] as? String == "welcome" else { throw ChannelError.badHandshake }
        return welcome
    }

    func send(_ object: [String: Any]) async throws {
        guard let sendKey else { throw ChannelError.notConnected }
        let plain = try JSONSerialization.data(withJSONObject: object)
        let box = try AES.GCM.seal(plain, using: sendKey, nonce: Self.nonce(sendCounter))
        try await sendRaw(["n": sendCounter, "c": (box.ciphertext + box.tag).base64URL])
        sendCounter += 1
    }

    func receive() async throws -> [String: Any] {
        guard let recvKey else { throw ChannelError.notConnected }
        guard case .string(let text) = try await task.receive(),
              let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let n = (frame["n"] as? NSNumber)?.uint64Value,
              let body = (frame["c"] as? String).flatMap(Data.init(base64URL:)), body.count >= 16
        else { throw ChannelError.badHandshake }
        guard n == recvCounter else { throw ChannelError.replay }
        let box = try AES.GCM.SealedBox(nonce: Self.nonce(n), ciphertext: body.dropLast(16), tag: body.suffix(16))
        let plain = try AES.GCM.open(box, using: recvKey)
        recvCounter += 1
        return (try JSONSerialization.jsonObject(with: plain) as? [String: Any]) ?? [:]
    }

    func close() {
        task.cancel(with: .normalClosure, reason: nil)
    }

    private func sendRaw(_ object: [String: Any]) async throws {
        let data = try JSONSerialization.data(withJSONObject: object)
        try await task.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private static func nonce(_ counter: UInt64) throws -> AES.GCM.Nonce {
        var bytes = Data(count: 4)
        withUnsafeBytes(of: counter.bigEndian) { bytes.append(contentsOf: $0) }
        return try AES.GCM.Nonce(data: bytes)
    }
}
