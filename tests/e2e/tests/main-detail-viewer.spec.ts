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
    await expect(page.getByTestId('wb-detail-url')).toContainText(flowPath);

    // 1. Overview
    await expect(page.getByTestId('wb-detail-panel-overview')).toBeVisible();
    await expect(page.getByTestId('wb-detail-panel-overview')).toContainText('POST');
    await expect(page.getByTestId('wb-detail-panel-overview')).toContainText('application/json');

    // 2. Headers
    await page.getByTestId('wb-detail-tab-headers').click();
    const hdrPanel = page.getByTestId('wb-detail-panel-headers');
    await expect(hdrPanel).toBeVisible();
    await expect(hdrPanel).toContainText(/x-e2e-req/i);
    await expect(hdrPanel).toContainText('req-val-99');
    await expect(hdrPanel).toContainText(/x-e2e-resp/i);
    await expect(hdrPanel).toContainText('resp-val-42');

    // 3. Body — lazily loads CodeMirror 6 + JSON chunk
    await page.getByTestId('wb-detail-tab-body').click();
    const bodyPanel = page.getByTestId('wb-detail-panel-body');
    await expect(bodyPanel).toBeVisible();

    const respViewer = page.getByTestId('wb-code-viewer-resp');
    await expect(respViewer.getByRole('textbox')).toBeVisible({ timeout: 15_000 });
    await expect(respViewer).toContainText('qing-detail');

    const reqViewer = page.getByTestId('wb-code-viewer-req');
    await expect(reqViewer.getByRole('textbox')).toBeVisible({ timeout: 15_000 });
    await expect(reqViewer).toContainText('inspect');

    // Confirm lazy CM6 & JSON language chunk were fetched ONLY after opening Body
    expect(requestedUrls.some((u) => /codemirror-core/i.test(u))).toBe(true);
    expect(requestedUrls.some((u) => /cm-lang-json/i.test(u))).toBe(true);

    // Word wrap toggle
    const wrapBtn = page.getByTestId('wb-cv-wrap-resp');
    await expect(wrapBtn).toHaveAttribute('aria-pressed', 'true');
    await wrapBtn.click();
    await expect(wrapBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(respViewer).toHaveAttribute('data-wrap', '0');

    // JSON format & minify & restore
    await page.getByTestId('wb-cv-format-resp').click();
    await expect(page.getByTestId('wb-cv-reset-resp')).toBeVisible();
    await expect(respViewer.getByRole('textbox')).toContainText('"service": "qing-detail"');
    await page.getByTestId('wb-cv-minify-resp').click();
    await expect(respViewer.getByRole('textbox')).toContainText('{"service":"qing-detail","ok":true,"count":42}');
    await page.getByTestId('wb-cv-reset-resp').click();

    // Inline find panel
    await page.getByTestId('wb-cv-find-resp').click();
    await expect(respViewer.locator('input[name="search"]')).toBeVisible();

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

    // 4. Raw
    await page.getByTestId('wb-detail-tab-raw').click();
    const rawPanel = page.getByTestId('wb-detail-panel-raw');
    await expect(rawPanel).toBeVisible();
    await expect(page.getByTestId('wb-code-viewer-req').getByRole('textbox')).toContainText(
      `POST ${flowPath}`,
    );
    await expect(page.getByTestId('wb-code-viewer-resp').getByRole('textbox')).toContainText('200 OK');

    // 5. Cookies
    await page.getByTestId('wb-detail-tab-cookies').click();
    const ckPanel = page.getByTestId('wb-detail-panel-cookies');
    await expect(ckPanel).toBeVisible();
    await expect(ckPanel).toContainText('req_sid');
    await expect(ckPanel).toContainText('xyz123');
    await expect(ckPanel).toContainText('qing_e2e_ck');
    await expect(ckPanel).toContainText('hello');
    await expect(ckPanel).toContainText('Path=/api');
    await expect(ckPanel).toContainText('HttpOnly');
    await expect(ckPanel).toContainText('SameSite=Lax');

    // 6. Timing
    await page.getByTestId('wb-detail-tab-timing').click();
    const timingPanel = page.getByTestId('wb-detail-panel-timing');
    await expect(timingPanel).toBeVisible();
    await expect(timingPanel).toContainText('ms');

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
