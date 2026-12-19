#!/usr/bin/env python3
"""Import a finished Helix archive into a private restic repository. Never modify a live server."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

RESERVE = 1024**3
MAX_ENTRIES = 200_000
MAX_INDEX = 64 * 1024**2
MAX_DEFINITION = 4 * 1024**2


def require(value, message):
    if not value:
        raise ValueError(message)


def relative(name):
    name = name.removeprefix("./")
    require(name and len(name.encode()) <= 2048 and "\\" not in name and
            not any(ord(ch) < 32 for ch in name) and
            all(part not in ("", ".", "..") for part in name.split("/")), "Unsafe archive path")
    return name


def restic(*args, cwd=None, stdout=subprocess.PIPE):
    return subprocess.run(["restic", "--no-cache", *args], check=True, cwd=cwd,
                          stdout=stdout, stderr=subprocess.DEVNULL, timeout=7200).stdout


def digest(file):
    with file.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def check_file(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_size, "Expected a nonempty regular file")
    return st.st_dev, st.st_ino, st.st_size, st.st_ctime_ns


def check_repository():
    repo = Path(os.environ.get("RESTIC_REPOSITORY", ""))
    password = Path(os.environ.get("RESTIC_PASSWORD_FILE", ""))
    require(repo.is_absolute() and repo.is_dir() and not repo.is_symlink(),
            "Use a dedicated local repository")
    require(password.is_absolute() and not password.resolve().is_relative_to(repo.resolve()),
            "The repository password must be stored separately")
    check_file(password)
    require(password.stat().st_mode & 0o077 == 0, "Use a private password file")
    require(not any(os.environ.get(k) for k in (
        "RESTIC_PASSWORD_COMMAND", "RESTIC_PASSWORD", "RESTIC_REPOSITORY_FILE")),
        "Remove conflicting repository or password settings")


@contextlib.contextmanager
def decoded(path):
    tool = "zstd" if path.name.endswith(".tar.zst") else "gzip"
    with path.open("rb") as source, subprocess.Popen([tool, "-dc"], stdin=source,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            yield proc.stdout
            # Read to the end for the frame checksum even if tar found its end markers.
            while proc.stdout.read(1024 * 1024):
                pass
            require(proc.wait(timeout=30) == 0, "Invalid compressed archive")
        finally:
            if proc.poll() is None:
                proc.kill()


def unpack(path, root):
    files = {}
    (root / "files").mkdir()
    budget = MAX_INDEX
    with decoded(path) as stream, tarfile.open(fileobj=stream, mode="r|") as archive:
        for count, info in enumerate(archive, 1):
            require(count <= MAX_ENTRIES, "Too many archive entries")
            if info.isdir() and info.name in (".", "./"):
                continue
            name = relative(info.name)
            target = root / "files" / name
            if info.isdir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            require(info.isreg() and not info.issparse() and not info.linkname and info.size >= 0,
                    "Only regular files and directories are supported")
            budget -= len(json.dumps(name)) + 100
            require(budget >= 0, "Index exceeds limit")
            require(shutil.disk_usage(root).free - info.size >= RESERVE, "Insufficient staging space")
            target.parent.mkdir(parents=True, exist_ok=True)
            h = hashlib.sha256()
            with archive.extractfile(info) as src, target.open("xb") as out:
                while block := src.read(1024 * 1024):
                    h.update(block)
                    out.write(block)
                require(out.tell() == info.size, "Short archive member")
            files["files/" + name] = h.hexdigest()
    require(files, "Empty archive")
    return files


def verify(snapshot, destination, expected=None):
    # The destination is a fresh private directory. restic independently checks its own data.
    restic("restore", snapshot, "--verify", "--target", str(destination), stdout=subprocess.DEVNULL)
    index = destination / "index.json"
    require(check_file(index)[2] <= MAX_INDEX, "Invalid index")
    hashes = json.loads(index.read_bytes())
    require(isinstance(hashes, dict) and "definition.json" in hashes and len(hashes) > 1,
            "Not a Helix snapshot")
    if expected is not None:
        require(hashes == expected, "Restored index differs from the source")
    for name, value in hashes.items():
        item = destination / relative(name)
        require((name == "definition.json" or name.startswith("files/")) and
                item.resolve() == destination.resolve() / name and
                stat.S_ISREG(item.lstat().st_mode) and digest(item) == value, "Restored content differs")
    return len(hashes) - 1


def save(archive, scratch):
    match = re.fullmatch(r"([0-9]{10,16})\.tar\.(?:zst|gz)", archive.name)
    require(match, "Select a completed Helix backup by its original filename")
    definition = archive.with_name(match[1] + ".json")
    identity = check_file(archive), check_file(definition)
    require(identity[1][2] <= MAX_DEFINITION, "Definition too large")
    body = definition.read_bytes()
    manifest = json.loads(body)
    require(isinstance(manifest, dict) and isinstance(manifest.get("id"), str) and
            re.fullmatch(r"[A-Za-z0-9_-]{1,100}", manifest["id"]), "Invalid definition")
    with tempfile.TemporaryDirectory(dir=scratch) as work:
        root = Path(work)
        hashes = unpack(archive, root)
        require(identity == (check_file(archive), check_file(definition)), "Source changed during import")
        (root / "definition.json").write_bytes(body)
        hashes["definition.json"] = hashlib.sha256(body).hexdigest()
        index = json.dumps(hashes, separators=(",", ":")).encode()
        require(len(index) <= MAX_INDEX, "Index exceeds limit")
        (root / "index.json").write_bytes(index)
        output = restic("backup", "--json", "--force", "--tag", "helix", "--tag", manifest["id"],
                        "--tag", match[1], "files", "definition.json", "index.json", cwd=root)
        summary = json.loads(output.splitlines()[-1])
        snapshot = summary["snapshot_id"]
        require(re.fullmatch("[a-f0-9]{8,64}", snapshot), "Invalid snapshot")
    with tempfile.TemporaryDirectory(dir=scratch) as work:
        count = verify(snapshot, Path(work), hashes)
    return {"snapshot": snapshot, "verified_files": count, "added_bytes": summary["data_added"]}


def recover(snapshot, path, destination):
    name = "files/" + relative(path)
    require(not destination.exists() and not destination.is_symlink(), "Destination exists")
    with tempfile.TemporaryDirectory(dir=destination.parent) as work:
        root = Path(work)
        index = root / "index"
        with index.open("xb") as out:
            restic("dump", snapshot, "/index.json", stdout=out)
        require(check_file(index)[2] <= MAX_INDEX, "Invalid index")
        hashes = json.loads(index.read_bytes())
        require(isinstance(hashes, dict) and name in hashes, "File not indexed")
        part = root / "file"
        with part.open("xb") as out:
            restic("dump", snapshot, "/" + name, stdout=out)
            out.flush()
            os.fsync(out.fileno())
        require(digest(part) == hashes[name], "File checksum mismatch")
        os.link(part, destination)
        fd = os.open(destination.parent, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    return {"verified_files": 1}


def main():
    os.umask(0o077)
    os.environ.setdefault("GOMAXPROCS", "2")
    os.environ.setdefault("GOMEMLIMIT", "512MiB")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("save").add_argument("archive", type=Path)
    commands.add_parser("verify").add_argument("snapshot")
    get = commands.add_parser("recover")
    get.add_argument("snapshot")
    get.add_argument("path")
    get.add_argument("destination", type=Path)
    args = parser.parse_args()
    check_repository()
    if args.command == "save":
        return save(args.archive, args.scratch)
    require(re.fullmatch("[a-f0-9]{8,64}", args.snapshot), "Specify an exact snapshot ID")
    if args.command == "recover":
        return recover(args.snapshot, args.path, args.destination)
    with tempfile.TemporaryDirectory(dir=args.scratch) as work:
        return {"verified_files": verify(args.snapshot, Path(work))}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError, subprocess.SubprocessError):
        sys.exit("Vault operation failed. Check the input, tools, repository and disk space. Keep the original backup.")
