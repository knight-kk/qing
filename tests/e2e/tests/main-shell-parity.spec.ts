// Phase 2 Stream #19: Main desktop shell parity E2E (Windows & macOS fake-shell + no-shell).
// Enforces qing/e2e-no-class-selector (all selectors use #id / [data-testid] / ARIA roles).
import { test, expect } from '@playwright/test';
import {
  awaitFakeShell,
  fakeShellCalls,
  installFakeShell,
} from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { gotoBooted } from '../helpers/uisrv';

test.describe('主窗桌面壳契约与双引擎对齐 (#19)', () => {
  test('Windows 假壳：主窗 #winMin/#winMax/#winClose 契约、手势与 __qingOnMaxState 即时同步', async ({
    page,
  }) => {
    skipIfExternal();
    await installFakeShell(page, { preset: 'windows', returns: { winIsMaximized: false } });
    const errs = await gotoBooted(page, '/');
    expect(errs).toEqual([]);

    const minBtn = page.locator('#winMin');
    const maxBtn = page.locator('#winMax');
    const closeBtn = page.locator('#winClose');
    await expect(minBtn).toBeVisible();
    await expect(maxBtn).toBeVisible();
    await expect(closeBtn).toBeVisible();
    await expect(minBtn).toHaveAttribute('data-testid', 'wb-win-min');
    await expect(maxBtn).toHaveAttribute('data-testid', 'wb-win-max');
    await expect(closeBtn).toHaveAttribute('data-testid', 'wb-win-close');

    // Push state callback from shell updates maximize tooltip without polling
    await expect(maxBtn).toHaveAttribute('data-tip', '最大化');
    await page.evaluate(() => {
      (window as unknown as { __qingOnMaxState?: (b: boolean) => void }).__qingOnMaxState?.(true);
    });
    await expect(maxBtn).toHaveAttribute('data-tip', '还原');
    await expect(maxBtn).toHaveAttribute('aria-label', '还原');
    await page.evaluate(() => {
      (window as unknown as { __qingOnMaxState?: (b: boolean) => void }).__qingOnMaxState?.(false);
    });
    await expect(maxBtn).toHaveAttribute('data-tip', '最大化');

    // Snap hover arming
    await maxBtn.hover();
    const callsAfterHover = await fakeShellCalls(page);
    const arm = callsAfterHover.find((c) => c.name === 'winArmSnap');
    expect(arm).toBeDefined();
    expect(arm?.args).toHaveLength(4);
    for (const edge of arm!.args as number[]) {
      expect(Number.isInteger(edge)).toBe(true);
    }

    // System menu & double-click & drag on blank titlebar area (right of centered title, away from menu bar)
    const bar = page.getByTestId('wb-titlebar');
    const barBox = (await bar.boundingBox())!;
    const blankX = barBox.width * 0.72;
    await bar.click({ button: 'right', position: { x: blankX, y: barBox.height / 2 } });
    await bar.dblclick({ position: { x: blankX, y: barBox.height / 2 } });

    await page.mouse.move(barBox.x + blankX, barBox.y + barBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(barBox.x + blankX + 30, barBox.y + barBox.height / 2 + 8, { steps: 3 });
    await page.mouse.up();

    // Direct window control button clicks
    await minBtn.click();
    await maxBtn.click();
    await closeBtn.click();

    const calls = await fakeShellCalls(page);
    expect(calls.some((c) => c.name === 'winShowSystemMenu')).toBe(true);
    expect(calls.some((c) => c.name === 'winStartDrag')).toBe(true);
    expect(calls.filter((c) => c.name === 'winMinimize')).toHaveLength(1);
    expect(calls.filter((c) => c.name === 'winToggleMaximize').length).toBeGreaterThanOrEqual(2);
    expect(calls.filter((c) => c.name === 'winClose')).toHaveLength(1);
    expect(errs).toEqual([]);
  });

  test('macOS 假壳：html.mac-shell 留出红绿灯 78px 间距且隐藏右侧窗控按钮', async ({ page }) => {
    skipIfExternal();
    await page.addInitScript(() => {
      Object.defineProperty(window, '__qingMacShell', {
        value: {
          drag: () => {},
          zoom: () => {},
          syncMenuState: () => {},
        },
        configurable: true,
        writable: true,
      });
      const applyClass = () => document.documentElement?.classList.add('mac-shell');
      if (document.documentElement) applyClass();
      else document.addEventListener('DOMContentLoaded', applyClass, { once: true });
    });
    await installFakeShell(page, { preset: 'mac' });
    const errs = await gotoBooted(page, '/');
    await awaitFakeShell(page);
    expect(errs).toEqual([]);

    await expect(page.locator('#winMin')).toHaveCount(0);
    await expect(page.locator('#winMax')).toHaveCount(0);
    await expect(page.locator('#winClose')).toHaveCount(0);

    const padLeft = await page
      .getByTestId('wb-titlebar')
      .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
    expect(padLeft).toBeGreaterThanOrEqual(78);
  });

  test('无壳模式：不渲染窗控按钮、#bootMask 收敛且无未捕获异常', async ({ page }) => {
    const bootMarkReq = page.waitForRequest(
      (req) => req.url().includes('/api/boot-mark') && req.method() === 'POST',
      { timeout: 15_000 },
    );
    const errs = await gotoBooted(page, '/');
    expect(errs).toEqual([]);

    await expect(page.locator('#winMin')).toHaveCount(0);
    await expect(page.locator('#winMax')).toHaveCount(0);
    await expect(page.locator('#winClose')).toHaveCount(0);
    expect(await page.locator('#bootMask').evaluate((el) => el.classList.contains('hide'))).toBe(true);
    expect(await page.evaluate(() => document.body.classList.contains('booting'))).toBe(false);

    const payload = (await bootMarkReq).postDataJSON() as {
      tag?: string;
      marks?: Record<string, number>;
    };
    expect(payload.tag).toBe('web');
    expect(payload.marks?.scriptStart).toEqual(expect.any(Number));
    expect(payload.marks?.initStart).toEqual(expect.any(Number));
    expect(payload.marks?.firstPaint).toEqual(expect.any(Number));
  });

  test('低频工具窗扩展（Hosts / SSL 自动绕行 / 独立详情）Windows 假壳开窗', async ({
    page,
  }) => {
    skipIfExternal();
    await installFakeShell(page, { preset: 'windows' });
    const errs = await gotoBooted(page, '/');
    expect(errs).toEqual([]);

    for (const testId of [
      'wb-lowfreq-hosts',
      'wb-lowfreq-ssl-autobypass',
      'wb-lowfreq-detail',
    ] as const) {
      await page.getByTestId('wb-lowfreq-trigger').click();
      await page.getByTestId(testId).click();
    }
    const winCalls = (await fakeShellCalls(page))
      .map((c) => c.name)
      .filter((n) => n.startsWith('open'));
    expect(winCalls).toEqual([
      'openHostsWindow',
      'openSSLAutoBypassWindow',
      'openDetailWindow',
    ]);
  });

  test('低频工具窗扩展在 macOS 晚注入假壳下调用时探测开窗，无壳下走 toast 回退', async ({
    browser,
  }) => {
    skipIfExternal();
    const macCtx = await browser.newContext();
    const macPage = await macCtx.newPage();
    expect(await gotoBooted(macPage, '/')).toEqual([]);
    await installFakeShell(macPage, { preset: 'mac' });
    await awaitFakeShell(macPage);

    await macPage.getByTestId('wb-lowfreq-trigger').click();
    await macPage.getByTestId('wb-lowfreq-hosts').click();
    await macPage.getByTestId('wb-lowfreq-trigger').click();
    await macPage.getByTestId('wb-lowfreq-ssl-autobypass').click();

    const macCalls = (await fakeShellCalls(macPage)).map((c) => c.name);
    expect(macCalls).toEqual(['openHostsWindow', 'openSSLAutoBypassWindow']);
    await macCtx.close();

    // No-shell fallback shows non-empty toast
    const plainCtx = await browser.newContext();
    const plainPage = await plainCtx.newPage();
    expect(await gotoBooted(plainPage, '/')).toEqual([]);
    await plainPage.getByTestId('wb-lowfreq-trigger').click();
    await plainPage.getByTestId('wb-lowfreq-hosts').click();
    await expect(plainPage.locator('#toast')).toContainText(/\S/);
    await plainCtx.close();
  });

  test('系统代理抽屉展示外部接管/漂移告警与 SOCKS5/认证互斥状态', async ({ page }) => {
    await page.route('**/api/proxy/config', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            proxyType: 'http',
            listenIP: '127.0.0.1',
            port: 9000,
            systemProxy: true,
            systemProxyActual: true,
            systemProxyDrift: true,
            systemProxyExternal: true,
            systemProxyServer: '127.0.0.1:7890',
            sysProxyRule: 1,
            sysProxyLoopback: true,
            sysProxyAuto: false,
            sysProxyBypass: '',
            proxyAuthEnabled: true,
            liveRunning: true,
            capturing: true,
          }),
        });
        return;
      }
      await route.continue();
    });

    const errs = await gotoBooted(page, '/');
    expect(errs).toEqual([]);

    await page.getByTestId('wb-tool-sysproxy').click();
    const drawer = page.getByTestId('wb-sysproxy-drawer');
    await expect(drawer).toBeVisible();

    const alert = page.getByTestId('wb-sysproxy-drift-alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('127.0.0.1:7890');
    await expect(page.getByTestId('wb-sysproxy-drift-reset')).toBeVisible();

    await expect(page.getByTestId('wb-sysproxy-proto-socks5')).toBeDisabled();
    await expect(page.getByTestId('wb-sysproxy-socks-mutex')).toBeVisible();
  });

  test('跨窗口 BroadcastChannel(qing.config.stream) 与 qing.sync storage 信号互通', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const p1 = await context.newPage();
    const p2 = await context.newPage();

    expect(await gotoBooted(p1, '/')).toEqual([]);
    expect(await gotoBooted(p2, '/')).toEqual([]);

    await p2.evaluate(() => {
      const w = window as unknown as {
        __rxStream?: unknown[];
        __rxStorage?: string[];
      };
      w.__rxStream = [];
      w.__rxStorage = [];
      const ch = new BroadcastChannel('qing.config.stream');
      ch.addEventListener('message', (e) => {
        w.__rxStream?.push(e.data);
      });
      window.addEventListener('storage', (e) => {
        if (e.key === 'qing.sync' && e.newValue) w.__rxStorage?.push(e.newValue);
      });
    });

    await p1.evaluate(() => {
      const ch = new BroadcastChannel('qing.config.stream');
      ch.postMessage({ type: 'config_changed', domain: 'rewrite', rev: 42 });
      localStorage.setItem('qing.sync', 'proxy_config:42');
    });

    await expect
      .poll(() =>
        p2.evaluate(() => ({
          stream: (window as unknown as { __rxStream?: unknown[] }).__rxStream ?? [],
          storage: (window as unknown as { __rxStorage?: string[] }).__rxStorage ?? [],
        })),
      )
      .toEqual({
        stream: [{ type: 'config_changed', domain: 'rewrite', rev: 42 }],
        storage: ['proxy_config:42'],
      });

    await context.close();
  });
});
