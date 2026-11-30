import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'
import { API_PATH, mountApi } from '../packages/memory-plugin/lib/api.js'

// Exercise the actual component handlers and HTTP route, without a live desktop or user library.
let component, cursor = 0
const slots = []
const react = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }] },
  useEffect() {}, useCallback: cb => cb, useRef: value => ({ current: value }),
}
globalThis.window = { __ModuleLoader__: { load(def) { component = def.factory(() => react).__internals.MaintenancePanel } } }
await import('../packages/memory-plugin/client.js')
const dir = mkdtempSync(join(tmpdir(), 'rc6-panel-'))
const settings = { storage: { dir, backupKeep: 10 }, maintenance: { archiveAfterDays: 30 } }
const open = () => createSqliteStore(null, () => {}, () => settings)
let store = open()
const start = () => createEngine({ store, initialSettings: settings, log: () => {} })
let engine = await start(), server
const notices = [], calls = []
try {
  mountApi({ register(route) { server = createServer(route.handler) } }, () => engine, () => {}, { store, authorize: () => undefined })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const api = async (method, params) => {
    calls.push(method)
    const res = await fetch('http://127.0.0.1:' + server.address().port + API_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) })
    const body = await res.json(); if (!body.ok) throw new Error(body.error.message)
    return body.value
  }
  const view = () => { cursor = 0; return component({ api, boot: { settings }, lang: 'en', notify: (s, level) => { notices.push(s); assert.notEqual(level, 'error', s) }, onChanged: () => {} }) }
  function flat(n) { return !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(flat) : [n, ...n.children.flatMap(flat)] }
  const find = pred => { const n = flat(view()).find(pred); assert.ok(n, String(pred)); return n }
  const button = label => find(n => n.type === 'button' && n.children.includes(label))
  const click = async label => { const b = button(label); assert.ok(!b.props.disabled, label); await b.props.onClick() }
  const change = (control, value) => control.props.onChange({ target: { value } })
  const saved = await engine.createItem({ type: 'note', layer: 'L4', content: 'reviewed durable fixture' }, 'user')
  await engine.bulkAction([saved.id], 'archive', 'user')
  const payload = { items: [{ id: 'review_entry', content: 'candidate review', layer: 'L4', ttlDays: 7,
    record: { schemaVersion: 2, kind: 'fact', key: 'panel.recovery', scope: 'global', summary: 'Recovery evidence', evidenceRefs: ['ev_source'], payload: { subject: 'panel', attribute: 'fixture', value: 'verified' } } }],
    meta: { records: { evidence: { ev_source: { quote: 'Fixture verified' } } } } }
  await engine.importData(payload)
  const candidate = engine.getItem('review_entry')
  assert.equal(candidate.record.state, 'candidate')
  await engine.reviewRecord(candidate.id, { action: 'adopt', expectedRevision: candidate.record.revision, reason: 'checked fixture' })
  const reviewed = engine.getItem(candidate.id).record
  assert.equal(reviewed.authority, 'reviewer')
  await click('Back up now')
  const early = (await store.listBackups())[0].name
  assert.ok(notices.some(s => s.endsWith(early)), 'receipt displays actual backup filename')
  await engine.createItem({ type: 'note', layer: 'L4', content: 'newer record' }, 'user')
  await click('Back up now')
  assert.equal((await store.listBackups()).length, 2)
  const data = JSON.stringify({ items: [{ id: 'replacement', content: 'new' }, {}] })
  change(find(n => n.type === 'textarea'), data)
  change(find(n => n.type === 'select' && n.props.value === 'merge'), 'replace')
  await click('Preview import')
  assert.ok(JSON.stringify(view()).includes('Import 1 · skip 1 · delete 3 · protect 0'))
  const before = engine.exportData().items
  await click('Cancel import'); assert.deepEqual(engine.exportData().items, before)
  assert.ok(calls.includes('data.import.preview') && !calls.includes('data.import'), 'preview cannot invoke an older unguarded mutation endpoint')
  await click('Preview import'); await click('Confirm import')
  assert.deepEqual(engine.exportData().items.map(i => i.id), ['replacement'])
  change(find(n => n.type === 'select' && n.props['aria-label'] === 'Select backup'), early)
  await click('Verify selected backup'); await click('Cancel restore')
  assert.ok(!calls.includes('backups.restore'))
  await click('Verify selected backup'); await click('Confirm restore')
  await store.close(); store = open(); engine = await start()
  assert.equal(engine.exportData().items.length, 2)
  assert.equal(engine.getItem(saved.id).status, 'archived')
  assert.deepEqual(engine.getItem(candidate.id).record, reviewed)
  console.log('Panel rehearsal passed: named backups ×2; mixed import preview/cancel/confirm; older snapshot verify/cancel/restore; archived row and full adopted review history recovered after reopening.')
} finally {
  if (server?.listening) await new Promise(r => server.close(r))
  store.close(); rmSync(dir, { recursive: true, force: true })
}
