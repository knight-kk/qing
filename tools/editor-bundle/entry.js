import {
  EditorState,
  Compartment,
  StateField,
  StateEffect,
  EditorSelection,
  Prec,
  Text,
} from "@codemirror/state";

import {
  EditorView,
  keymap,
  Decoration,
  ViewPlugin,
  MatchDecorator,
  placeholder,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  panels,
  showPanel,
  tooltips,
  hoverTooltip,
  showTooltip,
  getTooltip,
} from "@codemirror/view";

import {
  defaultKeymap,
  history,
  historyKeymap,
  undo,
  redo,
  indentWithTab,
  indentMore,
  indentLess,
  selectAll,
  toggleComment,
  insertNewlineAndIndent,
} from "@codemirror/commands";

import {
  SearchQuery,
  openSearchPanel,
  closeSearchPanel,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  searchKeymap,
  search,
  setSearchQuery,
  getSearchQuery,
  searchPanelOpen,
  highlightSelectionMatches,
  SearchCursor,
  RegExpCursor,
} from "@codemirror/search";

import {
  autocompletion,
  completionKeymap,
  acceptCompletion,
  closeCompletion,
  startCompletion,
  completionStatus,
  snippetCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeFromList,
} from "@codemirror/autocomplete";

import {
  linter,
  lintGutter,
  setDiagnostics,
  nextDiagnostic,
  openLintPanel,
  closeLintPanel,
  diagnosticCount,
  forEachDiagnostic,
} from "@codemirror/lint";

import {
  json,
  jsonLanguage,
  jsonParseLinter,
} from "@codemirror/lang-json";

import {
  javascript,
  javascriptLanguage,
  typescriptLanguage,
  jsxLanguage,
} from "@codemirror/lang-javascript";

import {
  html,
  htmlLanguage,
} from "@codemirror/lang-html";

import {
  css,
  cssLanguage,
} from "@codemirror/lang-css";

import {
  yaml,
  yamlLanguage,
} from "@codemirror/lang-yaml";

import {
  xml,
  xmlLanguage,
} from "@codemirror/lang-xml";

import {
  python,
  pythonLanguage,
} from "@codemirror/lang-python";

import { shell as legacyShell } from "@codemirror/legacy-modes/mode/shell";
import { standardSQL as legacySql } from "@codemirror/legacy-modes/mode/sql";
import { protobuf as legacyProtobuf } from "@codemirror/legacy-modes/mode/protobuf";
import { diff as legacyDiff } from "@codemirror/legacy-modes/mode/diff";
import { properties as legacyProperties } from "@codemirror/legacy-modes/mode/properties";
import { http as legacyHttp } from "@codemirror/legacy-modes/mode/http";

import {
  LanguageSupport,
  Language,
  StreamLanguage,
  StringStream,
  syntaxHighlighting,
  HighlightStyle,
  defaultHighlightStyle,
  bracketMatching,
  indentOnInput,
  indentUnit,
  foldGutter,
  foldKeymap,
  foldAll,
  unfoldAll,
  foldCode,
  unfoldCode,
  foldService,
  codeFolding,
  foldedRanges,
  foldEffect,
  unfoldEffect,
  syntaxTree,
  ensureSyntaxTree,
} from "@codemirror/language";

import { tags } from "@lezer/highlight";

const QCM = {
  // @codemirror/state
  EditorState,
  Compartment,
  StateField,
  StateEffect,
  EditorSelection,
  Prec,
  Text,
  // @codemirror/view
  EditorView,
  keymap,
  Decoration,
  ViewPlugin,
  MatchDecorator,
  placeholder,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  panels,
  showPanel,
  tooltips,
  hoverTooltip,
  showTooltip,
  getTooltip,
  // @codemirror/commands
  defaultKeymap,
  history,
  historyKeymap,
  undo,
  redo,
  indentWithTab,
  indentMore,
  indentLess,
  selectAll,
  toggleComment,
  insertNewlineAndIndent,
  // @codemirror/search
  SearchQuery,
  openSearchPanel,
  closeSearchPanel,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  searchKeymap,
  search,
  setSearchQuery,
  getSearchQuery,
  searchPanelOpen,
  highlightSelectionMatches,
  SearchCursor,
  RegExpCursor,
  // @codemirror/autocomplete
  autocompletion,
  completionKeymap,
  acceptCompletion,
  closeCompletion,
  startCompletion,
  completionStatus,
  snippetCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeFromList,
  // @codemirror/lint
  linter,
  lintGutter,
  setDiagnostics,
  nextDiagnostic,
  openLintPanel,
  closeLintPanel,
  diagnosticCount,
  forEachDiagnostic,
  // @codemirror/lang-json
  json,
  jsonLanguage,
  jsonParseLinter,
  // @codemirror/lang-javascript
  javascript,
  javascriptLanguage,
  typescriptLanguage,
  jsxLanguage,
  // @codemirror/lang-html
  html,
  htmlLanguage,
  // @codemirror/lang-css
  css,
  cssLanguage,
  // @codemirror/lang-yaml
  yaml,
  yamlLanguage,
  // @codemirror/lang-xml
  xml,
  xmlLanguage,
  // @codemirror/lang-python
  python,
  pythonLanguage,
  // @codemirror/legacy-modes (tree-shaken single-mode stream parsers)
  legacyModes: {
    shell: legacyShell,
    sql: legacySql,
    protobuf: legacyProtobuf,
    diff: legacyDiff,
    properties: legacyProperties,
    http: legacyHttp,
  },
  // @codemirror/language
  LanguageSupport,
  Language,
  StreamLanguage,
  StringStream,
  syntaxHighlighting,
  HighlightStyle,
  defaultHighlightStyle,
  bracketMatching,
  indentOnInput,
  indentUnit,
  foldGutter,
  foldKeymap,
  foldAll,
  unfoldAll,
  foldCode,
  unfoldCode,
  foldService,
  codeFolding,
  foldedRanges,
  foldEffect,
  unfoldEffect,
  syntaxTree,
  ensureSyntaxTree,
  // @lezer/highlight
  tags,
};

if (typeof window !== "undefined") {
  window.QCM = QCM;
}
