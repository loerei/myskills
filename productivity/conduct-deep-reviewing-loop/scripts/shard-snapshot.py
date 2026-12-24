#!/usr/bin/env python3
"""Deterministic multi-shard ZIP packager for conduct-deep-reviewing-loop.

Supports three modes:
  - snapshot:   Package 100% of Ownership Ceiling (--repo-root + optional --extra-repo
                + optional --extra-file) respecting .gitignore when inside a git repo,
                plus one clean copy of conduct-deep-reviewing-loop L3 guides at _skill/
                (disable via --no-skill-guides), excluding .scratch/, host/, *.bak.md,
                secrets, and binaries.
  - delta:      Package mutated Target DA(s) (or specified files/dirs) into da-r<NN>[-partXX].zip.
  - checkpoint: Package VM state (--include paths, preserving host/ and *.bak.md while
                still excluding VCS, deps/build/cache, secrets, and output dir).

Every shard is a valid, standalone POSIX-path ZIP (ZIP_DEFLATED level 9) strictly under
--max-mb (default 8.8 MB, safely beneath Google Drive's 10 MB download cap).
Zero external dependencies (Python 3.9+ stdlib).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile
import zlib
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Dict, List, Optional, Sequence, Tuple

FIXED_ZIP_DATE = (2026, 1, 1, 0, 0, 0)
DEFAULT_MAX_MB = 8.8
HARD_CEILING_MB = 9.9
ENTRY_OVERHEAD_BYTES = 160
EOCD_OVERHEAD_BYTES = 256
BINARY_SNIFF_BYTES = 4096

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
ALIAS_RE = re.compile(r"^[A-Za-z0-9._-]+$")
TRACE_DIR_RE = re.compile(r"^deep-review-trace-", re.IGNORECASE)
REVIEW_DIR_RE = re.compile(r"^deep-review-", re.IGNORECASE)

VCS_DIRS = {".git", ".hg", ".svn"}
COMMON_EXCLUDE_DIRS = VCS_DIRS | {
    "node_modules",
    "bower_components",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".astro",
    ".turbo",
    ".cache",
    ".parcel-cache",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "coverage",
    ".nyc_output",
    "__pycache__",
    ".venv",
    "venv",
    ".tox",
    ".gradle",
    ".idea",
    ".vs",
}

ENV_TEMPLATE_NAMES = {
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
}

SECRET_FILENAMES = {
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    ".netrc",
    ".pypirc",
    "credentials.json",
}

SECRET_EXTS = {
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".kdbx",
}

BINARY_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".bmp",
    ".tiff",
    ".tif",
    ".psd",
    ".heic",
    ".avif",
    ".mp3",
    ".wav",
    ".ogg",
    ".flac",
    ".m4a",
    ".aac",
    ".mp4",
    ".mov",
    ".avi",
    ".mkv",
    ".webm",
    ".woff",
    ".woff2",
    ".ttf",
    ".otf",
    ".eot",
    ".pdf",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".ppt",
    ".pptx",
    ".zip",
    ".tar",
    ".gz",
    ".tgz",
    ".bz2",
    ".xz",
    ".7z",
    ".rar",
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".lib",
    ".a",
    ".o",
    ".obj",
    ".class",
    ".pyc",
    ".pyo",
    ".pyd",
    ".wasm",
    ".bin",
    ".dat",
    ".db",
    ".sqlite",
    ".sqlite3",
    ".lockb",
    ".parquet",
    ".feather",
    ".arrow",
    ".pt",
    ".pth",
    ".onnx",
    ".safetensors",
    ".pkl",
    ".pickle",
    ".npz",
    ".npy",
}


class SnapshotError(RuntimeError):
    """Actionable failure that must abort shard packaging."""


def sanitize_slug(raw: str) -> str:
    slug = raw.strip().lower()
    if not SLUG_RE.match(slug):
        raise SnapshotError(
            f"Invalid --slug '{raw}'. Expected lowercase alphanumeric/hyphens, 1-40 chars (matching {SLUG_RE.pattern})."
        )
    return slug


HOST_ONLY_SKILL_DOCS = {
    "skill.md",
    "review-host-guide.md",
    "how-to-gate.md",
    "ref-router.md",
    "readme.md",
}
HOST_ONLY_SKILL_PREFIX = "gemini-task-"
SKILL_GUIDES_PREFIX = "_skill"
RESERVED_ALIASES = {".", "..", "_external", SKILL_GUIDES_PREFIX}


def parse_repo_spec(raw: str) -> Tuple[str, Path]:
    """Parse '<path>' or '<alias>=<path>' without breaking Windows drive letters like 'D:\\repo'."""
    match = re.match(r"^([A-Za-z0-9._-]+)=(.+)$", raw)
    if match and len(match.group(1)) > 1:
        alias, path_str = match.group(1), match.group(2)
    else:
        alias, path_str = "", raw
    resolved = Path(path_str).expanduser().resolve()
    if not resolved.exists() or not resolved.is_dir():
        raise SnapshotError(f"Repository directory not found: {resolved}")
    if not alias:
        alias = resolved.name
    if not ALIAS_RE.match(alias) or alias.lower() in RESERVED_ALIASES:
        raise SnapshotError(
            f"Invalid repository alias '{alias}' for path {resolved}. Pass 'alias=path' using [A-Za-z0-9._-]+ (not '_external' or '_skill')."
        )
    return alias, resolved


def is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def assert_safe_out_dir(out_dir: Path) -> None:
    parts = [p.lower() for p in out_dir.resolve().parts]
    for i, part in enumerate(parts):
        if part == ".scratch" and i + 1 < len(parts):
            nxt = parts[i + 1]
            if REVIEW_DIR_RE.match(nxt):
                raise SnapshotError(
                    f"Refusing to write shards inside review workspace '{out_dir}'. Use a sibling folder such as '.scratch/snapshot-<slug>'."
                )


def is_secret_file(path: Path) -> bool:
    name = path.name.lower()
    if name in ENV_TEMPLATE_NAMES:
        return False
    if name == ".env" or name.startswith(".env."):
        return True
    if name in SECRET_FILENAMES:
        return True
    if path.suffix.lower() in SECRET_EXTS:
        return True
    return False


def is_bak_file(path: Path) -> bool:
    name = path.name.lower()
    return name.endswith(".bak.md") or name.endswith(".bak")


def is_excluded_dir(name: str, mode: str) -> Optional[str]:
    low = name.lower()
    if low in VCS_DIRS:
        return "vcs"
    if low in COMMON_EXCLUDE_DIRS:
        return "deps_or_cache"
    if mode in {"snapshot", "delta"}:
        if low == ".scratch":
            return "scratch"
        if TRACE_DIR_RE.match(low):
            return "trace_vault"
    return None


def looks_binary_bytes(head: bytes) -> bool:
    return b"\x00" in head


def to_posix_arcname(parts: Sequence[str]) -> str:
    arc = PurePosixPath(*parts).as_posix()
    if arc.startswith("/") or ".." in PurePosixPath(arc).parts or "\\" in arc:
        raise SnapshotError(f"Unsafe archive entry path: '{arc}'")
    return arc


def external_arcname(file_path: Path) -> str:
    resolved = file_path.resolve()
    parent_hash = hashlib.sha256(str(resolved.parent).encode("utf-8")).hexdigest()[:8]
    return to_posix_arcname(["_external", parent_hash, resolved.name])


def check_gitignore_for_scratch(repo_root: Path, out_dir: Path) -> Optional[str]:
    scratch_dir = (repo_root / ".scratch").resolve()
    if not is_within(out_dir, scratch_dir):
        return None
    if not (repo_root / ".git").exists():
        return None
    try:
        res = subprocess.run(
            ["git", "-C", str(repo_root), "check-ignore", "-q", ".scratch/"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 1:
            return f"'.scratch/' is NOT ignored by git in {repo_root}. Delete '{out_dir}' immediately after upload verification (do not commit)."
    except (OSError, subprocess.SubprocessError):
        return None
    return None


def _register_candidate_file(
    full_f: Path,
    root_resolved: Path,
    prefix: Optional[str],
    mode: str,
    out_resolved: Path,
    entries: Dict[str, Path],
    excluded: Counter,
    unreadable: List[Dict[str, str]],
    symlinks: List[str],
    allow_binaries: bool,
) -> bool:
    if is_within(full_f, out_resolved):
        excluded["out_dir"] += 1
        return False
    if full_f.is_symlink():
        symlinks.append(str(full_f))
        excluded["symlink_file"] += 1
        return False
    if not full_f.exists() or not full_f.is_file():
        excluded["missing_or_special"] += 1
        return False
    if is_secret_file(full_f):
        excluded["secret"] += 1
        return False
    if mode in {"snapshot", "delta"} and is_bak_file(full_f):
        excluded["bak"] += 1
        return False
    if not allow_binaries and full_f.suffix.lower() in BINARY_EXTS:
        excluded["binary_ext"] += 1
        return False

    rel_parts = full_f.relative_to(root_resolved).parts
    arc_parts = (prefix, *rel_parts) if prefix else rel_parts
    arcname = to_posix_arcname(arc_parts)

    if not allow_binaries:
        try:
            with open(full_f, "rb") as fh:
                head = fh.read(BINARY_SNIFF_BYTES)
        except OSError as exc:
            unreadable.append({"arcname": arcname, "path": str(full_f), "error": str(exc)})
            return False
        if looks_binary_bytes(head):
            excluded["binary_content"] += 1
            return False

    if arcname in entries and entries[arcname].resolve() != full_f.resolve():
        raise SnapshotError(
            f"Archive path collision on '{arcname}': {entries[arcname]} vs {full_f}"
        )
    entries[arcname] = full_f
    return True


def collect_from_git_repo(
    root: Path,
    prefix: Optional[str],
    mode: str,
    out_dir: Path,
    entries: Dict[str, Path],
    excluded: Counter,
    unreadable: List[Dict[str, str]],
    symlinks: List[str],
    allow_binaries: bool = False,
) -> bool:
    """Use git ls-files so .gitignore excludes build/temp/distributed-skill junk cleanly.

    Returns False if git is unavailable or the directory is not a git repo, signalling fallback to os.walk.
    """
    root_resolved = root.resolve()
    if not (root_resolved / ".git").exists():
        return False
    try:
        res = subprocess.run(
            ["git", "-C", str(root_resolved), "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
            capture_output=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    if res.returncode != 0:
        return False

    out_resolved = out_dir.resolve()
    raw_items = res.stdout.decode("utf-8", errors="surrogateescape").split("\0")
    for rel in sorted(raw_items):
        if not rel:
            continue
        rel_parts = PurePosixPath(rel).parts
        # Enforce hard directory exclusions even if a repo accidentally committed them.
        dir_reason: Optional[str] = None
        for d in rel_parts[:-1]:
            dir_reason = is_excluded_dir(d, mode)
            if dir_reason:
                break
        if dir_reason:
            excluded[f"dir:{dir_reason}"] += 1
            continue
        full_f = root_resolved.joinpath(*rel_parts)
        _register_candidate_file(
            full_f=full_f,
            root_resolved=root_resolved,
            prefix=prefix,
            mode=mode,
            out_resolved=out_resolved,
            entries=entries,
            excluded=excluded,
            unreadable=unreadable,
            symlinks=symlinks,
            allow_binaries=allow_binaries,
        )
    return True


def collect_skill_guides(
    skill_dir: Path,
    entries: Dict[str, Path],
    excluded: Counter,
    unreadable: List[Dict[str, str]],
) -> int:
    """Embed one clean copy of L3 reviewer guides and domain subdocuments under _skill/."""
    skill_resolved = skill_dir.resolve()
    if not skill_resolved.is_dir():
        raise SnapshotError(f"Skill directory not found for L3 guides: {skill_resolved}")
    added = 0
    for dirpath, dirnames, filenames in os.walk(skill_resolved, followlinks=False):
        cur_dir = Path(dirpath)
        dirnames[:] = sorted(
            d for d in dirnames
            if d.lower() not in {"scripts", "__pycache__", ".git"} and not (cur_dir / d).is_symlink()
        )
        for fname in sorted(filenames):
            full_f = cur_dir / fname
            if full_f.suffix.lower() != ".md" or full_f.is_symlink():
                continue
            rel_parts = full_f.relative_to(skill_resolved).parts
            if len(rel_parts) == 1:
                low = fname.lower()
                if low in HOST_ONLY_SKILL_DOCS or low.startswith(HOST_ONLY_SKILL_PREFIX):
                    excluded["skill_host_doc"] += 1
                    continue
            arcname = to_posix_arcname((SKILL_GUIDES_PREFIX, *rel_parts))
            try:
                if not full_f.is_file():
                    continue
            except OSError as exc:
                unreadable.append({"arcname": arcname, "path": str(full_f), "error": str(exc)})
                continue
            entries[arcname] = full_f
            added += 1
    return added


def collect_from_dir(
    root: Path,
    prefix: Optional[str],
    mode: str,
    out_dir: Path,
    entries: Dict[str, Path],
    excluded: Counter,
    unreadable: List[Dict[str, str]],
    symlinks: List[str],
    allow_binaries: bool = False,
) -> None:
    root_resolved = root.resolve()
    out_resolved = out_dir.resolve()

    for dirpath, dirnames, filenames in os.walk(root_resolved, followlinks=False):
        cur_dir = Path(dirpath)
        kept_dirs: List[str] = []
        for d in sorted(dirnames):
            full_d = cur_dir / d
            if full_d.resolve() == out_resolved:
                excluded["out_dir"] += 1
                continue
            if full_d.is_symlink():
                symlinks.append(str(full_d))
                excluded["symlink_dir"] += 1
                continue
            reason = is_excluded_dir(d, mode)
            if reason:
                excluded[f"dir:{reason}"] += 1
                continue
            kept_dirs.append(d)
        dirnames[:] = kept_dirs

        for fname in sorted(filenames):
            _register_candidate_file(
                full_f=cur_dir / fname,
                root_resolved=root_resolved,
                prefix=prefix,
                mode=mode,
                out_resolved=out_resolved,
                entries=entries,
                excluded=excluded,
                unreadable=unreadable,
                symlinks=symlinks,
                allow_binaries=allow_binaries,
            )


def collect_explicit_path(
    target: Path,
    repo_specs: Sequence[Tuple[str, Path]],
    multi_repo: bool,
    mode: str,
    out_dir: Path,
    entries: Dict[str, Path],
    excluded: Counter,
    unreadable: List[Dict[str, str]],
    symlinks: List[str],
    allow_binaries: bool,
) -> None:
    resolved = target.expanduser().resolve()
    if not resolved.exists():
        raise SnapshotError(f"Explicit path not found: {resolved}")
    if resolved.is_symlink():
        symlinks.append(str(resolved))
        excluded["symlink_file"] += 1
        return

    matched_repo: Optional[Tuple[str, Path]] = None
    for alias, rpath in repo_specs:
        if is_within(resolved, rpath):
            if matched_repo is None or len(str(rpath)) > len(str(matched_repo[1])):
                matched_repo = (alias, rpath)

    if resolved.is_dir():
        if matched_repo is not None:
            alias, rpath = matched_repo
            rel_parts = resolved.relative_to(rpath).parts
            prefix_parts = (alias, *rel_parts) if multi_repo else rel_parts
            prefix = to_posix_arcname(prefix_parts) if prefix_parts else None
        else:
            parent_hash = hashlib.sha256(str(resolved).encode("utf-8")).hexdigest()[:8]
            prefix = to_posix_arcname(["_external", f"{resolved.name}-{parent_hash}"])
        collect_from_dir(
            root=resolved,
            prefix=prefix,
            mode=mode,
            out_dir=out_dir,
            entries=entries,
            excluded=excluded,
            unreadable=unreadable,
            symlinks=symlinks,
            allow_binaries=allow_binaries,
        )
        return

    # Single file
    if is_secret_file(resolved):
        raise SnapshotError(f"Refusing to package secret file: {resolved}")
    if mode in {"snapshot", "delta"} and is_bak_file(resolved):
        raise SnapshotError(f"Refusing to package backup file in {mode} mode: {resolved}")

    if matched_repo is not None:
        alias, rpath = matched_repo
        rel_parts = resolved.relative_to(rpath).parts
        arc_parts = (alias, *rel_parts) if multi_repo else rel_parts
        arcname = to_posix_arcname(arc_parts)
    else:
        arcname = external_arcname(resolved)

    if not allow_binaries and resolved.suffix.lower() in BINARY_EXTS:
        raise SnapshotError(f"Refusing to package binary file in {mode} mode: {resolved}")
    try:
        with open(resolved, "rb") as fh:
            head = fh.read(BINARY_SNIFF_BYTES)
    except OSError as exc:
        unreadable.append({"arcname": arcname, "path": str(resolved), "error": str(exc)})
        return
    if not allow_binaries and looks_binary_bytes(head):
        raise SnapshotError(f"Refusing to package binary content in {mode} mode: {resolved}")

    if arcname in entries and entries[arcname].resolve() != resolved:
        raise SnapshotError(
            f"Archive path collision on '{arcname}': {entries[arcname]} vs {resolved}"
        )
    entries[arcname] = resolved


def compress_estimate(data: bytes) -> int:
    comp = zlib.compressobj(level=9, method=zlib.DEFLATED, wbits=-zlib.MAX_WBITS)
    return len(comp.compress(data)) + len(comp.flush())


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def write_zip_shard(shard_path: Path, items: Sequence[Tuple[str, bytes]]) -> int:
    with zipfile.ZipFile(
        shard_path,
        mode="w",
        compression=zipfile.ZIP_DEFLATED,
        compresslevel=9,
    ) as zf:
        for arcname, data in items:
            zi = zipfile.ZipInfo(filename=arcname, date_time=FIXED_ZIP_DATE)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.create_system = 3  # Unix POSIX attributes
            zi.external_attr = 0o100644 << 16
            zf.writestr(zi, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return shard_path.stat().st_size


def shard_prefix_for(mode: str, round_num: Optional[int]) -> str:
    if mode == "snapshot":
        return "base"
    if mode == "delta":
        return f"da-r{round_num:02d}"
    return f"checkpoint-r{round_num:02d}"


def cleanup_matching_shards(out_dir: Path, prefix: str) -> None:
    if not out_dir.exists():
        return
    pattern = re.compile(rf"^{re.escape(prefix)}(?:-part\d+)?\.zip$")
    for child in out_dir.iterdir():
        if child.is_file() and (pattern.match(child.name) or child.name == "manifest.json"):
            child.unlink()


def pack_shards(
    entries: Dict[str, Path],
    out_dir: Path,
    prefix: str,
    max_bytes: int,
    unreadable: List[Dict[str, str]],
) -> Tuple[List[Dict[str, object]], List[str], int]:
    """Deterministically bin-pack sorted entries into standalone ZIP shards strictly < max_bytes."""
    prepared: List[Tuple[str, bytes, int]] = []
    total_raw_bytes = 0
    for arcname in sorted(entries.keys()):
        src = entries[arcname]
        try:
            data = src.read_bytes()
        except OSError as exc:
            unreadable.append({"arcname": arcname, "path": str(src), "error": str(exc)})
            continue
        est = compress_estimate(data) + len(arcname.encode("utf-8")) * 2 + ENTRY_OVERHEAD_BYTES
        if est + EOCD_OVERHEAD_BYTES >= max_bytes:
            # Verify exact single-file shard size before rejecting.
            probe_path = out_dir / f".probe-{prefix}.zip"
            try:
                actual = write_zip_shard(probe_path, [(arcname, data)])
            finally:
                if probe_path.exists():
                    probe_path.unlink()
            if actual >= max_bytes:
                raise SnapshotError(
                    f"Single file exceeds shard limit ({actual} >= {max_bytes} bytes compressed): '{arcname}' ({src}). "
                    "Do NOT silently drop it; exclude if binary/generated or handle manually."
                )
        prepared.append((arcname, data, est))
        total_raw_bytes += len(data)

    if not prepared:
        raise SnapshotError("No files left to package after exclusions.")

    # Group into buckets strictly under max_bytes.
    buckets: List[List[Tuple[str, bytes]]] = []
    cur_bucket: List[Tuple[str, bytes]] = []
    cur_est = EOCD_OVERHEAD_BYTES
    for arcname, data, est in prepared:
        if cur_bucket and cur_est + est >= max_bytes:
            buckets.append(cur_bucket)
            cur_bucket = []
            cur_est = EOCD_OVERHEAD_BYTES
        cur_bucket.append((arcname, data))
        cur_est += est
    if cur_bucket:
        buckets.append(cur_bucket)

    # Write shards with exact post-write size enforcement (re-split if overhead ever crosses limit).
    final_shards: List[Dict[str, object]] = []
    expected_arcnames: List[str] = []
    queue = list(buckets)
    shard_idx = 0
    single_shard_name_ok = prefix != "base" and len(queue) == 1

    while queue:
        bucket = queue.pop(0)
        shard_idx += 1
        if single_shard_name_ok and shard_idx == 1 and len(queue) == 0:
            name = f"{prefix}.zip"
        else:
            name = f"{prefix}-part{shard_idx:02d}.zip"
        shard_path = out_dir / name
        size_bytes = write_zip_shard(shard_path, bucket)

        if size_bytes >= max_bytes:
            shard_path.unlink(missing_ok=True)
            if len(bucket) == 1:
                arcname = bucket[0][0]
                raise SnapshotError(
                    f"Single file exceeds shard limit ({size_bytes} >= {max_bytes} bytes): '{arcname}'."
                )
            # Split overflowing bucket in half and retry deterministically.
            single_shard_name_ok = False
            mid = len(bucket) // 2
            queue.insert(0, bucket[mid:])
            queue.insert(0, bucket[:mid])
            shard_idx -= 1
            continue

        expected_arcnames.extend(a for a, _ in bucket)
        final_shards.append(
            {
                "name": name,
                "path": str(shard_path),
                "sizeBytes": size_bytes,
                "entryCount": len(bucket),
                "sha256": sha256_file(shard_path),
            }
        )

    return final_shards, expected_arcnames, total_raw_bytes


def verify_shards(shards: Sequence[Dict[str, object]], expected_arcnames: Sequence[str], max_bytes: int) -> None:
    seen: set[str] = set()
    for shard in shards:
        shard_path = Path(str(shard["path"]))
        size = shard_path.stat().st_size
        if size >= max_bytes:
            raise SnapshotError(f"Shard '{shard_path}' exceeded max_bytes ({size} >= {max_bytes}).")
        with zipfile.ZipFile(shard_path, mode="r") as zf:
            bad = zf.testzip()
            if bad is not None:
                raise SnapshotError(f"CRC check failed for '{bad}' inside '{shard_path}'.")
            for name in zf.namelist():
                if name in seen:
                    raise SnapshotError(f"Duplicate archive entry '{name}' across shards.")
                seen.add(name)

    expected_set = set(expected_arcnames)
    missing = sorted(expected_set - seen)
    extra = sorted(seen - expected_set)
    if missing or extra:
        raise SnapshotError(
            f"Shard manifest mismatch: missing={missing[:10]} extra={extra[:10]}"
        )


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Build deterministic multi-shard ZIP archives (< 9 MB each) for conduct-deep-reviewing-loop."
    )
    p.add_argument("--mode", choices=("snapshot", "delta", "checkpoint"), default="snapshot")
    p.add_argument("--slug", required=True, help="Review slug (lowercase alphanumeric/hyphens, max 40 chars).")
    p.add_argument("--repo-root", help="Main repository root (defaults output to <repo-root>/.scratch/snapshot-<slug>*).")
    p.add_argument(
        "--extra-repo",
        action="append",
        default=[],
        help="Additional sibling repository path (or alias=path) for WHOLE_ORG. Repeatable.",
    )
    p.add_argument(
        "--extra-file",
        action="append",
        default=[],
        help="Additional file outside repo roots (e.g., external Target/Upstream DA). Repeatable.",
    )
    p.add_argument(
        "--include",
        action="append",
        default=[],
        help="Checkpoint paths (or explicit narrowing paths for snapshot when user restricts Ownership Ceiling). Repeatable.",
    )
    p.add_argument(
        "--file",
        action="append",
        default=[],
        help="Mutated DA file(s) or directory paths for --mode delta. Repeatable.",
    )
    p.add_argument("--round", type=int, help="Round number (>= 1); required for delta and checkpoint modes.")
    p.add_argument("--out-dir", help="Override output directory for generated shards and manifest.json.")
    p.add_argument(
        "--no-skill-guides",
        action="store_true",
        help="Skip embedding conduct-deep-reviewing-loop L3 reviewer guides under _skill/ in snapshot mode.",
    )
    p.add_argument(
        "--max-mb",
        type=float,
        default=DEFAULT_MAX_MB,
        help=f"Strict upper bound per shard in MiB (default: {DEFAULT_MAX_MB}, must be < {HARD_CEILING_MB}).",
    )
    return p


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    slug = sanitize_slug(args.slug)

    if args.max_mb <= 0 or args.max_mb >= HARD_CEILING_MB:
        raise SnapshotError(f"--max-mb must be in (0, {HARD_CEILING_MB}), got {args.max_mb}.")
    max_bytes = int(args.max_mb * 1024 * 1024)
    if max_bytes < 1024:
        raise SnapshotError(f"--max-mb too small ({max_bytes} bytes); must be >= 1024 bytes.")

    if args.mode in {"delta", "checkpoint"} and (args.round is None or args.round < 1):
        raise SnapshotError(f"--round (>= 1) is required for --mode {args.mode}.")

    if args.mode == "snapshot" and not args.repo_root:
        raise SnapshotError("--repo-root is required for --mode snapshot.")

    repo_specs: List[Tuple[str, Path]] = []
    if args.repo_root:
        repo_specs.append(parse_repo_spec(args.repo_root))
    for raw_extra in args.extra_repo:
        if args.mode != "snapshot":
            raise SnapshotError("--extra-repo is supported only in --mode snapshot.")
        repo_specs.append(parse_repo_spec(raw_extra))

    # Enforce unique aliases (case-insensitive) when multi-repo.
    multi_repo = len(repo_specs) > 1
    if multi_repo:
        seen_aliases: Dict[str, Path] = {}
        for alias, rpath in repo_specs:
            key = alias.lower()
            if key in seen_aliases:
                raise SnapshotError(
                    f"Repository alias collision '{alias}' between {seen_aliases[key]} and {rpath}. Pass explicit 'alias=path'."
                )
            seen_aliases[key] = rpath

    main_repo_path = repo_specs[0][1] if repo_specs else None

    # Resolve output directory.
    if args.out_dir:
        out_dir = Path(args.out_dir).expanduser().resolve()
    elif main_repo_path is not None:
        if args.mode == "snapshot":
            folder = f"snapshot-{slug}"
        elif args.mode == "delta":
            folder = f"snapshot-{slug}-da-r{args.round:02d}"
        else:
            folder = f"snapshot-{slug}-cp-r{args.round:02d}"
        out_dir = (main_repo_path / ".scratch" / folder).resolve()
    else:
        raise SnapshotError("Specify either --repo-root or --out-dir.")

    assert_safe_out_dir(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    prefix = shard_prefix_for(args.mode, args.round)
    cleanup_matching_shards(out_dir, prefix)

    entries: Dict[str, Path] = {}
    excluded: Counter = Counter()
    unreadable: List[Dict[str, str]] = []
    symlinks: List[str] = []

    repo_sources: Dict[str, str] = {}
    skill_guide_count = 0

    if args.mode == "snapshot":
        if args.include:
            for raw_inc in args.include:
                collect_explicit_path(
                    target=Path(raw_inc),
                    repo_specs=repo_specs,
                    multi_repo=multi_repo,
                    mode="snapshot",
                    out_dir=out_dir,
                    entries=entries,
                    excluded=excluded,
                    unreadable=unreadable,
                    symlinks=symlinks,
                    allow_binaries=False,
                )
        else:
            for alias, rpath in repo_specs:
                used_git = collect_from_git_repo(
                    root=rpath,
                    prefix=alias if multi_repo else None,
                    mode="snapshot",
                    out_dir=out_dir,
                    entries=entries,
                    excluded=excluded,
                    unreadable=unreadable,
                    symlinks=symlinks,
                    allow_binaries=False,
                )
                repo_sources[alias] = "git_ls_files" if used_git else "os_walk"
                if not used_git:
                    collect_from_dir(
                        root=rpath,
                        prefix=alias if multi_repo else None,
                        mode="snapshot",
                        out_dir=out_dir,
                        entries=entries,
                        excluded=excluded,
                        unreadable=unreadable,
                        symlinks=symlinks,
                        allow_binaries=False,
                    )
        for raw_ext in args.extra_file:
            collect_explicit_path(
                target=Path(raw_ext),
                repo_specs=repo_specs,
                multi_repo=multi_repo,
                mode="snapshot",
                out_dir=out_dir,
                entries=entries,
                excluded=excluded,
                unreadable=unreadable,
                symlinks=symlinks,
                allow_binaries=False,
            )
        if not args.no_skill_guides:
            skill_dir = Path(__file__).resolve().parent.parent
            skill_guide_count = collect_skill_guides(
                skill_dir=skill_dir,
                entries=entries,
                excluded=excluded,
                unreadable=unreadable,
            )
    elif args.mode == "delta":
        targets = list(args.file) + list(args.extra_file)
        if not targets:
            raise SnapshotError("--mode delta requires at least one --file path.")
        for raw_f in targets:
            collect_explicit_path(
                target=Path(raw_f),
                repo_specs=repo_specs,
                multi_repo=multi_repo,
                mode="delta",
                out_dir=out_dir,
                entries=entries,
                excluded=excluded,
                unreadable=unreadable,
                symlinks=symlinks,
                allow_binaries=False,
            )
    else:  # checkpoint
        targets = list(args.include) + list(args.file) + list(args.extra_file)
        if not targets:
            raise SnapshotError("--mode checkpoint requires at least one --include path.")
        for raw_inc in targets:
            collect_explicit_path(
                target=Path(raw_inc),
                repo_specs=repo_specs,
                multi_repo=multi_repo,
                mode="checkpoint",
                out_dir=out_dir,
                entries=entries,
                excluded=excluded,
                unreadable=unreadable,
                symlinks=symlinks,
                allow_binaries=True,
            )

    shards, expected_arcnames, total_raw_bytes = pack_shards(
        entries=entries,
        out_dir=out_dir,
        prefix=prefix,
        max_bytes=max_bytes,
        unreadable=unreadable,
    )
    verify_shards(shards, expected_arcnames, max_bytes)

    git_warning = (
        check_gitignore_for_scratch(main_repo_path, out_dir)
        if main_repo_path is not None
        else None
    )

    manifest = {
        "mode": args.mode,
        "slug": slug,
        "round": args.round,
        "outDir": str(out_dir),
        "maxBytes": max_bytes,
        "archiveLayout": "multi_repo" if multi_repo else "single_repo",
        "repos": [
            {
                "alias": alias,
                "path": str(rpath),
                "prefix": alias if multi_repo else "",
                "source": repo_sources.get(alias, "explicit"),
            }
            for alias, rpath in repo_specs
        ],
        "skillGuidesPrefix": SKILL_GUIDES_PREFIX if skill_guide_count > 0 else None,
        "skillGuideCount": skill_guide_count,
        "extraFiles": [
            {"source": str(Path(p).expanduser().resolve()), "arcname": next((k for k, v in entries.items() if v.resolve() == Path(p).expanduser().resolve()), None)}
            for p in args.extra_file
        ],
        "shards": shards,
        "entryCount": len(expected_arcnames),
        "totalRawBytes": total_raw_bytes,
        "totalShardBytes": sum(int(s["sizeBytes"]) for s in shards),
        "excludedCounts": dict(sorted(excluded.items())),
        "skippedUnreadable": unreadable,
        "skippedSymlinks": symlinks,
        "gitWarning": git_warning,
    }

    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    summary = {
        "ok": True,
        "manifestPath": str(manifest_path),
        **manifest,
    }
    sys.stdout.write(json.dumps(summary, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SnapshotError as err:
        sys.stderr.write(f"ERROR: {err}\n")
        raise SystemExit(1)
