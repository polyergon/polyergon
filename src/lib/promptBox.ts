// Claude Code's input box, found on the terminal screen so Cmd+A can select
// just the prompt being typed instead of the whole scrollback. Claude draws it
// as a ❯ line between two ─ rules; continuation lines are indented 2 spaces and
// long lines are wrapped by Claude itself (not by xterm).

export interface ScreenRow {
  text: string // translateToString(true): trailing spaces trimmed
  dim: boolean // every visible char (ignoring the ❯ marker) is dim: Claude's empty-prompt placeholder
}

export interface PromptBox {
  row: number // first content row, relative to the rows passed in
  col: number // where the typed text starts on that row (after "❯ ")
  length: number // cells to select from (col, row), spanning rows; 0 when the prompt is empty
  rows: number // content rows with text (for clearing)
  text: string // the prompt as typed: wraps rejoined, indentation removed
}

const RULE = /^─{10,}$/
const MARKER = /^\s*❯\s?/ // Claude may draw a non-breaking space after ❯

export function findPromptBox(rows: ScreenRow[], cols: number): PromptBox | null {
  const rules = rows.flatMap((r, i) => (RULE.test(r.text.trim()) ? [i] : []))
  if (rules.length < 2) return null
  const top = rules[rules.length - 2]
  const bottom = rules[rules.length - 1]
  const content = rows.slice(top + 1, bottom)
  const marker = content[0]?.text.match(MARKER)
  if (!marker) return null

  const row = top + 1
  const col = marker[0].length
  const lines = content.map((r, i) => (i === 0 ? r.text.slice(col) : r.text.replace(/^ {1,2}/, '')))
  let last = content.length - 1
  while (last > 0 && !lines[last].trim()) last--
  const empty = content.slice(0, last + 1).every((r, i) => r.dim || !lines[i].trim())
  if (empty) return { row, col, length: 0, rows: 1, text: '' }

  let text = lines[0]
  for (let i = 1; i <= last; i++) {
    const prev = content[i - 1].text
    const firstWord = lines[i].split(' ')[0]
    if (prev.length >= cols) text += lines[i] // a word broken mid-way at the edge
    else if (prev.length + 1 + firstWord.length > cols) text += ' ' + lines[i] // word wrap
    else text += '\n' + lines[i] // a real newline (Shift+Enter)
  }
  const length = (last * cols) + content[last].text.length - col
  return { row, col, length, rows: last + 1, text }
}

// Keys that empty Claude's input wherever the cursor is: Ctrl+End, then Ctrl+U
// (delete to line start) twice per row, since a second Ctrl+U joins the line
// above. Extra Ctrl+U on an empty prompt does nothing.
export function clearPromptKeys(box: PromptBox): string {
  return '\x1b[1;5F' + '\x15'.repeat(2 * box.rows + 2)
}
