import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import recovery_vault as vault


def make(root, name="./world/level.dat", kind=tarfile.REGTYPE):
    path = root / "1734567890123.tar.gz"
    with tarfile.open(path, "w:gz") as tar:
        info = tarfile.TarInfo(name)
        info.type = kind
        info.size = 5
        tar.addfile(info, io.BytesIO(b"level"))
    (root / "1734567890123.json").write_text('{"id":"example"}')
    return path


class Tests(unittest.TestCase):
    def test_repository_credentials_are_private_and_separate(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            repo = root / "repo"
            repo.mkdir()
            password = root / "key"
            password.write_text("test-only")
            password.chmod(0o600)
            with patch.dict(os.environ, dict(RESTIC_REPOSITORY=str(repo),
                                            RESTIC_PASSWORD_FILE=str(password)), clear=True):
                vault.check_repository()
                password.chmod(0o644)
                with self.assertRaises(ValueError):
                    vault.check_repository()
                password.chmod(0o600)
                os.environ["RESTIC_REPOSITORY"] = str(root)
                with self.assertRaises(ValueError):
                    vault.check_repository()

    def test_paths_and_links(self):
        for name in ("../world", "/world", "./a/../b", "a//b", "", "a\\b", "a\nb"):
            with self.assertRaises(ValueError):
                vault.relative(name)
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError):
                vault.unpack(make(Path(d), kind=tarfile.SYMTYPE), Path(d))

    def test_checksum(self):
        with tempfile.TemporaryDirectory() as d:
            source = make(Path(d))
            source.write_bytes(source.read_bytes()[:-5])
            with self.assertRaises(ValueError):
                vault.unpack(source, Path(d))

    @unittest.skipUnless(shutil.which("restic") and shutil.which("zstd"), "requires restic and zstd")
    def test_rehearsal(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            key = root / "key"
            key.write_text(secrets.token_hex(32))
            repo = root / "repo"
            env = dict(PATH=os.environ["PATH"], HOME=d, RESTIC_PASSWORD_FILE=str(key),
                       RESTIC_REPOSITORY=str(repo), GOMAXPROCS="1")
            with patch.dict(os.environ, env, clear=True):
                vault.restic("init")
                path = make(root)
                first = vault.save(path, root)
                self.assertEqual(first["verified_files"], 1)
                raw = subprocess.check_output(["gzip", "-dc", path])
                zst = path.with_suffix(".zst")
                zst.write_bytes(subprocess.check_output(["zstd", "-q", "-c"], input=raw))
                second = vault.save(zst, root)
                self.assertEqual(second["verified_files"], 1)
                self.assertLess(second["added_bytes"], first["added_bytes"])
                target = root / "restored"
                snapshot = second["snapshot"]
                vault.recover(snapshot, "world/level.dat", target)
                self.assertEqual(target.read_bytes(), b"level")
                with self.assertRaises(ValueError):
                    vault.recover(snapshot, "world/level.dat", target)
                with self.assertRaises(ValueError):
                    vault.recover(snapshot, "../level.dat", root / "bad")
                self.assertFalse((root / "bad").exists())
                self.assertEqual(json.loads((root / "1734567890123.json").read_text())["id"], "example")
