// ============================================================
// Form-Data (UTF-8/GBK/GB18030/Latin-1) & Multipart Binary Parser
// (M1-Parity #21)
// Zero DOM / fetch dependencies.
// ============================================================

export type FormCharset = 'utf-8' | 'gbk' | 'gb18030' | 'iso-8859-1';

export interface FormEntry {
  name: string;
  value: string;
  rawName: string;
  rawValue: string;
}

export interface MultipartPart {
  index: number;
  name: string;
  filename?: string;
  contentType: string;
  headers: Array<[string, string]>;
  bytes: Uint8Array;
  size: number;
  isFile: boolean;
  isImage: boolean;
  textPreview: string;
}

function hexToBytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '+') {
      bytes.push(0x20);
      continue;
    }
    if (ch === '%' && i + 2 < input.length) {
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else {
      const enc = new TextEncoder().encode(ch);
      for (const b of enc) bytes.push(b);
    }
  }
  return new Uint8Array(bytes);
}

export function decodePercentWithCharset(raw: string, charset: FormCharset = 'utf-8'): string {
  if (!raw) return '';
  const bytes = hexToBytes(raw);
  try {
    const decoder = new TextDecoder(charset, { fatal: false });
    return decoder.decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

export function parseQueryString(
  urlOrSearch: string,
  charset: FormCharset = 'utf-8',
): FormEntry[] {
  const qIdx = urlOrSearch.indexOf('?');
  let raw = qIdx >= 0 ? urlOrSearch.slice(qIdx + 1) : urlOrSearch;
  const hashIdx = raw.indexOf('#');
  if (hashIdx >= 0) raw = raw.slice(0, hashIdx);
  return parseUrlEncodedForm(raw, charset);
}

export function parseUrlEncodedForm(body: string, charset: FormCharset = 'utf-8'): FormEntry[] {
  const s = (body || '').replace(/^\?/, '').trim();
  if (!s) return [];
  const out: FormEntry[] = [];
  for (const part of s.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const rawName = eq >= 0 ? part.slice(0, eq) : part;
    const rawValue = eq >= 0 ? part.slice(eq + 1) : '';
    out.push({
      rawName,
      rawValue,
      name: decodePercentWithCharset(rawName, charset),
      value: decodePercentWithCharset(rawValue, charset),
    });
  }
  return out;
}

export function extractMultipartBoundary(contentType: string): string {
  if (!contentType) return '';
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return (m?.[1] || m?.[2] || '').trim();
}

function findBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  const limit = haystack.length - needle.length;
  if (needle.length === 0 || limit < from) return -1;
  const first = needle[0];
  for (let i = from; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    let match = true;
    for (let j = 1; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

function parseDispositionParam(headerVal: string, param: string): string {
  const re = new RegExp(`${param}\\*?=\\s*(?:"([^"]*)"|([^;\\r\\n]+))`, 'i');
  const m = re.exec(headerVal);
  if (!m) return '';
  let val = (m[1] ?? m[2] ?? '').trim();
  if (/^utf-8''/i.test(val)) {
    try {
      val = decodeURIComponent(val.slice(7));
    } catch {
      val = val.slice(7);
    }
  }
  return val;
}

export function parseMultipartBytes(
  raw: Uint8Array,
  boundary: string,
  charset: FormCharset = 'utf-8',
): MultipartPart[] {
  if (!raw || raw.length === 0 || !boundary) return [];
  const enc = new TextEncoder();
  const delim = enc.encode(`--${boundary}`);
  const headerEndCrlf = new Uint8Array([13, 10, 13, 10]);
  const headerEndLf = new Uint8Array([10, 10]);
  const decoder = (() => {
    try {
      return new TextDecoder(charset, { fatal: false });
    } catch {
      return new TextDecoder('utf-8', { fatal: false });
    }
  })();

  const positions: number[] = [];
  let cursor = 0;
  for (;;) {
    const idx = findBytes(raw, delim, cursor);
    if (idx < 0) break;
    positions.push(idx);
    cursor = idx + delim.length;
  }
  if (positions.length < 2) return [];

  const parts: MultipartPart[] = [];
  for (let i = 0; i < positions.length - 1; i++) {
    let start = positions[i] + delim.length;
    // Closing delimiter "--boundary--"
    if (raw[start] === 45 && raw[start + 1] === 45) break;
    if (raw[start] === 13 && raw[start + 1] === 10) start += 2;
    else if (raw[start] === 10) start += 1;

    let end = positions[i + 1];
    if (end >= 2 && raw[end - 2] === 13 && raw[end - 1] === 10) end -= 2;
    else if (end >= 1 && raw[end - 1] === 10) end -= 1;
    if (end <= start) continue;

    const slice = raw.subarray(start, end);
    let hdrEnd = findBytes(slice, headerEndCrlf);
    let sepLen = 4;
    if (hdrEnd < 0) {
      hdrEnd = findBytes(slice, headerEndLf);
      sepLen = 2;
    }
    if (hdrEnd < 0) continue;

    const headerText = new TextDecoder('utf-8', { fatal: false }).decode(slice.subarray(0, hdrEnd));
    const bodyBytes = slice.slice(hdrEnd + sepLen);
    const headers: Array<[string, string]> = [];
    let disposition = '';
    let contentType = 'text/plain';
    for (const line of headerText.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const k = line.slice(0, colon).trim();
      const v = line.slice(colon + 1).trim();
      headers.push([k, v]);
      if (k.toLowerCase() === 'content-disposition') disposition = v;
      if (k.toLowerCase() === 'content-type') contentType = v;
    }

    const name = parseDispositionParam(disposition, 'name') || `part_${i + 1}`;
    const filename = parseDispositionParam(disposition, 'filename') || undefined;
    const isFile = Boolean(filename) || !contentType.toLowerCase().startsWith('text/');
    const isImage = /^image\//i.test(contentType);
    const textPreview = isImage
      ? ''
      : decoder.decode(bodyBytes.length > 4096 ? bodyBytes.subarray(0, 4096) : bodyBytes);

    parts.push({
      index: parts.length,
      name,
      filename,
      contentType,
      headers,
      bytes: bodyBytes,
      size: bodyBytes.byteLength,
      isFile,
      isImage,
      textPreview,
    });
  }

  return parts;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = (b64 || '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
