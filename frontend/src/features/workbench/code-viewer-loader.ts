// ============================================================
// Lazy-loaded native ESM CodeMirror 6 runtime (Spec #1 / Ticket #5).
//
// ALL @codemirror/* and @lezer/highlight imports live inside dynamic import()
// calls here so Vite emits CodeMirror and each language mode as separate async
// chunks completely excluded from main.html's first-screen static tags.
//
// Syntax highlight tokens bind directly to codethemes.css `--hl-*` CSS custom
// properties, so switching body[data-codetheme] across all 15 CODE_THEMES
// updates colors instantaneously without rebuilding EditorView.
// ============================================================
import type { CodeLanguage } from '../../lib/flow-detail';

export const GIANT_LINE_LIMIT = 20_000;

export interface CodeViewerController {
  setDoc(nextDoc: string): void;
  setLanguage(nextLang: CodeLanguage, docForCheck?: string): Promise<void>;
  setWordWrap(enabled: boolean): void;
  openFind(): void;
  getSelectionText(): string;
  destroy(): void;
}

interface CoreBundle {
  state: typeof import('@codemirror/state');
  view: typeof import('@codemirror/view');
  commands: typeof import('@codemirror/commands');
  search: typeof import('@codemirror/search');
  language: typeof import('@codemirror/language');
  lezerHighlight: typeof import('@lezer/highlight');
}

type LangExtension = import('@codemirror/state').Extension;

let corePromise: Promise<CoreBundle> | null = null;
const langCache = new Map<CodeLanguage, Promise<LangExtension>>();

function loadCore(): Promise<CoreBundle> {
  if (!corePromise) {
    corePromise = Promise.all([
      import('@codemirror/state'),
      import('@codemirror/view'),
      import('@codemirror/commands'),
      import('@codemirror/search'),
      import('@codemirror/language'),
      import('@lezer/highlight'),
    ])
      .then(([state, view, commands, search, language, lezerHighlight]) => ({
        state,
        view,
        commands,
        search,
        language,
        lezerHighlight,
      }))
      .catch((err) => {
        corePromise = null;
        throw err;
      });
  }
  return corePromise;
}

export function hasGiantLine(text: string, limit = GIANT_LINE_LIMIT): boolean {
  const s = text || '';
  if (s.length <= limit) return false;
  let pos = 0;
  let scanned = 0;
  while (pos < s.length && scanned < 4000) {
    const nl = s.indexOf('\n', pos);
    const len = nl < 0 ? s.length - pos : nl - pos;
    if (len > limit) return true;
    if (nl < 0) break;
    pos = nl + 1;
    scanned++;
  }
  return false;
}

function buildHttpRawExtension(core: CoreBundle): LangExtension {
  const { view, state } = core;
  const startDeco = view.Decoration.mark({ class: 'cm-http-start' });
  const hdrNameDeco = view.Decoration.mark({ class: 'cm-http-hdr-name' });
  const hdrSepDeco = view.Decoration.mark({ class: 'cm-http-hdr-sep' });
  const hdrValDeco = view.Decoration.mark({ class: 'cm-http-hdr-val' });

  const decorate = (ev: import('@codemirror/view').EditorView) => {
    const builder = new state.RangeSetBuilder<import('@codemirror/view').Decoration>();
    const doc = ev.state.doc;
    let inHeaders = true;
    const maxLines = Math.min(doc.lines, 400);
    for (let ln = 1; ln <= maxLines; ln++) {
      const line = doc.line(ln);
      if (ln === 1) {
        if (line.length > 0) builder.add(line.from, line.to, startDeco);
        continue;
      }
      if (!inHeaders) break;
      if (line.text.trim() === '') {
        inHeaders = false;
        continue;
      }
      const colon = line.text.indexOf(':');
      if (colon > 0) {
        builder.add(line.from, line.from + colon, hdrNameDeco);
        builder.add(line.from + colon, line.from + colon + 1, hdrSepDeco);
        if (colon + 1 < line.length) {
          builder.add(line.from + colon + 1, line.to, hdrValDeco);
        }
      }
    }
    return builder.finish();
  };

  return [
    view.ViewPlugin.fromClass(
      class {
        decorations;
        constructor(ev: import('@codemirror/view').EditorView) {
          this.decorations = decorate(ev);
        }
        update(upd: import('@codemirror/view').ViewUpdate) {
          if (upd.docChanged || upd.viewportChanged) {
            this.decorations = decorate(upd.view);
          }
        }
      },
      { decorations: (v) => v.decorations },
    ),
    view.EditorView.baseTheme({
      '.cm-http-start': { color: 'var(--hl-keyword, var(--wb-primary))', fontWeight: '600' },
      '.cm-http-hdr-name': { color: 'var(--hl-attr, var(--wb-primary))' },
      '.cm-http-hdr-sep': { color: 'var(--hl-punctuation, var(--wb-on-surface-variant))' },
      '.cm-http-hdr-val': { color: 'var(--hl-string, var(--wb-on-surface))' },
    }),
  ];
}

