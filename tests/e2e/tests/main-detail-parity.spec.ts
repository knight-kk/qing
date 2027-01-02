// M1-Parity #21 Detail Inspector E2E Spec
// Verifies:
// - First screen excludes CM6 and all lazy heavy detail viewers
// - Independent Request/Response tabs, dynamic Query/Form/JSON/Preview/Hex tabs
// - Lossless 64-bit JSON Tree + KvOverlay modal
// - Interactive Hex viewer & >256KB body full load
// - Sandboxed HTML preview (safe mode -> allow-scripts toggle)
// - Bottom <-> Right dual dock toggle (Shift+Ctrl+]), Maximize/Restore, Center splitter
// Zero CSS class selectors (ESLint qing/e2e-no-class-selector).
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import { expect, test } from '@playwright/test';
import { gotoBooted, newUiApiBase } from '../helpers/uisrv';

function lanIPv4(): string {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] || []) {
      if (it.family === 'IPv4' && !it.internal) return it.address;
    }
  }
  throw new Error('No non-loopback IPv4 address available');
}

function proxiedRequest(
  proxyHost: string,
  proxyPort: number,
  method: string,
  absoluteUrl: string,
  body: string,
  extraHeaders: Record<string, string>,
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
        ...(body ? { 'content-length': Buffer.byteLength(body).toString() } : {}),
        ...extraHeaders,
      },
      timeout: 12_000,
    });
    req.on('response', (res) => {
      res.resume();
      res.on('end', resolve);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Proxied request timed out: ${absoluteUrl}`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function seedParityFlows(base: string): Promise<{
  jsonPath: string;
  htmlPath: string;
  largePath: string;
}> {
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
  const ts = Date.now();
  const jsonPath = `/api/parity-json-${ts}`;
  const htmlPath = `/api/parity-html-${ts}`;
  const largePath = `/api/parity-large-${ts}`;

  const upstream = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    req.resume();
    req.on('end', () => {
      if (reqUrl.startsWith(htmlPath)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><h1>SandboxParity</h1><script>window.__x=1;</script></body></html>');
        return;
      }
      if (reqUrl.startsWith(largePath)) {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        const chunk = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\n';
        const big = chunk.repeat(9000) + 'TAIL_MARKER_END';
        res.end(big);
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'max-age=60',
      });
      res.end('{"userId":9007199254740993,"nested":"{\\"inner\\":42}","ok":true}');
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

  const marker = `${lan}:${port}`;
  try {
    await proxiedRequest(
      proxyHost,
      proxyPort,
      'POST',
      `http://${marker}${jsonPath}?env=prod&page=2`,
      '{"hello":"world"}',
      { 'content-type': 'application/json' },
    );
    await proxiedRequest(proxyHost, proxyPort, 'GET', `http://${marker}${htmlPath}`, '', {});
    await proxiedRequest(proxyHost, proxyPort, 'GET', `http://${marker}${largePath}`, '', {});

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const listRes = await fetch(`${base}/api/flows?limit=50`, { signal: AbortSignal.timeout(3_000) });
      if (listRes.ok) {
        const rows = (await listRes.json()) as Array<{ url?: string; path?: string }>;
        const hasJson = rows.some((r) => (r.url || r.path || '').includes(jsonPath));
        const hasHtml = rows.some((r) => (r.url || r.path || '').includes(htmlPath));
        const hasLarge = rows.some((r) => (r.url || r.path || '').includes(largePath));
        if (hasJson && hasHtml && hasLarge) return { jsonPath, htmlPath, largePath };
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('Seeded parity flows did not all appear in /api/flows');
  } finally {
    await new Promise<void>((r) => upstream.close(() => r()));
  }
}

