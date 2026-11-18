# Feasibility and architecture

What each requested feature can really do on Apple platforms, what was built, and how the pieces fit.

Status legend: **Built + tested** (automated tests or the end-to-end smoke test cover it) ·
**Built, untested** (code exists, needs hardware or a Mac I did not have) · **Not built** · **Not possible**.

## 1. Feature-by-feature

### Location simulation

| Feature | Verdict | Notes |
|---|---|---|
| Pick coordinates on a map, save places | Built + tested | Leaflet + OpenStreetMap tiles. |
| Routes with configurable speed, back-and-forth looping | Built + tested | 1 Hz position updates along great-circle segments. |
| Pause, resume, live speed change, move while active | Built + tested | Distance-integrated, so pausing or changing speed never makes the position jump. |
| Place search | Built + tested | OpenStreetMap Nominatim, on explicit search only; can be switched off. Pasted coordinates never leave the machine. |
| Connection recovery | Built + tested with a fake device | A held position is re-sent every 15 s; a lost session shows as "Reconnecting", is retried, and is abandoned with a clear message after 90 s. |
| Repair after an unclean exit | Built, untested on hardware | The device being simulated is remembered; at next launch it is cleared as soon as it is seen. |
| Preview simulation (in-app only) | Built + tested | Affects nothing outside the app. |
| Device-level simulation on your own iPhone/iPad, driven from Windows | Built; bridge tested on one device (iPhone 16, iOS 26.7.1, USB, userspace tunnel) | Uses Apple's developer location-simulation service through `pymobiledevice3` — the same mechanism as Xcode's "Simulate Location". No device was attached while building, so only the no-device paths were exercised. |
| Same over Wi-Fi instead of USB | Built, untested, off by default | Uses RemotePairing over the local network when the device is not on USB. Other tools report it drops when the phone locks. Enable under Settings. |
| Simulation on macOS itself | Not possible | macOS has no system-wide location override; Xcode can only simulate for an app it is debugging. |
| An iOS app that changes the phone's own location | Not possible via App Store | Only developer services can do it. Sideloaded tools tunnel back into those same services. |

**Requirements Apple imposes for device-level simulation**

- Device unlocked, "Trust This Computer" accepted, **Developer Mode on** (iOS 16+).
- Apple's USB driver on Windows (the "Apple Devices" app or iTunes from the Microsoft Store).
- A developer disk image mounted on the device; the bridge downloads and mounts it on first use, and iOS drops it at every restart.
- **iOS 17+** only exposes developer services through a tunnel. The bridge first opens an in-process userspace tunnel over USB (no administrator rights); if that fails it falls back to an administrator-started `tunneld`.
- The override is **device-wide** and lasts until cleared or the device restarts. The app clears it on Stop and on quit.

### "Integrations" with Find My, Snap Map and other apps

There are none, and none are possible in a supported way:

- **Find My** has no public API for reading the locations of people who share with you, or for setting your own. The Find My network accessory programme is for hardware makers. The iCloud web endpoints are private, need the user's Apple ID credentials, and are against Apple's terms — not used.
- **Snapchat** exposes no location read/write API (Snap Kit does not cover Snap Map).

What actually happens: device-level simulation changes what iOS reports to *every* app, so apps on that device that share location will share the simulated one. The app states this at the point of use and requires confirmation. Consequences to be aware of: the people you share with see a false position; some apps detect simulated locations and their terms may prohibit them.

So the three categories the spec asks to keep distinct are, in the UI: **Preview** (purple), **Device-level** (amber), **Shared by a contact** (green).

### Location sharing and geofencing

| Feature | Verdict | Notes |
|---|---|---|
| Read existing Find My contacts' locations | Not possible | See above. Replaced by the consent-based companion. |
| Your own location | Built + tested (error path only on the dev PC) | From this computer via the Windows location service (opt-in, in memory only), or from your own phone running the companion and marked "My own device". The phone's real GPS cannot be read over the developer connection. |
| Sideloadable phone app | Build pipeline written, not run | GitHub Actions builds an unsigned .ipa on a hosted Mac; a sideloading tool signs it with the user's Apple ID. Free IDs expire after 7 days. |
| Contacts on the map | Built + tested | Only contacts who paired the companion and switched sharing on. |
| Zones (Home/School/Work/custom) | Built + tested | |
| Arrive / leave alerts | Built + tested | Edge-triggered with hysteresis so GPS jitter at a boundary does not spam. |
| Distance-beyond-radius and proximity alerts | Built + tested | |
| Per-contact mute, quiet hours | Built + tested | Suppressed alerts are still logged. |
| Desktop notifications | Built | Native OS notifications; not asserted by tests. |
| Real-time updates | Partly | iOS decides background delivery: frequent while moving, sparse when still, possibly none after the user force-quits the app. |
| Alerts when away from the home network | Not built | Sync is LAN-only. Needs a relay (section 3). |
| Push notifications to phones | Not built | Needs APNs, a server, and a paid Apple Developer account. |

