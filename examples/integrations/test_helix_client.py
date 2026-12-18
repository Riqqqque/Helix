import http.server
import json
import base64
import hashlib
import re
import tempfile
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

from helix_client import HelixClient, HelixError, HelixTokenClient


class ContractTests(unittest.TestCase):
    def test_benchmark_creation_and_measurement(self):
        client = HelixTokenClient("http://127.0.0.1", "A" * 43)
        spec = {"network_exposure": "public", "start_on_boot": True, "level_seed": "775"}
        with patch.object(client, "execute") as execute:
            for minutes in (4, 181, 1.5, True):
                with self.assertRaises(ValueError):
                    client.create_benchmark(spec, minutes=minutes)
            for players, seconds in ((0, 10), (17, 20), (5, 9), (16, 301), (True, 10)):
                with self.assertRaises(ValueError):
                    client.player_load("helix:fixture", players=players, duration_seconds=seconds)
            execute.assert_not_called()
            client.create_benchmark(spec, minutes=15, modpack=True)
            execute.assert_called_once_with("create_minecraft_modpack", spec={
                "level_seed": "775", "benchmark_minutes": 15, "online_mode": False,
                "network_exposure": "loopback", "start_on_boot": False,
            })
            self.assertEqual(spec["network_exposure"], "public")
            client.tick_metrics("helix:fixture")
            execute.assert_called_with("server_tick_metrics", instance_id="helix:fixture")
            client.player_load("helix:fixture", players=16, duration_seconds=300)
            execute.assert_called_with("server_player_load", instance_id="helix:fixture",
                                       players=16, duration_seconds=300)

    @patch("helix_client.time.sleep")
    def test_upload_waits_only_for_explicit_pre_dispatch_limits(self, sleep):
        client = HelixTokenClient("http://127.0.0.1", "A" * 43)
        start = {"upload_id": "opaque", "purpose": "client_pack", "max_chunk_bytes": 5}
        limited = HelixError(429, "token_rate_limited")
        with patch.object(client, "execute") as execute, tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pack.zip"
            path.write_bytes(b"abc")
            execute.side_effect = [start, limited, {"bytes_written": 3}, {"path": "ok"}]
            self.assertEqual(client.upload_creation_file(path), "ok")
            sleep.assert_called_once_with(60)
            self.assertEqual(execute.call_args_list[1], execute.call_args_list[2])
            for error in (HelixError(None, "transport_error_outcome_unknown"), HelixError(429, "unknown")):
                execute.reset_mock()
                execute.side_effect = [start, error, {}]
                with self.assertRaises(HelixError):
                    client.upload_creation_file(path)
                self.assertEqual(execute.call_count, 3)
                self.assertEqual(execute.call_args.args, ("abort_file_upload",))
            execute.reset_mock()
            execute.side_effect = [limited] * 3
            with self.assertRaises(HelixError):
                client.upload_creation_file(path)
            self.assertEqual(execute.call_count, 3)
            execute.reset_mock()
            execute.side_effect = limited
            with self.assertRaises(HelixError):
                client.create_server("minecraft", {})
            self.assertEqual(execute.call_count, 1)
            self.assertEqual(sleep.call_count, 3)

    def test_creation_targets_and_chunked_upload(self):
        client = HelixTokenClient("http://127.0.0.1", "A" * 43)
        with patch.object(client, "execute") as execute:
            spec = {"name": "demo"}
            client.create_server("minecraft_modpack", spec)
            execute.assert_called_once_with("create_minecraft_modpack", spec=spec)
            client.create_server("project_zomboid", spec)
            execute.assert_called_with("create_game", game="project_zomboid", spec=spec)
            with self.assertRaises(ValueError):
                client.create_server("host_inventory", spec)
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "pack.zip"
                path.write_bytes(b"abcdefgh")
                execute.reset_mock()
                execute.side_effect = [
                    {"upload_id":"opaque", "purpose":"client_pack", "max_chunk_bytes":5},
                    {"bytes_written":5}, {"bytes_written":8}, {"path":"pack-ref"},
                ]
                self.assertEqual(client.upload_creation_file(path), "pack-ref")
                self.assertEqual(execute.call_args_list[2].kwargs["offset"], 5)
                self.assertEqual(execute.call_args_list[3].args, ("finish_file_upload",))
                execute.side_effect = [
                    {"upload_id":"opaque", "purpose":"client_pack", "max_chunk_bytes":5},
                    {"bytes_written":9}, {},
                ]
                with self.assertRaises(HelixError):
                    client.upload_creation_file(path)
                execute.assert_called_with("abort_file_upload", upload_id="opaque", purpose="client_pack")

    def test_every_server_route_and_method_has_a_contract_entry(self):
        root = Path(__file__).resolve().parents[2]
        source = (root / "crates/helix-api/src/lib.rs").read_text(encoding="utf-8")
        contract = json.loads((root / "docs/openapi.json").read_text(encoding="utf-8"))
        for match in re.finditer(r'\.route\(\s*"(/servers[^"\n]*)"\s*,', source):
            route = match[1]
            position, depth = match.end(), 1
            end = position
            while depth:
                depth += (source[end] == "(") - (source[end] == ")")
                end += 1
            methods = set(re.findall(r'\b(get|post|put|delete|patch)\(', source[position:end]))
            self.assertIn(route, contract["paths"], route)
            self.assertTrue(methods <= contract["paths"][route].keys(), (route, methods))

    def test_contract_references_and_path_parameters_resolve(self):
        document = json.loads((Path(__file__).resolve().parents[2] / "docs/openapi.json").read_text(encoding="utf-8"))

        def resolve(ref):
            self.assertTrue(ref.startswith("#/"), "contract must not fetch remote references")
            value = document
            for key in ref[2:].split("/"):
                value = value[key.replace("~1", "/").replace("~0", "~")]
            return value

        def walk(value):
            if isinstance(value, dict):
                if "$ref" in value:
                    resolve(value["$ref"])
                for child in value.values():
                    walk(child)
            elif isinstance(value, list):
                for child in value:
                    walk(child)

        walk(document)
        self.assertEqual(document["security"], [{"SessionCookie": [], "CsrfProof": []}])
        ids = set()
        for path, item in document["paths"].items():
            for method, operation in item.items():
                if method == "parameters":
                    continue
                self.assertNotIn(operation["operationId"], ids)
                ids.add(operation["operationId"])
                parameters = item.get("parameters", []) + operation.get("parameters", [])
                parameters = [resolve(p["$ref"]) if "$ref" in p else p for p in parameters]
                declared = {p["name"] for p in parameters if p["in"] == "path" and p["required"]}
                expected = {segment[1:-1] for segment in path.split("/") if segment.startswith("{")}
                self.assertEqual(declared, expected, path)
                self.assertIn("default", operation["responses"])
        inventory = document["paths"]["/servers"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        self.assertEqual(inventory["type"], "array")
        action = document["paths"]["/servers/{instance_id}/actions"]["post"]
        self.assertIn("job_id", action["responses"]["200"]["content"]["application/json"]["schema"]["properties"])
        logout = document["paths"]["/auth/logout"]["post"]
        self.assertTrue(logout["requestBody"]["required"])


class Handler(http.server.BaseHTTPRequestHandler):
    requests = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.respond()

    def do_POST(self):
        self.respond()

    def respond(self):
        type(self).requests.append((self.command, self.path, dict(self.headers)))
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path.endswith("/auth/login"):
            self.send_response(200)
            self.send_header("Set-Cookie", "helix_session=fixture; HttpOnly; Path=/")
            value = {"csrfToken": "A" * 43, "user": {"id": "fixture"}}
        elif self.path.endswith("/auth/logout"):
            if body != b"{}":
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"code":"invalid_json"}')
                return
            self.send_response(204)
            self.end_headers()
            return
        elif self.path.endswith("/redirect"):
            self.send_response(302)
            self.send_header("Location", "/api/v1/should-not-be-called")
            self.end_headers()
            return
        elif self.path.endswith("/failure"):
            self.send_response(503)
            self.send_header("X-Request-ID", "test-request")
            value = {"code": "host_broker_unavailable", "message": "private diagnostic"}
        elif self.path.endswith("/unauthorized"):
            self.send_response(401)
            value = {"code": "authentication_required"}
        elif self.path.endswith("/html"):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"not an API response")
            return
        else:
            self.send_response(200)
            value = [] if self.path.endswith("/servers") else {"ok": True}
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())


class ClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self):
        Handler.requests.clear()
        self.client = HelixClient(f"http://127.0.0.1:{self.server.server_port}")

    def test_session_proofs_origin_and_logout(self):
        self.client.login("fixture", "fixture")
        self.assertEqual(self.client.servers(), [])
        headers = Handler.requests[-1][2]
        self.assertEqual(headers["Cookie"], "helix_session=fixture")
        self.assertEqual(headers["X-Helix-Csrf"], "A" * 43)
        self.client.server_action("selected-id", "backup")
        self.assertEqual(Handler.requests[-1][2]["Origin"], self.client.origin)
        self.client.logout()
        self.assertIsNone(self.client._csrf)
        self.assertEqual(list(self.client._cookies), [])

    def test_rejects_foreign_paths_and_ambiguous_origins(self):
        for path in ["https://example.com/api/v1/servers", "//example.com/api/v1/servers", "/api/v1/../secret", "/api/v1/%2e%2e/secret", "/host", "/api/v1/x#fragment"]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.client.request("GET", path)
        for origin in ["https://user:password@example.com", "https://example.com/path", "http://example.com", "http://127.0.0.1:0", "https://example.com?token=x"]:
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                HelixClient(origin)
        self.assertEqual(Handler.requests, [])

    def test_private_http_requires_explicit_opt_in(self):
        with self.assertRaises(ValueError):
            HelixClient("http://192.168.1.20:3100")
        HelixClient("http://192.168.1.20:3100", allow_private_http=True)

    def test_redirect_never_forwards_session(self):
        self.client.login("fixture", "fixture")
        with self.assertRaises(HelixError) as caught:
            self.client.request("GET", "/api/v1/redirect")
        self.assertEqual(caught.exception.code, "redirect_refused")
        self.assertEqual(len(Handler.requests), 2)

    def test_mutations_are_not_retried_and_errors_do_not_echo_remote_text(self):
        with self.assertRaises(HelixError) as caught:
            self.client.request("POST", "/api/v1/failure", {})
        self.assertEqual(caught.exception.status, 503)
        self.assertEqual(caught.exception.request_id, "test-request")
        self.assertNotIn("private diagnostic", str(caught.exception))
        self.assertEqual(len(Handler.requests), 1)

    def test_expired_auth_clears_both_proofs(self):
        self.client.login("fixture", "fixture")
        with self.assertRaises(HelixError):
            self.client.request("GET", "/api/v1/unauthorized")
        self.assertIsNone(self.client._csrf)
        self.assertEqual(list(self.client._cookies), [])

    def test_non_json_and_oversized_responses_fail_closed(self):
        with self.assertRaises(HelixError) as caught:
            self.client.request("GET", "/api/v1/html")
        self.assertEqual(caught.exception.code, "unexpected_content_type")
        self.client.MAX_RESPONSE_BYTES = 1
        with self.assertRaises(HelixError) as caught:
            self.client.servers()
        self.assertEqual(caught.exception.code, "response_too_large")

    def test_job_completion_is_not_http_success(self):
        for status in ["failed", "unknown"]:
            with patch.object(self.client, "request", return_value={"id": "job", "status": status}), self.assertRaises(HelixError):
                self.client.wait_for_job("job")
        with patch.object(self.client, "request", return_value={"id": "other", "status": "complete"}), self.assertRaises(HelixError):
            self.client.wait_for_job("job")
        with patch.object(self.client, "request", side_effect=[{"id": "job", "status": "running"}, {"id": "job", "status": "complete"}]) as request, patch("helix_client.time.sleep"):
            self.assertEqual(self.client.wait_for_job("job")["status"], "complete")
            self.assertEqual(request.call_count, 2)
            self.assertTrue(all(call.args[0] == "GET" for call in request.call_args_list))

    def test_job_deadline_does_not_cancel_or_repeat_mutation(self):
        with patch("helix_client.time.monotonic", side_effect=[0, 2]), patch.object(self.client, "request") as request, self.assertRaises(HelixError) as caught:
            self.client.wait_for_job("job", timeout=1)
        self.assertEqual(caught.exception.code, "job_deadline_reached_not_cancelled")
        request.assert_not_called()

    def test_small_upload_is_one_idempotent_request(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "plugin.jar"
            source.write_bytes(b"plugin")
            with patch.object(self.client, "server_files", return_value={"path":"mods/plugin.jar"}) as request:
                self.client.upload_file("exact", source, "mods/plugin.jar")
                request.assert_called_once()
                self.assertEqual(request.call_args.args[1], "upload_file")
                self.assertEqual(request.call_args.kwargs["sha256"], hashlib.sha256(b"plugin").hexdigest())
                self.assertEqual(base64.b64decode(request.call_args.kwargs["data_base64"]), b"plugin")

            for error in [
                HelixError(None, "transport_error_outcome_unknown"),
                HelixError(503, "host_broker_unavailable"),
            ]:
                with self.subTest(error=error.code):
                    responses = [error, {"path":"mods/plugin.jar", "unchanged":True}]
                    with patch.object(self.client, "server_files", side_effect=responses) as request:
                        result = self.client.upload_file("exact", source, "mods/plugin.jar")
                        self.assertEqual(result["unchanged"], True)
                        self.assertEqual([call.args[1] for call in request.call_args_list],
                                         ["upload_file", "upload_file"])

    def test_chunked_upload_recovers_lost_responses_and_stale_sessions(self):
        payload = b"data"

        def read_at(offset, length):
            return payload[offset:offset + length]

        recovered = [
            {"upload_id":"u", "bytes_written":0, "size":4, "max_chunk_bytes":4},
            HelixError(None, "transport_error_outcome_unknown"),
            {"upload_id":"u", "bytes_written":4, "size":4, "max_chunk_bytes":4, "resumed":True},
            {"path":"mod.jar"},
        ]
        with patch.object(self.client, "server_files", side_effect=recovered) as request:
            self.client._upload_chunks("exact", "mod.jar", 4, hashlib.sha256(payload).hexdigest(), read_at, None)
            self.assertEqual([call.args[1] for call in request.call_args_list],
                             ["upload_begin", "upload_chunk", "upload_begin", "upload_finish"])

        restarted = [
            {"upload_id":"old", "bytes_written":0, "size":4, "max_chunk_bytes":4},
            HelixError(400, "broker_operation_rejected"),
            {"upload_id":"new", "bytes_written":0, "size":4, "max_chunk_bytes":4},
            {"upload_id":"new", "bytes_written":4, "size":4},
            {"path":"mod.jar"},
        ]
        with patch.object(self.client, "server_files", side_effect=restarted) as request:
            self.client._upload_chunks("exact", "mod.jar", 4, hashlib.sha256(payload).hexdigest(), read_at, None)
            self.assertEqual([call.args[1] for call in request.call_args_list],
                             ["upload_begin", "upload_chunk", "upload_begin", "upload_chunk", "upload_finish"])

    def test_download_checks_bytes_and_never_overwrites_local_files(self):
        stat = {"size":3,"revision":"r","kind":"file"}
        chunk = {"data_base64":base64.b64encode(b"abc").decode(), "offset":0,"next_offset":3,
                 "size":3,"revision":"r","sha256":hashlib.sha256(b"abc").hexdigest()}
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory) / "world.dat"
            with patch.object(self.client,"server_files",side_effect=[stat,chunk,stat]):
                self.client.download_file("exact","world.dat",destination)
            self.assertEqual(destination.read_bytes(),b"abc")
            with patch.object(self.client,"server_files",side_effect=[stat,chunk,stat]), self.assertRaises(FileExistsError):
                self.client.download_file("exact","world.dat",destination)
            self.assertEqual(destination.read_bytes(),b"abc")
            chunk["sha256"] = "wrong"
            with patch.object(self.client,"server_files",side_effect=[stat,chunk]), self.assertRaises(HelixError):
                self.client.download_file("exact","world.dat",Path(directory)/"bad")
            self.assertEqual([p.name for p in Path(directory).iterdir()],["world.dat"])

    def test_transfer_checks_source_revision_before_committing_destination(self):
        stat = {"size":3,"revision":"r","kind":"file"}
        chunk = {"data_base64":base64.b64encode(b"abc").decode(), "offset":0,"next_offset":3,
                 "size":3,"revision":"r","sha256":hashlib.sha256(b"abc").hexdigest()}
        responses = [stat,chunk,stat,{"upload_id":"u","bytes_written":0,"size":3,"max_chunk_bytes":3},chunk,{"bytes_written":3},{"revision":"changed"},{"aborted":True}]
        with patch.object(self.client,"server_files",side_effect=responses) as request, patch.object(self.client, "DIRECT_UPLOAD_BYTES", 0):
            with self.assertRaises(HelixError):
                self.client.transfer_file("source","source.dat","destination","copy.dat")
            self.assertFalse(any(c.args[1] == "upload_finish" for c in request.call_args_list))
            self.assertEqual(request.call_args_list[-1].args[1], "upload_abort")


if __name__ == "__main__":
    unittest.main()
