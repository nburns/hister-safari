#!/usr/bin/env bash
# Prepare the personal iOS build; optionally compile without device signing.
# Usage: scripts/build-ios.sh [prepare|simulator|device]
# Signing is handled in Xcode using Safari/Local.xcconfig (never committed).
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd -- "$REPO_ROOT"

MODE="${1:-prepare}"
if [[ "$#" -gt 1 ]]; then
    echo "usage: scripts/build-ios.sh [prepare|simulator|device]" >&2
    exit 2
fi
case "$MODE" in
    prepare|simulator|device) ;;
    *)
        echo "usage: scripts/build-ios.sh [prepare|simulator|device]" >&2
        exit 2
        ;;
esac

if ! command -v xcodegen >/dev/null 2>&1; then
    echo "error: xcodegen not found; run brew bundle" >&2
    exit 1
fi

# Use an iOS-compatible three-component version instead of build.sh's
# four-component macOS development timestamp. This stamps the shared bundle.
VERSION="${HISTER_VERSION:-0.1.0}"
VERSION="${VERSION#v}"
VERSION="${VERSION%%-*}"
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "error: iOS HISTER_VERSION must reduce to N.N.N" >&2
    exit 1
fi

HISTER_VERSION="$VERSION" SKIP_XCODE=1 bash scripts/build.sh
(cd -- Safari && xcodegen generate --quiet)

if [[ "$MODE" != "prepare" ]]; then
    if [[ "$MODE" == "simulator" ]]; then
        SDK=iphonesimulator
    else
        SDK=iphoneos
    fi
    # Compile against the SDK directly: a build-only check does not need an
    # installed simulator runtime, a paired device, or a signing account.
    xcodebuild \
        -project Safari/Hister.xcodeproj \
        -target "Hister iOS" \
        -configuration Debug \
        -sdk "$SDK" \
        "SYMROOT=$REPO_ROOT/build/ios-$MODE/Build/Products" \
        "OBJROOT=$REPO_ROOT/build/ios-$MODE/Build/Intermediates.noindex" \
        CODE_SIGNING_ALLOWED=NO \
        MARKETING_VERSION="$VERSION" \
        build

    python3 scripts/check-ios-bundle.py \
        "build/ios-$MODE/Build/Products/Debug-$SDK/Hister iOS.app"
fi

cat <<'INSTRUCTIONS'

iOS project ready: Safari/Hister.xcodeproj
  1. Copy Safari/Local.xcconfig.example to Safari/Local.xcconfig.
  2. Set your Personal Team ID and a unique bundle identifier in that file.
  3. Open the project in Xcode, choose scheme "Hister iOS" and your iPhone.
  4. Run; allow automatic signing and enable Developer Mode if prompted.
  5. Enable Hister in Safari settings, then configure URL/token in its popup.

Unsigned compile checks do not install the app. Use Xcode to sign and install.
Weekly renewal: Run the same scheme on the same phone without deleting the app.
INSTRUCTIONS
