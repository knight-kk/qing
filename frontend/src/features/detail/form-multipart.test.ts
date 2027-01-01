import { describe, expect, it } from 'vitest';
import {
  extractMultipartBoundary,
  parseMultipartBytes,
  parseQueryString,
  parseUrlEncodedForm,
} from './form-multipart';

describe('form-multipart', () => {
  it('decodes GBK percent-encoded form fields when charset=gbk', () => {
    // "中文" in GBK is %D6%D0%CE%C4
    const entries = parseUrlEncodedForm('city=%D6%D0%CE%C4&a=1+2', 'gbk');
    expect(entries).toHaveLength(2);
    expect(entries[0].value).toBe(String.fromCharCode(0x4e2d, 0x6587));
    expect(entries[1].value).toBe('1 2');
  });

  it('parses query string ignoring hash fragment', () => {
    const entries = parseQueryString('/search?q=hello%20world&tag=a#top');
    expect(entries.map((e) => [e.name, e.value])).toEqual([
      ['q', 'hello world'],
      ['tag', 'a'],
    ]);
  });

  it('extracts boundary and parses multipart binary attachments losslessly', () => {
    const boundary = extractMultipartBoundary('multipart/form-data; boundary="----TestBound"');
    expect(boundary).toBe('----TestBound');

    const enc = new TextEncoder();
    const prefix = enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dot.png"\r\nContent-Type: image/png\r\n\r\n`,
    );
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);
    const suffix = enc.encode(`\r\n--${boundary}--\r\n`);
    const payload = new Uint8Array(prefix.length + pngBytes.length + suffix.length);
    payload.set(prefix, 0);
    payload.set(pngBytes, prefix.length);
    payload.set(suffix, prefix.length + pngBytes.length);

    const parts = parseMultipartBytes(payload, boundary);
    expect(parts).toHaveLength(2);
    expect(parts[0].name).toBe('title');
    expect(parts[0].textPreview).toBe('hello');
    expect(parts[0].isFile).toBe(false);

    expect(parts[1].name).toBe('file');
    expect(parts[1].filename).toBe('dot.png');
    expect(parts[1].isImage).toBe(true);
    expect(Array.from(parts[1].bytes)).toEqual(Array.from(pngBytes));
  });
});
