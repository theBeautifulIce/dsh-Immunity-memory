import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderRoute } from '../packages/memory-plugin/lib/routing.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'

const settings = normalizeSettings({ enhancement: { mode: 'scoped' }, prompt: { fullInject: false, overrideBudget: true, topN: 1, maxChars: 1200 } })
const result = { trace: { applicable: [] }, project: null, skills: { selected: null, candidates: [] }, rules: [], assets: [], conflicts: [{ id: 'conflict', summary: 'check' }] }
test('critical authorized memory survives competition at the final prompt budget', () => {
  const packed = renderRoute(result, settings, 1200, [{ id: 'pin', text: '[pin] Key constraint', critical: true }])
  assert.deepEqual(packed.trace.included.map(x => x.id), ['pin'])
  assert.deepEqual(packed.trace.omitted, ['conflict'])
  assert.match(packed.text, /overflow/)
})
test('upstream omissions remain visible even without further routing overflow', () => {
  const packed = renderRoute({ ...result, conflicts: [] }, settings, 1200, [], ['earlier'])
  assert.deepEqual(packed.trace.omitted, ['earlier'])
  assert.match(packed.text, /overflow/)
})

test('leave a usable detail pointer when outer guidance shrinks a packed long match', () => {
  const packed = renderRoute({ ...result, conflicts: [] }, settings, 125, [{ id: 'match', text: '[match] ' + 'Example '.repeat(26), critical: false, progressive: true }])
  assert.match(packed.text, /\[match\]/)
  assert.ok(packed.text.length <= 125)
})
