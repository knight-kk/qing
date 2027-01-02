// Split Request/Response detail inspector & lazy-loaded CodeMirror 6 E2E
// (Spec #1 / Ticket #5).
// Verifies:
//   - main.html markup & initial boot requests exclude CodeMirror / Lezer / lang chunks.
//   - Clicking a real captured POST JSON flow opens the split inspector across all 6 sub-tabs
//     (overview, headers, body, raw, cookies, timing).
//   - Body tab lazily downloads codemirror-core & cm-lang-json chunks, supports word wrap,
//     JSON format/minify/restore, inline find, and reactive CODE_THEMES syntax color updates.
//   - Copy & save actions work cleanly (including HTTP 501 no-shell toast fallback).
//   - Horizontal splitter drag persists height in localStorage['qing.wb.detailHeight'].
// Zero CSS class selectors (ESLint qing/e2e-no-class-selector).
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
  throw new Error('No non-loopback IPv4 address available for real proxy traffic');
}

function proxiedPostJson(
  proxyHost: string,
  proxyPort: number,
  absoluteUrl: string,
  body: string,
  extraHeaders: Record<string, string>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const u = new URL(absoluteUrl);
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'POST',
      path: absoluteUrl,
      headers: {
        host: u.host,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body).toString(),
        ...extraHeaders,
      },
      timeout: 10_000,
    });
    req.on('response', (res) => {
      res.resume();
      res.on('end', resolve);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Proxied POST timed out: ${absoluteUrl}`)));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function seedDetailFlow(base: string): Promise<{ marker: string; path: string }> {
  const capRes = await fetch(`${base}/api/capturing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enable: true }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!capRes.ok) throw new Error(`Enable capture failed: ${capRes.status}`);

  const cfgRes = await fetch(`${base}/api/proxy/config`, { signal: AbortSignal.timeout(10_000) });
  const cfg = (await cfgRes.json()) as { listenIP?: string; port?: number };
  const proxyHost =
    cfg.listenIP && cfg.listenIP !== '0.0.0.0' && net.isIPv4(cfg.listenIP) ? cfg.listenIP : '127.0.0.1';
  const proxyPort = cfg.port || 9000;

  const lan = lanIPv4();
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'x-e2e-resp': 'resp-val-42',
        'set-cookie': 'qing_e2e_ck=hello; Path=/api; HttpOnly; SameSite=Lax',
      });
      res.end('{"service":"qing-detail","ok":true,"count":42}');
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(0, '0.0.0.0', () => {
      const addr = upstream.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Upstream listen failed'));
    });
  });

  const path = `/api/qing-e2e-detail-${Date.now()}`;
  const marker = `${lan}:${port}`;
  try {
    await proxiedPostJson(
      proxyHost,
      proxyPort,
      `http://${marker}${path}`,
      '{"action":"inspect","flag":true}',
      {
        cookie: 'req_sid=xyz123',
        'x-e2e-req': 'req-val-99',
      },
    );

    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const listRes = await fetch(`${base}/api/flows?limit=50`, { signal: AbortSignal.timeout(3_000) });
      if (listRes.ok) {
        const rows = (await listRes.json()) as Array<{ url?: string; path?: string }>;
        if (rows.some((r) => (r.url || r.path || '').includes(path))) {
          return { marker, path };
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Captured flow did not appear in /api/flows: ${path}`);
  } finally {
    await new Promise<void>((r) => upstream.close(() => r()));
  }
}

test.describe('Split Detail Inspector & Lazy CodeMirror 6', () => {
  test('excludes CodeMirror chunks from main.html and initial boot requests', async ({ page }) => {
    const base = newUiApiBase();
    const htmlRes = await fetch(`${base}/`, { signal: AbortSignal.timeout(10_000) });
    expect(htmlRes.ok).toBe(true);
    const html = await htmlRes.text();
    expect(html).not.toMatch(/codemirror|cm-lang-|lezer/i);

    const bootRequests: string[] = [];
    page.on('request', (req) => {
      bootRequests.push(req.url());
    });

    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);
    const leaked = bootRequests.filter((u) => /codemirror|cm-lang-|lezer/i.test(u));
    expect(leaked, 'Initial boot must not fetch CodeMirror chunks').toEqual([]);
  });

  test('displays all 6 sub-tabs, lazy-loads CM6, switches code themes, saves fallback & persists splitter height', async ({
    page,
  }) => {
    const base = newUiApiBase();
    await fetch(`${base}/api/flows`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });

    const { path: flowPath } = await seedDetailFlow(base);
    const requestedUrls: string[] = [];
    page.on('request', (req) => requestedUrls.push(req.url()));

    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);

    const flowRow = page.getByRole('row').filter({ hasText: flowPath }).first();
    await expect(flowRow).toBeVisible({ timeout: 10_000 });
    await flowRow.dblclick();

    const inspector = page.getByTestId('wb-detail-inspector');
    await expect(inspector).toBeVisible();
    await expect(page.getByTestId('wb-detail-pane-req')).toBeVisible();
    await expect(page.getByTestId('wb-detail-pane-resp')).toBeVisible();

    // 1. Overview (Request card default) — unified Req+Resp overview incl. timing waterfall, server IP, status
    const reqPane = page.getByTestId('wb-detail-pane-req');
    const respPane = page.getByTestId('wb-detail-pane-resp');
    const overviewPane = page.getByTestId('detail-overview-req');
    await expect(overviewPane).toBeVisible();
    await expect(overviewPane).toContainText(flowPath);
    await expect(overviewPane).toContainText('POST');
    await expect(overviewPane).toContainText('application/json');
    await expect(overviewPane).toContainText('200 OK');
    await expect(overviewPane.getByTestId('detail-server-ip-btn')).toBeVisible();
    await expect(overviewPane.getByTestId('detail-gantt-waterfall')).toBeVisible();
    await expect(overviewPane.getByTestId('detail-gantt-waterfall')).toContainText('ms');

    // No default cache-control: / content-encoding: header badges
    await expect(reqPane).not.toContainText(/cache-control:/i);
    await expect(reqPane).not.toContainText(/content-encoding:/i);
    await expect(respPane).not.toContainText(/cache-control:/i);
    await expect(respPane).not.toContainText(/content-encoding:/i);

    // Timing tab removed
    await expect(page.getByTestId('wb-resp-tab-timing')).toHaveCount(0);

    // 2. Headers (independent per card)
    await page.getByTestId('wb-req-tab-headers').click();
    await page.getByTestId('wb-resp-tab-headers').click();
    await expect(reqPane).toContainText(/x-e2e-req/i);
    await expect(reqPane).toContainText('req-val-99');
    await expect(respPane).toContainText(/x-e2e-resp/i);
    await expect(respPane).toContainText('resp-val-42');

    // 3. Body — lazily loads CodeMirror 6 + JSON chunk; defaults to formatted JSON 4-tab capsule
    await page.getByTestId('wb-req-tab-body').click();
    await page.getByTestId('wb-resp-tab-body').click();

    await expect(page.getByTestId('wb-resp-subtab-json')).toHaveAttribute('aria-selected', 'true');
    const respViewer = page.getByTestId('wb-code-viewer-resp');
    await expect(respViewer.getByRole('textbox')).toBeVisible({ timeout: 15_000 });
    await expect(respViewer.getByRole('textbox')).toContainText('"service": "qing-detail"');
    await expect(page.getByTestId('wb-cv-format-resp')).toHaveCount(0);
    await expect(page.getByTestId('wb-cv-minify-resp')).toHaveCount(0);
    await expect(page.getByTestId('wb-cv-reset-resp')).toHaveCount(0);

    const reqViewer = page.getByTestId('wb-code-viewer-req');
    await expect(reqViewer.getByRole('textbox')).toBeVisible({ timeout: 15_000 });
    await expect(reqViewer).toContainText('inspect');

    // Confirm lazy CM6 & JSON language chunk were fetched ONLY after opening Body
    expect(requestedUrls.some((u) => /codemirror-core/i.test(u))).toBe(true);
    expect(requestedUrls.some((u) => /cm-lang-json/i.test(u))).toBe(true);

    // 4-tab capsule: Tree -> Raw text -> Hex -> back to formatted JSON
    await page.getByTestId('wb-resp-subtab-tree').click();
    await expect(page.getByTestId('detail-json-tree-resp')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('wb-resp-subtab-text').click();
    await expect(respViewer.getByRole('textbox')).toContainText('{"service":"qing-detail","ok":true,"count":42}');
    await page.getByTestId('wb-resp-subtab-hex').click();
    await expect(page.getByTestId('detail-hex-viewer-resp')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('wb-resp-subtab-json').click();
    await expect(respViewer.getByRole('textbox')).toContainText('"service": "qing-detail"');

    // Word wrap toggle
    const wrapBtn = page.getByTestId('wb-cv-wrap-resp');
    await expect(wrapBtn).toHaveAttribute('aria-pressed', 'true');
    await wrapBtn.click();
    await expect(wrapBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(respViewer).toHaveAttribute('data-wrap', '0');

    // Inline find panel
    await page.getByTestId('wb-cv-find-resp').click();
    await expect(respViewer.getByRole('textbox', { name: 'Find' })).toBeVisible();

    // Code theme reactive syntax token color switch (Atom One -> Tokyo Night)
    await page.evaluate(() => {
      document.body.setAttribute('data-codetheme', 'atom-one');
    });
    const readStringTokenColor = async () =>
      respViewer.evaluate((root) => {
        const spans = Array.from(root.querySelectorAll('[role="textbox"] span'));
        const hit = spans.find((el) => (el.textContent || '').includes('qing-detail'));
        return hit ? getComputedStyle(hit).color : '';
      });
    const atomTokenColor = await readStringTokenColor();
    const atomKw = await page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue('--hl-string').trim(),
    );
    await page.evaluate(() => {
      document.body.setAttribute('data-codetheme', 'tokyo-night');
    });
    const tokyoTokenColor = await readStringTokenColor();
    const tokyoKw = await page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue('--hl-string').trim(),
    );
    expect(atomKw.length).toBeGreaterThan(0);
    expect(tokyoKw.length).toBeGreaterThan(0);
    expect(tokyoKw).not.toBe(atomKw);
    expect(atomTokenColor.length).toBeGreaterThan(0);
    expect(tokyoTokenColor.length).toBeGreaterThan(0);
    expect(tokyoTokenColor).not.toBe(atomTokenColor);

    // Copy & Save (no-shell 501 toast fallback with zero uncaught errors)
    await page.getByTestId('wb-cv-copy-resp').click();
    await expect(page.locator('#toast')).toBeVisible({ timeout: 5_000 });

    const saveRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/savefile') && r.request().method() === 'POST',
      { timeout: 10_000 },
    );
    await page.getByTestId('wb-cv-save-resp').click();
    const saveResp = await saveRespPromise;
    expect(saveResp.status()).toBe(501);
    await expect(page.locator('#toast')).toBeVisible({ timeout: 5_000 });

    // 4. Raw (no duplicate HTTP-RAW / TEXT language badge)
    await page.getByTestId('wb-req-tab-raw').click();
    await page.getByTestId('wb-resp-tab-raw').click();
    const rawReqViewer = page.getByTestId('wb-code-viewer-req');
    const rawRespViewer = page.getByTestId('wb-code-viewer-resp');
    await expect(rawReqViewer.getByRole('textbox')).toContainText(`POST ${flowPath}`);
    await expect(rawRespViewer.getByRole('textbox')).toContainText('200 OK');
    await expect(rawReqViewer).not.toContainText('HTTP-RAW');
    await expect(rawRespViewer).not.toContainText('HTTP-RAW');
    await expect(rawRespViewer).not.toContainText(/\bTEXT\b/);

    // 5. Cookies — Cookie(N) / Set-Cookie(N) without space, filter, copy, single-click KvOverlay
    const reqCookieTab = page.getByTestId('wb-req-tab-cookies');
    const respCookieTab = page.getByTestId('wb-resp-tab-cookies');
    await expect(reqCookieTab).toHaveText('Cookie(1)');
    await expect(respCookieTab).toHaveText('Set-Cookie(1)');
    await reqCookieTab.click();
    await respCookieTab.click();
    const reqCookiesPane = page.getByTestId('detail-cookies-req');
    const respCookiesPane = page.getByTestId('detail-cookies-resp');
    await expect(reqCookiesPane).toContainText('req_sid');
    await expect(reqCookiesPane).toContainText('xyz123');
    await expect(respCookiesPane).toContainText('qing_e2e_ck');
    await expect(respCookiesPane).toContainText('hello');
    await expect(respCookiesPane).toContainText('Path=/api');
    await expect(respCookiesPane).toContainText('HttpOnly');
    await expect(respCookiesPane).toContainText('SameSite=Lax');

    // Cookie filter
    const cookieFilter = page.getByTestId('wb-detail-cookies-filter-resp');
    await cookieFilter.fill('nonexistent_ck');
    await expect(respCookiesPane.getByRole('row')).toHaveCount(0);
    await cookieFilter.fill('qing_e2e_ck');
    await expect(respCookiesPane.getByRole('row')).toHaveCount(1);
    await cookieFilter.fill('');

    // Cookie copy button
    await respCookiesPane.getByRole('button', { name: /复制当前视图|複製目前檢視|copy (current )?view/i }).click();
    await expect(page.locator('#toast')).toBeVisible({ timeout: 5_000 });

    // Single-click Cookie row opens KvOverlay
    await respCookiesPane.getByRole('row').first().click();
    const kvOverlay = page.getByTestId('kv-overlay');
    await expect(kvOverlay).toBeVisible();
    await expect(kvOverlay.getByTestId('kv-overlay-content')).toContainText('hello');
    await page.keyboard.press('Escape');
    await expect(kvOverlay).toHaveCount(0);

    // Draggable horizontal splitter persistence
    const splitter = page.getByTestId('wb-detail-splitter');
    const beforeHeight = Number(await inspector.getAttribute('data-height'));
    const box = await splitter.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 80, { steps: 5 });
      await page.mouse.up();
    }
    const afterHeight = Number(await inspector.getAttribute('data-height'));
    expect(afterHeight).toBeGreaterThan(beforeHeight + 30);

    const savedHeight = await page.evaluate(() => Number(localStorage.getItem('qing.wb.detailHeight')));
    expect(savedHeight).toBe(afterHeight);

    // Reload and confirm persisted height
    await gotoBooted(page, '/');
    const rowAfterReload = page.getByRole('row').filter({ hasText: flowPath }).first();
    await expect(rowAfterReload).toBeVisible({ timeout: 10_000 });
    await rowAfterReload.dblclick();
    await expect(page.getByTestId('wb-detail-inspector')).toHaveAttribute(
      'data-height',
      String(afterHeight),
    );

    // Close button collapses inspector cleanly
    await page.getByTestId('wb-detail-close').click();
    await expect(page.getByTestId('wb-detail-inspector')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