### Windows ↔ Apple connectivity

| Feature | Verdict | Notes |
|---|---|---|
| USB device detection, trust/pairing flow, status | Built, untested on hardware | Via Apple's usbmux service. |
| Encrypted companion channel on the local network | Built + tested | Protocol below; tests cover pairing, replay, tampering, wrong-key and unpaired-device rejection. |
| iOS companion app | Built, untested | SwiftUI source in `ios/`. Needs a Mac with Xcode to build; it was never compiled. |
| macOS desktop app | Untested | The Electron app and Python bridge are cross-platform in principle. |

### Privacy and security

| Feature | Verdict | Notes |
|---|---|---|
| Explicit consent | Built + tested | A contact exists only after *their* device presents a one-time code. Pairing alone shares nothing; sharing is a switch on their device. |
| Transparency to the contact | Built + tested | The companion is sent the list of alerts that concern it. iOS shows its own background-location indicator. |
| Withdrawal | Built + tested | Either side can end it; the desktop deletes that contact's location and alerts. |
| Encryption at rest | Built + tested | Whole store encrypted with the OS user's key (DPAPI / Keychain). |
| End-to-end encryption | Built + tested | Only the two paired devices hold keys; there is no server. |
| Activity log | Built + tested | Simulation, consent, alerts and errors; local only. |

## 2. Technology choices

| Layer | Choice | Why |
|---|---|---|
| Desktop UI | Electron, plain JS modules, Leaflet | One codebase for Windows and macOS. .NET (WinUI/WPF) would be Windows-only and no .NET SDK was installed here. Tauri is lighter but needs a Rust toolchain. |
| Device access | Python sidecar using `pymobiledevice3` | The maintained open implementation of Apple's device protocols, including the iOS 17+ tunnel. Reimplementing it in JS/C# is not realistic. |
| iOS | Swift / SwiftUI, Core Location, CryptoKit | Background location and Keychain need native code. |
| Sync | WebSocket on the LAN, X25519 + HKDF + AES-256-GCM | Available natively in both Node and CryptoKit; no third-party crypto. |
| Storage | Single encrypted JSON document | Local-first; small data; atomic writes. |

## 3. Architecture

```
┌──────────────── Windows / macOS ────────────────┐        ┌──── iPhone (your own) ────┐
│ Electron renderer  (map, dashboards)            │        │ iOS developer services    │
│        │ IPC (allow-listed, sandboxed)          │  USB   │  location simulation      │
│ Electron main                                   │◄──────►│                           │
│  ├─ Store        encrypted JSON                 │        └───────────────────────────┘
│  ├─ Simulation   static / route engine ──► Python bridge (pymobiledevice3)
│  ├─ RuleEngine   zones, alerts, quiet hours     │        ┌── iPhone (a contact's) ───┐
│  └─ SyncServer   WebSocket, LAN only ◄──────────┼───────►│ Meridian companion        │
└─────────────────────────────────────────────────┘  E2EE  │  Core Location → channel  │
                                                           └───────────────────────────┘
```

- `desktop/src/core` — pure logic (geodesy, routes, rules, protocol crypto). No I/O; unit-tested.
- `desktop/src/main` — one module per concern: `store` (encrypted persistence), `bridge` (device process), `deviceMonitor` (auto-detection), `simulation` (engine), `syncServer`, `geocoder`, `logger` (diagnostics), `validate`, `ipc` (renderer API), `main` (wiring).
- `desktop/src/renderer` — UI as ES modules: `controller` (shared state and actions), `starfield` (WebGL), `dom` (helpers, icons), and one file per view. Sandboxed, context-isolated, strict CSP; remote text is never rendered as HTML. CSS is split into tokens, components and views.
- `bridge/` — JSON-lines process wrapping device services.
- `ios/` — companion app.

### Companion protocol v1

1. Desktop shows a QR code: `meridian://pair?h=<ip>&p=<port>&k=<desktop public key>&t=<one-time token>` (5-minute, single-use).
2. Each connection: both sides exchange fresh X25519 ephemeral keys. Session keys =
   HKDF-SHA256(DH(cEph, sStatic) ‖ DH(cEph, sEph)). Only the holder of the desktop key from the QR code can derive them, which authenticates the desktop.
3. The companion proves its identity with an HMAC over the handshake transcript keyed by DH(cStatic, sEph), and on first contact presents the token.
4. All later frames are AES-256-GCM with strictly sequential counters (replay-proof). Fresh ephemerals give forward secrecy for past sessions.

