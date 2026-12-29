package uisrv

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestQKVOverlay_HeightModelContract(t *testing.T) {
	tabsJS := string(embedOf(t, "web/js/detail_body_tabs.js"))
	detailCSS := string(embedOf(t, "web/css/detail_rules.css"))

	for _, must := range []string{
		"const PREF_VERSION = 4;",
		"const MIN_VIEWER_W = 320;",
		"const MIN_VIEWER_H = 64;",
		"const UPWARD_THRESHOLD = 140;",
		"const SE_VERT_DEADZONE = 6;",
		"const AUTO_SNAP_SLACK = 8;",
		"function resolveHorizontalBounds(",
		"function measureIdealWidth(",
		"function reflowHeightForWidth(",
		"['t', 'b', 'l', 'r', 'se', 'ne']",
		"qkv-grow-up",
		"df.kv_resize_w_tip",
		"df.kv_resize_h_tip",
		"df.kv_resize_se_tip",
	} {
		if !strings.Contains(tabsJS, must) {
			t.Fatalf("detail_body_tabs.js missing %q", must)
		}
	}
	if strings.Contains(tabsJS, "const MIN_VIEWER_H = 140;") {
		t.Fatalf("detail_body_tabs.js must not keep legacy MIN_VIEWER_H = 140")
	}

	for _, mustCSS := range []string{
		"#qkvOverlay .qkv-rz-t{",
		"#qkvOverlay .qkv-rz-ne{",
		"#qkvOverlay.qkv-grow-up .qkv-rz-ne::after{",
		"#qkvWidthProbe{",
	} {
		if !strings.Contains(detailCSS, mustCSS) {
			t.Fatalf("detail_rules.css missing %q", mustCSS)
		}
	}
}

