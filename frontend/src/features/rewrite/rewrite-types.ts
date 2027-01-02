// ============================================================
// Rewrite Feature Types (Wave 2A / Issue #6)
// Mirrors Go backend structs in src/core/internal/proxy/rule.go
// and src/core/internal/proxy/rewrite_modes.go.
// ============================================================

/** Canonical kebab-case rewrite rule types used by the Svelte UI */
export type RewriteType =
  | 'replace-req'
  | 'replace-resp'
  | 'redirect'
  | 'modify-req'
  | 'modify-resp';

/** Wire-format camelCase rewrite rule types expected by Go /api/rules */
export type ApiRewriteType =
  | 'replaceRequest'
  | 'replaceResponse'
  | 'redirect'
  | 'modifyRequest'
  | 'modifyResponse';

export type RewriteBodyType = 'text' | 'json' | 'xml' | 'html' | 'dynamic' | 'file' | 'empty';

export type ModifyScope = 'query' | 'header' | 'body';

export type ModifyAction =
  | 'set'
  | 'replace'
  | 'remove'
  | 'jsonSet'
  | 'jsonRemove'
  | 'textReplace'
  | 'formSet'
  | 'formReplace'
  | 'formRemove'
  | 'formJsonSet'
  | 'formJsonRemove';

export type ModifyValueType = 'string' | 'number' | 'boolean' | 'null' | 'json';

export interface ModifyOp {
  scope: ModifyScope;
  action: ModifyAction;
  field?: string;
  key?: string;
  value?: string;
  valueType?: ModifyValueType | '';
  createMissing?: boolean;
  pattern?: string;
  replace?: string;
  regex?: boolean;
  caseSensitive?: boolean;
  enabled?: boolean;
  remark?: string;
}

export interface HeaderRow {
  id: string;
  name: string;
  value: string;
}

export interface RewriteRule {
  id: string;
  enabled: boolean;
  kind?: 'request' | 'response' | '';
  method?: string;
  urlPattern?: string;
  target?: string;
  headerName?: string;
  value?: string;
  op?: string;
  bodyMatch?: string;
  bodyReplace?: string;
  name?: string;
  remark?: string;
  matchType?: string;
  wildcardEnabled?: boolean;
  bodyType?: RewriteBodyType | string;
  filter?: string;
  folder?: string;
  type?: ApiRewriteType | RewriteType | string;
  statusValue?: string;
  headersValue?: string;
  bodyValue?: string;
  statusOn?: boolean;
  queryOn?: boolean;
  headersOn?: boolean;
  bodyOn?: boolean;
  redirectTo?: string;
  redirectExclude?: string;
  preserveHost?: boolean;
  reqMethod?: string;
  reqPath?: string;
  mods?: ModifyOp[];
  directResponse?: boolean;
  directSendUpstream?: boolean;
}

export interface RewriteConfig {
  enabled: boolean;
  folders: string[];
  mutexFolders: string[];
}

export interface RewriteUploadResult {
  ok: boolean;
  path?: string;
  name?: string;
  size?: number;
  error?: string;
}

export interface UpsertRuleResult {
  ok: boolean;
  status: string;
  rule: RewriteRule;
  autoMuted?: number;
}

export interface RewritePrefill {
  action?: 'new' | 'edit' | string;
  id?: string;
  ruleId?: string;
  name?: string;
  remark?: string;
  type?: RewriteType | ApiRewriteType | string;
  folder?: string;
  method?: string;
  urlPattern?: string;
  filter?: string;
  statusValue?: string;
  headersValue?: string;
  bodyValue?: string;
  bodyType?: RewriteBodyType | string;
  redirectTo?: string;
  redirectExclude?: string;
  preserveHost?: boolean;
  reqMethod?: string;
  reqPath?: string;
  mods?: ModifyOp[];
  directResponse?: boolean;
  directSendUpstream?: boolean;
  openTab?: 'url' | 'query' | 'header' | 'body';
  ts?: number;
}

export interface ModifyAssistContext {
  ruleId: string | null;
  target: 'req' | 'resp';
  scope: ModifyScope;
  ops: ModifyOp[];
  ruleName?: string;
  ruleUrl?: string;
  ruleMethod?: string;
  wildcard?: boolean;
  preferredFlowId?: string;
}

export interface DynamicAssistContext {
  ruleId: string | null;
  target: 'req' | 'resp';
  bodyText: string;
  ruleName?: string;
  ruleUrl?: string;
  ruleMethod?: string;
  wildcard?: boolean;
  preferredFlowId?: string;
}
