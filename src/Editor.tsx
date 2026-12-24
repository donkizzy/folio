import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { baseKeymap } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { Schema } from 'prosemirror-model'
import { EditorState, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { highlightRuns, splitsPair, textPatch, type Highlight } from './editor-utils'

export type { Highlight } from './editor-utils'

export interface EditorProps {
  text: string
  onChange: (value: string) => void
  highlights: Highlight[]
  active: string | null
  onSelect: (id: string) => void
  onUndo: () => void
  onRedo: () => void
  placeholder: string
}

export interface EditorHandle {
  focus(): void
  reveal(start: number, end: number): void
  select(start: number, end: number): void
}

// A single, whitespace-preserving block makes newlines real characters, so the
// only difference between the API and editor coordinates is the opening node.
const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph' },
    paragraph: {
      content: 'text*',
      marks: '',
      code: true,
      toDOM: () => ['p', 0],
      parseDOM: [{ tag: 'p', preserveWhitespace: 'full' }],
    },
    text: {},
  },
})

function reveal(view: EditorView, start: number, end: number) {
  if (start < 0 || end < start || end > view.state.doc.textContent.length) return
  // Only scroll ancestors where the target is obscured. Reading a finding
  // must not steal focus from the review panel or move the writer's caret.
  for (let node = view.dom as HTMLElement | null; node; node = node.parentElement) {
    const root = node === document.scrollingElement
    if (
      !root &&
      (node.scrollHeight <= node.clientHeight || !/auto|scroll/.test(getComputedStyle(node).overflowY))
    )
      continue
    const top = root ? 0 : node.getBoundingClientRect().top
    const height = root ? window.innerHeight : node.clientHeight
    const from = view.coordsAtPos(start + 1).top - top
    const to = view.coordsAtPos(end + 1, -1).bottom - top
    const margin = Math.min(96, height / 4)
    if (from < margin || to > height - margin) {
      node.scrollTop += from - Math.max(margin, (height - (to - from)) / 2)
    }
    if (root) break
  }
}

function renderHighlights(view: EditorView, latest: { current: EditorProps }) {
  const { text, highlights, active, placeholder } = latest.current
  const before = view.state.doc.textContent
  let state = view.state
  if (before !== text) {
    const { start, end, replacement } = textPatch(before, text)
    state = state.apply(state.tr.insertText(replacement, start + 1, end + 1))
  }

  const runs = highlightRuns(text, highlights, active)
  const decorations = DecorationSet.create(
    state.doc,
    runs.map((run, index) =>
      Decoration.inline(run.start + 1, run.end + 1, {
        class: ['highlight', run.active && 'is-active', run.reviewed && 'is-reviewed']
          .filter(Boolean)
          .join(' '),
        'data-highlight-id': run.id,
        'data-run': String(index),
      }),
    ),
  )
  view.setProps({
    state,
    attributes: {
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': 'Draft text',
      'aria-keyshortcuts': 'F8 Shift+F8',
      'aria-placeholder': placeholder,
      'data-placeholder': placeholder,
      'data-empty': String(text.length === 0),
    },
    decorations: (current) => (current.doc === state.doc ? decorations : null),
    handleDOMEvents: {
      click(_, event) {
        if (!(event.target instanceof Element)) return false
        const target = event.target.closest<HTMLElement>('[data-run]')
        if (!target || !view.state.selection.empty || event.shiftKey) return false
        const run = runs[Number(target.dataset.run)]
        if (!run) return false
        const next = run.active ? run.ids[(run.ids.indexOf(run.id) + 1) % run.ids.length] : run.id
        if (next) latest.current.onSelect(next)
        return false
      },
      beforeinput(_, event) {
        // Some keyboards and dictation tools insert a full passage at once.
        // Keep its lines inside our single text block.
        if (
          event.inputType === 'insertText' &&
          event.cancelable &&
          !event.isComposing &&
          event.data &&
          /[\r\n]/.test(event.data)
        ) {
          event.preventDefault()
          view.dispatch(view.state.tr.insertText(event.data.replace(/\r\n?/g, '\n')).scrollIntoView())
          return true
        }
        if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return false
        event.preventDefault()
        if (event.inputType === 'historyUndo') latest.current.onUndo()
        else latest.current.onRedo()
        return true
      },
    },
  })
}

export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(props, ref) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  })

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        editor.current?.focus()
      },
      reveal(start, end) {
        if (editor.current) reveal(editor.current, start, end)
      },
      select(start, end) {
        const view = editor.current
        if (!view) return
        const text = view.state.doc.textContent
        if (
          start < 0 ||
          end < start ||
          end > text.length ||
          splitsPair(text, start) ||
          splitsPair(text, end)
        )
          return
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, start + 1, end + 1)),
        )
        view.focus()
        reveal(view, start, end)
      },
    }),
    [],
  )

  useLayoutEffect(() => {
    if (!host.current) return
    const { text } = latest.current
    const paragraph = schema.node('paragraph', null, text ? schema.text(text) : undefined)
    const state = EditorState.create({
      schema,
      doc: schema.node('doc', null, paragraph),
      plugins: [
        keymap({
          ...baseKeymap,
          'Mod-a': (s, dispatch) => {
            dispatch?.(s.tr.setSelection(TextSelection.create(s.doc, 1, s.doc.content.size - 1)))
            return true
          },
          'Mod-z': () => {
            latest.current.onUndo()
            return true
          },
          'Shift-Mod-z': () => {
            latest.current.onRedo()
            return true
          },
          'Ctrl-y': () => {
            latest.current.onRedo()
            return true
          },
          'Shift-Enter': (s, dispatch) => {
            dispatch?.(s.tr.insertText('\n').scrollIntoView())
            return true
          },
        }),
      ],
    })
    const view: EditorView = new EditorView(host.current, {
      state,
      // Pasting always prefers the system's text/plain flavor, even when
      // the source application also put styled HTML on the clipboard.
      handlePaste(v, event) {
        const value = event.clipboardData?.getData('text/plain')
        if (!value) return false
        v.dispatch(
          v.state.tr
            .insertText(value.replace(/\r\n?/g, '\n'))
            .setMeta('paste', true)
            .setMeta('uiEvent', 'paste')
            .scrollIntoView(),
        )
        return true
      },
      handleKeyDown(v, event) {
        if (event.key !== 'F8' || event.isComposing) return false
        const { highlights, active, onSelect } = latest.current
        const ordered = [...highlights].sort((a, b) => a.start - b.start)
        const index = ordered.findIndex((h) => h.id === active)
        const next = event.shiftKey
          ? index <= 0
            ? ordered.length - 1
            : index - 1
          : (index + 1) % ordered.length
        const h = ordered[next]
        if (!h) return false
        onSelect(h.id)
        reveal(v, h.start, h.end)
        return true
      },
      dispatchTransaction(tr) {
        const next = view.state.apply(tr)
        view.updateState(next)
        if (tr.docChanged) latest.current.onChange(next.doc.textContent)
      },
    })
    editor.current = view
    return () => {
      editor.current = null
      view.destroy()
    }
  }, [])

  useLayoutEffect(() => {
    const view = editor.current
    if (view) renderHighlights(view, latest)
  }, [props.text, props.active, props.highlights, props.placeholder])

  return <div className="folio-editor" ref={host} />
})
