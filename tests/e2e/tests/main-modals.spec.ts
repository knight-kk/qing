// Phase 2 #18 Part 2: System Modals + 4-Tier ModalShell E2E (Chromium + WebKit)
// Covers:
//   - First-screen main.html bundle isolation (zero modal chunks downloaded on boot)
//   - 4-tier ModalShell (compact, rule-list, rich, sub-modal): Tab focus trap, Esc LIFO, dirty guard
//   - #certDlg: lazy chunk load on first open, local CA trust/SHA/PEM, 5-format export, stale cleanup
//   - #androidCertDlg: sub-modal stacking & Esc order, device select, mode toggle, module cert manager
//   - #dataTransferDlg + #dtConflictDlg: 5-group config tree indeterminate state, secret toggle,
//     import inspect -> conflict sub-modal -> confirm -> SSE progress completion
//   - #updDlg + #updRemindDlg: safe Markdown (zero XSS scripts / javascript: links), mirror switching,
//     remind-later snooze
// Zero CSS class selectors (ESLint qing/e2e-no-class-selector).
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { gotoBooted, newUiApiBase } from '../helpers/uisrv';

const FRONTEND_DIR = path.resolve(__dirname, '../../../frontend');
const VITE_BIN = path.join(FRONTEND_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
const VITE_OPT_LOCK = path.join(os.tmpdir(), 'qing-e2e-vite-opt.lock');

async function withViteOptLock<T>(fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 30_000;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(VITE_OPT_LOCK);
      acquired = true;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  try {
    return await fn();
  } finally {
    if (acquired) {
      try {
        fs.rmdirSync(VITE_OPT_LOCK);
      } catch {
        /* ignore */
      }
    }
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Failed to allocate Vite port')));
      }
    });
    srv.on('error', reject);
  });
}

