"""Small stdlib client for trusted Helix integrations; only file uploads retry safely."""

import http.cookiejar
import base64
from concurrent.futures import ThreadPoolExecutor
import copy
import gzip
import hashlib
import ipaddress
import json
import re
import math
import os
from pathlib import Path
import shutil
import stat as file_stat
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib


class HelixError(Exception):
    def __init__(self, status, code, request_id=None):
        # Remote response text can contain console/file data. Do not log it here.
        super().__init__(f"Helix request failed ({status or 'transport'}): {code}")
        self.status = status
        self.code = code
        self.request_id = request_id


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise HelixError(code, "redirect_refused")


_CHUNK = 1024 * 1024


def _open_partial(path):
    # Only append to private, regular, single-link checkpoints. Refuse to
    # follow symlinks even when resuming into an existing destination folder.
    flags = os.O_RDWR | os.O_APPEND | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
    if os.path.lexists(path) and not file_stat.S_ISREG(os.lstat(path).st_mode):
        raise HelixError(None, "unsafe_backup_checkpoint")
    fd = os.open(path, flags | getattr(os, "O_BINARY", 0), 0o600)
    try:
        meta = os.fstat(fd)
        if (not file_stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1
                or not os.path.samestat(meta, os.lstat(path))
                or (os.name == "posix" and (meta.st_uid != os.geteuid() or meta.st_mode & 0o077))):
            raise HelixError(None, "unsafe_backup_checkpoint")
        return os.fdopen(fd, "a+b")
    except BaseException:
        os.close(fd)
        raise


