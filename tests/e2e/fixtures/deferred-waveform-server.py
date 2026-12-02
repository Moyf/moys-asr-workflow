"""Hold the real server's waveform lookup until the Chromium test releases it."""
import os
from pathlib import Path
import runpy
import sys
import time

sys.path.insert(0, str(Path.cwd()))
import edit  # noqa: E402

load_waveform = edit.load_or_extract_waveform
gate = Path(os.environ["MAW_E2E_WAVEFORM_GATE"])


def wait_for_release(existing, media_path, **kwargs):
    if media_path.name == "native.wav":
        (gate / "entered").touch()
        deadline = time.monotonic() + 20
        while not (gate / "release").exists():
            if time.monotonic() >= deadline:
                raise RuntimeError("test did not release the waveform worker")
            time.sleep(0.03)
    return load_waveform(existing, media_path, **kwargs)


edit.load_or_extract_waveform = wait_for_release
fixture = os.environ.get("MAW_E2E_EDITOR_FIXTURE")
if fixture:
    bundle = Path(fixture).read_text(encoding="utf-8").rstrip()
    edit.build_editor_scripts = lambda: bundle
runpy.run_path("server-editor/serve.py", run_name="__main__")