function loadLanguageExtension(lang: CodeLanguage, core?: CoreBundle): Promise<LangExtension> {
  if (lang === 'text') return Promise.resolve([]);
  if (lang === 'http-raw') {
    return core ? Promise.resolve(buildHttpRawExtension(core)) : Promise.resolve([]);
  }
  const existing = langCache.get(lang);
  if (existing) return existing;

  let p: Promise<LangExtension>;
  switch (lang) {
    case 'json':
      p = import('@codemirror/lang-json').then((m) => m.json());
      break;
    case 'html':
      p = import('@codemirror/lang-html').then((m) => m.html());
      break;
    case 'xml':
      p = import('@codemirror/lang-xml').then((m) => m.xml());
      break;
    case 'javascript':
      p = import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true, typescript: true }));
      break;
    case 'css':
      p = import('@codemirror/lang-css').then((m) => m.css());
      break;
    case 'yaml':
      p = import('@codemirror/lang-yaml').then((m) => m.yaml());
      break;
    default:
      p = Promise.resolve([]);
      break;
  }
  const tracked = p.catch((err) => {
    langCache.delete(lang);
    throw err;
  });
  langCache.set(lang, tracked);
  return tracked;
}

export interface CreateViewerOptions {
  parent: HTMLElement;
  doc: string;
  lang: CodeLanguage;
  wordWrap: boolean;
}

