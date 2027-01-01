"""Offline checks for the installer. Only fake CLIs and disposable profiles are used."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

INSTALLER = Path(__file__).resolve().parents[1] / "install.sh"
PROFILE = "PHP Laravel developer"
THEME = "PHPStorm Islands Dark (PHP IDE)"
ICONS = "a-file-icon-vscode"


class ProfileInstallerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.user = self.base / "Code - OSS/User"
        self.settings = self.user / "profiles/new/settings.json"
        self.other = self.user / "profiles/old/settings.json"
        self.other.parent.mkdir(parents=True)
        self.other.write_text('{"workbench.colorTheme": "Old"}')
        self.calls = self.base / "installs"
        self.registry = self.user / "globalStorage/storage.json"
        self.registry.parent.mkdir()
        self.registry.write_text(json.dumps({"userDataProfiles": [
            {"location": "old", "name": "PHP Laravel Extension"}
        ]}))
        archive = self.base / "php-ide.vsix"
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr("extension/package.json", json.dumps({
                "publisher": "local", "name": "php-ide", "version": "0.0.2"
            }))
        self.digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.fake("gh", r'''
if [ "$1 $2" = "release view" ]; then
    printf '{"tagName":"v0.0.2","assets":[{"name":"php-ide.vsix","digest":"sha256:%s"}]}\n' "$DIGEST"
elif [ "$1 $2" = "release download" ] && [ "$3" = "v0.0.2" ]; then
    cp php-ide.vsix "$9/php-ide.vsix"
else
    exit 11
fi
''')
        self.fake("curl", "exit 12")
        self.fake("code", r'''
if [ "$1" = --help ]; then echo 'Code - OSS 1.138.0'; exit; fi
if [ "$1" = --version ]; then echo 1.138.0; exit; fi
[ "$1" = --profile ] && [ "$2" = 'PHP Laravel developer' ] || exit 13
case "$3" in
    --new-window)
        printf '%s' '{"userDataProfiles":[{"name":"PHP Laravel Extension","location":"old"},{"name":"PHP Laravel developer","location":"new"}]}' > 'Code - OSS/User/globalStorage/storage.json'
        ;;
    --list-extensions)
        echo atommaterial.a-file-icon-vscode@2.0.1
        echo k--kato.intellij-idea-keybindings@1.7.8
        if [ -e installs ]; then echo local.php-ide@0.0.2; fi
        ;;
    --install-extension)
        [ -f "$4" ] && [ "$5" = --force ] || exit 14
        echo install >> installs
        ;;
    *) exit 15 ;;
esac
''')

    def fake(self, name, body):
        script = self.base / name
        script.write_text("#!/bin/sh\nset -eu\n" + body)
        script.chmod(0o700)

    def install(self, digest=None):
        env = {"PATH": str(self.base) + os.pathsep + os.environ["PATH"],
               "HOME": str(self.base), "XDG_CONFIG_HOME": str(self.base),
               "TMPDIR": str(self.base), "DIGEST": digest or self.digest}
        return subprocess.run(["bash"], input=INSTALLER.read_bytes(), env=env,
                              cwd=self.base, capture_output=True)

    def existing(self, text):
        self.settings.parent.mkdir(parents=True)
        self.settings.write_text(text)
        self.registry.write_text(json.dumps({"userDataProfiles": [{"name": PROFILE, "location": "new"}]}))

    def test_create_and_repeat(self):
        for _ in range(2):
            result = self.install()
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.settings.read_text()),
                         {"workbench.colorTheme": THEME, "workbench.iconTheme": ICONS})
        self.assertEqual(self.calls.read_text(), "install\n")
        self.assertEqual(self.other.read_text(), '{"workbench.colorTheme": "Old"}')

    def test_keep_comments_and_nested_preferences(self):
        self.existing('{\n// text\n"workbench.colorTheme":"before", /*keep*/\n'
                      '"[php]":{"workbench.colorTheme":"nested",},\n"link":"https://example.org/a/*b*/",\n}')
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        updated = self.settings.read_text()
        for expected in [THEME, ICONS, "// text", "/*keep*/", '"workbench.colorTheme":"nested"',
                         '"link":"https://example.org/a/*b*/"']:
            self.assertIn(expected, updated)
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.settings.read_text(), updated)

    def test_bad_digest_does_not_install(self):
        self.existing("{}")
        self.assertNotEqual(self.install("a" * 64).returncode, 0)
        self.assertFalse(self.calls.exists())
        self.assertEqual(self.settings.read_text(), "{}")

    def test_invalid_json_is_preserved(self):
        self.existing('{"unfinished":')
        self.assertNotEqual(self.install().returncode, 0)
        self.assertFalse(self.calls.exists())
        self.assertEqual(self.settings.read_text(), '{"unfinished":')


if __name__ == "__main__":
    unittest.main()
