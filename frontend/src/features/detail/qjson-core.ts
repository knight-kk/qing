// ============================================================
// QJSONCore — Lossless BigInt JSON Engine (M1-Parity #21)
//
// Features:
// - Preserves arbitrary-precision / 64-bit integers via BigInt wrapper tokens
//   (no silent IEEE-754 rounding like 9007199254740993 -> 9007199254740992)
// - Strips UTF-8 BOM and XSSI prefixes (e.g. )]}', for(;;);, while(1);)
// - Tolerant mode: strips // and /* */ comments and trailing commas
// - Line/column error reporting on invalid input
// - Deep recursive JSON string unescaping
// - Key sorting (asc / desc)
// - Smart inline value decoders (JWT, Unix timestamp s/ms, URL, Base64)
// Zero DOM / fetch dependencies.
// ============================================================

export interface QJsonNumber {
  readonly __qjsonNum: true;
  readonly raw: string;
  readonly big: boolean;
}

export type QJsonValue =
  | null
  | boolean
  | string
  | number
  | QJsonNumber
  | QJsonValue[]
  | { [key: string]: QJsonValue };

export interface QJsonParseResult {
  ok: true;
  value: QJsonValue;
  strippedBom: boolean;
  strippedXssi: string;
  tolerantFixes: number;
  bigIntCount: number;
}

export interface QJsonParseError {
  ok: false;
  message: string;
  line: number;
  col: number;
  offset: number;
}

export type QJsonParseOutcome = QJsonParseResult | QJsonParseError;

export function isQJsonNumber(v: unknown): v is QJsonNumber {
  return (
    typeof v === 'object' &&
    v !== null &&
    (v as { __qjsonNum?: unknown }).__qjsonNum === true &&
    typeof (v as { raw?: unknown }).raw === 'string'
  );
}

export function stripBomAndXssi(input: string): {
  text: string;
  strippedBom: boolean;
  strippedXssi: string;
} {
  let s = input;
  let strippedBom = false;
  let strippedXssi = '';
  if (s.charCodeAt(0) === 0xfeff) {
    s = s.slice(1);
    strippedBom = true;
  }
  const xssiPatterns = [
    /^\s*\)\]\}'\s*\r?\n/,
    /^\s*\)\]\}'/,
    /^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/,
    /^\s*while\s*\(\s*1\s*\)\s*;\s*/,
    /^\s*while\s*\(\s*true\s*\)\s*;\s*/,
  ];
  for (const re of xssiPatterns) {
    const m = re.exec(s);
    if (m) {
      strippedXssi = m[0];
      s = s.slice(m[0].length);
      break;
    }
  }
  return { text: s, strippedBom, strippedXssi };
}

export function stripJsonCommentsAndTrailingCommas(input: string): { text: string; fixes: number } {
  let out = '';
  let fixes = 0;
  let i = 0;
  const len = input.length;
  let inString = false;

  while (i < len) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    // Line comment
    if (ch === '/' && input[i + 1] === '/') {
      fixes++;
      i += 2;
      while (i < len && input[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && input[i + 1] === '*') {
      fixes++;
      i += 2;
      while (i < len && !(input[i] === '*' && input[i + 1] === '/')) {
        if (input[i] === '\n') out += '\n';
        i++;
      }
      if (i < len) i += 2;
      continue;
    }
    out += ch;
    i++;
  }

  // Strip trailing commas outside strings
  let cleaned = '';
  inString = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (ch === '\\' && j + 1 < out.length) {
        cleaned += out[j + 1];
        j++;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < out.length && (out[k] === ' ' || out[k] === '\t' || out[k] === '\r' || out[k] === '\n')) {
        k++;
      }
      if (out[k] === '}' || out[k] === ']') {
        fixes++;
        continue;
      }
    }
    cleaned += ch;
  }

  return { text: cleaned, fixes };
}

function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  const safe = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let col = 1;
  for (let i = 0; i < safe; i++) {
    if (text[i] === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}

function isUnsafeIntegerToken(raw: string): boolean {
  if (!/^-?\d+$/.test(raw)) return false;
  try {
    const n = BigInt(raw);
    return n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER);
  } catch {
    return false;
  }
}