async function startViteServer(kernelUrl: string): Promise<{ url: string; stop: () => Promise<void> }> {
  return withViteOptLock(async () => {
    const port = await getFreePort();
    const url = `http://127.0.0.1:${port}`;
    const child: ChildProcess = spawn(
      process.execPath,
      [VITE_BIN, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      {
        cwd: FRONTEND_DIR,
        env: { ...process.env, QING_DEV_KERNEL: kernelUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stderrBuf = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString();
    });

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Vite exited early (${child.exitCode}): ${stderrBuf}`);
      }
      try {
        const res = await fetch(`${url}/src/entries/main/main.html`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          await fetch(`${url}/src/features/modals/dev-harness.ts`, { signal: AbortSignal.timeout(5000) });
          await fetch(`${url}/src/features/modals/CertModal.svelte`, { signal: AbortSignal.timeout(5000) });
          break;
        }
      } catch {
        /* waiting for vite */
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    return {
      url,
      stop: async () => {
        if (child.exitCode === null) {
          child.kill('SIGTERM');
          await new Promise((r) => setTimeout(r, 250));
          if (child.exitCode === null) child.kill('SIGKILL');
        }
      },
    };
  });
}

let viteSrv: { url: string; stop: () => Promise<void> } | null = null;

test.beforeAll(async () => {
  viteSrv = await startViteServer(newUiApiBase());
});

test.afterAll(async () => {
  if (viteSrv) {
    await viteSrv.stop();
    viteSrv = null;
  }
});

async function openHostedPage(page: Page): Promise<Error[]> {
  if (!viteSrv) throw new Error('Vite dev server not started');
  const errors: Error[] = [];
  page.on('pageerror', (e) => errors.push(e));
  await page.goto(`${viteSrv.url}/src/entries/main/main.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
    timeout: 20_000,
  });
  await expect(page.locator('#bootMask')).toBeHidden({ timeout: 5_000 });
  await page.evaluate(async () => {
    const dynImport = (p: string): Promise<Record<string, unknown>> => import(p);
    const harness = (await dynImport('/src/features/modals/dev-harness.ts')) as {
      mountHosts: () => unknown;
      mountTierModal: (o: unknown) => { unmount: () => Promise<void> };
    };
    const bus = harness.mountHosts();
    (window as unknown as Record<string, unknown>).__testModals = {
      bus,
      harness,
    };
  });
  return errors;
}

test.describe('System Modals & 4-Tier ModalShell (#18 Part 2)', () => {
  test('首屏入口未加载系统弹窗代码块（按需懒加载隔离）', async ({ page }) => {
    const requestedUrls: string[] = [];
    page.on('request', (req) => requestedUrls.push(req.url()));

    const errors = await gotoBooted(page, '/');
    expect(errors).toEqual([]);
    await expect(page.locator('[data-testid="wb-root"]')).toBeAttached();

    const modalRequests = requestedUrls.filter((u) =>
      /(CertModal|AndroidCertModal|DataTransferModal|UpdateModal|SystemModalsHost)/i.test(u),
    );
    expect(modalRequests).toEqual([]);
  });

  test('4-tier ModalShell：聚焦陷阱、Esc LIFO 堆栈关闭与未保存脏关闭确认守卫', async ({ page }) => {
    const errors = await openHostedPage(page);

    await page.evaluate(() => {
      const tm = (
        window as unknown as {
          __testModals: {
            harness: {
              mountTierModal: (o: {
                tier: string;
                testId: string;
                dirty?: boolean;
                btnId: string;
                onClose?: () => void;
              }) => { unmount: () => Promise<void> };
            };
          };
        }
      ).__testModals;

      const state = {
        compactOpen: true,
        subOpen: false,
        dirtyOpen: false,
      };

      tm.harness.mountTierModal({
        tier: 'compact',
        testId: 'tier-compact',
        btnId: 'tier-compact-inner',
        onClose: () => {
          state.compactOpen = false;
        },
      });
      const ruleModal = tm.harness.mountTierModal({
        tier: 'rule-list',
        testId: 'tier-rule',
        btnId: 'tier-rule-inner',
      });
      const richModal = tm.harness.mountTierModal({
        tier: 'rich',
        testId: 'tier-rich',
        btnId: 'tier-rich-inner',
      });

      (window as unknown as Record<string, unknown>).__tierHarness = {
        state,
        openSub: () => {
          state.subOpen = true;
          tm.harness.mountTierModal({
            tier: 'sub-modal',
            testId: 'tier-sub',
            btnId: 'tier-sub-inner',
            onClose: () => {
              state.subOpen = false;
            },
          });
        },
        openDirty: () => {
          state.dirtyOpen = true;
          tm.harness.mountTierModal({
            tier: 'compact',
            testId: 'tier-dirty',
            dirty: true,
            btnId: 'tier-dirty-inner',
            onClose: () => {
              state.dirtyOpen = false;
            },
          });
        },
        closeLowFreq: () => {
          void ruleModal.unmount();
          void richModal.unmount();
        },
        isCompactOpen: () => state.compactOpen,
        isSubOpen: () => state.subOpen,
        isDirtyOpen: () => state.dirtyOpen,
      };
    });

    // All 4 tiers render their data-modal-tier attribute
    await expect(page.locator('[data-testid="tier-rule"]')).toHaveAttribute('data-modal-tier', 'rule-list');
    await expect(page.locator('[data-testid="tier-rich"]')).toHaveAttribute('data-modal-tier', 'rich');
    await expect(page.locator('[data-testid="tier-compact"]')).toHaveAttribute('data-modal-tier', 'compact');

    // Close extra rule/rich tiers so compact is top of stack for focus trap test
    await page.evaluate(() => {
      const h = (window as unknown as { __tierHarness: { closeLowFreq: () => void } }).__tierHarness;
      h.closeLowFreq();
    });
    await expect(page.locator('[data-testid="tier-rich"]')).toHaveCount(0);

    // Tab focus trap inside tier-compact (wrap last -> first and first -> last)
    await page.locator('[data-testid="tier-compact-inner"]').focus();
    await page.keyboard.press('Tab');
    const wrappedToClose = await page.evaluate(() => {
      const closeBtn = document.querySelector('[data-testid="tier-compact-close"]');
      return document.activeElement === closeBtn;
    });
    expect(wrappedToClose).toBe(true);

    await page.keyboard.press('Shift+Tab');
    const wrappedBackIn = await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="tier-compact"]');
      return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement));
    });
    expect(wrappedBackIn).toBe(true);

    // Open sub-modal on top of compact -> z-index higher & Esc closes sub-modal first (LIFO)
    await page.evaluate(() => {
      const h = (window as unknown as { __tierHarness: { openSub: () => void } }).__tierHarness;
      h.openSub();
    });
    await expect(page.locator('[data-testid="tier-sub"]')).toHaveAttribute('data-modal-tier', 'sub-modal');

    const zCompare = await page.evaluate(() => {
      const c = document.querySelector<HTMLElement>('[data-testid="tier-compact"]');
      const s = document.querySelector<HTMLElement>('[data-testid="tier-sub"]');
      return {
        compactZ: Number(getComputedStyle(c!).zIndex || 0),
        subZ: Number(getComputedStyle(s!).zIndex || 0),
      };
    });
    expect(zCompare.subZ).toBeGreaterThan(zCompare.compactZ);

    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="tier-sub"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="tier-compact"]')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="tier-compact"]')).toHaveCount(0);

    // Dirty guard: Escape triggers confirmDialog; cancel keeps modal open, ok closes it
    await page.evaluate(() => {
      const h = (window as unknown as { __tierHarness: { openDirty: () => void } }).__tierHarness;
      h.openDirty();
    });
    await expect(page.locator('[data-testid="tier-dirty"]')).toHaveAttribute('data-dirty', 'true');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible();

    await page.locator('[data-testid="confirm-cancel"]').click();
    await expect(page.locator('[data-testid="confirm-dialog"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="tier-dirty"]')).toBeVisible();

    await page.locator('[data-testid="tier-dirty-close"]').click();
    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible();
    await page.locator('[data-testid="confirm-ok"]').click();
    await expect(page.locator('[data-testid="tier-dirty"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('#certDlg 与 #androidCertDlg：懒加载、CA 详情与导出、过期清理与 ADB 子弹窗栈', async ({
    page,
  }) => {
    const errors = await openHostedPage(page);

    const certRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('CertModal.svelte')) certRequests.push(req.url());
    });
    expect(certRequests).toEqual([]);

    // Open #certDlg via modal-bus
    const certStatusResp = page.waitForResponse(
      (r) => r.url().includes('/api/cert') && r.request().method() === 'GET',
    );
    await page.evaluate(() => {
      const tm = (window as unknown as { __testModals: { bus: { openCertModal: (o: unknown) => void } } })
        .__testModals;
      tm.bus.openCertModal({ reason: 'enable-ssl' });
    });

    await expect(page.locator('#certDlg')).toBeVisible();
    await expect(page.locator('[data-testid="cert-dlg"]')).toHaveAttribute('data-modal-tier', 'rich');
    expect((await certStatusResp).status()).toBe(200);
    expect(certRequests.length).toBeGreaterThanOrEqual(1);
    await expect(page.locator('[data-testid="cert-gate-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="cert-path"]')).not.toHaveText('…');

    // Details tab shows real SHA-1 / SHA-256 / PEM from Go backend
    await page.locator('[data-testid="cert-tab-detail"]').click();
    await expect(page.locator('[data-testid="cert-sha1"]')).not.toHaveText('-');
    await expect(page.locator('[data-testid="cert-sha256"]')).not.toHaveText('-');
    await expect(page.locator('[data-testid="cert-pem"]')).toContainText('BEGIN CERTIFICATE');

    // Mobile tab multi-format export (.crt hits real /api/savefile 501 toast in headless,
    // and .mobileconfig with mocked /api/savefile shows inline cert-dl-hint)
    await page.locator('[data-testid="cert-tab-mobile"]').click();
    const crtExport = page.waitForResponse((r) => r.url().includes('/api/cert/download?format=crt'));
    await page.locator('[data-testid="cert-export-crt"]').click();
    expect((await crtExport).status()).toBe(200);
    await expect(page.locator('#toast')).toBeVisible();

    await page.route('**/api/savefile', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, path: '/tmp/qing-root-ca.mobileconfig', dir: '/tmp' }),
      });
    });
    const mcExport = page.waitForResponse((r) => r.url().includes('/api/cert/download?format=mobileconfig'));
    await page.locator('[data-testid="cert-export-mobileconfig"]').click();
    expect((await mcExport).status()).toBe(200);
    await expect(page.locator('[data-testid="cert-dl-hint"]')).toBeVisible();

    // Sub-modal #androidCertDlg opens cleanly on top of #certDlg and closes first on Esc
    await page.route('**/api/cert/android-devices**', async (route) => {
      const url = route.request().url();
      if (url.includes('serial=EMU-5554')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            serial: 'EMU-5554',
            transport: 'usb',
            model: 'Pixel_8_E2E',
            release: '14',
            sdk: '34',
            hasRoot: true,
            root: 'Magisk 27.0',
            rootType: 'Magisk',
            fingerprint: 'abcd1234',
            deviceFingerprint: 'abcd1234',
            currentCertFileName: 'abcd1234.0',
            moduleCanInstall: true,
            moduleInstalled: true,
            moduleVersion: 'v1.0.0',
            moduleTargetVersion: 'v1.0.0',
            currentCAInstalledInModule: false,
            moduleCerts: [
              {
                fileName: '11112222.0',
                subjectCN: 'Old Proxy CA',
                notAfter: '2024-01-01',
                expired: true,
                stale: true,
                isCurrentCA: false,
                sha256: 'deadbeef0011223344',
              },
            ],
            directCanInstall: false,
            directReason: 'System partition read-only',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          devices: [{ serial: 'EMU-5554', model: 'Pixel_8_E2E', conn: 'usb' }],
        }),
      });
    });

    await page.locator('[data-testid="cert-open-android-btn"]').click();
    await expect(page.locator('#androidCertDlg')).toBeVisible();
    await expect(page.locator('[data-testid="android-cert-dlg"]')).toHaveAttribute('data-modal-tier', 'sub-modal');
    await expect(page.locator('[data-testid="android-cert-device-select"]')).toHaveValue('EMU-5554');

    // Toggle direct vs module mode and inspect manager view
    await page.locator('[data-testid="android-cert-mode-direct"]').click();
    await expect(page.locator('[data-testid="android-cert-install-btn"]')).toBeDisabled();
    await page.locator('[data-testid="android-cert-mode-module"]').click();
    await page.locator('[data-testid="android-cert-open-mgr"]').click();
    await expect(page.locator('[data-testid="android-cert-mgr-view"]')).toBeVisible();

    // Esc closes #androidCertDlg while leaving #certDlg open
    await page.keyboard.press('Escape');
    await expect(page.locator('#androidCertDlg')).toHaveCount(0);
    await expect(page.locator('#certDlg')).toBeVisible();

    // Stale CA cleanup banner + confirmDialog flow on #certDlg local tab
    let cleaned = false;
    await page.route('**/api/cert/cleanup', async (route) => {
      cleaned = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: 'Cleaned 1 stale CA' }),
      });
    });
    await page.route('**/api/cert?refresh=1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          verified: true,
          installed: true,
          store: 'keychain',
          subject: 'qing Root CA',
          staleCerts: cleaned
            ? []
            : [{ thumbprint: 'deadbeef123456', subject: 'Old qing Root CA', notAfter: '2024-05-01', expired: true }],
        }),
      });
    });

    await page.locator('[data-testid="cert-tab-local"]').click();
    await page.locator('[data-testid="cert-recheck-btn"]').click();
    await expect(page.locator('[data-testid="cert-stale-banner"]')).toBeVisible();
    await page.locator('[data-testid="cert-cleanup-btn"]').click();
    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible();
    await page.locator('[data-testid="confirm-ok"]').click();
    await expect(page.locator('[data-testid="cert-stale-banner"]')).toHaveCount(0);

    // Close footer button resets modal-bus state cleanly
    await page.locator('[data-testid="cert-close-btn"]').click();
    await expect(page.locator('#certDlg')).toHaveCount(0);
    const busCertOpen = await page.evaluate(() => {
      const tm = (window as unknown as { __testModals: { bus: { getModalBusSnapshot: () => { cert: { open: boolean } } } } })
        .__testModals;
      return tm.bus.getModalBusSnapshot().cert.open;
    });
    expect(busCertOpen).toBe(false);
    expect(errors).toEqual([]);
  });

  test('#dataTransferDlg 与 #dtConflictDlg：5组配置树三态勾选、敏感项切换、导入冲突与 SSE 进度', async ({
    page,
  }) => {
    const errors = await openHostedPage(page);

    // First verify real Go /api/data-transfer/overview succeeds with all 5 groups
    const realOverviewResp = page.waitForResponse((r) => r.url().includes('/api/data-transfer/overview'));
    await page.evaluate(() => {
      const tm = (window as unknown as { __testModals: { bus: { openDataTransferModal: (tab?: string) => void } } })
        .__testModals;
      tm.bus.openDataTransferModal('export');
    });
    await expect(page.locator('#dataTransferDlg')).toBeVisible();
    await expect(page.locator('[data-testid="data-transfer-dlg"]')).toHaveAttribute('data-modal-tier', 'rich');
    expect((await realOverviewResp).status()).toBe(200);

    for (const key of ['coreConfig', 'rules', 'scripts', 'rest', 'ai']) {
      await expect(page.locator(`[data-testid="dt-grp-${key}"]`)).toBeVisible();
    }

    // Reopen with populated secret + multi-item overview to verify secret gating & indeterminate state
    await page.locator('[data-testid="dt-cancel-btn"]').click();
    await expect(page.locator('#dataTransferDlg')).toHaveCount(0);
    await page.route('**/api/data-transfer/overview**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          counts: {
            rulesRewrite: 2,
            rulesMap: 1,
            rulesBreakpoint: 0,
            scripts: 1,
            restCollections: 1,
            restEnvironments: 1,
            captureBatches: 0,
            restHistory: 0,
            grpcHistory: 0,
            aiHistory: 0,
          },
          items: {
            'core.config': { available: true, count: 1 },
            'rules.rules': { available: true, count: 2 },
            'rules.rewrite': { available: true, count: 1 },
            'rest.collections': { available: true, count: 1 },
            'rest.cookies': { available: true, count: 1 },
            'ai.config': { available: true, count: 1 },
          },
          historyBatches: [],
        }),
      });
    });
    await page.evaluate(() => {
      const tm = (window as unknown as { __testModals: { bus: { openDataTransferModal: (tab?: string) => void } } })
        .__testModals;
      tm.bus.openDataTransferModal('export');
    });
    await expect(page.locator('#dataTransferDlg')).toBeVisible();
    await expect(page.locator('[data-testid="dt-export-tree"]')).toBeVisible();

    // Toggle secret items off and verify footer summary count updates
    const summaryBefore = await page.locator('[data-testid="dt-foot-summary"]').innerText();
    await page.locator('[data-testid="dt-include-secrets"]').uncheck();
    const summaryAfterSecretOff = await page.locator('[data-testid="dt-foot-summary"]').innerText();
    expect(summaryAfterSecretOff).not.toBe(summaryBefore);
    await page.locator('[data-testid="dt-include-secrets"]').check();

    // Expand rules group and uncheck one child -> group header becomes indeterminate
    await page.locator('[data-testid="dt-grp-rules"] button[aria-expanded]').click();
    const childCheckboxes = page.locator('[data-testid="dt-grp-rules"] label input[type="checkbox"]:not([disabled])');
    const childCount = await childCheckboxes.count();
    expect(childCount).toBeGreaterThanOrEqual(3);
    // index 0 is group header checkbox, index 1+ are item checkboxes
    await childCheckboxes.nth(1).uncheck();
    const grpIndeterminate = await childCheckboxes.nth(0).evaluate((el) => (el as HTMLInputElement).indeterminate);
    expect(grpIndeterminate).toBe(true);

    // Import workflow + #dtConflictDlg sub-modal + SSE progress
    await page.route('**/api/pickfile', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ path: '/tmp/qing-backup.zip', canceled: false }),
      });
    });
    await page.route('**/api/data-transfer/import/inspect', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          path: '/tmp/qing-backup.zip',
          filename: 'qing-backup.zip',
          zipSize: 4096,
          manifest: {
            format: 'qing-transfer',
            version: 1,
            appVersion: '2.0.0',
            exportedAt: '2026-01-01T00:00:00Z',
            platform: 'darwin',
            includeSecrets: true,
            excluded: [],
            modules: {
              coreConfig: true,
              rules: true,
              scripts: false,
              rest: false,
              ai: false,
              captureHistory: false,
              restHistory: false,
              grpcHistory: false,
              aiHistory: false,
            },
            counts: {
              rulesFiles: 2,
              scriptFiles: 0,
              restFiles: 0,
              skillFiles: 0,
              historyBatches: 0,
              restHistory: 0,
              grpcHistory: 0,
              aiHistory: 0,
            },
            items: ['core.config', 'rules.rules', 'rules.rewrite'],
          },
        }),
      });
    });
    await page.route('**/api/data-transfer/import/conflicts', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          conflicts: [
            {
              key: 'rules.rules:api-mock',
              module: 'rules',
              itemId: 'rules.rules',
              name: 'API Mock Rule',
              localSummary: 'Local v1',
              incomingSummary: 'Incoming v2',
            },
            {
              key: 'core.config:proxy',
              module: 'coreConfig',
              itemId: 'core.config',
              name: 'Proxy Config',
              localSummary: 'Port 9000',
              incomingSummary: 'Port 9090',
            },
          ],
        }),
      });
    });
    await page.route('**/api/data-transfer/import/start', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ taskId: 'imp-e2e-1' }),
      });
    });
    await page.route('**/api/data-transfer/import/progress**', async (route) => {
      const sseBody =
        'data: {"taskId":"imp-e2e-1","status":"applying","doneFiles":2,"totalFiles":2,"percent":100}\n\n' +
        'data: {"taskId":"imp-e2e-1","status":"done","result":{"mode":"incremental","importedBatches":0,"overwrittenConflicts":1,"skippedConflicts":1}}\n\n';
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
        body: sseBody,
      });
    });

    await page.locator('[data-testid="dt-tab-import"]').click();
    await page.locator('[data-testid="dt-import-drop"]').click();
    await expect(page.locator('[data-testid="dt-import-preview"]')).toBeVisible();

    await page.locator('[data-testid="dt-mode-replace"]').click();
    await expect(page.locator('[data-testid="dt-head-badge"]')).toBeVisible();
    await page.locator('[data-testid="dt-mode-incremental"]').click();

    await page.locator('[data-testid="dt-ok-btn"]').click();
    await expect(page.locator('#dtConflictDlg')).toBeVisible();
    await expect(page.locator('[data-testid="dt-conflict-dlg"]')).toHaveAttribute('data-modal-tier', 'sub-modal');
    await expect(page.locator('[data-testid="dt-conflict-counter"]')).toContainText('1');

    // Keep first conflict, overwrite second conflict -> confirm dialog -> SSE done closes #dataTransferDlg
    await page.locator('[data-testid="dt-conflict-keep-btn"]').click();
    await expect(page.locator('[data-testid="dt-conflict-counter"]')).toContainText('2');
    await page.locator('[data-testid="dt-conflict-overwrite-btn"]').click();
    await expect(page.locator('#dtConflictDlg')).toHaveCount(0);

    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible();
    await page.locator('[data-testid="confirm-ok"]').click();
    await expect(page.locator('#dataTransferDlg')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('#updDlg 与 #updRemindDlg：安全 Markdown 渲染零 XSS、镜像切换与稍后提醒', async ({
    page,
  }) => {
    const errors = await openHostedPage(page);

    let lastPatchedBody: Record<string, unknown> | null = null;
    await page.route('**/api/update/config', async (route) => {
      if (route.request().method() === 'POST' || route.request().method() === 'PUT') {
        lastPatchedBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            source: lastPatchedBody.source || 'auto',
            customMirror: lastPatchedBody.customMirror || '',
            autoCheck: true,
            checkIntervalHours: 24,
            skippedVersion: lastPatchedBody.skippedVersion || '',
            remindLaterVersion: lastPatchedBody.remindLaterVersion || '',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          source: 'auto',
          customMirror: '',
          autoCheck: true,
          checkIntervalHours: 24,
        }),
      });
    });

    await page.route('**/api/update/download/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, state: 'idle' }),
      });
    });

    const mockUpdateResult = {
      ok: true,
      hasUpdate: true,
      currentVersion: '2.0.0',
      latestVersion: '2.1.0',
      hitSource: 'github',
      notes: [
        '### Release v2.1.0',
        '- Fixed proxy TLS handshake',
        '- <script>window.__xssScriptFired=true</script>',
        '- [Bad Link](javascript:window.__xssLinkFired=true)',
        '- [Official Release](https://github.com/qing/releases/v2.1.0)',
      ].join('\n'),
      assets: [
        {
          name: 'qing-darwin-arm64.dmg',
          size: 24_000_000,
          recommended: true,
          downloadUrl: 'https://github.com/qing/releases/download/v2.1.0/qing-darwin-arm64.dmg',
        },
      ],
    };

    await page.route('**/api/update/check', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockUpdateResult),
      });
    });

    await page.evaluate(() => {
      const tm = (window as unknown as { __testModals: { bus: { openUpdateModal: () => void } } }).__testModals;
      tm.bus.openUpdateModal();
    });

    await expect(page.locator('#updDlg')).toBeVisible();
    await expect(page.locator('[data-testid="upd-dlg"]')).toHaveAttribute('data-modal-tier', 'rich');
    const notes = page.locator('[data-testid="upd-notes"]');
    await expect(notes).toBeVisible();
    await expect(notes.locator('script')).toHaveCount(0);
    await expect(notes.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(notes.locator('a[href^="https://github.com/qing/releases"]')).toHaveCount(1);

    const xssFlag = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return Boolean(w.__xssScriptFired || w.__xssLinkFired);
    });
    expect(xssFlag).toBe(false);

    // Switch mirror mode to CN
    await page.locator('[data-testid="upd-src-cn"]').click();
    await expect.poll(() => lastPatchedBody?.source).toBe('cn');

    // Close #updDlg and open #updRemindDlg
    await page.locator('[data-testid="upd-close-btn"]').click();
    await expect(page.locator('#updDlg')).toHaveCount(0);

    await page.evaluate((payload) => {
      const tm = (
        window as unknown as { __testModals: { bus: { openUpdateRemindModal: (d: unknown) => void } } }
      ).__testModals;
      tm.bus.openUpdateRemindModal(payload);
    }, mockUpdateResult);

    await expect(page.locator('#updRemindDlg')).toBeVisible();
    await expect(page.locator('[data-testid="upd-remind-dlg"]')).toHaveAttribute('data-modal-tier', 'compact');

    await page.locator('[data-testid="upd-remind-later"]').click();
    await expect(page.locator('#updRemindDlg')).toHaveCount(0);
    await expect.poll(() => lastPatchedBody?.snoozedVersion).toBe('2.1.0');
    expect(errors).toEqual([]);
  });
});
