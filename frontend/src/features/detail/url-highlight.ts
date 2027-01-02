// ============================================================
// Pure URL syntax tokenizer styled with codethemes.css --hl-* tokens
// (with safe --wb-* fallbacks). Zero DOM dependencies.
// ============================================================

export type UrlTokenKind =
  | 'scheme'
  | 'sep'
  | 'host'
  | 'port'
  | 'path'
  | 'queryKey'
  | 'queryEq'
  | 'queryVal'
  | 'hash'
  | 'plain';

export interface UrlToken {
  kind: UrlTokenKind;
  text: string;
}

export const URL_TOKEN_COLORS: Record<UrlTokenKind, string> = {
  scheme: 'var(--hl-keyword, var(--wb-primary))',
  sep: 'var(--hl-punctuation, var(--wb-on-surface-variant))',
  host: 'var(--hl-title, var(--wb-on-surface))',
  port: 'var(--hl-number, var(--wb-tertiary))',
  path: 'var(--hl-string, var(--wb-on-surface))',
  queryKey: 'var(--hl-attr, var(--wb-primary))',
  queryEq: 'var(--hl-operator, var(--wb-on-surface-variant))',
  queryVal: 'var(--hl-literal, var(--wb-on-surface))',
  hash: 'var(--hl-comment, var(--wb-on-surface-variant))',
  plain: 'var(--wb-on-surface)',
};

function push(out: UrlToken[], kind: UrlTokenKind, text: string): void {
  if (!text) return;
  out.push({ kind, text });
}

function tokenizeQuery(query: string, out: UrlToken[]): void {
  if (!query) return;
  const parts = query.split('&');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) push(out, 'sep', '&');
    const seg = parts[i];
    if (!seg) continue;
    const eqIdx = seg.indexOf('=');
    if (eqIdx < 0) {
      push(out, 'queryKey', seg);
    } else {
      push(out, 'queryKey', seg.slice(0, eqIdx));
      push(out, 'queryEq', '=');
      push(out, 'queryVal', seg.slice(eqIdx + 1));
    }
  }
}

function tokenizeAuthority(authority: string, out: UrlToken[]): void {
  if (!authority) return;
  // Preserve optional userinfo (user:pass@)
  const atIdx = authority.lastIndexOf('@');
  let hostPort = authority;
  if (atIdx >= 0) {
    push(out, 'plain', authority.slice(0, atIdx));
    push(out, 'sep', '@');
    hostPort = authority.slice(atIdx + 1);
  }
  if (!hostPort) return;

  // IPv6 literal: [::1]:8080
  if (hostPort.startsWith('[')) {
    const closeIdx = hostPort.indexOf(']');
    if (closeIdx >= 0) {
      push(out, 'host', hostPort.slice(0, closeIdx + 1));
      const rest = hostPort.slice(closeIdx + 1);
      if (rest.startsWith(':') && rest.length > 1) {
        push(out, 'sep', ':');
        push(out, 'port', rest.slice(1));
      } else {
        push(out, 'plain', rest);
      }
      return;
    }
  }

  const colonIdx = hostPort.lastIndexOf(':');
  if (colonIdx > 0 && /^\d+$/.test(hostPort.slice(colonIdx + 1))) {
    push(out, 'host', hostPort.slice(0, colonIdx));
    push(out, 'sep', ':');
    push(out, 'port', hostPort.slice(colonIdx + 1));
  } else {
    push(out, 'host', hostPort);
  }
}

/**
 * Splits a URL string into contiguous typed token spans whose concatenation
 * always equals the original input string.
 */
export function tokenizeUrl(input: string): UrlToken[] {
  if (!input) return [];
  const out: UrlToken[] = [];

  // Preserve leading/trailing whitespace verbatim
  const leadMatch = /^\s+/.exec(input);
  const trailMatch = /\s+$/.exec(input);
  const lead = leadMatch ? leadMatch[0] : '';
  const bodyEnd = trailMatch && trailMatch.index > lead.length ? trailMatch.index : input.length;
  const body = input.slice(lead.length, bodyEnd);
  const trail = input.slice(bodyEnd);

  if (lead) push(out, 'plain', lead);
  if (!body) {
    if (trail) push(out, 'plain', trail);
    return out;
  }

  // Split hash fragment first
  const hashIdx = body.indexOf('#');
  const beforeHash = hashIdx >= 0 ? body.slice(0, hashIdx) : body;
  const hashPart = hashIdx >= 0 ? body.slice(hashIdx) : '';

  // Split query string next
  const qIdx = beforeHash.indexOf('?');
  const beforeQuery = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
  const queryPart = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';
  const hasQuery = qIdx >= 0;

  // Detect scheme://authority/path
  const schemeSepIdx = beforeQuery.indexOf('://');
  if (schemeSepIdx > 0 && /^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(beforeQuery.slice(0, schemeSepIdx))) {
    push(out, 'scheme', beforeQuery.slice(0, schemeSepIdx));
    push(out, 'sep', '://');
    const afterScheme = beforeQuery.slice(schemeSepIdx + 3);
    const slashIdx = afterScheme.indexOf('/');
    if (slashIdx >= 0) {
      tokenizeAuthority(afterScheme.slice(0, slashIdx), out);
      push(out, 'path', afterScheme.slice(slashIdx));
    } else {
      tokenizeAuthority(afterScheme, out);
    }
  } else if (beforeQuery.startsWith('/')) {
    // Relative path URL
    push(out, 'path', beforeQuery);
  } else {
    // Opaque scheme (e.g. mailto:, data:) vs schemeless host/path
    const opaqueMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*)(:)(.*)$/.exec(beforeQuery);
    if (opaqueMatch && !/^\d+(\/|$)/.test(opaqueMatch[3])) {
      push(out, 'scheme', opaqueMatch[1]);
      push(out, 'sep', opaqueMatch[2]);
      push(out, 'plain', opaqueMatch[3]);
    } else {
      const slashIdx = beforeQuery.indexOf('/');
      if (slashIdx >= 0) {
        tokenizeAuthority(beforeQuery.slice(0, slashIdx), out);
        push(out, 'path', beforeQuery.slice(slashIdx));
      } else {
        tokenizeAuthority(beforeQuery, out);
      }
    }
  }

  if (hasQuery) {
    push(out, 'sep', '?');
    tokenizeQuery(queryPart, out);
  }
  if (hashPart) {
    push(out, 'hash', hashPart);
  }
  if (trail) {
    push(out, 'plain', trail);
  }

  return out;
}
