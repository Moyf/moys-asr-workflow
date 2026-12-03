"""Time the four Editor waveform readers on an existing local media/cache pair."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import statistics
import subprocess
import sys
import time
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("media", type=Path, help="a disposable media copy with its full waveform sidecar")
    parser.add_argument("--checkout", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--samples", type=int, default=5, help="timed reads after one warm-up")
    args = parser.parse_args()
    if args.samples < 1 or not args.media.is_file():
        parser.error("provide an existing media file and at least one timed sample")

    root = args.checkout.resolve()
    sys.path.insert(0, str(root))
    from maw import quapeaks, waveform

    media = args.media.resolve()
    times = []
    expected = None
    for _ in range(args.samples + 1):
        start = time.perf_counter()
        layers = [
            waveform.load_or_extract_waveform(None, media),
            quapeaks.load_waveform_payload(media),
            quapeaks.load_spectral_payload(media),
            quapeaks.load_loudness_stats(media),
        ]
        times.append(time.perf_counter() - start)
        if not all(layers):
            raise ValueError("This scenario needs standard peaks, high-resolution peaks, spectrum and loudness")
        digest = hashlib.sha256(json.dumps(layers, sort_keys=True).encode()).hexdigest()
        if expected is not None and expected != digest:
            raise ValueError("Waveform payload changed between reads")
        expected = digest
        del layers

    with media.open("rb") as source:
        media_digest = hashlib.file_digest(source, "sha256").hexdigest()
    print(json.dumps({
        "revision": subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip(),
        "python": platform.python_version(),
        "media_sha256": media_digest,
        "payload_sha256": expected,
        "warmup_seconds": times[0],
        "seconds": times[1:],
        "median_seconds": statistics.median(times[1:]),
    }, indent=2))


if __name__ == "__main__":
    main()
