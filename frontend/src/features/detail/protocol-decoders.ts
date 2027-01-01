// ============================================================
// Pure Protocol Decoders (M1-Parity #21)
//
// - GraphQL query/variables/operationName extractor
// - MessagePack pure-TS decoder
// - CBOR pure-TS decoder
// - DNS wire packet decoder
// - Protobuf raw wire-format decoder (no schema fallback)
// Zero DOM / fetch dependencies (API clients live in proto-api.ts).
// ============================================================

// ---- GraphQL ----
export interface GraphQLPayload {
  operationName: string;
  query: string;
  variables: Record<string, unknown> | string | null;
  extensions?: Record<string, unknown>;
}

export function extractGraphQLPayload(text: string): GraphQLPayload | null {
  const s = (text || '').trim();
  if (!s) return null;
  if (s.startsWith('{')) {
    try {
      const obj = JSON.parse(s) as Record<string, unknown>;
      if (typeof obj.query === 'string' && obj.query.trim()) {
        const vars =
          obj.variables && typeof obj.variables === 'object'
            ? (obj.variables as Record<string, unknown>)
            : typeof obj.variables === 'string'
              ? obj.variables
              : null;
        return {
          operationName: typeof obj.operationName === 'string' ? obj.operationName : '',
          query: obj.query,
          variables: vars,
          extensions:
            obj.extensions && typeof obj.extensions === 'object'
              ? (obj.extensions as Record<string, unknown>)
              : undefined,
        };
      }
    } catch {
      return null;
    }
  }
  if (/^\s*(query|mutation|subscription|fragment)\b/i.test(s)) {
    const m = /^\s*(?:query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(s);
    return {
      operationName: m?.[1] ?? '',
      query: s,
      variables: null,
    };
  }
  return null;
}

// ---- MessagePack Decoder ----
export function decodeMessagePack(bytes: Uint8Array): unknown {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8', { fatal: false });
  let off = 0;

  const ensure = (n: number): void => {
    if (off + n > bytes.length) throw new Error('MessagePack: unexpected EOF');
  };

  const read = (depth = 0): unknown => {
    if (depth > 64) throw new Error('MessagePack: max depth exceeded');
    ensure(1);
    const b = bytes[off++];
    if (b <= 0x7f) return b; // positive fixint
    if (b >= 0xe0) return b - 256; // negative fixint
    if ((b & 0xe0) === 0xa0) {
      const n = b & 0x1f;
      ensure(n);
      const s = dec.decode(bytes.subarray(off, off + n));
      off += n;
      return s;
    }
    if ((b & 0xf0) === 0x90) return readArray(b & 0x0f, depth + 1);
    if ((b & 0xf0) === 0x80) return readMap(b & 0x0f, depth + 1);

    switch (b) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: { ensure(1); const n = bytes[off++]; return readBin(n); }
      case 0xc5: { ensure(2); const n = dv.getUint16(off); off += 2; return readBin(n); }
      case 0xc6: { ensure(4); const n = dv.getUint32(off); off += 4; return readBin(n); }
      case 0xca: { ensure(4); const v = dv.getFloat32(off); off += 4; return v; }
      case 0xcb: { ensure(8); const v = dv.getFloat64(off); off += 8; return v; }
      case 0xcc: { ensure(1); return bytes[off++]; }
      case 0xcd: { ensure(2); const v = dv.getUint16(off); off += 2; return v; }
      case 0xce: { ensure(4); const v = dv.getUint32(off); off += 4; return v; }
      case 0xcf: {
        ensure(8);
        const v = dv.getBigUint64(off);
        off += 8;
        return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
      }
      case 0xd0: { ensure(1); const v = dv.getInt8(off); off += 1; return v; }
      case 0xd1: { ensure(2); const v = dv.getInt16(off); off += 2; return v; }
      case 0xd2: { ensure(4); const v = dv.getInt32(off); off += 4; return v; }
      case 0xd3: {
        ensure(8);
        const v = dv.getBigInt64(off);
        off += 8;
        return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER)
          ? Number(v)
          : v.toString();
      }
      case 0xd9: { ensure(1); const n = bytes[off++]; return readStr(n); }
      case 0xda: { ensure(2); const n = dv.getUint16(off); off += 2; return readStr(n); }
      case 0xdb: { ensure(4); const n = dv.getUint32(off); off += 4; return readStr(n); }
      case 0xdc: { ensure(2); const n = dv.getUint16(off); off += 2; return readArray(n, depth + 1); }
      case 0xdd: { ensure(4); const n = dv.getUint32(off); off += 4; return readArray(n, depth + 1); }
      case 0xde: { ensure(2); const n = dv.getUint16(off); off += 2; return readMap(n, depth + 1); }
      case 0xdf: { ensure(4); const n = dv.getUint32(off); off += 4; return readMap(n, depth + 1); }
      case 0xd4: return readExt(1);
      case 0xd5: return readExt(2);
      case 0xd6: return readExt(4);
      case 0xd7: return readExt(8);
      case 0xd8: return readExt(16);
      case 0xc7: { ensure(1); return readExt(bytes[off++]); }
      case 0xc8: { ensure(2); const n = dv.getUint16(off); off += 2; return readExt(n); }
      case 0xc9: { ensure(4); const n = dv.getUint32(off); off += 4; return readExt(n); }
      default:
        throw new Error(`MessagePack: unsupported type byte 0x${b.toString(16)}`);
    }
  };

  const readStr = (n: number): string => {
    ensure(n);
    const s = dec.decode(bytes.subarray(off, off + n));
    off += n;
    return s;
  };
  const readBin = (n: number): string => {
    ensure(n);
    const hex = bytesToHex(bytes.subarray(off, off + n));
    off += n;
    return `hex:${hex}`;
  };
  const readExt = (n: number): { extType: number; hex: string } => {
    ensure(1 + n);
    const extType = dv.getInt8(off++);
    const hex = bytesToHex(bytes.subarray(off, off + n));
    off += n;
    return { extType, hex };
  };
  const readArray = (n: number, depth: number): unknown[] => {
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) out.push(read(depth));
    return out;
  };
  const readMap = (n: number, depth: number): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const k = read(depth);
      const v = read(depth);
      out[String(k)] = v;
    }
    return out;
  };

  return read(0);
}

