// global-setup：为整套用例自举被测 uisrv（支持 moon 构建缓存复用、独立指纹跳过与多 worker 隔离双内核）。
//
// 两种模式：
//  1) self（默认）：为每个并行 worker 槽位（0..config.workers-1）各起一对独立双内核
//     （新前端 QING_NEW_UI=all + 旧前端 QING_NEW_UI=0），写入 server-<slot>.json；
//     通过源码指纹或 QING_SKIP_FRONTEND_BUILD / QING_SKIP_CORE_BUILD 跳过重复构建。
//  2) external：环境变量 QING_E2E_URL 指向已运行的 uisrv，单实例直连，不自举内核。
import { spawn, execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FullConfig } from '@playwright/test';
import {
  CORE_BIN,
  E2E_DIR,
  externalUrl,
  listStateFiles,
  readStateFromFile,
  writeState,
  STATE_DIR,
  type KernelState,
  type ServerState,
} from './helpers/server-state';

const REPO_ROOT = path.resolve(E2E_DIR, '..', '..');
const CORE_DIR = path.join(REPO_ROOT, 'src', 'core');
const FRONTEND_DIR = path.join(REPO_ROOT, 'frontend');
const DIST_APP_ENTRY = path.join(CORE_DIR, 'internal', 'uisrv', 'dist', 'app', 'qr.html');
const STAMP_FILE = path.join(STATE_DIR, 'build-stamp.json');

const KERNEL_LABEL = { new: '新前端内核', old: '旧前端内核' } as const;

interface BuildStamp {
  frontend?: string;
  core?: string;
}

function readStamp(): BuildStamp {
  try {
    return JSON.parse(fs.readFileSync(STAMP_FILE, 'utf8')) as BuildStamp;
  } catch {
    return {};
  }
}

function writeStamp(stamp: BuildStamp): void {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STAMP_FILE, JSON.stringify(stamp, null, 2));
}

/** 轻量目录指纹（路径 + mtimeMs + size），用于独立跑 Playwright 时跳过未改动构建 */
function fingerprintPaths(targets: string[], ignoreSubdirs: Set<string>): string {
  const hash = crypto.createHash('sha1');
  const walk = (abs: string): void => {
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    if (st.isFile()) {
      hash.update(`${path.relative(REPO_ROOT, abs)}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
      return;
    }
    if (!st.isDirectory()) return;
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ignoreSubdirs.has(ent.name)) continue;
      walk(path.join(abs, ent.name));
    }
  };
  for (const t of targets) walk(t);
  return hash.digest('hex');
}

function buildFrontend(stamp: BuildStamp): void {
  if (process.env.QING_SKIP_FRONTEND_BUILD === '1') {
    if (!fs.existsSync(DIST_APP_ENTRY)) {
      throw new Error(
        'QING_SKIP_FRONTEND_BUILD=1 但产物缺失（src/core/internal/uisrv/dist/app/qr.html）——先 cd frontend && npm ci && npm run build',
      );
    }
    console.log('[e2e] 复用已有前端产物 dist/app/（QING_SKIP_FRONTEND_BUILD=1）');
    return;
  }

  const fp = fingerprintPaths(
    [
      path.join(FRONTEND_DIR, 'src'),
      path.join(FRONTEND_DIR, 'scripts'),
      path.join(FRONTEND_DIR, 'package.json'),
      path.join(FRONTEND_DIR, 'package-lock.json'),
      path.join(FRONTEND_DIR, 'vite.config.ts'),
      path.join(REPO_ROOT, 'assets', 'icons'),
    ],
    new Set(['node_modules', 'dist', '.svelte-kit']),
  );
  if (process.env.QING_FORCE_BUILD !== '1' && stamp.frontend === fp && fs.existsSync(DIST_APP_ENTRY)) {
    console.log('[e2e] 前端源码未变化，跳过 Vite 构建（缓存命中）');
    return;
  }

  if (!fs.existsSync(path.join(FRONTEND_DIR, 'node_modules'))) {
    throw new Error('frontend/node_modules 不存在——先 cd frontend && npm ci');
  }
  console.log('[e2e] 构建前端（frontend/ → src/core/internal/uisrv/dist/app/）...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    execFileSync(npmCmd, ['run', 'build'], {
      cwd: FRONTEND_DIR,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  } catch (err) {
    throw new Error(`前端构建失败（cd frontend && npm run build）：\n${String(err)}`);
  }
  if (!fs.existsSync(DIST_APP_ENTRY)) {
    throw new Error('前端构建完成但 dist/app/qr.html 不存在——检查 frontend/vite.config.ts 的 outDir');
  }
  stamp.frontend = fp;
  writeStamp(stamp);
}

function buildCore(stamp: BuildStamp): void {
  if (process.env.QING_SKIP_CORE_BUILD === '1') {
    if (!fs.existsSync(CORE_BIN)) {
      throw new Error(`QING_SKIP_CORE_BUILD=1 但内核二进制缺失（${CORE_BIN}）——先运行 moon run core:build-headless`);
    }
    console.log(`[e2e] 复用已有 headless 内核 ${CORE_BIN}（QING_SKIP_CORE_BUILD=1）`);
    return;
  }

  const fp = fingerprintPaths(
    [
      path.join(CORE_DIR, 'go.mod'),
      path.join(CORE_DIR, 'go.sum'),
      path.join(CORE_DIR, 'cmd', 'core'),
      path.join(CORE_DIR, 'internal'),
    ],
    new Set(['node_modules', '.git']),
  );
  if (process.env.QING_FORCE_BUILD !== '1' && stamp.core === fp && fs.existsSync(CORE_BIN)) {
    console.log('[e2e] 内核与嵌入产物未变化，跳过 go build（缓存命中）');
    return;
  }

  console.log('[e2e] 构建 headless 内核（-tags http2legacy）...');
  try {
    execFileSync('go', ['build', '-tags', 'http2legacy', '-o', CORE_BIN, './cmd/core'], {
      cwd: CORE_DIR,
      env: { ...process.env, CGO_ENABLED: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  } catch (err) {
    throw new Error(
      `go build 失败（需要本机可用 go 1.26+，且必须带 -tags http2legacy）：\n${String(err)}`,
    );
  }
  stamp.core = fp;
  writeStamp(stamp);
}

async function main(config?: FullConfig): Promise<void> {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  killStaleKernels();

  const external = externalUrl();
  if (external) {
    writeState({ mode: 'external', apiBase: external, workerSlot: 0 }, 0);
    console.log(`[e2e] external 模式：直连外部 uisrv ${external}（单实例，不自举内核）`);
    return;
  }

  const stamp = readStamp();
  buildFrontend(stamp);
  buildCore(stamp);

  const workerCount = Math.max(1, config?.workers ?? 1);
  console.log(`[e2e] 并行自举 ${workerCount} 组隔离双内核（对应 workers=${workerCount}）...`);

  const started: KernelState[] = [];
  try {
    const slotStates = await Promise.all(
      Array.from({ length: workerCount }, async (_, slot) => {
        const [newFrontend, oldFrontend] = await Promise.all([
          startKernel('all', 'new', slot),
          startKernel('0', 'old', slot),
        ]);
        started.push(newFrontend, oldFrontend);
        const st: ServerState = {
          mode: 'self',
          apiBase: newFrontend.apiBase,
          workerSlot: slot,
          newFrontend,
          oldFrontend,
        };
        writeState(st, slot);
        return st;
      }),
    );
    for (const st of slotStates) {
      console.log(
        `[e2e] 槽位 #${st.workerSlot} 双内核就绪：新前端 ${st.newFrontend!.apiBase}（pid=${st.newFrontend!.pid}）｜` +
          `旧前端 ${st.oldFrontend!.apiBase}（pid=${st.oldFrontend!.pid}）`,
      );
    }
  } catch (err) {
    await Promise.all(started.map((k) => stopKernel(k)));
    throw err;
  }
}

