/* JSON 无损解析、校验、格式化、深度展开与转义纯函数核心（无 DOM 依赖，主线程与 Worker 共用）。 */
(function(root){
  'use strict';

  const DEFAULT_MAX_DEEP_DEPTH = 8;
  const MAX_PARSE_DEPTH = 128;
  const MAX_SAFE_INT_STR = '9007199254740991';
  const ANTI_XSSI_RE = /^\s*(?:\)\]\}'\s*|for\s*\(\s*;\s*;\s*\)\s*;|while\s*\(\s*1\s*\)\s*;)/;

  // 剥离 BOM 与反 XSSI 前缀；offset 用于把解析错误偏移换算回原文位置。
  function stripPrefix(raw){
    const s = String(raw == null ? '' : raw);
    let i = 0;
    if(s.length > 0 && s.charCodeAt(0) === 0xFEFF) i = 1;
    const rest = i ? s.slice(i) : s;
    const m = ANTI_XSSI_RE.exec(rest);
    if(m) i += m[0].length;
    return { text: i ? s.slice(i) : s, offset: i };
  }

  // 剥离 JSONC 注释与尾逗号（保留行号定位能力，供编辑器与校验共用）。
  function stripJSONC(src){
    const raw = String(src == null ? '' : src);
    if(!raw) return { ok: true, text: '', offset: 0, hadComments: false, hadTrailingComma: false };
    let offset = 0;
    if(raw.charCodeAt(0) === 0xFEFF) offset = 1;
    const s = offset ? raw.slice(offset) : raw;
    const n = s.length;
    const parts = [];
    let inStr = false;
    let hadComments = false;
    let line = 1;
    let col = 1;
    const adv = function(ch){
      if(ch === '\n'){ line++; col = 1; } else { col++; }
    };
    for(let i = 0; i < n; ){
      const ch = s[i];
      if(inStr){
        parts.push(ch);
        adv(ch);
        if(ch === '\\' && i + 1 < n){
          i++;
          parts.push(s[i]);
          adv(s[i]);
          i++;
          continue;
        }
        if(ch === '"') inStr = false;
        i++;
        continue;
      }
      if(ch === '"'){
        inStr = true;
        parts.push(ch);
        adv(ch);
        i++;
        continue;
      }
      if(ch === '/' && i + 1 < n && s[i + 1] === '/'){
        hadComments = true;
        i += 2;
        col += 2;
        while(i < n && s[i] !== '\n' && s[i] !== '\r'){ i++; col++; }
        continue;
      }
      if(ch === '/' && i + 1 < n && s[i + 1] === '*'){
        hadComments = true;
        const sl = line;
        const sc = col;
        const sp = i + offset;
        i += 2;
        col += 2;
        let closed = false;
        let hasNl = false;
        while(i < n){
          if(s[i] === '*' && i + 1 < n && s[i + 1] === '/'){
            i += 2;
            col += 2;
            closed = true;
            break;
          }
          if(s[i] === '\n') hasNl = true;
          adv(s[i]);
          i++;
        }
        if(!closed){
          return { ok: false, unclosed: true, line: sl, col: sc, pos: sp, offset: offset, text: raw, hadComments: true, hadTrailingComma: false };
        }
        parts.push(hasNl ? '\n' : ' ');
        continue;
      }
      parts.push(ch);
      adv(ch);
      i++;
    }
    const noC = parts.join('');
    const out = [];
    const m = noC.length;
    inStr = false;
    let hadTrailingComma = false;
    for(let k = 0; k < m; k++){
      const c = noC[k];
      if(inStr){
        out.push(c);
        if(c === '\\' && k + 1 < m){ k++; out.push(noC[k]); continue; }
        if(c === '"') inStr = false;
        continue;
      }
      if(c === '"'){ inStr = true; out.push(c); continue; }
      if(c === ','){
        let j = k + 1;
        while(j < m && (noC[j] === ' ' || noC[j] === '\t' || noC[j] === '\r' || noC[j] === '\n')) j++;
        if(j < m && (noC[j] === '}' || noC[j] === ']')){
          hadTrailingComma = true;
          continue;
        }
      }
      out.push(c);
    }
    if(!hadComments && !hadTrailingComma){
      return { ok: true, text: s, offset: offset, hadComments: false, hadTrailingComma: false };
    }
    return { ok: true, text: out.join(''), offset: offset, hadComments: hadComments, hadTrailingComma: hadTrailingComma };
  }

  function posToLineCol(text, pos){
    const s = String(text == null ? '' : text);
    const limit = Math.max(0, Math.min(pos | 0, s.length));
    let line = 1;
    let lineStart = 0;
    for(let i = 0; i < limit; i++){
      if(s.charCodeAt(i) === 10){
        line++;
        lineStart = i + 1;
      }
    }
    return { pos: limit, line: line, column: limit - lineStart + 1 };
  }

  // 从 JSON.parse 原生异常提取行列，兼容不同 V8/WebView2 报错格式。
  function errPos(text, err){
    const s = String(text == null ? '' : text);
    const msg = String((err && err.message) || 'Invalid JSON');
    let pos = -1;
    const m = /position\s+(\d+)/i.exec(msg);
    if(m){
      pos = Number(m[1]);
    } else {
      const ml = /line\s+(\d+)\s+column\s+(\d+)/i.exec(msg);
      if(ml){
        const ln = Math.max(1, Number(ml[1]));
        const col = Math.max(1, Number(ml[2]));
        let p = 0;
        let cur = 1;
        while(cur < ln && p < s.length){
          if(s.charCodeAt(p) === 10) cur++;
          p++;
        }
        pos = p + col - 1;
      }
    }
    if(!(pos >= 0)) pos = 0;
    const lc = posToLineCol(s, pos);
    return {
      pos: lc.pos,
      line: lc.line,
      column: lc.column,
      msg: msg.replace(/\s*\(line\s+\d+\s+column\s+\d+\)\s*$/i, '').trim()
    };
  }

  // 判定 JSON 数字字面量在转 IEEE-754 Number 时是否存在精度丢失或溢出风险。
  function isRiskyNumber(raw){
    const tok = String(raw == null ? '' : raw);
    if(!tok) return false;
    const unsigned = tok[0] === '-' ? tok.slice(1) : tok;
    if(unsigned.indexOf('.') < 0 && unsigned.indexOf('e') < 0 && unsigned.indexOf('E') < 0){
      if(unsigned.length > MAX_SAFE_INT_STR.length) return true;
      if(unsigned.length === MAX_SAFE_INT_STR.length && unsigned > MAX_SAFE_INT_STR) return true;
      return false;
    }
    const eIdx = Math.max(unsigned.indexOf('e'), unsigned.indexOf('E'));
    if(eIdx >= 0){
      const expStr = unsigned.slice(eIdx + 1);
      const expAbs = (expStr[0] === '+' || expStr[0] === '-') ? expStr.slice(1) : expStr;
      const expVal = Number(expAbs);
      if(!isFinite(expVal) || expVal >= 308 || expAbs.replace(/^0+/, '').length >= 3){
        if(expVal >= 308) return true;
      }
      const mant = unsigned.slice(0, eIdx).replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
      if(mant.length >= 16) return true;
      return false;
    }
    const sig = unsigned.replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
    return sig.length >= 16;
  }

  // 扫描字符串外的数字 token（保留给 JSONC/动态模板等无法走完整 AST 解析的场景）。
  function findNumberRisk(text){
    const s = String(text == null ? '' : text);
    const n = s.length;
    let i = 0;
    let inStr = false;
    while(i < n){
      const c = s[i];
      if(inStr){
        if(c === '\\'){ i += 2; continue; }
        if(c === '"') inStr = false;
        i++;
        continue;
      }
      if(c === '"'){ inStr = true; i++; continue; }
      if(c === '-' || (c >= '0' && c <= '9')){
        let j = i;
        while(j < n && /[-+0-9.eE]/.test(s[j])) j++;
        const tok = s.slice(i, j);
        if(isRiskyNumber(tok)) return tok.slice(0, 24);
        i = j;
        continue;
      }
      i++;
    }
    return '';
  }

  function hexDigit(code){
    if(code >= 48 && code <= 57) return code - 48;
    if(code >= 65 && code <= 70) return code - 55;
    if(code >= 97 && code <= 102) return code - 87;
    return -1;
  }

  function parseHex4(s, start){
    if(start + 4 > s.length) return -1;
    let val = 0;
    for(let i = 0; i < 4; i++){
      const d = hexDigit(s.charCodeAt(start + i));
      if(d < 0) return -1;
      val = (val << 4) | d;
    }
    return val;
  }

  function normalizeIndent(indent){
    if(indent === 0 || indent === '') return '';
    if(indent === 'tab' || indent === '\t') return '\t';
    if(typeof indent === 'number' && isFinite(indent) && indent > 0){
      return ' '.repeat(Math.min(8, Math.floor(indent)));
    }
    if(typeof indent === 'string' && /^\s+$/.test(indent)) return indent;
    const n = Number(indent);
    if(isFinite(n) && n > 0) return ' '.repeat(Math.min(8, Math.floor(n)));
    return '  ';
  }

  // 无损 RFC 8259 递归下降解析：显式 AST 避免 __proto__ 污染与键重排，数字保留原始字面量。
  function parseLossless(raw, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    const orig = String(raw == null ? '' : raw);
    const strippedPrefix = o.stripPrefix !== false ? stripPrefix(orig) : { text: orig, offset: 0 };
    let src = strippedPrefix.text;
    let baseOffset = strippedPrefix.offset;
    let hadComments = false;
    let hadTrailingComma = false;

    if(o.allowComments || o.allowTrailingComma){
      const jc = stripJSONC(src);
      if(!jc.ok && jc.unclosed){
        const at = Math.min(orig.length, (jc.pos || 0) + baseOffset);
        const lc = posToLineCol(orig, at);
        return {
          ok: false,
          empty: false,
          hadPrefix: baseOffset > 0,
          hadComments: true,
          hadTrailingComma: false,
          error: { pos: lc.pos, line: lc.line, column: lc.column, msg: 'Unterminated block comment' }
        };
      }
      hadComments = !!jc.hadComments;
      hadTrailingComma = !!jc.hadTrailingComma;
      if(jc.hadComments || jc.hadTrailingComma){
        src = jc.text;
        baseOffset += jc.offset || 0;
      } else {
        src = jc.text;
        baseOffset += jc.offset || 0;
      }
    }

    const n = src.length;
    let i = 0;
    const riskyNumbers = [];
    const riskySeen = new Set();

    function fail(pos, msg){
      const err = new Error(msg);
      err._qPos = pos;
      throw err;
    }

    function skipWs(){
      while(i < n){
        const c = src.charCodeAt(i);
        if(c === 32 || c === 9 || c === 10 || c === 13) i++;
        else break;
      }
    }

    function parseString(){
      const start = i;
      if(src.charCodeAt(i) !== 34) fail(i, 'Expected string');
      i++;
      const parts = [];
      let segStart = i;
      while(i < n){
        const c = src.charCodeAt(i);
        if(c === 34){
          if(i > segStart) parts.push(src.slice(segStart, i));
          i++;
          return parts.join('');
        }
        if(c < 0x20){
          fail(i, 'Unescaped control character in string');
        }
        if(c === 92){
          if(i > segStart) parts.push(src.slice(segStart, i));
          i++;
          if(i >= n) fail(start, 'Unterminated string escape');
          const esc = src.charCodeAt(i);
          if(esc === 34){ parts.push('"'); i++; }
          else if(esc === 92){ parts.push('\\'); i++; }
          else if(esc === 47){ parts.push('/'); i++; }
          else if(esc === 98){ parts.push('\b'); i++; }
          else if(esc === 102){ parts.push('\f'); i++; }
          else if(esc === 110){ parts.push('\n'); i++; }
          else if(esc === 114){ parts.push('\r'); i++; }
          else if(esc === 116){ parts.push('\t'); i++; }
          else if(esc === 117){
            const code = parseHex4(src, i + 1);
            if(code < 0) fail(i - 1, 'Invalid Unicode escape sequence');
            i += 5;
            if(code >= 0xD800 && code <= 0xDBFF && i + 6 <= n && src.charCodeAt(i) === 92 && src.charCodeAt(i + 1) === 117){
              const low = parseHex4(src, i + 2);
              if(low >= 0xDC00 && low <= 0xDFFF){
                i += 6;
                parts.push(String.fromCharCode(code, low));
              } else {
                parts.push(String.fromCharCode(code));
              }
            } else {
              parts.push(String.fromCharCode(code));
            }
          } else {
            fail(i - 1, 'Bad escaped character in JSON');
          }
          segStart = i;
          continue;
        }
        i++;
      }
      fail(start, 'Unterminated string in JSON');
    }

    function parseNumber(){
      const start = i;
      if(src.charCodeAt(i) === 45) i++;
      if(i >= n) fail(start, 'Invalid number');
      const d0 = src.charCodeAt(i);
      if(d0 === 48){
        i++;
        if(i < n){
          const d1 = src.charCodeAt(i);
          if(d1 >= 48 && d1 <= 57) fail(start, 'Unexpected leading zero in number');
        }
      } else if(d0 >= 49 && d0 <= 57){
        i++;
        while(i < n){
          const d = src.charCodeAt(i);
          if(d >= 48 && d <= 57) i++;
          else break;
        }
      } else {
        fail(start, 'Invalid number');
      }
      if(i < n && src.charCodeAt(i) === 46){
        i++;
        if(i >= n || src.charCodeAt(i) < 48 || src.charCodeAt(i) > 57){
          fail(i, 'Unterminated fractional number');
        }
        while(i < n){
          const d = src.charCodeAt(i);
          if(d >= 48 && d <= 57) i++;
          else break;
        }
      }
      if(i < n && (src.charCodeAt(i) === 101 || src.charCodeAt(i) === 69)){
        i++;
        if(i < n && (src.charCodeAt(i) === 43 || src.charCodeAt(i) === 45)) i++;
        if(i >= n || src.charCodeAt(i) < 48 || src.charCodeAt(i) > 57){
          fail(i, 'Exponent part missing a number');
        }
        while(i < n){
          const d = src.charCodeAt(i);
          if(d >= 48 && d <= 57) i++;
          else break;
        }
      }
      const rawTok = src.slice(start, i);
      const risky = isRiskyNumber(rawTok);
      if(risky && !riskySeen.has(rawTok) && riskyNumbers.length < 32){
        riskySeen.add(rawTok);
        riskyNumbers.push(rawTok.slice(0, 32));
      }
      return { t: 'num', raw: rawTok, risky: risky };
    }

    function parseValue(depth){
      if(depth > MAX_PARSE_DEPTH) fail(i, 'JSON nesting depth exceeds limit');
      skipWs();
      if(i >= n) fail(i, 'Unexpected end of JSON input');
      const c = src.charCodeAt(i);
      if(c === 123){ // '{'
        i++;
        skipWs();
        const entries = [];
        if(i < n && src.charCodeAt(i) === 125){
          i++;
          return { t: 'obj', entries: entries };
        }
        while(i < n){
          skipWs();
          if(i >= n) fail(i, 'Expected property name or }');
          if(src.charCodeAt(i) !== 34) fail(i, 'Expected double-quoted property name');
          const key = parseString();
          skipWs();
          if(i >= n || src.charCodeAt(i) !== 58) fail(i, 'Expected : after property name');
          i++;
          const val = parseValue(depth + 1);
          entries.push([key, val]);
          skipWs();
          if(i >= n) fail(i, 'Expected , or } after property value');
          const sep = src.charCodeAt(i);
          if(sep === 44){ i++; continue; }
          if(sep === 125){ i++; return { t: 'obj', entries: entries }; }
          fail(i, 'Expected , or } in object');
        }
        fail(i, 'Unterminated object');
      }
      if(c === 91){ // '['
        i++;
        skipWs();
        const items = [];
        if(i < n && src.charCodeAt(i) === 93){
          i++;
          return { t: 'arr', items: items };
        }
        while(i < n){
          const item = parseValue(depth + 1);
          items.push(item);
          skipWs();
          if(i >= n) fail(i, 'Expected , or ] after array element');
          const sep = src.charCodeAt(i);
          if(sep === 44){ i++; continue; }
          if(sep === 93){ i++; return { t: 'arr', items: items }; }
          fail(i, 'Expected , or ] in array');
        }
        fail(i, 'Unterminated array');
      }
      if(c === 34) return { t: 'str', v: parseString() };
      if(c === 116){ // true
        if(src.slice(i, i + 4) === 'true'){ i += 4; return { t: 'bool', v: true }; }
        fail(i, 'Unexpected token');
      }
      if(c === 102){ // false
        if(src.slice(i, i + 5) === 'false'){ i += 5; return { t: 'bool', v: false }; }
        fail(i, 'Unexpected token');
      }
      if(c === 110){ // null
        if(src.slice(i, i + 4) === 'null'){ i += 4; return { t: 'null', v: null }; }
        fail(i, 'Unexpected token');
      }
      if(c === 45 || (c >= 48 && c <= 57)) return parseNumber();
      fail(i, 'Unexpected token ' + JSON.stringify(src[i]));
    }

    skipWs();
    if(i >= n){
      return {
        ok: false,
        empty: true,
        hadPrefix: baseOffset > 0,
        hadComments: hadComments,
        hadTrailingComma: hadTrailingComma,
        error: { pos: baseOffset, line: 1, column: 1, msg: 'Empty JSON input' }
      };
    }

    try{
      const ast = parseValue(0);
      skipWs();
      if(i < n){
        fail(i, 'Unexpected non-whitespace character after JSON');
      }
      return {
        ok: true,
        empty: false,
        ast: ast,
        isContainer: ast.t === 'obj' || ast.t === 'arr',
        kind: ast.t,
        hadPrefix: baseOffset > 0,
        hadComments: hadComments,
        hadTrailingComma: hadTrailingComma,
        riskyNumbers: riskyNumbers
      };
    }catch(e){
      const relPos = typeof e._qPos === 'number' ? e._qPos : i;
      const useOrig = !hadComments && !hadTrailingComma;
      const mappedPos = useOrig ? (relPos + baseOffset) : relPos;
      const lc = posToLineCol(useOrig ? orig : src, mappedPos);
      return {
        ok: false,
        empty: false,
        hadPrefix: baseOffset > 0,
        hadComments: hadComments,
        hadTrailingComma: hadTrailingComma,
        riskyNumbers: riskyNumbers,
        error: {
          pos: lc.pos,
          line: lc.line,
          column: lc.column,
          msg: (e && e.message) ? String(e.message) : 'Invalid JSON'
        }
      };
    }
  }

  function sortAstKeys(node){
    if(!node) return node;
    if(node.t === 'arr'){
      return { t: 'arr', items: node.items.map(sortAstKeys) };
    }
    if(node.t === 'obj'){
      const entries = node.entries.map(function(pair){
        return [pair[0], sortAstKeys(pair[1])];
      });
      entries.sort(function(a, b){
        return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0);
      });
      return { t: 'obj', entries: entries };
    }
    return node;
  }

  function stringifyAst(node, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    const unit = normalizeIndent(o.indent !== undefined ? o.indent : '  ');
    const pretty = unit.length > 0;
    const out = [];

    function write(nd, depth){
      if(!nd) return;
      if(nd.t === 'null'){ out.push('null'); return; }
      if(nd.t === 'bool'){ out.push(nd.v ? 'true' : 'false'); return; }
      if(nd.t === 'num'){ out.push(nd.raw); return; }
      if(nd.t === 'str'){ out.push(JSON.stringify(nd.v)); return; }
      if(nd.t === 'arr'){
        if(!nd.items.length){ out.push('[]'); return; }
        if(!pretty){
          out.push('[');
          for(let k = 0; k < nd.items.length; k++){
            if(k > 0) out.push(',');
            write(nd.items[k], depth + 1);
          }
          out.push(']');
          return;
        }
        const padIn = unit.repeat(depth + 1);
        const padOut = unit.repeat(depth);
        out.push('[\n');
        for(let k = 0; k < nd.items.length; k++){
          if(k > 0) out.push(',\n');
          out.push(padIn);
          write(nd.items[k], depth + 1);
        }
        out.push('\n', padOut, ']');
        return;
      }
      if(nd.t === 'obj'){
        if(!nd.entries.length){ out.push('{}'); return; }
        if(!pretty){
          out.push('{');
          for(let k = 0; k < nd.entries.length; k++){
            if(k > 0) out.push(',');
            out.push(JSON.stringify(nd.entries[k][0]), ':');
            write(nd.entries[k][1], depth + 1);
          }
          out.push('}');
          return;
        }
        const padIn = unit.repeat(depth + 1);
        const padOut = unit.repeat(depth);
        out.push('{\n');
        for(let k = 0; k < nd.entries.length; k++){
          if(k > 0) out.push(',\n');
          out.push(padIn, JSON.stringify(nd.entries[k][0]), ': ');
          write(nd.entries[k][1], depth + 1);
        }
        out.push('\n', padOut, '}');
      }
    }

    write(node, 0);
    return out.join('');
  }

  function looksLikeContainerText(s){
    const t = String(s == null ? '' : s).trim();
    if(t.length < 2) return false;
    const c0 = t.charCodeAt(0);
    const c1 = t.charCodeAt(t.length - 1);
    return (c0 === 123 && c1 === 125) || (c0 === 91 && c1 === 93);
  }

  function looksLikeQuotedText(s){
    const t = String(s == null ? '' : s).trim();
    return t.length >= 2 && t.charCodeAt(0) === 34 && t.charCodeAt(t.length - 1) === 34;
  }

  // 解析嵌套字符串内的 JSON 容器（含双重/多重转义字符串包裹），保留纯标量字符串原类型不误转。
  function tryUnwrapContainerString(str, remainingDepth, state){
    if(remainingDepth <= 0) return null;
    let cur = str;
    let peelCount = 0;
    while(peelCount < remainingDepth){
      const trimmed = cur.trim();
      if(looksLikeContainerText(trimmed)){
        const parsed = parseLossless(trimmed, { stripPrefix: false });
        if(parsed.ok && parsed.isContainer){
          return { ast: parsed.ast, layers: peelCount + 1, riskyNumbers: parsed.riskyNumbers || [] };
        }
        return null;
      }
      if(looksLikeQuotedText(trimmed)){
        const parsedStr = parseLossless(trimmed, { stripPrefix: false });
        if(parsedStr.ok && parsedStr.ast && parsedStr.ast.t === 'str'){
          cur = parsedStr.ast.v;
          peelCount++;
          continue;
        }
      }
      return null;
    }
    if(looksLikeContainerText(cur) || looksLikeQuotedText(cur)){
      state.maxDepthHit = true;
    }
    return null;
  }

  function expandAstDeep(node, depth, maxDepth, state){
    if(!node) return node;
    if(node.t === 'str'){
      if(depth >= maxDepth){
        const tr = node.v.trim();
        if(looksLikeContainerText(tr)){
          const probe = parseLossless(tr, { stripPrefix: false });
          if(probe.ok && probe.isContainer) state.maxDepthHit = true;
        }
        return node;
      }
      const unwrapped = tryUnwrapContainerString(node.v, maxDepth - depth, state);
      if(!unwrapped) return node;
      state.expandedCount += 1;
      state.expandedLayers = Math.max(state.expandedLayers, depth + unwrapped.layers);
      for(let k = 0; k < unwrapped.riskyNumbers.length; k++){
        state.addRisky(unwrapped.riskyNumbers[k]);
      }
      return expandAstDeep(unwrapped.ast, depth + unwrapped.layers, maxDepth, state);
    }
    if(node.t === 'arr'){
      return {
        t: 'arr',
        items: node.items.map(function(it){ return expandAstDeep(it, depth, maxDepth, state); })
      };
    }
    if(node.t === 'obj'){
      return {
        t: 'obj',
        entries: node.entries.map(function(pair){
          return [pair[0], expandAstDeep(pair[1], depth, maxDepth, state)];
        })
      };
    }
    return node;
  }

  function validate(raw, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    const orig = String(raw == null ? '' : raw);
    if(!orig.trim()){
      return {
        ok: true,
        empty: true,
        isContainer: false,
        kind: '',
        line: 0,
        column: 0,
        pos: 0,
        msg: '',
        riskyNumbers: [],
        hadPrefix: false,
        hadComments: false,
        hadTrailingComma: false
      };
    }
    const res = parseLossless(orig, o);
    if(!res.ok){
      return {
        ok: false,
        empty: !!res.empty,
        isContainer: false,
        kind: '',
        line: res.error.line,
        column: res.error.column,
        pos: res.error.pos,
        msg: res.error.msg,
        riskyNumbers: res.riskyNumbers || [],
        hadPrefix: !!res.hadPrefix,
        hadComments: !!res.hadComments,
        hadTrailingComma: !!res.hadTrailingComma
      };
    }
    return {
      ok: true,
      empty: false,
      isContainer: !!res.isContainer,
      kind: res.kind,
      line: 0,
      column: 0,
      pos: 0,
      msg: '',
      riskyNumbers: res.riskyNumbers || [],
      hadPrefix: !!res.hadPrefix,
      hadComments: !!res.hadComments,
      hadTrailingComma: !!res.hadTrailingComma
    };
  }

  function parseContainer(raw, opts){
    const res = parseLossless(raw, opts);
    if(!res.ok || !res.isContainer){
      return {
        ok: false,
        ast: null,
        error: res.error || null,
        riskyNumbers: res.riskyNumbers || []
      };
    }
    return {
      ok: true,
      ast: res.ast,
      hadPrefix: !!res.hadPrefix,
      riskyNumbers: res.riskyNumbers || []
    };
  }

  function format(raw, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    const res = parseLossless(raw, o);
    if(!res.ok) return { ok: false, empty: !!res.empty, error: res.error, riskyNumbers: res.riskyNumbers || [] };
    const ast = o.sortKeys ? sortAstKeys(res.ast) : res.ast;
    const text = stringifyAst(ast, { indent: o.indent !== undefined ? o.indent : '  ' });
    return {
      ok: true,
      empty: false,
      text: text,
      isContainer: !!res.isContainer,
      hadPrefix: !!res.hadPrefix,
      riskyNumbers: res.riskyNumbers || []
    };
  }

  function minify(raw, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    return format(raw, Object.assign({}, o, { indent: '' }));
  }

  function sortKeys(raw, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    return format(raw, Object.assign({}, o, { sortKeys: true }));
  }

  function deepFormat(raw, opts){
    const o = opts && typeof opts === 'object' ? opts : {};
    const maxDepth = (typeof o.maxDepth === 'number' && o.maxDepth >= 1) ? Math.min(32, Math.floor(o.maxDepth)) : DEFAULT_MAX_DEEP_DEPTH;
    const res = parseLossless(raw, o);
    if(!res.ok) return { ok: false, empty: !!res.empty, error: res.error, riskyNumbers: res.riskyNumbers || [] };
    const risky = (res.riskyNumbers || []).slice();
    const riskySeen = new Set(risky);
    const state = {
      expandedCount: 0,
      expandedLayers: 0,
      maxDepthHit: false,
      addRisky: function(tok){
        if(tok && !riskySeen.has(tok) && risky.length < 32){
          riskySeen.add(tok);
          risky.push(tok);
        }
      }
    };
    const expandedAst = expandAstDeep(res.ast, 0, maxDepth, state);
    const finalAst = o.sortKeys ? sortAstKeys(expandedAst) : expandedAst;
    const text = stringifyAst(finalAst, { indent: o.indent !== undefined ? o.indent : '  ' });
    return {
      ok: true,
      empty: false,
      text: text,
      expandedCount: state.expandedCount,
      expandedLayers: state.expandedLayers,
      maxDepthHit: state.maxDepthHit,
      isContainer: finalAst.t === 'obj' || finalAst.t === 'arr',
      hadPrefix: !!res.hadPrefix,
      riskyNumbers: risky
    };
  }

  function escapeText(raw){
    return JSON.stringify(String(raw == null ? '' : raw)).slice(1, -1);
  }

  // 单层精确去转义：优先剥离合法外层 JSON 双引号字符串，否则逐字符还原常见转义序列并保留未知序列。
  function unescapeText(raw){
    const s = String(raw == null ? '' : raw);
    if(!s) return { ok: true, text: '', changed: false, count: 0, mode: 'none' };
    const trimmed = s.trim();
    if(looksLikeQuotedText(trimmed)){
      const parsed = parseLossless(trimmed, { stripPrefix: false });
      if(parsed.ok && parsed.ast && parsed.ast.t === 'str'){
        return {
          ok: true,
          text: parsed.ast.v,
          changed: parsed.ast.v !== s,
          count: 1,
          mode: 'quoted'
        };
      }
    }
    const n = s.length;
    const parts = [];
    let segStart = 0;
    let count = 0;
    let i = 0;
    while(i < n){
      if(s.charCodeAt(i) !== 92 || i + 1 >= n){
        i++;
        continue;
      }
      const next = s.charCodeAt(i + 1);
      let rep = null;
      let step = 2;
      if(next === 34) rep = '"';
      else if(next === 92) rep = '\\';
      else if(next === 47) rep = '/';
      else if(next === 98) rep = '\b';
      else if(next === 102) rep = '\f';
      else if(next === 110) rep = '\n';
      else if(next === 114) rep = '\r';
      else if(next === 116) rep = '\t';
      else if(next === 117){
        const code = parseHex4(s, i + 2);
        if(code >= 0){
          step = 6;
          if(code >= 0xD800 && code <= 0xDBFF && i + 12 <= n && s.charCodeAt(i + 6) === 92 && s.charCodeAt(i + 7) === 117){
            const low = parseHex4(s, i + 8);
            if(low >= 0xDC00 && low <= 0xDFFF){
              step = 12;
              rep = String.fromCharCode(code, low);
            } else {
              rep = String.fromCharCode(code);
            }
          } else {
            rep = String.fromCharCode(code);
          }
        }
      }
      if(rep !== null){
        if(i > segStart) parts.push(s.slice(segStart, i));
        parts.push(rep);
        count++;
        i += step;
        segStart = i;
      } else {
        // 遇到未知转义（如正则 \d 或 Windows 路径），跳过反斜杠与后一字符避免破坏原串。
        i += 2;
      }
    }
    if(count === 0){
      return { ok: true, text: s, changed: false, count: 0, mode: 'none' };
    }
    if(segStart < n) parts.push(s.slice(segStart));
    return { ok: true, text: parts.join(''), changed: true, count: count, mode: 'scan' };
  }

  root.QJSONCore = {
    DEFAULT_MAX_DEEP_DEPTH: DEFAULT_MAX_DEEP_DEPTH,
    stripPrefix: stripPrefix,
    stripJSONC: stripJSONC,
    posToLineCol: posToLineCol,
    errPos: errPos,
    isRiskyNumber: isRiskyNumber,
    findNumberRisk: findNumberRisk,
    parseLossless: parseLossless,
    parseContainer: parseContainer,
    stringifyAst: stringifyAst,
    validate: validate,
    format: format,
    minify: minify,
    sortKeys: sortKeys,
    deepFormat: deepFormat,
    escape: escapeText,
    unescape: unescapeText
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