// ---- CBOR Decoder ----
function decodeFloat16(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -1 : 1) * Infinity;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

export function decodeCBOR(bytes: Uint8Array): unknown {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8', { fatal: false });
  let off = 0;

  const ensure = (n: number): void => {
    if (off + n > bytes.length) throw new Error('CBOR: unexpected EOF');
  };

  const readArg = (ai: number): bigint => {
    if (ai < 24) return BigInt(ai);
    if (ai === 24) { ensure(1); return BigInt(bytes[off++]); }
    if (ai === 25) { ensure(2); const v = dv.getUint16(off); off += 2; return BigInt(v); }
    if (ai === 26) { ensure(4); const v = dv.getUint32(off); off += 4; return BigInt(v); }
    if (ai === 27) { ensure(8); const v = dv.getBigUint64(off); off += 8; return v; }
    throw new Error(`CBOR: invalid additional info ${ai}`);
  };

  const toNum = (v: bigint): number | string =>
    v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(v)
      : v.toString();

  const read = (depth = 0): unknown => {
    if (depth > 64) throw new Error('CBOR: max depth exceeded');
    ensure(1);
    const initial = bytes[off++];
    const major = initial >> 5;
    const ai = initial & 0x1f;

    switch (major) {
      case 0: return toNum(readArg(ai));
      case 1: return toNum(BigInt(-1) - readArg(ai));
      case 2: {
        if (ai === 31) {
          const chunks: number[] = [];
          while (off < bytes.length && bytes[off] !== 0xff) {
            const part = read(depth + 1);
            if (typeof part === 'string' && part.startsWith('hex:')) {
              for (let i = 4; i < part.length; i += 2) chunks.push(parseInt(part.slice(i, i + 2), 16));
            }
          }
          off++;
          return `hex:${bytesToHex(new Uint8Array(chunks))}`;
        }
        const n = Number(readArg(ai));
        ensure(n);
        const h = `hex:${bytesToHex(bytes.subarray(off, off + n))}`;
        off += n;
        return h;
      }
      case 3: {
        if (ai === 31) {
          let s = '';
          while (off < bytes.length && bytes[off] !== 0xff) s += String(read(depth + 1));
          off++;
          return s;
        }
        const n = Number(readArg(ai));
        ensure(n);
        const s = dec.decode(bytes.subarray(off, off + n));
        off += n;
        return s;
      }
      case 4: {
        const arr: unknown[] = [];
        if (ai === 31) {
          while (off < bytes.length && bytes[off] !== 0xff) arr.push(read(depth + 1));
          off++;
          return arr;
        }
        const n = Number(readArg(ai));
        for (let i = 0; i < n; i++) arr.push(read(depth + 1));
        return arr;
      }
      case 5: {
        const obj: Record<string, unknown> = {};
        if (ai === 31) {
          while (off < bytes.length && bytes[off] !== 0xff) {
            const k = read(depth + 1);
            obj[String(k)] = read(depth + 1);
          }
          off++;
          return obj;
        }
        const n = Number(readArg(ai));
        for (let i = 0; i < n; i++) {
          const k = read(depth + 1);
          obj[String(k)] = read(depth + 1);
        }
        return obj;
      }
      case 6: {
        const tag = Number(readArg(ai));
        return { _tag: tag, value: read(depth + 1) };
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 23) return undefined;
        if (ai === 24) { ensure(1); return { _simple: bytes[off++] }; }
        if (ai === 25) { ensure(2); const v = decodeFloat16(dv.getUint16(off)); off += 2; return v; }
        if (ai === 26) { ensure(4); const v = dv.getFloat32(off); off += 4; return v; }
        if (ai === 27) { ensure(8); const v = dv.getFloat64(off); off += 8; return v; }
        return { _simple: ai };
      }
      default:
        throw new Error(`CBOR: unknown major type ${major}`);
    }
  };

  return read(0);
}

