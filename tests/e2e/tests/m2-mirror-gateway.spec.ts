// M2 Issue #8: Mirror CRUD (no #itcTabs, independent target/filter errors,
// Cert CN read-only locked to preserve), Gateway CRUD (L7/L4 matrix, showInList
// only on block/blockIn, mutex folder, #gwTargetPickDlg on app prefill),
// tool right-click cascading menu, and fake-shell popouts.
// Zero CSS class selectors (strict qing/e2e-no-class-selector).
import * as path from 'node:path';
import { test, expect } from '@playwright/test';
import { fakeShellCalls, installFakeShell } from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { apiBase, gotoBooted } from '../helpers/uisrv';

const SHOT_DIR = '/Users/wkk/.gemini/antigravity/brain/b85b353a-025d-4221-ac2d-0d9f90901951';

async function getInterceptors(base: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}/api/interceptors`, { cache: 'no-store' });
  expect(res.ok).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

async function putInterceptors(base: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base}/api/interceptors`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.ok, `PUT /api/interceptors -> ${res.status} ${await res.clone().text()}`).toBeTruthy();
}

async function getGateway(base: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}/api/gateway`, { cache: 'no-store' });
  expect(res.ok).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

async function putGateway(base: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base}/api/gateway`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.ok, `PUT /api/gateway -> ${res.status} ${await res.clone().text()}`).toBeTruthy();
}

