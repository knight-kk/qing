// Main workbench entry (Spec #1 / Ticket #2):
//   - Boot completion without uncaught errors, shell hooks (#bootMask.hide, body.booting),
//     POST /api/boot-mark payload, 5-view left rail navigation, dual-kernel isolation.
//   - Write-request Content-Type: application/json contract.
//   - Precision Workbench (--wb-*) token completeness across light/dark, default/custom
//     accent, and all 4 motion tiers with WCAG >= 4.5:1 contrast verification.
//   - Cross-window theme/accent/codetheme/uifont sync between legacy /settings and new /.
import { test, expect, type Page } from '@playwright/test';
import { apiBase, gotoBooted, kernelMode, legacyApiBase, newUiApiBase } from '../helpers/uisrv';

const REQUIRED_WB_TOKENS = [
  '--wb-primary',
  '--wb-on-primary',
  '--wb-primary-container',
  '--wb-on-primary-container',
  '--wb-background',
  '--wb-on-background',
  '--wb-surface',
  '--wb-surface-dim',
  '--wb-surface-container-lowest',
  '--wb-surface-container-low',
  '--wb-surface-container',
  '--wb-surface-container-high',
  '--wb-surface-container-highest',
  '--wb-on-surface',
  '--wb-on-surface-variant',
  '--wb-outline',
  '--wb-outline-variant',
  '--wb-success',
  '--wb-warning',
  '--wb-error',
  '--wb-focus-ring',
  '--wb-rail-indicator',
  '--wb-row-sel-bg',
  '--wb-row-sel-indicator',
  '--wb-font-ui',
  '--wb-font-mono',
  '--wb-dur-state',
  '--wb-dur-pane',
];

const VIEWPORT = { width: 1280, height: 720 };

async function readContrastPair(page: Page, fgVar: string, bgVar: string): Promise<number> {
  return page.evaluate(
    ([fg, bg]) => {
      const parseColor = (raw: string): [number, number, number] => {
        const probe = document.createElement('span');
        probe.style.color = raw.trim();
        probe.style.position = 'absolute';
        probe.style.visibility = 'hidden';
        document.body.appendChild(probe);
        const computed = getComputedStyle(probe).color;
        probe.remove();
        const m = computed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (!m) throw new Error(`Unparseable color: ${raw} -> ${computed}`);
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const lum = ([r, g, b]: [number, number, number]): number => {
        const ch = (v: number): number => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
      };
      const st = getComputedStyle(document.body);
      const lf = lum(parseColor(st.getPropertyValue(fg)));
      const lb = lum(parseColor(st.getPropertyValue(bg)));
      return (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
    },
    [fgVar, bgVar],
  );
}

test.describe('新主工作台入口骨架 (/)', () => {
  test('启动完成、无未捕获异常、上报 boot-mark 且左轨五视图可切换', async ({ page }) => {
    const bootMarkResponse = page.waitForResponse(
      (r) => r.url().includes('/api/boot-mark') && r.request().method() === 'POST',
      { timeout: 15_000 },
    );
    const errors = await gotoBooted(page, '/');
    expect(errors, '页面不应有未捕获异常').toEqual([]);

    await expect(page.locator('[data-testid="wb-root"]')).toBeAttached();
    await expect(page.locator('[data-testid="wb-topbar"]')).toBeVisible();
    await expect(page.locator('[data-testid="wb-listen-pill"]')).toBeVisible();
    await expect(page.locator('[data-testid="wb-nav-rail"]')).toBeVisible();
    await expect(page.locator('[data-testid="wb-workspace"]')).toBeVisible();
    await expect(page.locator('[data-testid="wb-statusbar"]')).toBeVisible();

    // Shell contract hooks stay intact
    await expect(page.locator('#bootMask')).toHaveClass(/hide/);
    expect(await page.evaluate(() => document.body.classList.contains('booting'))).toBe(false);

    // Boot-mark payload contract
    const payload = (await (await bootMarkResponse).request().postDataJSON()) as {
      tag?: string;
      marks?: Record<string, number>;
    };
    expect(payload.tag).toBe('web');
    for (const stage of ['scriptStart', 'initStart', 'firstPaint']) {
      const ms = payload.marks?.[stage];
      expect(ms, `boot-mark stage ${stage}`).toEqual(expect.any(Number));
      expect(ms).toBeGreaterThanOrEqual(0);
    }

    // 5 primary views + bottom settings rail switching
    for (const view of ['collections', 'environments', 'stats', 'history', 'settings', 'workbench'] as const) {
      const btn = page.locator(`[data-testid="wb-rail-${view}"]`);
      await btn.click();
      await expect(btn).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('[data-testid="wb-root"]')).toHaveAttribute('data-active-view', view);
    }
  });

  test('旧前端内核：/ 仍返回旧工作台（双内核隔离）', async ({ page }) => {
    test.skip(kernelMode() !== 'self', 'external 模式没有独立旧前端内核');
    await page.goto(legacyApiBase() + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
      timeout: 20_000,
    });
    await expect(page.locator('[data-testid="wb-root"]')).toHaveCount(0);
  });

  test('写请求统一携带 Content-Type: application/json', async ({ page }) => {
    const writes: Array<{ method: string; url: string; contentType: string | null }> = [];
    page.on('request', (req) => {
      const m = req.method().toUpperCase();
      if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return;
      writes.push({
        method: m,
        url: req.url(),
        contentType: req.headers()['content-type'] ?? null,
      });
    });

    await gotoBooted(page, '/');
    await expect(page.locator('[data-testid="wb-root"]')).toBeAttached();
    expect(writes.length, '至少应捕获到 boot-mark 写请求').toBeGreaterThanOrEqual(1);
    for (const w of writes) {
      expect(w.contentType, `${w.method} ${w.url} 缺 JSON 头`).toMatch(/^application\/json\b/);
    }
  });
});

