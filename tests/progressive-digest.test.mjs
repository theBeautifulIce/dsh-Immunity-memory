import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectProgressiveCandidates, packProgressiveDigest } from '../packages/memory-plugin/lib/progressive-digest.js'

const entry = (id, content, critical = false) => ({ item: { id, title: '', content }, critical })
const recall = (query, rows, lexicalIds = []) => selectProgressiveCandidates(rows.map(r => r.item), {
  query, lexicalMatch: item => lexicalIds.includes(item.id), isCritical: item => item.pinned === true,
}).map(item => item.id)

for (const [query, fact] of [['最后期限', '提交截止日期为周五。'], ['rollback', 'Revert the deployment.'], ['截止日期', 'The deadline is Friday.']]) {
  test('zero lexical hits: ' + query, () => {
    const rows = [entry('yes', fact), entry('no', 'Lunch on Friday.')]
    rows.push({ item: { id: 'pin', pinned: true, content: 'Fixed constraint.' } })
    assert.deepEqual(recall(query, rows), ['yes', 'pin'])
    assert.deepEqual(recall(query, rows, ['no']), ['yes', 'no', 'pin'])
  })
}

test('no fallback for unrelated queries, partial English words, or partially matching compound intents', () => {
  const rows = [entry('release', 'revert the deployment')]
  for (const query of ['cafeteria', 'rollbacker', 'rollback deadline']) assert.deepEqual(recall(query, rows), [])
  assert.deepEqual(recall('rollback', [entry('stats', 'Prices revert to the mean.')]), [])
  assert.deepEqual(recall('backup quarterback', [entry('files', '创建备份。')]), [])
  const pin = { item: { id: 'pin', pinned: true, content: 'Rollback' } }
  assert.deepEqual(recall('rollback', [pin, ...rows], ['pin']), ['pin', 'release'])
})

test('no question keeps only authorized critical items', () => {
  const rows = [entry('private-fact', 'noise'), { item: { id: 'pin', pinned: true } }]
  for (const query of [undefined, '', ' \t\n ']) assert.deepEqual(recall(query, rows), ['pin'])
})

test('audit badge hue and credential color match as whole phrases only', () => {
  for (const [query, phrase] of [['badge hue', 'credential color'], ['credential color', 'badge hue']]) {
    const rows = [entry('yes', 'The ' + phrase + ' is amber.'), entry('no', 'The hue of the room is blue; its color is bright.')]
    assert.deepEqual(recall(query, rows), ['yes'])
    for (const fragment of ['badge', 'hue', 'credential', 'color', 'badge color', 'credential hue']) {
      assert.deepEqual(recall(fragment, rows), [])
    }
  }
})

test('long hit fits as an excerpt with its own exact, readable ID', () => {
  const r = packProgressiveDigest([entry('own-id', 'Keep this rule. ' + 'detail '.repeat(600))], { maxChars: 1200, topN: 1 })
  assert.match(r.text, /Keep this rule/)
  assert.match(r.text, /own-id/)
  assert.match(r.text, /…/)
  assert.ok(r.text.length < 400)
  assert.deepEqual(r.omitted, [])
})

test('critical rows have first claim on both item slots and characters', () => {
  const rows = [entry('low', 'noise'), entry('pin1', 'never remove ' + 'x'.repeat(300), true), entry('pin2', 'retain ' + 'y'.repeat(300), true), entry('pin3', 'protect', true)]
  const r = packProgressiveDigest(rows, { maxChars: 92, topN: 2 })
  assert.deepEqual(r.chunks.map(c => c.id), ['pin1', 'pin2'])
  assert.deepEqual(new Set(r.omitted), new Set(['low', 'pin3']))
  assert.match(r.text, /never/)
  assert.match(r.text, /retain/)
  assert.match(r.text, /overflow/i)
  assert.ok(r.text.length <= 92)
})

test('an unrepresentable ID is never cut or counted as included; tiny caps signal overflow', () => {
  const rows = [entry('oversize-id-'.repeat(100), 'value', true), entry('short', '😀'.repeat(24))]
  for (let maxChars = 0; maxChars <= 90; maxChars++) {
    const r = packProgressiveDigest(rows, { topN: 3, maxChars })
    assert.ok(r.text.length <= maxChars)
    assert.equal(r.overflow, true)
    assert.ok(r.omitted.includes(rows[0].item.id))
    assert.doesNotMatch(r.text, /oversize/)
    if (maxChars > 0) assert.ok(r.marker && r.text.includes(r.marker))
    assert.ok(r.text.isWellFormed())
    for (const c of r.chunks) assert.ok(c.text.includes(c.id))
  }
})

test('exact fit does not pay an overflow reservation; no candidates do not signal overflow', () => {
  const rows = [entry('one', 'content')]
  const first = packProgressiveDigest(rows, { maxChars: 200, topN: 1 })
  const exact = packProgressiveDigest(rows, { maxChars: first.text.length, topN: 1 })
  assert.deepEqual(exact, first)
  assert.equal(exact.overflow, false)
  assert.deepEqual(packProgressiveDigest([], { topN: 0, maxChars: 0 }).text, '')
})