export async function createCodeViewer(opts: CreateViewerOptions): Promise<CodeViewerController> {
  const core = await loadCore();
  const { state, view, commands, search, language, lezerHighlight } = core;
  const { tags } = lezerHighlight;

  const langCompartment = new state.Compartment();
  const wrapCompartment = new state.Compartment();

  // Map Lezer highlight tags directly to existing codethemes.css --hl-* variables.
  const highlightStyle = language.HighlightStyle.define([
    { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--hl-comment)', fontStyle: 'var(--hl-comment-fs, italic)' },
    { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword], color: 'var(--hl-keyword)' },
    { tag: [tags.string, tags.special(tags.string), tags.inserted], color: 'var(--hl-string)' },
    { tag: [tags.regexp], color: 'var(--hl-regexp, var(--hl-string))' },
    { tag: [tags.number, tags.integer, tags.float], color: 'var(--hl-number)' },
    { tag: [tags.bool, tags.null, tags.atom], color: 'var(--hl-literal, var(--hl-keyword))' },
    { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--hl-attr, var(--hl-property, var(--hl-name)))' },
    { tag: [tags.attributeName], color: 'var(--hl-attribute, var(--hl-attr))' },
    { tag: [tags.attributeValue], color: 'var(--hl-string)' },
    { tag: [tags.tagName], color: 'var(--hl-name, var(--hl-tag))' },
    { tag: [tags.angleBracket, tags.squareBracket, tags.brace, tags.paren, tags.punctuation, tags.separator], color: 'var(--hl-punctuation)' },
    { tag: [tags.operator], color: 'var(--hl-operator, var(--hl-punctuation))' },
    { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--hl-type, var(--hl-built-in))' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--hl-title, var(--hl-built-in))' },
    { tag: [tags.variableName, tags.special(tags.variableName)], color: 'var(--hl-variable, var(--wb-on-surface))' },
    { tag: [tags.meta, tags.processingInstruction, tags.documentMeta], color: 'var(--hl-meta, var(--hl-comment))' },
    { tag: [tags.deleted], color: 'var(--hl-deletion, var(--wb-error))' },
    { tag: [tags.heading], color: 'var(--hl-section, var(--hl-title))', fontWeight: '600' },
    { tag: [tags.link, tags.url], color: 'var(--hl-link, var(--wb-primary))' },
  ]);

  const editorTheme = view.EditorView.theme({
    '&': {
      height: '100%',
      width: '100%',
      backgroundColor: 'var(--wb-surface-container-low)',
      color: 'var(--wb-on-surface)',
      fontFamily: 'var(--wb-font-mono)',
      fontSize: 'var(--wb-fs-sm)',
    },
    '.cm-scroller': {
      fontFamily: 'var(--wb-font-mono)',
      lineHeight: '1.55',
      overflow: 'auto',
      scrollbarWidth: 'thin',
      scrollbarColor: 'var(--wb-scrollbar-thumb, rgba(148, 160, 178, 0.24)) transparent',
    },
    '.cm-scroller::-webkit-scrollbar': {
      width: '6px',
      height: '6px',
    },
    '.cm-scroller::-webkit-scrollbar-thumb': {
      backgroundColor: 'var(--wb-scrollbar-thumb, rgba(148, 160, 178, 0.24))',
      borderRadius: '9999px',
    },
    '.cm-scroller::-webkit-scrollbar-thumb:hover': {
      backgroundColor: 'var(--wb-scrollbar-thumb-hover, rgba(148, 160, 178, 0.42))',
    },
    '.cm-scroller::-webkit-scrollbar-track': {
      backgroundColor: 'transparent',
    },
    '.cm-content': {
      padding: '10px 0',
      caretColor: 'var(--wb-primary)',
    },
    '.cm-line': {
      padding: '0 12px',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--wb-surface-container-low)',
      color: 'var(--wb-outline, var(--k-ln, var(--wb-on-surface-variant)))',
      borderRight: '1px solid var(--wb-divider-subtle, var(--wb-outline-variant))',
      fontSize: 'var(--wb-fs-xs)',
      fontVariantNumeric: 'tabular-nums',
      minWidth: '40px',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px 0 8px',
    },
    '.cm-foldGutter .cm-gutterElement': {
      padding: '0 3px',
      color: 'var(--wb-on-surface-variant)',
    },
    '.cm-activeLine': {
      backgroundColor: 'var(--wb-accent-subtle)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--wb-surface-container)',
      color: 'var(--wb-on-surface)',
    },
    '&.cm-focused': {
      outline: 'none',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--wb-primary-container) !important',
    },
    '.cm-searchMatch': {
      backgroundColor: 'var(--wb-warning-container)',
      outline: '1px solid var(--wb-warning)',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'var(--wb-primary-container)',
      outline: '1px solid var(--wb-primary)',
    },
    '.cm-panels': {
      backgroundColor: 'var(--wb-surface-container)',
      color: 'var(--wb-on-surface)',
      borderBottom: '1px solid var(--wb-outline-variant)',
    },
    '.cm-panels.cm-panels-top': {
      borderBottom: '1px solid var(--wb-outline-variant)',
    },
    '.cm-search': {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      padding: '6px 10px',
      fontSize: '12px',
      fontFamily: 'var(--wb-font-ui-effective, var(--wb-font-ui))',
    },
    '.cm-textfield': {
      backgroundColor: 'var(--wb-surface-container-lowest)',
      color: 'var(--wb-on-surface)',
      border: '1px solid var(--wb-outline-variant)',
      borderRadius: '4px',
      padding: '2px 6px',
      fontSize: '12px',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: 'var(--wb-surface-container-high)',
      color: 'var(--wb-on-surface)',
      border: '1px solid var(--wb-outline-variant)',
      borderRadius: '4px',
      padding: '2px 8px',
      cursor: 'pointer',
      fontSize: '12px',
    },
  });

  const safeLang = hasGiantLine(opts.doc) ? 'text' : opts.lang;
  const initialLangExt = await loadLanguageExtension(safeLang, core);

  const editorState = state.EditorState.create({
    doc: opts.doc,
    extensions: [
      view.lineNumbers(),
      view.highlightActiveLineGutter(),
      view.highlightActiveLine(),
      view.drawSelection(),
      language.foldGutter(),
      language.bracketMatching(),
      language.syntaxHighlighting(highlightStyle),
      search.search({ top: true }),
      search.highlightSelectionMatches(),
      state.EditorState.readOnly.of(true),
      view.EditorView.editable.of(false),
      view.keymap.of([...search.searchKeymap, ...commands.defaultKeymap, ...language.foldKeymap]),
      editorTheme,
      langCompartment.of(initialLangExt),
      wrapCompartment.of(opts.wordWrap ? view.EditorView.lineWrapping : []),
    ],
  });

  const editorView = new view.EditorView({
    state: editorState,
    parent: opts.parent,
  });

  let destroyed = false;
  let currentLang: CodeLanguage = safeLang;
  let langSeq = 0;

  return {
    setDoc(nextDoc: string) {
      if (destroyed) return;
      const cur = editorView.state.doc.toString();
      if (cur === nextDoc) return;
      editorView.dispatch({
        changes: { from: 0, to: cur.length, insert: nextDoc },
      });
    },
    async setLanguage(nextLang: CodeLanguage, docForCheck?: string) {
      if (destroyed) return;
      const docText = docForCheck !== undefined ? docForCheck : editorView.state.doc.toString();
      const target: CodeLanguage = hasGiantLine(docText) ? 'text' : nextLang;
      const seq = ++langSeq;
      if (target === currentLang) return;
      const ext = await loadLanguageExtension(target, core);
      if (destroyed || seq !== langSeq) return;
      currentLang = target;
      editorView.dispatch({
        effects: langCompartment.reconfigure(ext),
      });
    },
    setWordWrap(enabled: boolean) {
      if (destroyed) return;
      editorView.dispatch({
        effects: wrapCompartment.reconfigure(enabled ? view.EditorView.lineWrapping : []),
      });
    },
    openFind() {
      if (destroyed) return;
      search.openSearchPanel(editorView);
    },
    getSelectionText() {
      if (destroyed) return '';
      const sel = editorView.state.selection.main;
      if (sel.empty) return '';
      return editorView.state.sliceDoc(sel.from, sel.to);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      editorView.destroy();
    },
  };
}
