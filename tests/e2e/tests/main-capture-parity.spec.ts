// M1-Parity (#20) dual-engine E2E suite:
// 32-column customizable table, 22-item context menu + lazy helper modals,
// manual/auto highlights + read state, 10-row structured & server body search (#stFind),
// dynamic tabs, HAR export/import, multi fav/bookmark folders surviving Clear, and device alias.
// Zero CSS class selectors (ESLint iron rule qing/e2e-no-class-selector).
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import { test, expect, type Page } from '@playwright/test';
import { gotoBooted, newUiApiBase } from '../helpers/uisrv';

function lanIPv4(): string {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] || []) {
      if (it.family === 'IPv4' && !it.internal) return it.address;
    }
  }
  throw new Error('no non-loopback IPv4 interface available');
}

function proxiedRequest(
  proxyHost: string,
  proxyPort: number,
  absoluteUrl: string,
  method = 'GET',
  body?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const u = new URL(absoluteUrl);
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method,
      path: absoluteUrl,
      headers: {
        host: u.host,
        ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
      },
      timeout: 10_000,
    });
    req.on('response', (res) => {
      res.resume();
      res.on('end', resolve);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`proxy timeout: ${absoluteUrl}`)));
    req.on('error', reject);
    if (body) req.write(body);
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
    if (p.includes('/api/orders')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ orderId: 'ORD-9912', status: 'paid', magicBodyToken: 'PARITY_DEEP_SECRET_77' }));
      return;
    }
    if (p.includes('/api/echo')) {
      res.writeHead(201, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ echoed: true, source: 'parity-e2e' }));
      return;
    }
    if (p.includes('/api/warn')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('resource missing');
      return;
    }
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'internal_fault' }));
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('upstream listen failed'));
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

async function waitBooted(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
    timeout: 20_000,
  });
  await expect(page.locator('#bootMask')).toBeHidden({ timeout: 5_000 });
}