test.describe('Precision Workbench 设计令牌完整性与对比度', () => {
  const THEMES = ['dark', 'light'] as const;
  const ACCENTS = [
    ['默认科技蓝', ''],
    ['自定义 #057aff', '#057aff'],
    ['自定义 #fcb334', '#fcb334'],
    ['极端亮黄 #ffff00', '#ffff00'],
  ] as const;
  const MOTIONS = ['system', 'full', 'eco', 'reduced'] as const;

  for (const theme of THEMES) {
    for (const [accentLabel, accent] of ACCENTS) {
      for (const motion of MOTIONS) {
        test(`令牌完整且满足对比度：${theme} × ${accentLabel} × 动效${motion}`, async ({
          browser,
          request,
        }) => {
          const base = newUiApiBase();
          const setRes = await request.post(base + '/api/theme', {
            data: { mode: theme },
            headers: { 'Content-Type': 'application/json' },
          });
          expect(setRes.ok(), 'POST /api/theme').toBeTruthy();

          const context = await browser.newContext({
            viewport: VIEWPORT,
            reducedMotion: motion === 'system' ? 'reduce' : 'no-preference',
          });
          await context.addInitScript(
            ([t, a, m]) => {
              localStorage.setItem('qing.theme', t);
              if (a) localStorage.setItem('qing.accent', a);
              else localStorage.removeItem('qing.accent');
              localStorage.setItem('qing.motion', m);
            },
            [theme, accent, motion] as [string, string, string],
          );
          const page = await context.newPage();
          await gotoBooted(page, '/');

          const snapshot = await page.evaluate((names) => {
            const st = getComputedStyle(document.body);
            const values: Record<string, string> = {};
            for (const n of names) {
              values[n] = st.getPropertyValue(n).trim();
            }
            return {
              light: document.body.classList.contains('light'),
              dataMotion: document.body.dataset.motion ?? '',
              values,
            };
          }, REQUIRED_WB_TOKENS);

          expect(snapshot.light).toBe(theme === 'light');
          expect(snapshot.dataMotion).toBe(motion);

          for (const name of REQUIRED_WB_TOKENS) {
            expect(snapshot.values[name], `令牌 ${name} 必须解析为非空值`).not.toBe('');
          }

          // Default boot must keep DESIGN.md tech blue even with qing.theme / qing.motion persisted
          if (!accent) {
            const expectedPrimary = theme === 'light' ? '#0050cb' : '#5e9bff';
            expect(snapshot.values['--wb-primary'].toLowerCase(), `${theme} default --wb-primary`).toBe(
              expectedPrimary,
            );
            // Reload (now theme.ts HAD_LEGACY_LS may have auto-written qing.accent=#fcb334) and re-assert
            await page.reload();
            await page.waitForFunction(() => !document.body.classList.contains('booting'), undefined, {
              timeout: 15_000,
            });
            await expect
              .poll(
                () =>
                  page.evaluate(() =>
                    getComputedStyle(document.body).getPropertyValue('--wb-primary').trim().toLowerCase(),
                  ),
                { timeout: 5_000 },
              )
              .toBe(expectedPrimary);
          }

          // Font stack priority: Inter & JetBrains Mono first
          expect(snapshot.values['--wb-font-ui']).toContain('Inter');
          expect(snapshot.values['--wb-font-mono']).toContain('JetBrains Mono');

          // Motion tier propagation
          const durMs = parseFloat(snapshot.values['--wb-dur-state']) * (snapshot.values['--wb-dur-state'].endsWith('ms') ? 1 : 1000);
          const expectedMs: Record<(typeof MOTIONS)[number], number> = {
            system: 60,
            full: 130,
            eco: 85,
            reduced: 60,
          };
          expect(durMs, `motion=${motion} --wb-dur-state`).toBeCloseTo(expectedMs[motion], 0);

          // WCAG >= 4.5:1 contrast guarantees
          expect(await readContrastPair(page, '--wb-on-surface', '--wb-surface')).toBeGreaterThanOrEqual(4.5);
          expect(await readContrastPair(page, '--wb-primary', '--wb-surface-container-lowest')).toBeGreaterThanOrEqual(4.5);
          expect(await readContrastPair(page, '--wb-on-primary', '--wb-primary')).toBeGreaterThanOrEqual(4.5);
          expect(
            await readContrastPair(page, '--wb-on-primary-container', '--wb-primary-container'),
          ).toBeGreaterThanOrEqual(4.5);

          await context.close();
        });
      }
    }
  }
});

