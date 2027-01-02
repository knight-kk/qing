// Ticket #3 (Spec #1): Dual-layout 12-tool registry, System Proxy docked drawer,
// right-click quick toggles + bottom status bar sync, and call-time shell probing
// for low-frequency native tool windows.
import { test, expect } from '@playwright/test';
import { awaitFakeShell, fakeShellCalls, installFakeShell } from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { apiBase, gotoBooted } from '../helpers/uisrv';

const ALL_TOOL_IDS = [
  'ai',
  'throttle',
  'qr',
  'gateway',
  'rewrite',
  'breakpoint',
  'mirror',
  'script',
  'mcp',
  'upstream',
  'sysproxy',
  'ssl',
] as const;

async function postJSON(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function putJSON(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test.describe('双布局工具注册表与系统代理停靠抽屉 (#3)', () => {
  test('双布局切换（rail ↔ topbar）、刷新持久化且 12 项工具与运行态徽章一致', async ({ page }) => {
    const base = apiBase();
    const origRewrite = await (await fetch(`${base}/api/rewrite/config`, { cache: 'no-store' })).json();
    try {
      await putJSON(`${base}/api/rewrite/config`, { enabled: true });

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      // Default layout = rail; layout switcher lives in QuickBarCustomizeModal
      await expect(page.locator('[data-testid="wb-right-rail"]')).toBeVisible();
      await expect(page.locator('[data-testid="wb-topbar-grouped"]')).toHaveCount(0);

      for (const id of ALL_TOOL_IDS) {
        await expect(page.locator(`[data-testid="wb-tool-${id}"]`)).toBeVisible();
      }
      await expect(page.locator('[data-testid="wb-tool-rewrite"]')).toHaveAttribute('data-active', '1');

      // Open customize modal from right rail bottom tune button and switch to grouped topbar
      await page.locator('[data-testid="wb-rail-customize"]').click();
      const layoutSwitch = page.locator('[data-testid="wb-layout-switch"]');
      await expect(layoutSwitch).toHaveAttribute('data-layout', 'rail');
      await page.locator('[data-testid="wb-layout-opt-topbar"]').click();
      await expect(layoutSwitch).toHaveAttribute('data-layout', 'topbar');
      await page.locator('[data-testid="quickbar-done"]').click();
      await expect(page.locator('[data-testid="wb-topbar-grouped"]')).toBeVisible();
      await expect(page.locator('[data-testid="wb-right-rail"]')).toHaveCount(0);

      for (const id of ALL_TOOL_IDS) {
        await expect(page.locator(`[data-testid="wb-tool-${id}"]`)).toBeVisible();
      }
      await expect(page.locator('[data-testid="wb-tool-rewrite"]')).toHaveAttribute('data-active', '1');

      // Reload persists topbar layout and live badge state
      const reloadErrors = await gotoBooted(page, '/');
      expect(reloadErrors).toEqual([]);
      await expect(page.locator('[data-testid="wb-topbar-grouped"]')).toBeVisible();
      await expect(page.locator('[data-testid="wb-tool-rewrite"]')).toHaveAttribute('data-active', '1');

      // Re-open customize modal from topbar tune button, test displayMode & grouped, then switch back to rail
      await page.locator('[data-testid="wb-toolbar-customize"]').click();
      await expect(page.locator('[data-testid="wb-layout-switch"]')).toHaveAttribute('data-layout', 'topbar');
      await page.locator('[data-testid="quickbar-mode-icon"]').click();
      await page.locator('[data-testid="quickbar-grouped"]').click();
      await expect(page.locator('[data-testid="wb-topbar-grouped"]')).toHaveAttribute('data-display-mode', 'icon');
      await expect(page.locator('[data-testid="wb-topbar-grouped"]')).toHaveAttribute('data-grouped', 'false');
      await page.locator('[data-testid="wb-layout-opt-rail"]').click();
      await page.locator('[data-testid="quickbar-done"]').click();
      await expect(page.locator('[data-testid="wb-right-rail"]')).toBeVisible();
      const reloadErrors2 = await gotoBooted(page, '/');
      expect(reloadErrors2).toEqual([]);
      await expect(page.locator('[data-testid="wb-right-rail"]')).toBeVisible();
    } finally {
      await putJSON(`${base}/api/rewrite/config`, { enabled: Boolean(origRewrite?.enabled) });
    }
  });

  test('系统代理抽屉开关、拖拽调宽持久化以及协议/规则/绕过域名读写', async ({ page }) => {
    const base = apiBase();
    const origCfg = await (await fetch(`${base}/api/proxy/config`, { cache: 'no-store' })).json();
    try {
      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      // Open docked drawer via right rail sysproxy icon
      await page.locator('[data-testid="wb-tool-sysproxy"]').click();
      const drawer = page.locator('[data-testid="wb-sysproxy-drawer"]');
      await expect(drawer).toBeVisible();

      const boxBefore = await drawer.boundingBox();
      expect(boxBefore).not.toBeNull();
      expect(Math.round(boxBefore!.width)).toBe(320);

      // Drag splitter left by 80px to widen drawer to ~400px
      const splitter = page.locator('[data-testid="wb-sysproxy-splitter"]');
      const sBox = await splitter.boundingBox();
      expect(sBox).not.toBeNull();
      await page.mouse.move(sBox!.x + sBox!.width / 2, sBox!.y + sBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(sBox!.x + sBox!.width / 2 - 80, sBox!.y + sBox!.height / 2, { steps: 5 });
      await page.mouse.up();

      const boxAfter = await drawer.boundingBox();
      expect(boxAfter!.width).toBeGreaterThanOrEqual(380);
      expect(boxAfter!.width).toBeLessThanOrEqual(420);

      // Reload & reopen drawer to confirm width persisted
      await gotoBooted(page, '/');
      await page.locator('[data-testid="wb-tool-sysproxy"]').click();
      await expect(drawer).toBeVisible();
      const boxReload = await drawer.boundingBox();
      expect(Math.abs(boxReload!.width - boxAfter!.width)).toBeLessThanOrEqual(4);

      // Update protocol -> socks5
      const protoResp = page.waitForResponse(
        (r) => r.url().includes('/api/proxy/config') && r.request().method() === 'POST',
      );
      await page.locator('[data-testid="wb-sysproxy-proto-socks5"]').click();
      expect((await protoResp).status()).toBe(200);
      await expect(page.locator('[data-testid="wb-sysproxy-proto-socks5"]')).toHaveAttribute('aria-pressed', 'true');

      // Update rule -> 2
      const ruleResp = page.waitForResponse(
        (r) => r.url().includes('/api/proxy/config') && r.request().method() === 'POST',
      );
      await page.locator('[data-testid="wb-sysproxy-rule-2"]').click();
      expect((await ruleResp).status()).toBe(200);

      // Add custom bypass domain
      const bypassDomain = '*.internal.test';
      const addResp = page.waitForResponse(
        (r) => r.url().includes('/api/proxy/config') && r.request().method() === 'POST',
      );
      await page.locator('[data-testid="wb-sysproxy-bypass-input"]').fill(bypassDomain);
      await page.locator('[data-testid="wb-sysproxy-bypass-add"]').click();
      expect((await addResp).status()).toBe(200);
      const bypassChip = page.locator('[data-testid="wb-sysproxy-bypass-chip"]');
      await expect(bypassChip).toHaveCount(1);
      expect(await bypassChip.innerText()).toContain(bypassDomain);

      // Verify backend persisted all fields
      const persisted = await (await fetch(`${base}/api/proxy/config`, { cache: 'no-store' })).json();
      expect(persisted.proxyType).toBe('socks5');
      expect(persisted.sysProxyRule).toBe(2);
      expect(String(persisted.sysProxyBypass || '')).toContain('*.internal.test');

      // Remove bypass domain
      const delResp = page.waitForResponse(
        (r) => r.url().includes('/api/proxy/config') && r.request().method() === 'POST',
      );
      await page.locator('[data-testid="wb-sysproxy-bypass-remove"]').first().click();
      expect((await delResp).status()).toBe(200);
      await expect(page.locator('[data-testid="wb-sysproxy-bypass-chip"]')).toHaveCount(0);

      // Close drawer
      await page.locator('[data-testid="wb-sysproxy-close"]').click();
      await expect(drawer).toHaveCount(0);
    } finally {
      await postJSON(`${base}/api/proxy/config`, {
        proxyType: origCfg?.proxyType || 'http',
        sysProxyRule: origCfg?.sysProxyRule || 1,
        sysProxyLoopback: origCfg?.sysProxyLoopback !== false,
        sysProxyAuto: Boolean(origCfg?.sysProxyAuto),
        sysProxyBypass: origCfg?.sysProxyBypass || '',
      });
    }
  });

  test('右键快捷切换重写与 SSL 代理总开关并同步底部状态栏', async ({ page }) => {
    const base = apiBase();
    const origRewrite = await (await fetch(`${base}/api/rewrite/config`, { cache: 'no-store' })).json();
    const origSSL = await (await fetch(`${base}/api/autodecrypt`, { cache: 'no-store' })).json();
    try {
      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      const rewriteBtn = page.locator('[data-testid="wb-tool-rewrite"]');
      const beforeRw = await rewriteBtn.getAttribute('data-active');
      await rewriteBtn.click({ button: 'right' });
      const rwMaster = page.locator('[data-testid="wb-qm-rewrite-master"]');
      await expect(rwMaster).toBeVisible();
      const rwResp = page.waitForResponse(
        (r) => r.url().includes('/api/rewrite/config') && r.request().method() === 'PUT',
      );
      await rwMaster.click();
      expect((await rwResp).status()).toBe(200);
      await expect(rewriteBtn).toHaveAttribute('data-active', beforeRw === '1' ? '0' : '1');

      const sslBtn = page.locator('[data-testid="wb-tool-ssl"]');
      const sslStatus = page.locator('[data-testid="wb-status-ssl"]');
      const beforeSsl = await sslBtn.getAttribute('data-active');
      await sslBtn.click({ button: 'right' });
      const sslMaster = page.locator('[data-testid="wb-qm-ssl-master"]');
      await expect(sslMaster).toBeVisible();
      const sslResp = page.waitForResponse(
        (r) => r.url().includes('/api/autodecrypt') && r.request().method() === 'POST',
      );
      await sslMaster.click();
      expect((await sslResp).status()).toBe(200);
      const expectedSsl = beforeSsl === '1' ? '0' : '1';
      await expect(sslBtn).toHaveAttribute('data-active', expectedSsl);
      await expect(sslStatus).toHaveAttribute('data-ssl', expectedSsl);
    } finally {
      await putJSON(`${base}/api/rewrite/config`, { enabled: Boolean(origRewrite?.enabled) });
      await postJSON(`${base}/api/autodecrypt`, { enable: Boolean(origSSL?.autoDecrypt), force: true });
    }
  });

  test('低频独立工具窗在 Windows 假壳下触发对应原生开窗函数', async ({ page }) => {
    skipIfExternal();
    await installFakeShell(page, { preset: 'windows' });

    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);

    await page.locator('[data-testid="wb-lowfreq-trigger"]').click();
    await expect(page.locator('[data-testid="wb-lowfreq-menu"]')).toBeVisible();
    await page.locator('[data-testid="wb-lowfreq-terminal"]').click();

    await page.locator('[data-testid="wb-lowfreq-trigger"]').click();
    await page.locator('[data-testid="wb-lowfreq-codec"]').click();

    await page.locator('[data-testid="wb-lowfreq-trigger"]').click();
    await page.locator('[data-testid="wb-lowfreq-grpc"]').click();

    const calls = await fakeShellCalls(page);
    expect(calls.map((c) => c.name).filter((n) => n.startsWith('open'))).toEqual([
      'openTerminalWindow',
      'openCodecWindow',
      'openGrpcWindow',
    ]);
  });

  test('低频独立工具窗在 macOS 晚注入假壳下经调用时探测正常开窗', async ({ page }) => {
    skipIfExternal();
    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);

    // Late injection after navigation completes (matches real macOS WKWebView bridge)
    await installFakeShell(page, { preset: 'mac' });
    await awaitFakeShell(page);

    await page.locator('[data-testid="wb-lowfreq-trigger"]').click();
    await page.locator('[data-testid="wb-lowfreq-diff"]').click();

    await page.locator('[data-testid="wb-lowfreq-trigger"]').click();
    await page.locator('[data-testid="wb-lowfreq-protobuf"]').click();

    const calls = await fakeShellCalls(page);
    expect(calls.map((c) => c.name)).toEqual([
      'openDiffWindow',
      'openProtobufWindow',
    ]);
  });

  test('无壳环境下点击低频独立工具窗走规范 toast 回退且无未捕获异常', async ({ page }) => {
    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);

    await page.locator('[data-testid="wb-lowfreq-trigger"]').click();
    await page.locator('[data-testid="wb-lowfreq-terminal"]').click();

    const toastEl = page.locator('#toast.show');
    await expect(toastEl).toBeVisible();
    expect((await toastEl.innerText()).trim().length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
