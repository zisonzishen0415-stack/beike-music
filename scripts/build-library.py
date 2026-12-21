#!/usr/bin/env python3
"""把「本地简谱合集」+「搜谱站备份」整理成 R2 托管的大曲库。

去重规则：
  - 同一首歌的不同版本（不同编配 / 调性 / 文件）全部保留
  - 只有内容完全一致（sha256 相同）的副本才去重，只留一份：
      优先保留上一版 library.json 里已有的条目（已上传的对象不浪费），
      其次元数据更全的（标签多、有作者）；被并掉条目的标签 / 别名并入保留条目

输出到 --out（默认 ../puzi-library，不进 git）：
  scores/<id>/score.pdf 或 page-001.webp …
  thumbs/<id>.webp
  library.json            与 data/scores.json 同结构，files/thumb 为相对路径
  complement-report.json  本地合集新增明细
  dedupe-report.json      内容完全一致被去重的明细

上传：python scripts/upload-library.py（见该脚本）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import importlib.util

_spec = importlib.util.spec_from_file_location("ingest", Path(__file__).resolve().parent / "ingest.py")
ingest = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ingest)  # type: ignore[union-attr]


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def content_hash(paths: list[Path]) -> str:
    """单文件就是文件本身的 sha256；多文件按顺序把各文件 sha256 再串起来。"""
    if len(paths) == 1:
        return file_sha256(paths[0])
    h = hashlib.sha256()
    for p in paths:
        h.update(bytes.fromhex(file_sha256(p)))
    return "multi:" + h.hexdigest()


def split_local(stem: str) -> tuple[str, str]:
    for sep in ("_", " - ", "-"):
        if sep in stem:
            t, a = stem.split(sep, 1)
            return t.strip(), a.strip().replace("+", "、").replace("&", "、")
    return stem.strip(), ""


def make_entry(source_rel: str, title: str, composer: str, category: str, fmt: str,
               paths: list[str], nbytes: int, tags: list[str], instrument: str, mtime: float,
               aliases: list[str] | None = None) -> dict:
    stamp = datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat()
    entry = {
        "id": ingest.file_id("lib/" + source_rel),
        "source": source_rel,
        "folder": "",
        "title": title,
        "composer": composer,
        "category": category,
        "instrument": instrument,
        "tags": tags,
        "aliases": aliases or [],
        "format": fmt,
        "pages": None,
        "bytes": nbytes,
        "files": [],
        "thumb": "",
        "added": stamp,
        "modified": stamp,
        "_paths": paths,
    }
    return ingest.enrich(entry)


def process(entry: dict, out: str) -> dict:
    out_dir = Path(out)
    sid = entry["id"]
    score_dir = out_dir / "scores" / sid
    score_dir.mkdir(parents=True, exist_ok=True)
    thumb = out_dir / "thumbs" / f"{sid}.webp"
    thumb.parent.mkdir(parents=True, exist_ok=True)
    paths = [Path(p) for p in entry.pop("_paths")]
    warn = ""
    if entry["format"] == "pdf":
        target = score_dir / "score.pdf"
        if not target.exists() or target.stat().st_size != paths[0].stat().st_size:
            shutil.copy2(paths[0], target)
        entry["files"] = [f"scores/{sid}/score.pdf"]
        entry["bytes"] = target.stat().st_size
        try:
            if not thumb.exists():
                entry["pages"] = ingest.thumbnail_from_pdf(target, thumb)
            else:
                import fitz
                with fitz.open(target) as d:
                    entry["pages"] = d.page_count
        except Exception as exc:  # noqa: BLE001
            warn = f"缩略图失败 {entry['source']}: {exc}"
    else:
        files, total = [], 0
        for i, src in enumerate(paths, start=1):
            t = score_dir / f"page-{i:03d}.webp"
            if not t.exists():
                ingest.save_web_image(src, t)
            files.append(f"scores/{sid}/{t.name}")
            total += t.stat().st_size
        entry["files"], entry["bytes"], entry["pages"] = files, total, len(files)
        try:
            if not thumb.exists():
                ingest.thumbnail_from_image(paths[0], thumb)
        except Exception as exc:  # noqa: BLE001
            warn = f"缩略图失败 {entry['source']}: {exc}"
    entry["thumb"] = f"thumbs/{sid}.webp"
    entry["_warn"] = warn
    return entry


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", required=True, help="本地简谱合集根目录（到分类文件夹这一层）")
    ap.add_argument("--shirlab", required=True, help="搜谱站备份目录（含 catalog.json）")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[2] / "puzi-library"))
    ap.add_argument("--workers", type=int, default=max(2, (os.cpu_count() or 4) - 1))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    local_root = Path(args.local)
    shir_root = Path(args.shirlab)
    out = Path(args.out)

    # 上一版已有的条目：内容相同的副本优先留它，避免已经上传的对象作废
    existing_ids: set[str] = set()
    lib_json = out / "library.json"
    if lib_json.exists():
        try:
            existing_ids = {it["id"] for it in json.loads(lib_json.read_text(encoding="utf-8")).get("items", [])}
        except Exception as exc:  # noqa: BLE001
            print(f"警告：读取已有 library.json 失败，忽略：{exc}", flush=True)

    # 1) 搜谱站：全部条目按内容哈希分组，内容完全一致的只留一份
    catalog = json.loads((shir_root / "catalog.json").read_text(encoding="utf-8"))
    groups: dict[str, list[dict]] = {}
    n_catalog = 0
    for it in catalog["items"]:
        n_catalog += 1
        paths = [shir_root / lf["rel_path"] for lf in it["local_files"]]
        missing = [str(p) for p in paths if not p.exists()]
        if missing:
            print(f"跳过缺失文件：搜谱/{it['id']} -> {missing[0]}", flush=True)
            continue
        fmt = "image" if str(it.get("content_type", "")).startswith("image/") else "pdf"
        tags = [str(t) for t in (it.get("tags") or [])]
        if it.get("musical_key"):
            tags.append(f"{it['musical_key']}调")
        rel = f"搜谱/{it['id']}"
        cand = {
            "rel": rel,
            "entry_id": ingest.file_id("lib/" + rel),
            "title": str(it.get("title") or ""),
            "composer": str(it.get("artist") or ""),
            "fmt": fmt,
            "paths": paths,
            "bytes": int(it.get("file_size") or sum(p.stat().st_size for p in paths)),
            "tags": tags,
            "instrument": str(it.get("instrument") or "其他"),
            "mtime": paths[0].stat().st_mtime,
            "hash": content_hash(paths),
            "shir_id": int(it["id"]),
        }
        groups.setdefault(cand["hash"], []).append(cand)

    def richness(c: dict) -> tuple:
        return (len(set(c["tags"])), 1 if c["composer"] else 0, len(c["composer"]), c["shir_id"])

    hash_owner: dict[str, str] = {}
    shir_entries: list[dict] = []
    dedupe_report: list[dict] = []
    for h, members in groups.items():
        rep = max(members, key=lambda c: (c["entry_id"] in existing_ids, richness(c)))
        hash_owner[h] = rep["rel"]
        aliases: list[str] = []
        if len(members) > 1:
            merged_tags = list(dict.fromkeys(rep["tags"]))
            for m in members:
                if m is rep:
                    continue
                for t in m["tags"]:
                    if t not in merged_tags:
                        merged_tags.append(t)
                if m["composer"] and m["composer"] != rep["composer"] and m["composer"] not in aliases:
                    aliases.append(m["composer"])
                if m["title"] and m["title"] != rep["title"] and m["title"] not in aliases:
                    aliases.append(m["title"])
            rep["tags"] = merged_tags
            dedupe_report.append({
                "hash": h,
                "kept": rep["rel"],
                "dropped": [m["rel"] for m in members if m is not rep],
            })
        shir_entries.append(make_entry(rep["rel"], rep["title"], rep["composer"], "搜谱", rep["fmt"],
                                       [str(p) for p in rep["paths"]], rep["bytes"], rep["tags"],
                                       rep["instrument"], rep["mtime"], aliases))
    shir_entries.sort(key=lambda e: (e["title"], e["composer"], e["source"]))

    # 2) 本地合集：内容完全一致（与搜谱站或本地已有）的跳过，其余全部保留
    local_cands: list[dict] = []
    for p in sorted(local_root.rglob("*.pdf")):
        rel = "简谱合集/" + p.relative_to(local_root).as_posix()
        st = p.stat()
        local_cands.append({
            "rel": rel,
            "entry_id": ingest.file_id("lib/" + rel),
            "path": p,
            "bytes": st.st_size,
            "mtime": st.st_mtime,
            "hash": file_sha256(p),
        })
    local_groups: dict[str, list[dict]] = {}
    for c in local_cands:
        local_groups.setdefault(c["hash"], []).append(c)
    local_entries: list[dict] = []
    report: list[dict] = []
    for h, members in local_groups.items():
        if h in hash_owner:
            for m in members:
                dedupe_report.append({"hash": h, "kept": hash_owner[h], "dropped": [m["rel"]]})
            continue
        # max() 遇到相同键取第一个，所以并列时保留排序靠前的
        rep = max(members, key=lambda c: c["entry_id"] in existing_ids)
        hash_owner[h] = rep["rel"]
        for m in members:
            if m is not rep:
                dedupe_report.append({"hash": h, "kept": rep["rel"], "dropped": [m["rel"]]})
        t, a = split_local(rep["path"].stem)
        local_entries.append(make_entry(rep["rel"], t, a, "简谱合集", "pdf", [str(rep["path"])],
                                        rep["bytes"], [], "简谱", rep["mtime"]))
        report.append({"local": rep["rel"], "title": t, "artist": a})
    local_entries.sort(key=lambda e: e["source"])

    entries = shir_entries + local_entries
    n_shir = len(shir_entries)
    n_local = len(local_entries)
    dropped_shir = sum(1 for d in dedupe_report if d["kept"].startswith("搜谱/") for x in d["dropped"] if x.startswith("搜谱/"))
    dropped_local_dup_shir = sum(1 for d in dedupe_report if d["kept"].startswith("搜谱/") for x in d["dropped"] if x.startswith("简谱合集/"))
    dropped_local_dup_local = sum(1 for d in dedupe_report if d["kept"].startswith("简谱合集/") for x in d["dropped"])
    print(f"搜谱站 {n_shir} 首（目录 {n_catalog} 条，内容完全一致去重 {dropped_shir} 条）；"
          f"本地合集新增 {n_local} 首（原 {len(local_cands)} 个，与搜谱站重复跳过 {dropped_local_dup_shir} 个，"
          f"本地内部重复跳过 {dropped_local_dup_local} 个）；合计 {len(entries)} 首", flush=True)

    if args.dry_run:
        for r in report[-30:]:
            print("  +", r)
        return 0

    out.mkdir(parents=True, exist_ok=True)
    (out / "complement-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "dedupe-report.json").write_text(json.dumps(dedupe_report, ensure_ascii=False, indent=1), encoding="utf-8")

    done, warns, result = 0, [], []
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        futs = [pool.submit(process, e, str(out)) for e in entries]
        for f in as_completed(futs):
            e = f.result()
            if e.pop("_warn"):
                warns.append(e["source"])
            result.append(e)
            done += 1
            if done % 500 == 0 or done == len(entries):
                print(f"  处理 {done}/{len(entries)}", flush=True)

    result.sort(key=lambda e: (e["category"], e["title"]))
    total = sum(int(e.get("bytes") or 0) for e in result)
    data = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "stats": {"count": len(result), "bytes": total, "local": n_local, "complement": n_local},
        "items": result,
    }
    (out / "library.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"完成：{len(result)} 份，{total/1024**3:.2f} GB，缩略图警告 {len(warns)}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
