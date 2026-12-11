"""Read-only, on-demand inventory of known repositories and observed snapshot revisions."""
from __future__ import annotations

import re
import stat
from pathlib import Path

from maw import cohere_platform
from maw.alignment_models import FIRERED_ASR2_CTC_MODEL_ID, find_alignment_model_path
from maw.gui_config import ModelConfig
from maw.hub_download import modelscope_repo_id
from maw.local_models import _huggingface_repo_paths, _modelscope_cache_roots, _modelscope_repo_candidates
from maw.punctuation import CT_PUNC_MODEL_REF

_SHA = re.compile(r"[a-fA-F0-9]{40}\Z")


def _link(p: Path) -> bool:
    return p.is_symlink() or bool(getattr(p.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _clean_route(path: Path) -> bool:
    return all(not _link(p) for p in (path, *path.parents) if p.exists() or p.is_symlink())


def _summary(path: Path, repo: Path) -> int | None:
    """Metadata only. Never traverse directory links, junctions or foreign blobs."""
    total = 0
    seen = set()
    try:
        if not _clean_route(path):
            return None
        todo = [path]
        while todo:
            parent = todo.pop()
            for child in sorted(parent.iterdir()):
                s = child.lstat()
                if _link(child):
                    # HF snapshot links may only point to a file directly under this repo's blobs.
                    resolved = child.resolve(strict=True)
                    if not child.is_symlink() or resolved.parent != repo / "blobs" or not _clean_route(resolved):
                        return None
                    s = resolved.stat()
                elif stat.S_ISDIR(s.st_mode):
                    todo.append(child)
                    continue
                if not stat.S_ISREG(s.st_mode):
                    return None
                inode = (s.st_dev, s.st_ino) if s.st_ino else str(child)
                if inode not in seen:
                    total += s.st_size
                    seen.add(inode)
        return total
    except (OSError, ValueError, RuntimeError):
        return None


def _revisions(repo: Path) -> list[Path]:
    snapshots = repo / "snapshots"
    if _clean_route(repo) and snapshots.is_dir() and not _link(snapshots):
        return sorted(p for p in snapshots.iterdir() if p.is_dir() and not _link(p))
    return []


def cache_entries(model: ModelConfig, root, saved: dict) -> list[dict]:
    """Enumerate exact repo layouts only."""
    rows, seen = [], set()

    def add(path, source, repo=None, ref="", version="", readable=True):
        path = Path(path)
        if not path.is_dir() or path in seen:
            return
        seen.add(path)
        size = _summary(path, repo or path) if readable else None
        rows.append(dict(source=source, ref=ref, version=version, path=str(path), sizeBytes=size))

    if saved.get(model.id):
        add(Path(saved[model.id]).expanduser(), "custom", readable=False)
    if model.engine == "firered":
        p = find_alignment_model_path(FIRERED_ASR2_CTC_MODEL_ID, model_cache_root=root)
        if p:
            add(p, "FireRed", ref=model.model_ref)
    refs = [model.model_ref, *model.cache_refs, *model.required_model_refs]
    if model.engine == cohere_platform.ENGINE:
        selected = cohere_platform.backend()
        refs = list(model.required_model_refs) if selected == "cuda" else []
        if selected == "gguf":
            # The pinned GGUF cache is a single file, not a directory snapshot.
            # Reject links (including parent reparse points) before reading its header.
            from maw import cohere_gguf_runtime as gguf
            target = gguf.model_cache_file(root)
            if _clean_route(target) and target.is_file() and gguf.is_nano_model(target):
                rows.append(dict(source="Hugging Face", ref=cohere_platform.profile(selected)[0],
                                 version=gguf.MODEL_REVISION, path=str(target), sizeBytes=target.lstat().st_size))
        elif selected:
            path = cohere_platform.adapter(selected).cached_nano_model(model_cache_root=root)
            if path:
                directory = Path(path)
                repo = directory.parent.parent if directory.parent.name == "snapshots" else directory
                version = directory.name if _SHA.fullmatch(directory.name) else ""
                add(directory, "Hugging Face", repo=repo, ref=cohere_platform.profile(selected)[0], version=version)
    if model.engine == "firered":
        refs.append(CT_PUNC_MODEL_REF)
    for ref in dict.fromkeys(refs):
        repos = [(p, "Hugging Face", ref) for p in _huggingface_repo_paths(ref, root)]
        for ms_root in _modelscope_cache_roots(root):
            for mapped in dict.fromkeys((ref, modelscope_repo_id(ref))):
                repos.extend((p, "ModelScope", mapped) for p in _modelscope_repo_candidates(ms_root, mapped.split("/")))
        for repo, source, real_ref in repos:
            if not repo.is_dir():
                continue
            versions = _revisions(repo)
            for path in versions or [repo]:
                # Only an actual immutable HF snapshot directory is a proven revision;
                # a ModelScope directory name is not evidence of the pinned HF commit.
                version = path.name if source == "Hugging Face" and path != repo and _SHA.fullmatch(path.name) else ""
                add(path, source, repo, real_ref, version)
    return rows
