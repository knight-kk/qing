// ============================================================
// Lazy-loaded editable CodeMirror 6 runtime for Rule Editors.
// ALL @codemirror/* and @lezer/* imports live strictly inside dynamic import()
// calls so Vite emits them into async chunks excluded from main.html.
// ============================================================
import type { Extension } from '@codemirror/state';

export type RuleCodeLanguage =
  | 'json'
  | 'javascript'
  | 'html'
  | 'xml'
  | 'css'
  | 'yaml'
  | 'python'
  | 'http-raw'
  | 'text';

export interface CursorPosition {
  line: number;
  col: number;
}

export interface RuleCodeEditorController {
  setDoc(nextDoc: string): void;
  getDoc(): string;
  setLanguage(nextLang: RuleCodeLanguage): Promise<void>;
  setWordWrap(enabled: boolean): void;
  setReadOnly(readOnly: boolean): void;
  setDiffMode(enabled: boolean): void;
  setExtraExtensions(extensions: Extension[]): void;
  insertAtCursor(text: string): void;
  openFind(): void;
  focus(): void;
  destroy(): void;
}

interface EditorCoreBundle {
  state: typeof import('@codemirror/state');
  view: typeof import('@codemirror/view');
  commands: typeof import('@codemirror/commands');
  search: typeof import('@codemirror/search');
  language: typeof import('@codemirror/language');
  lezerHighlight: typeof import('@lezer/highlight');
}

let corePromise: Promise<EditorCoreBundle> | null = null;
const langCache = new Map<RuleCodeLanguage, Promise<Extension>>();

function loadCore(): Promise<EditorCoreBundle> {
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

/** Optional lazy loader for @codemirror/autocomplete (used by QPY_INTEL / M2 editors). */
export function loadAutocompleteModule(): Promise<typeof import('@codemirror/autocomplete')> {
  return import('@codemirror/autocomplete');
}

/** Optional lazy loader for @codemirror/lint (used by QPY_INTEL / M2 editors). */
export function loadLintModule(): Promise<typeof import('@codemirror/lint')> {
  return import('@codemirror/lint');
}

function buildHttpRawExtension(core: EditorCoreBundle): Extension {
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

function buildTemplateVarPlugin(core: EditorCoreBundle): Extension {
  const { view, state } = core;
  const varDeco = view.Decoration.mark({ class: 'rm-editor-var' });
  const VAR_RE = /\{\{[^{}\r\n]+\}\}/g;

  const decorate = (ev: import('@codemirror/view').EditorView) => {
    const builder = new state.RangeSetBuilder<import('@codemirror/view').Decoration>();
    for (const { from, to } of ev.visibleRanges) {
      const slice = ev.state.sliceDoc(from, to);
      VAR_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = VAR_RE.exec(slice)) !== null) {
        const start = from + m.index;
        builder.add(start, start + m[0].length, varDeco);
      }
    }
    return builder.finish();
  };

  return view.ViewPlugin.fromClass(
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
  );
}

function buildUnifiedDiffPlugin(core: EditorCoreBundle): Extension {
  const { view, state } = core;
  const addLine = view.Decoration.line({ class: 'rm-diff-add' });
  const delLine = view.Decoration.line({ class: 'rm-diff-del' });
  const hunkLine = view.Decoration.line({ class: 'rm-diff-hunk' });

  const decorate = (ev: import('@codemirror/view').EditorView) => {
    const builder = new state.RangeSetBuilder<import('@codemirror/view').Decoration>();
    const doc = ev.state.doc;
    for (const { from, to } of ev.visibleRanges) {
      let ln = doc.lineAt(from).number;
      const endLn = doc.lineAt(to).number;
      while (ln <= endLn) {
        const line = doc.line(ln);
        if (line.text.startsWith('@@')) {
          builder.add(line.from, line.from, hunkLine);
        } else if (line.text.startsWith('+') && !line.text.startsWith('+++')) {
          builder.add(line.from, line.from, addLine);
        } else if (line.text.startsWith('-') && !line.text.startsWith('---')) {
          builder.add(line.from, line.from, delLine);
        }
        ln++;
      }
    }
    return builder.finish();
  };

  return view.ViewPlugin.fromClass(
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
  );
}

