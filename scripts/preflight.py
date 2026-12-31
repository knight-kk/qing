#!/usr/bin/env python3
"""qing 推送 / 发版前统一预检入口（优先委托 moon 内容哈希缓存并行编排，无 moon 时自动回退内置并行检查）。

用法：
  python scripts/preflight.py              # 全量静态与跨平台检查（并行 + 内容哈希缓存）
  python scripts/preflight.py --with-test  # 含 Go 后端全量单测（原生并行 + 包缓存）
  python scripts/preflight.py --fast       # 仅检查 Git 改动受影响域（moon --affected）
  python scripts/preflight.py --failed     # 仅精准重跑上次失败的 Go 单测用例
  python scripts/preflight.py --no-cache   # 强制忽略 moon 缓存全量重跑
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
HELPER = ROOT / "scripts" / "moon-helpers.py"


def resolve_moon() -> str | None:
    return shutil.which("moon")


def resolve_npm() -> str:
    found = shutil.which("npm.cmd") or shutil.which("npm")
    if found:
        return found
    for cand in (
        Path(r"D:\Program Files\nodejs\npm.cmd"),
        Path(r"C:\Program Files\nodejs\npm.cmd"),
    ):
        if cand.is_file():
            return str(cand)
    return "npm"


def _collect_local_changed_files() -> list[str]:
    """收集工作区改动文件（兼容浅克隆仓库，供 `moon --affected --stdin` 使用）。"""
    git_bin = shutil.which("git")
    if not git_bin:
        return []
    files: set[str] = set()
    for git_args in (
        ["diff", "--name-only", "HEAD"],
        ["diff", "--name-only", "--cached"],
        ["ls-files", "--others", "--exclude-standard"],
    ):
        r = subprocess.run(
            [git_bin] + git_args,
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if r.returncode == 0:
            for ln in r.stdout.splitlines():
                p = ln.strip().replace("\\", "/")
                if p:
                    files.add(p)
    return sorted(files)


def run_via_moon(moon_bin: str, args: argparse.Namespace) -> int:
    stdin_payload: str | None = None
    if args.failed:
        cmd = [moon_bin, "run", "core:test-failed"]
    elif args.fast:
        changed = _collect_local_changed_files()
        if not changed:
            print("OK 工作区无未提交改动；如需全量校验请运行 `python scripts/preflight.py --with-test`。", flush=True)
            return 0
        cmd = [moon_bin, "run", ":check", "--affected", "--stdin"]
        stdin_payload = json.dumps({"files": changed})
    elif args.with_test:
        cmd = [moon_bin, "run", ":check"]
    else:
        targets = [
            "root:check",
            "core:vet-darwin",
            "core:vet-linux",
            "core:vet-windows",
            "core:test-compile-linux",
        ]
        if (FRONTEND_DIR / "node_modules").is_dir():
            targets.append("frontend:check")
        cmd = [moon_bin, "run"] + targets

    if args.no_cache and not args.failed:
        cmd.append("--force")

    print(f"==> 使用 moon 统一编排执行: {' '.join(cmd)}", flush=True)
    res = subprocess.run(
        cmd,
        cwd=str(ROOT),
        input=stdin_payload,
        text=stdin_payload is not None,
        encoding="utf-8" if stdin_payload is not None else None,
    )
    if res.returncode == 0:
        print("\n✅ preflight 全部通过（已通过项自动缓存，下次重跑毫秒级跳过）。", flush=True)
    else:
        print(
            "\n[FAIL] preflight 存在失败项。修复后直接重跑同一条命令即可（已通过项自动缓存跳过）；"
            "若为 Go 单测失败，也可运行 `moon run core:test-failed` 仅重跑失败用例。",
            file=sys.stderr,
            flush=True,
        )
    return res.returncode


def run_fallback_parallel(args: argparse.Namespace) -> int:
    """无 moon 环境下的兜底并行执行器（不遇错即停，一次汇总全部失败项）。"""
    py = sys.executable
    if args.failed:
        return subprocess.run([py, str(HELPER), "go-test", "--failed"], cwd=str(ROOT)).returncode

    npm_bin = resolve_npm()
    tasks: list[tuple[str, list[str], Path]] = [
        ("version", [py, "scripts/release-notes.py", "--check"], ROOT),
        ("magisk", [py, "scripts/build-magisk-zip.py", "--check"], ROOT),
        ("i18n", [py, "scripts/check-i18n.py", "--release"], ROOT),
        ("css-no-jitter", [py, str(HELPER), "css-no-jitter"], ROOT),
        ("dist-clean", [py, str(HELPER), "dist-clean"], ROOT),
        ("ssot", [py, "tools/ui_ssot_check.py"], ROOT),
        ("code-map", [py, str(HELPER), "code-map"], ROOT),
        ("vet-darwin", [py, str(HELPER), "go-vet", "darwin"], ROOT),
        ("vet-linux", [py, str(HELPER), "go-vet", "linux"], ROOT),
        ("vet-windows", [py, str(HELPER), "go-vet", "windows"], ROOT),
        ("linux-test-compile", [py, str(HELPER), "go-linux-test-compile"], ROOT),
    ]
    if (FRONTEND_DIR / "node_modules").is_dir():
        tasks.extend([
            ("icons:check", [npm_bin, "run", "icons:check"], FRONTEND_DIR),
            ("tokens:check", [npm_bin, "run", "tokens:check"], FRONTEND_DIR),
            ("svelte-check", [npm_bin, "run", "check"], FRONTEND_DIR),
            ("typecheck", [npm_bin, "run", "typecheck"], FRONTEND_DIR),
            ("eslint", [npm_bin, "run", "lint"], FRONTEND_DIR),
            ("eslint:counterexamples", [npm_bin, "run", "lint:counterexamples"], FRONTEND_DIR),
        ])
    else:
        print("WARN 未安装 frontend/node_modules，跳过前端静态检查", flush=True)

    if args.with_test:
        go_cmd = [py, str(HELPER), "go-test"]
        if args.no_cache:
            go_cmd.append("--no-cache")
        tasks.append(("go-test", go_cmd, ROOT))

    print(f"==> 未检测到 moon，使用内置并行回退模式执行 {len(tasks)} 项检查（不遇错即停）...", flush=True)
    t0 = time.monotonic()
    failed: list[tuple[str, int, str]] = []

    def _exec(name: str, cmd: list[str], cwd: Path) -> tuple[str, int, float, str]:
        st = time.monotonic()
        r = subprocess.run(
            cmd,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        return name, r.returncode, time.monotonic() - st, (r.stdout + r.stderr).strip()

    workers = min(6, max(2, os.cpu_count() or 4))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_exec, n, c, d) for n, c, d in tasks]
        for fut in as_completed(futs):
            name, rc, dt, out = fut.result()
            tag = "OK  " if rc == 0 else "FAIL"
            print(f"  [{tag}] {name:<24} ({dt:.2f}s)", flush=True)
            if rc != 0:
                failed.append((name, rc, out))

    total = time.monotonic() - t0
    if failed:
        print(f"\n[FAIL] 共 {len(failed)}/{len(tasks)} 项失败（总耗时 {total:.2f}s）：", file=sys.stderr, flush=True)
        for name, rc, out in sorted(failed):
            print(f"\n--- {name} (exit={rc}) ---\n{out}", file=sys.stderr, flush=True)
        return 1

    print(f"\n✅ preflight 全部通过（{len(tasks)} 项，耗时 {total:.2f}s）。", flush=True)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="qing 推送与发版前统一预检门禁")
    ap.add_argument("--with-test", action="store_true", help="同时运行 Go 后端全量单测")
    ap.add_argument("--fast", action="store_true", help="仅检查 Git 变更受影响域（moon --affected）")
    ap.add_argument("--failed", action="store_true", help="仅精准重跑上次失败的 Go 单测用例")
    ap.add_argument("--no-cache", action="store_true", help="忽略缓存强制重跑")
    ap.add_argument("--no-moon", action="store_true", help="跳过 moon，直接使用内置并行回退执行器")
    args = ap.parse_args()

    moon_bin = None if args.no_moon else resolve_moon()
    if moon_bin:
        return run_via_moon(moon_bin, args)
    return run_fallback_parallel(args)


if __name__ == "__main__":
    raise SystemExit(main())
