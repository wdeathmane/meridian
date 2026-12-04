# Meridian

Location profiles, authorised device location simulation, and consent-based location sharing with geofenced alerts.

- `desktop/` — Windows/macOS desktop app (Electron)
- `bridge/` — Python process that talks to an iPhone/iPad over Apple's developer services
- `ios/` — SwiftUI companion app for people who choose to share their location with you
- `docs/FEASIBILITY.md` — what is and is not possible on Apple platforms, and the architecture

![Meridian map view, simulating a route along the Thames](docs/screenshots/map.png)

| Overview | Devices |
|---|---|
| ![Overview](docs/screenshots/overview.png) | ![Devices](docs/screenshots/devices.png) |

## What works today

| Area | State |
|---|---|
| Overview, Map, Profiles, Devices, Sharing and Settings views; WebGL starfield with automatic quality scaling | Working, checked in the end-to-end run |
| Saved places, routes, zones, place search, alert rules, quiet hours, activity log, encrypted storage | Working, covered by tests |
| Preview simulation: static, routes, pause/resume, live speed | Working, covered by tests |
| Device auto-detection, readiness chain, connection recovery, repair after an unclean exit | Implemented; logic tested with a fake device, **not against a real one** |
| Companion pairing, encrypted sync, contact locations, alerts, consent withdrawal | Working on the desktop side, covered by tests using a reference client |
| Device-level simulation on a real iPhone | Bridge tested on an iPhone 16, iOS 26.7.1, over USB: detect, set, move and clear all acknowledged by the device, no administrator rights. Not yet driven from the app UI on a device, and the result was not checked on the phone's screen. Other iOS versions and Wi-Fi untested. |
| Device-level simulation driven from the app UI (`tools/device-check.js`) | Passed on the same iPhone: confirmation dialog, hold, route, pause, resume, stop and restore. One earlier run failed at the pause step for a reason not yet identified. |
| Your own location (this computer, via Windows location) | Working; shows a clear reason when Windows location is off. No fix was obtained on the development PC because its Geolocation Service is disabled. |
| A paired phone marked as "My own device" | Working, covered by the end-to-end run with a stand-in phone |
| iOS companion app | Source written, **never compiled**. A GitHub Actions workflow builds an unsigned .ipa for sideloading; see `ios/README.md`. The workflow has not been run. |

## Requirements

- Node.js 20 or later
- Python 3.10 or later (for the device bridge)
- For a real iPhone/iPad: Apple's **Apple Devices** app (or iTunes) from the Microsoft Store, which installs the USB driver

## Install

```bash
cd desktop
npm install
```

Device bridge (only needed for device-level simulation):

```powershell
python -m venv bridge\.venv
bridge\.venv\Scripts\python -m pip install -r bridge\requirements.txt
```

On macOS use `bridge/.venv/bin/python` instead.

## Run

```bash
cd desktop
npm start
```

## Using device-level simulation

1. Connect the iPhone by USB and unlock it.
2. On the phone: **Settings › Privacy & Security › Developer Mode** → on (the phone restarts).
3. In Meridian open **Devices** (the phone appears within a few seconds), press **Trust this computer** and accept on the phone.
4. Press **Use as simulation target**, place the pin on the map, **Simulate at pin**.
5. Press **Stop** to return the phone to real GPS. Restarting the phone also clears it.

While it is active, every app on that phone sees the simulated location, including apps that share your location with other people. iOS 17 and later go through a developer tunnel that Meridian opens over USB; if that fails, **Start fallback tunnel service** on the Devices page starts an administrator one.

## Using location sharing

1. **Sharing** → turn on **Companion sync** (Windows may ask to allow it through the firewall; private networks only is enough).
2. **Pair a device** → the other person scans the QR code with their iPhone camera, which opens the companion app.
3. They switch on **Share my location**. They appear on your map.
4. Create zones on the Map (**Zones** tab), then alerts on the **Sharing** page.

Both devices must be on the same local network.

### Trying it without an iPhone

A reference companion that speaks the real protocol:

```bash
cd desktop
node tools/companion-sim.js "<pairing link from the Pair dialog>" "Test phone" 51.5007 -0.1246
```

It walks an 800 m circle around the given point, so an "arrives at" rule on a zone it crosses will fire.

## Seeing your own location

- **This computer:** on the Map press **Show my location**. It uses the Windows location service, so Location services must be on in Windows Settings › Privacy & security › Location. The position is kept in memory only.
- **Your phone:** install the companion app, pair it, and switch on **My own device** for it on the Sharing page.

People in Apple's Find My cannot be shown: Apple provides no interface for other apps to read them. People appear in Meridian only by pairing the companion app.

## The phone app

Building and sideloading the iOS companion from Windows is described in `ios/README.md`.

## Tests

```bash
cd desktop
npm test
```

23 tests: geodesy, route timing, rule engine, quiet hours, protocol crypto, sync-server integration (pairing, single-use tokens, unpaired and wrong-key rejection, input validation), and the simulation engine (pause/resume, live speed, keepalive, lost-session recovery, failure reporting, target switching).

End-to-end check of the real app (boots it against a temporary data folder, drives the UI, exercises pause/resume/speed, place search, pairing and alerts, checks frame rate and the minimum window size, and saves a screenshot of every view):

```bash
cd desktop
npx electron tools/smoke.js ./smoke-output
```

## Keyboard

`Ctrl+1` to `Ctrl+6` switch between Overview, Map, Profiles, Devices, Sharing and Settings. Every control is reachable with Tab.

## Third-party components

| Component | Licence | Used for |
|---|---|---|
| Electron | MIT | Desktop shell |
| Leaflet | BSD-2-Clause | Map |
| ws | MIT | Companion WebSocket server |
| qrcode | MIT | Pairing QR code |
| pymobiledevice3 | GPL-3.0 | Device bridge (separate process) |
| OpenStreetMap tiles and Nominatim | ODbL data; usage policies apply | Map images and place search |

## Data

Everything is stored in one encrypted file in the app's user-data folder (`%APPDATA%\Meridian\meridian.dat` on Windows). Nothing is uploaded. Map tiles are fetched from OpenStreetMap, which therefore sees which map areas you view; place search sends the text you search for to OpenStreetMap Nominatim and can be turned off in Settings. An optional diagnostic log (off by default) holds technical events only, never locations or names.

## License

[MIT](LICENSE). The device bridge depends on pymobiledevice3 (GPL-3.0) and runs as a separate process.
