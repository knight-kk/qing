// qing uisrv 直连 e2e 配置。
// 内核由 global-setup 按 worker 槽位自举独立双内核（每槽位互不串扰，支持多 worker 并行），
// 或经 QING_E2E_URL 直连外部 uisrv（自动退回单 worker）。
import * as os from 'node:os';
import { defineConfig, devices } from '@playwright/test';

const isCloudCI = Boolean(process.env.CI || process.env.GITHUB_ACTIONS);
const isExternal = Boolean((process.env.QING_E2E_URL || '').trim());

function resolveWorkers(): number {
  if (isExternal) return 1;
  const envVal = Number.parseInt(process.env.QING_E2E_WORKERS || '', 10);
  if (Number.isFinite(envVal) && envVal >= 1) return envVal;
  if (isCloudCI) return 2;
  const cpus = os.cpus().length || 2;
  return Math.min(4, Math.max(2, Math.floor(cpus / 2)));
}

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  // self 模式每个并行槽位独享一对 new/old 内核与临时沙箱；单 spec 内部仍保持顺序执行
  workers: resolveWorkers(),
  fullyParallel: false,
  timeout: isCloudCI ? 60_000 : 45_000,
  expect: { timeout: isCloudCI ? 10_000 : 7_000 },
  forbidOnly: isCloudCI,
  retries: isCloudCI ? 1 : 0,
  reporter: [['list']],
  use: {
    headless: true,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    actionTimeout: isCloudCI ? 15_000 : 10_000,
    navigationTimeout: isCloudCI ? 25_000 : 20_000,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      // 近似 Windows 壳的 WebView2（Evergreen，Chromium 111+）
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // 近似 mac 壳的 WKWebView（引擎下限 Safari 16.4 档，spec #18「浏览器引擎下限」）
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
