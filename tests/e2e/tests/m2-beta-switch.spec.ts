// M2 Issue #11: End-to-end Beta switch using real Go headless cores:
//   1) QING_NEW_UI unset + newUiBeta=false -> legacy / workbench
//   2) Enable #setNewUiBeta in legacy Settings -> reload / enters new workbench
//      with M1-Parity + M2 intact and legacy child windows (Hosts/Throttle/MCP/SSL/Upstream) reachable
//   3) Toggle Beta OFF inside new workbench Settings view -> reload / returns to legacy
//      without losing rule/column data
//   4) QING_NEW_UI=off overrides persisted newUiBeta=true (serves legacy /)
// Zero CSS class selectors (strict qing/e2e-no-class-selector).
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, expect } from '@playwright/test';
import { fakeShellCalls, installFakeShell } from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { CORE_BIN } from '../helpers/server-state';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Failed to allocate port')));
      }
    });
    srv.on('error', reject);
  });
}

async function spawnCore(qingNewUiEnv: string | undefined): Promise<{
  apiBase: string;
  stop: () => Promise<void>;
}> {
  const apiPort = await freePort();
  const proxyPort = await freePort();
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'qing-e2e-beta-'));
  const configDir = path.join(sandbox, 'config');
  const certDir = path.join(sandbox, 'certs');
  fs.mkdirSync(configDir, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QING_CONFIG_DIR: configDir,
    QING_LOCALE: 'zh-CN',
    LANG: 'zh_CN.UTF-8',
  };
  if (qingNewUiEnv === undefined) {
    delete env.QING_NEW_UI;
  } else {
    env.QING_NEW_UI = qingNewUiEnv;
  }

  const child: ChildProcess = spawn(
    CORE_BIN,
    ['-addr', `127.0.0.1:${proxyPort}`, '-api', `127.0.0.1:${apiPort}`, '-certdir', certDir],
    { env, stdio: 'ignore' },
  );

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Temporary Go core exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${apiBase}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        return {
          apiBase,
          stop: async () => {
            if (child.exitCode === null) {
              child.kill('SIGTERM');
              await new Promise((r) => setTimeout(r, 300));
              if (child.exitCode === null) child.kill('SIGKILL');
            }
            fs.rmSync(sandbox, { recursive: true, force: true });
          },
        };
      }
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill('SIGKILL');
  fs.rmSync(sandbox, { recursive: true, force: true });
  throw new Error('Timed out waiting for temporary Go core /api/health');
}

test.describe('M2 Beta Switch & QING_NEW_UI Override (#11)', () => {
  test('legacy #setNewUiBeta 开启 -> 新工作台 -> 关闭回退旧版且不丢规则/列数据', async ({
    page,
  }) => {
    skipIfExternal();
    const core = await spawnCore(undefined);
    try {
      // Seed a rewrite rule so we can assert persistence across both transitions
      await fetch(`${core.apiBase}/api/rules`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          {
            id: 'beta-persist-rw',
            name: 'Beta Persist Rule',
            type: 'replaceResponse',
            enabled: true,
            urlPattern: '*beta-persist.test/*',
            bodyOn: true,
            bodyType: 'text',
            bodyValue: 'ok',
          },
        ]),
      });

      // 1) Initial load (QING_NEW_UI unset, newUiBeta=false) -> legacy workbench
      await page.goto(`${core.apiBase}/`, { waitUntil: 'load' });
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 20_000,
      });
      await expect(page.getByTestId('wb-root')).toHaveCount(0);

      // Persist a custom localStorage column preference
      await page.evaluate(() => localStorage.setItem('qing.cols.order', '["method","status","host"]'));

      // 2) Legacy /settings -> toggle #setNewUiBeta ON
      await page.goto(`${core.apiBase}/settings`, { waitUntil: 'load' });
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 20_000,
      });
      const betaChk = page.locator('#setNewUiBeta');
      await expect(betaChk).toBeAttached();
      const postOn = page.waitForResponse(
        (r) => r.url().includes('/api/proxy/config') && r.request().method() === 'POST',
      );
      await betaChk.evaluate((el) => {
        const inp = el as HTMLInputElement;
        inp.checked = true;
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect((await postOn).status()).toBe(200);

      // 3) Reload / -> enters NEW workbench with M1-Parity + M2 intact & legacy child windows reachable
      await installFakeShell(page, { preset: 'windows' });
      await page.goto(`${core.apiBase}/`, { waitUntil: 'load' });
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 20_000,
      });
      await expect(page.getByTestId('wb-root')).toBeVisible();

      // Verify seeded rewrite rule is visible inside new workbench RewriteDrawer
      await page.getByTestId('wb-tool-rewrite').click();
      await expect(page.getByTestId('rw-drawer-rule-beta-persist-rw')).toBeVisible();

      // Verify legacy child windows (Throttle / MCP / SSL / Upstream) are reachable via tool rail
      for (const toolId of ['throttle', 'mcp', 'ssl', 'upstream'] as const) {
        await page.getByTestId(`wb-tool-${toolId}`).click();
      }
      const calls = (await fakeShellCalls(page)).map((c) => c.name);
      expect(calls).toContain('openThrottleWindow');
      expect(calls).toContain('openMcpWindow');
      expect(calls).toContain('openSSLWindow');
      expect(calls).toContain('openUpstreamWindow');

      // 4) Inside new workbench Settings view -> toggle Beta OFF -> reload returns to legacy
      await page.getByTestId('wb-rail-settings').click();
      await expect(page.getByTestId('wb-beta-switch-card')).toBeVisible();
      const newBetaToggle = page.getByTestId('wb-new-ui-beta-toggle');
      await expect(newBetaToggle).toBeChecked();

      const postOff = page.waitForResponse(
        (r) => r.url().includes('/api/proxy/config') && r.request().method() === 'POST',
      );
      await page.getByTestId('wb-beta-switch-card').locator('label').click();
      expect((await postOff).status()).toBe(200);
      await expect(newBetaToggle).not.toBeChecked();
      await expect(page.getByTestId('wb-beta-back-legacy')).toBeVisible();

      // Reload / -> returns to legacy workbench
      await page.goto(`${core.apiBase}/`, { waitUntil: 'load' });
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 20_000,
      });
      await expect(page.getByTestId('wb-root')).toHaveCount(0);

      // Verify rule & column preference were NOT lost
      const colOrder = await page.evaluate(() => localStorage.getItem('qing.cols.order'));
      expect(colOrder).toBe('["method","status","host"]');
      const rules = (await (await fetch(`${core.apiBase}/api/rules`)).json()) as Array<{ id: string }>;
      expect(rules.some((r) => r.id === 'beta-persist-rw')).toBe(true);
    } finally {
      await core.stop();
    }
  });

  test('QING_NEW_UI=off 优先级高于已启用的 Beta 开关', async ({ page }) => {
    skipIfExternal();
    const core = await spawnCore('off');
    try {
      const cfgRes = await fetch(`${core.apiBase}/api/proxy/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newUiBeta: true }),
      });
      expect(cfgRes.ok).toBeTruthy();

      await page.goto(`${core.apiBase}/`, { waitUntil: 'load' });
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 20_000,
      });
      await expect(page.getByTestId('wb-root')).toHaveCount(0);
    } finally {
      await core.stop();
    }
  });
});