async function startKernel(qingNewUi: 'all' | '0', tag: 'new' | 'old', slot: number): Promise<KernelState> {
  const label = `${KERNEL_LABEL[tag]}#${slot}`;
  const apiPort = await freePort();
  const proxyPort = await freePort();
  const apiBase = `http://127.0.0.1:${apiPort}`;

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), `qing-e2e-w${slot}-${tag}-`));
  const configDir = path.join(sandbox, 'config');
  const certDir = path.join(sandbox, 'certs');
  fs.mkdirSync(configDir, { recursive: true });

  const logFile = path.join(STATE_DIR, `core-w${slot}-${tag}.log`);
  const logStream = fs.openSync(logFile, 'w');
  const child = spawn(
    CORE_BIN,
    ['-addr', `127.0.0.1:${proxyPort}`, '-api', `127.0.0.1:${apiPort}`, '-certdir', certDir],
    {
      cwd: CORE_DIR,
      env: {
        ...process.env,
        QING_CONFIG_DIR: configDir,
        QING_NEW_UI: qingNewUi,
        QING_LOCALE: process.env.QING_LOCALE || 'zh-CN',
        LANG: 'zh_CN.UTF-8',
      },
      stdio: ['ignore', logStream, logStream],
    },
  );

  let exitInfo: string | null = null;
  child.on('exit', (code, signal) => {
    exitInfo = `code=${code} signal=${signal}`;
  });

  const deadline = Date.now() + 60_000;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    if (exitInfo !== null) {
      throw new Error(`${label}提前退出（${exitInfo}），日志见 ${logFile}`);
    }
    try {
      const res = await fetch(`${apiBase}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const body = (await res.json()) as { status?: string };
        if (body.status === 'ok') {
          child.removeAllListeners('exit');
          return {
            apiBase,
            proxyBase: `http://127.0.0.1:${proxyPort}`,
            pid: child.pid,
            sandbox,
            log: logFile,
          };
        }
      }
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  throw new Error(`等待${label} /api/health 超时（60s）：${String(lastErr)}，日志见 ${logFile}`);
}

async function stopKernel(k: KernelState): Promise<void> {
  if (k.pid) {
    try {
      process.kill(k.pid, 'SIGTERM');
    } catch {
      /* 已退出 */
    }
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        process.kill(k.pid, 0);
        await new Promise((r) => setTimeout(r, 100));
      } catch {
        break;
      }
    }
    try {
      process.kill(k.pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
  if (k.sandbox) {
    try {
      fs.rmSync(k.sandbox, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function killStaleKernels(): void {
  const seenPids = new Set<number>();
  for (const file of listStateFiles()) {
    const stale = readStateFromFile(file);
    if (stale && stale.mode === 'self') {
      const legacyShape = stale as ServerState & { pid?: number };
      const pids = [legacyShape.pid, stale.newFrontend?.pid, stale.oldFrontend?.pid].filter(
        (p): p is number => typeof p === 'number',
      );
      for (const pid of pids) {
        if (seenPids.has(pid)) continue;
        seenPids.add(pid);
        try {
          process.kill(pid, 0);
          process.kill(pid, 'SIGKILL');
        } catch {
          /* 已退出 */
        }
      }
    }
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('无法分配空闲端口')));
      }
    });
    srv.on('error', reject);
  });
}

export default main;