func TestQKVOverlay_ResizeAndPrefsJSBehavior(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available in PATH")
	}
	jsPath, err := filepath.Abs(filepath.Join("web", "js", "detail_body_tabs.js"))
	if err != nil {
		t.Fatalf("Abs: %v", err)
	}

	script := `
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

class Style {
  constructor() { this._m = new Map(); }
  setProperty(k, v) { this._m.set(k, String(v)); }
  getPropertyValue(k) { return this._m.has(k) ? this._m.get(k) : ''; }
  removeProperty(k) { this._m.delete(k); }
  get height() { return this.getPropertyValue('height'); }
  get width() { return this.getPropertyValue('width'); }
  get left() { return this.getPropertyValue('left'); }
  get top() { return this.getPropertyValue('top'); }
  get maxHeight() { return this.getPropertyValue('max-height'); }
}

let mockRoScrollHFn = () => 32;

class El {
  constructor(tag, doc) {
    this.tagName = String(tag || 'DIV').toUpperCase();
    this._doc = doc;
    this.children = [];
    this.parentElement = null;
    this.attrs = {};
    this.style = new Style();
    this._classSet = new Set();
    this._text = '';
    this._html = '';
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.isConnected = true;
    this._listeners = {};
    this._hScroll = 0;
    this._rect = null;
    this._paneWidth = null;
    this._paneClientWidth = null;
    this.classList = {
      add: (...cs) => cs.forEach(c => c && this._classSet.add(c)),
      remove: (...cs) => cs.forEach(c => this._classSet.delete(c)),
      contains: (c) => this._classSet.has(c),
      toggle: (c, force) => {
        const has = this._classSet.has(c);
        const next = force === undefined ? !has : !!force;
        if (next) this._classSet.add(c); else this._classSet.delete(c);
        return next;
      }
    };
  }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  set className(v) { this._classSet = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return Array.from(this._classSet).join(' '); }
  set textContent(v) { this._text = String(v); this.children = []; this._html = ''; }
  get textContent() { return this._text; }
  set innerHTML(v) {
    this._html = String(v);
    if (!this._html) { this.children = []; return; }
    if (this.classList.contains('qkv-head')) {
      this._buildHeadStub();
    }
  }
  get innerHTML() { return this._html; }
  _buildHeadStub() {
    this.children = [];
    const specs = [
      ['span', 'qkv-title'],
      ['span', 'qkv-subtag'],
      ['button', 'qkv-toggle-btn', { 'data-qkv-act': 'pretty' }],
      ['button', 'qkv-fmt-btn', { 'data-qkv-act': 'fmt' }],
      ['span', 'qkv-fmt-ico'],
      ['span', 'qkv-fmt-lbl'],
      ['button', 'qkv-ico-btn', { 'data-qkv-act': 'find' }],
      ['button', 'qkv-ico-btn', { 'data-qkv-act': 'expand' }],
      ['button', 'qkv-ico-btn', { 'data-qkv-act': 'copy' }],
      ['button', 'qkv-ico-btn', { 'data-qkv-act': 'save' }],
    ];
    for (const [tag, cls, attrs] of specs) {
      const el = new El(tag, this._doc);
      el.className = cls;
      if (attrs) Object.entries(attrs).forEach(([k, val]) => el.setAttribute(k, val));
      el.parentElement = this;
      this.children.push(el);
    }
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) {
    c.parentElement = this;
    this.children.push(c);
    return c;
  }
  addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); }
  removeEventListener(ev, fn) {
    const arr = this._listeners[ev];
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  dispatch(ev, evtObj) {
    const arr = (this._listeners[ev] || []).slice();
    for (const fn of arr) fn(Object.assign({
      preventDefault() {},
      stopPropagation() {},
      button: 0,
      pointerId: 1,
      clientX: 0,
      clientY: 0,
    }, evtObj || {}));
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  focus() {}
  blur() {}
  contains(node) {
    if (node === this) return true;
    return this.children.some(c => c.contains(node));
  }
  _matches(sel) {
    sel = sel.trim();
    const attrM = sel.match(/^\[([a-z0-9_-]+)="([^"]+)"\]$/i);
    if (attrM) return this.getAttribute(attrM[1]) === attrM[2];
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return false;
  }
  closest(sel) {
    const parts = sel.split(',').map(s => s.trim());
    let cur = this;
    while (cur) {
      if (parts.some(p => cur._matches(p))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const parts = sel.split(',').map(s => s.trim());
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (parts.some(p => c._matches(p))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get offsetWidth() {
    if (this.id === 'qkvOverlay') return parseFloat(this.style.width) || 320;
    if (this._paneWidth !== null) return this._paneWidth;
    return this._rect ? this._rect.width : 0;
  }
  get clientWidth() {
    if (this._paneClientWidth !== null) return this._paneClientWidth;
    return this.offsetWidth;
  }
  get offsetHeight() {
    if (this.id === 'qkvOverlay') {
      const h = parseFloat(this.style.getPropertyValue('height'));
      if (!isNaN(h)) return h;
      const ro = this.querySelector('.qkv-ro');
      const bodyH = ro ? ro.offsetHeight : 0;
      return 30 + bodyH;
    }
    if (this.classList.contains('qkv-head')) return 28;
    if (this.classList.contains('qkv-ro')) {
      const ov = this.parentElement;
      if (ov && ov.classList.contains('qkv-custom-h')) {
        const oh = parseFloat(ov.style.getPropertyValue('height'));
        if (!isNaN(oh)) return Math.max(0, oh - 30);
      }
      const mh = parseFloat(this.style.getPropertyValue('max-height'));
      const w = ov ? (parseFloat(ov.style.width) || 320) : 320;
      const natural = mockRoScrollHFn(w) + this._hScroll;
      return !isNaN(mh) ? Math.min(natural, mh) : natural;
    }
    return 0;
  }
  get clientHeight() {
    if (this.id === 'qkvOverlay') return Math.max(0, this.offsetHeight - 2);
    if (this.classList.contains('qkv-ro')) return Math.max(0, this.offsetHeight - this._hScroll);
    return this.offsetHeight;
  }
  get scrollHeight() {
    if (this.classList.contains('qkv-ro')) {
      const ov = this.parentElement;
      const w = ov ? (parseFloat(ov.style.width) || 320) : 320;
      return Math.max(mockRoScrollHFn(w), this.clientHeight);
    }
    return 0;
  }
  getBoundingClientRect() {
    if (this.id === 'qkvWidthProbe') {
      return { left: -99999, top: -99999, width: this._text.length * 8, height: 20, right: 0, bottom: 0 };
    }
    if (this.id === 'qkvOverlay') {
      const left = parseFloat(this.style.left) || 100;
      const top = parseFloat(this.style.top) || 100;
      const width = this.offsetWidth;
      const height = this.offsetHeight;
      return { left, top, width, height, right: left + width, bottom: top + height };
    }
    if (this._rect) return this._rect;
    return { left: 120, top: 200, width: 200, height: 28, right: 320, bottom: 228 };
  }
}

const store = new Map();
const doc = {
  body: null,
  activeElement: null,
  createElement(tag) { return new El(tag, doc); },
  getElementById(id) {
    return doc.body.children.find(c => c.id === id) || null;
  },
  createRange() { return { selectNodeContents() {} }; },
};
doc.body = new El('body', doc);

const i18nMap = {
  'df.kv_resize_w_tip': 'W_TIP',
  'df.kv_resize_h_tip': 'H_TIP',
  'df.kv_resize_se_tip': 'SE_TIP',
  'df.kv_viewer_aria': 'Viewer',
  'df.kv_fmt_toggle': 'Format',
  'df.kv_fmt_tip': 'Fmt tip',
  'df.kv_copy_view': 'Copy',
  'df.kv_expand': 'Expand',
  'df.kv_restore': 'Restore',
  'df.kv_save_file': 'Save',
};

const sandbox = {
  window: null,
  document: doc,
  innerWidth: 1280,
  innerHeight: 800,
  getComputedStyle: () => ({ paddingLeft: '12px', paddingTop: '7px', borderLeftWidth: '0px', borderTopWidth: '0px', lineHeight: '20px' }),
  localStorage: {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
  addEventListener() {},
  requestAnimationFrame(fn) { fn(); },
  getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {}, toString() { return ''; } }),
  TextEncoder,
  esc: (s) => String(s == null ? '' : s),
  qSvg: (n) => '<svg data-i="' + n + '"></svg>',
  QI18N: { t: (k) => i18nMap[k] || k },
  LAYER: { reg() {}, sync() {} },
  QMOTION: null,
  setTimeout, clearTimeout,
};
sandbox.window = sandbox;

const src = fs.readFileSync(process.argv[1], 'utf8');
const start = src.indexOf('window.QKVOverlay = (function(){');
const end = src.indexOf('// ==================== 共享 DevTools 风格脚本控制台视图');
assert(start > 0 && end > start);
vm.runInNewContext(src.slice(start, end), sandbox);

const QKV = sandbox.window.QKVOverlay;
const prefs = () => JSON.parse(store.get('qing_kv_viewer_prefs'));

const pane = new El('div', doc);
pane.className = 'detailbody';
pane._rect = { left: 0, top: 40, width: 720, height: 760, right: 720, bottom: 800 };
pane._paneWidth = 720;
pane._paneClientWidth = 720;
doc.body.appendChild(pane);

const makeTd = (rect) => {
  const td = new El('td', doc);
  td._rect = rect || { left: 120, top: 200, width: 200, height: 28, right: 320, bottom: 228 };
  pane.appendChild(td);
  return td;
};

const getEls = () => {
  const ov = doc.getElementById('qkvOverlay');
  return {
    ov,
    ro: ov.querySelector('.qkv-ro'),
    hT: ov.querySelector('.qkv-rz-t'),
    hB: ov.querySelector('.qkv-rz-b'),
    hL: ov.querySelector('.qkv-rz-l'),
    hR: ov.querySelector('.qkv-rz-r'),
    hSE: ov.querySelector('.qkv-rz-se'),
    hNE: ov.querySelector('.qkv-rz-ne'),
    prettyBtn: ov.querySelector('[data-qkv-act="pretty"]'),
  };
};

const drag = (handle, moves) => {
  handle.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 300, pointerId: 7 });
  for (const [dx, dy] of moves) {
    handle.dispatch('pointermove', { clientX: 500 + dx, clientY: 300 + dy, pointerId: 7 });
  }
  const last = moves[moves.length - 1] || [0, 0];
  handle.dispatch('pointerup', { clientX: 500 + last[0], clientY: 300 + last[1], pointerId: 7 });
};

// 1. v2 / v3 migration -> v4 drops legacy w & h, keeps wrap & pretty; all 6 handles have tips
store.set('qing_kv_viewer_prefs', JSON.stringify({ v: 3, wrap: false, pretty: true, w: 512, h: 140 }));
const tdMid = makeTd();
QKV.openReadonly(tdMid, '101.37.127.207:443', { title: 'Server IP' });
assert.deepStrictEqual(prefs(), { v: 4, wrap: false, pretty: true });

let els = getEls();
assert.strictEqual(els.hL.getAttribute('data-tip'), 'W_TIP');
assert.strictEqual(els.hR.getAttribute('data-tip'), 'W_TIP');
assert.strictEqual(els.hT.getAttribute('data-tip'), 'H_TIP');
assert.strictEqual(els.hB.getAttribute('data-tip'), 'H_TIP');
assert.strictEqual(els.hSE.getAttribute('data-tip'), 'SE_TIP');
assert.strictEqual(els.hNE.getAttribute('data-tip'), 'SE_TIP');
assert.strictEqual(els.hT.getAttribute('data-tip-always'), '1');

// 2. Highlighted URL uses single-layer qkv-ro-code padding & aligns text origin
const urlBox = new El('div', doc);
urlBox.className = 'ov-url-box';
urlBox._rect = { left: 24, top: 80, width: 670, height: 36, right: 694, bottom: 116 };
const urlInner = new El('div', doc);
urlInner.className = 'ov-url-text';
urlInner._rect = { left: 36, top: 88, width: 630, height: 20, right: 666, bottom: 108 };
urlBox.appendChild(urlInner);
pane.appendChild(urlBox);
mockRoScrollHFn = () => 34;
QKV.openReadonly(urlBox, 'https://api.demo.local/v2/items/chargedStorage', {
  title: 'URL',
  html: '<span class="u">https://api.demo.local/v2/items/chargedStorage</span>',
});
els = getEls();
assert.strictEqual(els.ro.classList.contains('qkv-ro-code'), true);
assert.strictEqual(els.ov.style.left, '24px'); // textLeft(36) - (11 + 1)
assert.strictEqual(els.ov.style.top, '53px');  // textTop(88) - head(28) - padTop(6) - border(1)

// 3. Horizontal bounds: pane right edge preferred, borrows viewport when pane remaining < 320px
const longText = 'x'.repeat(200); // idealW > 700
QKV.openReadonly(tdMid, longText, { title: 'Long' });
els = getEls();
// tdMid textLeft = 120 + 12 = 132 -> idealLeft = 120; paneRight = 720 - 12 = 708 -> maxW = 588
assert.strictEqual(els.ov.style.left, '120px');
assert.strictEqual(els.ov.style.width, '588px');

const tdRight = makeTd({ left: 500, top: 200, width: 180, height: 28, right: 680, bottom: 228 });
QKV.openReadonly(tdRight, longText, { title: 'RightCol' });
els = getEls();
// paneRight(708) - idealLeft(500) = 208 < 320 -> borrow viewport right (1280 - 12 = 1268) -> maxW = 768
assert.strictEqual(els.ov.style.left, '500px');
assert.strictEqual(els.ov.style.width, '768px');

// 4. Short content stays compact at MIN_VIEWER_W=320 & custom resize does not persist across opens
mockRoScrollHFn = () => 32;
QKV.openReadonly(tdMid, '101.37.127.207:443', { title: 'IP' });
els = getEls();
assert.strictEqual(els.ov.style.width, '320px');
assert.strictEqual(els.ov.offsetHeight, 62);
drag(els.hR, [[180, 0]]);
assert.strictEqual(els.ov.style.width, '500px');
assert.deepStrictEqual(prefs(), { v: 4, wrap: false, pretty: true }); // no w/h persisted
QKV.openReadonly(tdMid, '101.37.127.207:443', { title: 'IP' });
els = getEls();
assert.strictEqual(els.ov.style.width, '320px');

// 5. Compressing multi-line content from bottom upward NEVER rebounds & NEVER moves top
mockRoScrollHFn = () => 230; // naturalH = 260
QKV.openReadonly(tdMid, 'line1\nline2\nline3\nline4\nline5', { title: 'Multi' });
els = getEls();
const origTop = els.ov.style.top;
assert.strictEqual(els.ov.offsetHeight, 260);
drag(els.hB, [[0, -190]]); // 260 - 190 = 70
assert.strictEqual(els.ov.classList.contains('qkv-custom-h'), true);
assert.strictEqual(els.ov.style.height, '70px');
assert.strictEqual(els.ov.style.top, origTop);

// 6. Short content stretched to 200px then dragged back to naturalH (62..70) snaps quietly without moving top
mockRoScrollHFn = () => 32; // naturalH = 62
QKV.openReadonly(tdMid, '101.37.127.207:443', { title: 'IP' });
els = getEls();
const shortTop = els.ov.style.top;
drag(els.hB, [[0, 138]]); // 62 + 138 = 200
assert.strictEqual(els.ov.style.height, '200px');
assert.strictEqual(els.ov.style.top, shortTop);
drag(els.hB, [[0, -132]]); // 200 - 132 = 68 (within naturalH 64 + 8) -> quiet snap
assert.strictEqual(els.ov.classList.contains('qkv-custom-h'), false);
assert.strictEqual(els.ov.style.height, '');
assert.strictEqual(els.ov.style.top, shortTop);

// 7. Bottom row (availBelow < 140) grows upward with bottom anchor & top handle locks bottom edge
const tdBottom = makeTd({ left: 120, top: 730, width: 200, height: 28, right: 320, bottom: 758 });
mockRoScrollHFn = () => 170; // naturalH = 200
QKV.openReadonly(tdBottom, 'bottom\nmulti\nline', { title: 'Bottom' });
els = getEls();
assert.strictEqual(els.ov.classList.contains('qkv-grow-up'), true);
const bottomEdge0 = parseFloat(els.ov.style.top) + els.ov.offsetHeight;
assert.strictEqual(bottomEdge0, 762); // anchorBottom = 758 + 4
drag(els.hT, [[0, -100]]); // pull top edge upward by 100 -> height 200 -> 300, bottom stays 762
assert.strictEqual(els.ov.style.height, '300px');
assert.strictEqual(parseFloat(els.ov.style.top) + parseFloat(els.ov.style.height), 762);

// 8. Horizontal resize reflows height dynamically while locking anchor edge
mockRoScrollHFn = (w) => (w < 420 ? 150 : 60);
QKV.openReadonly(tdBottom, longText, { title: 'ReflowUp' });
els = getEls();
// initial width = 588 -> body=60 -> total=90, anchorBottom=762 -> top=672
assert.strictEqual(els.ov.offsetHeight, 90);
assert.strictEqual(parseFloat(els.ov.style.top), 672);
drag(els.hR, [[-240, 0]]); // width 588 -> 348 (< 420) -> body=150 -> total=180, top adjusts to 582 keeping bottom=762
assert.strictEqual(els.ov.style.width, '348px');
assert.strictEqual(els.ov.offsetHeight, 180);
assert.strictEqual(parseFloat(els.ov.style.top), 582);

// 9. SE & NE vertical deadzone (<6px) only adjusts width; double-click resets per axis
mockRoScrollHFn = () => 32;
QKV.openReadonly(tdMid, 'short', { title: 'IP' });
els = getEls();
drag(els.hSE, [[120, 4]]);
assert.strictEqual(els.ov.style.width, '440px');
assert.strictEqual(els.ov.classList.contains('qkv-custom-h'), false);
drag(els.hSE, [[40, 100]]);
assert.strictEqual(els.ov.style.width, '480px');
assert.strictEqual(els.ov.classList.contains('qkv-custom-h'), true);
els.hR.dispatch('dblclick'); // resets width only, keeps custom height
assert.strictEqual(els.ov.style.width, '320px');
assert.strictEqual(els.ov.classList.contains('qkv-custom-h'), false); // positionViewer recomputes via max-height cap
els.hB.dispatch('dblclick'); // resets height cap back to auto
assert.strictEqual(els.ov.style.height, '');
`

	cmd := exec.Command(nodeBin, "-e", script, jsPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node QKVOverlay behavior test failed: %v\n%s", err, string(out))
	}
}