test.describe('Detail Inspector M1 Parity (#21)', () => {
  test('excludes heavy detail viewers from main.html and boot requests', async ({ page }) => {
    const base = newUiApiBase();
    const htmlRes = await fetch(`${base}/`, { signal: AbortSignal.timeout(10_000) });
    expect(htmlRes.ok).toBe(true);
    const html = await htmlRes.text();
    expect(html).not.toMatch(/DetailJsonTree|DetailHexViewer|DetailPreviewPane|DetailProtoPane|DetailStreamPane|DetailDiffBar|codemirror|cm-lang-/i);

    const bootUrls: string[] = [];
    page.on('request', (req) => bootUrls.push(req.url()));
    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);
    expect(
      bootUrls.filter((u) => /DetailJsonTree|DetailHexViewer|DetailPreviewPane|DetailProtoPane|DetailStreamPane|codemirror|cm-lang-/i.test(u)),
    ).toEqual([]);
  });

  test('independent dual-side tabs, lossless JSON tree, Hex viewer, HTML sandbox, dock & >256KB load', async ({
    page,
  }) => {
    const base = newUiApiBase();
    await fetch(`${base}/api/flows`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });

    const { jsonPath, htmlPath, largePath } = await seedParityFlows(base);
    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);

    // 1. Open JSON + Query flow (double-click opens detail; single-click switches while open)
    const jsonRow = page.getByRole('row').filter({ hasText: jsonPath }).first();
    await expect(jsonRow).toBeVisible({ timeout: 10_000 });
    await jsonRow.dblclick();

    const inspector = page.getByTestId('wb-detail-inspector');
    await expect(inspector).toBeVisible();

    // Independent Req=Query + Resp=Body->JSON 4-way capsule (json | tree | text | hex)
    await page.getByTestId('wb-req-tab-query').click();
    const queryPane = page.getByTestId('detail-structured-query');
    await expect(queryPane).toContainText('env');
    await expect(queryPane).toContainText('prod');

    // Form/Query on-demand search drawer toggle (collapsed by default)
    const dspFindToggle = queryPane.getByTestId('dsp-find-toggle');
    await expect(dspFindToggle).toHaveAttribute('aria-pressed', 'false');
    await dspFindToggle.click();
    await expect(dspFindToggle).toHaveAttribute('aria-pressed', 'true');
    const querySearchInput = queryPane.getByRole('textbox');
    await expect(querySearchInput).toBeVisible();
    await querySearchInput.fill('env');
    await expect(queryPane).toContainText('prod');
    await querySearchInput.fill('nonexistent_key_xyz');
    await expect(queryPane).not.toContainText('prod');
    await querySearchInput.fill('');
    await dspFindToggle.click();
    await expect(dspFindToggle).toHaveAttribute('aria-pressed', 'false');

    // No default cache-control: / content-encoding: header badges
    const respPane = page.getByTestId('wb-detail-pane-resp');
    const reqPane = page.getByTestId('wb-detail-pane-req');
    await expect(respPane).not.toContainText(/cache-control:/i);
    await expect(respPane).not.toContainText(/content-encoding:/i);
    await expect(reqPane).not.toContainText(/cache-control:/i);
    await expect(reqPane).not.toContainText(/content-encoding:/i);

    await page.getByTestId('wb-resp-tab-body').click();
    // JSON body defaults to formatted JSON code sub-tab (wb-resp-subtab-json)
    await expect(page.getByTestId('wb-resp-subtab-json')).toHaveAttribute('aria-selected', 'true');
    const respCodeViewer = page.getByTestId('wb-code-viewer-resp');
    await expect(respCodeViewer.getByRole('textbox')).toBeVisible({ timeout: 10_000 });
    await expect(respCodeViewer.getByRole('textbox')).toContainText('"userId": 9007199254740993');
    await expect(page.getByTestId('wb-cv-format-resp')).toHaveCount(0);

    // Switch to JSON Tree sub-tab
    await page.getByTestId('wb-resp-subtab-tree').click();
    const jsonTree = page.getByTestId('detail-json-tree-resp');
    await expect(jsonTree).toBeVisible({ timeout: 10_000 });
    // Lossless 64-bit integer preserved as exact digits
    await expect(jsonTree).toContainText('9007199254740993');
    expect(await inspector.getAttribute('data-active-tab')).toBe('query|body');

    // JSON Tree on-demand search drawer toggle (collapsed by default)
    const djtFindToggle = jsonTree.getByTestId('djt-find-toggle');
    await expect(djtFindToggle).toHaveAttribute('aria-pressed', 'false');
    await djtFindToggle.click();
    await expect(djtFindToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(jsonTree.getByRole('textbox')).toBeVisible();
    await djtFindToggle.click();
    await expect(djtFindToggle).toHaveAttribute('aria-pressed', 'false');

    // Switch to raw text sub-tab -> shows unformatted raw JSON
    await page.getByTestId('wb-resp-subtab-text').click();
    await expect(respCodeViewer.getByRole('textbox')).toContainText(
      '{"userId":9007199254740993,"nested":"{\\"inner\\":42}","ok":true}',
    );

    // Interactive Hex viewer sub-view on Response side
    await page.getByTestId('wb-resp-subtab-hex').click();
    const hexViewer = page.getByTestId('detail-hex-viewer-resp');
    await expect(hexViewer).toBeVisible({ timeout: 10_000 });
    await expect(hexViewer).toContainText('00000000');

    // Hex on-demand search drawer toggle (collapsed by default)
    const dhxFindToggle = hexViewer.getByTestId('dhx-find-toggle');
    await expect(dhxFindToggle).toHaveAttribute('aria-pressed', 'false');
    await dhxFindToggle.click();
    await expect(dhxFindToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(hexViewer.getByRole('textbox', { name: 'Jump offset' })).toBeVisible();
    await dhxFindToggle.click();
    await expect(dhxFindToggle).toHaveAttribute('aria-pressed', 'false');

    // Dual dock toggle (via ⋮ more menu + Shift+Ctrl+]) & Maximize/Restore
    await page.getByTestId('wb-detail-resp-more').click();
    await page.getByTestId('wb-detail-dock-toggle').click();
    await expect(inspector).toHaveAttribute('data-dock', 'right');
    await page.keyboard.press('Control+Shift+BracketRight');
    await expect(inspector).toHaveAttribute('data-dock', 'bottom');

    await page.getByTestId('wb-detail-resp-more').click();
    await page.getByTestId('wb-detail-maximize').click();
    await expect(inspector).toHaveAttribute('data-maximized', '1');
    await page.getByTestId('wb-detail-resp-more').click();
    await page.getByTestId('wb-detail-maximize').click();
    await expect(inspector).toHaveAttribute('data-maximized', '0');

    // Center splitter adjustment persists to localStorage['qing.wb.detailSplitPct']
    const centerSplit = page.getByTestId('wb-detail-center-splitter');
    const cBox = await centerSplit.boundingBox();
    expect(cBox).not.toBeNull();
    if (cBox) {
      await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(cBox.x + cBox.width / 2 + 80, cBox.y + cBox.height / 2, { steps: 4 });
      await page.mouse.up();
      const splitSaved = await page.evaluate(() => Number(localStorage.getItem('qing.wb.detailSplitPct')));
      expect(splitSaved).toBeGreaterThan(50);
    }

    // 2. HTML Sandbox Preview sub-view + allow-scripts toggle
    const htmlRow = page.getByRole('row').filter({ hasText: htmlPath }).first();
    await htmlRow.click();
    await page.getByTestId('wb-resp-tab-body').click();
    await page.getByTestId('wb-resp-subtab-preview').click();
    const iframe = page.getByTestId('preview-html-iframe');
    await expect(iframe).toBeVisible({ timeout: 10_000 });
    await expect(iframe).toHaveAttribute('sandbox', '');
    await page.getByTestId('preview-html-scripts-toggle').click();
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');

    // 3. >256KB Full Body Load (and no duplicate TEXT language badge)
    const largeRow = page.getByRole('row').filter({ hasText: largePath }).first();
    await largeRow.click();
    await page.getByTestId('wb-resp-tab-body').click();
    const loadFullBtn = page.getByTestId('wb-cv-load-full-resp');
    await expect(loadFullBtn).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('wb-code-viewer-resp')).not.toContainText(/\bTEXT\b/);
    const fullRespPromise = page.waitForResponse(
      (r) => r.url().includes('/body/decoded') && !r.url().includes('maxBytes='),
      { timeout: 10_000 },
    );
    await loadFullBtn.click();
    const fullResp = await fullRespPromise;
    expect(fullResp.status()).toBe(200);
    expect(await fullResp.text()).toContain('TAIL_MARKER_END');
    await expect(loadFullBtn).toHaveCount(0, { timeout: 10_000 });
    // Search inside CodeMirror 6 to scroll its virtual viewport directly to the tail marker
    await page.getByTestId('wb-cv-find-resp').click();
    const findInput = page.getByTestId('wb-code-viewer-resp').getByRole('textbox', { name: 'Find' });
    await expect(findInput).toBeVisible();
    await findInput.fill('TAIL_MARKER_END');
    await page.getByTestId('wb-code-viewer-resp').getByRole('button', { name: 'next' }).click();
    await expect(page.getByTestId('wb-code-viewer-resp').getByRole('textbox').last()).toContainText('TAIL_MARKER_END', {
      timeout: 10_000,
    });

    expect(errors).toEqual([]);
  });
});
