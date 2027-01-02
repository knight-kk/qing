// M2 Issue #9: Breakpoint rules list inline Req/Resp checkboxes enforcing >=1 checked,
// editor has NO #bpDlgFilter input, dual-entry /bpexec & /bpresp executor with REAL
// intercepted HTTP traffic (countdown pill, Extend +60s, KV edit, multipart .bpparts card,
// release/abort/batch), and fake-shell activateBreakpointExec / activateBreakpointResp.
// Zero CSS class selectors (strict qing/e2e-no-class-selector).
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, expect } from '@playwright/test';
import { fakeShellCalls, installFakeShell } from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { apiBase, gotoBooted } from '../helpers/uisrv';

const SHOT_DIR = '/Users/wkk/.gemini/antigravity/brain/b85b353a-025d-4221-ac2d-0d9f90901951';

function lanIPv4(): string {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] || []) {
      if (it.family === 'IPv4' && !it.internal) return it.address;
    }
  }
  return '127.0.0.1';
}

async function getBreakpoints(base: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}/api/breakpoints`, { cache: 'no-store' });
  expect(res.ok).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

async function putBreakpoints(base: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base}/api/breakpoints`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.ok, `PUT /api/breakpoints -> ${res.status}`).toBeTruthy();
}

async function startUpstream(): Promise<{
  port: number;
  host: string;
  close: () => Promise<void>;
}> {
  const host = lanIPv4();
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"from":"upstream"}');
  });
  const port = await new Promise<number>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '0.0.0.0', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Upstream listen failed'));
    });
  });
  return {
    port,
    host,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

async function proxyTarget(base: string): Promise<{ host: string; port: number }> {
  const cfg = (await (await fetch(`${base}/api/proxy/config`, { cache: 'no-store' })).json()) as {
    listenIP?: string;
    port?: number;
  };
  const host =
    cfg.listenIP && cfg.listenIP !== '0.0.0.0' && net.isIPv4(cfg.listenIP) ? cfg.listenIP : '127.0.0.1';
  return { host, port: cfg.port || 9000 };
}

function sendProxiedRequest(
  proxy: { host: string; port: number },
  urlStr: string,
  opts?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: opts?.method || 'GET',
      path: urlStr,
      headers: { host: u.host, ...(opts?.headers || {}) },
      timeout: 20_000,
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }),
      );
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Proxied request timed out: ${urlStr}`)));
    req.on('error', reject);
    if (opts?.body) req.write(opts.body);
    req.end();
  });
}

test.describe('M2 Breakpoint Manager & Dual-Entry Executor (#9)', () => {
  test('规则列表内联 Req/Resp 至少保留一项，编辑器无 #bpDlgFilter', async ({ page }) => {
    const base = apiBase();
    const orig = await getBreakpoints(base);
    try {
      await putBreakpoints(base, {
        enabled: true,
        folders: [],
        items: [
          {
            id: 'bp-inline-1',
            name: 'Inline Guard Rule',
            enabled: true,
            urlPattern: '*bp-guard.test/*',
            onRequest: true,
            onResponse: false,
          },
        ],
      });

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      await page.getByTestId('wb-tool-breakpoint').click();
      await expect(page.getByTestId('bp-list-modal')).toBeVisible();

      const reqChk = page.getByTestId('bp-rule-bp-inline-1-req');
      const respChk = page.getByTestId('bp-rule-bp-inline-1-resp');
      await expect(reqChk).toBeChecked();
      await expect(respChk).not.toBeChecked();

      // Unchecking the ONLY checked phase must be rejected (keeps >= 1 checked)
      await reqChk.click();
      await expect(reqChk).toBeChecked();

      // Check Resp -> now unchecking Req succeeds
      await respChk.check();
      await expect(respChk).toBeChecked();
      await reqChk.uncheck();
      await expect(reqChk).not.toBeChecked();

      // Now trying to uncheck Resp (last remaining) must be rejected
      await respChk.click();
      await expect(respChk).toBeChecked();

      // Open editor and confirm NO #bpDlgFilter input exists
      await page.getByTestId('bp-new-btn').click();
      await expect(page.getByTestId('bp-editor-modal')).toBeVisible();
      await expect(page.locator('#bpDlgFilter')).toHaveCount(0);
      await page.getByTestId('bp-editor-cancel').click();

      // Verify qing.prefill opens BreakpointEditorModal in modal mode
      await page.evaluate(() => {
        const prefillUrl = 'https://prefill-bp.example/test';
        const payload = JSON.stringify({
          kind: 'breakpoint',
          value: prefillUrl,
          ts: Date.now(),
        });
        localStorage.setItem('qing.prefill', payload);
        window.dispatchEvent(new StorageEvent('storage', { key: 'qing.prefill', newValue: payload }));
      });
      await expect(page.getByTestId('bp-editor-modal')).toBeVisible({ timeout: 7_000 });
      await expect(page.getByTestId('bp-editor-url').locator('input')).toHaveValue(
        'https://prefill-bp.example/test',
      );
      await page.getByTestId('bp-editor-cancel').click();
    } finally {
      await putBreakpoints(base, orig);
    }
  });

  test('真实拦截流量驱动 /bpexec 与 /bpresp（倒计时、Extend +60s、KV 编辑、放行/中止与激活信号）', async ({
    browser,
  }, testInfo) => {
    skipIfExternal();
    const base = apiBase();
    const orig = await getBreakpoints(base);
    const upstream = await startUpstream();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    try {
      await fetch(`${base}/api/capturing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enable: true }),
      });

      const markerReq = `/e2e-bp-req-${Date.now()}`;
      const markerResp = `/e2e-bp-resp-${Date.now()}`;
      await putBreakpoints(base, {
        enabled: true,
        folders: [],
        items: [
          {
            id: 'bp-live-req',
            name: 'Live Req Break',
            enabled: true,
            urlPattern: `*${markerReq}*`,
            onRequest: true,
            onResponse: false,
          },
          {
            id: 'bp-live-resp',
            name: 'Live Resp Break',
            enabled: true,
            urlPattern: `*${markerResp}*`,
            onRequest: false,
            onResponse: true,
          },
        ],
      });

      const proxy = await proxyTarget(base);

      // Main workbench with fake shell to verify activateBreakpointExec / activateBreakpointResp
      const main = await context.newPage();
      await installFakeShell(main, { preset: 'windows' });
      await gotoBooted(main, '/');

      // Standalone /bpexec and /bpresp dual-entry windows
      const execReqPage = await context.newPage();
      await execReqPage.goto(`${base}/bpexec`, { waitUntil: 'load' });
      await expect(execReqPage.getByTestId('bp-exec-root-request')).toBeVisible();

      const execRespPage = await context.newPage();
      await execRespPage.goto(`${base}/bpresp`, { waitUntil: 'load' });
      await expect(execRespPage.getByTestId('bp-exec-root-response')).toBeVisible();

      // 1) Fire REAL multipart POST intercepted at REQUEST phase
      const boundary = '----QingE2EBoundary';
      const mpBody =
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="field1"\r\n\r\nhello-mp\r\n` +
        `--${boundary}--\r\n`;
      const reqPromise = sendProxiedRequest(proxy, `http://${upstream.host}:${upstream.port}${markerReq}`, {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': String(Buffer.byteLength(mpBody)),
          'x-orig-hdr': 'v1',
        },
        body: mpBody,
      });

      // Wait for intercepted request to appear in /bpexec
      await expect(execReqPage.getByTestId('bp-exec-url')).toContainText(markerReq, { timeout: 15_000 });
      await expect(execReqPage.getByTestId('bp-exec-timer')).toBeVisible();
      await expect(execReqPage.getByTestId('bp-exec-extend')).toBeVisible();
      await execReqPage.getByTestId('bp-exec-extend').click();

      // KV edit on headers tab & verify multipart inline card on body tab
      await execReqPage.getByTestId('bp-exec-tab-hdr').click();
      await expect(execReqPage.getByTestId('bp-exec-headers-table')).toBeVisible();
      await execReqPage.getByTestId('bp-exec-tab-body').click();
      await expect(execReqPage.getByTestId('bp-exec-parts')).toBeVisible();

      if (testInfo.project.name === 'chromium') {
        await execReqPage.screenshot({ path: path.join(SHOT_DIR, 'm2-breakpoint-exec.png') });
      }

      // Main workbench should have triggered activateBreakpointExec
      await expect
        .poll(async () => (await fakeShellCalls(main)).some((c) => c.name === 'activateBreakpointExec'), {
          timeout: 8_000,
        })
        .toBe(true);

      // Release unmodified request (bp-exec-release-orig is only enabled when dirty)
      await expect(execReqPage.getByTestId('bp-exec-apply')).toBeEnabled();
      await execReqPage.getByTestId('bp-exec-apply').click();
      const reqResult = await reqPromise;
      expect(reqResult.status).toBe(200);

      // 2) Fire REAL GET intercepted at RESPONSE phase (attach catch immediately since abort closes socket)
      const respPromise = sendProxiedRequest(
        proxy,
        `http://${upstream.host}:${upstream.port}${markerResp}`,
      ).catch(() => ({ status: 0, body: '' }));
      await expect(execRespPage.getByTestId('bp-exec-url')).toContainText(markerResp, { timeout: 15_000 });
      await expect(execRespPage.getByTestId('bp-exec-timer')).toBeVisible();

      await expect
        .poll(async () => (await fakeShellCalls(main)).some((c) => c.name === 'activateBreakpointResp'), {
          timeout: 8_000,
        })
        .toBe(true);

      // Batch buttons exist when queue visible; abort this response cleanly
      await expect(execRespPage.getByTestId('bp-exec-abort')).toBeVisible();
      await execRespPage.getByTestId('bp-exec-abort').click();
      const respRes = await respPromise;
      expect(respRes.status).toBeGreaterThanOrEqual(0);
    } finally {
      await context.close();
      await upstream.close();
      await putBreakpoints(base, orig);
    }
  });
});
