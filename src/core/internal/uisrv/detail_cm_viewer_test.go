package uisrv

import (
	"bytes"
	"os/exec"
	"path/filepath"
	"testing"
)

// TestDetailCMViewerFlatJsonFolding 验证大体积 JSON、超长行软分片及 HTTP+JSON 报文
// 在走扁平 Uint32Array 词法着色分支时，仍完整保留代码折叠能力并与小 JSON 行为一致。
func TestDetailCMViewerFlatJsonFolding(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available in PATH")
	}

	root := repoRootFromUisrv(t)
	bundlePath := filepath.Join(root, "src", "core", "internal", "uisrv", "editor.bundle.js")
	viewerPath := filepath.Join(root, "src", "core", "internal", "uisrv", "web", "js", "detail_cm_viewer.js")

	const jsTest = `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const bundlePath = process.argv[1];
const viewerPath = process.argv[2];

function makeClassList() {
  const set = new Set();
  return {
    add(...xs) { xs.forEach((x) => set.add(x)); },
    remove(...xs) { xs.forEach((x) => set.delete(x)); },
    contains(x) { return set.has(x); },
    toggle(x, f) { if (f === undefined ? !set.has(x) : f) set.add(x); else set.delete(x); },
  };
}

function makeEl(tag = 'div') {
  const attrs = Object.create(null);
  const el = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    style: {},
    attrs,
    className: '',
    classList: makeClassList(),
    parentNode: null,
    childNodes: [],
    isConnected: true,
    scrollTop: 0,
    scrollLeft: 0,
    textContent: '',
    innerHTML: '',
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(child) {
      if (child && child.parentNode && child.parentNode !== el) {
        child.parentNode.removeChild(child);
      }
      if (child) {
        child.parentNode = el;
        el.childNodes.push(child);
      }
      return child;
    },
    removeChild(child) {
      const idx = el.childNodes.indexOf(child);
      if (idx >= 0) el.childNodes.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    },
    insertBefore(child) { return el.appendChild(child); },
    insertAdjacentHTML() {},
    addEventListener() {},
    removeEventListener() {},
    contains(node) {
      if (node === el) return true;
      for (const c of el.childNodes) {
        if (c === node || (c && typeof c.contains === 'function' && c.contains(node))) return true;
      }
      return false;
    },
    querySelector(sel) {
      const m = /^\[data-qd-cm-host="([^"]+)"\]$/.exec(sel);
      if (m) {
        for (const c of el.childNodes) {
          if (c && c.getAttribute && c.getAttribute('data-qd-cm-host') === m[1]) return c;
        }
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.qd-cm-shell[data-qd-cm]') {
        return el.childNodes.filter((c) => c && c.getAttribute && c.getAttribute('data-qd-cm'));
      }
      return [];
    },
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
  };
  return el;
}

const doc = {
  nodeType: 9,
  documentElement: makeEl('html'),
  head: makeEl('head'),
  body: makeEl('body'),
  createElement: (tag) => makeEl(tag),
  createElementNS: (_ns, tag) => makeEl(tag),
  createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  createDocumentFragment: () => makeEl('fragment'),
  addEventListener() {},
  removeEventListener() {},
  getSelection: () => ({ rangeCount: 0, isCollapsed: true }),
  activeElement: null,
  styleSheets: [],
  adoptedStyleSheets: [],
};

const ctx = {
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  queueMicrotask, Promise, URL, AbortController,
  performance: { now: () => Date.now() },
  navigator: { userAgent: 'node', platform: 'Win32', maxTouchPoints: 0 },
  document: doc,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
  MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
  ResizeObserver: class { observe() {} disconnect() {} },
  IntersectionObserver: class { observe() {} disconnect() {} },
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  devicePixelRatio: 1,
  QI18N: { t: (k) => k },
  tryPrettyJSON(raw) {
    try {
      return { pretty: JSON.stringify(JSON.parse(raw), null, 2) };
    } catch (_e) {
      return null;
    }
  },
};
ctx.window = ctx;
ctx.self = ctx;
ctx.globalThis = ctx;
doc.defaultView = ctx;

vm.runInNewContext(fs.readFileSync(bundlePath, 'utf8'), ctx, { filename: 'editor.bundle.js' });

const Q = ctx.QCM;
const RealEditorView = Q.EditorView;

// Headless EditorView backed by real CM6 EditorState so foldService/foldAll/unfoldAll run unmodified.
class HeadlessEditorView {
  constructor(opts) {
    this.state = opts.state;
    this.dom = makeEl('div');
    this.scrollDOM = makeEl('div');
    this.contentDOM = makeEl('div');
    this.dom.appendChild(this.scrollDOM);
    this.scrollDOM.appendChild(this.contentDOM);
    if (opts.parent) opts.parent.appendChild(this.dom);
  }
  get viewport() {
    return { from: 0, to: this.state.doc.length };
  }
  get visibleRanges() {
    return [{ from: 0, to: this.state.doc.length }];
  }
  get viewportLineBlocks() {
    const out = [];
    for (let i = 1; i <= this.state.doc.lines; i++) {
      const ln = this.state.doc.line(i);
      out.push({ from: ln.from, to: ln.to });
    }
    return out;
  }
  lineBlockAt(pos) {
    const ln = this.state.doc.lineAt(Math.max(0, Math.min(pos, this.state.doc.length)));
    return { from: ln.from, to: ln.to };
  }
  dispatch(spec) {
    this.state = this.state.update(spec).state;
  }
  measure() {}
  requestMeasure() {}
}
HeadlessEditorView.theme = RealEditorView.theme.bind(RealEditorView);
HeadlessEditorView.editable = RealEditorView.editable;
HeadlessEditorView.lineWrapping = RealEditorView.lineWrapping;
HeadlessEditorView.scrollIntoView = RealEditorView.scrollIntoView.bind(RealEditorView);
Q.EditorView = HeadlessEditorView;

vm.runInNewContext(fs.readFileSync(viewerPath, 'utf8'), ctx, { filename: 'detail_cm_viewer.js' });

const CM = ctx.window.QDetailCM;
assert.ok(CM && CM.isReady(), 'QDetailCM must be ready');

function mountSpec(spec) {
  const html = CM.createMarker(spec);
  const m = /data-qd-cm="([^"]+)"/.exec(html);
  assert.ok(m, 'marker must contain data-qd-cm');
  const id = m[1];
  const root = makeEl('div');
  const shell = makeEl('div');
  shell.setAttribute('data-qd-cm', id);
  const host = makeEl('div');
  host.setAttribute('data-qd-cm-host', id);
  shell.appendChild(host);
  root.appendChild(shell);
  const ctrls = CM.mountAll(root, spec.slot || '');
  assert.equal(ctrls.length, 1, 'must mount 1 controller');
  return ctrls[0];
}

function queryFoldAtLine(state, lineNo) {
  const ln = state.doc.line(lineNo);
  const svcs = state.facet(Q.foldService);
  for (const svc of svcs) {
    const res = svc(state, ln.from, ln.to);
    if (res) return res;
  }
  return null;
}

function collectFolded(state) {
  const out = [];
  Q.foldedRanges(state).between(0, state.doc.length, (from, to) => out.push({ from, to }));
  return out;
}

// 1. Large formatted JSON (>64KB) with single-line empty blocks, inline objects, nested arrays,
//    and braces/escapes inside string values.
{
  const items = [];
  for (let i = 0; i < 650; i++) {
    items.push({
      id: i,
      emptyObj: {},
      emptyArr: [],
      text: 'brace { [ ] } \\"quoted\\" ' + 'x'.repeat(60),
    });
  }
  const bigObj = {
    code: 1,
    emptyTop: {},
    data: {
      meta: { count: items.length },
      items,
    },
  };
  const bigJson = JSON.stringify(bigObj, null, 2);
  assert.ok(bigJson.length > 64 * 1024, 'fixture must exceed 64KB FLAT_JSON_THRESHOLD');

  const ctrl = mountSpec({ text: bigJson, lang: 'json', prettyJson: false, wrap: false, slot: 'resp' });
  assert.equal(ctrl.flatColored, true, 'large JSON must use flat path');
  assert.ok(ctrl.flatFoldCount > 650, 'flatFoldCount must include root, data, meta, items and item objects');

  const st = ctrl.view.state;
  const rootFold = queryFoldAtLine(st, 1);
  assert.ok(rootFold, 'line 1 "{" must be foldable');
  assert.equal(bigJson[rootFold.from - 1], '{');
  assert.equal(bigJson[rootFold.to], '}');
  assert.equal(rootFold.to, bigJson.length - 1, 'root fold must close at final "}"');

  // emptyTop: {}, must NOT be foldable
  let emptyLineNo = 0;
  let dataLineNo = 0;
  let itemsLineNo = 0;
  for (let i = 1; i <= st.doc.lines; i++) {
    const txt = st.doc.line(i).text;
    if (!emptyLineNo && txt.includes('"emptyTop": {}')) emptyLineNo = i;
    if (!dataLineNo && txt.includes('"data": {')) dataLineNo = i;
    if (!itemsLineNo && txt.includes('"items": [')) itemsLineNo = i;
  }
  assert.ok(emptyLineNo > 0 && dataLineNo > 0 && itemsLineNo > 0);
  assert.equal(queryFoldAtLine(st, emptyLineNo), null, 'single-line empty object must not be foldable');

  const dataFold = queryFoldAtLine(st, dataLineNo);
  assert.ok(dataFold, '"data": { must be foldable');
  assert.equal(st.doc.sliceString(dataFold.from - 1, dataFold.from), '{');
  assert.equal(st.doc.sliceString(dataFold.to, dataFold.to + 1), '}');

  const itemsFold = queryFoldAtLine(st, itemsLineNo);
  assert.ok(itemsFold, '"items": [ must be foldable');
  assert.equal(st.doc.sliceString(itemsFold.from - 1, itemsFold.from), '[');
  assert.equal(st.doc.sliceString(itemsFold.to, itemsFold.to + 1), ']');

  // foldAll / unfoldAll must work end-to-end through CM6
  ctrl.foldAll();
  assert.ok(collectFolded(ctrl.view.state).length > 0, 'foldAll must fold ranges on large JSON');
  ctrl.unfoldAll();
  assert.equal(collectFolded(ctrl.view.state).length, 0, 'unfoldAll must clear folded ranges');

  // Same-flow detach + remount cache hit must preserve flatFoldCount and folding
  CM.detach('resp');
  const ctrl2 = mountSpec({ text: bigJson, lang: 'json', prettyJson: false, wrap: false, slot: 'resp' });
  assert.equal(ctrl2.flatColored, true);
  assert.equal(ctrl2.flatFoldCount, ctrl.flatFoldCount, 'remount cache hit must preserve flatFoldCount');
  assert.ok(queryFoldAtLine(ctrl2.view.state, 1), 'remounted view must remain foldable');
  CM.release('resp');
}

// 2. Giant string line with soft-wrap virtual chunking (>16KB single string inside formatted JSON,
//    matching a ~158KB privacy-policy response with embedded braces/quotes and Chinese text).
{
  const giantVal = ('用户隐私政策摘要 {fake} [1,2] \\"quote\\" 测试条款，继续说明。').repeat(3600);
  const payload = JSON.stringify({
    code: 1,
    msg: '请求成功',
    data: {
      id: '1721',
      consultativePresentation: giantVal,
      tail: { ok: true },
    },
  }, null, 2);
  assert.ok(payload.length > 120 * 1024, 'soft-wrap fixture must exceed 120KB');

  const ctrl = mountSpec({ text: payload, lang: 'json', prettyJson: false, wrap: true, slot: 'resp' });
  assert.equal(ctrl.flatColored, true, 'soft-chunked JSON must use flat path');
  assert.ok(ctrl._virtBreaks && ctrl._virtBreaks.length > 10, 'must activate soft-wrap virtual breaks');
  assert.equal(ctrl.flatFoldCount, 3, 'must find exactly 3 folds: root, data, tail (ignoring braces inside giant string)');
  assert.equal(ctrl.getDocText(), payload, 'getDocText must return exact original payload without synthetic newlines');

  const st = ctrl.view.state;
  const disp = st.doc.toString();
  const rootFold = queryFoldAtLine(st, 1);
  assert.ok(rootFold, 'root "{" must be foldable in soft-wrap mode');
  assert.equal(disp[rootFold.to], '}', 'root fold must end at final closing brace');
  assert.equal(rootFold.to, disp.length - 1);

  let dataLineNo = 0;
  let giantLineNo = 0;
  for (let i = 1; i <= st.doc.lines; i++) {
    const txt = st.doc.line(i).text;
    if (!dataLineNo && txt.includes('"data": {')) dataLineNo = i;
    if (!giantLineNo && txt.includes('"consultativePresentation":')) giantLineNo = i;
  }
  assert.ok(dataLineNo > 0 && giantLineNo > 0);
  assert.ok(queryFoldAtLine(st, dataLineNo), '"data": { must fold across soft-wrapped giant string');
  assert.equal(queryFoldAtLine(st, giantLineNo), null, 'giant string line with embedded braces must not become foldable');
  assert.equal(queryFoldAtLine(st, giantLineNo + 1), null, 'virtual continuation chunk must not become foldable');

  ctrl.foldAll();
  assert.ok(collectFolded(ctrl.view.state).length > 0, 'foldAll must fold soft-wrapped JSON');
  ctrl.unfoldAll();
  assert.equal(collectFolded(ctrl.view.state).length, 0);
  CM.release('resp');
}

// 3. HTTP + large JSON raw view: HTTP headers must NOT be foldable; JSON body MUST be foldable.
{
  const bodyObj = {
    status: 'ok',
    rows: Array.from({ length: 700 }, (_, i) => ({ idx: i, val: 'v'.repeat(80) })),
  };
  const bodyJson = JSON.stringify(bodyObj, null, 2);
  const httpRaw = [
    'HTTP/2 200 OK',
    'Content-Type: application/json; charset=utf-8',
    'X-Brace-Header: {not-foldable}',
    'X-Multi-Open: {',
    'X-Multi-Close: }',
    '',
    bodyJson,
  ].join('\n');

  const ctrl = mountSpec({ text: httpRaw, lang: 'http', bodyLang: 'json', prettyJson: false, wrap: false, slot: 'resp' });
  assert.equal(ctrl.flatColored, true, 'HTTP+large JSON must use flat path');
  assert.ok(ctrl.flatFoldCount > 700, 'HTTP+large JSON must record folds for JSON body');

  const st = ctrl.view.state;
  for (let ln = 1; ln <= 6; ln++) {
    assert.equal(queryFoldAtLine(st, ln), null, 'HTTP header/separator line ' + ln + ' must not be foldable');
  }
  const bodyRootFold = queryFoldAtLine(st, 7);
  assert.ok(bodyRootFold, 'JSON body start line 7 must be foldable');
  assert.equal(st.doc.sliceString(bodyRootFold.from - 1, bodyRootFold.from), '{');
  assert.equal(st.doc.sliceString(bodyRootFold.to, bodyRootFold.to + 1), '}');

  ctrl.foldAll();
  assert.ok(collectFolded(ctrl.view.state).length > 0, 'foldAll must fold HTTP JSON body');
  ctrl.unfoldAll();
  assert.equal(collectFolded(ctrl.view.state).length, 0);
  CM.release('resp');
}

// 4. Parity with Lezer Q.json() edge cases (multi-open line, JSONC comments, truncated & mismatched brackets).
{
  const edgeJson = [
    '{',
    '  // { comment brace ignored',
    '  /* multiline comment',
    '     { ignored }',
    '  */',
    '  "emptyObj": {}, "afterEmpty": {',
    '    "k": 1',
    '  },',
    '  "items": [{',
    '    "id": 1',
    '  }],',
    '  "pad": "' + 'p'.repeat(70 * 1024) + '"',
    '}',
  ].join('\n');

  const ctrl = mountSpec({ text: edgeJson, lang: 'json', prettyJson: false, wrap: false, slot: 'resp' });
  assert.equal(ctrl.flatColored, true);
  const st = ctrl.view.state;
  assert.ok(queryFoldAtLine(st, 1), 'root "{" must fold');
  assert.equal(queryFoldAtLine(st, 2), null, 'line comment with "{" must not fold');
  assert.equal(queryFoldAtLine(st, 3), null, 'block comment start must not fold');
  assert.equal(queryFoldAtLine(st, 4), null, 'block comment body with "{" must not fold');

  const afterEmptyFold = queryFoldAtLine(st, 6);
  assert.ok(afterEmptyFold, '"afterEmpty": { after single-line {} must fold');
  assert.equal(st.doc.sliceString(afterEmptyFold.from - 1, afterEmptyFold.to + 1), '{\n    "k": 1\n  }');

  const multiOpenFold = queryFoldAtLine(st, 9);
  assert.ok(multiOpenFold, '"items": [{ must fold outermost "[" matching Lezer');
  assert.equal(st.doc.sliceString(multiOpenFold.from - 1, multiOpenFold.to + 1), '[{\n    "id": 1\n  }]');

  // Truncated / malformed large JSON must not throw and should still fold valid closed inner blocks.
  const truncated = '{\n  "closed": {\n    "a": 1\n  },\n  "broken": [\n    {\n      "x": "' + 'q'.repeat(70 * 1024);
  ctrl.applyDoc(truncated, 'json', 'plain', false);
  assert.equal(ctrl.flatColored, true);
  assert.equal(queryFoldAtLine(ctrl.view.state, 1), null, 'unclosed root "{" must not produce invalid fold');
  assert.ok(queryFoldAtLine(ctrl.view.state, 2), 'closed inner object inside truncated JSON must still fold');

  // Mismatched bracket recovery
  const mismatched = '{\n  "bad": [\n    "pad": "' + 'm'.repeat(70 * 1024) + '"\n  }\n';
  ctrl.applyDoc(mismatched, 'json', 'plain', false);
  assert.ok(queryFoldAtLine(ctrl.view.state, 1), 'outer "{" should recover past unclosed inner "["');
  assert.equal(queryFoldAtLine(ctrl.view.state, 2), null, 'unclosed inner "[" must not fold');
  CM.release('resp');
}

console.log('DETAIL_CM_VIEWER_FLAT_FOLD_OK');
`

	cmd := exec.Command(nodeBin, "-e", jsTest, bundlePath, viewerPath)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		t.Fatalf("detail_cm_viewer flat JSON folding test failed: %v\n%s", err, out.String())
	}
	if !bytes.Contains(out.Bytes(), []byte("DETAIL_CM_VIEWER_FLAT_FOLD_OK")) {
		t.Fatalf("unexpected test output:\n%s", out.String())
	}
}