function loadLanguageExtension(lang: RuleCodeLanguage, core: EditorCoreBundle): Promise<Extension> {
  if (lang === 'text') return Promise.resolve([]);
  if (lang === 'http-raw') return Promise.resolve(buildHttpRawExtension(core));

  const existing = langCache.get(lang);
  if (existing) return existing;

  let p: Promise<Extension>;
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
    case 'python':
      p = import('@codemirror/lang-python').then((m) => m.python());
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

export interface CreateRuleCodeEditorOptions {
  parent: HTMLElement;
  doc: string;
  lang: RuleCodeLanguage;
  wordWrap?: boolean;
  readOnly?: boolean;
  highlightVars?: boolean;
  diffMode?: boolean;
  placeholder?: string;
  extraExtensions?: Extension[];
  onChange?: (doc: string) => void;
  onCursorChange?: (pos: CursorPosition) => void;
}

export async function createRuleCodeEditor(
  opts: CreateRuleCodeEditorOptions,
): Promise<RuleCodeEditorController> {
  const core = await loadCore();
  const { state, view, commands, search, language, lezerHighlight } = core;
  const { tags } = lezerHighlight;

  const langCompartment = new state.Compartment();
  const wrapCompartment = new state.Compartment();
  const roCompartment = new state.Compartment();
  const diffCompartment = new state.Compartment();
  const extraCompartment = new state.Compartment();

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
    },
    '.cm-content': {
      padding: '8px 0',
      caretColor: 'var(--wb-primary)',
    },
    '.cm-line': {
      padding: '0 10px',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--wb-surface-container-low)',
      color: 'var(--wb-outline, var(--wb-on-surface-variant))',
      borderRight: '1px solid var(--wb-divider-subtle, var(--wb-outline-variant))',
      fontSize: 'var(--wb-fs-xs)',
      fontVariantNumeric: 'tabular-nums',
      minWidth: '38px',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px',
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
    '.cm-panels': {
      backgroundColor: 'var(--wb-surface-container)',
      color: 'var(--wb-on-surface)',
      borderBottom: '1px solid var(--wb-outline-variant)',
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

  const initialLangExt = await loadLanguageExtension(opts.lang, core);
  const diffPlugin = buildUnifiedDiffPlugin(core);
  let suppressChange = false;

  const updateListener = view.EditorView.updateListener.of((upd) => {
    if (upd.docChanged && !suppressChange && opts.onChange) {
      opts.onChange(upd.state.doc.toString());
    }
    if ((upd.selectionSet || upd.docChanged) && opts.onCursorChange) {
      const head = upd.state.selection.main.head;
      const line = upd.state.doc.lineAt(head);
      opts.onCursorChange({ line: line.number, col: head - line.from + 1 });
    }
  });

  const extensions: Extension[] = [
    view.lineNumbers(),
    view.highlightActiveLineGutter(),
    view.highlightActiveLine(),
    view.drawSelection(),
    commands.history(),
    language.indentOnInput(),
    language.foldGutter(),
    language.bracketMatching(),
    language.syntaxHighlighting(highlightStyle),
    search.search({ top: true }),
    search.highlightSelectionMatches(),
    view.keymap.of([
      commands.indentWithTab,
      ...commands.historyKeymap,
      ...search.searchKeymap,
      ...commands.defaultKeymap,
      ...language.foldKeymap,
    ]),
    editorTheme,
    updateListener,
    langCompartment.of(initialLangExt),
    wrapCompartment.of(opts.wordWrap ? view.EditorView.lineWrapping : []),
    roCompartment.of([
      state.EditorState.readOnly.of(Boolean(opts.readOnly)),
      view.EditorView.editable.of(!opts.readOnly),
    ]),
    diffCompartment.of(opts.diffMode ? diffPlugin : []),
    extraCompartment.of(opts.extraExtensions ?? []),
  ];

  if (opts.highlightVars !== false) {
    extensions.push(buildTemplateVarPlugin(core));
  }
  if (opts.placeholder) {
    extensions.push(view.placeholder(opts.placeholder));
  }

  const editorView = new view.EditorView({
    state: state.EditorState.create({ doc: opts.doc, extensions }),
    parent: opts.parent,
  });

  if (opts.onCursorChange) {
    opts.onCursorChange({ line: 1, col: 1 });
  }

  let destroyed = false;
  let currentLang: RuleCodeLanguage = opts.lang;
  let langSeq = 0;

  return {
    setDoc(nextDoc: string) {
      if (destroyed) return;
      const cur = editorView.state.doc.toString();
      if (cur === nextDoc) return;
      suppressChange = true;
      try {
        editorView.dispatch({ changes: { from: 0, to: cur.length, insert: nextDoc } });
      } finally {
        suppressChange = false;
      }
    },
    getDoc() {
      return destroyed ? '' : editorView.state.doc.toString();
    },
    async setLanguage(nextLang: RuleCodeLanguage) {
      if (destroyed || nextLang === currentLang) return;
      const seq = ++langSeq;
      const ext = await loadLanguageExtension(nextLang, core);
      if (destroyed || seq !== langSeq) return;
      currentLang = nextLang;
      editorView.dispatch({ effects: langCompartment.reconfigure(ext) });
    },
    setWordWrap(enabled: boolean) {
      if (destroyed) return;
      editorView.dispatch({
        effects: wrapCompartment.reconfigure(enabled ? view.EditorView.lineWrapping : []),
      });
    },
    setReadOnly(readOnly: boolean) {
      if (destroyed) return;
      editorView.dispatch({
        effects: roCompartment.reconfigure([
          state.EditorState.readOnly.of(readOnly),
          view.EditorView.editable.of(!readOnly),
        ]),
      });
    },
    setDiffMode(enabled: boolean) {
      if (destroyed) return;
      editorView.dispatch({
        effects: diffCompartment.reconfigure(enabled ? diffPlugin : []),
      });
    },
    setExtraExtensions(nextExtensions: Extension[]) {
      if (destroyed) return;
      editorView.dispatch({
        effects: extraCompartment.reconfigure(nextExtensions),
      });
    },
    insertAtCursor(text: string) {
      if (destroyed) return;
      const range = editorView.state.selection.main;
      editorView.dispatch({
        changes: { from: range.from, to: range.to, insert: text },
        selection: { anchor: range.from + text.length },
      });
      editorView.focus();
    },
    openFind() {
      if (destroyed) return;
      search.openSearchPanel(editorView);
    },
    focus() {
      if (!destroyed) editorView.focus();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      editorView.destroy();
    },
  };
}
