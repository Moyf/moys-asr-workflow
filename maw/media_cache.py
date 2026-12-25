"""媒体派生缓存生成编排：波形、reapeaks 与原视频画面缓存。

各 provider CLI 的 ``--with-waveform`` 统一走这里，避免逐个 CLI 重复
``waveform.embed_waveform`` / ``quapeaks.generate_for_media`` 的调用与
日志样板。本模块只做编排，具体算法仍由 waveform / reapeaks 各自负责。
"""

from __future__ import annotations

import os
import struct
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from maw import mopeaks, quapeaks
from maw.project_io import INLINE_CACHE_KEYS as CACHE_KEYS
from maw.waveform import embed_waveform, media_signature


@dataclass
class MediaCacheResult:
    """一次媒体缓存编排的结果。

    波形失败不阻断 reapeaks，反之亦然；两者任一失败都不阻断工程写出。
    """

    project: dict[str, Any]
    waveform_error: Exception | None = None
    reapeaks_path: Path | None = None
    thumbnail_cache: dict[str, Any] | None = None
    thumbnail_error: Exception | None = None


# 生成后需要合并进最终工程的缓存键。CLI 在临时目录存活期内先调用
# embed_media_caches，工程其余字段（segments 等）后处理完成后再合并，
# 避免缓存生成被挪到临时目录清理之后（v1.4.0 后回归的根因）。
# 缓存键的定义在 maw.project_io（落盘剥离的同一份清单）；运行态照旧合并，
# 落盘边界才剥离。


def merge_media_caches(
    target: dict[str, Any], result: MediaCacheResult
) -> dict[str, Any]:
    """把 ``result.project`` 里生成的缓存与音轨选择合并进 ``target`` 工程。"""
    for key in CACHE_KEYS:
        if key in result.project:
            target[key] = result.project[key]
    result_metadata = result.project.get("media_metadata")
    if isinstance(result_metadata, dict) and "selected_audio_track" in result_metadata:
        target_metadata = target.get("media_metadata")
        merged_metadata = dict(target_metadata) if isinstance(target_metadata, dict) else {}
        merged_metadata["selected_audio_track"] = result_metadata["selected_audio_track"]
        target["media_metadata"] = merged_metadata
    return target


def _persist_mopeaks_fallback(
    payload: dict[str, Any],
    media_path: Path,
    *,
    audio_track: int = 0,
    default_audio_track: int = 0,
) -> None:
    """内核那一档没成，就把自研波形写进 mopeaks（纯 Python，不需要内核）。"""
    hit = mopeaks.load_mopeaks_hit(
        media_path,
        audio_track=audio_track,
        default_audio_track=default_audio_track,
    )
    if hit is not None and hit.kind == "exact":
        return  # 已有有效回退档，不必白写一遍
    try:
        written = mopeaks.save_mopeaks(
            payload,
            media_path,
            audio_track=audio_track,
            default_audio_track=default_audio_track,
        )
    except (OSError, mopeaks.MopeaksError) as exc:
        print(f"[mopeaks] 回退缓存写入失败: {exc}")
        return
    print(f"[mopeaks] 自研波形已回退到二进制 sidecar: {written.name}")


def _keyframes_duration_limit_from_env() -> float | None:
    """快速测试经 ``MAW_MEDIA_KEYFRAMES_LIMIT``（秒）传入的画面缓存时长上限。"""
    raw = os.environ.get("MAW_MEDIA_KEYFRAMES_LIMIT", "").strip()
    if not raw:
        return None
    try:
        limit = float(raw)
    except ValueError:
        print(f"[thumbnails] 忽略无效的画面缓存时长上限: {raw}")
        return None
    if limit <= 0:
        print(f"[thumbnails] 忽略非正数的画面缓存时长上限: {raw}")
        return None
    # 与音频截断同一语义：只生成媒体开头 N 秒，日志说明一次，便于对照帧数。
    print(f"[thumbnails] 快速测试：画面缓存只生成前 {limit:g} 秒")
    return limit


