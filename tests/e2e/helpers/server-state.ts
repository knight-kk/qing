// 被测 uisrv 的连接信息在 global-setup / 测试 worker / global-teardown 三方之间
// 通过 e2e/.state/server[-<slot>].json 传递（workers 是独立子进程，内存变量不共享）。
//
// 多 worker 并行隔离：
// - Playwright 为每个并行槽位注入环境变量 TEST_PARALLEL_INDEX（0..workers-1）；
// - global-setup 为每个槽位各起一对独立双内核并写入 server-<slot>.json（槽位 0 同时镜像 server.json）；
// - readState() 默认按当前 worker 槽位读取专属状态文件，全部 28 个 spec 无需改动即可安全并行。
import * as fs from 'node:fs';
import * as path from 'node:path';

export const E2E_DIR = __dirname ? path.resolve(__dirname, '..') : process.cwd();
export const STATE_DIR = path.join(E2E_DIR, '.state');
export const STATE_FILE = path.join(STATE_DIR, 'server.json');

/** 自举模式下内核二进制的输出路径（构建产物，git 忽略；Windows 自动带 .exe 后缀） */
export const CORE_BIN = path.join(
  STATE_DIR,
  process.platform === 'win32' ? 'qing-core.exe' : 'qing-core',
);

/** self 模式下单个内核实例的连接与生命周期信息（#23 双内核底座） */
export interface KernelState {
  /** uisrv API 直连地址，如 http://127.0.0.1:9413 */
  apiBase: string;
  /** 内核代理地址（抓包造数用） */
  proxyBase?: string;
  /** 内核进程 pid（teardown 停进程用） */
  pid?: number;
  /** 临时沙箱目录（配置/证书隔离；teardown 删除） */
  sandbox?: string;
  /** 内核日志文件路径（排障用） */
  log?: string;
}

export interface ServerState {
  /** self = 本套件自举的无壳内核；external = 外部（如 macos.yml 起的 .app）提供的 uisrv */
  mode: 'self' | 'external';
  /**
   * 默认入口地址：self = 新前端内核（newFrontend.apiBase）；external = 唯一实例。
   * 显式入口见 helpers/kernels.ts（newUiApiBase / legacyApiBase）。
   */
  apiBase: string;
  /** external 模式可在运行期经 /api/proxy/config 探测后回填（抓包用） */
  proxyBase?: string;
  /** 当前状态所属的并行槽位（0-based） */
  workerSlot?: number;
  /** self 模式的两个内核实例（互不串扰：独立端口、独立沙箱、独立日志）。 */
  newFrontend?: KernelState;
  oldFrontend?: KernelState;
}

export function currentWorkerSlot(): number {
  const raw = process.env.TEST_PARALLEL_INDEX;
  if (!raw) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function stateFileForSlot(slot: number): string {
  return path.join(STATE_DIR, `server-${slot}.json`);
}

export function listStateFiles(): string[] {
  if (!fs.existsSync(STATE_DIR)) return [];
  return fs
    .readdirSync(STATE_DIR)
    .filter((name) => /^server(-\d+)?\.json$/.test(name))
    .sort()
    .map((name) => path.join(STATE_DIR, name));
}

export function readStateFromFile(filePath: string): ServerState | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as ServerState;
  } catch {
    return null;
  }
}

export function readState(slot?: number): ServerState | null {
  const targetSlot = slot ?? currentWorkerSlot();
  const slotState = readStateFromFile(stateFileForSlot(targetSlot));
  if (slotState) return slotState;
  return readStateFromFile(STATE_FILE);
}

export function writeState(state: ServerState, slot?: number): void {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const payload = JSON.stringify(state, null, 2);
  if (typeof slot === 'number') {
    fs.writeFileSync(stateFileForSlot(slot), payload);
    if (slot === 0) {
      fs.writeFileSync(STATE_FILE, payload);
    }
    return;
  }
  fs.writeFileSync(STATE_FILE, payload);
}

/** 环境变量 QING_E2E_URL：外部 uisrv 直连地址（macos.yml 冒烟复用入口）。
 *  self 模式不得设置它——设置了会被解析成 external（单实例）模式。 */
export function externalUrl(): string | null {
  const u = (process.env.QING_E2E_URL || '').trim();
  return u ? u.replace(/\/+$/, '') : null;
}