test.describe('M2 Mirror & Gateway (#8)', () => {
  test('Mirror CRUD、无 #itcTabs、独立 target/filter 错误槽与 Cert CN 锁定 preserve', async ({
    page,
  }) => {
    const base = apiBase();
    const orig = await getInterceptors(base);
    try {
      const nonMirror = Array.isArray(orig.rules)
        ? (orig.rules as Array<Record<string, unknown>>).filter((r) => r.kind && r.kind !== 'mirror')
        : [];
      await putInterceptors(base, {
        config: {
          mirrorEnabled: true,
          mirrorFolders: [],
        },
        rules: nonMirror,
      });

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      await page.getByTestId('wb-tool-mirror').click();
      await expect(page.getByTestId('mirror-list-modal')).toBeVisible();
      await expect(page.locator('#itcTabs')).toHaveCount(0);

      // Open editor for new mirror rule
      await page.getByTestId('mirror-new-btn').click();
      await expect(page.locator('#itcDlg')).toBeVisible();
      await expect(page.locator('#itcTabs')).toHaveCount(0);

      // Cert CN is read-only locked to preserve
      const certCn = page.getByTestId('mirror-cert-cn-locked');
      await expect(certCn).toBeVisible();
      await expect(certCn).toContainText(/preserve|保持|原/i);

      // Independent target URL error slot vs filter error slot
      await page.getByTestId('mirror-name-input').fill('E2E Mirror');
      const invalidFilterExpr = '~d (';
      const validFilterExpr = '~d api.example.test';
      const validTargetUrl = 'https://staging.example.test';
      await page.getByTestId('mirror-filter-field').locator('input').fill(invalidFilterExpr);
      await page.getByTestId('mirror-target-input').fill('not-a-valid-url');
      // Wait for debounced /api/filter/validate to populate filter error
      await expect(page.locator('#itcDlgFilterErr')).not.toHaveText('', { timeout: 5_000 });
      await page.getByTestId('mirror-save-btn').click();
      await expect(page.locator('#itcDlgTargetErr')).toBeVisible();
      await expect(page.locator('#itcDlgTargetErr')).not.toHaveText('');
      await expect(page.locator('#itcDlgFilterErr')).toBeVisible();
      await expect(page.locator('#itcDlgFilterErr')).not.toHaveText('');

      // Fix both and save
      await page.getByTestId('mirror-filter-field').locator('input').fill(validFilterExpr);
      await page.getByTestId('mirror-target-input').fill(validTargetUrl);
      await expect(page.getByTestId('mirror-filter-field-status')).not.toContainText(/错|error|invalid|未闭合/i, {
        timeout: 5_000,
      });
      await page.getByTestId('mirror-save-btn').click();
      await expect(page.locator('#itcDlg')).toHaveCount(0);

      // Verify saved rule appears in list
      await expect(page.getByTestId('mirror-table')).toContainText('E2E Mirror');
      const after = await getInterceptors(base);
      const mirrorRules = ((after.rules as Array<Record<string, unknown>>) || []).filter(
        (r) => !r.kind || r.kind === 'mirror',
      );
      expect(mirrorRules.length).toBe(1);
    } finally {
      await putInterceptors(base, orig);
    }
  });

  test('Gateway CRUD、L7/L4 矩阵、showInList 条件显示、互斥文件夹与 #gwTargetPickDlg', async ({
    page,
  }, testInfo) => {
    const base = apiBase();
    const orig = await getGateway(base);
    try {
      await putGateway(base, {
        enabled: true,
        folders: ['EnvMutex'],
        mutexFolders: ['EnvMutex'],
        gateways: [
          {
            id: 'gw-bypass-1',
            name: 'App Bypass A',
            enabled: true,
            layer: 'l7',
            action: 'bypass',
            ruleType: 'app',
            rules: [{ enabled: true, value: 'com.existing.a' }],
            folder: 'EnvMutex',
          },
          {
            id: 'gw-bypass-2',
            name: 'App Bypass B',
            enabled: false,
            layer: 'l7',
            action: 'bypass',
            ruleType: 'app',
            rules: [{ enabled: true, value: 'com.existing.b' }],
            folder: 'EnvMutex',
          },
        ],
      });

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      await page.getByTestId('wb-tool-gateway').click();
      await expect(page.getByTestId('gateway-list-modal')).toBeVisible();

      // Mutex folder: enabling gw-bypass-2 disables gw-bypass-1
      const chk1 = page.getByTestId('gateway-rule-gw-bypass-1').locator('input[type="checkbox"]');
      const chk2 = page.getByTestId('gateway-rule-gw-bypass-2').locator('input[type="checkbox"]');
      await expect(chk1).toBeChecked();
      await chk2.check();
      await expect(chk2).toBeChecked();
      await expect(chk1).not.toBeChecked();

      // Create dialog: verify L7/L4 action/ruleType matrix and showInList visibility
      await page.getByTestId('gateway-new-btn').click();
      await expect(page.locator('#gwDlg')).toBeVisible();
      await page.getByTestId('gw-name-input').fill('E2E Block Rule');

      // On L7, action 'block' and 'blockIn' show showInList; 'bypass' hides showInList
      await page.getByTestId('gw-layer-l7').click();
      await page.getByTestId('gw-action-block').click();
      await expect(page.getByTestId('gw-show-in-list-row')).toBeVisible();
      await page.getByTestId('gw-action-blockIn').click();
      await expect(page.getByTestId('gw-show-in-list-row')).toBeVisible();
      await page.getByTestId('gw-action-bypass').click();
      await expect(page.getByTestId('gw-show-in-list-row')).toHaveCount(0);

      // On L4, action/ruleType matrix narrows (blockIn absent, block still shows showInList)
      await page.getByTestId('gw-layer-l4').click();
      await expect(page.getByTestId('gw-rt-seg')).toBeVisible();
      await expect(page.getByTestId('gw-action-blockIn')).toHaveCount(0);
      await page.getByTestId('gw-action-block').click();
      await expect(page.getByTestId('gw-show-in-list-row')).toBeVisible();

      if (testInfo.project.name === 'chromium') {
        await page.screenshot({ path: path.join(SHOT_DIR, 'm2-mirror-gateway.png') });
      }

      // Switch back to L7 block and save
      await page.getByTestId('gw-layer-l7').click();
      await page.getByTestId('gw-action-block').click();
      const blockedPattern = '*.blocked.test';
      const matcherInput = page.getByTestId('gw-matchers-row-0').locator('input[type="text"]');
      if ((await matcherInput.count()) === 0) {
        await page.getByTestId('gw-matchers-add').click();
      }
      await page.getByTestId('gw-matchers-row-0').locator('input[type="text"]').fill(blockedPattern);
      await page.getByTestId('gw-save-btn').click();
      await expect(page.locator('#gwDlg')).toHaveCount(0);
      await expect(page.getByTestId('gateway-table')).toContainText('E2E Block Rule');

      // Trigger #gwTargetPickDlg with >= 2 existing app+bypass rules via qing.prefill
      await page.evaluate(() => {
        const payload = JSON.stringify({
          kind: 'gateway',
          reuseExisting: true,
          action: 'bypass',
          ruleType: 'app',
          values: ['com.new.target'],
          ts: Date.now(),
        });
        localStorage.setItem('qing.prefill', payload);
        window.dispatchEvent(new StorageEvent('storage', { key: 'qing.prefill', newValue: payload }));
      });
      await expect(page.locator('#gwTargetPickDlg')).toBeVisible({ timeout: 7_000 });
      await expect(page.getByTestId('gw-target-pick-item-gw-bypass-1')).toBeVisible();
      await expect(page.getByTestId('gw-target-pick-item-gw-bypass-2')).toBeVisible();
      await page.locator('#gwTargetPickCancel').click();
      await expect(page.locator('#gwTargetPickDlg')).toHaveCount(0);
    } finally {
      await putGateway(base, orig);
    }
  });

  test('工具右键级联菜单与 fake-shell 弹出窗（openMirrorWindow / openGatewayWindow）', async ({
    page,
  }) => {
    skipIfExternal();
    const base = apiBase();
    const origInt = await getInterceptors(base);
    const origGw = await getGateway(base);
    try {
      await putInterceptors(base, {
        config: {
          mirrorEnabled: true,
          mirrorFolders: ['MirFolder'],
        },
        rules: [
          {
            id: 'mr-ctx-1',
            kind: 'mirror',
            name: 'Ctx Mirror',
            enabled: true,
            folder: 'MirFolder',
            filter: '~d ctx.test',
            target: 'https://target.test',
          },
        ],
      });
      await installFakeShell(page, { preset: 'windows' });
      await gotoBooted(page, '/');

      // Right-click mirror tool -> cascading folder menu visible
      await page.getByTestId('wb-tool-mirror').click({ button: 'right' });
      const ctxMenu = page.getByTestId('context-menu');
      await expect(ctxMenu).toBeVisible();
      await expect(page.getByTestId('wb-qm-mirror-master')).toBeVisible();
      await expect(ctxMenu).toContainText('MirFolder');
      await page.keyboard.press('Escape');

      // Popout Mirror & Gateway windows
      await page.getByTestId('wb-tool-mirror').click();
      await page.getByTestId('mirror-list-modal-popout').click();
      await page.getByTestId('mirror-list-modal-close').click();

      await page.getByTestId('wb-tool-gateway').click();
      await page.getByTestId('gateway-list-modal-popout').click();

      const names = (await fakeShellCalls(page)).map((c) => c.name);
      expect(names).toContain('openMirrorWindow');
      expect(names).toContain('openGatewayWindow');
    } finally {
      await putInterceptors(base, origInt);
      await putGateway(base, origGw);
    }
  });
});