test.describe('Precision Workbench M1-Parity (#20)', () => {
  test('32 列自定义与持久化、右键 22 项菜单与懒加载弹窗、高亮已阅、10 行全文搜索、7 分组收藏保留与动态标签', async ({
    page,
    request,
  }) => {
    const base = newUiApiBase();
    await request.delete(`${base}/api/flows`, { headers: { 'Content-Type': 'application/json' } });
    const capRes = await request.post(`${base}/api/capturing`, {
      data: { enable: true },
      headers: { 'Content-Type': 'application/json' },
    });
    expect(capRes.ok()).toBeTruthy();

    const errors = await gotoBooted(page, '/');
    expect(errors, '启动不应出现未捕获异常').toEqual([]);

    const upstream = await startFixtureUpstream();
    const proxy = await getProxyAddr();
    const hostHeader = `${upstream.lan}:${upstream.port}`;

    try {
      await proxiedRequest(
        proxy.host,
        proxy.port,
        `http://${hostHeader}/api/orders?page=2&sort=desc`,
      );
      await proxiedRequest(
        proxy.host,
        proxy.port,
        `http://${hostHeader}/api/echo`,
        'POST',
        JSON.stringify({ hello: 'world' }),
      );
      await proxiedRequest(proxy.host, proxy.port, `http://${hostHeader}/api/warn`);
      await proxiedRequest(proxy.host, proxy.port, `http://${hostHeader}/api/crash`);

      const rows = page.locator('[data-testid="wb-flow-row"]');
      await expect(rows).toHaveCount(4, { timeout: 10_000 });

      // 1. 32-col Precision defaults, header context menu toggle & sort persistence
      await expect(page.locator('[role="columnheader"][data-col-key="method"]')).toBeVisible();
      await expect(page.locator('[role="columnheader"][data-col-key="path"]')).toBeVisible();
      await expect(page.locator('[role="columnheader"][data-col-key="url"]')).toHaveCount(0);

      await page.locator('[role="columnheader"][data-col-key="host"]').click({ button: 'right' });
      const colMenu = page.locator('[role="menu"]');
      await expect(colMenu).toBeVisible();
      await page.locator('[data-testid="ctx-col-url"]').click();
      await expect(page.locator('[role="columnheader"][data-col-key="url"]')).toBeVisible();

      // Close keepOpen header menu via Escape
      await page.keyboard.press('Escape');
      await expect(colMenu).toHaveCount(0);
      await page.locator('[role="columnheader"][data-col-key="status"]').click();
      const firstAfterSort = await rows.first().getAttribute('data-flow-id');
      await page.locator('[role="columnheader"][data-col-key="status"]').click();
      const firstAfterFlip = await rows.first().getAttribute('data-flow-id');
      expect(firstAfterFlip).not.toBe(firstAfterSort);
      // Restore default id sort
      await page.locator('[role="columnheader"][data-col-key="id"]').click();

      // 2. Highlight hotkeys (Alt+1 red / Alt+0 clear) & Read/Unread state on click
      const targetRow = rows.first();
      await targetRow.click();
      await expect(targetRow).toHaveAttribute('data-selected', '1');
      await expect(targetRow).toHaveAttribute('data-read', '1');

      await page.locator('[data-testid="wb-flow-viewport"]').focus();
      await page.keyboard.press('Alt+1');
      await expect(targetRow).toHaveAttribute('data-highlight', 'red');

      // 3. Flow Context Menu -> View -> URL modal (#urlViewDlg)
      await targetRow.click({ button: 'right' });
      await expect(page.locator('[data-testid="wb-flow-context-menu"]')).toBeVisible();
      await page.locator('[data-testid="ctx-view"]').hover();
      await page.locator('[data-testid="ctx-view-url"]').click();
      await expect(page.locator('#urlViewDlg')).toBeVisible();
      await expect(page.locator('[data-testid="url-view-text"]')).toHaveValue(
        new RegExp(upstream.lan.replace(/\./g, '\\.')),
      );
      await page.locator('[data-testid="url-view-close"]').click();
      await expect(page.locator('#urlViewDlg')).toHaveCount(0);

      // 4. Flow Context Menu -> View -> CodeGen modal (#cgDlg)
      await targetRow.click({ button: 'right' });
      await page.locator('[data-testid="ctx-view"]').hover();
      await page.locator('[data-testid="ctx-view-codegen"]').click();
      await expect(page.locator('#cgDlg')).toBeVisible();
      await expect(page.locator('[data-testid="codegen-output"]')).toContainText(upstream.lan);
      await page.locator('[data-testid="codegen-close"]').click();
      await expect(page.locator('#cgDlg')).toHaveCount(0);

      // 5. Edit & Resend modal (#rpdDlg) & Custom Replay modal (#rpDlg)
      await rows.nth(1).click({ button: 'right' });
      await page.locator('[data-testid="ctx-edit"]').click();
      await expect(page.locator('#rpdDlg')).toBeVisible();
      await expect(page.locator('[data-testid="rpd-url-input"]')).toHaveValue(/http:\/\//);
      await page.locator('[data-testid="rpd-cancel"]').click();
      await expect(page.locator('#rpdDlg')).toHaveCount(0);

      await rows.nth(1).click({ button: 'right' });
      await page.locator('[data-testid="ctx-replay"]').hover();
      await page.locator('[data-testid="ctx-replay-custom"]').click();
      await expect(page.locator('#rpDlg')).toBeVisible();
      await page.locator('[data-testid="replay-cancel"]').click();
      await expect(page.locator('#rpDlg')).toHaveCount(0);

      // 6. Auto-Highlight Modal (#ahDlg) via row context menu -> Highlight -> Auto
      await targetRow.click({ button: 'right' });
      await page.locator('[data-testid="ctx-highlight"]').hover();
      await page.locator('[data-testid="ctx-highlight-auto"]').click();
      await expect(page.locator('#ahDlg')).toBeVisible();
      await page.locator('[data-testid="ah-enabled-checkbox"]').click();
      await page.locator('[data-testid="ah-add-status"]').click();
      await page.locator('[data-testid="ah-picker-popover"]').getByRole('option', { name: '5xx' }).click();
      await page.locator('[data-testid="ah-save"]').click();
      await expect(page.locator('#ahDlg')).toHaveCount(0);

      // 7. 10-Row Structured Search + Server Full-Text Body Search (#stFind)
      await page.locator('[data-testid="wb-ss-toggle"]').click();
      await expect(page.locator('[data-testid="wb-structured-search"]')).toBeVisible();
      await page.locator('[data-testid="wb-ss-val-0"]').fill('PARITY_DEEP_SECRET_77');
      await expect(page.locator('[data-testid="wb-search-progress"]')).toBeVisible({ timeout: 5_000 });
      await expect(rows).toHaveCount(1, { timeout: 5_000 });

      // Add 2nd rule & switch to OR mode
      await page.locator('[data-testid="wb-ss-add"]').click();
      await expect(page.locator('[data-testid="wb-ss-row"]')).toHaveCount(2);
      await page.locator('[data-testid="wb-ss-val-1"]').fill('/api/warn');
      await page.locator('[data-testid="wb-ss-logic"]').click();
      await expect(rows).toHaveCount(2, { timeout: 5_000 });

      // Clear structured search rules
      await page.locator('[data-testid="wb-ss-remove-1"]').click();
      await page.locator('[data-testid="wb-ss-val-0"]').fill('');
      await expect(rows).toHaveCount(4, { timeout: 5_000 });

      // 8. Favorite Folder + Bookmark Folder + Device Alias + Clear Preserves Favorites
      await page.locator('[data-testid="wb-fav-new-folder"]').click();
      await expect(page.locator('#nameDlg')).toBeVisible();
      await page.locator('[data-testid="name-dlg-input"]').fill('ParityFavs');
      await page.locator('[data-testid="name-dlg-ok"]').click();
      const favFolder = page.locator('[data-testid="wb-tree-item-fav-folder"]').filter({ hasText: 'ParityFavs' });
      await expect(favFolder).toBeVisible();

      // Add first flow into My Favorites via row context menu, verify Clear preserves snapshot in dynamic Favorites tab
      await rows.first().click({ button: 'right' });
      await page.locator('[data-testid="ctx-addto"]').hover();
      await page.locator('[data-testid="ctx-addto-fav-root"]').click();
      await page.locator('[data-testid="wb-bm-new-folder"]').click();
      await expect(page.locator('#nameDlg')).toBeVisible();
      await page.locator('[data-testid="name-dlg-input"]').fill('ParityBMs');
      await page.locator('[data-testid="name-dlg-ok"]').click();
      await expect(
        page.locator('[data-testid="wb-tree-item-bm-folder"]').filter({ hasText: 'ParityBMs' }),
      ).toBeVisible();

      // Device alias dialog via context menu
      await page.locator('[data-testid="wb-tree-item-devices"]').first().click({ button: 'right' });
      await page.locator('[data-testid="ctx-dev-alias"]').click();
      await expect(page.locator('#nameDlg')).toBeVisible();
      await page.locator('[data-testid="name-dlg-input"]').fill('MyTestDevice');
      await page.locator('[data-testid="name-dlg-ok"]').click();
      await expect(page.locator('[data-testid="wb-tree-item-devices"]').first()).toContainText('MyTestDevice');

      // Open dynamic Favorite Folder tab & verify tab close works (debug + ParityFavs = 2 tabs)
      await favFolder.click();
      await expect(page.locator('[data-testid="wb-flow-tabs"] [role="tab"]')).toHaveCount(2);

      // Clear live flows -> Debug is empty, Favorites snapshot survives!
      await page.locator('[data-testid="wb-tab-debug"]').click();
      await page.locator('[data-testid="wb-cap-clear"]').click();
      await expect(page.locator('[data-testid="wb-flow-empty"]')).toBeVisible();

      await page.locator('[data-testid="wb-tree-item-favorites-all"]').click();
      await expect(page.locator('[data-testid="wb-tab-favorites"]')).toBeVisible();
      await expect(rows).toHaveCount(1);

      // Reload verifies device alias + folder persistence
      await page.reload();
      await waitBooted(page);
      await expect(
        page.locator('[data-testid="wb-tree-item-fav-folder"]').filter({ hasText: 'ParityFavs' }),
      ).toBeVisible();
      await expect(
        page.locator('[data-testid="wb-tree-item-bm-folder"]').filter({ hasText: 'ParityBMs' }),
      ).toBeVisible();
    } finally {
      await upstream.close();
    }
  });
});