test.describe('新主工作台跨窗口主题 / 强调色同步', () => {
  test('旧设置页切深浅主题、自定义强调色、代码配色与字体 → 新 / 即时跟随', async ({
    browser,
    request,
  }) => {
    const base = apiBase();
    const reset = await request.post(base + '/api/theme', {
      data: { mode: 'dark' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect(reset.ok()).toBeTruthy();

    const context = await browser.newContext({ viewport: VIEWPORT });
    // Avoid persisting accentExplicit=true onto the shared worker kernel (which cannot be cleared back to false)
    await context.route('**/api/theme', async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as Record<string, unknown> | null;
        if (body && 'accent' in body) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              theme: 'light',
              mode: 'light',
              accent: body.accent,
              accentExplicit: true,
            }),
          });
          return;
        }
      }
      await route.continue();
    });
    const main = await context.newPage();
    await gotoBooted(main, '/');
    const settings = await context.newPage();
    await gotoBooted(settings, '/settings');

    // Start from dark Precision Workbench surface
    await expect
      .poll(() => main.evaluate(() => getComputedStyle(document.body).getPropertyValue('--wb-background').trim().toLowerCase()), {
        timeout: 7_000,
      })
      .toBe('#090c12');

    // Switch to light mode via legacy /settings UI
    await settings.locator('#setNav [data-setnav="appearance"]').click();
    // qing-e2e-class-allow-begin(旧前端 /settings 页现有选择器)
    await settings.locator('#themeRow .theme-btn[data-theme="light"]').click();
    await expect
      .poll(() => main.evaluate(() => document.body.classList.contains('light')), { timeout: 7_000 })
      .toBe(true);
    await expect
      .poll(() => main.evaluate(() => getComputedStyle(document.body).getPropertyValue('--wb-background').trim().toLowerCase()), {
        timeout: 7_000,
      })
      .toBe('#f3f6fb');

    // Select custom accent swatch on legacy /settings UI
    const accBtn = settings.locator('#accRow .acc-sw[data-acc="#057aff"]');
    await accBtn.evaluate((el) => (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'nearest' }));
    await accBtn.click();
    await expect
      .poll(() => main.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent').trim().toLowerCase()), {
        timeout: 7_000,
      })
      .toBe('#057aff');
    expect(await readContrastPair(main, '--wb-on-primary-container', '--wb-primary-container')).toBeGreaterThanOrEqual(4.5);

    // Code theme & UI font cross-window sync
    await settings.evaluate(() => {
      localStorage.setItem('qing.codetheme', 'Tokyo Night');
      localStorage.setItem('qing.uifont', 'Georgia');
    });
    await expect
      .poll(() => main.evaluate(() => document.body.getAttribute('data-codetheme')), { timeout: 7_000 })
      .toBe('tokyo-night');
    await expect
      .poll(() => main.evaluate(() => document.documentElement.style.getPropertyValue('--wb-font-ui-effective')), {
        timeout: 7_000,
      })
      .toContain('Georgia');

    // Restore dark theme & clear overrides
    await settings.locator('#themeRow .theme-btn[data-theme="dark"]').click();
    await settings.evaluate(() => {
      localStorage.removeItem('qing.accent');
      localStorage.removeItem('qing.codetheme');
      localStorage.removeItem('qing.uifont');
    });
    // qing-e2e-class-allow-end
    await context.close();
  });
});

