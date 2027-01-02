import { describe, expect, it, vi } from 'vitest';
import type { EditorState } from '@codemirror/state';
import type { Tree } from '@lezer/common';
import {
  analyzePythonDoc,
  buildSymbolMapAtPos,
  extractLezerFallbackDiagnostics,
  findActiveCall,
  formatBackendDiagMessage,
  getCompletionOptions,
  getHoverInfo,
  getSignatureHelp,
  inferExprType,
  isPosInCommentOrStringRegex,
  jumpToNextDiagnostic,
  normTypeName,
  PY_INTEL_SCHEMA,
  PY_INTEL_SNIPPETS,
  resolveChain,
  splitSignatureParams,
  summarizeDiagnostics,
} from './python-intellisense';
import {
  diffHeaderPairs,
  isExternalScript,
  managedScriptName,
  normalizeHeaderPairs,
  truncBody,
} from './script-api';

const SAMPLE_SCRIPT = [
  'import json as j',
  'from mitmproxy import http, ctx',
  '',
  'def request(flow: http.HTTPFlow) -> None:',
  '    hdrs = flow.request.headers',
  '    body_text = flow.request.text',
  '    data = j.loads(body_text)',
  '    ctx.log.info("ok")',
  '',
  'class MyAddon:',
  '    def response(self, flow):',
  '        resp = flow.response',
  '        resp.headers.get("content-type", "")',
].join('\n');

describe('PY_INTEL_SCHEMA', () => {
  it('defines mitmproxy shim modules and core classes', () => {
    expect(Object.keys(PY_INTEL_SCHEMA.modules).sort()).toEqual([
      'mitmproxy',
      'mitmproxy.ctx',
      'mitmproxy.http',
    ]);
    expect(Object.keys(PY_INTEL_SCHEMA.classes).sort()).toEqual([
      'HTTPFlow',
      'Headers',
      'Request',
      'Response',
      '_CtxLogger',
      '_QueryProxy',
    ]);
    expect(PY_INTEL_SCHEMA.classes.Request.properties.headers.type).toBe('Headers');
    expect(PY_INTEL_SCHEMA.classes.Response.methods.make.classmethod).toBe(true);
    expect(PY_INTEL_SNIPPETS.map((s) => s.label)).toEqual([
      'defreq',
      'defresp',
      'mockjson',
      'patchjson',
      'addon',
    ]);
  });
});

describe('analyzePythonDoc & symbol/type inference', () => {
  it('normalizes mitmproxy and python types', () => {
    expect(normTypeName('http.HTTPFlow')).toBe('HTTPFlow');
    expect(normTypeName('mitmproxy.http.Response')).toBe('Response');
    expect(normTypeName('Dict[str, Any]')).toBe('dict');
    expect(normTypeName('List[str]')).toBe('list');
    expect(normTypeName('Query')).toBe('_QueryProxy');
    expect(normTypeName('bytearray')).toBe('bytes');
  });

  it('tracks imports, hook params, addon methods, and inferred locals', () => {
    const analysis = analyzePythonDoc(SAMPLE_SCRIPT);
    expect(analysis.imports.j).toMatchObject({ kind: 'module', ref: 'json' });
    expect(analysis.imports.http).toMatchObject({ kind: 'module', ref: 'mitmproxy.http' });
    expect(analysis.imports.ctx).toMatchObject({ kind: 'module', ref: 'mitmproxy.ctx' });
    expect(analysis.topDefs.request).toMatchObject({ kind: 'func', name: 'request' });
    expect(analysis.topDefs.MyAddon).toMatchObject({ kind: 'class', name: 'MyAddon' });

    const reqPos = SAMPLE_SCRIPT.indexOf('ctx.log.info');
    const reqCtx = buildSymbolMapAtPos(SAMPLE_SCRIPT, reqPos);
    expect(reqCtx.map.flow.type).toBe('HTTPFlow');
    expect(reqCtx.map.hdrs.type).toBe('Headers');
    expect(reqCtx.map.body_text.type).toBe('str');
    expect(reqCtx.map.data.type).toBe('dict');

    const addonPos = SAMPLE_SCRIPT.indexOf('resp.headers.get');
    const addonCtx = buildSymbolMapAtPos(SAMPLE_SCRIPT, addonPos);
    expect(addonCtx.map.flow.type).toBe('HTTPFlow');
    expect(addonCtx.map.resp.type).toBe('Response');
  });

  it('resolves dotted chains and infers literal/call expression types', () => {
    const ctx = buildSymbolMapAtPos(SAMPLE_SCRIPT, SAMPLE_SCRIPT.indexOf('ctx.log.info'));
    expect(resolveChain('flow.request.headers.get', ctx.map)).toMatchObject({
      kind: 'method',
      name: 'get',
      returns: 'str',
    });
    expect(resolveChain('http.Response.make', ctx.map)).toMatchObject({
      kind: 'classmethod',
      name: 'make',
      returns: 'Response',
    });
    expect(inferExprType('{"a": 1}', ctx.map)).toBe('dict');
    expect(inferExprType('[1, 2]', ctx.map)).toBe('list');
    expect(inferExprType('b"bytes"', ctx.map)).toBe('bytes');
    expect(inferExprType('"hello"', ctx.map)).toBe('str');
    expect(inferExprType('flow.response.json()', ctx.map)).toBe('dict');
  });
});

