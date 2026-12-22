"""Export or apply the Japanese UI glossary for MAW 1.x (no service required)."""

from __future__ import annotations

import argparse
from collections import Counter
import csv
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ("ID", "界面位置", "中文原文", "日语初稿", "备注")
NAMES = ("launcher", "launcher.error", "editor", "editor.feedback")
LAUNCHER_FILE = ROOT / "web/launcher/i18n/launcher-ja.js"
EDITOR_FILE = ROOT / "web/shared/editor-ja.js"
HTML_TAG = re.compile(r"<\s*/?\s*[a-zA-Z][^<>]*>")
RENDER_MARKER = re.compile(r"__[A-Z][A-Z0-9_]+__")
TOKEN = re.compile(r"\{[a-zA-Z_0-9]+\}|%\([a-zA-Z_0-9]+\)[sd]")
FEEDBACK = {
    "共享边界 {time} · {label}": "编辑器 → 波形",
    "已删除 {count} 条字幕": "编辑器 → 删除反馈",
    "已应用文本处理：{count} 条字幕": "编辑器 → 文本处理",
    "ASS 样式 · {count} 条": "编辑器 → 批量样式",
    "ASS 样式 · {count} 条，跳过 {skipped} 条": "编辑器 → 批量样式",
    "正在生成字幕图片：{percent}%": "编辑器 → 导出",
    "已保存 {count} 张图片与 XML：{path}": "编辑器 → 导出",
    "图片字幕导出失败：{reason}": "编辑器 → 导出",
    "本地已保存，服务器同步失败：{reason}": "编辑器 → 保存工程",
}

# Parse source string tables, not browser screens. For Launcher Object.assign
# patches, use the final table; Editor's EN_TEXT wins any duplicate in EN_ATTR.
READ_SOURCE = r"""
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { simple } from 'acorn-walk';
const load = (file) => fs.readFileSync(file, 'utf8');
const { data, errors } = vm.runInNewContext(
  load('web/launcher/i18n/launcher-strings.js') + '\n' +
  load('web/launcher/boot/launcher-state.js') + '\n({ data: STRINGS, errors: ERROR_TEXT })');

const editor = {};
const source = load('web/shared/editor-i18n.js');
simple(parse(source, { ecmaVersion: 'latest' }), { VariableDeclarator(node) {
  if (node.id.name !== 'EN_TEXT' && node.id.name !== 'EN_ATTR') return;
  editor[node.id.name] = vm.runInNewContext('(' + source.slice(node.init.start, node.init.end) + ')');
} });
console.log(JSON.stringify({ launcher: data.zh, errors: errors.zh,
  editor: { ...editor.EN_ATTR, ...editor.EN_TEXT } }));
"""


def source_tables() -> dict:
    result = subprocess.run(
        ["node", "--input-type=module", "-e", READ_SOURCE],
        cwd=ROOT, check=True, capture_output=True, encoding="utf-8",
    )
    tables = json.loads(result.stdout)
    return {
        "launcher": tables["launcher"],
        "launcher.error": tables["errors"],
        "editor": {text: text for text in tables["editor"]},
        "editor.feedback": {text: text for text in FEEDBACK},
    }


def read_catalogs() -> dict:
    decoder = json.JSONDecoder()
    maps = {}
    entries = [
        ("launcher", LAUNCHER_FILE, 'STRINGS.ja = '),
        ("launcher.error", LAUNCHER_FILE, 'const LAUNCHER_JA_ERRORS = '),
        ("editor", EDITOR_FILE, 'const MAWE_JA_TEXT = '),
        ("editor.feedback", EDITOR_FILE, 'const MAWE_JA_FEEDBACK = '),
    ]
    for area, path, marker in entries:
        text = path.read_text(encoding="utf-8")
        values, _ = decoder.raw_decode(text.split(marker, 1)[1])
        maps[area] = values
    return maps


def write_catalogs(catalogs: dict) -> None:
    def literal(area: str) -> str:
        return json.dumps(catalogs[area], ensure_ascii=False, indent=2, sort_keys=True).replace("</", "<\\/")

    header = "// MAW 1.x Japanese UI. Edit via scripts/ja_ui_glossary.py.\n"
    LAUNCHER_FILE.write_text(
        f"{header}STRINGS.ja = {literal('launcher')};\n\n"
        f"const LAUNCHER_JA_ERRORS = {literal('launcher.error')};\n", encoding="utf-8", newline="\n",
    )
    EDITOR_FILE.write_text(
        f"{header}const MAWE_JA_TEXT = {literal('editor')};\n\n"
        f"const MAWE_JA_FEEDBACK = {literal('editor.feedback')};\n", encoding="utf-8", newline="\n",
    )