// ---- Protobuf Raw Wire Decoder ----
export interface ProtoWireField {
  fieldNumber: number;
  wireType: number;
  wireName: string;
  value: string;
  nested?: ProtoWireField[];
}

export function decodeProtobufWire(bytes: Uint8Array, maxDepth = 4, depth = 0): ProtoWireField[] {
  const fields: ProtoWireField[] = [];
  let off = 0;
  const dec = new TextDecoder('utf-8', { fatal: true });

  const readVarint = (): bigint | null => {
    let result = 0n;
    let shift = 0n;
    while (off < bytes.length && shift < 70n) {
      const b = bytes[off++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
    return null;
  };

  while (off < bytes.length) {
    const tag = readVarint();
    if (tag === null) break;
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNumber <= 0) break;

    if (wireType === 0) {
      const v = readVarint();
      if (v === null) break;
      fields.push({ fieldNumber, wireType, wireName: 'varint', value: v.toString() });
    } else if (wireType === 1) {
      if (off + 8 > bytes.length) break;
      const slice = bytes.subarray(off, off + 8);
      off += 8;
      fields.push({ fieldNumber, wireType, wireName: '64-bit', value: `0x${bytesToHex(slice)}` });
    } else if (wireType === 2) {
      const lenBig = readVarint();
      if (lenBig === null) break;
      const len = Number(lenBig);
      if (len < 0 || off + len > bytes.length) break;
      const slice = bytes.subarray(off, off + len);
      off += len;
      let nested: ProtoWireField[] | undefined;
      let textVal = '';
      if (depth < maxDepth && len > 1) {
        const candidate = decodeProtobufWire(slice, maxDepth, depth + 1);
        if (candidate.length > 0 && candidate.every((f) => f.fieldNumber > 0 && f.fieldNumber < 100_000)) {
          nested = candidate;
        }
      }
      try {
        const s = dec.decode(slice);
        if (/^[\x20-\x7e\r\n\t\u00a0-\uffef]*$/.test(s)) textVal = s;
      } catch {
        /* binary */
      }
      fields.push({
        fieldNumber,
        wireType,
        wireName: 'bytes',
        value: textVal || `hex:${bytesToHex(slice)}`,
        nested: textVal && textVal.length === len ? undefined : nested,
      });
    } else if (wireType === 5) {
      if (off + 4 > bytes.length) break;
      const slice = bytes.subarray(off, off + 4);
      off += 4;
      fields.push({ fieldNumber, wireType, wireName: '32-bit', value: `0x${bytesToHex(slice)}` });
    } else {
      break;
    }
  }
  return fields;
}

export function stripGrpcFrame(bytes: Uint8Array): { compressed: boolean; payload: Uint8Array } | null {
  if (bytes.length < 5) return null;
  const compressed = bytes[0] === 1;
  if (bytes[0] !== 0 && bytes[0] !== 1) return null;
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, false);
  if (5 + len > bytes.length) return null;
  return { compressed, payload: bytes.subarray(5, 5 + len) };
}

