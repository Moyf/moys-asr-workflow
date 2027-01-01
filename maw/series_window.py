"""Restricted native window for the Launcher series workflow."""

from __future__ import annotations

import json
import threading
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path

from maw import series_review as review
from maw.app_paths import default_app_data_root
from maw.assistant_memory import _library_lines, hotword_scope, scoped_library, topic_names
from maw.combo_validation import validate_requirements
from maw.media import VIDEO_EXTENSIONS, resolve_project_media
from maw.postprocess_io import SourceChangedError, read_project, verify_source
from maw.review_terms import _directory, _publish_text
from maw.series_review import ReviewError

_OPEN = threading.Lock()


def open_review(host, form):
    import webview

    with _OPEN:
        old = getattr(host, "_series", None)
        if old and old._window and not old._window.events.closed.is_set():
            old._window.restore()
            old._window.show()
            return {"ok": True}
        if old and old._busy:
            return {"ok": False, "detail": "上一期仍在处理，请稍后再试。"}
        page = host.paths.root / "web" / "series" / "index.html"
        if not page.is_file():
            return {"ok": False, "detail": "缺少系列精校页面。"}
        api = SeriesWindow(host, form, page.as_uri())
        window = webview.create_window("MAW · 系列精校", url=api._url, js_api=api,
                                       width=1210, height=860, min_size=(760, 600), text_select=True)
        if window is None:
            return {"ok": False, "detail": "无法创建系列精校窗口。"}
        api._window = window
        host._series = api

        def closing():
            if api._busy:
                window.minimize()
                return False
            if api._allow_close:
                api._form = {}
                return
            # Do not block the native UI thread on a pending bridge call.
            threading.Thread(target=api._request_close, daemon=True).start()
            return False

        window.events.closing += closing
        return {"ok": True}