func TestQKVOverlay_FindContractAndBehavior(t *testing.T) {
	tabsJS := string(embedOf(t, "web/js/detail_body_tabs.js"))
	detailCSS := string(embedOf(t, "web/css/detail_rules.css"))
	toastJS := string(embedOf(t, "web/js/toast_search_save.js"))
	qmenuJS := string(embedOf(t, "web/js/qmenu.js"))

	for _, must := range []string{
		`data-qkv-act="find"`,
		`qkv-find qfind qfind-dock`,
		`data-qkv-find-in="1"`,
		`data-qkv-find-hex="1"`,
		`function highlightTextUnits(`,
		`function parseHexBytesQuery(`,
		`function openFind(`,
		`function closeFind(`,
		`function handleEscape(`,
		`isFindOpen:`,
	} {
		if !strings.Contains(tabsJS, must) {
			t.Fatalf("detail_body_tabs.js missing %q", must)
		}
	}
	for _, mustCSS := range []string{
		`#qkvOverlay .qkv-find.show{`,
		`#qkvOverlay .qkv-hxb.hit,#qkvOverlay .qkv-hxa.hit{`,
		`#qkvOverlay .qkv-hxb.hit-cur,#qkvOverlay .qkv-hxa.hit-cur{`,
	} {
		if !strings.Contains(detailCSS, mustCSS) {
			t.Fatalf("detail_rules.css missing %q", mustCSS)
		}
	}
	if !strings.Contains(toastJS, `QKVOverlay.openFind()`) {
		t.Fatalf("toast_search_save.js must route Ctrl+F to QKVOverlay.openFind() first")
	}
	if !strings.Contains(qmenuJS, `QKVOverlay.handleEscape()`) {
		t.Fatalf("qmenu.js must delegate top qkvOverlay Escape to QKVOverlay.handleEscape()")
	}

	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available in PATH")
	}
	jsPath, err := filepath.Abs(filepath.Join("web", "js", "detail_body_tabs.js"))
	if err != nil {
		t.Fatalf("Abs: %v", err)
	}

	script := `
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

class Style {
  constructor() { this._m = new Map(); }
  setProperty(k, v) { this._m.set(k, String(v)); }
  getPropertyValue(k) { return this._m.has(k) ? this._m.get(k) : ''; }
  removeProperty(k) { this._m.delete(k); }
  get height() { return this.getPropertyValue('height'); }
  get width() { return this.getPropertyValue('width'); }
  get left() { return this.getPropertyValue('left'); }
  get top() { return this.getPropertyValue('top'); }
  get maxHeight() { return this.getPropertyValue('max-height'); }
}

class TextNode {
  constructor(v) {
    this.nodeType = 3;
    this.nodeValue = String(v == null ? '' : v);
    this.parentNode = null;
  }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get textContent() { return this.nodeValue; }
}

class Frag {
  constructor() { this.nodeType = 11; this.childNodes = []; }
  appendChild(c) { this.childNodes.push(c); return c; }
}

function decodeEnt(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function parseMiniHTML(html, doc) {
  const root = new El('div', doc);
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-z0-9-]+)>|<([a-z0-9-]+)([^>]*)>|([^<]+)/gi;
  const voids = new Set(['input', 'br', 'hr', 'img']);
  let m;
  while ((m = re.exec(html))) {
    const cur = stack[stack.length - 1];
    if (m[1]) {
      if (stack.length > 1) stack.pop();
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = new El(tag, doc);
      const attrStr = m[3] || '';
      const attrRe = /([a-z0-9:_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/gi;
      let am;
      while ((am = attrRe.exec(attrStr))) {
        const k = am[1];
        if (!k || k === '/') continue;
        const val = am[2] !== undefined ? decodeEnt(am[2]) : (am[3] !== undefined ? decodeEnt(am[3]) : '');
        if (k === 'class') el.className = val;
        else if (k === 'hidden') el.hidden = true;
        else if (k === 'disabled') el.disabled = true;
        else el.setAttribute(k, val);
      }
      cur.appendChild(el);
      if (!voids.has(tag) && !/\/\s*$/.test(attrStr)) stack.push(el);
    } else if (m[4]) {
      cur.appendChild(new TextNode(decodeEnt(m[4])));
    }
  }
  return root.childNodes;
}

class El {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = String(tag || 'DIV').toUpperCase();
    this._doc = doc;
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = {};
    this.style = new Style();
    this._classSet = new Set();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.isConnected = true;
    this._listeners = {};
    this._rect = null;
    this._scrolledCount = 0;
    this.classList = {
      add: (...cs) => cs.forEach(c => c && this._classSet.add(c)),
      remove: (...cs) => cs.forEach(c => this._classSet.delete(c)),
      contains: (c) => this._classSet.has(c),
      toggle: (c, force) => {
        const has = this._classSet.has(c);
        const next = force === undefined ? !has : !!force;
        if (next) this._classSet.add(c); else this._classSet.delete(c);
        return next;
      }
    };
  }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  set className(v) { this._classSet = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return Array.from(this._classSet).join(' '); }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) {
    this.childNodes = [];
    const s = String(v == null ? '' : v);
    if (s) this.appendChild(new TextNode(s));
  }
  set innerHTML(v) {
    this.childNodes = [];
    const s = String(v == null ? '' : v);
    if (!s) return;
    for (const n of parseMiniHTML(s, this._doc)) this.appendChild(n);
  }
  get innerHTML() { return this.textContent; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) {
    if (c && c.nodeType === 11) {
      for (const ch of c.childNodes.slice()) this.appendChild(ch);
      return c;
    }
    c.parentNode = this;
    this.childNodes.push(c);
    return c;
  }
  replaceChild(newNode, oldNode) {
    const idx = this.childNodes.indexOf(oldNode);
    if (idx < 0) return oldNode;
    const list = newNode && newNode.nodeType === 11 ? newNode.childNodes.slice() : [newNode];
    for (const item of list) item.parentNode = this;
    this.childNodes.splice(idx, 1, ...list);
    oldNode.parentNode = null;
    return oldNode;
  }
  normalize() {
    for (let i = 0; i < this.childNodes.length - 1; ) {
      const a = this.childNodes[i], b = this.childNodes[i + 1];
      if (a.nodeType === 3 && b.nodeType === 3) {
        a.nodeValue += b.nodeValue;
        this.childNodes.splice(i + 1, 1);
      } else {
        i++;
      }
    }
  }
  addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); }
  dispatch(ev, evtObj) {
    const arr = (this._listeners[ev] || []).slice();
    const payload = Object.assign({
      preventDefault() {},
      stopPropagation() {},
      target: this,
    }, evtObj || {});
    for (const fn of arr) fn(payload);
    if (this.parentElement && ev === 'keydown') this.parentElement.dispatch(ev, payload);
  }
  focus() { this._doc.activeElement = this; }
  blur() { if (this._doc.activeElement === this) this._doc.activeElement = null; }
  select() { this._selected = true; }
  scrollIntoView() { this._scrolledCount++; }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  _matchesSingle(sel) {
    sel = sel.trim();
    const tagCls = sel.match(/^([a-z0-9_-]+)\.([a-z0-9_-]+)$/i);
    if (tagCls) return this.tagName === tagCls[1].toUpperCase() && this.classList.contains(tagCls[2]);
    const attrM = sel.match(/^\[([a-z0-9_-]+)="([^"]+)"\]$/i);
    if (attrM) return this.getAttribute(attrM[1]) === attrM[2];
    const attrOnly = sel.match(/^\[([a-z0-9_-]+)\]$/i);
    if (attrOnly) return this.getAttribute(attrOnly[1]) !== null;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }
  closest(sel) {
    const parts = sel.split(',').map(s => s.trim());
    let cur = this;
    while (cur) {
      if (cur.nodeType === 1 && parts.some(p => cur._matchesSingle(p))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const parts = sel.split(',').map(s => s.trim());
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (parts.some(p => c._matchesSingle(p))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get offsetWidth() { return this.id === 'qkvOverlay' ? (parseFloat(this.style.width) || 320) : 200; }
  get clientWidth() { return this.offsetWidth; }
  get offsetHeight() {
    if (this.classList.contains('qkv-head')) return 28;
    if (this.classList.contains('qkv-find')) return this.classList.contains('show') ? 34 : 0;
    if (this.classList.contains('qkv-ro')) {
      const mh = parseFloat(this.style.getPropertyValue('max-height'));
      return !isNaN(mh) ? Math.min(200, mh) : 200;
    }
    if (this.id === 'qkvOverlay') {
      const h = parseFloat(this.style.getPropertyValue('height'));
      if (!isNaN(h)) return h;
      const fb = this.querySelector('.qkv-find');
      const ro = this.querySelector('.qkv-ro');
      return 30 + (fb ? fb.offsetHeight : 0) + (ro ? ro.offsetHeight : 0);
    }
    return 0;
  }
  get clientHeight() { return this.id === 'qkvOverlay' ? Math.max(0, this.offsetHeight - 2) : this.offsetHeight; }
  get scrollHeight() { return this.classList.contains('qkv-ro') ? 200 : 0; }
  getBoundingClientRect() {
    if (this.id === 'qkvWidthProbe') return { left: -99999, top: -99999, width: this.textContent.length * 8, height: 20, right: 0, bottom: 0 };
    if (this._rect) return this._rect;
    return { left: 120, top: 180, width: 200, height: 28, right: 320, bottom: 208 };
  }
}

const doc = {
  body: null,
  activeElement: null,
  createElement(tag) { return new El(tag, doc); },
  createTextNode(s) { return new TextNode(s); },
  createDocumentFragment() { return new Frag(); },
  createTreeWalker(root, _what, filter) {
    const list = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) {
          if (!filter || filter.acceptNode(c) === 1) list.push(c);
        } else if (c.nodeType === 1) {
          walk(c);
        }
      }
    };
    walk(root);
    let idx = 0;
    return { nextNode() { return idx < list.length ? list[idx++] : null; } };
  },
  getElementById(id) { return doc.body.children.find(c => c.id === id) || null; },
  createRange() { return { selectNodeContents() {} }; },
};
doc.body = new El('body', doc);

const store = new Map();
const sandbox = {
  window: null,
  document: doc,
  NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  innerWidth: 1280,
  innerHeight: 800,
  getComputedStyle: () => ({ paddingLeft: '12px', paddingTop: '7px', borderLeftWidth: '0px', borderTopWidth: '0px', lineHeight: '20px' }),
  localStorage: {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
  addEventListener() {},
  requestAnimationFrame(fn) { fn(); },
  getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {}, toString() { return ''; } }),
  TextEncoder, TextDecoder,
  esc: (s) => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'),
  qSvg: (n) => '<svg data-i="' + n + '"></svg>',
  QI18N: { t: (k) => k },
  LAYER: { reg() {}, sync() {} },
  QMOTION: null,
  setTimeout: (fn) => { fn(); return 1; },
  clearTimeout() {},
};
sandbox.window = sandbox;

const src = fs.readFileSync(process.argv[1], 'utf8');
const start = src.indexOf('window.QKVOverlay = (function(){');
const end = src.indexOf('// ==================== 共享 DevTools 风格脚本控制台视图');
vm.runInNewContext(src.slice(start, end), sandbox);

const QKV = sandbox.window.QKVOverlay;
const td = new El('td', doc);
td._rect = { left: 120, top: 180, width: 200, height: 28, right: 320, bottom: 208 };
doc.body.appendChild(td);

// 1. JSON pretty view: cross-token search ("type": "1") counts as 1 hit & highlights all spans
const jsonStr = JSON.stringify({ type: '1', brand: 'kbtc', flag: '1' });
QKV.openReadonly(td, jsonStr, { title: 'data', defaultPretty: true });
const ov = doc.getElementById('qkvOverlay');
const topBefore = ov.style.top;
const findBar = ov.querySelector('.qkv-find');
const findIn = ov.querySelector('[data-qkv-find-in="1"]');
const findCnt = ov.querySelector('[data-qkv-find-cnt="1"]');
const findAa = ov.querySelector('[data-qkv-find-aa="1"]');
const findRe = ov.querySelector('[data-qkv-find-re="1"]');
const findHex = ov.querySelector('[data-qkv-find-hex="1"]');
const findNext = ov.querySelector('[data-qkv-find-next="1"]');
const findBtn = ov.querySelector('[data-qkv-act="find"]');

assert.strictEqual(QKV.openFind(), true);
assert.strictEqual(QKV.isFindOpen(), true);
assert.strictEqual(findBar.classList.contains('show'), true);
assert.strictEqual(findBtn.classList.contains('is-on'), true);
assert.strictEqual(ov.style.top, topBefore); // zero vertical jump when opening find bar
assert.strictEqual(findHex.hidden, true);
assert.strictEqual(doc.activeElement, findIn);

findIn.value = '"type": "1"';
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, '1/1');
const curMarks = ov.querySelectorAll('mark.search-mark').filter(m => m.classList.contains('cur'));
assert(curMarks.length >= 2, 'cross-token match should wrap multiple spans under same hit');
assert.strictEqual(curMarks.map(m => m.textContent).join(''), '"type": "1"');

// 2. Multiple hits + Enter / Shift+Enter / F3 navigation + case sensitivity + regex validation
findIn.value = '"1"';
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, '1/2');
findIn.dispatch('keydown', { key: 'Enter' });
assert.strictEqual(findCnt.textContent, '2/2');
ov.dispatch('keydown', { key: 'F3', shiftKey: true });
assert.strictEqual(findCnt.textContent, '1/2');
findNext.onclick({ stopPropagation() {} });
assert.strictEqual(findCnt.textContent, '2/2');

findIn.value = 'KBTC';
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, '1/1');
findAa.onclick({ stopPropagation() {} });
assert.strictEqual(findCnt.textContent, 'common.no_results');
findAa.onclick({ stopPropagation() {} });
assert.strictEqual(findCnt.textContent, '1/1');

findRe.onclick({ stopPropagation() {} });
findIn.value = '[unclosed';
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, 'ex.regex_invalid');
findRe.onclick({ stopPropagation() {} });

// 3. Toggling pretty keeps find bar open & recomputes hits; switching to Binary shows Hex mode
findIn.value = 'kbtc';
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, '1/1');
ov.querySelector('[data-qkv-act="pretty"]').onclick({ stopPropagation() {} });
assert.strictEqual(QKV.isFindOpen(), true);
assert.strictEqual(findCnt.textContent, '1/1');

const fmtBtn = ov.querySelector('[data-qkv-act="fmt"]');
fmtBtn.onclick({ stopPropagation() {} });
const fmtMenu = doc.getElementById('qkvFmtMenu');
const binItem = fmtMenu.querySelector('[data-qkv-fmt="binary"]');
binItem.onclick({ stopPropagation() {} });
assert.strictEqual(findHex.hidden, false);
assert.strictEqual(findCnt.textContent, '1/1'); // UTF-8 text search in Binary highlights 'kbtc'
assert.strictEqual(ov.querySelectorAll('.qkv-hxb').filter(e => e.classList.contains('hit-cur')).length, 4);
assert.strictEqual(ov.querySelectorAll('.qkv-hxa').filter(e => e.classList.contains('hit-cur')).length, 4);

// Hex byte mode hides Aa/.* and parses 0x/spaced bytes
findHex.onclick({ stopPropagation() {} });
assert.strictEqual(findAa.hidden, true);
assert.strictEqual(findRe.hidden, true);
findIn.value = '0x6b 62 74 63'; // "kbtc"
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, '1/1');
assert.strictEqual(ov.querySelectorAll('.qkv-hxb').filter(e => e.classList.contains('hit-cur')).length, 4);
findIn.value = 'ZZ';
findIn.dispatch('input');
assert.strictEqual(findCnt.textContent, 'detail.find_hex_invalid');

// 4. Two-step Escape: first closes find bar & restores focus to body; second returns false for overlay close
assert.strictEqual(QKV.handleEscape(), true);
assert.strictEqual(QKV.isFindOpen(), false);
assert.strictEqual(findBar.classList.contains('show'), false);
assert.strictEqual(ov.querySelectorAll('.qkv-hxb').filter(e => e.classList.contains('hit')).length, 0);
assert.strictEqual(doc.activeElement, ov.querySelector('.qkv-ro'));
assert.strictEqual(QKV.handleEscape(), false);

// 5. Opening another cell resets find state
QKV.openFind();
findIn.value = 'kbtc';
findIn.dispatch('input');
assert.strictEqual(QKV.isFindOpen(), true);
const td2 = new El('td', doc);
doc.body.appendChild(td2);
QKV.openReadonly(td2, 'plain hello world', { title: 'other' });
assert.strictEqual(QKV.isFindOpen(), false);
`

	cmd := exec.Command(nodeBin, "-e", script, jsPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node QKVOverlay find test failed: %v\n%s", err, string(out))
	}
}