def embed_media_caches(
    project: dict[str, Any],
    media_path: Path | str,
    *,
    source_media_path: Path | str | None = None,
    generate_spectral: bool = False,
    generate_keyframes: bool = True,
    generate_thumbnails: bool = True,
    ffmpeg_bin: str | None = None,
    audio_track: int = 0,
    default_audio_track: int = 0,
    decode_audio_track: int | None = None,
    cancel=None,
    thumbnail_progress=None,
) -> MediaCacheResult:
    """嵌入波形缓存并生成 .ReaPeaks 缓存（best-effort）。

    ``audio_track`` 是工程和缓存身份中的逻辑轨道编号；``decode_audio_track``
    是 ``media_path`` 实际解码的轨道编号。转写流程通常先把用户选中的
    视频轨道提取成单轨临时 WAV，此时逻辑编号仍需保留为用户选择的编号，
    但临时 WAV 的解码编号必须是 0。

    ``source_media_path`` 是工程里记录的原始媒体，也就是编辑器将要打开的那份
    文件：源媒体可解码时，两份缓存的来源签名、``.ReaPeaks`` 的落点都指向它，
    因此临时目录被清理后服务器仍能从源媒体旁读到缓存。``media_path`` 是调用方
    手头的派生文件（测试模式的 2 分钟临时音频、本地 ASR 的 16 kHz 单声道提取），
    只在源媒体已不可读时充当解码兜底；此时缓存必须保留派生文件的真实签名，不能
    被当作源媒体的缓存。

    解码一律优先源媒体：缓存会记住被解码文件的采样率与声道数，头部没有地方
    记录"这些数据其实来自另一个文件"，用派生文件取峰会把整条时间轴重新定基
    （16 kHz 的 peak 率不是整数，取整后误差随播放位置线性累积）并让尾部失去
    覆盖。

    波形失败仅警告、reapeaks 失败仅跳过，与既有降级语义一致。
    视频缩略图仅从原始 source_media_path 生成，独立保存，不进入工程 payload。
    纯音频跳过，缩略图失败不阻断字幕保存。取消信号只控制画面缓存子任务。
    ``generate_spectral`` 关闭时仍生成 reapeaks wave 层，但跳过频谱 FFT
    与工程内的 spectral payload。

    ``generate_keyframes`` 关闭（或环境变量 ``MAW_MEDIA_KEYFRAMES=0``，Launcher
    用它把「生成缩略图」开关穿透转写子进程边界）时跳过整个画面缓存阶段，关键帧
    底图与精确网格都不生成；``generate_thumbnails`` 关闭（或环境变量
    ``MAW_MEDIA_THUMBNAILS=0``）时只跳过精确网格阶段。环境变量
    ``MAW_MEDIA_KEYFRAMES_LIMIT``（秒数，快速测试与音频截断共用同一上限）把
    两个阶段都限制在媒体前 N 秒，与转写范围一致；编辑器仍可按可见区需求补帧。
    已有缓存帧与已保存的
    画面带显示偏好不变；无缓存帧且未保存显示偏好时，编辑器画面带默认隐藏，
    用户手动开启后仍可按需补帧（按需路径不读取这些开关）。
    """
    if not isinstance(audio_track, int) or isinstance(audio_track, bool) or audio_track < 0:
        raise ValueError("audio_track must be a non-negative integer")
    if (
        not isinstance(default_audio_track, int)
        or isinstance(default_audio_track, bool)
        or default_audio_track < 0
    ):
        raise ValueError("default_audio_track must be a non-negative integer")
    if decode_audio_track is not None and (
        not isinstance(decode_audio_track, int)
        or isinstance(decode_audio_track, bool)
        or decode_audio_track < 0
    ):
        raise ValueError("decode_audio_track must be a non-negative integer")

    cache_path = Path(media_path)
    source_path = (
        Path(source_media_path) if source_media_path is not None else cache_path
    )
    # 与 quapeaks.generate_for_media 同一策略：源媒体可读就解码源媒体，
    # 派生文件只在源不可用（或解不出音频）时兜底。
    decode_path = cache_path
    if source_path != cache_path and source_path.is_file():
        decode_path = source_path
    if decode_audio_track is None:
        decode_audio_track = audio_track if decode_path == source_path else 0
    print("[waveform] 正在生成波形缓存...")
    waveform_result = embed_waveform(
        project,
        decode_path,
        ffmpeg_bin=ffmpeg_bin,
        audio_track=decode_audio_track,
    )
    if (
        waveform_result.error is not None
        and decode_path != cache_path
        and cache_path.is_file()
    ):
        print(
            "[waveform] 源媒体解码失败，改用派生文件生成缓存: "
            f"{decode_path.name} -> {cache_path.name}"
        )
        decode_path = cache_path
        waveform_result = embed_waveform(
            project,
            decode_path,
            ffmpeg_bin=ffmpeg_bin,
            audio_track=0,
        )
    project = waveform_result.project
    raw_metadata = project.get("media_metadata")
    metadata = dict(raw_metadata) if isinstance(raw_metadata, dict) else {}
    metadata["selected_audio_track"] = audio_track
    project["media_metadata"] = metadata
    if waveform_result.error is None:
        payload = project.get("waveform")
        if payload is not None:
            payload["audio_track"] = audio_track
            # embed_waveform 已按实际解码文件写入签名。这里重新取一次同一文件的
            # 签名，明确禁止回退到派生文件后把它伪装成源媒体缓存。
            payload["source"] = media_signature(decode_path)
            print(
                f"[waveform] 已生成波形缓存: {payload['peak_count']} peaks "
                f"({payload['peaks_per_second']}/秒)"
            )
    else:
        print(f"[waveform] 警告: {waveform_result.error}；已跳过波形缓存")

    project.pop("spectral", None)
    if generate_spectral:
        print("[reapeaks] 正在生成波形和频谱缓存（可能需要一些时间）……")
    else:
        print("[reapeaks] 正在生成波形缓存（已跳过频谱计算）……")
    # 自研波形的落点：优先 .quapeaks 的自研层（与 wave / spectral 同容器，
    # 读取端解析一次全拿到），拿不到时回退 mopeaks。
    waveform_payload = project.get("waveform")
    self_peaks = (
        quapeaks.self_peaks_from_payload(waveform_payload)
        if isinstance(waveform_payload, dict)
        else None
    )
    reapeaks_path = quapeaks.generate_for_media(
        cache_path,
        ffmpeg_bin=ffmpeg_bin,
        include_spectral=generate_spectral,
        source_media_path=source_path,
        audio_track=audio_track,
        cache_audio_track=audio_track,
        default_audio_track=default_audio_track,
        self_peaks=self_peaks,
    )
    if reapeaks_path is not None:
        cache_kind = "波形和频谱缓存" if generate_spectral else "波形缓存"
        print(f"[reapeaks] 已生成{cache_kind}: {reapeaks_path.name}")
        # generate_for_media 可能在源媒体解码失败后退回派生文件。根据头部
        # provenance 识别真实解码来源，避免嵌入层用源媒体签名覆盖派生数据。
        reapeaks_media_path: Path | None = None
        for candidate in (source_path, cache_path):
            if quapeaks._reapeaks_matches_media(reapeaks_path, candidate):
                reapeaks_media_path = candidate
                break
        if reapeaks_media_path is None:
            print("[reapeaks] 警告: 生成缓存的来源已变化，已跳过波形层与频谱缓存")
        else:
            try:
                if generate_spectral:
                    spectral = quapeaks.extract_spectral_payload(
                        reapeaks_path,
                        reapeaks_media_path,
                        audio_track=audio_track,
                    )
                    if spectral is not None:
                        project["spectral"] = spectral
                        print(f"[spectral] 已生成频谱缓存: {spectral['peak_count']} 频谱点")
                reapeaks_wave = quapeaks.extract_waveform_payload(
                    reapeaks_path,
                    reapeaks_media_path,
                    audio_track=audio_track,
                )
                if reapeaks_wave is not None:
                    project["waveform_reapeaks"] = reapeaks_wave
                    print(f"[reapeaks-wave] 已生成波形层缓存: {reapeaks_wave['peak_count']} peaks")
            except (OSError, ValueError, IndexError, struct.error) as error:
                print(f"[reapeaks] 警告: 无法读取已生成缓存: {error}")
    elif not source_path.exists() and not cache_path.exists():
        # 常见于调用方把生成挪到了临时目录清理之后；明确指出真实原因，
        # 避免「缺少 ffmpeg 或 numpy」的误导。
        print(f"[reapeaks] 警告: 缓存媒体不存在，已跳过生成: {source_path}")
    else:
        print("[reapeaks] 已跳过频谱缓存生成（原因见上方 [reapeaks] 日志）")
    # 回退档判据只有一个问题：当前媒体的自研波形已经在容器里了吗？
    # 没装内核 / 内核抛错 / 产物自检不过 / 压根没生成 —— 四种成因共用
    # 这一条路径，调用方不需要数标志位。
    # 回退档的落点与签名都用 decode_path —— 它就是本次**真正解码过的那个文件**
    # （源媒体不可解时是派生 WAV，与上面 payload["source"] = media_signature(decode_path)
    # 同一个口径）。原先按 payload["source"]["name"] 比 basename 来猜，在源媒体与
    # 临时派生媒体**同名不同目录**时会猜错：缓存被写进临时目录，with 块一退出就随
    # 目录一起消失，等于白算一次，而且现场看不出来。
    if self_peaks is not None and isinstance(waveform_payload, dict):
        if quapeaks.find_self_wave_container(
            decode_path,
            audio_track=audio_track,
            default_audio_track=default_audio_track,
        ) is None:
            _persist_mopeaks_fallback(
                waveform_payload,
                decode_path,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
            )
    if not project.get("waveform") and not project.get("waveform_reapeaks"):
        print("[waveform] 未生成可用波形缓存")
    thumbnail_manifest = None
    thumbnail_error = None
    if generate_keyframes and os.environ.get("MAW_MEDIA_KEYFRAMES", "1") == "0":
        # 「生成缩略图」开关与 ``MAW_MEDIA_THUMBNAILS`` 同一套穿透模式：转写子
        # 进程经环境变量传递；进程内调用方不经环境变量，由参数（或默认值）控制。
        generate_keyframes = False
    if generate_thumbnails and os.environ.get("MAW_MEDIA_THUMBNAILS", "1") == "0":
        # 「生成高精度画面预览图」开关经子进程环境变量穿透转写管线，各 provider
        # CLI 无需逐一透传；关键帧底图不受它影响，总是生成。
        generate_thumbnails = False
    if not generate_keyframes:
        # 总开关关闭：关键帧底图与高精度网格都不生成。跳过不是错误，返回与
        # build_base 无视频画面时一致的 None，下游无需区分。
        print("[thumbnails] 已按设置跳过画面缓存生成")
        return MediaCacheResult(
            project=project,
            waveform_error=waveform_result.error,
            reapeaks_path=reapeaks_path,
            thumbnail_cache=None,
            thumbnail_error=None,
        )
    # 限长解析放在开关早退之后：总开关关闭时不再打印「只生成前 N 秒」的
    # 矛盾日志。
    duration_limit_sec = _keyframes_duration_limit_from_env()
    try:
        from maw.thumbnail_jobs import build_base
        from maw import thumbnail_cache
        if source_path.is_file():
            # Bound cleanup to registered, inactive derived files; protect this task's
            # current candidates before checking a potentially old valid cache hit.
            current = [*thumbnail_cache.base_candidates(source_path),
                thumbnail_cache.cache_root()/"bases"/(thumbnail_cache._source_key(source_path)+".mothumbs")]
            cleaned = thumbnail_cache.cleanup_registered(inactive_before=time.time()-30*86400,
                limit=8, exclude_paths=current)
            if cleaned["removed_count"]:
                print(f"[thumbnails] 已回收 {cleaned['removed_count']} 份过期画面缓存")
        # Original video only: a derived WAV is never a thumbnail fallback.
        # Normal Launcher/CLI callers use stdout, captured by their existing log UI.
        # Keep explicit callbacks unchanged for embedded callers.
        progress = thumbnail_progress if thumbnail_progress is not None else lambda message: print(message, flush=True)
        thumbnail_manifest = build_base(source_path, cancel=cancel,
            progress=progress, ffmpeg_path=ffmpeg_bin, exact=generate_thumbnails,
            duration_limit_sec=duration_limit_sec)
        if thumbnail_manifest is not None:
            if thumbnail_manifest.get("cache_hit"):
                print("[thumbnails] 已复用原视频画面缓存")
            elif thumbnail_manifest.get("state") == "unavailable":
                print("[thumbnails] 无视频画面，已跳过")
            elif thumbnail_manifest.get("tier") == "keyframes":
                note = "" if generate_thumbnails else "（已按设置跳过高精度画面预览图）"
                print(f"[thumbnails] 关键帧底图完成：{thumbnail_manifest.get('keyframe_count', 0)} 格{note}")
            else:
                status = thumbnail_manifest.get("state", "ready")
                persisted = "已保存" if thumbnail_manifest.get("persisted", True) else "仅本次会话"
                print(f"[thumbnails] 原视频画面缓存: {status}（{persisted}）")
    except Exception as error:
        thumbnail_error = error
        print(f"[thumbnails] 警告: {error}；已跳过画面缓存")
    return MediaCacheResult(
        project=project,
        waveform_error=waveform_result.error,
        reapeaks_path=reapeaks_path,
        thumbnail_cache=thumbnail_manifest,
        thumbnail_error=thumbnail_error,
    )
