"""Run the real local server with the browser fixture built by Playwright."""

from functools import cache
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))

import edit  # noqa: E402

bundle_arg, *args = sys.argv[1:]
bundle = Path(bundle_arg).read_text(encoding="utf-8").rstrip()
edit.build_editor_scripts = lambda: bundle
entry = root / "server-editor" / "serve.py"
sys.argv = [str(entry), *args]
sys.path.insert(0, str(entry.parent))
import serve  # noqa: E402

# This process serves one fixed Playwright bundle. Keep the real startup
# preflight, but don't rescan production sources on each fixture page load.
serve.ensure_bundle = cache(serve.ensure_bundle)
raise SystemExit(serve.main())