def _resume_backup(output, hashes, size):
    # The lock is released on close, including after a process interruption.
    hashes.seek(0)
    if os.name == "nt":
        import msvcrt
        msvcrt.locking(hashes.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(hashes, fcntl.LOCK_EX | fcntl.LOCK_NB)
    output.seek(0)
    offset = 0
    while data := output.read(_CHUNK):
        if (len(data) != min(_CHUNK, size - offset)
                or hashes.read(32) != hashlib.sha256(data).digest()):
            raise HelixError(None, "invalid_backup_checkpoint")
        offset += len(data)
    if hashes.read(1):
        raise HelixError(None, "invalid_backup_checkpoint")
    return offset


def _verify_archive(output, zstd):
    output.seek(0)
    if zstd:
        test = subprocess.run([zstd, "-q", "-t"], stdin=output, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=1800, check=False)
        if test.returncode:
            raise HelixError(None, "invalid_backup_archive")
    else:
        try:
            with gzip.GzipFile(fileobj=output, mode="rb") as archive:
                while archive.read(_CHUNK):
                    pass
        except (gzip.BadGzipFile, EOFError, zlib.error):
            raise HelixError(None, "invalid_backup_archive") from None


class HelixClient:
    """One origin, one in-memory session. Do not share an instance across threads."""

    MAX_RESPONSE_BYTES = 4 * 1024 * 1024
    DIRECT_UPLOAD_BYTES = 3 * 1024 * 1024
    UPLOAD_RECOVERY_ATTEMPTS = 3

    def __init__(self, origin, *, allow_private_http=False, timeout=30):
        parts = urllib.parse.urlsplit(origin)
        if (parts.scheme not in ("http", "https") or not parts.hostname
                or parts.username is not None or parts.password is not None
                or parts.path not in ("", "/") or parts.query or parts.fragment
                or any(c.isspace() for c in origin) or "\\" in origin):
            raise ValueError("Use only a Helix origin, without credentials or a path")
        if parts.port == 0:
            raise ValueError("Invalid origin port")
        if parts.scheme == "http":
            try:
                address = ipaddress.ip_address(parts.hostname)
                loopback = address.is_loopback
                private = address.is_private and not address.is_unspecified and not address.is_multicast
            except ValueError:
                loopback = parts.hostname.lower() == "localhost"
                private = False
            if not loopback and not (allow_private_http and private):
                raise ValueError("HTTP needs an explicit private IP and allow_private_http=True; prefer a trusted TLS endpoint or SSH tunnel")
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be finite and positive")
        self.origin = urllib.parse.urlunsplit((parts.scheme, parts.netloc, "", "", ""))
        self.timeout = timeout
        self._csrf = None
        self._cookies = http.cookiejar.CookieJar()
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), _NoRedirect(),
            urllib.request.HTTPCookieProcessor(self._cookies),
        )

    def request(self, method, path, body=None, *, _timeout=None):
        parts = urllib.parse.urlsplit(path)
        decoded = urllib.parse.unquote(parts.path)
        if (parts.scheme or parts.netloc or parts.fragment
                or not decoded.startswith("/api/v1/")
                or "\\" in decoded or any(c.isspace() for c in path)
                or any(segment in (".", "..") for segment in decoded.split("/"))):
            raise ValueError("Requests must stay within /api/v1/ on this Helix origin")
        method = method.upper()
        if method not in ("GET", "POST", "PUT", "PATCH", "DELETE"):
            raise ValueError("Unsupported HTTP method")
        if method == "GET" and body is not None:
            raise ValueError("GET requests cannot have a body")
        headers = {"Accept": "application/json"}
        api_token = getattr(self, "_api_token", None)
        if api_token is not None:
            if parts.path not in ("/api/v1/automation/server", "/api/v1/automation/jobs") and not re.fullmatch(
                    r"/api/v1/automation/jobs/[0-9a-f-]{36}/wait", parts.path):
                raise ValueError("Server tokens can only call the automation API")
            headers["Authorization"] = "Bearer " + api_token
        if self._csrf:
            headers["X-Helix-CSRF"] = self._csrf
        if method != "GET":
            if api_token is None:
                headers["Origin"] = self.origin
            headers["Content-Type"] = "application/json"
        payload = None if body is None else json.dumps(body, allow_nan=False).encode("utf-8")
        request = urllib.request.Request(self.origin + path, data=payload, headers=headers, method=method)
        try:
            with self._opener.open(request, timeout=self.timeout if _timeout is None else _timeout) as response:
                return self._read_json(response)
        except urllib.error.HTTPError as error:
            try:
                problem = self._read_json(error)
            except HelixError:
                problem = {}
            code = problem.get("code") if isinstance(problem, dict) else None
            if not isinstance(code, str) or len(code) > 96 or not all(c.isascii() and (c.isalnum() or c == "_") for c in code):
                code = "http_error"
            if error.code == 401:
                self.close()
            request_id = error.headers.get("X-Request-ID")
            error.close()
            raise HelixError(error.code, code, request_id) from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise HelixError(None, "transport_error_outcome_unknown" if method != "GET" else "transport_error") from None

    def _read_json(self, response):
        if response.status == 204:
            return None
        if response.headers.get_content_type() != "application/json":
            raise HelixError(response.status, "unexpected_content_type")
        raw = response.read(self.MAX_RESPONSE_BYTES + 1)
        if len(raw) > self.MAX_RESPONSE_BYTES:
            raise HelixError(response.status, "response_too_large")
        try:
            return json.loads(raw)
        except (ValueError, UnicodeError):
            raise HelixError(response.status, "invalid_json") from None

    def login(self, login_name, password):
        self.close()
        try:
            result = self.request("POST", "/api/v1/auth/login", {"loginName": login_name, "password": password})
            token = result.get("csrfToken") if isinstance(result, dict) else None
            if not isinstance(token, str) or len(token) != 43 or not all(c.isascii() and (c.isalnum() or c in "-_") for c in token):
                raise HelixError(200, "invalid_login_response")
            self._csrf = token
            return result["user"]
        except Exception:
            self.close()
            raise

    def logout(self):
        try:
            self.request("POST", "/api/v1/auth/logout", {})
        finally:
            self.close()

    def close(self):
        """Forget local credentials. Use logout() to revoke them on Helix too."""
        self._csrf = None
        self._cookies.clear()

    def discovery(self):
        return self.request("GET", "/api/v1/discovery")

    def servers(self):
        result = self.request("GET", "/api/v1/servers")
        if not isinstance(result, list):
            raise HelixError(200, "invalid_inventory")
        return result

    def server(self, server_id):
        return self.request("GET", "/api/v1/servers/" + urllib.parse.quote(server_id, safe=""))

    def server_action(self, server_id, action):
        if action not in ("start", "stop", "restart", "kill", "update", "backup"):
            raise ValueError("Unknown server action")
        return self.request("POST", "/api/v1/servers/" + urllib.parse.quote(server_id, safe="") + "/actions", {"action": action})

    def server_capabilities(self, server_id):
        return self.request("GET", "/api/v1/servers/" + urllib.parse.quote(server_id, safe="") + "/capabilities")

    def server_files(self, server_id, action, **fields):
        """All paths are relative to this exact server; mutations require it stopped."""
        return self.request("POST", "/api/v1/servers/" + urllib.parse.quote(server_id, safe="") + "/files", {"action": action, **fields})

    def iter_server_directory(self, server_id, path="", *, page_size=100):
        cursor = None
        seen = set()
        while True:
            page = self.server_files(server_id, "list", path=path, cursor=cursor, limit=page_size)
            if not isinstance(page, dict) or not isinstance(page.get("entries"), list):
                raise HelixError(200, "invalid_file_listing")
            yield from page["entries"]
            cursor = page.get("next_cursor")
            if cursor is None:
                return
            if not isinstance(cursor, str) or cursor in seen:
                raise HelixError(200, "invalid_directory_cursor")
            seen.add(cursor)

    def _download_chunks(self, server_id, path, stat):
        size, revision = stat.get("size"), stat.get("revision")
        if type(size) is not int or size < 0 or not isinstance(revision, str) or stat.get("kind") != "file":
            raise HelixError(200, "invalid_file_metadata")
        offset = 0
        while offset < size:
            data = self._download_chunk(server_id, path, stat, offset,
                                        min(1024 * 1024, size - offset))
            offset += len(data)
            yield data
        # Also catches replacement of an empty file or changes after the last chunk.
        if self.server_files(server_id, "stat", path=path).get("revision") != revision:
            raise HelixError(200, "file_revision_conflict")

    def _download_chunk(self, server_id, path, stat, offset, length):
        size, revision = stat.get("size"), stat.get("revision")
        chunk = self.server_files(server_id, "download", path=path, offset=offset,
                                  length=length, expected_revision=revision)
        return self._checked_chunk(chunk, size, revision, offset, length)

    @staticmethod
    def _checked_chunk(chunk, size, revision, offset, length):
        try:
            data = base64.b64decode(chunk["data_base64"], validate=True)
        except (KeyError, ValueError, TypeError):
            raise HelixError(200, "invalid_download_chunk") from None
        if (not data or len(data) > length
                or any(type(chunk.get(k)) is not int for k in ("offset", "next_offset", "size"))
                or chunk.get("offset") != offset
                or chunk.get("next_offset") != offset + len(data) or offset + len(data) > size
                or chunk.get("size") != size or chunk.get("revision") != revision
                or chunk.get("sha256") != hashlib.sha256(data).hexdigest()):
            raise HelixError(200, "invalid_download_chunk")
        return data

    def _backup_request(self, server_id, backup_id, action, **fields):
        path = "/api/v1/servers/" + urllib.parse.quote(server_id, safe="")
        return self.request("POST", path + "/backups/" + backup_id + "/download",
                            {"action": action, **fields})

    def _download_peer(self):
        # The origin was validated at construction. Each connection owns its cookie jar.
        peer = HelixClient(self.origin, allow_private_http=True, timeout=self.timeout)
        peer._csrf = self._csrf
        for cookie in self._cookies:
            peer._cookies.set_cookie(copy.copy(cookie))
        return peer

    def _backup_chunks(self, server_id, backup_id, size, revision, offset):
        def fetch(client, start):
            length = min(_CHUNK, size - start)
            chunk = client._backup_request(server_id, backup_id, "download", offset=start,
                                           length=length, expected_revision=revision)
            data = self._checked_chunk(chunk, size, revision, start, length)
            if len(data) != length or chunk.get("eof") is not (start + length == size):
                raise HelixError(200, "invalid_download_chunk")
            return data, bytes.fromhex(chunk["sha256"])

        # One request here and one on an isolated peer. Never queue a whole archive.
        peer = self._download_peer()
        try:
            with ThreadPoolExecutor(max_workers=1) as worker:
                for start in range(offset, size, 2 * _CHUNK):
                    nxt = start + _CHUNK
                    other = worker.submit(fetch, peer, nxt) if nxt < size else None
                    yield fetch(self, start)
                    if other is not None:
                        yield other.result()
        except HelixError as error:
            if error.status == 401:
                self.close()
            raise
        finally:
            peer.close()

    def download_backup(self, server_id, backup_id, destination, *, max_bytes=64 * 1024**3):
        """Export the exact archive to a new file in a trusted private directory.

        Repeat with the same arguments after a network interruption to resume.
        Hidden .part and .sha256 files belong together. A changed revision starts
        a fresh pair. Keep the private server definition separately for recovery.
        """
        if not isinstance(backup_id, str) or not re.fullmatch(r"[0-9]{10,20}", backup_id):
            raise ValueError("Invalid backup ID")
        destination = os.path.abspath(destination)
        if os.path.lexists(destination):
            raise FileExistsError(destination)
        stat = self._backup_request(server_id, backup_id, "stat")
        if (not isinstance(stat, dict) or stat.get("kind") != "file"
                or not isinstance(stat.get("revision"), str) or not stat["revision"]
                or stat.get("path") not in (backup_id + ".tar.gz", backup_id + ".tar.zst")):
            raise HelixError(200, "invalid_file_metadata")
        size, revision = stat.get("size"), stat["revision"]
        if type(size) is not int or not 0 < size <= max_bytes:
            raise HelixError(200, "download_size_limit")
        zstd = None
        if stat["path"].endswith(".zst"):
            zstd = shutil.which("zstd")
            if not zstd or not os.path.isabs(zstd):
                raise HelixError(None, "zstd_required_for_verification")
        key = json.dumps([self.origin, server_id, stat["path"], size, revision, destination])
        prefix = ".helix-" + hashlib.sha256(key.encode()).hexdigest()
        staged = os.path.join(os.path.dirname(destination), prefix + ".part")
        ledger = staged + ".sha256"
        with _open_partial(ledger) as hashes, _open_partial(staged) as output:
            offset = _resume_backup(output, hashes, size)
            for data, digest in self._backup_chunks(server_id, backup_id, size, revision, offset):
                output.write(data)
                hashes.write(digest)
            output.flush()
            hashes.flush()
            os.fsync(output.fileno())
            _verify_archive(output, zstd)
            if self._backup_request(server_id, backup_id, "stat") != stat:
                raise HelixError(200, "file_revision_conflict")
            meta = os.fstat(output.fileno())
            if meta.st_size != size or meta.st_nlink != 1 or not os.path.samestat(meta, os.lstat(staged)):
                raise HelixError(None, "invalid_backup_checkpoint")
            os.link(staged, destination)
        os.unlink(staged)
        os.unlink(ledger)
        return destination

    def download_file(self, server_id, path, destination, *, max_bytes=8 * 1024**3):
        """Write a new local file atomically; never overwrite an existing destination."""
        stat = self.server_files(server_id, "stat", path=path)
        if type(stat.get("size")) is not int or not 0 <= stat["size"] <= max_bytes:
            raise HelixError(200, "download_size_limit")
        destination = os.path.abspath(destination)
        descriptor, staged = tempfile.mkstemp(prefix=".helix-download-", dir=os.path.dirname(destination))
        try:
            with os.fdopen(descriptor, "wb") as output:
                for data in self._download_chunks(server_id, path, stat):
                    output.write(data)
                output.flush()
                os.fsync(output.fileno())
            os.link(staged, destination)  # Atomic create-new, including on Windows/NTFS.
        finally:
            os.unlink(staged)
        return destination

    def upload_file(self, server_id, source, path, *, expected_revision=None):
        """Hash and stream a local file; preserve the old destination on failed checks."""
        with open(source, "rb") as stream:
            before = os.fstat(stream.fileno())
            if not file_stat.S_ISREG(before.st_mode) or not 0 <= before.st_size <= 8 * 1024**3:
                raise ValueError("Upload a regular file of at most 8 GiB")
            digest = hashlib.sha256()
            remaining = before.st_size
            while remaining:
                data = stream.read(min(1024 * 1024, remaining))
                if not data:
                    raise ValueError("Source changed while hashing")
                digest.update(data)
                remaining -= len(data)
            after = os.fstat(stream.fileno())
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise ValueError("Source changed while hashing")
            stream.seek(0)
            if before.st_size <= self.DIRECT_UPLOAD_BYTES:
                data = stream.read()
                if len(data) != before.st_size:
                    raise ValueError("Source changed while reading")
                return self._upload_direct(server_id, path, data, digest.hexdigest(), expected_revision)

            def read_at(offset, length):
                stream.seek(offset)
                data = stream.read(length)
                if len(data) != length:
                    raise ValueError("Source changed while reading")
                return data

            def verify_source():
                current = os.fstat(stream.fileno())
                if (before.st_size, before.st_mtime_ns) != (current.st_size, current.st_mtime_ns):
                    raise ValueError("Source changed during upload")

            return self._upload_chunks(server_id, path, before.st_size, digest.hexdigest(),
                                       read_at, expected_revision, verify_source)

    def transfer_file(self, source_server, source_path, destination_server, destination_path, *, expected_revision=None):
        """Copy through this client in bounded chunks, without granting host-path access."""
        stat = self.server_files(source_server, "stat", path=source_path)
        if type(stat.get("size")) is not int or not 0 <= stat["size"] <= 8 * 1024**3:
            raise HelixError(200, "transfer_size_limit")
        digest = hashlib.sha256()
        direct = bytearray() if stat["size"] <= self.DIRECT_UPLOAD_BYTES else None
        for data in self._download_chunks(source_server, source_path, stat):
            digest.update(data)
            if direct is not None:
                direct.extend(data)
        if direct is not None:
            return self._upload_direct(destination_server, destination_path, bytes(direct),
                                       digest.hexdigest(), expected_revision)

        def read_at(offset, length):
            return self._download_chunk(source_server, source_path, stat, offset, length)

        def verify_source():
            if self.server_files(source_server, "stat", path=source_path).get("revision") != stat["revision"]:
                raise HelixError(200, "file_revision_conflict")

        return self._upload_chunks(destination_server, destination_path, stat["size"], digest.hexdigest(),
                                   read_at, expected_revision, verify_source)

    def _upload_direct(self, server_id, path, data, digest, expected_revision):
        encoded = base64.b64encode(data).decode("ascii")
        last_error = None
        for _ in range(self.UPLOAD_RECOVERY_ATTEMPTS):
            try:
                return self.server_files(server_id, "upload_file", path=path, data_base64=encoded,
                                         sha256=digest, expected_revision=expected_revision)
            except HelixError as error:
                if error.code not in {"transport_error_outcome_unknown", "host_broker_unavailable"}:
                    raise
                last_error = error
        raise last_error

    def _upload_chunks(self, server_id, path, size, digest, read_at, expected_revision,
                       verify_source=lambda: None):
        recovery_count = 0
        while True:
            try:
                started = self.server_files(server_id, "upload_begin", path=path, size=size,
                                            sha256=digest, expected_revision=expected_revision)
            except HelixError as error:
                if not self._recoverable_upload_error(error) or recovery_count >= self.UPLOAD_RECOVERY_ATTEMPTS:
                    raise
                recovery_count += 1
                continue
            if started.get("completed") is True:
                return started
            upload_id = started.get("upload_id")
            offset = started.get("bytes_written")
            chunk_bytes = started.get("max_chunk_bytes")
            if (not isinstance(upload_id, str) or not upload_id or type(offset) is not int
                    or not 0 <= offset <= size or type(chunk_bytes) is not int
                    or not 1 <= chunk_bytes <= 1024 * 1024):
                raise HelixError(200, "invalid_upload_response")

            restart = False
            while offset < size:
                try:
                    data = read_at(offset, min(chunk_bytes, size - offset))
                except Exception:
                    self._abort_upload(server_id, upload_id)
                    raise
                if not isinstance(data, bytes) or not data or len(data) > chunk_bytes or offset + len(data) > size:
                    self._abort_upload(server_id, upload_id)
                    raise HelixError(200, "invalid_upload_source")
                try:
                    progress = self.server_files(
                        server_id, "upload_chunk", upload_id=upload_id, offset=offset,
                        data_base64=base64.b64encode(data).decode("ascii"),
                    )
                except HelixError as error:
                    if not self._recoverable_upload_error(error) or recovery_count >= self.UPLOAD_RECOVERY_ATTEMPTS:
                        if not self._recoverable_upload_error(error):
                            self._abort_upload(server_id, upload_id)
                        raise
                    recovery_count += 1
                    restart = True
                    break
                acknowledged = progress.get("bytes_written")
                if type(acknowledged) is not int or not offset + len(data) <= acknowledged <= size:
                    self._abort_upload(server_id, upload_id)
                    raise HelixError(200, "invalid_upload_progress")
                offset = acknowledged
            if restart:
                continue

            try:
                verify_source()
            except Exception:
                self._abort_upload(server_id, upload_id)
                raise
            try:
                return self.server_files(server_id, "upload_finish", upload_id=upload_id)
            except HelixError as error:
                if not self._recoverable_upload_error(error) or recovery_count >= self.UPLOAD_RECOVERY_ATTEMPTS:
                    if not self._recoverable_upload_error(error):
                        self._abort_upload(server_id, upload_id)
                    raise
                recovery_count += 1

    def _abort_upload(self, server_id, upload_id):
        try:
            self.server_files(server_id, "upload_abort", upload_id=upload_id)
        except Exception:
            pass

    @staticmethod
    def _recoverable_upload_error(error):
        return error.code in {
            "transport_error_outcome_unknown",
            "host_broker_unavailable",
            "broker_operation_rejected",
        }

    def wait_for_job(self, job_id, *, timeout=300, interval=2):
        if not all(math.isfinite(value) and value > 0 for value in (timeout, interval)):
            raise ValueError("Job timeout and interval must be finite and positive")
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise HelixError(None, "job_deadline_reached_not_cancelled")
            job = self.job_status(job_id, timeout=min(self.timeout, remaining))
            if not isinstance(job, dict) or job.get("id") != job_id:
                raise HelixError(200, "invalid_job_response")
            status = job.get("status")
            if status == "complete":
                return job
            if status == "failed":
                raise HelixError(200, "job_failed")
            if status not in ("queued", "running"):
                raise HelixError(200, "unknown_job_status")
            time.sleep(min(interval, max(0, deadline - time.monotonic())))

    def job_status(self, job_id, *, timeout=None):
        return self.request("GET", "/api/v1/jobs/" + urllib.parse.quote(job_id, safe=""), _timeout=timeout)


