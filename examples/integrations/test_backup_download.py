import base64
import gzip
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

from helix_client import HelixClient, HelixTokenClient, HelixError


class BackupDownloads(unittest.TestCase):
    backup_id = "1787799939239"
    server_id = "helix:sample"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.target = Path(tmp.name) / "world.tar.gz"
        self.client = HelixClient("https://example.org")
        self.data = gzip.compress(bytes(range(200)), compresslevel=0)
        self.suffix = ".tar.gz"
        self.revision = "r1"
        self.offsets = []
        self.fail_at = None
        self.barrier = None
        self.bad_chunk = {}
        self.stats = 0
        chunk_size = patch("helix_client._CHUNK", 64)
        requests = patch.object(HelixClient, "request", autospec=True, side_effect=self.request)
        chunk_size.start()
        requests.start()
        self.addCleanup(chunk_size.stop)
        self.addCleanup(requests.stop)

    def request(self, client, method, path, body):
        self.assertEqual(method, "POST")
        if isinstance(client, HelixTokenClient):
            self.assertEqual(path, "/api/v1/automation/server")
            self.assertEqual(body["operation"], "server_backup_download")
            self.assertEqual(body["instance_id"], self.server_id)
            self.assertEqual(body["backup_id"], self.backup_id)
            self.assertEqual(client._api_token, "s" * 43)
            body = body["request"]
        else:
            self.assertEqual(path, f"/api/v1/servers/helix%3Asample/backups/{self.backup_id}/download")
        if body["action"] == "stat":
            self.stats += 1
            return {"path": self.backup_id + self.suffix, "size": len(self.data),
                    "kind": "file", "revision": self.revision}
        self.assertEqual(body["expected_revision"], self.revision)
        start = body["offset"]
        self.offsets.append(start)
        if self.barrier and start < 128:
            self.barrier.wait(timeout=3)
        if start == self.fail_at:
            raise HelixError(None, "transport_error")
        data = self.data[start:start + body["length"]]
        end = start + len(data)
        return {"offset": start, "next_offset": end, "revision": self.revision,
                "eof": end == len(self.data), "size": len(self.data),
                "data_base64": base64.b64encode(data).decode(),
                "sha256": hashlib.sha256(data).hexdigest(), **self.bad_chunk}

    def download(self, **options):
        return self.client.download_backup(self.server_id, self.backup_id, self.target, **options)

    def interrupt(self):
        self.fail_at = 64
        with self.assertRaisesRegex(HelixError, "transport_error"):
            self.download()
        self.assertFalse(self.target.exists())
        self.offsets.clear()
        self.fail_at = None
        return next(self.target.parent.glob("*.part"))

    def test_parallel_ordered_resume_and_no_clobber(self):
        self.barrier = threading.Barrier(2)
        self.assertEqual(self.interrupt().read_bytes(), self.data[:64])
        self.barrier = None
        self.assertEqual(self.download(), str(self.target))
        self.assertEqual(sorted(self.offsets), [64, 128, 192])
        self.assertEqual(self.target.read_bytes(), self.data)
        self.assertEqual(list(self.target.parent.iterdir()), [self.target])
        with self.assertRaises(FileExistsError):
            self.download()

    def test_token_uses_only_scoped_operations(self):
        self.client = HelixTokenClient(self.client.origin, "s" * 43)
        self.download()
        self.assertEqual(self.target.read_bytes(), self.data)
        self.assertEqual(self.stats, 2)

    def test_changed_revision_starts_new_transfer(self):
        old = self.interrupt()
        self.revision = "r2"
        self.download()
        self.assertIn(0, self.offsets)
        self.assertEqual(old.read_bytes(), self.data[:64])

    def test_modified_partial_cannot_be_published(self):
        partial = self.interrupt()
        partial.write_bytes(b"x" * 64)
        with self.assertRaisesRegex(HelixError, "invalid_backup_checkpoint"):
            self.download()
        self.assertFalse(self.target.exists())
        self.assertFalse(self.offsets)

    def test_rejects_hardlinked_checkpoint(self):
        partial = self.interrupt()
        os.link(partial, self.target.parent / "other")
        with self.assertRaisesRegex(HelixError, "unsafe_backup_checkpoint"):
            self.download()
        self.assertFalse(self.target.exists())

    def test_invalid_chunk_never_published(self):
        for key, value in (("next_offset", -1), ("offset", False), ("revision", "old"),
                           ("data_base64", "*"), ("sha256", "wrong"), ("eof", True)):
            self.bad_chunk = {key: value}
            with self.subTest(key=key), self.assertRaisesRegex(HelixError, "invalid_download_chunk"):
                self.download()
            self.assertFalse(self.target.exists())

    def test_final_stat_must_still_match(self):
        with patch("helix_client._verify_archive", side_effect=lambda *_: setattr(self, "revision", "changed")):
            with self.assertRaisesRegex(HelixError, "file_revision_conflict"):
                self.download()
        self.assertFalse(self.target.exists())

    def test_size_limit_and_invalid_archive_fail_closed(self):
        with self.assertRaisesRegex(HelixError, "download_size_limit"):
            self.download(max_bytes=len(self.data) - 1)
        self.assertFalse(self.offsets)
        self.data = self.data[:-1]
        with self.assertRaisesRegex(HelixError, "invalid_backup_archive"):
            self.download()
        self.assertFalse(self.target.exists())

    def test_zstd_missing_verifier_refuses_download(self):
        self.suffix = ".tar.zst"
        with patch("helix_client.shutil.which", return_value=None), self.assertRaisesRegex(HelixError, "zstd_required"):
            self.download()
        self.assertFalse(self.offsets)

    @unittest.skipUnless(shutil.which("zstd"), "zstd executable unavailable")
    def test_zstd_verification(self):
        self.suffix = ".tar.zst"
        self.target = self.target.with_suffix(".zst")
        self.data = subprocess.check_output(["zstd", "-q", "-c"], input=bytes(range(200)))
        self.download()
        self.assertEqual(self.target.read_bytes(), self.data)
        self.target = self.target.with_name("broken.tar.zst")
        self.data = self.data[:-1]
        with self.assertRaisesRegex(HelixError, "invalid_backup_archive"):
            self.download()
        self.assertFalse(self.target.exists())