test.describe('macOS 一体标题栏避让与手势', () => {
  test('html.mac-shell 下独立 36px 标题栏居中显示 qing、预留红黄绿安全区且工具栏位于左轨右侧', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await gotoBooted(page, '/');
    await page.evaluate(() => {
      let zooms = 0;
      document.documentElement.classList.add('mac-shell');
      (window as unknown as Record<string, unknown>).__qingMacShell = {
        drag: () => true,
        zoom: () => {
          zooms += 1;
          return true;
        },
        syncMenuState: () => {},
      };
      (window as unknown as Record<string, unknown>).__getZooms = () => zooms;
    });

    const titlebar = page.getByTestId('wb-titlebar');
    await expect(titlebar).toBeVisible();
    await expect(page.getByTestId('wb-titlebar-title')).toHaveText('qing');

    const metrics = await titlebar.evaluate((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        height: Math.round(rect.height),
        bottom: rect.bottom,
        paddingLeft: parseFloat(style.paddingLeft),
      };
    });
    expect(metrics.height).toBe(36);
    expect(metrics.paddingLeft).toBeGreaterThanOrEqual(78);

    const railBox = await page.getByTestId('wb-nav-rail').boundingBox();
    const topbarBox = await page.getByTestId('wb-topbar').boundingBox();
    expect(railBox).not.toBeNull();
    expect(topbarBox).not.toBeNull();
    // Full-width topbar sits directly under the 36px titlebar and spans above the left rail
    expect(topbarBox!.y).toBeGreaterThanOrEqual(metrics.bottom - 1);
    expect(topbarBox!.x).toBeLessThanOrEqual(railBox!.x + 1);
    expect(railBox!.y).toBeGreaterThanOrEqual(topbarBox!.y + topbarBox!.height - 1);
    await expect(page.getByTestId('wb-listen-refresh')).toBeVisible();
    await expect(page.getByTestId('wb-listen-edit')).toBeVisible();
    // Classic 3-zone statusbar
    await expect(page.getByTestId('wb-status-total')).toBeVisible();
    await expect(page.getByTestId('wb-status-visible')).toBeVisible();
    await expect(page.getByTestId('wb-status-selected')).toBeVisible();
    await expect(page.getByTestId('wb-status-ssl')).toBeVisible();

    const box = await titlebar.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.dblclick(box!.x + box!.width * 0.25, box!.y + box!.height / 2);
    const afterZooms = await page.evaluate(() =>
      (window as unknown as { __getZooms: () => number }).__getZooms(),
    );
    expect(afterZooms).toBe(1);
    expect(errors).toEqual([]);
  });
});
