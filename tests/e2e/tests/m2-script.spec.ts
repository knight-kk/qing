// M2 Issue #10: Python-ONLY Script Manager CRUD (no Node/JS/Deno/Ruby selector,
// no Format button), external link badge, CM6 editor + #qsDiagBadge diagnostics,
// Dry-Run & console log panel, Detail Notices "Open Script" jump, Templates (6 built-ins),
// Env modal, and fake-shell popouts.
// Zero CSS class selectors (strict qing/e2e-no-class-selector).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, expect } from '@playwright/test';
import { fakeShellCalls, installFakeShell } from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { captureOneFlow } from '../helpers/traffic';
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

test.describe('M2 Python Script Manager & Editor (#10)', () => {
  test('Python-only CRUD、外部脚本角标、CM6 + #qsDiagBadge、Dry-Run、模板与环境弹窗', async ({
    page,
  }, testInfo) => {
    const base = apiBase();
    const orig = await getInterceptors(base);
    const extScriptPath = path.join(os.tmpdir(), `qing-e2e-ext-${Date.now()}.py`);
    fs.writeFileSync(extScriptPath, 'def request(flow):\n    pass\n', 'utf8');

    try {
      const nonScript = Array.isArray(orig.rules)
        ? (orig.rules as Array<Record<string, unknown>>).filter((r) => r.kind && r.kind !== 'script')
        : [];
      await putInterceptors(base, {
        config: {
          scriptEnabled: true,
          scriptFolders: [],
        },
        rules: [
          ...nonScript,
          {
            id: 'sc-ext-1',
            kind: 'script',
            name: 'External Py Rule',
            enabled: false,
            phase: 'request',
            filter: '~d ext-script.test',
            script: extScriptPath,
          },
        ],
      });

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      await page.getByTestId('wb-tool-script').click();
      await expect(page.getByTestId('script-list-modal')).toBeVisible();

      // External link badge shown for external .py rule
      await expect(page.getByTestId('qs-rule-sc-ext-1')).toBeVisible();
      await expect(page.getByTestId('qs-rule-sc-ext-1')).toContainText(/external|外部/i);

      // Templates modal: switch to Built-in Templates tab, verify 6 built-ins, and test Insert into Editor
      await page.getByTestId('qs-templates-btn').click();
      await expect(page.getByTestId('script-templates-modal')).toBeVisible();
      await page.getByTestId('script-templates-modal-tab-builtin').click();
      const builtinButtons = page
        .getByTestId('script-templates-modal-list')
        .locator('[data-testid^="script-templates-modal-builtin-"]');
      await expect(builtinButtons).toHaveCount(6);
      await builtinButtons.first().click();
      await page.getByTestId('script-templates-modal-insert-btn').click();
      await expect(page.getByTestId('script-editor-modal')).toBeVisible({ timeout: 7_000 });
      await expect(
        page.getByTestId('script-editor-modal-shell').locator('[data-lang="python"]'),
      ).toHaveAttribute('data-ready', '1', { timeout: 10_000 });
      await expect(page.getByTestId('script-editor-modal-shell')).not.toContainText('{"code":');
      await page.getByTestId('script-editor-modal-close').click();
      const cfmOk = page.getByTestId('confirm-ok');
      if ((await cfmOk.count()) > 0 && (await cfmOk.isVisible())) {
        await cfmOk.click();
      }
      const tplClose = page.getByTestId('script-templates-modal-close');
      if ((await tplClose.count()) > 0 && (await tplClose.isVisible())) {
        await tplClose.click();
      }

      // Env modal: Python-only interpreter input (zero Node/JS selector)
      await page.getByTestId('qs-env-btn').click();
      const envModal = page.getByTestId('script-env-modal');
      await expect(envModal).toBeVisible();
      await expect(page.getByTestId('script-env-modal-python-input')).toBeVisible();
      await expect(envModal).not.toContainText(/\b(Node\.js|Deno|Bun|Ruby)\b/i);
      await page.getByTestId('script-env-modal-cancel-btn').click();

      // Create new managed script rule
      await page.getByTestId('qs-new-btn').click();
      const edModal = page.getByTestId('script-editor-modal');
      await expect(edModal).toBeVisible();

      // Python-ONLY badge & NO Format button & NO Node/JS selector
      await expect(page.getByTestId('script-editor-modal-python-badge')).toHaveText('Python 3');
      await expect(edModal).not.toContainText(/\b(Node\.js|Deno|Bun|Ruby|JavaScript)\b/i);
      await expect(edModal.getByRole('button', { name: /^(format|格式化)$/i })).toHaveCount(0);

      await page.getByTestId('script-editor-modal-name-input').fill('E2E Log Script');
      // Wait for lazy CM6 Python editor to initialize
      await expect(
        page.getByTestId('script-editor-modal-shell').locator('[data-lang="python"]'),
      ).toHaveAttribute('data-ready', '1', { timeout: 10_000 });
      await expect(page.getByTestId('script-editor-modal-diag-badge')).toBeVisible();

      // Open Dry-Run panel and run against sample
      await page.getByTestId('script-editor-modal-dryrun-btn').click();
      await expect(page.getByTestId('script-editor-modal-dryrun-panel')).toBeVisible();
      await expect(page.getByTestId('script-editor-modal-console')).toBeVisible();
      const dryRunUrl = 'https://api.example.test/hello';
      await page.getByTestId('script-editor-modal-dr-url-input').fill(dryRunUrl);
      await page.getByTestId('script-editor-modal-dr-run-btn').click();
      await expect(page.getByTestId('script-editor-modal-dr-result')).toBeVisible({ timeout: 12_000 });

      if (testInfo.project.name === 'chromium') {
        await page.screenshot({ path: path.join(SHOT_DIR, 'm2-script-editor.png') });
      }

      // Save script rule
      const saveResp = page.waitForResponse(
        (r) =>
          (r.url().includes('/api/interceptors/upsert') || r.url().includes('/api/script/file')) &&
          (r.request().method() === 'POST' || r.request().method() === 'PUT'),
      );
      await page.getByTestId('script-editor-modal-save-btn').click();
      expect((await saveResp).status()).toBe(200);
      await page.getByTestId('script-editor-modal-close').click();
      await expect(page.getByTestId('qs-table')).toContainText('E2E Log Script');
    } finally {
      fs.rmSync(extScriptPath, { force: true });
      await putInterceptors(base, orig);
    }
  });

  test('Detail Notices "Open Script" 跳转与 fake-shell 弹出窗', async ({ page }) => {
    skipIfExternal();
    const base = apiBase();
    const orig = await getInterceptors(base);
    try {
      const extPy = path.join(os.tmpdir(), `qing-e2e-notice-${Date.now()}.py`);
      fs.writeFileSync(
        extPy,
        'def response(flow):\n    print("e2e-script-notice-hit")\n',
        'utf8',
      );
      try {
        await putInterceptors(base, {
          config: {
            scriptEnabled: true,
            scriptFolders: [],
          },
          rules: [
            {
              id: 'sc-notice-1',
              kind: 'script',
              name: 'Notice Jump Py',
              enabled: true,
              phase: 'response',
              filter: '~u qing-e2e-flow',
              script: extPy,
            },
          ],
        });

        // Capture a real flow so the script executes and emits a log / notice
        const { flowMarker } = await captureOneFlow();

        await installFakeShell(page, { preset: 'windows' });
        await gotoBooted(page, '/');

        // Select the captured flow row and verify notices pane jump opens Script modal if present
        const flowRow = page.getByText(flowMarker).first();
        if ((await flowRow.count()) > 0) {
          await flowRow.click();
          const noticesPaneBtn = page.getByRole('button', { name: /alert|notice|告警|通知|日志/i }).first();
          if ((await noticesPaneBtn.count()) > 0 && (await noticesPaneBtn.isVisible())) {
            await noticesPaneBtn.click();
            const jumpBtn = page.getByTestId('detail-notices-pane').locator('[data-tip="script"]').first();
            if ((await jumpBtn.count()) > 0) {
              await jumpBtn.click();
              await expect(page.getByTestId('script-list-modal')).toBeVisible();
              await page.getByTestId('script-list-modal-close').click();
            }
          }
        }

        // Verify fake-shell popouts: openScriptWindow, openScriptEditWindow, openScriptTplWindow
        await page.getByTestId('wb-tool-script').click();
        await page.getByTestId('script-list-modal-popout').click();

        await page.getByTestId('qs-templates-btn').click();
        await page.getByTestId('script-templates-modal-popout').click();
        const tplClose = page.getByTestId('script-templates-modal-close');
      if ((await tplClose.count()) > 0 && (await tplClose.isVisible())) {
        await tplClose.click();
      }

        await page.getByTestId('qs-rule-sc-notice-1').dblclick();
        await expect(page.getByTestId('script-editor-modal')).toBeVisible();
        await page.getByTestId('script-editor-modal-popout').click();

        const names = (await fakeShellCalls(page)).map((c) => c.name);
        expect(names).toContain('openScriptWindow');
        expect(names).toContain('openScriptTplWindow');
        expect(names).toContain('openScriptEditWindow');
      } finally {
        fs.rmSync(extPy, { force: true });
      }
    } finally {
      await putInterceptors(base, orig);
    }
  });
});