class LosslessParser {
  private readonly src: string;
  private pos = 0;
  public bigIntCount = 0;

  constructor(src: string) {
    this.src = src;
  }

  parse(): QJsonValue {
    this.skipWs();
    if (this.pos >= this.src.length) {
      throw this.fail('Unexpected end of JSON input');
    }
    const val = this.parseValue(0);
    this.skipWs();
    if (this.pos < this.src.length) {
      throw this.fail(`Unexpected token '${this.src[this.pos]}'`);
    }
    return val;
  }

  private fail(message: string): Error & { offset: number } {
    const err = new Error(message) as Error & { offset: number };
    err.offset = this.pos;
    return err;
  }

  private skipWs(): void {
    while (this.pos < this.src.length) {
      const c = this.src.charCodeAt(this.pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) this.pos++;
      else break;
    }
  }

  private parseValue(depth: number): QJsonValue {
    if (depth > 128) throw this.fail('JSON nesting depth limit exceeded');
    this.skipWs();
    if (this.pos >= this.src.length) throw this.fail('Unexpected end of JSON input');
    const ch = this.src[this.pos];
    if (ch === '{') return this.parseObject(depth + 1);
    if (ch === '[') return this.parseArray(depth + 1);
    if (ch === '"') return this.parseString();
    if (ch === 't') return this.parseLiteral('true', true);
    if (ch === 'f') return this.parseLiteral('false', false);
    if (ch === 'n') return this.parseLiteral('null', null);
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    throw this.fail(`Unexpected token '${ch}'`);
  }

  private parseLiteral<T>(word: string, val: T): T {
    if (this.src.startsWith(word, this.pos)) {
      this.pos += word.length;
      return val;
    }
    throw this.fail(`Unexpected token near '${this.src.slice(this.pos, this.pos + 8)}'`);
  }

  private parseObject(depth: number): { [key: string]: QJsonValue } {
    this.pos++; // '{'
    const obj: { [key: string]: QJsonValue } = Object.create(null) as { [key: string]: QJsonValue };
    this.skipWs();
    if (this.src[this.pos] === '}') {
      this.pos++;
      return obj;
    }
    for (;;) {
      this.skipWs();
      if (this.src[this.pos] !== '"') {
        throw this.fail('Expected string property name');
      }
      const key = this.parseString();
      this.skipWs();
      if (this.src[this.pos] !== ':') {
        throw this.fail("Expected ':' after property name");
      }
      this.pos++;
      const val = this.parseValue(depth);
      obj[key] = val;
      this.skipWs();
      const sep = this.src[this.pos];
      if (sep === '}') {
        this.pos++;
        return obj;
      }
      if (sep !== ',') {
        throw this.fail("Expected ',' or '}' in object");
      }
      this.pos++;
    }
  }

  private parseArray(depth: number): QJsonValue[] {
    this.pos++; // '['
    const arr: QJsonValue[] = [];
    this.skipWs();
    if (this.src[this.pos] === ']') {
      this.pos++;
      return arr;
    }
    for (;;) {
      arr.push(this.parseValue(depth));
      this.skipWs();
      const sep = this.src[this.pos];
      if (sep === ']') {
        this.pos++;
        return arr;
      }
      if (sep !== ',') {
        throw this.fail("Expected ',' or ']' in array");
      }
      this.pos++;
    }
  }

