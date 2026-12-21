#!/usr/bin/env python3
"""把 ../puzi-library 里的曲谱 / 缩略图 / 索引上传到 Cloudflare R2（bucket: beike-music）。

可断点续传：
  - 按 library.json 引用的文件清单上传（不碰目录里的孤儿文件）
  - 每块先用公开地址 HEAD 核对哪些对象已经在桶里（大小一致才算），已存在的跳过
  - 分块调用 wrangler r2 bulk put，失败只重试当前块
  - 全部对象确认就位后才上传 library.json（gzip 压缩，浏览器 fetch 会自动解压）

用法：
  python scripts/upload-library.py [库目录] [--chunk 1000] [--concurrency 12]
  python scripts/upload-library.py --audit-only        # 只全量核对桶里是否齐全
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import random
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

BUCKET = "beike-music"
DEV_URL = "https://pub-ac6c486256464d70ad46f1c5518137f3.r2.dev/"
CT_MAP = {".pdf": "application/pdf", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png"}
IMMUTABLE = "public, max-age=31536000, immutable"
# 公开 dev 地址对单 IP 有频率限制（突发并发会返回 403/1015），核对时保持温和速率
HEAD_WORKERS = 4
HEAD_MIN_INTERVAL = 0.05  # 秒/请求（全局），约 20 req/s 上限


class PacedSession:
    """按全局最小间隔节流的 HEAD 客户端，每个线程复用自己的 keep-alive 连接。"""

    def __init__(self) -> None:
        self.local = threading.local()
        self.lock = threading.Lock()
        self.next_at = 0.0

    def head(self, key: str) -> tuple[int, int]:
        with self.lock:
            now = time.monotonic()
            wait = self.next_at - now
            self.next_at = max(now, self.next_at) + HEAD_MIN_INTERVAL
        if wait > 0.01:
            time.sleep(wait)
        sess = getattr(self.local, "sess", None)
        if sess is None:
            sess = self.local.sess = requests.Session()
        for attempt in range(4):
            try:
                r = sess.head(DEV_URL + key, timeout=20, allow_redirects=True)
                if r.status_code == 403 and attempt < 3:  # 被临时限流，歇一下再问
                    time.sleep(2 + attempt * 3)
                    continue
                return r.status_code, int(r.headers.get("Content-Length", -1))
            except requests.RequestException:
                if attempt == 3:
                    return -1, -1
                time.sleep(1 + attempt * 2)
        return -1, -1


def collect(lib: Path) -> list[dict]:
    """library.json 实际引用的所有对象（文件缺失直接报错，不静默跳过）。"""
    data = json.loads((lib / "library.json").read_text(encoding="utf-8"))
    keys: set[str] = set()
    for item in data.get("items", []):
        keys.update(item.get("files") or [])
        if item.get("thumb"):
            keys.add(item["thumb"])
    entries = []
    missing = []
    for key in sorted(keys):
        p = lib / key
        if not p.is_file():
            missing.append(key)
            continue
        ext = p.suffix.lower()
        if ext not in CT_MAP:
            raise SystemExit(f"未知文件类型：{key}")
        entries.append({"key": key, "file": str(p), "size": p.stat().st_size, "ct": CT_MAP[ext]})
    if missing:
        raise SystemExit(f"library.json 引用了 {len(missing)} 个不存在的文件，例如：{missing[:3]}")
    return entries


def audit(paced: PacedSession, entries: list[dict]) -> list[dict]:
    """返回尚未在桶里（或大小不符）的条目。"""
    if not entries:
        return []

    def probe(e: dict) -> bool:
        code, length = paced.head(e["key"])
        return code == 200 and length == e["size"]

    with ThreadPoolExecutor(max_workers=HEAD_WORKERS) as ex:
        present = list(ex.map(probe, entries))
    return [e for e, ok in zip(entries, present) if not ok]


def wrangler_env() -> dict:
    return dict(os.environ, CI="true", WRANGLER_HIDE_BANNER="true", WRANGLER_SEND_METRICS="false")


def bulk_put(lib: Path, ct: str, batch: list[dict], concurrency: int) -> int:
    manifest = lib / f"_upload_{ct.split('/')[1]}.json"
    payload = [{"key": e["key"], "file": e["file"]} for e in batch]
    manifest.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    cmd = (
        f'npx --yes wrangler r2 bulk put {BUCKET} --remote -y --filename "{manifest}" --ct {ct} '
        f'--cc "{IMMUTABLE}" --concurrency {concurrency}'
    )
    print(f"  bulk put {ct}: {len(batch)} 个（并发 {concurrency}）", flush=True)
    return subprocess.call(cmd, shell=True, env=wrangler_env())


def upload_group(lib: Path, paced: PacedSession, ct: str, entries: list[dict], chunk: int, concurrency: int) -> bool:
    print(f"[{ct}] 共 {len(entries)} 个对象", flush=True)
    for pos in range(0, len(entries), chunk):
        part = entries[pos:pos + chunk]
        batch = audit(paced, part)
        skipped = len(part) - len(batch)
        if not batch:
            print(f"[{ct}] {pos + len(part)}/{len(entries)} 已在桶里，跳过 {skipped}", flush=True)
            continue
        rc = 1
        for attempt in range(1, 7):
            rc = bulk_put(lib, ct, batch, concurrency)
            if rc == 0:
                break
            wait = min(90, 10 * attempt + random.randint(0, 5))
            print(f"  块失败 rc={rc}，{wait}s 后核对并重试（第 {attempt} 次）", flush=True)
            time.sleep(wait)
            batch = audit(paced, batch)
            if not batch:
                rc = 0
                break
        if rc != 0:
            print(f"[{ct}] 块重试耗尽，停止本组（重新运行本脚本可续传）", flush=True)
            return False
        print(f"[{ct}] {pos + len(part)}/{len(entries)} 完成（跳过已存在 {skipped}）", flush=True)
    return True


def put_index(lib: Path) -> int:
    raw = (lib / "library.json").read_bytes()
    gz = gzip.compress(raw, 6, mtime=0)
    tmp = lib / "library.json.gz"
    tmp.write_bytes(gz)
    cmd = (
        f'npx --yes wrangler r2 object put {BUCKET}/library.json --remote --file "{tmp}" '
        f'--ct "application/json; charset=utf-8" --ce gzip --cc "public, max-age=300"'
    )
    print(f"上传 library.json（{len(raw)} B → gzip {len(gz)} B）", flush=True)
    return subprocess.call(cmd, shell=True, env=wrangler_env())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("lib", nargs="?", default=str(Path(__file__).resolve().parents[2] / "puzi-library"))
    ap.add_argument("--chunk", type=int, default=1000, help="每块核对/上传的对象数")
    ap.add_argument("--concurrency", type=int, default=12)
    ap.add_argument("--audit-only", action="store_true", help="只全量核对桶里是否齐全")
    args = ap.parse_args()

    lib = Path(args.lib)
    paced = PacedSession()
    entries = collect(lib)
    total_bytes = sum(e["size"] for e in entries)
    print(f"library.json 引用 {len(entries)} 个对象，{total_bytes / 1024 ** 3:.2f} GB", flush=True)

    if args.audit_only:
        missing = audit(paced, entries)
        print(f"核对完成：已在桶里 {len(entries) - len(missing)}，缺 {len(missing)}", flush=True)
        for e in missing[:20]:
            print("  缺:", e["key"])
        return 0 if not missing else 1

    groups: dict[str, list[dict]] = {}
    for e in entries:
        groups.setdefault(e["ct"], []).append(e)
    for ct, items in groups.items():
        if not upload_group(lib, paced, ct, items, args.chunk, args.concurrency):
            return 1

    print("全量复核中（逐个 HEAD 确认，约需数分钟）…", flush=True)
    missing = audit(paced, entries)
    if missing:
        print(f"复核发现还有 {len(missing)} 个没传上，先不传索引。例：{missing[0]['key']}", flush=True)
        return 1
    print("全部对象已在桶里且大小一致。", flush=True)
    rc = put_index(lib)
    print("索引上传完成" if rc == 0 else f"索引上传失败 rc={rc}", flush=True)
    return rc


if __name__ == "__main__":
    sys.exit(main())
