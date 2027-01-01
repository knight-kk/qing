// ============================================================
// 21-language request code generator + cURL / download cURL builders.
// Ported from legacy `flow_codegen.js` (M1-Parity #20).
// ============================================================
import type { FlowSummary } from '../../lib/flow-filter';
import { flowURL, getHeaderValue } from './flow-columns';

export interface CodegenTarget {
  id: string;
  label: string;
  ext: string;
}

export const CODEGEN_TARGETS: readonly CodegenTarget[] = [
  { id: 'c-curl', label: 'C - cURL', ext: 'c' },
  { id: 'go-native', label: 'Go - Native', ext: 'go' },
  { id: 'javaAsyncHttp', label: 'Java - AsyncHttp', ext: 'java' },
  { id: 'javaHttpClient', label: 'Java - HttpClient', ext: 'java' },
  { id: 'javaOkHttp', label: 'Java - OkHttp', ext: 'java' },
  { id: 'javaUnirest', label: 'Java - Unirest', ext: 'java' },
  { id: 'javascriptAxios', label: 'Javascript - Axios', ext: 'js' },
  { id: 'javascriptFetch', label: 'Javascript - Fetch', ext: 'js' },
  { id: 'javascriptJquery', label: 'Javascript - Jquery', ext: 'js' },
  { id: 'javascriptXhr', label: 'Javascript - XHR', ext: 'js' },
  { id: 'kotlinOkHttp', label: 'Kotlin - OkHttp', ext: 'kt' },
  { id: 'nodeAxios', label: 'NodeJS - Axios', ext: 'js' },
  { id: 'nodeFetch', label: 'NodeJS - Fetch', ext: 'js' },
  { id: 'nodeNative', label: 'NodeJS - Native', ext: 'js' },
  { id: 'nodeRequest', label: 'NodeJS - Request', ext: 'js' },
  { id: 'nodeUnirest', label: 'NodeJS - Unirest', ext: 'js' },
  { id: 'php-curl', label: 'PHP - cURL', ext: 'php' },
  { id: 'phpGuzzle', label: 'PHP - Guzzle', ext: 'php' },
  { id: 'pythonNative', label: 'Python - http.client', ext: 'py' },
  { id: 'python-requests', label: 'Python - Requests', ext: 'py' },
  { id: 'shell-curl', label: 'Shell - cURL', ext: 'sh' },
] as const;

export function getCodegenExt(id: string): string {
  return CODEGEN_TARGETS.find((t) => t.id === id)?.ext ?? 'txt';
}

/** POSIX shell single-quote escaping. */
export function shq(v: unknown): string {
  return `'${String(v == null ? '' : v).replace(/'/g, "'\\''")}'`;
}

function cgHeaders(f: FlowSummary): Array<[string, string]> {
  return (f.reqHeaders || [])
    .filter((h): h is [string, string] => Array.isArray(h) && h.length >= 2)
    .map((h) => [String(h[0] ?? '').trim(), String(h[1] ?? '')] as [string, string])
    .filter((p) => Boolean(p[0]) && !/^content-length$/i.test(p[0]));
}

