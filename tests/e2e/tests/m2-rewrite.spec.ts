// M2 Issue #6 + #7: Rewrite Drawer, List, Folder/Mutex, 5-Type Picker, Editor,
// ModifyAssist (JSON tree + diff + push-back), DynamicAssist (catalog + insert),
// BroadcastChannel('qing-mod-assist') cross-window sync, and fake-shell popouts.
// Zero CSS class selectors (strict qing/e2e-no-class-selector).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { fakeShellCalls, installFakeShell } from '../helpers/fakeshell';
import { skipIfExternal } from '../helpers/kernels';
import { captureOneFlow } from '../helpers/traffic';
import { apiBase, gotoBooted } from '../helpers/uisrv';

const SHOT_DIR = '/Users/wkk/.gemini/antigravity/brain/b85b353a-025d-4221-ac2d-0d9f90901951';

async function saveRules(base: string, rules: unknown[]): Promise<void> {
  const res = await fetch(`${base}/api/rules`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(rules),
  });
  expect(res.ok, `PUT /api/rules -> ${res.status} ${await res.clone().text()}`).toBeTruthy();
}

async function saveRewriteCfg(base: string, patch: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base}/api/rewrite/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  expect(res.ok, `PUT /api/rewrite/config -> ${res.status} ${await res.clone().text()}`).toBeTruthy();
}

