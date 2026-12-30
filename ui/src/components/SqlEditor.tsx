import { useEffect, useRef, useState } from 'react'
import { EditorState, Compartment, StateEffect, StateField } from '@codemirror/state'
import {
  EditorView,
  Decoration,
  DecorationSet,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  placeholder as cmPlaceholder,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from '@codemirror/commands'
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
  foldGutter,
} from '@codemirror/language'
import { sql, PostgreSQL, MSSQL, PLSQL, MySQL, SQLite } from '@codemirror/lang-sql'
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, CompletionContext } from '@codemirror/autocomplete'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { loadSnippets } from '../lib/snippets'
import { tags as t } from '@lezer/highlight'
import { Play, ListOrdered, Sparkles, MessageSquare, CheckSquare } from 'lucide-react'
import { CompletionItem, DbEngine } from '../types/db'
import { sqlListForPaste } from '../lib/sqlList'
import { getStatementAtCursor, splitSqlStatements, SqlStatementRange } from '../lib/sqlStatements'
import { L } from '../i18n'

export interface EditorSelectionMeta {
  selectedText: string
  selectionLength: number
  cursorLine: number
  cursorCol: number
  activeStatement: SqlStatementRange | null
  totalStatements: number
}

// --sx-*: kendi sözdizimi renkleri olan temalar (Cobalt 2) index.css'te verir
const darkHighlight = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--sx-keyword, #7dd3fc)', fontWeight: '600' },
  { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], color: 'var(--sx-name, #e2e8f0)' },
  { tag: [t.function(t.variableName), t.labelName], color: 'var(--sx-function, #c4b5fd)' },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: 'var(--sx-constant, #fca5a5)' },
  { tag: [t.definition(t.name), t.separator], color: 'var(--sx-punctuation, #94a3b8)' },
  { tag: t.number, color: 'var(--sx-number, #fbbf24)' },
  { tag: [t.typeName, t.className, t.changed, t.annotation, t.modifier, t.self, t.namespace], color: 'var(--sx-type, #fbbf24)' },
  { tag: [t.operator, t.operatorKeyword], color: 'var(--sx-operator, #38bdf8)' },
  { tag: [t.url, t.escape, t.regexp, t.link, t.special(t.string)], color: 'var(--sx-special, #5eead4)' },
  { tag: [t.meta, t.comment], color: 'var(--sx-comment, #64748b)', fontStyle: 'italic' },
  { tag: t.string, color: 'var(--sx-string, #6ee7b7)' },
  { tag: t.bool, color: 'var(--sx-number, #f472b6)', fontWeight: '600' },
  { tag: t.null, color: 'var(--sx-number, #f87171)', fontWeight: '600' },
  { tag: t.punctuation, color: 'var(--sx-punctuation, #94a3b8)' },
])

const lightHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#0369a1', fontWeight: '600' },
  { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], color: '#0f172a' },
  { tag: [t.function(t.variableName), t.labelName], color: '#6d28d9' },
  { tag: [t.typeName, t.className, t.number], color: '#b45309' },
  { tag: [t.operator, t.operatorKeyword], color: '#0284c7' },
  { tag: [t.meta, t.comment], color: '#94a3b8', fontStyle: 'italic' },
  { tag: t.string, color: '#047857' },
  { tag: t.bool, color: '#be185d', fontWeight: '600' },
  { tag: t.null, color: '#b91c1c', fontWeight: '600' },
  { tag: t.punctuation, color: '#475569' },
])

// Subtle active-statement background decoration
const setActiveStmtRange = StateEffect.define<{ from: number; to: number } | null>()
const activeStmtLineDeco = Decoration.line({
  attributes: { style: 'background: color-mix(in srgb, var(--accent) 3%, transparent); border-left: 2px solid color-mix(in srgb, var(--accent) 45%, transparent);' },
})
const activeStmtField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setActiveStmtRange)) {
        if (!e.value) return Decoration.none
        const fromLine = tr.state.doc.lineAt(Math.min(e.value.from, tr.state.doc.length)).number
        const toLine = tr.state.doc.lineAt(Math.min(e.value.to, tr.state.doc.length)).number
        const decos = []
        for (let ln = fromLine; ln <= toLine; ln++) {
          decos.push(activeStmtLineDeco.range(tr.state.doc.line(ln).from))
        }
        return Decoration.set(decos)
      }
    }
    return value.map(tr.changes)
  },
  provide: (f) => EditorView.decorations.from(f),
})

function snippetSource(context: CompletionContext) {
  const word = context.matchBefore(/[\p{L}\w]+/u)
  if (!word) return null
  return { from: word.from, options: loadSnippets().map((s) => ({ label: s.name, apply: s.sql, type: 'text', detail: L('parçacık') })) }
}

interface SqlEditorProps {
  value: string
  onChange?: (val: string) => void
  onExecute?: (sqlText: string, mode: 'selected' | 'current' | 'all') => void
  onSave?: () => void
  onFormat?: () => void
  onSelectionMeta?: (meta: EditorSelectionMeta) => void
  engine: DbEngine
  theme: 'dark' | 'light'
  completions?: CompletionItem[]
  readOnly?: boolean
  showContextMenu?: boolean
  placeholderText?: string
}