class SeriesWindow:
    def __init__(self, host, form, url):
        self._host = host
        self._form = form
        self._url = url
        self._window = None
        self._media = Path(form["mediaPath"]).resolve() if form.get("mediaPath") else None
        self._root = default_app_data_root() / "series"
        self._catalog = self._root / "catalog.json"
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._busy = False
        self._status = {"steps": {}}
        self._source = self._source_id = self._project = self._digest = None
        self._frame = None
        self._draft = None
        self._media_id = None
        self._providers = []
        self._ocr = {}
        self._diff = []
        self._suggestions = []
        self._scope = None
        self._allow_close = False
        self._children = []
        self._pending_commit = None
        self._checkpoints = {}
        self._operation = ""
        self._options = {}
        self._terms = []
        self._warning = []

    def _request_close(self):
        if self._trusted():
            self._window.run_js("window.flushSeriesAndClose?.()")

    def _register(self, event):
        with self._lock:
            if self._stop.is_set():
                event.set()
            else:
                self._children.append(event)

    def _trusted(self):
        from maw.gui_web import _launcher_url_matches

        window = self._window
        return bool(window and self._host._is_trusted_launcher_source() and window.original_url == self._url
                    and _launcher_url_matches(window.get_current_url(), window.real_url))

    def call(self, action, data):
        """The only JS entry. No paths, endpoints or service credentials from the child."""
        try:
            if not self._trusted():
                return {"ok": False, "detail": "请从启动器重新打开。"}
            with self._lock:
                if action == "status":
                    return {"ok": True, "busy": self._busy, **self._status, "steps": dict(self._status.get("steps", {}))}
                if action == "stop":
                    self._stop.set()
                    for event in self._children:
                        event.set()
                    if self._operation:
                        self._host.cancel_media_tool({"operationId": self._operation})
                    return {"ok": True}
                if self._busy:
                    raise ReviewError("任务正在处理。")
                if action == "close":
                    self._allow_close = True
                    threading.Thread(target=self._window.destroy, daemon=True).start()
                    return {"ok": True}
                return {"ok": True, **self._handle(action, data)}
        except (ReviewError, SourceChangedError) as error:
            return {"ok": False, "detail": str(error)}
        except Exception:
            return {"ok": False, "detail": "操作未完成，请检查文件权限、内容、字数或模型设置。"}

    def _library(self):
        library = self._host.get_hotwords({})
        if not library.get("ok"):
            raise ReviewError("无法读取热词库。")
        return library

    def _info(self):
        library = self._library()
        topics = list(dict.fromkeys(k for k, _, _ in _library_lines(library["text"]) if k))
        media = self._media
        options = self._host.get_ocr_term_options({"mediaPath": str(media or "")})
        self._providers = options.get("providers", [])
        catalog = review.document(self._catalog)
        if media and media.is_file() and not self._media_id:
            self._media_id = review.identity(media)
        form = self._form
        plan = form.get("seriesMulti") or {}
        return {"video": bool(media and media.suffix.lower() in VIDEO_EXTENSIONS),
                "media": media.name if self._media_id else "", "source": self._source.name if self._source else "",
                "topics": topics, "library": library, "profiles": catalog.get("profiles", []),
                "history": catalog.get("history", []), "linked": form.get("hotwordScope", {}),
                "providers": self._providers, "cache": options.get("hasCache", False),
                "track": form.get("audioTrack"), "model": f'{form.get("providerId")} / {form.get("modelId")}',
                "models": [f'{m["providerId"]} / {m["modelId"]}' for m in plan.get("models", [])],
                "test": bool(form.get("testRun")), "saved": self._saved()}

    def _key(self):
        return self._media_id or self._source_id

    def _load_source(self, path):
        source_id = review.identity(path)
        project, digest = review.read_input(path)
        if source_id != review.identity(path):
            raise ReviewError("读取时字幕发生变化，请重新导入。")
        self._check_binding(path, project)
        self._source, self._source_id = path, source_id
        self._project, self._digest = project, digest

    def _check_binding(self, path, project):
        if self._media_id and path.suffix.lower() == ".mosp" and project.get("media"):
            resolution = resolve_project_media(path, project)
            if not resolution.loadable or resolution.resolved_path.resolve() != self._media:
                raise ReviewError("工程关联的媒体与启动器选择不一致或无法确认，请重新选择对应的媒体或字幕。")

    def _check_inputs(self, *, full=True):
        if self._media_id and review.identity(self._media) != self._media_id:
            raise ReviewError("视频已变化，请重新打开。")
        if self._source:
            if review.identity(self._source) != self._source_id:
                raise ReviewError("原字幕已变化，请重新导入。")
            if full:
                verify_source(self._source, self._digest)
                self._check_binding(self._source, self._project)

    def _saved(self):
        key = self._key()
        if not key:
            return None
        state = review.document(self._root / (key + ".json"))
        final = review.document(self._root / (key + ".final.json"))
        if state:
            return {"final": bool(final), "title": state["options"]["title"], "count": len(state["terms"]),
                    "source": state.get("source"), "complete": state.get("complete", False)}
        return None

    def _save(self, complete=False):
        key = self._key()
        if not key:
            raise ReviewError("请先选择素材。")
        self._check_inputs(full=complete)
        data = {"options": self._options, "terms": self._terms, "complete": complete,
                "source": self._source.name if self._source else "", "digest": self._digest}
        path = self._root / (key + ".json")
        if complete:
            review.document(self._root / (key + ".final.json"), lambda state: state.update(data))
        self._draft = review.document(path, lambda state: state.update(data))

    def _handle(self, action, data):
        if action == "info":
            return self._info()
        if action == "choose":
            from maw.gui_web import OPEN_DIALOG

            picked = self._window.create_file_dialog(OPEN_DIALOG, file_types=("字幕 (*.mosp;*.srt)",))
            if not picked:
                return {"cancelled": True}
            path = Path(picked[0]).resolve(strict=True)
            if path.suffix.lower() not in {".mosp", ".srt"}:
                raise ReviewError("请选择 MOSP 或 SRT。")
            self._load_source(path)
            self._status.pop("retryAnalysis", None)
            self._scope = self._draft = None
            self._frame = None
            self._terms = []
            self._suggestions = []
            self._diff = []
            return {"source": self._source.name if self._source else "", "saved": self._saved(),
                    "scope": (self._project or {}).get("hotword_scope")}
        if action == "resume":
            self._check_inputs()
            suffix = ".final.json" if data.get("final") else ".json"
            saved = review.document(self._root / (self._key() + suffix))
            if saved["digest"] and saved["digest"] != self._digest:
                raise ReviewError(f'请先选择原字幕「{saved["source"]}」，文件内容必须与上次一致。')
            library = self._library()
            opts = saved["options"]
            changed = review.reconcile_library(library["text"], saved["terms"], opts["topics"], opts["global"])
            opts["revision"] = library["revision"]
            self._suggestions = []
            self._status.pop("retryAnalysis", None)
            self._draft = saved
            self._options = saved["options"]
            self._options["ai"] = data.get("ai", "")
            self._terms = saved["terms"]
            self._frame = None
            self._scope = None
            return {"options": self._options, "terms": self._terms, "library": library, "changed": changed}
        if action == "frame":
            return self._read_frame(data.get("frame"))
        if action == "draft":
            self._status.pop("retryAnalysis", None)
            self._options["topics"] = topic_names(data["topics"])
            self._terms = data["terms"]
            self._scope = None
            self._save()
            return {}
        if action == "library":
            return self._host.save_hotwords({"revision": data["revision"], "text": data["text"]})
        if action == "start":
            options = data["options"]
            self._prepare(options)
            self._launch(self._analyze)
            return {}
        if action == "retryAnalysis" and self._status.get("retryAnalysis") and not self._scope:
            self._check_inputs()
            settings = self._settings()
            if settings.reasoning_mode != self._status["reasoning"]:
                raise ReviewError("推理设置已变化，请恢复原设置或重新核对任务。")
            self._launch(lambda: self._discover(settings))
            return {}
        if action == "save":
            return self._commit(data)
        if action in {"snapshot", "txt"} and self._draft:
            suffix = ".hotwords.json"
            content = json.dumps(self._draft, ensure_ascii=False, indent=2)
            if action == "txt":
                suffix = ".hotwords.txt"
                content = "\n".join(item["name"] for item in review.clean_terms(self._terms))
                if not content:
                    raise ReviewError("还没有可导出的标准词。")
            self._check_inputs()
            path = self._media if self._media_id else self._source
            with _directory(path.parent, create=False) as (fd, folder):
                target = path.with_name(path.name + suffix)
                if target.exists():
                    target = path.with_name(path.name + "." + uuid.uuid4().hex[:8] + suffix)
                _publish_text(target, fd, folder, None, content + "\n")
            return {"name": target.name}
        if action == "proof" and self._scope and self._project:
            self._check_inputs()
            self._suggestions = []
            self._launch(self._proof)
            return {}
        if action == "export" and self._scope and self._project:
            self._check_inputs(full=False)
            out = review.export_review(self._source, self._digest, self._project, self._suggestions,
                                       data["ids"], self._scope, media_path=self._media if self._media_id else None)
            return {"project": str(out.project_path), "srt": str(out.srt_path)}
        raise ReviewError("请先完成前一步。")

    def _read_frame(self, frame):
        from maw.terms.service import _source_id, restore_term_evidence

        unavailable = {"ok": False, "code": "ocr_term_frame_unavailable"}
        keys = ("sourceId", "generation", "frame")
        if not self._media_id or not self._media or not isinstance(frame, dict):
            return unavailable
        reference = tuple(frame.get(key) for key in keys)
        if not all(isinstance(value, str) and value for value in reference):
            return unavailable
        try:
            if not any(tuple(pic.get(key) for key in keys) == reference for term in self._terms
                       for pic in term.get("pic", ()) if isinstance(pic, dict)):
                return unavailable
            self._check_inputs()
            if reference[0] != _source_id(self._media.resolve(strict=True)):
                return unavailable
            if self._frame is None:
                # Resume restores terms, not the launcher's mutable last scan.
                # Read the saved source/generation lazily as the user opens evidence.
                self._frame = restore_term_evidence(self._media, cache_root=self._host._term_cache_root(),
                                                    source_id=reference[0], generation=reference[1])
            return {"image": self._frame.image(*reference)}
        except (OSError, ValueError, RuntimeError, TypeError, OverflowError, RecursionError):
            return unavailable

    def _prepare(self, options):
        if options["asr"] not in ("single", "multi", "both", "none"):
            raise ReviewError("请选择转写方式。")
        if options["asr"] in ("multi", "both") and not self._form.get("seriesMulti"):
            raise ReviewError("请在启动器配置多路模型后重新打开。")
        if options["asr"] != "none" or options["ocr"]:
            if not self._media_id or review.identity(self._media) != self._media_id:
                raise ReviewError("请在启动器选择视频后重新打开。")
        if options["ocr"] and self._media.suffix.lower() not in VIDEO_EXTENSIONS:
            raise ReviewError("音频没有画面，请取消画面提取。")
        review.validate_episode(options["words"])
        if not self._key():
            raise ReviewError("请在启动器选择视频，或在这里导入字幕。")
        if options["asr"] == "none" and self._source:
            self._check_inputs()
        if options["title"]:
            review.word(options["title"])
        validate_requirements(options["prompt"])
        library = self._library()
        if library["revision"] != options["revision"]:
            raise ReviewError("词库已在别处修改，请重新打开。")
        self._library_text = scoped_library(library["text"], self._base_scope(options))
        if options["asr"] != "none":
            self._source = self._source_id = self._project = self._digest = None
            self._diff = []
        self._options = options
        self._draft = None
        self._scope = None
        self._warning = []
        self._ocr = {}
        self._frame = None
        self._terms = []
        self._suggestions = []

    @staticmethod
    def _base_scope(opts):
        return hotword_scope({"include_global": opts["global"], "topics": opts["topics"], "words": opts["words"]})

    def _provider(self):
        return next((item for item in self._providers if item["id"] == self._options["ai"]), None)

    def _settings(self):
        from maw.gui_web import (_postprocess_values, is_llm_verified, preset_by_id)
        from maw.postprocess_llm import LlmSettings
        from maw import ai_batches

        item = self._provider()
        if not item:
            raise ReviewError("请先选择已验证的 AI 模型。")
        env = self._host.paths.env_path
        preset = preset_by_id(item["id"])
        values = _postprocess_values(env, preset.env_prefix)
        settings = LlmSettings(preset.id, values["apiKey"], values["baseUrl"] or preset.base_url,
                               values["model"] or preset.model, values["reasoningMode"],
                               batches=ai_batches.policy(env, preset.id))
        if (not is_llm_verified(env, preset.id) or settings.model != item["model"]
                or settings.base_url != item["baseUrl"]):
            raise ReviewError("AI 配置已变化，请重新打开核对。")
        return settings

    def _launch(self, work):
        self._warning = []
        self._children.clear()
        self._stop.clear()
        self._status = {"steps": {}}
        self._busy = True

        def run():
            try:
                result = work()
                if not self._stop.is_set():
                    self._status.update(result)
            except ReviewError as error:
                self._status["failure"] = str(error)
            except Exception:
                self._status["failure"] = "处理失败。请核对模型、素材、缓存与文件权限，已生成的原稿保留。"
            finally:
                if self._stop.is_set():
                    self._status["failure"] = "已停止，已生成的转写原稿和 OCR 缓存保留。"
                self._status["warnings"] = self._warning
                self._busy = False

        threading.Thread(target=run, daemon=True, name="series-review").start()

    def _progress(self, text):
        self._status["steps"]["整理"] = text

    def _recognize(self):
        form = {**self._form, "outputFormats": ["srt", "mosp"], "autoPostprocess": None,
                "generateHtml": False, "hotwordScope": self._base_scope(self._options),
                "hotwordRevision": self._options["revision"]}
        plan = form.pop("seriesMulti", None)
        if self._options["asr"] in ("multi", "both"):
            form["multiAsr"] = {**plan, "confirmed": True, "referee": "off"}
        delivery = Future()
        if self._stop.is_set():
            raise ReviewError("已停止。")
        started = self._host._start_transcription(form, delivery=delivery, register=self._register)
        if not started["ok"]:
            if started.get("code") == "multi_asr_invalid":
                detail = started.get("detail", "")
                if detail in {"参考热词最多 2000 字。", "热词最多 100 个，每个不超过 80 字符。"}:
                    raise ReviewError(detail + "请减少关联专题、本期补充或多路参考词，也可直接导入已有字幕。")
                raise ReviewError("请在启动器核对多路模型、热词和服务配置，再重新打开。也可导入已有字幕。")
            raise ReviewError("未开始转写，请检查启动器配置和后台任务。错误码 " + str(started.get("code", "")))
        paths = delivery.result()
        if not paths or not paths.get("jsonPath"):
            raise ReviewError("转写未完成，请查看启动器任务。")
        path = Path(paths["jsonPath"])
        self._load_source(path)
        sources = [read_project(Path(paths[key])) for key in sorted(paths) if key.startswith("asrSource")]
        if len(sources) > 1:
            from maw.asr_consensus import _differences

            self._diff = _differences(sources)
        if plan and self._options["asr"] != "single" and len(sources) <= len(plan["models"]):
            self._warning.append("部分转写来源未完成，请核对启动器分歧报告。")
        return path.name

    def _scan(self):
        self._operation = uuid.uuid4().hex
        request = {"operationId": self._operation, "mediaPath": str(self._media),
                   "cacheOnly": self._options["cache"]}
        if self._options["analyze"] and (provider := self._provider()):
            request.update(aiProvider=provider["id"], expectedBaseUrl=provider["baseUrl"],
                           expectedModel=provider["model"])
        try:
            if self._stop.is_set():
                raise ReviewError("已停止。")
            result = self._host._run_ocr_terms(request, register=self._register)
        finally:
            self._operation = ""
        if not result.get("ok"):
            if result.get("code") in {"ocr_runtime_missing", "ocr_model_missing"}:
                raise ReviewError("请在启动器安装 OCR 支持和模型，或仅读取已有画面缓存。")
            if self._options["cache"]:
                raise ReviewError("无法读取画面缓存，请检查素材或取消「仅读取已有画面缓存」后重新扫描。")
            raise ReviewError("请检查画面热词模型或扫描缓存。错误码 " + str(result.get("code", "")))
        self._ocr = result
        self._frame = self._host._term_evidence
        if result.get("aiStatus") in {"failed", "partial"} or result["scan"].get("truncated") or result["scan"].get("framesFailed"):
            self._warning.append("画面扫描或 AI 筛选部分完成，请核对此次候选。")
        return str(len(result["candidates"])) + " 个候选"

    def _context(self):
        return self._options["title"] + "\n" + self._options["prompt"]

    def _analyze(self):
        opts = self._options
        settings = self._settings() if opts["analyze"] else None
        steps = self._status["steps"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            tasks = {}
            for name, enabled, work in (("转写", opts["asr"] != "none", self._recognize),
                                        ("画面", opts["ocr"], self._scan)):
                if enabled:
                    steps[name] = "处理中"
                    tasks[pool.submit(work)] = name
            from concurrent.futures import as_completed

            for future in as_completed(tasks):
                name = tasks[future]
                try:
                    steps[name] = "完成 · " + future.result()
                except Exception as error:
                    steps[name] = "未完成"
                    self._warning.append(name + " · " + (str(error) if isinstance(error, ReviewError) else "处理失败"))
        if self._stop.is_set():
            return {}
        if not self._project and not self._ocr and tasks:
            raise ReviewError("没有可用结果，请检查失败步骤。")
        return self._discover(settings)

    def _discover(self, settings):
        self._progress("交叉核对候选")
        warnings = []
        if settings and self._project:
            self._status.update(retryAnalysis=True, reasoning=settings.reasoning_mode)
        terms = review.discover(self._project, self._diff, self._ocr, self._library_text,
                                settings, self._context(), self._stop, self._progress, self._options["words"],
                                checkpoints=self._checkpoints.setdefault("discover", {}), warnings=warnings)
        self._warning.extend(warnings)
        for i, term in enumerate(terms, 1):
            term["id"] = i
            for frame in term["pic"]:
                frame.update(sourceId=self._ocr["sourceId"], generation=self._ocr["generation"])
        if self._stop.is_set():
            return {}
        self._terms = terms
        self._save()
        self._status["retryAnalysis"] = bool(warnings)
        self._progress("部分完成" if warnings else "完成")
        return {"terms": terms, "partial": bool(warnings), "source": self._source.name if self._source else ""}

    def _commit(self, data):
        self._check_inputs()
        terms = data["terms"]
        if any(t["g"] == "ask" for t in terms):
            raise ReviewError("还有待确认的词条。")
        library = self._library()
        retry = self._pending_commit == (self._key(), self._digest, data["revision"], library["revision"],
                                         terms, data["topics"])
        if not retry and library["revision"] != data["revision"]:
            raise ReviewError("长期词库已更改，请重新打开后核对。")
        opts = self._options
        opts["topics"] = topic_names(data["topics"])
        text, scope, additions = review.plan_library(library["text"], terms, opts["topics"],
                                                      opts["global"])
        if data.get("preview"):
            return {"additions": additions, "words": scope["words"]}
        self._scope = None
        self._terms = terms
        self._save()
        if additions:
            library = self._host.save_hotwords({"text": text, "revision": library["revision"]})
            if not library["ok"]:
                raise ReviewError(library.get("detail", "词库未更新，请检查长度和版本。"))
            self._pending_commit = (self._key(), self._digest, data["revision"], library["revision"],
                                    terms, data["topics"])
        self._suggestions = []
        opts["revision"] = library["revision"]

        def update(catalog):
            title = opts["title"]
            if title:
                profiles = catalog.setdefault("profiles", [])
                profiles[:] = [p for p in profiles if p["title"] != title]
                profiles.insert(0, {k: opts[k] for k in ("title", "topics", "global", "prompt", "ocr", "asr")})
            history = catalog.setdefault("history", [])
            history[:] = [row for row in history if row["key"] != self._key()]
            history.insert(0, {"key": self._key(), "title": title, "file": (self._media or self._source).name,
                               "count": len(list(review.clean_terms(terms)))})
        try:
            self._save(complete=True)
            review.document(self._catalog, update)
        except Exception as error:
            prefix = "长期词库已更新。" if additions or retry else ""
            raise ReviewError(prefix + "本期归档未完成，请再次确认保存以补全记录。") from error
        self._pending_commit = None
        self._scope = scope
        return {"library": library}

    def _proof(self):
        self._suggestions = review.proofread(self._project, self._terms, self._context(), self._settings(),
                                             self._stop, self._progress,
                                             checkpoints=self._checkpoints.setdefault("proof", {}),
                                             warnings=self._warning)
        return {"changes": self._suggestions, "partial": bool(self._warning)}
