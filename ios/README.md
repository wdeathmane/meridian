# Meridian companion (iOS)

A small SwiftUI app that sends the phone's location to a Meridian desktop it has been paired with, and only while its "Share my location" switch is on.

Two uses:

- **Your own phone:** pair it, then mark it "My own device" on the desktop's Sharing page. The desktop shows it as "You" on the map and Overview.
- **Someone else's phone:** they install it, scan your pairing code and switch sharing on. They can see every alert that exists about them and can stop at any time.

**Status: the source has never been compiled.** The first build (below) may fail and need fixes.

## What it does not do

- It does not change the phone's location. Location simulation is done from the desktop over USB.
- It cannot read Find My. Nothing can: Apple provides no way for another app to see the people in Find My.
- While the desktop is simulating a location on this phone, the app reports the *simulated* position, because that is what iOS gives every app.

## Getting it onto a phone from Windows

You cannot compile an iOS app on Windows, so the build runs on GitHub's Mac machines and you install the result.

### 1. Build the .ipa on GitHub

1. Put this project in a GitHub repository (private is fine) and push it.
2. On GitHub open **Actions → iOS companion (unsigned IPA) → Run workflow**.
3. When it finishes, download the **MeridianCompanion-unsigned-ipa** artifact and unzip it to get `MeridianCompanion-unsigned.ipa`.

GitHub's free plan includes Mac build minutes for private repositories, but they are counted at ten times the normal rate; a build takes a few minutes.

### 2. Sideload it

Use a sideloading tool that signs the app with your own Apple ID, for example Sideloadly (Windows) or AltStore/SideStore. You enter your Apple ID into that tool yourself.

With a free Apple ID:

- the app stops opening after **7 days** and must be re-installed (your pairing is kept if you install over the top),
- you can have at most three sideloaded apps at once,
- on the phone you must approve the developer once: **Settings › General › VPN & Device Management**, and Developer Mode must be on.

### 3. Pair

1. On the desktop: **Sharing → Companion sync on → Pair a device**.
2. On the phone: open Camera, scan the QR code, and open it in Meridian.
3. Switch on **Share my location** and allow location access ("Always" keeps it working in the background).

The phone and the desktop must be on the same Wi-Fi network.

## Building on a Mac instead

```bash
brew install xcodegen
cd ios && xcodegen
open MeridianCompanion.xcodeproj
```

Select your team under Signing & Capabilities and run on the device.
