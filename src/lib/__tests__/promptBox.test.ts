import { findPromptBox, clearPromptKeys, type ScreenRow } from '../promptBox'

const COLS = 80
const RULE = '─'.repeat(COLS)
const rows = (lines: string[], dim: number[] = []): ScreenRow[] => lines.map((text, i) => ({ text, dim: dim.includes(i) }))

// Bottom of a real 80-column Claude Code screen
const screen = (input: string[], dim: number[] = []) => rows([
  ' ▐▛███▛█   Claude Code',
  '',
  '                                                     ctrl+g to edit in VS Code',
  RULE,
  ...input,
  RULE,
  '  ⏵⏵ auto mode on (shift+tab to cycle)',
], dim.map(i => i + 4))

describe('findPromptBox', () => {
  it('selects a one-line prompt after the ❯ marker', () => {
    const box = findPromptBox(screen(['❯ hello world']), COLS)
    expect(box).toEqual({ row: 4, col: 2, length: 11, rows: 1, text: 'hello world' })
  })

  it('accepts a non-breaking space after the marker', () => {
    expect(findPromptBox(screen(['❯\u00a0hello']), COLS)).toMatchObject({ col: 2, text: 'hello' })
  })

  it('rejoins Claude-wrapped lines and keeps real newlines', () => {
    const box = findPromptBox(screen([
      '❯ hello world first line',
      '  second line here and a much longer third part that will definitely wrap past',
      '  the eighty column edge of the box',
    ]), COLS)!
    expect(box.text).toBe('hello world first line\nsecond line here and a much longer third part that will definitely wrap past the eighty column edge of the box')
    expect(box.rows).toBe(3)
    // from col 2 of the first row to the end of "…edge of the box" two rows down
    expect(box.length).toBe(2 * COLS + '  the eighty column edge of the box'.length - 2)
  })

  it('joins a word broken at the right edge without a space', () => {
    const long = 'x'.repeat(COLS - 2)
    expect(findPromptBox(screen([`❯ ${long}`, '  yyy']), COLS)!.text).toBe(long + 'yyy')
  })

  it('ignores trailing empty rows in the box', () => {
    expect(findPromptBox(screen(['❯ one', '  two', '']), COLS)).toMatchObject({ text: 'one\ntwo', rows: 2 })
  })

  it('treats the dim placeholder as an empty prompt', () => {
    expect(findPromptBox(screen(['❯ Try "fix lint errors"'], [0]), COLS)).toMatchObject({ length: 0, text: '' })
    expect(findPromptBox(screen(['❯ ']), COLS)).toMatchObject({ length: 0, text: '' })
  })

  it('finds nothing without Claude’s box (other agents, a shell)', () => {
    expect(findPromptBox(rows(['$ ls', 'a b c', '$ ']), COLS)).toBeNull()
    expect(findPromptBox(rows([RULE, 'some table row', RULE]), COLS)).toBeNull()
  })

  it('uses the bottom-most box when rules appear in the scrollback too', () => {
    const box = findPromptBox(rows([RULE, '❯ old', RULE, 'output', RULE, '❯ new', RULE]), COLS)
    expect(box).toMatchObject({ row: 5, text: 'new' })
  })
})

describe('clearPromptKeys', () => {
  it('moves to the end, then deletes two Ctrl+U per row plus slack', () => {
    expect(clearPromptKeys({ row: 0, col: 2, length: 5, rows: 3, text: '' })).toBe('\x1b[1;5F' + '\x15'.repeat(8))
  })
})