function buildSchemaDict(items?: CompletionItem[]) {
  const dict: Record<string, string[]> = {}
  if (!items) return dict
  for (const it of items) {
    dict[it.table] = it.columns
    if (it.schema) dict[`${it.schema}.${it.table}`] = it.columns
  }
  return dict
}

export function SqlEditor({
  value,
  onChange,
  onExecute,
  onSave,
  onFormat,
  onSelectionMeta,
  engine,
  theme,
  completions,
  readOnly = false,
  showContextMenu = false,
  placeholderText = L('-- Birden fazla sorguyu ";" ile ayırın.\n-- Bir bölümü seçip "Seçileni Çalıştır" veya imlecin olduğu sorguyu Ctrl+Enter / F5 ile çalıştırın.'),
}: SqlEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const langComp = useRef(new Compartment())
  const themeComp = useRef(new Compartment())
  const roComp = useRef(new Compartment())
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; hasSelection: boolean } | null>(null)

  const engineRef = useRef(engine)
  engineRef.current = engine

  const callbacksRef = useRef({ onChange, onExecute, onSave, onFormat, onSelectionMeta })
  callbacksRef.current = { onChange, onExecute, onSave, onFormat, onSelectionMeta }

  useEffect(() => {
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  const emitMeta = (view: EditorView) => {
    const state = view.state
    const docText = state.doc.toString()
    const sel = state.selection.main
    const selectedText = sel.empty ? '' : state.sliceDoc(sel.from, sel.to)
    const line = state.doc.lineAt(sel.head)
    const stmts = splitSqlStatements(docText, engine)
    const active = stmts.length > 0 ? getStatementAtCursor(docText, sel.head, engine) : null

    // Highlight active statement only when multiple statements exist and nothing selected
    const shouldHighlight = !readOnly && sel.empty && stmts.length > 1 && active != null
    view.dispatch({
      effects: setActiveStmtRange.of(shouldHighlight ? { from: active.from, to: active.to } : null),
    })

    callbacksRef.current.onSelectionMeta?.({
      selectedText,
      selectionLength: selectedText.length,
      cursorLine: line.number,
      cursorCol: sel.head - line.from + 1,
      activeStatement: active,
      totalStatements: stmts.length,
    })
  }

  const runSmart = (view: EditorView) => {
    const sel = view.state.selection.main
    if (!sel.empty) {
      const text = view.state.sliceDoc(sel.from, sel.to)
      callbacksRef.current.onExecute?.(text, 'selected')
      return true
    }
    const docText = view.state.doc.toString()
    const stmt = getStatementAtCursor(docText, sel.head, engine)
    if (stmt) {
      callbacksRef.current.onExecute?.(stmt.text, 'current')
    } else {
      callbacksRef.current.onExecute?.(docText, 'all')
    }
    return true
  }

  const runAll = (view: EditorView) => {
    callbacksRef.current.onExecute?.(view.state.doc.toString(), 'all')
    return true
  }

  useEffect(() => {
    if (!containerRef.current) return

    const startState = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        foldGutter(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTyping: true }),
        // kullanıcının parçacıkları da tamamlama listesine girer
        EditorState.languageData.of(() => [{ autocomplete: snippetSource }]),
        highlightActiveLine(),
        highlightSelectionMatches(),
        activeStmtField,
        cmPlaceholder(placeholderText),
        EditorView.lineWrapping,
        // "IN (" sonrasına yapıştırılan listeyi tırnak ve virgülle biçimlendir
        EditorView.domEventHandlers({
          paste: (event, view) => {
            if (view.state.readOnly) return false
            const { from, to } = view.state.selection.main
            const list = sqlListForPaste(
              view.state.sliceDoc(Math.max(0, from - 5000), from),
              event.clipboardData?.getData('text/plain') ?? '',
              engineRef.current
            )
            if (list === null) return false
            event.preventDefault()
            view.dispatch({
              changes: { from, to, insert: list },
              selection: { anchor: from + list.length },
              userEvent: 'input.paste',
            })
            return true
          },
        }),
        // arayüz her yerde Ctrl yazar; macOS'ta Cmd'nin yanında Ctrl de çalışsın
        keymap.of([
          { key: 'Ctrl-Enter', run: runSmart },
          { key: 'Ctrl-r', run: runSmart, preventDefault: true },
          { key: 'Ctrl-Shift-Enter', run: runAll },
          { key: 'Mod-Enter', run: runSmart },
          { key: 'F5', run: runSmart },
          { key: 'Mod-r', run: runSmart, preventDefault: true },
          { key: 'Mod-Shift-Enter', run: runAll },
          { key: 'Mod-/', run: toggleComment },
          {
            key: 'Mod-s',
            run: () => {
              callbacksRef.current.onSave?.()
              return true
            },
          },
          {
            key: 'Mod-Shift-f',
            run: () => {
              callbacksRef.current.onFormat?.()
              return true
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        langComp.current.of(
          sql({
            dialect: engine === 'oracle' ? PLSQL : engine === 'mssql' ? MSSQL : engine === 'mysql' ? MySQL : engine === 'sqlite' ? SQLite : PostgreSQL,
            schema: buildSchemaDict(completions),
            upperCaseKeywords: true,
          })
        ),
        themeComp.current.of(
          syntaxHighlighting(theme === 'dark' ? darkHighlight : lightHighlight)
        ),
        roComp.current.of(EditorState.readOnly.of(readOnly)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            callbacksRef.current.onChange?.(update.state.doc.toString())
          }
          if (update.docChanged || update.selectionSet) {
            // Defer decoration dispatch outside update cycle
            queueMicrotask(() => {
              if (viewRef.current) emitMeta(viewRef.current)
            })
          }
        }),
      ],
    })

    const view = new EditorView({ state: startState, parent: containerRef.current })
    viewRef.current = view
    queueMicrotask(() => emitMeta(view))

    return () => {
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Sync external value changes
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (value !== current) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      })
    }
  }, [value])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: langComp.current.reconfigure(
        sql({
          dialect: engine === 'oracle' ? PLSQL : engine === 'mssql' ? MSSQL : engine === 'mysql' ? MySQL : engine === 'sqlite' ? SQLite : PostgreSQL,
          schema: buildSchemaDict(completions),
          upperCaseKeywords: true,
        })
      ),
    })
  }, [engine, completions])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: themeComp.current.reconfigure(
        syntaxHighlighting(theme === 'dark' ? darkHighlight : lightHighlight)
      ),
    })
  }, [theme])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: roComp.current.reconfigure(EditorState.readOnly.of(readOnly)),
    })
  }, [readOnly])

  return (
    <div
      className="relative w-full h-full overflow-hidden"
      onContextMenu={(e) => {
        if (!showContextMenu || !viewRef.current) return
        e.preventDefault()
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          hasSelection: !viewRef.current.state.selection.main.empty,
        })
      }}
    >
      <div ref={containerRef} className="w-full h-full overflow-hidden" />

      {ctxMenu && viewRef.current && (
        <div
          className="fixed z-50 min-w-[230px] rounded-xl p-1.5 animate-pop"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 240),
            top: Math.min(ctxMenu.y, window.innerHeight - 230),
            background: 'var(--bg-elevated)',
            boxShadow: 'var(--shadow-md)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {ctxMenu.hasSelection && (
            <CtxBtn
              icon={<CheckSquare size={13} style={{ color: 'var(--accent)' }} />}
              label={L('Seçileni Çalıştır')}
              shortcut="Ctrl+Enter"
              highlight
              onClick={() => {
                const v = viewRef.current!
                const sel = v.state.selection.main
                callbacksRef.current.onExecute?.(v.state.sliceDoc(sel.from, sel.to), 'selected')
                setCtxMenu(null)
              }}
            />
          )}
          <CtxBtn
            icon={<Play size={13} />}
            label={L('İmleçteki Sorguyu Çalıştır')}
            shortcut="F5"
            onClick={() => {
              const v = viewRef.current!
              const docText = v.state.doc.toString()
              const stmt = getStatementAtCursor(docText, v.state.selection.main.head, engine)
              callbacksRef.current.onExecute?.(stmt ? stmt.text : docText, 'current')
              setCtxMenu(null)
            }}
          />
          <CtxBtn
            icon={<ListOrdered size={13} />}
            label={L('Tüm Sorguları Çalıştır')}
            shortcut="Ctrl+Shift+↵"
            onClick={() => {
              callbacksRef.current.onExecute?.(viewRef.current!.state.doc.toString(), 'all')
              setCtxMenu(null)
            }}
          />
          <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
          <CtxBtn
            icon={<Sparkles size={13} />}
            label={L('SQL Formatla')}
            shortcut="Ctrl+Shift+F"
            onClick={() => {
              callbacksRef.current.onFormat?.()
              setCtxMenu(null)
            }}
          />
          <CtxBtn
            icon={<MessageSquare size={13} />}
            label={L('Yorum Satırı Aç / Kapat')}
            shortcut="Ctrl+/"
            onClick={() => {
              toggleComment(viewRef.current!)
              setCtxMenu(null)
            }}
          />
        </div>
      )}
    </div>
  )
}

function CtxBtn({
  icon,
  label,
  shortcut,
  onClick,
  highlight = false,
}: {
  icon: React.ReactNode
  label: string
  shortcut?: string
  onClick: () => void
  highlight?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)] transition-colors"
      style={{
        color: highlight ? 'var(--accent)' : 'var(--text)',
        fontWeight: highlight ? 600 : 400,
      }}
    >
      <span className="inline-flex items-center gap-2">
        {icon}
        {label}
      </span>
      {shortcut && (
        <span className="text-[10px] font-mono-sql" style={{ color: 'var(--text-dim)' }}>
          {shortcut}
        </span>
      )}
    </button>
  )
}