describe('getCompletionOptions', () => {
  it('completes mitmproxy import members and module names', () => {
    const src1 = 'from mitmproxy.http import ';
    const r1 = getCompletionOptions(src1, src1.length, true);
    expect(r1?.options.map((o) => o.label)).toEqual(
      expect.arrayContaining(['HTTPFlow', 'Request', 'Response', 'Headers']),
    );

    const src2 = 'from mitm';
    const r2 = getCompletionOptions(src2, src2.length, false);
    expect(r2?.options.map((o) => o.label)).toEqual(
      expect.arrayContaining(['mitmproxy', 'mitmproxy.http', 'mitmproxy.ctx']),
    );

    const src3 = 'import js';
    const r3 = getCompletionOptions(src3, src3.length, false);
    expect(r3?.options.map((o) => o.label)).toContain('json');
  });

  it('completes dot-chain members for flow.request, headers, ctx.log, and stdlib', () => {
    const code = 'from mitmproxy import http, ctx\nimport json\ndef request(flow):\n    flow.request.';
    const res = getCompletionOptions(code, code.length, false);
    const labels = res?.options.map((o) => o.label) ?? [];
    expect(labels).toEqual(expect.arrayContaining(['headers', 'method', 'url', 'query', 'json', 'set_text']));

    const hdrCode = 'def request(flow):\n    flow.request.headers.';
    const hdrRes = getCompletionOptions(hdrCode, hdrCode.length, false);
    expect(hdrRes?.options.map((o) => o.label)).toEqual(expect.arrayContaining(['get', 'add', 'pop', 'to_pairs']));

    const ctxCode = 'from mitmproxy import ctx\nctx.log.';
    const ctxRes = getCompletionOptions(ctxCode, ctxCode.length, false);
    expect(ctxRes?.options.map((o) => o.label)).toEqual(expect.arrayContaining(['info', 'warn', 'error', 'debug']));
  });

  it('suppresses implicit completions inside comments and strings', () => {
    const cmt = '# flow.request.';
    expect(isPosInCommentOrStringRegex(cmt, cmt.length)).toBe(true);
    expect(getCompletionOptions(cmt, cmt.length, false)).toBeNull();

    const str = 'x = "flow.request.';
    expect(isPosInCommentOrStringRegex(str, str.length)).toBe(true);
    expect(getCompletionOptions(str, str.length, false)).toBeNull();
  });

  it('includes local symbols, snippets, builtins, stdlib, and keywords', () => {
    const code = 'from mitmproxy import http\ndef request(flow):\n    de';
    const res = getCompletionOptions(code, code.length, false);
    const labels = res?.options.map((o) => o.label) ?? [];
    expect(labels).toEqual(expect.arrayContaining(['flow', 'defreq', 'defresp', 'mockjson', 'dict', 'json', 'def']));
  });
});

describe('getHoverInfo & signature help', () => {
  it('returns hover docs for mitmproxy shim members and stdlib', () => {
    const pos = SAMPLE_SCRIPT.indexOf('headers') + 2;
    const hover = getHoverInfo(SAMPLE_SCRIPT, pos);
    expect(hover).not.toBeNull();
    expect(hover?.sig).toContain('Headers');
    expect(hover?.kind).toBe('property');

    const logPos = SAMPLE_SCRIPT.indexOf('ctx.log.info') + 9;
    const logHover = getHoverInfo(SAMPLE_SCRIPT, logPos);
    expect(logHover?.sig).toContain('info(');
    expect(logHover?.kind).toBe('method');
  });

  it('finds active call with nested calls and highlights argument index', () => {
    const line = 'resp.headers.get(foo(1, 2), "default")';
    const arg0 = findActiveCall(line, line.indexOf('foo'));
    expect(arg0).toMatchObject({ callee: 'resp.headers.get', argIndex: 0 });

    const arg1 = findActiveCall(line, line.indexOf('"default"'));
    expect(arg1).toMatchObject({ callee: 'resp.headers.get', argIndex: 1 });

    expect(findActiveCall('if (a == 1)', 6)).toBeNull();
    expect(findActiveCall('def request(flow)', 14)).toBeNull();
  });

  it('splits signature params safely and returns signature help info', () => {
    expect(splitSignatureParams('make(status_code=200, content=b"", headers=None) -> Response')).toEqual({
      head: 'make(',
      params: ['status_code=200', 'content=b""', 'headers=None'],
      tail: ') -> Response',
    });

    const code = 'from mitmproxy import http\nhttp.Response.make(200, ';
    const help = getSignatureHelp(code, code.length);
    expect(help).not.toBeNull();
    expect(help?.argIndex).toBe(1);
    expect(help?.parsed.params[1]).toBe('content=b""');
  });
});

