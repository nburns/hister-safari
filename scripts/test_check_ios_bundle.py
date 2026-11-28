"""Regression tests for the iOS bundle checks. No Xcode or signing required."""

import contextlib
import io
import json
from pathlib import Path
import plistlib
import runpy
import tempfile
import unittest

check = runpy.run_path(str(Path(__file__).with_name("check-ios-bundle.py")))["check"]


class IOSBundleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Path(self.temp.name) / "Hister iOS.app"
        self.extension = self.app / "PlugIns" / "Hister iOS Extension.appex"
        self.extension.mkdir(parents=True)
        for root, identifier, executable in (
            (self.app, "test.hister", "Hister iOS"),
            (self.extension, "test.hister.Extension", "Hister iOS Extension"),
        ):
            info = {
                "CFBundleIdentifier": identifier,
                "CFBundleExecutable": executable,
                "CFBundleShortVersionString": "0.1.0",
                "CFBundleVersion": "1",
            }
            if root == self.extension:
                info["NSExtension"] = {
                    "NSExtensionPointIdentifier": "com.apple.Safari.web-extension"
                }
            with (root / "Info.plist").open("wb") as f:
                plistlib.dump(info, f)
            (root / executable).touch()
        manifest = {
            "action": {"default_popup": "popup.html", "default_icon": {"16": "assets/icon.png"}},
            "icons": {"128": "assets/icons/icon128.png"},
            "background": {"scripts": ["background.js"], "persistent": False},
            "content_scripts": [{"js": ["content.js"]}],
            "options_page": "options.html",
            "permissions": ["nativeMessaging"],
        }
        (self.extension / "manifest.json").write_text(json.dumps(manifest))
        for relative in ("popup.html", "options.html", "content.js", "assets/icon.png", "assets/icons/icon128.png", "safari-diagnostics.js", "safari-diagnostics.css"):
            file = self.extension / relative
            file.parent.mkdir(parents=True, exist_ok=True)
            file.touch()
        (self.extension / "background.js").write_text("function installIconShim() {}\nfunction installSafariDiagnostics() {}\nfunction installSafariNativeUpload() {}")
        (self.extension / "popup.html").write_text('<script src="safari-diagnostics.js" defer></script>')

    def test_valid_bundle(self):
        with contextlib.redirect_stdout(io.StringIO()):
            check(self.app)

    def test_missing_executable(self):
        (self.extension / "Hister iOS Extension").unlink()
        with self.assertRaisesRegex(AssertionError, "executable missing"):
            check(self.app)

    def test_flattened_icons(self):
        (self.extension / "assets/icons/icon128.png").rename(self.extension / "icon128.png")
        with self.assertRaisesRegex(AssertionError, "assets/icons/icon128.png"):
            check(self.app)

    def test_wrong_extension_identifier(self):
        self.edit_extension_info("CFBundleIdentifier", "other.extension")
        with self.assertRaises(AssertionError):
            check(self.app)

    def test_mismatched_version(self):
        self.edit_extension_info("CFBundleShortVersionString", "0.2.0")
        with self.assertRaisesRegex(AssertionError, "version|Version"):
            check(self.app)

    def test_missing_popup(self):
        (self.extension / "popup.html").unlink()
        with self.assertRaisesRegex(AssertionError, "popup.html"):
            check(self.app)

    def test_missing_shim(self):
        (self.extension / "background.js").write_text("// upstream only")
        with self.assertRaisesRegex(AssertionError, "shim missing"):
            check(self.app)

    def test_missing_diagnostics_resource(self):
        (self.extension / "safari-diagnostics.js").unlink()
        with self.assertRaisesRegex(AssertionError, "safari-diagnostics.js"):
            check(self.app)

    def test_missing_popup_diagnostics(self):
        (self.extension / "popup.html").write_text("// upstream only")
        with self.assertRaisesRegex(AssertionError, "popup diagnostics missing"):
            check(self.app)

    def test_rejects_old_worker_manifest(self):
        path = self.extension / "manifest.json"
        manifest = json.loads(path.read_text())
        manifest["background"] = {"service_worker": "background.js"}
        path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(AssertionError, "event-page workaround"):
            check(self.app)

    def test_rejects_persistent_background(self):
        path = self.extension / "manifest.json"
        manifest = json.loads(path.read_text())
        manifest["background"]["persistent"] = True
        path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(AssertionError, "nonpersistent"):
            check(self.app)

    def edit_extension_info(self, key, value):
        path = self.extension / "Info.plist"
        with path.open("rb") as f:
            info = plistlib.load(f)
        info[key] = value
        with path.open("wb") as f:
            plistlib.dump(info, f)


if __name__ == "__main__":
    unittest.main()
