import CoreLocation
import SwiftUI

@main
struct MeridianCompanionApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
                .onOpenURL { model.handle(url: $0) }
        }
    }
}

struct ContentView: View {
    @EnvironmentObject private var model: AppModel
    @State private var pastedLink = ""
    @State private var confirmWithdraw = false

    private let charcoal = Color(red: 0.07, green: 0.07, blue: 0.08)
    private let accent = Color(red: 0.55, green: 0.61, blue: 1.0)

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if model.link == .unpaired { unpaired } else { paired }
                }
                .padding(20)
            }
            .background(Color.black.ignoresSafeArea())
            .navigationTitle("Meridian")
            .alert("Meridian", isPresented: Binding(get: { model.errorText != nil }, set: { if !$0 { model.errorText = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(model.errorText ?? "")
            }
        }
        .tint(accent)
    }

    // MARK: Not paired yet

    private var unpaired: some View {
        Group {
            card {
                Text("Share your location with someone you trust")
                    .font(.headline)
                Text("Scan the pairing code shown in their Meridian desktop app with the Camera app. You choose when sharing is on, you can see every alert that exists about you, and you can stop at any time.")
                    .foregroundStyle(.secondary)
            }
            card {
                Text("Or paste a pairing link").font(.subheadline.weight(.semibold))
                TextField("meridian://pair?…", text: $pastedLink)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                Button("Pair") {
                    if let url = URL(string: pastedLink.trimmingCharacters(in: .whitespacesAndNewlines)) {
                        model.handle(url: url)
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(pastedLink.isEmpty)
            }
        }
    }

    // MARK: Paired

    private var paired: some View {
        Group {
            card {
                HStack {
                    Circle().fill(model.link == .connected ? Color.green : Color.gray).frame(width: 9, height: 9)
                    Text(statusText).font(.subheadline)
                }
                Toggle("Share my location", isOn: $model.sharing)
                    .font(.headline)
                Text(model.sharing
                     ? "Your location is sent to \(model.desktopName ?? "the paired desktop") while this is on."
                     : "Nothing is being sent.")
                    .foregroundStyle(.secondary)
                if let sent = model.lastSent, model.sharing {
                    Text("Last sent \(sent.formatted(date: .omitted, time: .standard))")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }

            if model.sharing { permissionCard }

            card {
                Text("Alerts about you").font(.subheadline.weight(.semibold))
                if model.rules.isEmpty {
                    Text("None. The desktop has no alerts that involve you.").foregroundStyle(.secondary)
                } else {
                    ForEach(model.rules) { rule in
                        Label(rule.text, systemImage: "bell").font(.callout)
                    }
                }
            }

            Button(role: .destructive) { confirmWithdraw = true } label: {
                Text("Stop and unpair").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .confirmationDialog("Stop sharing and delete your data from the desktop?", isPresented: $confirmWithdraw, titleVisibility: .visible) {
                Button("Stop and unpair", role: .destructive) { model.withdraw() }
            }
        }
    }

    @ViewBuilder private var permissionCard: some View {
        switch model.authorization {
        case .notDetermined:
            card {
                Text("Location permission is needed to share.").foregroundStyle(.secondary)
                Button("Allow location access") { model.requestPermission() }.buttonStyle(.borderedProminent)
            }
        case .authorizedWhenInUse:
            card {
                Text("Sharing currently works only while this app is open. Allow “Always” to keep sharing in the background; iOS shows an indicator whenever that happens.")
                    .foregroundStyle(.secondary)
                Button("Allow in the background") { model.requestPermission() }.buttonStyle(.bordered)
            }
        case .denied, .restricted:
            card {
                Text("Location access is off for Meridian. Turn it on in Settings to share.").foregroundStyle(.secondary)
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .buttonStyle(.bordered)
            }
        default:
            EmptyView()
        }
    }

    private var statusText: String {
        switch model.link {
        case .connected: return "Connected to \(model.desktopName ?? "desktop")"
        case .connecting: return "Connecting…"
        case .offline: return "Desktop not reachable — will retry"
        case .unpaired: return "Not paired"
        }
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10, content: content)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(charcoal, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.white.opacity(0.08)))
    }
}