def row_id(area: str, key: str) -> str:
    if area.startswith("editor"):
        key = hashlib.sha256(key.encode()).hexdigest()[:20]
    return f"{area}:{key}"


def tokens(text: str) -> Counter:
    return Counter(TOKEN.findall(text))


def validate(area: str, key: str, original: str, translation: str) -> None:
    if tokens(original) != tokens(translation):
        raise ValueError(f"{row_id(area, key)}: placeholders changed, expected {dict(tokens(original))!r}")
    if Counter(RENDER_MARKER.findall(original)) != Counter(RENDER_MARKER.findall(translation)):
        raise ValueError(f"{row_id(area, key)}: reserved editor render marker changed")
    if HTML_TAG.findall(original) != HTML_TAG.findall(translation):
        raise ValueError(f"{row_id(area, key)}: HTML tags or attributes changed")


def location(area: str, key: str, template: str) -> str:
    if area == "editor.feedback":
        return FEEDBACK[key]
    if area == "editor":
        if key in template:
            return "编辑器 → 主界面／设置"
        return "编辑器 → 菜单／按键提示／其他"
    if area == "launcher.error":
        return "启动器 → 错误提示"
    for prefix, title in (
        (("settings_", "lang_"), "设置"), (("batch_",), "批量任务"),
        (("toolbox_", "llm_"), "工具箱"), (("local_", "ocr_", "alignment_"), "本地模型／OCR"),
        (("server_", "open_editor", "start_server"), "打开编辑器"),
        (("release_", "update_"), "更新检查"),
    ):
        if key.startswith(prefix):
            return f"启动器 → {title}"
    return "启动器 → 导入／识别／输出"


def run(export_path: Path | None, import_path: Path | None) -> None:
    source = source_tables()
    catalogs = read_catalogs()
    for area, entries in catalogs.items():
        for key, value in entries.items():
            if key not in source[area]:
                raise ValueError(f"{row_id(area, key)}: no longer in the 1.x source table")
            validate(area, key, source[area][key], value)

    template = (ROOT / "web/editor-template.html").read_text(encoding="utf-8")
    known = {
        row_id(area, key): (area, key, original)
        for area in NAMES for key, original in sorted(source[area].items())
    }
    if export_path:
        with export_path.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(FIELDS)
            for ident, (area, key, original) in known.items():
                draft = catalogs[area].get(key, "")
                notes = "有初稿，待审校" if draft else "待译，应用内回退到既有文案"
                if tokens(original):
                    notes += "；保留 " + " ".join(sorted(tokens(original).elements()))
                writer.writerow((ident, location(area, key, template), original, draft, notes))
    if import_path:
        seen = set()
        with import_path.open(encoding="utf-8-sig", newline="") as stream:
            rows = csv.DictReader(stream)
            if rows.fieldnames != list(FIELDS):
                raise ValueError("CSV headers have changed; use a freshly exported glossary")
            for row in rows:
                ident, draft = row["ID"], row["日语初稿"]
                if ident not in known or ident in seen or None in row or draft is None:
                    raise ValueError(f"Unknown, duplicate or malformed CSV row: {ident!r}")
                seen.add(ident)
                area, key, original = known[ident]
                if row["中文原文"] != original:
                    raise ValueError(f"{ident}: source text changed; export a fresh glossary")
                if draft.strip():
                    validate(area, key, original, draft)
                    catalogs[area][key] = draft
                # Blank cells are not deletions; partial worksheets are fine.
        write_catalogs(catalogs)
    print(" · ".join(f"{area}: {len(catalogs[area])}/{len(source[area])}" for area in NAMES))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument("--export", type=Path, metavar="CSV")
    operation.add_argument("--import", dest="import_path", type=Path, metavar="CSV")
    args = parser.parse_args()
    try:
        run(args.export, args.import_path)
    except subprocess.CalledProcessError as error:
        parser.exit(1, f"Cannot read source tables; check installed Node dependencies.\n{error.stderr or error}\n")
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
