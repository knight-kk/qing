#!/usr/bin/env python3
"""qing 跨平台测试与门禁辅助脚本（供 moon 任务、preflight 与 CI 共用）。

职责：
- 消除 Windows PowerShell 与 Linux/macOS Bash 之间的环境变量与路径差异；
- 恢复 Go 原生包级测试缓存与并发执行，并通过 `-json` 记录精确失败用例以支持 `--failed` 毫秒级续跑；
- 并发执行 Linux 测试交叉编译，收敛 CSS 防像素抖动巡检与 dist 干净检查。
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import re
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
CORE_DIR = ROOT / "src" / "core"
FAIL_STATE_FILE = ROOT / ".moon" / "cache" / "last-go-failures.json"
BUILD_TAGS = "http2legacy"


def resolve_go() -> str:
    env_go = os.environ.get("QING_GO", "").strip()
    if env_go and Path(env_go).is_file():
        return env_go
    found = shutil.which("go")
    if found:
        return found
    for cand in (
        Path(r"C:\Program Files\Go\bin\go.exe"),
        Path("/usr/local/go/bin/go"),
    ):
        if cand.is_file():
            return str(cand)
    return "go"


def resolve_mingw_bin() -> str | None:
    env_mw = os.environ.get("QING_MINGW", "").strip()
    if env_mw and Path(env_mw).is_dir():
        return env_mw
    gcc = shutil.which("gcc")
    if gcc:
        return str(Path(gcc).resolve().parent)
    home = Path.home()
    for cand in (
        home / "mingw64" / "bin",
        Path(r"C:\msys64\ucrt64\bin"),
        Path(r"C:\msys64\mingw64\bin"),
    ):
        if (cand / "gcc.exe").is_file() or (cand / "gcc").is_file():
            return str(cand)
    return None


def _load_local_env() -> dict[str, str]:
    """读取可选的未追踪本地覆盖文件 `.env.local`（仅用于本机缓存/工具链路径，绝不入库）。"""
    out: dict[str, str] = {}
    env_file = ROOT / ".env.local"
    if not env_file.is_file():
        return out
    try:
        for raw in env_file.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k:
                out[k] = v
    except OSError:
        pass
    return out


def resolve_go_env(cgo: int = 0) -> dict[str, str]:
    env = os.environ.copy()
    for k, v in _load_local_env().items():
        env.setdefault(k, v)
    env.setdefault("GOTOOLCHAIN", "local")
    if not env.get("GOPROXY", "").strip():
        env["GOPROXY"] = "https://goproxy.cn,https://proxy.golang.org,direct"
    if env.get("QING_GOPATH", "").strip():
        env["GOPATH"] = env["QING_GOPATH"].strip()
    if env.get("QING_GOCACHE", "").strip():
        env["GOCACHE"] = env["QING_GOCACHE"].strip()
    env["CGO_ENABLED"] = "1" if cgo else "0"

    # 本地受限 Windows 环境下，%TEMP% 可能触发安全策略拦截；存在工作区 gotmp 时自动重定向
    local_gotmp = ROOT / ".workbuddy" / "gotmp" / "tmp"
    if sys.platform == "win32" and (ROOT / ".workbuddy").is_dir():
        local_gotmp.mkdir(parents=True, exist_ok=True)
        tmp_str = str(local_gotmp)
        env["TMP"] = env["TEMP"] = env["TMPDIR"] = tmp_str
    return env


def _load_fail_state() -> dict[str, list[str]]:
    if not FAIL_STATE_FILE.is_file():
        return {}
    try:
        data = json.loads(FAIL_STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {str(k): [str(x) for x in v] for k, v in data.items() if isinstance(v, list)}
    except Exception:
        pass
    return {}


def _save_fail_state(failures: dict[str, list[str]]) -> None:
    FAIL_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    if not failures:
        try:
            FAIL_STATE_FILE.unlink(missing_ok=True)
        except OSError:
            pass
        return
    FAIL_STATE_FILE.write_text(
        json.dumps(failures, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _run_go_test_stream(go_bin: str, argv: list[str], env: dict[str, str]) -> tuple[int, dict[str, list[str]]]:
    """执行 `go test -json`，流式打印简洁进度并精确采集失败包与失败顶层用例名。"""
    proc = subprocess.Popen(
        [go_bin, "test", "-tags", BUILD_TAGS, "-json"] + argv,
        cwd=str(CORE_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert proc.stdout is not None

    pkg_outputs: dict[str, list[str]] = {}
    test_outputs: dict[tuple[str, str], list[str]] = {}
    failed_tests: dict[str, set[str]] = {}
    failed_pkgs: set[str] = set()
    passed_count = 0
    cached_count = 0
    failed_pkg_count = 0

    for raw in proc.stdout:
        line = raw.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            print(line, flush=True)
            continue

        action = ev.get("Action", "")
        pkg = ev.get("Package", "")
        test = ev.get("Test", "")
        out = ev.get("Output", "")

        if action == "output" and out:
            if test:
                test_outputs.setdefault((pkg, test), []).append(out)
            else:
                pkg_outputs.setdefault(pkg, []).append(out)
        elif action == "fail":
            if test:
                top_test = test.split("/", 1)[0]
                failed_tests.setdefault(pkg, set()).add(top_test)
                # 仅在失败时吐出该用例日志，保持正常输出极简
                for chunk in test_outputs.get((pkg, test), []):
                    sys.stdout.write(chunk)
                sys.stdout.flush()
            elif pkg:
                failed_pkgs.add(pkg)
                failed_pkg_count += 1
                if pkg not in failed_tests:
                    for chunk in pkg_outputs.get(pkg, []):
                        sys.stdout.write(chunk)
                elapsed = ev.get("Elapsed", 0.0)
                print(f"FAIL\t{pkg}\t{elapsed:.2f}s", flush=True)
        elif action == "pass" and pkg and not test:
            passed_count += 1
            elapsed = ev.get("Elapsed", 0.0)
            is_cached = any("(cached)" in s for s in pkg_outputs.get(pkg, []))
            if is_cached:
                cached_count += 1
                print(f"ok  \t{pkg}\t(cached)", flush=True)
            else:
                print(f"ok  \t{pkg}\t{elapsed:.2f}s", flush=True)
        elif action == "skip" and pkg and not test:
            print(f"?   \t{pkg}\t[no test files]", flush=True)

    rc = proc.wait()
    result_map: dict[str, list[str]] = {}
    for pkg in sorted(failed_pkgs | set(failed_tests.keys())):
        result_map[pkg] = sorted(failed_tests.get(pkg, set()))

    summary = f"Go test 汇总: 通过 {passed_count} 包（其中缓存命中 {cached_count} 包），失败 {failed_pkg_count} 包"
    print(summary, flush=True)
    return rc, result_map


def cmd_go_test(args: argparse.Namespace) -> int:
    go_bin = resolve_go()
    env = resolve_go_env(cgo=0)
    t0 = time.monotonic()

    if args.failed:
        prev = _load_fail_state()
        if not prev:
            print("OK 上次无失败的 Go 测试记录，无需补跑。", flush=True)
            return 0
        print(f"==> 仅重跑上次失败的 Go 用例（{len(prev)} 个包）", flush=True)
        remaining: dict[str, list[str]] = {}
        overall_rc = 0
        for pkg, tests in prev.items():
            argv = ["-count=1", "-timeout", args.timeout]
            if tests:
                pattern = "^(" + "|".join(re.escape(t) for t in tests) + ")$"
                argv += ["-run", pattern]
            argv.append(pkg)
            rc, failed_now = _run_go_test_stream(go_bin, argv, env)
            if rc != 0:
                overall_rc = rc
                remaining[pkg] = failed_now.get(pkg, tests)
        _save_fail_state(remaining)
        dt = time.monotonic() - t0
        if overall_rc == 0:
            print(f"OK 所有上次失败的 Go 用例已全部修复（{dt:.2f}s）。", flush=True)
        else:
            print(f"FAIL 仍有 {len(remaining)} 个包存在失败（{dt:.2f}s）。", file=sys.stderr, flush=True)
        return overall_rc

    pkgs = args.pkgs if args.pkgs else ["./internal/...", "./tools/paritydump/..."]
    argv = ["-timeout", args.timeout]
    if args.no_cache:
        argv.append("-count=1")
    if args.race:
        argv.append("-race")
    if args.run:
        argv += ["-run", args.run]
    argv.extend(pkgs)

    rc, failed_map = _run_go_test_stream(go_bin, argv, env)
    if rc == 0:
        # 仅在全量或无过滤且全部通过时清空失败记录；局部通过时从失败记录中剔除已通过包
        if not args.run and pkgs == ["./internal/...", "./tools/paritydump/..."]:
            _save_fail_state({})
        else:
            prev = _load_fail_state()
            if prev:
                for p in pkgs:
                    prev.pop(p, None)
                _save_fail_state(prev)
    else:
        prev = _load_fail_state()
        prev.update(failed_map)
        _save_fail_state(prev)
        print("提示：修复后可直接运行 `moon run core:test-failed` 仅重跑失败用例，或重跑 `moon run core:test`（已通过包自动缓存跳过）。", flush=True)

    dt = time.monotonic() - t0
    print(f"耗时: {dt:.2f}s", flush=True)
    return rc


def cmd_go_vet(args: argparse.Namespace) -> int:
    go_bin = resolve_go()
    target = args.target
    if target == "darwin":
        env = resolve_go_env(cgo=0)
        env.update({"GOOS": "darwin", "GOARCH": "arm64"})
        cmd = [go_bin, "vet", "-tags", "http2legacy purego", "./internal/...", "./cmd/core", "./cmd/desktop-mac"]
    elif target == "linux":
        env = resolve_go_env(cgo=0)
        env.update({"GOOS": "linux", "GOARCH": "amd64"})
        cmd = [go_bin, "vet", "-tags", BUILD_TAGS, "./internal/...", "./cmd/core", "./tools/paritydump"]
    elif target == "windows":
        env = resolve_go_env(cgo=1)
        env.update({"GOOS": "windows", "GOARCH": "amd64"})
        if sys.platform == "win32":
            mw = resolve_mingw_bin()
            if not mw:
                print("SKIP 未检测到本地 MinGW/GCC，跳过 Windows CGO vet", flush=True)
                return 0
            env["PATH"] = mw + os.pathsep + env.get("PATH", "")
        elif shutil.which("x86_64-w64-mingw32-gcc"):
            env["CC"] = "x86_64-w64-mingw32-gcc"
            env["CXX"] = "x86_64-w64-mingw32-g++"
        else:
            print("SKIP 当前环境未安装 x86_64-w64-mingw32-gcc，跳过 Windows CGO vet", flush=True)
            return 0
        cmd = [go_bin, "vet", "-unsafeptr=false", "-tags", BUILD_TAGS, "./internal/...", "./cmd/core", "./cmd/desktop"]
    else:
        print(f"未知 vet 目标: {target}", file=sys.stderr)
        return 2

    res = subprocess.run(cmd, cwd=str(CORE_DIR), env=env)
    if res.returncode == 0:
        print(f"OK go-vet-{target}", flush=True)
    return res.returncode


def cmd_go_linux_test_compile(_args: argparse.Namespace) -> int:
    """并发交叉编译 GOOS=linux 全包测试并核验 Linux 桩契约单测齐备。"""
    go_bin = resolve_go()
    env = resolve_go_env(cgo=0)
    env.update({"GOOS": "linux", "GOARCH": "amd64"})

    required_stubs = [
        "internal/testutil/ci_timing.go",
        "internal/testutil/ci_timing_test.go",
        "internal/sysops/sysops_other_test.go",
        "internal/sysproc/sysproc_other_test.go",
        "internal/tun/device_other_test.go",
        "internal/ai/tools_shell_other_test.go",
        "internal/ai/secret_protector_stub_test.go",
        "internal/uisrv/ai_protector_stub_test.go",
    ]
    missing = [rel for rel in required_stubs if not (CORE_DIR / rel).is_file()]
    if missing:
        print("缺少以下 Linux 适配或云端性能放宽测试文件：\n  - " + "\n  - ".join(missing), file=sys.stderr)
        return 1

    lst = subprocess.run(
        [go_bin, "list", "-tags", BUILD_TAGS, "./internal/...", "./tools/paritydump/..."],
        cwd=str(CORE_DIR),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if lst.returncode != 0:
        print(lst.stdout + lst.stderr, file=sys.stderr)
        return lst.returncode

    pkgs = [p.strip() for p in lst.stdout.splitlines() if p.strip()]
    workers = min(8, max(2, os.cpu_count() or 4))

    def compile_one(pkg: str) -> tuple[str, int, str]:
        r = subprocess.run(
            [go_bin, "test", "-tags", BUILD_TAGS, "-c", "-o", os.devnull, pkg],
            cwd=str(CORE_DIR),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        return pkg, r.returncode, (r.stdout + r.stderr)

    failed: list[tuple[str, str]] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(compile_one, p) for p in pkgs]
        for fut in as_completed(futs):
            pkg, rc, out = fut.result()
            if rc != 0:
                failed.append((pkg, out))

    if failed:
        for pkg, out in sorted(failed):
            print(f"[FAIL] Linux 测试编译失败: {pkg}\n{out}", file=sys.stderr)
        return 1
    print(
        f"OK linux-test-compile — 并发核验 {len(pkgs)} 个包 GOOS=linux 测试编译 + {len(required_stubs)} 个 Linux 桩文件全部通过",
        flush=True,
    )
    return 0


def cmd_go_build_headless(args: argparse.Namespace) -> int:
    go_bin = resolve_go()
    env = resolve_go_env(cgo=0)
    out = Path(args.out)
    if not out.is_absolute():
        out = (ROOT / out).resolve()
    if sys.platform == "win32" and out.suffix.lower() != ".exe":
        out = out.with_suffix(".exe")
    out.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(
        [go_bin, "build", "-tags", BUILD_TAGS, "-o", str(out), "./cmd/core"],
        cwd=str(CORE_DIR),
        env=env,
    )
    if res.returncode == 0:
        print(f"OK go-build-headless -> {out}", flush=True)
    return res.returncode


def cmd_css_no_jitter(_args: argparse.Namespace) -> int:
    uisrv_dir = CORE_DIR / "internal" / "uisrv"
    css_files = sorted(uisrv_dir.rglob("*.css"))
    if len(css_files) < 15:
        print(f"[FAIL] 仅发现 {len(css_files)} 个 CSS 文件，预期 >=15", file=sys.stderr)
        return 1

    rule_re = re.compile(r"([^{}@]+)\{([^{}]+)\}")
    hover_filter_re = re.compile(r"\bfilter\s*:\s*(?!none\b)")
    interactive_scale_re = re.compile(r"\btransform\s*:\s*[^;]*scale\(")
    hover_display_re = re.compile(r"\bdisplay\s*:\s*(flex|inline-flex|block|grid)\b")
    modal_sel_re = re.compile(r"\.(redlg|rpd|cgdlg|namedlg|qr-dialog)\b|#gwDlg\b")
    modal_half_re = re.compile(r"translate\([^)]*-50%")

    violations: list[str] = []
    for f in css_files:
        rel = f.relative_to(uisrv_dir).as_posix()
        raw = f.read_text(encoding="utf-8", errors="replace")
        clean = re.sub(r"/\*[\s\S]*?\*/", "", raw)
        for m in rule_re.finditer(clean):
            sel = re.sub(r"\s+", " ", m.group(1)).strip()
            body = re.sub(r"\s+", " ", m.group(2)).strip()
            if ":hover" in sel and hover_filter_re.search(body):
                violations.append(f"[hover-filter] {rel} | {sel} => {body}")
            if (":hover" in sel or ":active" in sel) and interactive_scale_re.search(body):
                violations.append(f"[interactive-scale] {rel} | {sel} => {body}")
            if ":hover" in sel and hover_display_re.search(body):
                violations.append(f"[hover-display] {rel} | {sel} => {body}")
            if modal_sel_re.search(sel) and modal_half_re.search(body):
                violations.append(f"[modal-half-pixel] {rel} | {sel} => {body}")

    if violations:
        print("\n".join(violations), file=sys.stderr)
        print(f"[FAIL] CSS 防抖巡检发现 {len(violations)} 处违规", file=sys.stderr)
        return 1
    print(f"OK css-no-jitter — 扫描 {len(css_files)} 个 CSS 文件，0 处防抖违规", flush=True)
    return 0


def cmd_dist_clean(_args: argparse.Namespace) -> int:
    git_bin = shutil.which("git")
    if not git_bin:
        print("WARN 跳过 dist-clean（未找到 git）", flush=True)
        return 0
    res = subprocess.run(
        [git_bin, "ls-files", "src/core/internal/uisrv/dist/app"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if res.returncode != 0:
        print(res.stderr, file=sys.stderr)
        return res.returncode
    tracked = [ln.strip() for ln in res.stdout.splitlines() if ln.strip()]
    if tracked:
        print("以下 Vite 构建产物被 Git 追踪：\n  - " + "\n  - ".join(tracked), file=sys.stderr)
        return 1
    print("OK dist-clean — src/core/internal/uisrv/dist/app 无误追踪产物", flush=True)
    return 0


def cmd_code_map(_args: argparse.Namespace) -> int:
    script = ROOT / "docs" / "code-map" / "check_map.py"
    if not script.is_file():
        print("SKIP docs/code-map/check_map.py 不存在（公开仓库/CI 环境跳过）", flush=True)
        return 0
    res = subprocess.run([sys.executable, str(script)], cwd=str(ROOT))
    return res.returncode


def main() -> int:
    ap = argparse.ArgumentParser(description="qing 跨平台测试与门禁辅助工具")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_test = sub.add_parser("go-test", help="Go 原生并行缓存单测（支持 --failed 精准续跑）")
    p_test.add_argument("--failed", action="store_true", help="仅重跑上次失败的 Go 用例")
    p_test.add_argument("--no-cache", action="store_true", help="禁用 Go 测试缓存（-count=1）")
    p_test.add_argument("--race", action="store_true", help="开启 -race 竞态检测")
    p_test.add_argument("--run", default="", help="传递给 go test -run 的正则")
    p_test.add_argument("--timeout", default="10m", help="单测超时时间（默认 10m）")
    p_test.add_argument("pkgs", nargs="*", help="包路径，默认 ./internal/... ./tools/paritydump/...")
    p_test.set_defaults(fn=cmd_go_test)

    p_vet = sub.add_parser("go-vet", help="按目标平台执行 go vet")
    p_vet.add_argument("target", choices=["darwin", "linux", "windows"])
    p_vet.set_defaults(fn=cmd_go_vet)

    sub.add_parser("go-linux-test-compile", help="并发交叉编译 Linux 测试包并校验桩文件").set_defaults(
        fn=cmd_go_linux_test_compile
    )

    p_bh = sub.add_parser("go-build-headless", help="构建无壳 headless 内核（供 E2E 复用）")
    p_bh.add_argument("--out", default="tests/e2e/.state/qing-core")
    p_bh.set_defaults(fn=cmd_go_build_headless)

    sub.add_parser("css-no-jitter", help="静态 CSS 防像素抖动巡检").set_defaults(fn=cmd_css_no_jitter)
    sub.add_parser("dist-clean", help="检查 Vite 产物未被 Git 误追踪").set_defaults(fn=cmd_dist_clean)
    sub.add_parser("code-map", help="运行本地代码地图防漂移检查（若存在）").set_defaults(fn=cmd_code_map)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
