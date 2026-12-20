---
name: App Discovery and Installation
description: Find official apps, download verified installers and install them on Mills' hosted Windows or Android virtual device.
version: 1.0.0
status: runtime-verified by regression tests; live store and installer availability depends on the app publisher and target runner
---

# App Discovery and Installation

## Purpose
Solve app-download problems end to end instead of stopping at a search link or an opened web page.

## Activation
"Find this app", "download this app", "install Temu", "install on Android", "install on Windows", "why won't this app download".

## Required inputs
- App name.
- Target platform: Android or Windows. If not specified, search both.
- Exact edition/region only when it changes the result.

## Workflow
1. Call `app_finder` with `action=search`, app name and platform.
2. Identify the publisher and official app-store listing. Prefer Google Play, Microsoft Store, Apple App Store or the publisher's own download page.
3. For Windows, inspect Winget search output and use the exact package ID returned. If a publisher installer is preferable, use a direct HTTPS installer URL hosted on the publisher's own domain.
4. For Android, prefer Google Play. If a direct APK is necessary, confirm it is published by the app publisher and ends in .apk. Do not substitute third-party APK mirrors.
5. Call `app_finder` with `action=download`, the direct official URL and `publisher_domain` set to the publisher's registered domain. The download runs on the target worker, not on the controller's filesystem.
6. Inspect the download result, file type, size and checksum.
7. Call `app_finder` with `action=install` using the exact Winget package ID or returned device-local file path.
8. Verify package-manager output and installed-app inventory. If possible, launch the app and verify its first screen.
9. Report each state separately: found, downloaded, installed, launched, verified.

## Tool map
- `app_finder`: `search`, `download`, `install`.
- `device`: status, apps, launch, screenshot, open_url, network and installation verification.
- `browser`: inspect official store/publisher pages and handle interactive steps.
- `http`: inspect direct download response and status when needed.

## Platform notes
- Windows: Winget search/install is preferred. Direct EXE/MSI/MSIX/AppX downloads are supported when the publisher provides a direct installer URL.
- Android: the hosted worker uses a Google Play-enabled emulator image. Check `device` action `play_store_status` and use the Play Store listing first. A Google account sign-in may require the operator. Play Store pages are not APK files; use direct APK sideload only when the publisher provides it.
- iOS: Mills cannot sideload or remotely install iOS apps. It can find the official App Store listing and guide the operator through installation on the iPhone.

## Quality checks
- Do not call a page open a download.
- Do not call a downloaded file an installed app.
- Do not call an install successful without a package-manager success result.
- After installation, query installed apps or launch the app to verify.
- Never install an unknown mirror, an HTML page renamed .apk, or a file with the wrong extension.

## Failure and escalation
- If the URL is a store listing rather than a direct installer, return to the official publisher page or use the store UI.
- If Winget search returns several packages, compare publisher and package ID before installation.
- After one corrected retry, change approach; after three distinct failures, stop and report the exact blocker.
- Do not reinstall if the package is already installed; inspect current version first.

## Change log
- 1.0.0: Initial cross-platform app discovery and verified install workflow.