// ---- DNS Wire Packet Decoder ----
export interface DnsQuestion {
  name: string;
  type: number;
  typeName: string;
  qclass: number;
}

export interface DnsRecord {
  name: string;
  type: number;
  typeName: string;
  ttl: number;
  data: string;
}

export interface DnsPacket {
  id: number;
  isResponse: boolean;
  rcode: number;
  rcodeName: string;
  questions: DnsQuestion[];
  answers: DnsRecord[];
  authorities: DnsRecord[];
  additionals: DnsRecord[];
}

const DNS_TYPES: Record<number, string> = {
  1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 64: 'SVCB', 65: 'HTTPS',
};
const DNS_RCODES: Record<number, string> = {
  0: 'NOERROR', 1: 'FORMERR', 2: 'SERVFAIL', 3: 'NXDOMAIN', 4: 'NOTIMP', 5: 'REFUSED',
};

export function decodeDnsPacket(bytes: Uint8Array, tcpPrefixed = false): DnsPacket | null {
  const start = tcpPrefixed ? 2 : 0;
  if (bytes.length - start < 12) return null;
  const buf = bytes.subarray(start);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const id = dv.getUint16(0);
  const flags = dv.getUint16(2);
  const qdCount = dv.getUint16(4);
  const anCount = dv.getUint16(6);
  const nsCount = dv.getUint16(8);
  const arCount = dv.getUint16(10);

  let off = 12;
  const readName = (at?: number): { name: string; next: number } => {
    let p = at ?? off;
    const labels: string[] = [];
    let jumped = false;
    let next = p;
    let guard = 0;
    while (p < buf.length && guard++ < 64) {
      const len = buf[p];
      if (len === 0) {
        if (!jumped) next = p + 1;
        break;
      }
      if ((len & 0xc0) === 0xc0) {
        if (p + 1 >= buf.length) break;
        const ptr = ((len & 0x3f) << 8) | buf[p + 1];
        if (!jumped) next = p + 2;
        jumped = true;
        p = ptr;
        continue;
      }
      p++;
      if (p + len > buf.length) break;
      labels.push(new TextDecoder().decode(buf.subarray(p, p + len)));
      p += len;
      if (!jumped) next = p;
    }
    return { name: labels.join('.') || '.', next };
  };

  const questions: DnsQuestion[] = [];
  for (let i = 0; i < qdCount && off + 4 <= buf.length; i++) {
    const nm = readName();
    off = nm.next;
    if (off + 4 > buf.length) break;
    const type = dv.getUint16(off);
    const qclass = dv.getUint16(off + 2);
    off += 4;
    questions.push({ name: nm.name, type, typeName: DNS_TYPES[type] || `TYPE${type}`, qclass });
  }

  const readRRs = (count: number): DnsRecord[] => {
    const out: DnsRecord[] = [];
    for (let i = 0; i < count && off + 10 <= buf.length; i++) {
      const nm = readName();
      off = nm.next;
      if (off + 10 > buf.length) break;
      const type = dv.getUint16(off);
      const ttl = dv.getUint32(off + 4);
      const rdLen = dv.getUint16(off + 8);
      off += 10;
      if (off + rdLen > buf.length) break;
      const rd = buf.subarray(off, off + rdLen);
      let data = bytesToHex(rd);
      if (type === 1 && rdLen === 4) {
        data = `${rd[0]}.${rd[1]}.${rd[2]}.${rd[3]}`;
      } else if (type === 28 && rdLen === 16) {
        const parts: string[] = [];
        for (let k = 0; k < 16; k += 2) parts.push(((rd[k] << 8) | rd[k + 1]).toString(16));
        data = parts.join(':');
      } else if (type === 5 || type === 2 || type === 12) {
        data = readName(off).name;
      } else if (type === 16 && rdLen > 1) {
        data = new TextDecoder().decode(rd.subarray(1));
      }
      off += rdLen;
      out.push({ name: nm.name, type, typeName: DNS_TYPES[type] || `TYPE${type}`, ttl, data });
    }
    return out;
  };

  const rcode = flags & 0x0f;
  return {
    id,
    isResponse: (flags & 0x8000) !== 0,
    rcode,
    rcodeName: DNS_RCODES[rcode] || `RCODE${rcode}`,
    questions,
    answers: readRRs(anCount),
    authorities: readRRs(nsCount),
    additionals: readRRs(arCount),
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToUint8(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
