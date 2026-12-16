"""Compare archive commands on disposable synthetic data. Run on Linux with tar, pigz and zstd."""
import hashlib
import json
from pathlib import Path
import random
import shutil
import subprocess
import tempfile
import time


def digest(root):
    result = {}
    for path in sorted(root.rglob("*")):
        if path.is_file():
            with path.open("rb") as src:
                result[path.relative_to(root)] = hashlib.file_digest(src, "sha256").digest()
    return result


def fill(root):
    rng = random.Random(927)
    for i in range(16):
        # 4 MiB per region with compressed-like payloads and sector padding.
        with (root / f"region-{i}").open("wb") as dest:
            for _ in range(512):
                dest.write(rng.randbytes(rng.randrange(4608, 7808)).ljust(8192, b"\0"))
    for i in range(8):
        (root / f"asset-{i}").write_bytes(rng.randbytes(2 ** 21))
    for i in range(128):
        (root / f"data-{i}").write_bytes(
            b"".join(f"player={rng.randrange(400)} status=active id={j:05}\n".encode() for j in range(3600))
        )


def timed(*args):
    start = time.perf_counter()
    subprocess.run(args, check=True, timeout=120)
    return round((time.perf_counter() - start) * 1000, 2)


def trial(name, root, expected, sample):
    archive = root / "archive"
    restored = root / "restored"
    restored.mkdir()
    codec, level = name.split(":")
    if codec == "zstd":
        compressor = f"/usr/bin/zstd -T2 -{level} -q --check"
        checker = "/usr/bin/zstd"
        decoder = "--use-compress-program=/usr/bin/zstd"
    else:
        compressor = f"/usr/bin/pigz -p 2 -{level}"
        checker = "/usr/bin/pigz"
        decoder = "--gzip" if name == "baseline:6" else "--use-compress-program=/usr/bin/pigz -p 2"
    capture = timed("tar", "--numeric-owner", "--one-file-system", "--use-compress-program=" + compressor,
                    "-cf", archive, "-C", root / "source", ".")
    check = timed(checker, "--test", archive)
    extract = timed("tar", decoder, "-xf", archive, "-C", restored)
    if digest(restored) != expected:
        raise RuntimeError("archive contents changed")
    print(json.dumps([sample, name, archive.stat().st_size, capture, check, extract]), flush=True)
    archive.unlink()
    shutil.rmtree(restored)


def main():
    with tempfile.TemporaryDirectory(prefix="helix-backup-bench-") as directory:
        root = Path(directory)
        source = root / "source"
        source.mkdir()
        fill(source)
        choices = ["baseline:6", "pigz:6", "zstd:3", "zstd:1", "zstd:6"]
        print("sample, codec:level, bytes, capture ms, verify ms, extract ms", flush=True)
        print("source bytes", sum(p.stat().st_size for p in source.iterdir()), flush=True)
        for sample in range(6):
            if sample:
                with (source / "region-0").open("r+b") as f:
                    f.write(random.Random(sample).randbytes(65536))
            expected = digest(source)
            for name in choices:
                trial(name, root, expected, sample)
            choices.reverse()


if __name__ == "__main__":
    main()
