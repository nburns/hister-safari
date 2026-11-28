# Hister Safari extension (unofficial)

> **This is an unofficial Safari port of the [Hister](https://github.com/asciimoo/hister) browser extension.** It is not affiliated with or endorsed by the upstream Hister project. The upstream maintainer has declined to include Safari support in-tree (see [issue #49](https://github.com/asciimoo/hister/issues/49)); this repository exists to make a signed, notarized Safari build available anyway.

[Hister](https://github.com/asciimoo/hister) is a self-hosted personal search engine that indexes the full contents of pages you visit (and PDFs you open) so you can search them later. The browser extension is what sends visited pages to your Hister server; this repo packages that extension for Safari on macOS.

The wrapper adds no telemetry and makes no network calls beyond what upstream Hister does.

## What this repo contains

- `vendor/hister/` — the upstream Hister source, pinned to a specific commit as a git submodule.
- `patches/` — Safari-only overrides applied to the upstream extension bundle at build time (manifest tweaks, a small background-script shim).
- `Safari/` — host app + Safari Web Extension target sources. The `Hister.xcodeproj` is generated on demand from `Safari/project.yml` by [XcodeGen](https://github.com/yonki/XcodeGen) and is not checked in.
- `scripts/` — build and notarization pipeline.
- `.github/workflows/release.yml` — CI that produces a signed DMG on tagged releases.

Upstream source is never modified; the wrapper only patches the produced `dist/` bundle.

## Install (end users)

Requires macOS 15 (Sequoia) or later, and a running [Hister server](https://github.com/asciimoo/hister) you can reach from your Mac.

Once a release is published:

1. Download `Hister-<version>.dmg` from the [Releases](https://github.com/nburns/hister-safari/releases) page.
2. Open the DMG and drag `Hister.app` to `/Applications`.
3. Launch `Hister.app` once. It will prompt you to open Safari's extension preferences.
4. In Safari → Settings → Extensions, enable **Hister**.
5. Click the Hister toolbar icon and enter the URL of your Hister server.

Because the app is signed with an Apple Developer ID and notarized, there is no need to enable "Allow unsigned extensions" and the extension stays enabled across Safari restarts.

The toolbar popup, skip rules, PDF indexing, access-token auth, and indexed-badge behaviour are the same code as the Chrome and Firefox extensions. Safari-only differences:

- Toolbar icons are pre-rendered PNGs (Safari's service worker cannot use `OffscreenCanvas`).
- Keyboard shortcuts are **not** applied from `suggested_key`. Assign them in Safari → Settings → Extensions if you want them.
- The popup talks to your Hister server with a `safari-web-extension://` origin. Current Hister already allows that origin for CSRF. Token-auth from the popup also needs the server to answer CORS preflight (`OPTIONS`). Background indexing of pages works against stock Hister.
- The background runs as a **nonpersistent extension page**, supported by Safari
  under Manifest V3. Both event pages and workers have produced authenticated iOS
  uploads rejected with `CSRF token mismatch`; changing background type alone was
  not sufficient.
- After that specific rejection, HTTPS HTML uploads with a saved access token
  can retry once through the native extension handler using `nativeMessaging`.
  The handler sends the same document to the configured server's `/api/add` with
  Hister's existing `Origin: hister://` native-client convention and token auth.
  Browser cookies and ambient native credentials are not used; redirects are
  blocked. No server protection is disabled. Webpages/content scripts cannot call
  the native handler directly. The fallback is limited to 8 MiB HTML request
   bodies, not PDFs or other API actions. Manual and automatic HTML indexing have
   been confirmed on a personal iPhone using a Tailscale-hosted server.

#### Troubleshoot an indexing error

Expand **Safari diagnostics** at the bottom of the extension popup after saving
settings and reproducing the failure. It shows the last settings check and upload:
HTTP status, whether the request code supplied an access-token header, and (when observed) the
server's authentication/write flags or a CSRF mismatch. Upstream's popup calls
every upload HTTP 403 "Unauthorized", even when the actual cause is CSRF.
Diagnostics v3 identifies the request environment and transport: new uploads
should show `Environment: event page`, and a successful fallback shows
`Transport: native` with HTTP 201 (initial browser response: HTTP 403).
If IPC or native networking fails, the panel shows a sanitized error code such as
`native-unavailable` or `network-error`; raw messages are never saved.
After switching background type, rebuild/run the app
and restart Safari (or toggle the extension off/on) so the old worker is unloaded.
Do not delete the app or change its bundle identifier.

Diagnostics observe existing extension requests only; they make no extra network
calls. Only a small status summary is saved locally, never tokens, cookies, URLs,
page contents, or raw server responses. Check the timestamp: this is the last
observed result, not necessarily the current page. A successful settings check
does not by itself prove a background upload will succeed. No observed upload
means there is not yet a captured upload result in this build; content-script or
messaging failures remain possible.
The token flag describes the request options, not proof that a browser or proxy
delivered that header to the server.

Native request validation tests (no phone or server required):

```bash
swiftc -swift-version 5 -parse-as-library \
  "Safari/Hister Extension/SafariWebExtensionHandler.swift" \
  scripts/native-upload-tests.swift -o build/native-upload-tests
build/native-upload-tests
```

### Uninstall

Quit Safari, drag `Hister.app` from `/Applications` to the Trash, then reopen Safari. Any extension settings stored in Safari are removed with the containing app.

## Build (developers)

Requires: macOS with Xcode 15+, plus the tools in `Brewfile` (Node.js, XcodeGen). An Apple Developer account is needed for signed builds.

```bash
git clone --recurse-submodules https://github.com/nburns/hister-safari.git
cd hister-safari
brew bundle                   # installs xcodegen + node
node --test scripts/patch-manifest.test.mjs
scripts/build.sh              # unsigned local build (CODE_SIGN_IDENTITY=- by default)
```

Unsigned local builds require Safari's Develop menu → **Allow Unsigned Extensions** after each Safari restart.

`scripts/build.sh` regenerates `Safari/Hister.xcodeproj` from `Safari/project.yml` on every run, so if you need to open Xcode directly, run `xcodegen generate` inside `Safari/` first (or just run the build script once).

Edit target/build settings by modifying `Safari/project.yml` — never by editing the generated `.xcodeproj`, since your changes will be wiped on the next generate. See [AGENTS.md](AGENTS.md) for the full contributor guide.

For a signed build, export your signing credentials and re-run `scripts/build.sh`; see `.github/workflows/release.yml` for the exact environment variables.

## iOS / iPadOS personal proof of concept

Experimental, local-development build for iOS/iPadOS 17 or later. It reuses the
same extension bundle and settings popup as macOS, including **Server URL**,
**Access Token**, and **Save**. No token is embedded in the app. Enter it in the
Safari extension popup; it is saved using upstream's `chrome.storage.local`,
separately from desktop settings. The containing iOS app only shows setup
instructions. This is not an App Store or TestFlight release.

Manual and automatic HTML indexing have been verified on one personal iPhone.
One transient Safari black-screen/hang recovered without a code change; its cause
is unexplained. Long-term stability, weekly renewal, PDFs, and uploads while
Safari is suspended remain unverified. If Safari hangs, disable Hister in Safari's
extension settings; do not clear browser data as a troubleshooting shortcut.

### Prepare and install

Requires a Mac with full Xcode and the iOS SDK, Node.js, XcodeGen (`brew bundle`),
an Apple Account, and an iPhone/iPad. A paid developer membership is not required
for Personal Team development signing; no App Groups or other paid capabilities
are requested by these targets.

```bash
git submodule update --init --recursive
scripts/build-ios.sh
cp Safari/Local.xcconfig.example Safari/Local.xcconfig
```

Only copy the example on first setup. Edit `Safari/Local.xcconfig`:

```xcconfig
DEVELOPMENT_TEAM = YOURTEAMID
HISTER_IOS_BUNDLE_IDENTIFIER = com.yourname.hister.ios
```

Find your Personal Team ID in Xcode's account/team details after signing in under
Xcode → Settings → Accounts. Choose your own unique bundle identifier. The iOS
extension automatically uses the same identifier with `.Extension` appended.
`Local.xcconfig` is ignored by git and survives project regeneration. Never store
your Hister token in that file.

1. Open `Safari/Hister.xcodeproj` and select the **Hister iOS** scheme.
2. Connect/select your iPhone or iPad. Allow Xcode's automatic signing to create
   development profiles for both **Hister iOS** and **Hister iOS Extension**.
3. Enable Developer Mode on the device if prompted, then Run. If iOS asks you to
   trust your developer identity, follow its instructions under Settings →
   General → VPN & Device Management.
4. Enable Hister in Settings → Apps → Safari → Extensions. On iOS 17, Safari is
   directly under Settings. Grant access to the sites you want indexed; for
   automatic capture across sites, allow All Websites. This grants access to page
   contents, which Hister sends to your configured server. Keep private browsing
   access disabled unless you intentionally want it indexed.
5. In Safari, open the page menu → Hister → settings gear. Enter the server URL
   and access token, then tap **Save**, just as on desktop.

For a Tailscale-hosted server, keep Tailscale connected and first verify the URL
loads in Safari on the phone. Use the full HTTPS URL, including any `/hister/`
subpath and a trailing slash—not `127.0.0.1`, which points at the phone. The
reverse proxy must route paths such as `/hister/api/config` and
`/hister/api/add`. Popup token authentication may need the same CORS preflight
support described in the macOS install notes above.
An `OPTIONS` response with status 200 but without the required
`Access-Control-Allow-*` headers is not a successful CORS preflight.

### First test and weekly renewal

- Reload a normal HTML page after granting permission. Open Hister and tap
  **Index this page now**. Confirm it appears in your server's search results.
- Close/reopen the popup and check settings persist; then test automatic indexing
  on a newly opened page. Test tab switches and Safari restarts on a real device.
- Free Personal Team provisioning expires after **7 days**. Reconnect the phone
  and Run the same scheme from Xcode to renew. Keep the same team and bundle
  identifiers and install over the existing app; do not delete it first. This
  avoids intentionally clearing extension storage, though persistence across
  renewal still needs on-device verification.
- PDF indexing, suspended-tab capture, and uploads after backgrounding Safari
  are not yet verified. There is no new offline upload queue or historical Safari
  history import. A successful build alone does not prove capture works on iOS.

Optional unsigned compile and bundle-layout checks (do not install an app):

```bash
scripts/build-ios.sh device
scripts/build-ios.sh simulator
```

Both reuse `scripts/build.sh` with `SKIP_XCODE=1` to stage resources and regenerate
the project from `Safari/project.yml`. The iOS development version defaults to
`0.1.0`, rather than the macOS script's four-component timestamp. Clean the Xcode
build folder after an upstream update that removes or renames resources: unlike
macOS, iOS resources sit beside the extension executable and `Info.plist`, so the
iOS copy phase deliberately does not use `rsync --delete`.

Bundle-check regression tests: `python3 scripts/test_check_ios_bundle.py`.
If Xcode reports that the device's iOS platform is missing, install the matching
support under Xcode → Settings → Components before running on the phone. The
unsigned SDK-only checks above do not require a running simulator.

## Updating to a new upstream release

```bash
cd vendor/hister
git fetch origin
git checkout <tag-or-sha>
cd ../..
git add vendor/hister
git commit -m "Bump vendored hister to <tag-or-sha>"
```

Then re-run the build and re-tag.

## License

[AGPLv3](LICENSE), matching upstream.
