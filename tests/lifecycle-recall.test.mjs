import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { emptyState } from '../packages/memory-plugin/lib/store.js'

test('a matched oversized entry is discoverable, and a fresh session reads its corrected detail', async () => {
  const workspace = process.cwd()
  const settings = normalizeSettings({ enhancement: { mode: 'scoped' }, prompt: { fullInject: false, overrideBudget: true, topN: 6, maxChars: 1200 } })
  let state = emptyState(settings)
  const engine = await createEngine({ store: { read: () => structuredClone(state), write: next => { state = structuredClone(next) } }, initialSettings: settings, log() {} })
  const content = 'Zephyr approval: ' + 'filler '.repeat(230) + 'OLD-VALUE'
  const item = await engine.createItem({ workspace, layer: 'L4', ttlDays: 30, title: 'Authorization', content }, 'user')
  const query = sessionId => {
    const scope = hostScope({ workspace, sessionId, turnId: 1 }, settings)
    engine.noteTurnContext({ scope, kind: 'user', text: 'zephyr approval' })
    return { scope, text: engine.promptDigest(Date.now(), workspace, { scope }) }
  }
  const first = query('audit-before')
  assert.ok(first.text.includes(item.id), 'long match must expose a retrievable ID')
  assert.ok(engine.getItem(item.id, first.scope).content.endsWith('OLD-VALUE'))
  await engine.updateItem(item.id, { ttlDays: 30, content: 'Zephyr approval: NEW-VALUE' }, 'user')
  const next = query('audit-after')
  assert.match(next.text, /NEW-VALUE/)
  assert.doesNotMatch(next.text, /OLD-VALUE/)
  assert.equal(engine.getItem(item.id, next.scope).content, 'Zephyr approval: NEW-VALUE')
})
