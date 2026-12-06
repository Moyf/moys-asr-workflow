"""Build a disposable website sample using the same renderer as /editor/."""

import argparse
import base64
import io
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import wave

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from edit import get_app_version, render_editor_page  # noqa: E402
from maw.waveform import extract_waveform  # noqa: E402

# Original instructional copy. Synthesize the media at build time; never read a
# developer's projects, configuration, microphone, or local media collection.
LINES = (
    (500, "Welcome to the subtitle workbench.", "欢迎来到字幕工作台。"),
    (3900, "Drag a subtitle edge to change its timing.", "拖动字幕边缘，调整它的时间。"),
    (7800, "Press play to check the result.", "点播放，检查时间对不对。"),
    (11200, "Then undo, or export your subtitles.", "然后撤销，或者导出字幕。"),
)
RATE = 16000
DURATION = 15
# The document is put in an opaque sandbox by the website. Supply ephemeral
# storage so the real editor can still use its unmodified preference code.
TRIAL_HEAD = """<head>
<meta name="maw-website-trial" content="1">
<style>
.row-actions :is(#new-project, #open-project, #import-dropdown, #download-json,
                #extra-export-dropdown, #download-full-ass) { display: none; }
</style>
<script>
for (const [key, seed] of [
  ['localStorage', [['moy.asr.editor.onboarding.v1', 'skipped']]],
  ['sessionStorage', []],
]) {
  const values = new Map(seed);
  Object.defineProperty(window, key, {value: {
    getItem: name => values.get(String(name)) ?? null,
    setItem: (name, value) => values.set(String(name), String(value)),
    removeItem: name => values.delete(String(name)),
  }});
}
</script>
"""


def build_audio(destination: Path) -> list[int]:
    pcm = bytearray(DURATION * RATE * 2)
    ends = []
    for index, (start, line, _) in enumerate(LINES):
        result = subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
             f"flite=text='{line}':voice=slt", "-ar", str(RATE), "-ac", "1", "-f", "wav", "pipe:1"],
            check=True, capture_output=True, timeout=15,
        )
        with wave.open(io.BytesIO(result.stdout)) as source:
            frames = source.readframes(DURATION * RATE)
        offset = start * RATE * 2 // 1000
        end = start + len(frames) * 1000 // (RATE * 2)
        limit = LINES[index + 1][0] if index + 1 < len(LINES) else DURATION * 1000
        if not frames or end >= limit:
            raise ValueError(f"Trial narration line {index + 1} does not fit its slot")
        pcm[offset:offset + len(frames)] = frames
        ends.append(end - 350 if index == 0 else end)
    with wave.open(str(destination), "wb") as sample:
        sample.setparams((1, 2, RATE, DURATION * RATE, "NONE", "not compressed"))
        sample.writeframes(pcm)
    return ends


def build_trial(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="maw-website-trial-") as directory:
        sample = Path(directory) / "sample.wav"
        ends = build_audio(sample)
        # The waveform is calculated from the actual narration, not a drawing.
        waveform = extract_waveform(sample)
        waveform.pop("source", None)
        # The isolated iframe has no access to the private preview's cookies.
        # The parent fetches the editor document; audio must not make a second
        # authenticated request directly from the iframe.
        audio = base64.b64encode(sample.read_bytes()).decode("ascii")
    for lang, label, text_index in (("zh", "官网试玩", 2), ("en", "Website trial", 1)):
        project = {
            "segments": [
                {"start": line[0], "end": end, "text": line[text_index], "items": []}
                for line, end in zip(LINES, ends, strict=True)
            ],
            "media": "sample.wav",
            "language": lang,
            "waveform": waveform,
            "media_metadata": {"duration_ms": DURATION * 1000},
        }
        editor = render_editor_page(
            title=f"MAWE · {label}",
            media_html=f'<audio id="player" preload="metadata" src="data:audio/wav;base64,{audio}"></audio>',
            data_json=json.dumps(project, ensure_ascii=False),
            filename_base_json='"maw-demo"',
            stickers_json="[]",
            sticker_root_json='""',
            ui_language_json=json.dumps("zh-CN" if lang == "zh" else "en"),
            app_version=f"v{get_app_version()}",
            json_display=label,
            json_name_class="",
            media_name_display="sample.wav",
            media_name_title="",
            media_name_class="",
        )
        if "<head>" not in editor:
            raise ValueError("Could not insert isolated trial settings before editor startup")
        # This is not a navigable editor page. The website loads it as text and
        # runs it only inside a frame without same-origin privileges.
        (output / f"editor-{lang}.txt").write_bytes(
            editor.replace("<head>", TRIAL_HEAD, 1).encode("utf-8")
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Directory for generated trial assets")
    args = parser.parse_args()
    build_trial(args.output)
