package uisrv

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// TestListSelectedRowContrastSSOT 守卫全站可选表格聚焦选中行（实心主题色底）内的
// 徽章、互斥单选/徽标、彩色与弱灰图标以及行尾按钮的反色契约，避免选中后被主题色吞没。
func TestListSelectedRowContrastSSOT(t *testing.T) {
	readFile := func(rel string) string {
		t.Helper()
		b, err := os.ReadFile(filepath.Join("web", rel))
		if err != nil {
			t.Fatalf("read web/%s failed: %v", rel, err)
		}
		return string(b)
	}

	qlistCSS := readFile(filepath.Join("css", "qlist.css"))
	baseCSS := readFile(filepath.Join("css", "base_layout.css"))
	detailCSS := readFile(filepath.Join("css", "detail_rules.css"))
	tokensCSS := readFile(filepath.Join("css", "tokens.css"))
	scriptsCSS := readFile(filepath.Join("css", "rules_scripts.css"))
	upstreamJS := readFile(filepath.Join("js", "upstream_proxy.js"))
	childSharedJS := readFile(filepath.Join("js", "child_shared.js"))

	// 1. 「直出」徽章常态字色对齐 --accent-text（浅色主题下保持可读）
	if !strings.Contains(baseCSS, ".rw-tag-direct{") || !strings.Contains(baseCSS, "color:var(--accent-text)") {
		t.Fatalf("base_layout.css: .rw-tag-direct 应使用 color:var(--accent-text)")
	}
	reDirectRawAccent := regexp.MustCompile(`\.rw-tag-direct\{[^}]*color\s*:\s*var\(--accent\)`)
	if reDirectRawAccent.MatchString(baseCSS) {
		t.Fatalf("base_layout.css: .rw-tag-direct 不应直接使用 color:var(--accent)")
	}

	// 2. #flowBody.sel-dimmed 纳入统一 --tbl-sel-* 失焦变量切换，且旧版无失焦判断的 .qlist-badge 选中规则已移除
	if !strings.Contains(qlistCSS, "#flowBody.sel-dimmed,") {
		t.Fatalf("qlist.css: #flowBody.sel-dimmed 应纳入 --tbl-sel-* 失焦态令牌切换")
	}
	if strings.Contains(qlistCSS, "table.qlist-table tbody tr.sel .qlist-badge") {
		t.Fatalf("qlist.css: .qlist-badge 选中反色不应作用于失焦态（应限定 :not(.sel-dimmed)）")
	}

	// 3. qlist.css 唯一真源覆盖全部无边框/有边框徽章、停用行降档、互斥控件与弱灰/彩色行内元素
	requiredSnippets := []string{
		":is(#flowBody, table.qlist-table tbody):not(.sel-dimmed) > tr:is(.sel, .multi, .focus) :is(.qlist-badge, .rw-tag-direct, .org-badge, .qlist-tag)",
		":is(#flowBody, table.qlist-table tbody):not(.sel-dimmed) > tr.off:is(.sel, .multi, .focus) :is(.qlist-badge, .rw-tag-direct, .org-badge, .qlist-tag)",
		":is(#flowBody, table.qlist-table tbody):not(.sel-dimmed) > tr:is(.sel, .multi, .focus) :is(.rp-mark, .gw-tag, .qs-phase-badge, .qs-filter-badge, .qlist-tag-outline)",
		":is(#flowBody, table.qlist-table tbody):not(.sel-dimmed) > tr.off:is(.sel, .multi, .focus) :is(.rp-mark, .gw-tag, .qs-phase-badge, .qs-filter-badge, .qlist-tag-outline)",
		":is(#flowBody, table.qlist-table tbody):not(.sel-dimmed) > tr:is(.sel, .multi, .focus) :is(.qrf-mutex-badge.on, .u-purple, .app-ico-fb-wrap, .pb-type-link)",
		":is(#flowBody, table.qlist-table tbody) > tr:is(.sel, .multi, .focus) :is(.u-fg3, .u-fg3-ml6, .ssllock)",
		"table.qlist-table tbody:not(.sel-dimmed) > tr:is(.sel, .multi, .focus) input[type=\"checkbox\"].rwchk.qrf-radio:checked",
	}
	for _, want := range requiredSnippets {
		if !strings.Contains(qlistCSS, want) {
			t.Fatalf("qlist.css 缺少统一选中反色规则: %s", want)
		}
	}

	// 4. 脚本列表重复的聚焦选中反色已收敛回 qlist.css
	if strings.Contains(scriptsCSS, "tr.qs-row.focus .qs-phase-badge") {
		t.Fatalf("rules_scripts.css 仍保留重复的 .qs-phase-badge 选中反色规则，应统一收口至 qlist.css")
	}

	// 5. 探测本机代理弹窗行尾按钮已改为 .qlist-act-btn，不再使用实心 .btn.primary
	reDetectPrimary := regexp.MustCompile(`btn\s+primary[^>]*data-det-idx`)
	if reDetectPrimary.MatchString(upstreamJS) {
		t.Fatalf("upstream_proxy.js: #upDetectRows 行尾按钮不应使用 .btn.primary")
	}
	if !strings.Contains(upstreamJS, `class="qlist-act-btn" type="button" data-det-idx=`) {
		t.Fatalf("upstream_proxy.js: #upDetectRows 行尾按钮应使用 .qlist-act-btn")
	}

	// 6. RCTIP.DECOR 同步纳入 .rw-tag-direct / .qlist-tag / .qlist-tag-outline
	for _, cls := range []string{".rw-tag-direct", ".qlist-tag", ".qlist-tag-outline"} {
		if !strings.Contains(childSharedJS, cls) {
			t.Fatalf("child_shared.js: RCTIP.DECOR 缺少 %s", cls)
		}
	}

	// 7. 列表聚焦选中与失焦态：聚焦 87% 主题叠底、失焦 35% 主题淡底，均按 APCA 自动选深/浅字色，无左侧 3px 条、不加粗、不给 .rdot 套外框
	for _, want := range []string{
		"--list-sel-solid:",
		"--list-sel-solid-ink:",
		"--list-sel-solid-ink-muted:",
		"--list-sel-dim:",
		"--list-sel-dim-press:",
		"--list-sel-dim-ink:",
		"--list-sel-dim-ink-muted:",
		"--tbl-sel-bg:var(--list-sel-solid);",
		"--tbl-sel-ink:var(--list-sel-solid-ink);",
		"--tbl-sel-ink-muted:var(--list-sel-solid-ink-muted);",
		"--tbl-sel-bar:none;",
		"--tbl-sel-fw:350;",
	} {
		if !strings.Contains(tokensCSS, want) {
			t.Fatalf("tokens.css 缺少 87%%/35%% APCA 列表选中令牌: %s", want)
		}
	}
	for _, want := range []string{
		"function _pickApcaInk(bgHex)",
		"_mixRgb(c, bg, 0.87)",
		"_mixRgb(c, bg, 0.35)",
		"setVar('--list-sel-solid',",
		"setVar('--list-sel-solid-ink',",
		"setVar('--list-sel-solid-ink-muted',",
		"setVar('--list-sel-solid-press',",
		"setVar('--list-sel-dim',",
		"setVar('--list-sel-dim-press',",
		"setVar('--list-sel-dim-ink',",
		"setVar('--list-sel-dim-ink-muted',",
	} {
		if !strings.Contains(childSharedJS, want) {
			t.Fatalf("child_shared.js 缺少 87%%/35%% APCA 列表选中派生逻辑: %s", want)
		}
	}
	if !strings.Contains(baseCSS, "#flowBody tr.sel,#flowBody tr.multi,#flowBody tr.find-hit.sel{background-color:var(--tbl-sel-bg)}") {
		t.Fatalf("base_layout.css: #flowBody 聚焦选中应走 var(--tbl-sel-bg)")
	}
	if !strings.Contains(baseCSS, "#flowBody.sel-dimmed tr.sel,#flowBody.sel-dimmed tr.multi,#flowBody.sel-dimmed tr.find-hit.sel{background-color:var(--list-sel-dim)}") {
		t.Fatalf("base_layout.css: #flowBody 失焦选中应切 35%% 主题淡底 var(--list-sel-dim)")
	}
	if !strings.Contains(baseCSS, "tbody tr.multi td:first-child{box-shadow:var(--tbl-sel-bar)}") {
		t.Fatalf("base_layout.css: tbody tr.multi 首格阴影应走 var(--tbl-sel-bar)")
	}
	if !strings.Contains(qlistCSS, "--tbl-sel-bg:var(--list-sel-dim);") || !strings.Contains(qlistCSS, "--tbl-sel-ink:var(--list-sel-dim-ink);") || !strings.Contains(qlistCSS, "--tbl-sel-bar:none;") {
		t.Fatalf("qlist.css: 全站表格失焦态应切 35%% 主题淡底 --list-sel-dim + --list-sel-dim-ink 且无左侧主题条")
	}
	reRdotRing := regexp.MustCompile(`#flowBody\s+tr\.sel\s+\.rdot[\s,{]`)
	if reRdotRing.MatchString(baseCSS) {
		t.Fatalf("base_layout.css: #flowBody 选中态不应给 .rdot 叠加外描边")
	}
	if !strings.Contains(detailCSS, "color-mix(in srgb, var(--tbl-sel-ink) 68%, transparent)") {
		t.Fatalf("detail_rules.css: .row-read.sel 应维持现有 68%% --tbl-sel-ink")
	}
	reQlistSelAccentInk := regexp.MustCompile(`tr\.(?:sel|multi|focus)[^{]*\{[^}]*--accent-ink`)
	if reQlistSelAccentInk.MatchString(qlistCSS) || strings.Contains(scriptsCSS, "var(--accent-ink)") {
		t.Fatalf("qlist.css / rules_scripts.css: 聚焦选中行控件与按钮应跟随 var(--tbl-sel-ink)，避免与主按钮 --accent-ink 耦合")
	}
}
