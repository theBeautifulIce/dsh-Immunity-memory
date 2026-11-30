// Deliberately small literal phrase families. Never use broad expansion as a ranking signal.
const concepts = [
  /\b(?:badge hue|credential color)\b/iu,
  /截止日期|最后期限|截止时间|\b(?:deadline|due date)\b/iu,
  /回滚|回退版本|撤回部署|\b(?:rollback|roll back|revert (?:the |a )?(?:deployment|release|commit|patch|migration))\b/iu,
  /备份|\b(?:backup copy|(?:data|database|file|snapshot) backup|back up (?:the )?(?:files|data|database))\b/iu,
  /只读|禁止写入|\bread[ -]only\b/iu,
]

/** authorizedItems must have passed the caller's lifecycle, layer and read-scope gates. */
export function selectProgressiveCandidates(authorizedItems, { query, lexicalMatch, isCritical }) {
  if (!query?.trim()) return authorizedItems.filter(isCritical)
  const direct = new Set(authorizedItems.filter(lexicalMatch))
  const fallback = direct.size > 0 ? [] : concepts.filter(re => re.test(query))
  return authorizedItems.filter(item => {
    if (isCritical(item) || direct.has(item)) return true
    if (!fallback.length) return false
    const text = [item.title, item.content, ...(item.tags ?? []), ...(item.questions ?? [])].join(' ')
    return fallback.every(re => re.test(text))
  })
}

function excerpt(text, chars) {
  if (text.length <= chars) return text
  const prefix = text.slice(0, Math.max(0, chars - 1)).replace(/[\uD800-\uDBFF]$/u, '')
  return prefix + '…'
}

// Allocate complete IDs plus minimum excerpts first. Share the remaining space rather
// than letting the first long constraint crowd out the text of every later one.
export function packProgressiveDigest(ranked, { maxChars, topN }) {
  const limit = Math.max(0, Math.floor(maxChars))
  const slots = Math.max(0, Math.floor(topN))
  const ordered = [...ranked.filter(r => r.critical), ...ranked.filter(r => !r.critical)]
  const rows = ordered.map(({ item, critical }) => {
    const title = excerpt(String(item.title ?? '').trim().replace(/\s+/gu, ' '), 40)
    const body = String(item.content ?? '').trim().replace(/\s+/gu, ' ')
    const summary = excerpt([title, body].filter(Boolean).join('：'), 200)
    const prefix = '[' + item.id + '] '
    const firstWidth = summary.codePointAt(0) > 0xffff ? 2 : 1
    const minimum = Math.min(summary.length, firstWidth + 1)
    return { id: item.id, critical: !!critical, prefix, summary, minimum }
  })
  function reserve(marker) {
    const kept = [], omitted = []
    let room = limit - marker.length
    for (const row of rows) {
      const cost = row.prefix.length + row.minimum + Number(!!marker || kept.length > 0)
      if (kept.length >= slots || cost > room) omitted.push(row.id)
      else { kept.push(row); room -= cost }
    }
    return { kept, omitted, room }
  }
  let marker = ''
  let allocation = reserve(marker)
  if (allocation.omitted.length && limit) {
    const footer = 'Memory context overflow.'
    marker = limit >= footer.length ? footer : '…'
    allocation = reserve(marker)
    if (marker !== '…') {
      const compact = reserve('…')
      if (compact.kept.length > allocation.kept.length || compact.kept.filter(r => r.critical).length > allocation.kept.filter(r => r.critical).length) {
        marker = '…'; allocation = compact
      }
    }
  }
  let { room } = allocation
  const { kept, omitted } = allocation
  const chunks = kept.map(({ id, critical, prefix, summary, minimum }, i) => {
    const width = Math.min(summary.length, minimum + Math.floor(room / (kept.length - i)))
    const text = prefix + excerpt(summary, width)
    room -= text.length - prefix.length - minimum
    return { id, critical, text }
  })
  const text = [...chunks.map(c => c.text), marker].filter(Boolean).join('\n')
  return { chunks, omitted, overflow: omitted.length > 0, marker, text }
}
