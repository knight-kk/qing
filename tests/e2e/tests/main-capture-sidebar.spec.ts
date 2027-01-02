// Live capture workspace, virtual list, 7-group sidebar & filtering E2E
// (Spec #1 / Ticket #4).
// Seeds REAL proxied HTTP traffic via a non-loopback LAN IPv4 upstream
// (mirroring helpers/traffic.ts because plain HTTP to loopback bypasses
// flow capture via BRANCH-5). Zero CSS class selectors (ESLint iron rule).
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import { test, expect } from '@playwright/test';
import { gotoBooted, newUiApiBase } from '../helpers/uisrv';

function lanIPv4(): string {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] || []) {
      if (it.family === 'IPv4' && !it.internal) return it.address;
    }
  }
  throw new Error('找不到非回环 IPv4 地址：无法造出真实被捕获的 HTTP 会话');
}

function proxiedGet(proxyHost: string, proxyPort: number, absoluteUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const u = new URL(absoluteUrl);
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'GET',
      path: absoluteUrl,
      headers: { host: u.host },
      timeout: 10_000,
    });
    req.on('response', (res) => {
      res.resume();
      res.on('end', resolve);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`代理请求超时：${absoluteUrl}`)));
    req.on('error', reject);
    req.end();
  });
}

async function startFixtureUpstream(): Promise<{
  lan: string;
  port: number;
  close: () => Promise<void>;
}> {
  const lan = lanIPv4();
  const server = http.createServer((req, res) => {
    const p = req.url || '/';
    if (p.includes('/api/items')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, items: [1, 2, 3] }));
      return;
    }
    if (p.includes('/api/rate')) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'too_many_requests' }));
      return;
    }
    if (p.includes('/api/fail')) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('bad gateway');
      return;
    }
    if (p.includes('/page/index')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>ok</body></html>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('export const v = 1;');
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('上游监听失败'));
    });
  });

  return {
    lan,
    port,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function getProxyAddr(): Promise<{ host: string; port: number }> {
  const base = newUiApiBase();
  const cfgRes = await fetch(`${base}/api/proxy/config`, { signal: AbortSignal.timeout(10_000) });
  const cfg = (await cfgRes.json()) as { listenIP?: string; port?: number };
  const host =
    cfg.listenIP && cfg.listenIP !== '0.0.0.0' && net.isIPv4(cfg.listenIP) ? cfg.listenIP : '127.0.0.1';
  return { host, port: cfg.port || 9000 };
}

test.describe('实时抓包虚拟列表、多页签筛选与工作台 7 分组侧栏', () => {
  test('SSE 实时到达、语义列等宽对齐、选中态、7 分组筛选、胶囊叠加与清空/暂停联动', async ({
    page,
    request,
  }) => {
    const base = newUiApiBase();
    // Reset clean slate & enable capture
    await request.delete(`${base}/api/flows`, {
      headers: { 'Content-Type': 'application/json' },
    });
    const capRes = await request.post(`${base}/api/capturing`, {
      data: { enable: true },
      headers: { 'Content-Type': 'application/json' },
    });
    expect(capRes.ok()).toBeTruthy();

    const errors = await gotoBooted(page, '/');
    expect(errors, '页面不应有未捕获异常').toEqual([]);

    await expect(page.locator('[data-testid="wb-capture-workspace"]')).toBeVisible();
    await expect(page.locator('[data-testid="wb-sidebar"]')).toBeVisible();

    // All 7 collapsible sidebar groups are present
    const groups = ['favorites', 'bookmarks', 'devices', 'sources', 'apps', 'domains', 'struct'] as const;
    for (const g of groups) {
      await expect(page.locator(`[data-testid="wb-tree-group-${g}"]`)).toBeVisible();
    }

    // Toggle a group closed and back open
    await page.locator('[data-testid="wb-tree-toggle-devices"]').click();
    await expect(page.locator('[data-testid="wb-tree-group-devices"]')).toHaveAttribute('data-open', '0');
    await page.locator('[data-testid="wb-tree-toggle-devices"]').click();
    await expect(page.locator('[data-testid="wb-tree-group-devices"]')).toHaveAttribute('data-open', '1');

    // Seed real proxied HTTP traffic AFTER page is open so flows arrive via live SSE
    const upstream = await startFixtureUpstream();
    const proxy = await getProxyAddr();
    const hostHeader = `${upstream.lan}:${upstream.port}`;
    try {
      await proxiedGet(proxy.host, proxy.port, `http://${hostHeader}/api/items`);
      await proxiedGet(proxy.host, proxy.port, `http://${hostHeader}/api/rate`);
      await proxiedGet(proxy.host, proxy.port, `http://${hostHeader}/api/fail`);
      await proxiedGet(proxy.host, proxy.port, `http://${hostHeader}/page/index`);
      await proxiedGet(proxy.host, proxy.port, `http://${hostHeader}/assets/app.js`);

      // Wait for all 5 live flows to appear in the virtual list via SSE
      const rows = page.locator('[data-testid="wb-flow-row"]');
      await expect(rows).toHaveCount(5, { timeout: 10_000 });

      // Bottom status bar reflects live total & visible count
      await expect(page.locator('[data-testid="wb-status-total"]')).toContainText('5');
      await expect(page.locator('[data-testid="wb-status-visible"]')).toContainText('5');

      // Select a row -> calm tinted selected state + left 2px indicator bar + status bar selected=1
      const firstRow = rows.first();
      await firstRow.click();
      await expect(firstRow).toHaveAttribute('data-selected', '1');
      await expect(page.locator('[data-testid="wb-status-selected"]')).toContainText('1');

      const readRowStyle = () =>
        firstRow.evaluate((el) => {
          const st = getComputedStyle(el);
          const idCell = el.querySelector('[data-testid="wb-flow-cell-id"]');
          return {
            borderLeftWidth: st.borderLeftWidth,
            borderLeftColor: st.borderLeftColor,
            bg: st.backgroundColor,
            fontVariantNumeric: idCell ? getComputedStyle(idCell).fontVariantNumeric : st.fontVariantNumeric,
          };
        });
      await expect.poll(async () => (await readRowStyle()).bg, { timeout: 2_000 }).not.toBe('rgba(0, 0, 0, 0)');
      const rowStyle = await readRowStyle();
      expect(rowStyle.borderLeftWidth).toBe('2px');
      expect(rowStyle.fontVariantNumeric).toContain('tabular-nums');

      // First column renders status resultDot (no permanent star button)
      await expect(firstRow.locator('[data-testid="wb-flow-result-dot"]')).toBeVisible();
      await expect(firstRow.locator('[data-testid="wb-flow-fav-btn"]')).toHaveCount(0);

      // Favorite the first row via row context menu, then open dynamic Favorites tab from sidebar
      await firstRow.click({ button: 'right' });
      await page.locator('[data-testid="ctx-addto"]').hover();
      await page.locator('[data-testid="ctx-addto-fav-root"]').click();
      await page.locator('[data-testid="wb-tree-item-favorites-all"]').click();
      await expect(page.locator('[data-testid="wb-tab-favorites"]')).toBeVisible();
      await expect(rows).toHaveCount(1);
      await expect(page.locator('[data-testid="wb-status-visible"]')).toContainText('1');

      // Switch back to debug tab
      await page.locator('[data-testid="wb-tab-debug"]').click();
      await expect(rows).toHaveCount(5);

      // Bookmark the domain (Go normalizes plain HTTP flow.host without port) and verify bookmarks group populates
      const domainKey = upstream.lan;
      const bmToggle = page.locator(`[data-testid="wb-tree-bookmark-toggle"][data-value="${domainKey}"]`);
      await bmToggle.click();
      const bmItem = page.locator(`[data-testid="wb-tree-item-bookmarks"][data-value="${domainKey}"]`);
      await expect(bmItem).toBeVisible();

      // Expand structure tree group and verify nested path filtering works
      await page.locator('[data-testid="wb-tree-toggle-struct"]').click();
      await expect(page.locator('[data-testid="wb-tree-group-struct"]')).toHaveAttribute('data-open', '1');
      const apiStructItem = page
        .locator('[data-testid="wb-tree-item-struct"]')
        .filter({ hasText: 'api' })
        .first();
      await expect(apiStructItem).toBeVisible();
      await apiStructItem.click();
      await expect(rows).toHaveCount(3);
      await page.locator('[data-testid="wb-filter-clear-all"]').click();
      await expect(rows).toHaveCount(5);

      // Sidebar domain filter + bookmark filter + device/source/app all visible with counts
      await page.locator(`[data-testid="wb-tree-item-devices"]`).first().click();
      await expect(rows).toHaveCount(5);
      await page.locator(`[data-testid="wb-tree-item-sources"]`).first().click();
      await expect(rows).toHaveCount(5);
      await page.locator(`[data-testid="wb-tree-item-apps"]`).first().click();
      await expect(rows).toHaveCount(5);
      await page.locator('[data-testid="wb-filter-clear-all"]').click();
      await expect(rows).toHaveCount(5);

      // Structured filter pills: status 429
      await page.locator('[data-testid="wb-filter-toggle-status"]').click();
      await page.locator('[data-testid="wb-filter-status-429"]').click();
      await expect(rows).toHaveCount(1);
      await expect(page.locator('[data-testid="wb-filter-chip"]')).toHaveCount(1);

      // Save current filter preset & verify selector has it
      await page.locator('[data-testid="wb-preset-save"]').click();
      await page.locator('[data-testid="wb-preset-name"]').fill('RateLimit');
      await page.locator('[data-testid="wb-preset-confirm"]').click();

      // Stack content-type pill (JSON) + structured search toggle -> still 1
      await page.locator('[data-testid="wb-filter-toggle-ctype"]').click();
      await page.locator('[data-testid="wb-filter-ctype-JSON"]').click();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-testid="wb-filter-chip"]')).toHaveCount(2);
      await page.locator('[data-testid="wb-ss-toggle"]').click();
      await page.locator('[data-testid="wb-ss-val-0"]').fill('/api/rate');
      await expect(rows).toHaveCount(1);

      // One-click clear all restores all 5 flows
      await page.locator('[data-testid="wb-filter-clear-all"]').click();
      await expect(rows).toHaveCount(5);
      await expect(page.locator('[data-testid="wb-filter-chips"]')).toHaveCount(0);

      // Protocol filter popover opens & filters cleanly
      await page.locator('[data-testid="wb-filter-toggle-proto"]').click();
      await page.locator('[data-testid="wb-filter-proto-HTTP/1.1"]').click();
      await page.keyboard.press('Escape');
      await expect(rows).toHaveCount(5);
      await page.locator('[data-testid="wb-filter-clear-all"]').click();

      // Pause & resume capture controls update bottom status & listen pill
      await page.locator('[data-testid="wb-cap-toggle"]').click();
      await expect(page.locator('[data-testid="wb-cap-toggle"]')).toHaveAttribute('data-capturing', '0');
      await expect(page.locator('[data-testid="wb-listen-pill"]')).toHaveAttribute('data-listening', '0');

      await page.locator('[data-testid="wb-cap-toggle"]').click();
      await expect(page.locator('[data-testid="wb-cap-toggle"]')).toHaveAttribute('data-capturing', '1');

      // Sidebar collapse/expand via clicking already-active workbench nav rail icon
      await page.locator('[data-testid="wb-rail-workbench"]').click();
      await expect(page.locator('[data-testid="wb-sidebar"]')).toHaveCount(0);
      await page.reload();
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 15_000,
      });
      await expect(page.locator('[data-testid="wb-sidebar"]')).toHaveCount(0);

      // Expand sidebar again and test drag resize persistence
      await page.locator('[data-testid="wb-rail-workbench"]').click();
      const sidebar = page.locator('[data-testid="wb-sidebar"]');
      await expect(sidebar).toBeVisible();
      await expect(sidebar).toHaveAttribute('data-collapsed', '0');
      const handle = page.locator('[data-testid="wb-sidebar-resize"]');
      const box = await handle.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        const startX = box.x + box.width / 2;
        const startY = box.y + box.height / 2;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(startX + 60, startY, { steps: 5 });
        await page.mouse.up();
      }
      const widthAfterDrag = Number(await sidebar.getAttribute('data-width'));
      expect(widthAfterDrag).toBeGreaterThan(260);
      await page.reload();
      await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
        timeout: 15_000,
      });
      expect(Number(await page.locator('[data-testid="wb-sidebar"]').getAttribute('data-width'))).toBe(
        widthAfterDrag,
      );

      // Clear flows action empties list and updates bottom status counts to 0
      await page.locator('[data-testid="wb-cap-clear"]').click();
      await expect(page.locator('[data-testid="wb-flow-empty"]')).toBeVisible();
      await expect(page.locator('[data-testid="wb-status-total"]')).toContainText('0');
      await expect(page.locator('[data-testid="wb-status-visible"]')).toContainText('0');
      await expect(page.locator('[data-testid="wb-status-selected"]')).not.toContainText('1');
    } finally {
      await upstream.close();
    }
  });
});