  private parseString(): string {
    const start = this.pos;
    this.pos++; // opening '"'
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === '\\') {
        this.pos += 2;
        continue;
      }
      if (ch === '"') {
        this.pos++;
        const raw = this.src.slice(start, this.pos);
        try {
          return JSON.parse(raw) as string;
        } catch (err) {
          throw this.fail(err instanceof Error ? err.message : 'Invalid JSON string');
        }
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        throw this.fail('Unescaped control character in string');
      }
      this.pos++;
    }
    throw this.fail('Unterminated string literal');
  }

  private parseNumber(): QJsonValue {
    const start = this.pos;
    if (this.src[this.pos] === '-') this.pos++;
    if (this.src[this.pos] === '0') {
      this.pos++;
    } else if (this.src[this.pos] >= '1' && this.src[this.pos] <= '9') {
      while (this.src[this.pos] >= '0' && this.src[this.pos] <= '9') this.pos++;
    } else {
      throw this.fail('Invalid number');
    }
    let isFloat = false;
    if (this.src[this.pos] === '.') {
      isFloat = true;
      this.pos++;
      if (!(this.src[this.pos] >= '0' && this.src[this.pos] <= '9')) {
        throw this.fail('Invalid fraction in number');
      }
      while (this.src[this.pos] >= '0' && this.src[this.pos] <= '9') this.pos++;
    }
    if (this.src[this.pos] === 'e' || this.src[this.pos] === 'E') {
      isFloat = true;
      this.pos++;
      if (this.src[this.pos] === '+' || this.src[this.pos] === '-') this.pos++;
      if (!(this.src[this.pos] >= '0' && this.src[this.pos] <= '9')) {
        throw this.fail('Invalid exponent in number');
      }
      while (this.src[this.pos] >= '0' && this.src[this.pos] <= '9') this.pos++;
    }
    const raw = this.src.slice(start, this.pos);
    if (!isFloat && isUnsafeIntegerToken(raw)) {
      this.bigIntCount++;
      return { __qjsonNum: true, raw, big: true };
    }
    return Number(raw);
  }
}

export function parseQJson(
  input: string,
  opts: { tolerant?: boolean } = { tolerant: true },
): QJsonParseOutcome {
  const { text: stripped, strippedBom, strippedXssi } = stripBomAndXssi(input ?? '');
  let work = stripped;
  let tolerantFixes = 0;
  if (opts.tolerant !== false) {
    const fixed = stripJsonCommentsAndTrailingCommas(stripped);
    work = fixed.text;
    tolerantFixes = fixed.fixes;
  }
  const parser = new LosslessParser(work);
  try {
    const value = parser.parse();
    return {
      ok: true,
      value,
      strippedBom,
      strippedXssi,
      tolerantFixes,
      bigIntCount: parser.bigIntCount,
    };
  } catch (err) {
    const offset =
      typeof (err as { offset?: unknown })?.offset === 'number'
        ? (err as { offset: number }).offset
        : 0;
    const { line, col } = offsetToLineCol(work, offset);
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      line,
      col,
      offset,
    };
  }
}

export function sortQJsonKeys(value: QJsonValue, dir: 'asc' | 'desc' = 'asc'): QJsonValue {
  if (value === null || typeof value !== 'object' || isQJsonNumber(value)) return value;
  if (Array.isArray(value)) return value.map((item) => sortQJsonKeys(item, dir));
  const keys = Object.keys(value).sort((a, b) =>
    dir === 'asc' ? a.localeCompare(b) : b.localeCompare(a),
  );
  const out: { [key: string]: QJsonValue } = Object.create(null) as { [key: string]: QJsonValue };
  for (const k of keys) {
    out[k] = sortQJsonKeys(value[k], dir);
  }
  return out;
}

export function deepUnescapeQJson(value: QJsonValue, maxDepth = 6, depth = 0): QJsonValue {
  if (depth >= maxDepth) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      const parsed = parseQJson(trimmed, { tolerant: false });
      if (parsed.ok) {
        return deepUnescapeQJson(parsed.value, maxDepth, depth + 1);
      }
    }
    return value;
  }
  if (value === null || typeof value !== 'object' || isQJsonNumber(value)) return value;
  if (Array.isArray(value)) {
    return value.map((item) => deepUnescapeQJson(item, maxDepth, depth + 1));
  }
  const out: { [key: string]: QJsonValue } = Object.create(null) as { [key: string]: QJsonValue };
  for (const k of Object.keys(value)) {
    out[k] = deepUnescapeQJson(value[k], maxDepth, depth + 1);
  }
  return out;
}

