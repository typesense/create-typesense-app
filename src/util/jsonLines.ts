// JSON strings can contain U+2028 and U+2029. Only LF separates JSONL records.
export async function* jsonLines(input: AsyncIterable<string>) {
  let first = true
  let pending = ''
  for await (const chunk of input) {
    const lines = (first ? chunk.replace(/^\uFEFF/, '') : chunk).split('\n')
    first = false
    lines[0] = pending + lines[0]
    pending = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) yield line
  }
  if (pending.trim()) yield pending
}