function cgEsc(s: string): string {
  return String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function phpEsc(s: string): string {
  return cgEsc(s).replace(/\$/g, '\\$');
}

function pyStr(s: string): string {
  return `'${String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}'`;
}

function jsStr(s: string): string {
  return pyStr(s);
}

function kotlinStr(s: string): string {
  return cgEsc(s).replace(/\$/g, '\\$');
}

function cgParseUrl(u: string): {
  scheme: string;
  hostname: string;
  port: string;
  host: string;
  path: string;
} {
  try {
    const o = new URL(u);
    const scheme = (o.protocol || 'https:').replace(':', '');
    const port = o.port || (scheme === 'https' ? '443' : '80');
    return {
      scheme,
      hostname: o.hostname || '',
      port,
      host: o.host || o.hostname || '',
      path: (o.pathname || '/') + (o.search || ''),
    };
  } catch {
    return { scheme: 'https', hostname: '', port: '443', host: '', path: '/' };
  }
}

function cgJsHeaders(lines: string[], hs: Array<[string, string]>, indent: number): void {
  const pad = ' '.repeat(indent);
  lines.push(`${pad}headers: {`);
  hs.forEach((p, i) => {
    lines.push(`${pad}  ${jsStr(p[0])}: ${jsStr(p[1])}${i < hs.length - 1 ? ',' : ''}`);
  });
  lines.push(`${pad}},`);
}

function cgReqParts(f: FlowSummary): {
  url: string;
  m: string;
  hs: Array<[string, string]>;
  body: string;
} {
  return {
    url: flowURL(f),
    m: (f.method || 'GET').toUpperCase(),
    hs: cgHeaders(f),
    body: f.reqBody || '',
  };
}

const CG_SEP = ' \\\n  ';

export function buildCurlCommand(f: FlowSummary): string {
  const url = flowURL(f);
  if (!/^https?:\/\//i.test(url)) return '';
  const m = (f.method || 'GET').toUpperCase();
  const lines = [`curl ${shq(url)}`];
  if (m !== 'GET') lines.push(`-X ${m}`);
  for (const [k, v] of cgHeaders(f)) {
    if (!/^host$/i.test(k)) lines.push(`-H ${shq(`${k}: ${v}`)}`);
  }
  if (f.reqBody) lines.push(`--data-raw ${shq(f.reqBody)}`);
  return lines.join(CG_SEP);
}

const DL_EXT_RE =
  /\.(?:ipa|apk|aab|xapk|apks|exe|msi|msix|appx|dmg|pkg|appimage|deb|rpm|zip|7z|rar|tar|gz|tgz|bz2|xz|zst|iso|img|bin|wasm|jar|war|so|dll|dylib|obb|mp4|mkv|mov|avi|flv|m4v|webm|ts|mp3|flac|wav|aac|m4a|ogg|pdf|psd|sketch|unitypackage|pak)$/i;
const DL_MIME_RE =
  /^(?:application\/(?:octet-stream|zip|gzip|x-gzip|x-7z-compressed|x-rar-compressed|x-tar|x-bzip2|x-xz|x-msdownload|vnd\.microsoft\.portable-executable|x-msi|vnd\.android\.package-archive|x-apple-diskimage|x-debian-package|x-rpm|x-iso9660-image|java-archive|wasm|x-shockwave-flash))/i;
const DL_RANGE_STRIP_HDR_RE =
  /^(?:content-length|host|range|if-range|if-match|if-none-match|if-modified-since|if-unmodified-since)$/i;

function extractDownloadFilename(f: FlowSummary): string {
  const cd = getHeaderValue(f.respHeaders, 'content-disposition');
  const star = /filename\*\s*=\s*(?:UTF-8''|utf-8''|[^']*''?)([^;\r\n]+)/i.exec(cd);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^["']|["']$/g, '')).replace(/[<>:"|?*]/g, '_');
    } catch {
      return star[1].trim().replace(/[<>:"|?*]/g, '_');
    }
  }
  const plain = /filename\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^;\r\n]+))/i.exec(cd);
  const picked = plain?.[1] || plain?.[2] || plain?.[3] || '';
  if (picked) {
    try {
      return decodeURIComponent(picked.trim()).replace(/[<>:"|?*]/g, '_');
    } catch {
      return picked.trim().replace(/[<>:"|?*]/g, '_');
    }
  }
  const url = flowURL(f);
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length > 0) return decodeURIComponent(segs[segs.length - 1]).replace(/[<>:"|?*]/g, '_');
  } catch {
    /* ignore */
  }
  return 'download.bin';
}

export function isDownloadableFlow(f: FlowSummary): boolean {
  const url = flowURL(f);
  if (!/^https?:\/\//i.test(url)) return false;
  const cd = getHeaderValue(f.respHeaders, 'content-disposition');
  if (/\battachment\b/i.test(cd)) return true;
  if (f.statusCode === 206) return true;
  const ct = (f.respContentType || getHeaderValue(f.respHeaders, 'content-type') || '').toLowerCase();
  if (DL_MIME_RE.test(ct)) return true;
  const fname = extractDownloadFilename(f);
  return DL_EXT_RE.test(fname);
}

export function buildDownloadCurlCommand(f: FlowSummary): string {
  const url = flowURL(f);
  if (!/^https?:\/\//i.test(url)) return '';
  const m = (f.method || 'GET').toUpperCase();
  const fname = extractDownloadFilename(f);
  const lines = [`curl -L -o ${shq(fname)} ${shq(url)}`];
  if (m !== 'GET' && m !== 'HEAD') lines.push(`-X ${m}`);
  for (const [k, v] of f.reqHeaders || []) {
    const name = String(k ?? '').trim();
    if (!name || DL_RANGE_STRIP_HDR_RE.test(name)) continue;
    lines.push(`-H ${shq(`${name}: ${v}`)}`);
  }
  if (f.reqBody && m !== 'GET' && m !== 'HEAD') {
    lines.push(`--data-raw ${shq(f.reqBody)}`);
  }
  return lines.join(CG_SEP);
}

export function generateCode(f: FlowSummary, targetId: string): string {
  const r = cgReqParts(f);
  const L: string[] = [];

  switch (targetId) {
    case 'shell-curl':
      return buildCurlCommand(f);

    case 'c-curl':
      L.push('#include <curl/curl.h>', '', 'CURL *hnd = curl_easy_init();', '');
      L.push(`curl_easy_setopt(hnd, CURLOPT_CUSTOMREQUEST, "${r.m}");`);
      L.push(`curl_easy_setopt(hnd, CURLOPT_URL, "${cgEsc(r.url)}");`, '');
      L.push('struct curl_slist *headers = NULL;');
      r.hs.forEach((p) => L.push(`headers = curl_slist_append(headers, "${cgEsc(`${p[0]}: ${p[1]}`)}");`));
      L.push('curl_easy_setopt(hnd, CURLOPT_HTTPHEADER, headers);');
      if (r.body) L.push('', `curl_easy_setopt(hnd, CURLOPT_POSTFIELDS, "${cgEsc(r.body)}");`);
      L.push('', 'curl_easy_perform(hnd);', 'curl_easy_cleanup(hnd);');
      return L.join('\n');

    case 'go-native': {
      L.push('package main', '', 'import (', '\t"fmt"', '\t"io"', '\t"net/http"');
      if (r.body) L.push('\t"strings"');
      L.push(')', '', 'func main() {');
      L.push(`\turl := "${cgEsc(r.url)}"`);
      L.push(r.body ? `\tpayload := strings.NewReader("${cgEsc(r.body)}")` : '\tvar payload io.Reader');
      L.push(`\treq, _ := http.NewRequest("${r.m}", url, payload)`);
      const theHost = r.hs.find((p) => /^host$/i.test(p[0]));
      r.hs.forEach((p) => {
        if (!/^host$/i.test(p[0])) L.push(`\treq.Header.Add("${cgEsc(p[0])}", "${cgEsc(p[1])}")`);
      });
      if (theHost) L.push(`\treq.Host = "${cgEsc(theHost[1])}"`);
      L.push(
        '',
        '\tres, _ := http.DefaultClient.Do(req)',
        '\tdefer res.Body.Close()',
        '\tbody, _ := io.ReadAll(res.Body)',
        '\tfmt.Println(res)',
        '\tfmt.Println(string(body))',
        '}',
      );
      return L.join('\n');
    }

    case 'javaAsyncHttp':
      L.push('import org.asynchttpclient.*;', '');
      L.push('public class Main {');
      L.push('    public static void main(String[] args) throws Exception {');
      L.push('        AsyncHttpClient client = new DefaultAsyncHttpClient();');
      L.push(`        client.prepare("${r.m}", "${cgEsc(r.url)}")`);
      r.hs.forEach((p) => L.push(`            .setHeader("${cgEsc(p[0])}", "${cgEsc(p[1])}")`));
      if (r.body) L.push(`            .setBody("${cgEsc(r.body)}")`);
      L.push(
        '            .execute()',
        '            .toCompletableFuture()',
        '            .thenAccept(System.out::println)',
        '            .join();',
        '        client.close();',
        '    }',
        '}',
      );
      return L.join('\n');

    case 'javaHttpClient':
      L.push(
        'import java.net.URI;',
        'import java.net.http.HttpClient;',
        'import java.net.http.HttpRequest;',
        'import java.net.http.HttpResponse;',
        '',
        'public class Main {',
        '    public static void main(String[] args) throws Exception {',
        '        HttpClient client = HttpClient.newHttpClient();',
        '        HttpRequest request = HttpRequest.newBuilder()',
        `            .uri(URI.create("${cgEsc(r.url)}"))`,
        `            .method("${r.m}", HttpRequest.BodyPublishers.ofString("${cgEsc(r.body)}"))`,
      );
      r.hs.forEach((p) => L.push(`            .header("${cgEsc(p[0])}", "${cgEsc(p[1])}")`));
      L.push(
        '            .build();',
        '',
        '        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());',
        '        System.out.println(response.body());',
        '    }',
        '}',
      );
      return L.join('\n');

    case 'javaOkHttp': {
      const ct = r.hs.find((p) => /^content-type$/i.test(p[0]));
      L.push(
        'import okhttp3.*;',
        '',
        'public class Main {',
        '    public static void main(String[] args) throws Exception {',
        '        OkHttpClient client = new OkHttpClient();',
        '',
      );
      if (r.body) {
        L.push(`        MediaType mediaType = MediaType.parse("${cgEsc(ct ? ct[1] : 'text/plain')}");`);
        L.push(`        RequestBody body = RequestBody.create(mediaType, "${cgEsc(r.body)}");`, '');
      }
      L.push(
        '        Request request = new Request.Builder()',
        `            .url("${cgEsc(r.url)}")`,
        `            .method("${r.m}", ${r.body ? 'body' : 'null'})`,
      );
      r.hs.forEach((p) => L.push(`            .addHeader("${cgEsc(p[0])}", "${cgEsc(p[1])}")`));
      L.push(
        '            .build();',
        '',
        '        Response response = client.newCall(request).execute();',
        '        System.out.println(response.body().string());',
        '    }',
        '}',
      );
      return L.join('\n');
    }

    case 'javaUnirest': {
      const fnMap: Record<string, string> = {
        GET: 'get',
        POST: 'post',
        PUT: 'put',
        DELETE: 'delete',
        PATCH: 'patch',
        HEAD: 'head',
        OPTIONS: 'options',
      };
      const call = fnMap[r.m]
        ? `Unirest.${fnMap[r.m]}("${cgEsc(r.url)}")`
        : `Unirest.request("${r.m}", "${cgEsc(r.url)}")`;
      L.push(
        'import kong.unirest.HttpResponse;',
        'import kong.unirest.Unirest;',
        '',
        'public class Main {',
        '    public static void main(String[] args) {',
        `        HttpResponse<String> response = ${call}`,
      );
      r.hs.forEach((p) => L.push(`            .header("${cgEsc(p[0])}", "${cgEsc(p[1])}")`));
      if (r.body) L.push(`            .body("${cgEsc(r.body)}")`);
      L.push(
        '            .asString();',
        '        System.out.println(response.getBody());',
        '    }',
        '}',
      );
      return L.join('\n');
    }

    case 'javascriptAxios':
      L.push("const axios = require('axios');", '', 'const config = {');
      L.push(`  method: '${r.m.toLowerCase()}',`);
      L.push(`  url: ${jsStr(r.url)},`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  data: ${jsStr(r.body)}`);
      L.push(
        '};',
        '',
        'axios(config)',
        '  .then(function (response) { console.log(response.data); })',
        '  .catch(function (error) { console.error(error); });',
      );
      return L.join('\n');

    case 'javascriptFetch':
      L.push(`fetch(${jsStr(r.url)}, {`);
      L.push(`  method: '${r.m}',`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  body: ${jsStr(r.body)}`);
      L.push(
        '})',
        '  .then(function (response) { return response.text(); })',
        '  .then(function (text) { console.log(text); });',
      );
      return L.join('\n');

    case 'javascriptJquery':
      L.push('$.ajax({', `  url: ${jsStr(r.url)},`, `  method: '${r.m}',`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  data: ${jsStr(r.body)},`);
      L.push('  success: function (result) { console.log(result); }', '});');
      return L.join('\n');

    case 'javascriptXhr':
      L.push('var xhr = new XMLHttpRequest();', `xhr.open('${r.m}', ${jsStr(r.url)});`);
      r.hs.forEach((p) => L.push(`xhr.setRequestHeader(${jsStr(p[0])}, ${jsStr(p[1])});`));
      L.push('xhr.onload = function () { console.log(xhr.responseText); };');
      L.push(r.body ? `xhr.send(${jsStr(r.body)});` : 'xhr.send();');
      return L.join('\n');

    case 'kotlinOkHttp': {
      const ct = r.hs.find((p) => /^content-type$/i.test(p[0]));
      L.push('import okhttp3.*', '', 'fun main() {', '    val client = OkHttpClient()', '');
      if (r.body) {
        L.push(`    val mediaType = "${kotlinStr(ct ? ct[1] : 'text/plain')}".toMediaType()`);
        L.push(`    val body = "${kotlinStr(r.body)}".toRequestBody(mediaType)`);
      }
      L.push(
        '    val request = Request.Builder()',
        `        .url("${kotlinStr(r.url)}")`,
        `        .method("${r.m}", ${r.body ? 'body' : 'null'})`,
      );
      r.hs.forEach((p) => L.push(`        .addHeader("${kotlinStr(p[0])}", "${kotlinStr(p[1])}")`));
      L.push(
        '        .build()',
        '',
        '    val response = client.newCall(request).execute()',
        '    println(response.body?.string())',
        '}',
      );
      return L.join('\n');
    }

    case 'nodeAxios':
      L.push("const axios = require('axios');", '', 'const options = {');
      L.push(`  method: '${r.m}',`, `  url: ${jsStr(r.url)},`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  data: ${jsStr(r.body)}`);
      L.push(
        '};',
        '',
        'axios.request(options).then(function (response) {',
        '  console.log(response.data);',
        '}).catch(function (error) {',
        '  console.error(error);',
        '});',
      );
      return L.join('\n');

    case 'nodeFetch':
      L.push("const fetch = require('node-fetch');", '', `fetch(${jsStr(r.url)}, {`);
      L.push(`  method: '${r.m}',`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  body: ${jsStr(r.body)}`);
      L.push(
        '})',
        '  .then(function (res) { return res.text(); })',
        '  .then(function (text) { console.log(text); });',
      );
      return L.join('\n');

    case 'nodeNative': {
      const u = cgParseUrl(r.url);
      L.push(
        `const ${u.scheme} = require('${u.scheme}');`,
        '',
        'const options = {',
        `  method: '${r.m}',`,
        `  hostname: ${jsStr(u.hostname)},`,
        `  port: ${u.port},`,
        `  path: ${jsStr(u.path)},`,
      );
      if (r.hs.length > 0) {
        L.push('  headers: {');
        r.hs.forEach((p, i) => L.push(`    ${jsStr(p[0])}: ${jsStr(p[1])}${i < r.hs.length - 1 ? ',' : ''}`));
        L.push('  },');
      }
      L.push(
        '};',
        '',
        `const req = ${u.scheme}.request(options, function (res) {`,
        "  res.on('data', function (chunk) { process.stdout.write(chunk); });",
        '});',
      );
      if (r.body) L.push(`req.write(${jsStr(r.body)});`);
      L.push('req.end();');
      return L.join('\n');
    }

    case 'nodeRequest':
      L.push("const request = require('request');", '', 'const options = {');
      L.push(`  method: '${r.m}',`, `  url: ${jsStr(r.url)},`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  body: ${jsStr(r.body)}`);
      L.push('};', '', 'request(options, function (error, response, body) {', '  console.log(body);', '});');
      return L.join('\n');

    case 'nodeUnirest': {
      const fnMap: Record<string, string> = {
        GET: 'get',
        POST: 'post',
        PUT: 'put',
        DELETE: 'delete',
        PATCH: 'patch',
        HEAD: 'head',
        OPTIONS: 'options',
      };
      L.push("const unirest = require('unirest');", '');
      L.push(fnMap[r.m] ? `unirest.${fnMap[r.m]}(${jsStr(r.url)})` : `unirest('${r.m}', ${jsStr(r.url)})`);
      if (r.hs.length > 0) cgJsHeaders(L, r.hs, 2);
      if (r.body) L.push(`  .send(${jsStr(r.body)})`);
      L.push('  .end(function (response) {', '    console.log(response.body);', '  });');
      return L.join('\n');
    }

    case 'php-curl':
      L.push('<?php', '$curl = curl_init();', '', 'curl_setopt_array($curl, [');
      L.push(`  CURLOPT_URL => "${phpEsc(r.url)}",`);
      L.push('  CURLOPT_RETURNTRANSFER => true,');
      L.push(`  CURLOPT_CUSTOMREQUEST => "${r.m}",`);
      if (r.body) L.push(`  CURLOPT_POSTFIELDS => "${phpEsc(r.body)}",`);
      L.push('  CURLOPT_HTTPHEADER => [');
      r.hs.forEach((p) => L.push(`    "${phpEsc(`${p[0]}: ${p[1]}`)}",`));
      L.push(
        '  ],',
        ']);',
        '',
        '$response = curl_exec($curl);',
        '$err = curl_error($curl);',
        'curl_close($curl);',
        '',
        'if ($err) { echo "cURL Error: " . $err; } else { echo $response; }',
      );
      return L.join('\n');

    case 'phpGuzzle':
      L.push(
        '<?php',
        '',
        '$client = new \\GuzzleHttp\\Client();',
        '',
        `$response = $client->request("${r.m}", "${phpEsc(r.url)}", [`,
      );
      if (r.hs.length > 0) {
        L.push("    'headers' => [");
        r.hs.forEach((p, i) => L.push(`        "${phpEsc(p[0])}" => "${phpEsc(p[1])}"${i < r.hs.length - 1 ? ',' : ''}`));
        L.push('    ],');
      }
      if (r.body) L.push(`    'body' => "${phpEsc(r.body)}"`);
      L.push(']);', '', 'echo $response->getBody();');
      return L.join('\n');

    case 'pythonNative': {
      const u = cgParseUrl(r.url);
      const cls = u.scheme === 'https' ? 'HTTPSConnection' : 'HTTPConnection';
      const hostPort = u.port ? `${u.hostname}:${u.port}` : u.hostname;
      L.push('import http.client', '', `conn = http.client.${cls}("${hostPort}")`, `payload = ${pyStr(r.body)}`);
      if (r.hs.length > 0) {
        L.push('', 'headers = {');
        r.hs.forEach((p) => L.push(`    ${pyStr(p[0])}: ${pyStr(p[1])},`));
        L.push('}');
      }
      L.push(
        '',
        `conn.request("${r.m}", "${u.path.replace(/"/g, '\\"')}", payload, ${r.hs.length > 0 ? 'headers' : '{}'})`,
        '',
        'res = conn.getresponse()',
        'data = res.read()',
        'print(data.decode("utf-8"))',
      );
      return L.join('\n');
    }

    case 'python-requests':
    default: {
      const fnMap: Record<string, string> = {
        GET: 'get',
        POST: 'post',
        PUT: 'put',
        DELETE: 'delete',
        HEAD: 'head',
        PATCH: 'patch',
        OPTIONS: 'options',
      };
      L.push('import requests', '', `url = "${cgEsc(r.url)}"`, '');
      if (r.hs.length > 0) {
        L.push('headers = {');
        r.hs.forEach((p) => L.push(`    ${pyStr(p[0])}: ${pyStr(p[1])},`));
        L.push('}', '');
      }
      const tail = (r.hs.length > 0 ? ', headers=headers' : '') + (r.body ? `, data=${pyStr(r.body)}` : '');
      L.push(fnMap[r.m] ? `response = requests.${fnMap[r.m]}(url${tail})` : `response = requests.request("${r.m}", url${tail})`);
      L.push('', 'print(response.text)');
      return L.join('\n');
    }
  }
}