class HelixTokenClient(HelixClient):
    """Server-scoped automation. Use HTTPS or an SSH-forwarded loopback origin."""

    def __init__(self, origin, token, *, timeout=30):
        if not isinstance(token, str) or len(token) != 43 or not all(c.isascii() and (c.isalnum() or c in "-_") for c in token):
            raise ValueError("Invalid server token encoding")
        super().__init__(origin, timeout=timeout)
        self._api_token = token

    def close(self):
        super().close()
        self._api_token = None

    def execute(self, operation, **fields):
        if self._api_token is None:
            raise ValueError("This token client is closed")
        return self.request("POST", "/api/v1/automation/server", {"operation": operation, **fields})

    def create_server(self, game, spec):
        """Submit a new instance once. Pass the dashboard's typed creation spec."""
        if not isinstance(spec, dict) or "instance_id" in spec:
            raise ValueError("A creation spec must be an object without instance_id")
        if game in ("minecraft", "minecraft_modpack", "vrising", "valheim", "terraria", "palworld"):
            return self.execute("create_" + game, spec=spec)
        if game in ("satisfactory", "project_zomboid", "seven_days_to_die", "rust",
                    "sons_of_the_forest", "factorio", "dont_starve_together", "vintage_story", "hytale"):
            return self.execute("create_game", game=game, spec=spec)
        raise ValueError("Unsupported creation target")

    def create_benchmark(self, spec, *, minutes=30, modpack=False):
        """Submit a private, expiring Minecraft server for a local test."""
        if type(minutes) is not int or not 5 <= minutes <= 180:
            raise ValueError("Benchmark lifetime must be 5 to 180 minutes")
        return self.create_server("minecraft_modpack" if modpack else "minecraft", {
            **spec, "benchmark_minutes": minutes, "online_mode": False,
            "network_exposure": "loopback", "start_on_boot": False,
        })

    def tick_metrics(self, server_id):
        """Request a fresh server sample. Missing metrics must not be counted as zero."""
        return self.execute("server_tick_metrics", instance_id=server_id)

    def player_load(self, server_id, *, players, duration_seconds):
        """Start one bounded simulated-player job, returning its job ID response."""
        if type(players) is not int or not 1 <= players <= 16:
            raise ValueError("Choose 1 to 16 simulated players")
        if type(duration_seconds) is not int or not 10 <= duration_seconds <= 300:
            raise ValueError("Choose 10 to 300 seconds of simulated load")
        return self.execute("server_player_load", instance_id=server_id,
                            players=players, duration_seconds=duration_seconds)

    def upload_creation_file(self, path):
        """Stream a client pack ZIP or custom server JAR and return its opaque source_path."""
        waits = 2

        def upload(operation, **fields):
            # The API rejects this exact limit before dispatch. A full 2 GiB
            # pack can cross two 600-request windows on a fast connection.
            nonlocal waits
            while True:
                try:
                    return self.execute(operation, **fields)
                except HelixError as error:
                    if error.status != 429 or error.code != "token_rate_limited" or not waits:
                        raise
                    waits -= 1
                    time.sleep(60)

        path = Path(path)
        purpose = {".zip": "client_pack", ".jar": "custom_jar"}.get(path.suffix.lower())
        if purpose is None or not path.is_file() or path.is_symlink():
            raise ValueError("Choose a regular ZIP or JAR file")
        with path.open("rb") as source:
            size = os.fstat(source.fileno()).st_size
            start = upload("begin_file_upload", target={"kind": purpose}, name=path.name, expected_size=size)
            upload_id = start["upload_id"]
            try:
                chunk_bytes = start["max_chunk_bytes"]
                if start["purpose"] != purpose or not 0 < chunk_bytes <= 2 * 1024 * 1024:
                    raise HelixError(200, "invalid_upload_response")
                offset = 0
                while offset < size:
                    data = source.read(min(size - offset, chunk_bytes))
                    if not data:
                        raise HelixError(None, "upload_source_changed")
                    result = upload("write_file_upload_chunk", upload_id=upload_id, purpose=purpose,
                                    offset=offset, data_base64=base64.b64encode(data).decode("ascii"))
                    offset += len(data)
                    if result["bytes_written"] != offset:
                        raise HelixError(200, "invalid_upload_response")
                if source.read(1):
                    raise HelixError(None, "upload_source_changed")
                return upload("finish_file_upload", upload_id=upload_id, purpose=purpose)["path"]
            except Exception:
                try:
                    self.execute("abort_file_upload", upload_id=upload_id, purpose=purpose)
                except HelixError:
                    pass
                raise

    def server_capabilities(self, server_id):
        return self.execute("server_capabilities", instance_id=server_id)

    def server_files(self, server_id, action, **fields):
        return self.execute("server_files", instance_id=server_id, request={"action": action, **fields})

    def _backup_request(self, server_id, backup_id, action, **fields):
        return self.execute("server_backup_download", instance_id=server_id, backup_id=backup_id,
                            request={"action": action, **fields})

    def _download_peer(self):
        return HelixTokenClient(self.origin, self._api_token, timeout=self.timeout)

    def server_action(self, server_id, action):
        return self.execute("server_action", instance_id=server_id, action=action)

    def job_status(self, job_id, *, timeout=None):
        return self.request("POST", "/api/v1/automation/server", {"operation": "job_status", "job_id": job_id}, _timeout=timeout)

    def wait_job(self, job_id, *, timeout_seconds=12):
        """Wait up to 12 seconds for a job; the result has finished true or false."""
        if not re.fullmatch(r"[0-9a-f-]{36}", job_id or ""):
            raise ValueError("Invalid job ID")
        seconds = max(0, min(12, int(timeout_seconds)))
        return self.request(
            "GET",
            "/api/v1/automation/jobs/" + job_id + "/wait?timeout_seconds=" + str(seconds),
            _timeout=max(self.timeout, seconds + 10),
        )

    def wait_for_job(self, job_id, *, timeout=300, interval=2):
        """Wait for a job to finish using job_wait instead of polling."""
        if not (math.isfinite(timeout) and timeout > 0):
            raise ValueError("Job timeout must be finite and positive")
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise HelixError(None, "job_deadline_reached_not_cancelled")
            job = self.wait_job(job_id, timeout_seconds=min(12, max(1, int(remaining))))
            if not isinstance(job, dict) or job.get("id") != job_id:
                raise HelixError(200, "invalid_job_response")
            status = job.get("status")
            if status == "complete":
                return job
            if status == "failed":
                raise HelixError(200, "job_failed")
            if status not in ("queued", "running"):
                raise HelixError(200, "unknown_job_status")

    def deploy(self, server_id, *, backup=True, start=True, expect_log=None, revert_on_failure=True):
        """Install the server's staged file changes as one job and return its job ID."""
        options = {"backup": backup, "start": start, "revert_on_failure": revert_on_failure}
        if expect_log:
            options["expect_log"] = expect_log
        return self.execute("deploy_pending_changes", instance_id=server_id, options=options)
