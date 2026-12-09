import type { Color, Register } from 'claude-code'

// A report block starts with a report glyph outside a fence and ends at the first blank line
// outside a fence.

export type Kind = 'done' | 'failed' | 'found' | 'decide' | 'act'

export type Part =
  | { kind: 'text'; text: string }
  | { kind: Kind; glyph: string; text: string }

const GLYPHS: Record<string, Kind> = {
  '✔': 'done',
  '✘': 'failed',
  '!': 'found',
  '?': 'decide',
  '»': 'act',
}

const OPENER = /^ {0,3}(\*\*|__)?(✔|✘|!|\?|»)(?=\s|\*\*|__)\s*/
const FENCE = /^ {0,3}(```|~~~)/

export function split(text: string): Part[] {
  const lines = text.split('\n')
  const parts: Part[] = []
  let plain: string[] = []
  let block: { kind: Kind; glyph: string; lines: string[] } | null = null
  let inFence = false

  const flushPlain = () => {
    const t = plain.join('\n').replace(/\s+$/, '')
    if (t.trim() !== '') parts.push({ kind: 'text', text: t })
    plain = []
  }
  const flushBlock = () => {
    if (block) {
      parts.push({ kind: block.kind, glyph: block.glyph, text: block.lines.join('\n').replace(/\s+$/, '') })
      block = null
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (FENCE.test(line)) inFence = !inFence
    const m = inFence ? null : OPENER.exec(line)
    if (m && !FENCE.test(line)) {
      flushBlock()
      flushPlain()
      // Move the glyph without breaking its Markdown emphasis.
      block = { kind: GLYPHS[m[2]], glyph: m[2], lines: [(m[1] ?? '') + line.slice(m[0].length)] }
      continue
    }
    if (block) {
      if (!inFence && line.trim() === '') {
        flushBlock()
        continue
      }
      block.lines.push(line)
      continue
    }
    plain.push(line)
  }
  flushBlock()
  flushPlain()
  return parts
}



// Read a label from leading bold text or a short colon prefix.
export function label(text: string): { label: string; rest: string } {
  const bold = /^(\*\*|__)(.+?)\1[ \t]*/.exec(text)
  if (bold) return { label: bold[2], rest: text.slice(bold[0].length) }
  const colon = /^([^:\n`]{1,40}:)[ \t]*/.exec(text)
  if (colon) return { label: colon[1], rest: text.slice(colon[0].length) }
  return { label: '', rest: text }
}

const COLOR: Record<Kind, Color> = {
  done: 'success',
  failed: 'error',
  found: 'claude',
  decide: 'warning',
  act: 'suggestion',
}

// Frame decisions and failures only; borders pollute copied text.
const FRAME: Record<Kind, { borderStyle?: string; paddingX?: number }> = {
  done: {},
  failed: { borderStyle: 'round', paddingX: 1 },
  decide: { borderStyle: 'round', paddingX: 1 },
  found: {},
  act: {},
}

export const register: Register = on => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const parts = split(e.props.text)
    if (!parts.some(p => p.kind !== 'text')) return next(e)

    const { Box, Text, Markdown } = $.ui.resolve(e)
    // NOTE: Let the engine render the opening prose so it preserves the reply bullet and
    // indent.
    const [first, ...rest] = parts
    const head = await next({ ...e, props: { ...e.props, text: first.text } })

    return (
      <Box flexDirection="column">
        {head}
        {rest.map((p, i) => {
          if (p.kind === 'text') {
            return (
              <Box key={`t${i}`} marginLeft={2} marginTop={1}>
                <Markdown text={p.text} />
              </Box>
            )
          }
          // Markdown takes no colour, so only the glyph and the label are drawn
          // as coloured Text; what follows stays markdown in the default colour.
          const { label: name, rest: after } = label(p.text)
          const head = `${p.glyph}${name ? ` ${name.replace(/`/g, '')}` : ''}`
          // Only the rest of the label's own line sits beside it; the lines under
          // it go below at a fixed indent, or a list would hang at the label's width.
          const [tail, ...below] = after.split('\n')
          const body = below.join('\n')
          return (
            <Box
              key={`b${i}`}
              marginLeft={2}
              marginTop={1}
              flexDirection="column"
              {...FRAME[p.kind]}
              borderColor={FRAME[p.kind].borderStyle ? COLOR[p.kind] : undefined}
            >
              <Box flexDirection="row">
                <Text color={COLOR[p.kind]} bold>
                  {tail ? `${head} ` : head}
                </Text>
                {tail !== '' && (
                  <Box flexGrow={1} flexShrink={1}>
                    <Markdown text={tail} />
                  </Box>
                )}
              </Box>
              {body.trim() !== '' && (
                <Box marginLeft={2}>
                  <Markdown text={body} />
                </Box>
              )}
            </Box>
          )
        })}
      </Box>
    )
  })
}
