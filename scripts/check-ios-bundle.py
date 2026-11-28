#!/usr/bin/env python3
"""Check the flat iOS appex layout without needing a running simulator."""

import json
from pathlib import Path
import plistlib
import sys


def check(app):
    app = Path(app)
    with (app / "Info.plist").open("rb") as f:
        host_info = plistlib.load(f)
    extensions = list((app / "PlugIns").glob("*.appex"))
    assert len(extensions) == 1, "expected exactly one embedded Safari extension"
    extension = extensions[0]
    with (extension / "Info.plist").open("rb") as f:
        info = plistlib.load(f)
    assert info["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.Safari.web-extension"
    assert info["CFBundleIdentifier"] == host_info["CFBundleIdentifier"] + ".Extension"
    for key in ("CFBundleShortVersionString", "CFBundleVersion"):
        assert info[key] == host_info[key], f"app/extension {key} mismatch"
    for root, metadata in ((app, host_info), (extension, info)):
        assert (root / metadata["CFBundleExecutable"]).is_file(), "bundle executable missing"

    manifest = json.loads((extension / "manifest.json").read_text())
    required = ["assets/icons/icon128.png", manifest["action"]["default_popup"],
                "safari-diagnostics.js", "safari-diagnostics.css"]
    required.extend(manifest.get("icons", {}).values())
    required.extend(manifest["action"].get("default_icon", {}).values())
    background = manifest["background"]
    assert "service_worker" not in background, "iOS requires the Safari event-page workaround"
    assert background.get("persistent") is False, "iOS background must be nonpersistent"
    assert background.get("scripts") == ["background.js"], "Safari background script missing"
    required.extend(background["scripts"])
    if "options_page" in manifest:
        required.append(manifest["options_page"])
    for script in manifest.get("content_scripts", []):
        required.extend(script.get("js", []))
    for relative in required:
        assert (extension / relative).is_file(), f"missing extension resource: {relative}"
    assert "installIconShim" in (extension / "background.js").read_text(), "Safari shim missing"
    assert "installSafariDiagnostics" in (extension / "background.js").read_text(), "Safari diagnostics missing"
    assert "installSafariNativeUpload" in (extension / "background.js").read_text(), "native upload fallback missing"
    assert "nativeMessaging" in manifest.get("permissions", []), "native messaging permission missing"
    assert 'src="safari-diagnostics.js"' in (extension / manifest["action"]["default_popup"]).read_text(), "popup diagnostics missing"
    print(f"iOS bundle ok: executables, metadata, Safari manifest, nested resources ({extension})")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: check-ios-bundle.py <app-path>")
    check(sys.argv[1])