describe('diagnostics helpers', () => {
  it('formats backend diagnostic messages and summarizes severities', () => {
    expect(formatBackendDiagMessage({ code: 'syntax_error', message: 'invalid syntax' })).toContain('invalid syntax');
    expect(
      formatBackendDiagMessage({
        code: 'unsupported_mitmproxy',
        message: '',
        params: { name: 'mitmproxy.addonmanager' },
      }),
    ).toContain('mitmproxy.addonmanager');

    expect(
      summarizeDiagnostics([
        { severity: 'error' },
        { severity: 'warning' },
        { severity: 'error' },
        { severity: 'info' },
      ]),
    ).toEqual({ errors: 2, warnings: 1, total: 4 });
  });

  it('extracts one fallback diagnostic per error line from Lezer tree', () => {
    const src = 'def broken(\n  return 1\n';
    const fakeState = {
      doc: {
        length: src.length,
        lineAt(pos: number) {
          const lineNo = src.slice(0, pos).split('\n').length;
          return { number: lineNo };
        },
        sliceString(from: number, to: number) {
          return src.slice(from, to);
        },
      },
    } as unknown as EditorState;

    const nodes = [
      { from: 11, to: 11, type: { isError: true } },
      { from: 10, to: 11, type: { isError: true } }, // same line 1 -> deduplicated
      { from: 14, to: 20, type: { isError: true } }, // line 2
    ];
    const fakeTree = {
      cursor() {
        return {
          iterate(cb: (n: { from: number; to: number; type: { isError: boolean } }) => void) {
            nodes.forEach(cb);
          },
        };
      },
    } as unknown as Tree;

    const diags = extractLezerFallbackDiagnostics(fakeState, () => fakeTree);
    expect(diags).toHaveLength(2);
    expect(diags[0]).toMatchObject({ severity: 'error', source: 'lezer' });
  });

  it('cycles through diagnostics with jumpToNextDiagnostic', () => {
    const dispatch = vi.fn();
    const focus = vi.fn();
    const view = {
      state: { selection: { main: { head: 10 } } },
      dispatch,
      focus,
    };
    const diags = [
      { from: 2, to: 5 },
      { from: 20, to: 24 },
    ];
    expect(jumpToNextDiagnostic(view, diags)).toBe(true);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ selection: { anchor: 20, head: 24 } }));
    expect(focus).toHaveBeenCalled();

    view.state.selection.main.head = 30;
    expect(jumpToNextDiagnostic(view, diags)).toBe(true);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ selection: { anchor: 2, head: 5 } }));
  });
});

describe('script-api pure helpers', () => {
  it('distinguishes managed vs external script paths', () => {
    expect(managedScriptName('scripts/demo.py')).toBe('demo.py');
    expect(managedScriptName('scripts\\demo.py')).toBe('demo.py');
    expect(managedScriptName('demo.py')).toBe('demo.py');
    expect(managedScriptName('/Users/dev/custom.py')).toBe('');
    expect(managedScriptName('C:\\scripts\\a.py')).toBe('');
    expect(isExternalScript({ script: '/Users/dev/custom.py' })).toBe(true);
    expect(isExternalScript({ script: 'scripts/demo.py' })).toBe(false);
  });

  it('normalizes and diffs HTTP header pairs cleanly', () => {
    const norm = normalizeHeaderPairs([
      ['Content-Type', 'application/json'],
      ['X-Test', '1'],
      ['x-test', '2'],
    ]);
    expect(norm.map.get('x-test')?.vals).toEqual(['1', '2']);

    const diff = diffHeaderPairs(
      [
        ['X-Remove', 'old'],
        ['X-Mod', 'a'],
        ['X-Same', 'ok'],
      ],
      [
        ['X-Add', 'new'],
        ['X-Mod', 'b'],
        ['X-Same', 'ok'],
      ],
    );
    expect(diff).toEqual([
      { kind: 'add', text: '+ X-Add: new' },
      { kind: 'mod', text: '~ X-Mod: a -> b' },
      { kind: 'rem', text: '- X-Remove: old' },
    ]);
  });

  it('truncates long bodies safely', () => {
    expect(truncBody('short', 10)).toEqual({ text: 'short', truncated: false, total: 5 });
    expect(truncBody('0123456789abcdef', 10)).toEqual({
      text: '0123456789',
      truncated: true,
      total: 16,
    });
  });
});
