// @vitest-environment jsdom
import { act, createRef, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor, type EditorHandle, type EditorProps } from '../src/Editor'

describe('controlled plain-text editor', () => {
  const container = document.createElement('div')
  const ref = createRef<EditorHandle>()
  let root: ReturnType<typeof createRoot>
  let props: EditorProps
  const draft = () => container.querySelector<HTMLElement>('.ProseMirror')!
  function render(overrides: Partial<EditorProps> = {}) {
    props = { ...props, ...overrides }
    act(() =>
      root.render(
        <StrictMode>
          <Editor ref={ref} {...props} />
        </StrictMode>,
      ),
    )
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    document.body.appendChild(container)
    root = createRoot(container)
    props = {
      text: '🌊 go go\n\n',
      active: null,
      highlights: [{ id: 'second', start: 6, end: 8, reviewed: false }],
      onChange: vi.fn(),
      onSelect: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      placeholder: 'Begin typing',
    }
    // jsdom has no layout engine. Give the editor a zero-sized caret rect.
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => new DOMRect()
    render()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('binds the second occurrence and maps a selection after an external change', () => {
    expect(container.querySelectorAll('.ProseMirror')).toHaveLength(1)
    const marker = draft().querySelector<HTMLElement>('.highlight')!
    expect(marker.textContent).toBe('go')
    expect(marker.previousSibling?.textContent).toBe('🌊 go ')
    marker.click()
    expect(props.onSelect).toHaveBeenCalledWith('second')
    ref.current!.select(6, 8)
    expect(window.getSelection()?.toString()).toBe('go')
    render({ text: '🌊 sail go\n\n', highlights: [] })
    expect(draft().textContent).toBe('🌊 sail go\n\n')
    expect(window.getSelection()?.toString()).toBe('go')
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('pastes plain text with literal spaces and blank lines', () => {
    ref.current!.select(6, 8)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? 'A  B\r\n\r\n🌊' : '<b>Wrong</b>') },
    })
    draft().dispatchEvent(event)
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith('🌊 go A  B\n\n🌊\n\n')
    expect(draft().querySelector('b')).toBeNull()
  })

  it('keeps every line when a keyboard inserts several paragraphs in one event', () => {
    render({ text: '', highlights: [] })
    ref.current!.focus()
    const event = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: 'Ferry timeline.\r\n\r\nWe waited.',
      bubbles: true,
      cancelable: true,
    })
    draft().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith('Ferry timeline.\n\nWe waited.')
  })

  it('reads the most recent undo callback and keyboard-navigates highlights', () => {
    const onUndo = vi.fn()
    render({ onUndo })
    draft().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'z', ctrlKey: true }))
    expect(onUndo).toHaveBeenCalledTimes(1)
    draft().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'F8' }))
    expect(props.onSelect).toHaveBeenCalledWith('second')
  })
})
