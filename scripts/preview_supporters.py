"""Generate a local Launcher preview with a synthetic supporter directory."""

from __future__ import annotations

import argparse
import html
import json
from datetime import date
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from maw.supporters import MAX_SUPPORTERS, validate_manifest  # noqa: E402


def generate_preview(count: int, output: Path) -> None:
    rows = []
    for index in range(count):
        identifier = f"preview-{index + 1:05d}"
        # 展示名样例：默认打码、自愿公开全名与带首尾装饰的名字交替出现。
        kind = index % 4
        name = f"示例赞助者 {index + 1:05d}"
        if kind == 1:
            name = f"青*客 {index + 1:05d}"
        elif kind == 2:
            name = f"名字特别长的测试朋友 {index + 1:05d}"
        elif kind == 3:
            name = f"-愿意公开的名字-{index + 1:05d}"
        rows.append({"id": identifier, "name": name, "amount": count - index})
    document = validate_manifest({"schema_version": 1, "updated_at": date.today().isoformat(), "supporters": rows})
    snapshot = {"ok": True, "source": "cache", "refreshing": False, "error": "",
                "updatedAt": document["updated_at"], "supporters": [
                    {"id": row["id"], "name": row["name"]} for row in document["supporters"]]}
    # Build a local copy only. The real Launcher keeps its API private and the
    # preview must not update the user's preferences or expose a global bridge.
    build = """
import { buildLauncher } from './scripts/build-launcher.mjs';
const { code } = await buildLauncher(undefined, {
  transform(file, source) {
    if (file === 'launcher/boot/launcher-new-features.js') return '';
    if (file !== 'launcher/boot/launcher-notify-backend.js') return source;
    return source + `
window.addEventListener("mawlauncherready", () => {
  const snapshot = JSON.parse(document.getElementById("previewData").textContent);
  api.get_supporters = async () => structuredClone(snapshot);
  const label = "本地名单预览 · " + snapshot.supporters.length + " 人";
  document.title = label;
  document.getElementById("demoBadge").textContent = label;
  setTimeout(() => openSettings("settingsAboutPanel"), 0);
}, { once: true });
`;
  }
});
process.stdout.write(code);
"""
    bundle = subprocess.run(
        ["node", "--input-type=module"], input=build, cwd=ROOT,
        stdout=subprocess.PIPE, encoding="utf-8", check=True, timeout=60,
    ).stdout
    data = json.dumps(snapshot, ensure_ascii=False).replace("<", "\\u003c")
    source = (ROOT / "web/launcher/index.html").read_text(encoding="utf-8")
    base = html.escape((ROOT / "web/launcher").as_uri() + "/", quote=True)
    source = source.replace("<head>", f'<head><base href="{base}">', 1)
    script = bundle.replace("</script", "<\\/script")
    source = source.replace(
        '<script src="boot/launcher-bundle.js"></script>',
        f'<script type="application/json" id="previewData">{data}</script>\n<script>{script}</script>',
        1,
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(source, encoding="utf-8", newline="\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="生成可双击打开的赞助名单模拟预览，不改正式名单或用户缓存。")
    parser.add_argument("--count", type=int, default=1000, help=f"模拟人数，1–{MAX_SUPPORTERS}（默认 1000）")
    parser.add_argument("--output", type=Path, help="预览 HTML 位置（默认 .artifacts/supporters/preview-人数.html）")
    args = parser.parse_args()
    if not 1 <= args.count <= MAX_SUPPORTERS:
        parser.error(f"--count 必须在 1–{MAX_SUPPORTERS} 之间")
    output = args.output or ROOT / ".artifacts/supporters" / f"preview-{args.count}.html"
    try:
        generate_preview(args.count, output)
    except (OSError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        return 1
    print(f"Preview ready: {output.name} ({args.count} synthetic supporters)")
    print("双击 HTML 打开；可滚动、展开完整名单、过滤和切换主题。名单使用本地模拟数据，不测试联网或缓存。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