export function stringifyQJson(value: QJsonValue, indent = 2): string {
  const step = indent > 0 ? ' '.repeat(indent) : '';
  const write = (v: QJsonValue, depth: number): string => {
    if (v === null) return 'null';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
    if (typeof v === 'string') return JSON.stringify(v);
    if (isQJsonNumber(v)) return v.raw;
    if (Array.isArray(v)) {
      if (v.length === 0) return '[]';
      if (!step) return `[${v.map((item) => write(item, depth + 1)).join(',')}]`;
      const pad = step.repeat(depth + 1);
      const closePad = step.repeat(depth);
      return `[\n${v.map((item) => `${pad}${write(item, depth + 1)}`).join(',\n')}\n${closePad}]`;
    }
    const keys = Object.keys(v);
    if (keys.length === 0) return '{}';
    if (!step) {
      return `{${keys.map((k) => `${JSON.stringify(k)}:${write(v[k], depth + 1)}`).join(',')}}`;
    }
    const pad = step.repeat(depth + 1);
    const closePad = step.repeat(depth);
    return `{\n${keys
      .map((k) => `${pad}${JSON.stringify(k)}: ${write(v[k], depth + 1)}`)
      .join(',\n')}\n${closePad}}`;
  };
  return write(value, 0);
}

export function qjsonPath(parentPath: string, key: string | number): string {
  if (typeof key === 'number') return `${parentPath}[${key}]`;
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return `${parentPath}.${key}`;
  return `${parentPath}[${JSON.stringify(key)}]`;
}

export type SmartDecodeKind = 'jwt' | 'timestamp' | 'url' | 'base64';

export interface SmartDecodeHint {
  kind: SmartDecodeKind;
  label: string;
  decoded: string;
}

function tryBase64UrlDecode(seg: string): string | null {
  try {
    const pad = '='.repeat((4 - (seg.length % 4)) % 4);
    const b64 = (seg + pad).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function detectSmartDecode(value: QJsonValue): SmartDecodeHint | null {
  if (typeof value === 'number' || isQJsonNumber(value)) {
    const n = typeof value === 'number' ? value : Number(value.raw);
    if (Number.isFinite(n) && Number.isInteger(n)) {
      // Unix seconds (2000..2100)
      if (n >= 946_684_800 && n <= 4_102_444_800) {
        return { kind: 'timestamp', label: 'UTC', decoded: new Date(n * 1000).toISOString() };
      }
      // Unix milliseconds (2000..2100)
      if (n >= 946_684_800_000 && n <= 4_102_444_800_000) {
        return { kind: 'timestamp', label: 'UTC', decoded: new Date(n).toISOString() };
      }
    }
    return null;
  }
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;

  // JWT detection
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(s)) {
    const [h, p] = s.split('.');
    const hdr = tryBase64UrlDecode(h);
    const pay = tryBase64UrlDecode(p);
    if (hdr && pay && hdr.startsWith('{') && pay.startsWith('{')) {
      return { kind: 'jwt', label: 'JWT', decoded: `${hdr}\n${pay}` };
    }
  }

  // URL percent-encoded string
  if (s.includes('%') && /%[0-9A-Fa-f]{2}/.test(s)) {
    try {
      const dec = decodeURIComponent(s);
      if (dec !== s) {
        return { kind: 'url', label: 'URL', decoded: dec };
      }
    } catch {
      /* ignore */
    }
  }

  // Base64 printable UTF-8 string
  if (s.length >= 12 && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s)) {
    const dec = tryBase64UrlDecode(s);
    if (dec && /^[\x20-\x7e\r\n\t\u00a0-\uffef]+$/.test(dec)) {
      return { kind: 'base64', label: 'Base64', decoded: dec };
    }
  }

  return null;
}

export function previewQJsonValue(value: QJsonValue): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (isQJsonNumber(value)) return value.raw;
  if (Array.isArray(value)) return `Array(${value.length})`;
  return `Object{${Object.keys(value).length}}`;
}