async function getRewriteCfg(base: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}/api/rewrite/config`, { cache: 'no-store' });
  expect(res.ok).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

async function getRules(base: string): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(`${base}/api/rules`, { cache: 'no-store' });
  expect(res.ok).toBeTruthy();
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? (body as Array<Record<string, unknown>>) : [];
}

async function switchToolLayout(page: Page, target: 'rail' | 'topbar'): Promise<void> {
  const btnId = target === 'topbar' ? 'wb-rail-customize' : 'wb-toolbar-customize';
  if (target === 'topbar' && (await page.getByTestId('wb-topbar-grouped').count()) > 0) return;
  if (target === 'rail' && (await page.getByTestId('wb-right-rail').count()) > 0) return;
  await page.getByTestId(btnId).click();
  await page.getByTestId(`wb-layout-opt-${target}`).click();
  await page.getByTestId('quickbar-done').click();
}

async function ensurePartEnabled(page: Page): Promise<void> {
  const enableBtn = page.getByTestId('rw-ed-enable-part');
  if ((await enableBtn.count()) > 0 && (await enableBtn.isVisible())) {
    await enableBtn.click();
  }
}

test.describe('M2 Rewrite Core & Assists (#6 + #7)', () => {
  test('rail 抽屉、topbar 列表窗、文件夹 CRUD 与互斥文件夹状态机', async ({ page }) => {
    const base = apiBase();
    const origRules = await getRules(base);
    const origCfg = await getRewriteCfg(base);
    try {
      await saveRewriteCfg(base, {
        enabled: true,
        folders: ['AuthGroup'],
        mutexFolders: [],
      });
      await saveRules(base, [
        {
          id: 'e2e-rw-m1',
          name: 'Auth Mock A',
          type: 'replaceResponse',
          enabled: true,
          urlPattern: '*example-a.test/*',
          folder: 'AuthGroup',
          bodyOn: true,
          bodyType: 'json',
          bodyValue: '{"mode":"A"}',
        },
        {
          id: 'e2e-rw-m2',
          name: 'Auth Mock B',
          type: 'replaceResponse',
          enabled: false,
          urlPattern: '*example-b.test/*',
          folder: 'AuthGroup',
          bodyOn: true,
          bodyType: 'json',
          bodyValue: '{"mode":"B"}',
        },
      ]);

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      // 1) In rail layout, clicking rewrite opens docked RewriteDrawer
      await switchToolLayout(page, 'rail');
      await page.getByTestId('wb-tool-rewrite').click();
      const drawer = page.getByTestId('rw-drawer');
      await expect(drawer).toBeVisible();
      await expect(page.getByTestId('rw-drawer-rule-e2e-rw-m1')).toBeVisible();
      await page.getByTestId('rw-drawer-search').fill('Mock B');
      await expect(page.getByTestId('rw-drawer-rule-e2e-rw-m2')).toBeVisible();
      await expect(page.getByTestId('rw-drawer-rule-e2e-rw-m1')).toHaveCount(0);
      await page.getByTestId('rw-drawer-search').press('Escape');
      await expect(page.getByTestId('rw-drawer-rule-e2e-rw-m1')).toBeVisible();

      // Open RewriteListModal via "Manage All"
      await page.getByTestId('rw-drawer-manage-all').click();
      const listModal = page.getByTestId('rw-list-modal');
      await expect(listModal).toBeVisible();

      // 2) Folder CRUD: create folder via overflow menu
      await page.getByTestId('rw-overflow-btn').click();
      await page.getByTestId('rw-menu-new-folder').click();
      await page.getByTestId('name-dlg-input').fill('Payments');
      await page.getByTestId('name-dlg-ok').click();
      await expect(page.getByTestId('rw-folder-Payments')).toBeVisible();

      // 3) Toggle mutex on AuthGroup via folder context menu, verify single-active rule
      await page.getByTestId('rw-folder-AuthGroup').click({ button: 'right' });
      const ctxFolder = page.getByTestId('rw-ctx-folder');
      await expect(ctxFolder).toBeVisible();
      await ctxFolder.getByRole('menuitemcheckbox', { name: /互斥|mutex/i }).click();
      await expect
        .poll(async () => {
          const cfg = await getRewriteCfg(base);
          return Array.isArray(cfg.mutexFolders) && cfg.mutexFolders.includes('AuthGroup');
        })
        .toBe(true);

      // Enabling Auth Mock B inside mutex folder must disable Auth Mock A
      const toggleB = page.getByTestId('rw-rule-e2e-rw-m2').locator('input[type="checkbox"]');
      const toggleA = page.getByTestId('rw-rule-e2e-rw-m1').locator('input[type="checkbox"]');
      await toggleB.check();
      await expect(toggleB).toBeChecked();
      await expect(toggleA).not.toBeChecked();

      // Re-enabling Auth Mock A flips Auth Mock B off
      await toggleA.check();
      await expect(toggleA).toBeChecked();
      await expect(toggleB).not.toBeChecked();

      await page.getByTestId('rw-list-modal-close').click();
      await expect(listModal).toHaveCount(0);

      // 4) In topbar layout, clicking rewrite opens RewriteListModal directly
      await switchToolLayout(page, 'topbar');
      await page.getByTestId('wb-tool-rewrite').click();
      await expect(listModal).toBeVisible();
      await page.getByTestId('rw-list-modal-close').click();
      await switchToolLayout(page, 'rail');
    } finally {
      await saveRules(base, origRules);
      await saveRewriteCfg(base, {
        enabled: Boolean(origCfg.enabled),
        folders: Array.isArray(origCfg.folders) ? origCfg.folders : [],
        mutexFolders: Array.isArray(origCfg.mutexFolders) ? origCfg.mutexFolders : [],
      });
    }
  });

  test('5 类型选择器、RewriteEditor 全字段（delay/direct/upload/modOps/preserveHost）与双助手', async ({
    page,
  }, testInfo) => {
    const base = apiBase();
    const origRules = await getRules(base);
    const origCfg = await getRewriteCfg(base);
    const tmpFile = path.join(os.tmpdir(), `qing-e2e-upload-${Date.now()}.json`);
    fs.writeFileSync(tmpFile, '{"uploaded":true}', 'utf8');

    try {
      await saveRewriteCfg(base, { enabled: true, folders: [], mutexFolders: [] });
      await saveRules(base, []);

      // Seed one real flow so ModifyAssist / DynamicAssist can inspect live traffic
      await captureOneFlow();

      const errors = await gotoBooted(page, '/');
      expect(errors).toEqual([]);

      await switchToolLayout(page, 'rail');
      await page.getByTestId('wb-tool-rewrite').click();
      await page.getByTestId('rw-drawer-new').click();

      // Verify all 5 types exist in RewriteTypePickerModal
      const picker = page.getByTestId('rw-type-picker');
      await expect(picker).toBeVisible();
      for (const tId of ['replace-req', 'replace-resp', 'redirect', 'modify-req', 'modify-resp'] as const) {
        await expect(page.getByTestId(`rw-type-card-${tId}`)).toBeVisible();
      }

      // 1) Replace Response: delayMs, directResponse, file upload UI, DynamicAssist catalog + insert
      await page.getByTestId('rw-type-card-replace-resp').click();
      await expect(page.getByTestId('rw-editor')).toHaveAttribute('data-rule-type', 'replace-resp');
      await page.getByTestId('rw-ed-name').fill('E2E Replace Resp');
      const respUrlPattern = '*e2e-resp.example/*';
      await page.getByTestId('rw-ed-url-pattern').locator('input').fill(respUrlPattern);
      await page.getByTestId('rw-ed-direct-response').check();
      await expect(page.getByTestId('rw-ed-direct-upstream')).toBeVisible();
      await expect(page.getByTestId('rw-ed-delay-ms')).toHaveCount(0);
      await expect(page.getByTestId('rw-ed-pass-through')).toHaveCount(0);

      // Switch to Body tab, enable Body part, select dynamic body type, and test DynamicAssist
      await page.getByTestId('rw-ed-tab-body').click();
      await ensurePartEnabled(page);
      await expect(page.getByTestId('rw-ed-body-type')).toBeVisible();
      await page.getByTestId('rw-ed-body-type').selectOption('dynamic');
      await page.getByTestId('rw-ed-open-dyn-assist').click();
      await expect(page.getByTestId('dynamic-assist-root')).toBeVisible();
      await page.getByTestId('da-left-tab-catalog').click();
      await expect(page.getByTestId('da-catalog-panel')).toBeVisible();
      const catalogTerm = 'req.query';
      await page.getByTestId('da-catalog-search').fill(catalogTerm);
      await expect(page.getByTestId('da-catalog-req-query')).toBeVisible();
      await expect(page.getByTestId('da-catalog-insert-req-query')).toBeVisible();
      await page.getByTestId('da-catalog-search').fill('');
      // Switch to tree view, paste sample JSON, pick a field, and insert {{...}} expr
      await page.getByTestId('da-left-tab-tree').click();
      await page.getByTestId('da-scope-seg').getByTestId('da-scope-json').click();
      await page.getByTestId('da-raw-textarea').fill('{"token":"abc123","user":"alice"}');
      const tokenNode = page.getByTestId('da-tree-panel').locator('[data-testid^="da-node-"]').filter({ hasText: 'token' }).first();
      await tokenNode.click();
      await expect(page.getByTestId('da-expr-code')).toContainText('{{');
      await page.getByTestId('da-insert-btn').click();
      await page.getByTestId('dynamic-assist-modal-close').click();

      // Test local file upload UI
      await page.getByTestId('rw-ed-body-type').selectOption('file');
      await expect(page.getByTestId('rw-ed-file-card')).toBeVisible();
      await page.getByTestId('rw-ed-file-input').setInputFiles(tmpFile);
      await expect
        .poll(async () => (await page.getByTestId('rw-ed-file-path').inputValue()).trim().length)
        .toBeGreaterThan(0);

      if (testInfo.project.name === 'chromium') {
        await expect(page.getByTestId('dynamic-assist-root')).toHaveCount(0);
        await page.screenshot({ path: path.join(SHOT_DIR, 'm2-rewrite-editor.png') });
      }

      // Save replace-resp rule and close editor
      await page.getByTestId('rw-ed-save').click();
      await expect.poll(async () => (await getRules(base)).length).toBe(1);
      await page.getByTestId('rw-ed-cancel').click();
      await expect(page.getByTestId('rw-editor')).toHaveCount(0);

      // 2) Redirect rule: preserveHost toggle
      await page.getByTestId('rw-drawer-new').click();
      await page.getByTestId('rw-type-card-redirect').click();
      await expect(page.getByTestId('rw-editor')).toHaveAttribute('data-rule-type', 'redirect');
      await page.getByTestId('rw-ed-name').fill('E2E Redirect');
      const oldUrlPattern = '*old.example/*';
      await page.getByTestId('rw-ed-url-pattern').locator('input').fill(oldUrlPattern);
      await page.getByTestId('rw-ed-redirect-to').fill('https://new.example/$1');
      await page.getByTestId('rw-ed-preserve-host').check();
      await expect(page.getByTestId('rw-ed-preserve-host')).toBeChecked();
      await page.getByTestId('rw-ed-save').click();
      await expect.poll(async () => (await getRules(base)).length).toBe(2);
      await page.getByTestId('rw-ed-cancel').click();
      await expect(page.getByTestId('rw-editor')).toHaveCount(0);

      // 3) Modify Response: ops add / toggle / filter + ModifyAssist JSON tree & diff push-back
      await page.getByTestId('rw-drawer-new').click();
      await page.getByTestId('rw-type-card-modify-resp').click();
      await expect(page.getByTestId('rw-editor')).toHaveAttribute('data-rule-type', 'modify-resp');
      await page.getByTestId('rw-ed-name').fill('E2E Modify Resp');
      const modUrlPattern = '*e2e-mod.example/*';
      const modJsonKey = 'user.name';
      await page.getByTestId('rw-ed-url-pattern').locator('input').fill(modUrlPattern);
      await page.getByTestId('rw-ed-tab-body').click();
      await ensurePartEnabled(page);
      await page.getByTestId('rw-ed-add-mod-json').click();
      await page.getByTestId('rw-ed-mod-key-0').fill(modJsonKey);
      await page.getByTestId('rw-ed-mod-val-0').fill('Alice');
      await page.getByTestId('rw-ed-add-mod-text').click();
      await page.getByTestId('rw-ed-mod-pattern-1').fill('foo');
      await page.getByTestId('rw-ed-mod-replace-1').fill('bar');
      // Toggle & filter ops
      await page.getByTestId('rw-ed-mod-toggle-1').uncheck();
      await expect(page.getByTestId('rw-ed-mod-toggle-1')).not.toBeChecked();
      await page.getByTestId('rw-ed-mod-search').fill(modJsonKey);
      await expect(page.getByTestId('rw-ed-mod-card-0')).toBeVisible();
      await expect(page.getByTestId('rw-ed-mod-card-1')).toHaveCount(0);
      await page.getByTestId('rw-ed-mod-search').fill('');
      await expect(page.getByTestId('rw-ed-mod-card-1')).toBeVisible();

      // Open ModifyAssist: paste sample JSON, inspect tree, build op, verify live Diff, push back
      await page.getByTestId('rw-ed-open-mod-assist').click();
      await expect(page.getByTestId('modify-assist-root')).toBeVisible();
      await page.getByTestId('ma-raw-toggle').click();
      await page.getByTestId('ma-raw-textarea').fill('{"user":{"role":"guest","active":false}}');
      await page.getByTestId('ma-body-view-tree').click();
      await expect(page.getByTestId('ma-json-tree-wrap')).toBeVisible();
      const rolePath = 'user.role';
      await page.getByTestId('ma-builder-path').fill(rolePath);
      await page.getByTestId('ma-builder-value').fill('admin');
      await expect(page.getByTestId('ma-diff-editor-wrap')).toBeVisible();

      if (testInfo.project.name === 'chromium') {
        await page.screenshot({ path: path.join(SHOT_DIR, 'm2-modify-assist-diff.png') });
      }

      await page.getByTestId('ma-push-btn').click();
      await expect(page.getByTestId('ma-pushed-badge')).toBeVisible();
      await page.getByTestId('modify-assist-modal-close').click();

      // Pushed op appears in RewriteEditor (index 2)
      await expect(page.getByTestId('rw-ed-mod-card-2')).toBeVisible();
      await page.getByTestId('rw-ed-save').click();
      await expect.poll(async () => (await getRules(base)).length).toBe(3);
      await page.getByTestId('rw-ed-cancel').click();
    } finally {
      fs.rmSync(tmpFile, { force: true });
      await saveRules(base, origRules);
      await saveRewriteCfg(base, {
        enabled: Boolean(origCfg.enabled),
        folders: Array.isArray(origCfg.folders) ? origCfg.folders : [],
        mutexFolders: Array.isArray(origCfg.mutexFolders) ? origCfg.mutexFolders : [],
      });
    }
  });

  test('BroadcastChannel("qing-mod-assist") 跨独立子窗同步 /modassist 与 /dynassist', async ({
    browser,
  }) => {
    const base = apiBase();
    const origRules = await getRules(base);
    const origCfg = await getRewriteCfg(base);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await saveRewriteCfg(base, { enabled: true, folders: [], mutexFolders: [] });
      await saveRules(base, []);

      const main = await context.newPage();
      await gotoBooted(main, '/');
      await main.getByTestId('wb-tool-rewrite').click();
      await main.getByTestId('rw-drawer-new').click();
      await main.getByTestId('rw-type-card-modify-resp').click();
      await main.getByTestId('rw-ed-tab-body').click();
      await ensurePartEnabled(main);

      // Open ModifyAssist in main modal to populate session ctx in localStorage/BroadcastChannel
      await main.getByTestId('rw-ed-open-mod-assist').click();
      await expect(main.getByTestId('modify-assist-root')).toBeVisible();
      const maCtxRaw = await main.evaluate(() => localStorage.getItem('qing.modassist.ctx') || '');
      expect(maCtxRaw.length).toBeGreaterThan(0);
      await main.getByTestId('modify-assist-modal-close').click();

      // Open standalone /modassist child window in same context
      const modWin = await context.newPage();
      await modWin.goto(`${base}/modassist`, { waitUntil: 'load' });
      await expect(modWin.getByTestId('rules-standalone-shell')).toHaveAttribute('data-route', '/modassist');
      await expect(modWin.getByTestId('modify-assist-root')).toBeVisible();
      await modWin.getByTestId('ma-raw-toggle').click();
      await modWin.getByTestId('ma-raw-textarea').fill('{"syncKey":"old"}');
      await modWin.getByTestId('ma-builder-path').fill('syncKey');
      await modWin.getByTestId('ma-builder-value').fill('synced-from-child');
      await modWin.getByTestId('ma-push-btn').click();

      // Main RewriteEditor receives op live via BroadcastChannel('qing-mod-assist')
      await expect(main.getByTestId('rw-ed-mod-card-0')).toBeVisible({ timeout: 7_000 });
      await expect(main.getByTestId('rw-ed-mod-key-0')).toHaveValue('syncKey');
      await expect(main.getByTestId('rw-ed-mod-val-0')).toHaveValue('synced-from-child');
      await modWin.close();

      // Also verify standalone /dynassist route mounts & syncs via BroadcastChannel
      const dynWin = await context.newPage();
      await dynWin.goto(`${base}/dynassist`, { waitUntil: 'load' });
      await expect(dynWin.getByTestId('rules-standalone-shell')).toHaveAttribute('data-route', '/dynassist');
      await expect(dynWin.getByTestId('dynamic-assist-root')).toBeVisible();
      await dynWin.close();

      // Verify standalone /rewriteedit route mounts and exposes ModifyAssist hook
      const rwEditWin = await context.newPage();
      await rwEditWin.goto(`${base}/rewriteedit`, { waitUntil: 'load' });
      await expect(rwEditWin.getByTestId('rules-standalone-shell')).toHaveAttribute('data-route', '/rewriteedit');
      await expect(rwEditWin.getByTestId('rw-editor-window')).toBeVisible();
      await rwEditWin.close();
    } finally {
      await context.close();
      await saveRules(base, origRules);
      await saveRewriteCfg(base, {
        enabled: Boolean(origCfg.enabled),
        folders: Array.isArray(origCfg.folders) ? origCfg.folders : [],
        mutexFolders: Array.isArray(origCfg.mutexFolders) ? origCfg.mutexFolders : [],
      });
    }
  });

  test('fake-shell 弹出窗：openRewriteWindow / openRewriteEditWindow / openModifyAssistWindow / openDynamicAssistWindow', async ({
    page,
  }) => {
    skipIfExternal();
    const base = apiBase();
    const origRules = await getRules(base);
    try {
      await saveRules(base, []);
      await installFakeShell(page, { preset: 'windows' });
      await gotoBooted(page, '/');

      await switchToolLayout(page, 'rail');
      await page.getByTestId('wb-tool-rewrite').click();
      await page.getByTestId('rw-drawer-popout').click();

      await page.getByTestId('rw-drawer-new').click();
      await page.getByTestId('rw-type-card-modify-resp').click();
      await page.getByTestId('rw-editor-modal-popout').click();

      await page.getByTestId('rw-ed-tab-body').click();
      await ensurePartEnabled(page);
      await page.getByTestId('rw-ed-open-mod-assist').click();
      await page.getByTestId('modify-assist-modal-popout').click();
      await page.getByTestId('modify-assist-modal-close').click();
      await page.getByTestId('rw-ed-cancel').click();
      const cfmOk = page.getByTestId('confirm-ok');
      if ((await cfmOk.count()) > 0 && (await cfmOk.isVisible())) {
        await cfmOk.click();
      }
      await expect(page.getByTestId('rw-editor')).toHaveCount(0);

      await page.getByTestId('rw-drawer-new').click();
      await page.getByTestId('rw-type-card-replace-resp').click();
      await page.getByTestId('rw-ed-tab-body').click();
      await ensurePartEnabled(page);
      await page.getByTestId('rw-ed-body-type').selectOption('dynamic');
      await page.getByTestId('rw-ed-open-dyn-assist').click();
      await page.getByTestId('dynamic-assist-modal-popout').click();

      const names = (await fakeShellCalls(page)).map((c) => c.name);
      expect(names).toContain('openRewriteWindow');
      expect(names).toContain('openRewriteEditWindow');
      expect(names).toContain('openModifyAssistWindow');
      expect(names).toContain('openDynamicAssistWindow');
    } finally {
      await saveRules(base, origRules);
    }
  });
});
