// global-teardown：停掉 self 模式全部并行槽位自举的内核并清理所有临时沙箱，不留残留进程与目录。
// external 模式（QING_E2E_URL）不归本套管：外部起的 .app 由 CI 步骤自行管理生命周期。
import * as fs from 'node:fs';
import { listStateFiles, readStateFromFile, type KernelState } from './helpers/server-state';

/** SIGTERM → 5s 宽限 → SIGKILL，确认退出后删沙箱（避免端口/目录泄漏影响下一轮） */
async function stopKernel(k: KernelState): Promise<boolean> {
  if (!k.pid) return false;
  try {
    process.kill(k.pid, 'SIGTERM');
  } catch {
    /* 已退出 */
  }
  const deadline = Date.now() + 5_000;
  let exited = false;
  while (Date.now() < deadline) {
    try {
      process.kill(k.pid, 0);
      await new Promise((r) => setTimeout(r, 100));
    } catch {
      exited = true;
      break;
    }
  }
  if (!exited) {
    try {
      process.kill(k.pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
    console.warn(`[e2e] 内核（pid=${k.pid}）5s 内未响应 SIGTERM，已 SIGKILL`);
  }
  if (k.sandbox) {
    try {
      fs.rmSync(k.sandbox, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  return true;
}

async function main(): Promise<void> {
  const seenPids = new Set<number>();
  const tasks: Promise<void>[] = [];

  for (const file of listStateFiles()) {
    const state = readStateFromFile(file);
    if (!state || state.mode !== 'self') continue;
    const slot = state.workerSlot ?? 0;
    for (const [label, k] of [
      [`新前端内核#${slot}`, state.newFrontend],
      [`旧前端内核#${slot}`, state.oldFrontend],
    ] as const) {
      if (!k?.pid || seenPids.has(k.pid)) continue;
      seenPids.add(k.pid);
      tasks.push(
        stopKernel(k).then((stopped) => {
          if (stopped) {
            console.log(`[e2e] ${label}（pid=${k.pid}）已停止，沙箱已清理`);
          }
        }),
      );
    }
  }

  await Promise.all(tasks);
}

export default main;
