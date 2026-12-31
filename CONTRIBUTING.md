# Contributing to qing

Thank you for your interest in contributing to **qing**! Please read the notes below before submitting a Pull Request.

## Development Prerequisites

- **Go 1.26+** (minimum per `src/core/go.mod`; CI and official releases use **Go 1.27.x**)
- **Node.js 22+** (for `frontend/` and `tests/e2e/`)
- **moon v2 (recommended)**: `npm install -g @moonrepo/cli@2.6.10` — provides content-hash task caching, `--affected` incremental checks, and shared local/CI orchestration (`scripts/preflight.py` falls back automatically to a built-in parallel runner if `moon` is not installed).
- **Windows desktop builds**: MinGW-w64 (`gcc`) + WebView2 Runtime; place the repository under an **ASCII-only path**. `src/core/cmd/desktop/app.syso` is precompiled from `src/assets/app.rc` so plain `go build ./cmd/desktop` includes the icon and manifest; regenerate it via `x86_64-w64-mingw32-windres src/assets/app.rc -O coff -o src/core/cmd/desktop/app.syso` whenever `app.rc` or `icon.ico` changes.
- **macOS desktop builds**: macOS 13+ runtime (matching Go 1.27.x release builds) and Python 3 for `.app` packaging (`purego` requires no CGO).
- **Android builds**: Flutter SDK + JDK 17/21 + Android SDK & NDK

## Key Repository Conventions

1. **Always pass `-tags http2legacy`** for `go build`, `go test`, and `go vet` in `src/core/`:
   ```bash
   cd src/core
   go test -tags http2legacy ./internal/...
   go vet -tags http2legacy ./internal/... ./cmd/core
   ```
   Omitting `-tags http2legacy` silently disables RFC 8441 (WebSocket over HTTP/2) on newer Go toolchains.

2. **Patched `webview_go`**: `src/third_party/webview_go` is a patched local copy referenced via `replace` in `src/core/go.mod`. Do not overwrite it with an upstream module upgrade without preserving the WebView2 background patch.

3. **Icons single source of truth**:
   - All UI icons live as individual SVGs under `assets/icons/*.svg` (Google Material Symbols Outlined, Apache-2.0).
   - After adding/editing icons, regenerate and verify both targets:
     ```bash
     node frontend/scripts/build-icons.mjs
     node frontend/scripts/build-icons.mjs --check
     ```

4. **Embedded `index.html` line endings**:
   - `src/core/internal/uisrv/index.html` uses CRLF line endings; avoid mass reformatting unrelated lines when editing it so diffs stay clean and reviewable.

5. **Unified checks (moon + native caching)**:
   ```bash
   # Incremental check for changed files only (works on shallow clones too)
   python3 scripts/preflight.py --fast

   # Full static + cross-platform + Go unit test gate (cached & parallel)
   moon run :check
   # Equivalent wrapper (auto-falls back when moon is absent):
   python3 scripts/preflight.py --with-test

   # Re-run ONLY failed Go tests from the previous run
   moon run core:test-failed
   # Equivalent: python3 scripts/preflight.py --failed

   # Frontend-only checks (or run individual npm scripts under frontend/)
   moon run frontend:check

   # Playwright E2E (multi-worker isolated dual kernels, skips unchanged builds)
   moon run e2e:smoke        # Chromium 10-spec core smoke
   moon run e2e:test         # Full Chromium + WebKit matrix
   moon run e2e:test-failed  # Re-run only failed specs (--last-failed)
   ```
   When a check fails, fix it and re-run the same command — passing tasks are skipped via content-hash cache and Go package cache. Optional machine-local `QING_GOPATH` / `QING_GOCACHE` overrides can be placed in a gitignored `.env.local` at the repository root.

6. **Shared UI primitives**:
   - Avoid native `alert()` / `confirm()` / `prompt()`; use the shared confirmation dialog and toast helpers.
   - Avoid putting dynamic content into native `title` attributes; use the shared hover tooltip (`#rcTip` / `frontend/src/lib/ui/tip.ts`).

## Pull Request Checklist

- **Run unified preflight before push/release**:
  ```bash
  # Quick incremental check during development
  python3 scripts/preflight.py --fast
  # Full gate before push/release (delegates to `moon run :check` when moon is installed)
  python3 scripts/preflight.py --with-test
  ```
  This runs multi-platform version consistency, Magisk ZIP reproducibility, `cmd/desktop` cross-platform symbol parity (`*_windows.go` vs `*_other.go`), `go vet -tags http2legacy` across `darwin`/`linux`/`windows`, parallel `GOOS=linux` test cross-compilation & Linux stub test parity, SVG sprite icons (`icons:check`), dual-source CSS/theme tokens (`tokens:check`), `svelte-check`, `tsc`, ESLint rules, and cached parallel Go unit tests (failed Go cases are recorded for instant `moon run core:test-failed` reruns).
- **Cloud CI timing relaxation & Linux test parity**:
  - For timing- or performance-sensitive Go tests, keep functional assertions and lower bounds strict, and wrap upper-bound durations/timeouts with `internal/testutil` (`RelaxUpper` / `RelaxSlack`) so cloud CI (`CI=true` / `GITHUB_ACTIONS=true`) automatically relaxes runner jitter (`3x` default).
  - For any Windows-targeted change or test, provide equivalent Linux test coverage (cross-platform test execution for shared logic, or `!windows` / `!windows && !darwin` stub-contract tests for Win32-only subsystems).
- **Never use `[skip ci]`** in commits touching `src/`, `frontend/`, `tests/`, `scripts/`, or `.github/`, so `crosscheck` always validates cross-platform builds and Playwright E2E tests before tagging a release.
- **Keep dual-source tokens & E2E selectors in sync**: Whenever modifying `src/core/internal/uisrv/web/css/{tokens,codethemes}.css`, `caption_theme.js`, or structural IDs/classes in `index.html`, update `frontend/src/styles/` and `tests/e2e/tests/` in the same commit.
- Keep PRs focused on a single feature or bug fix.
- Run `gofmt` on modified `.go` files and ensure `go test -tags http2legacy ./internal/...` passes.
- Update `CHANGELOG.md` under an `Unreleased` heading if your change is user-facing.
- Fill out `.github/pull_request_template.md` accurately.