Known limits: the pairing QR is a bearer secret for five minutes — show it only to the person pairing. A stolen desktop key file is protected only by the OS user account.

### Extending it

- **Off-network sync:** the protocol is already end-to-end, so a dumb store-and-forward relay can carry the same frames without being able to read them. This is the "optional cloud sync" in the spec; not built.
- **GPX import/export, a movement joystick, routing along roads:** all fit behind the existing bridge commands and UI.
- **Profile sync to a phone:** the companion app is the *other person's* sharing app, so profiles are not sent to it. An on-phone controller would be a separate app (section 4).

## 4. Reference projects studied

All eight use the same underlying capability: Apple's developer location-simulation service (DVT `LocationSimulation`, or `com.apple.dt.simulatelocation` before iOS 17). None changes location any other way. They differ in *where the controller runs* and *how it reaches that service*.

| Project | Runs on | Reaches the service via | iOS | Licence | What was taken from it |
|---|---|---|---|---|---|
| [StealthMap](https://github.com/Jaime-Barrera/StealthMap) | Windows (Python, PySide6) | `pymobiledevice3` userspace tunnel over USB, no admin | 16+ | GPL-3.0 | The no-administrator tunnel; a persistent worker process speaking JSON. |
| [fake-location-cli](https://github.com/DavidDengHui/fake-location-cli) | Windows (PowerShell + Python) | `pymobiledevice3` userspace tunnel; RemotePairing for Wi-Fi | 17+ | GPL-3.0 | Re-applying the position every 15 s and rebuilding a dropped tunnel; Wi-Fi caveats. |
| [vanish](https://github.com/praveetgupta/vanish) | macOS (SwiftUI + Python engine) | `pymobiledevice3`, four pathways tried in order | 14+ | MIT | Trying pathways in order; clearing a leftover simulation at startup. |
| [changemylocation](https://github.com/meekwilliam/changemylocation) | macOS (Swift), Windows (Tauri) | Rust `idevice` library | 17+ | MIT | Confirmation that the location persists after unplugging, hence the explicit restore and warnings. |
| [WaypointApp](https://github.com/raph559/WaypointApp) | iPhone itself | `idevice` + LocalDevVPN loopback | 17.4+ | see repo | Heartbeat with a watchdog; plain wording that apps can detect simulation. |
| [roam-control](https://github.com/jayohide/roam-control) | iPhone itself | `idevice` + LocalDevVPN loopback | 27+ | MIT | Pause/resume of routes; recovery after an interrupted session. |
| [WrapPin](https://github.com/suversal/WrapPin) | iPhone itself | `idevice` + LocalDevVPN (or other VPN apps) | 18+ | PolyForm Noncommercial | The list of signals apps use besides GPS (IP, Wi-Fi, cell, cache). Its licence forbids commercial reuse. |
| [LocalDevVPN](https://github.com/jkcoxson/LocalDevVPN) | iPhone itself | It *is* the loopback VPN | 14+ | see repo | Understanding only (below). |

These summaries come from each project's README, not from running them. No source code was copied from any of them. Meridian depends on `pymobiledevice3` (GPL-3.0) as a separate process started by the app; anyone distributing Meridian must meet that licence's terms for the bridge.

### What LocalDevVPN actually does

It is a local VPN (an iOS Network Extension tunnel) that runs **on the iPhone** and creates a virtual interface pointing back at the phone itself (WrapPin documents the device channel as `10.7.0.1`). Its only job is to let an app *on the phone* open a network connection to the phone's own developer services. Three separate things are involved, and they are often conflated:

1. **The VPN** carries packets between an on-device app and the device's own RemotePairing/developer endpoint. It changes no location and no public IP.
2. **The pairing record** (RPPairing) proves the app is an authorised developer host for that phone. It is generated with a computer once (on-device from iOS 27, per those projects).
3. **The developer service** is what actually overrides the location, exactly as when Xcode or Meridian does it over USB.

Consequences for this project:

- A Windows controller does not need LocalDevVPN: the USB cable (or RemotePairing on the LAN) already gives it a path to the same service.
- An on-phone controller would have to be a sideloaded iOS app built with Xcode, bundling a Rust device library, with LocalDevVPN installed alongside. That is a different product from the desktop app and cannot be built or tested from Windows. It was not attempted; the projects above already do it.

### Compatibility with other apps (documented, not assumed)

Not verified on a device from this machine. What the reference projects consistently report: the override is system-wide, so Find My, Snap Map, Maps and others receive it; some apps additionally check IP address, Wi-Fi, cell towers, account region or cached history and may ignore or flag a simulated location; it does not change carrier, eSIM or Apple Watch region eligibility; many services prohibit it in their terms.
