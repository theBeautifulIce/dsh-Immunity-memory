import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { API_PATH, mountApi } from '../packages/memory-plugin/lib/api.js'

// The manager is exercised over its real HTTP boundary, with an in-memory engine double.
const storageIdentity = 'fixture/profile/notes.sqlite'
const project = { id: 'project-note', title: 'Project note', ownerKind: 'project', ownerProjectId: 'project-A',
  visibility: 'inherit', effectiveVisibility: 'private', visibilityEditable: true, version: 2 }
const writes = []
const engine = { status: () => ({ storage: { path: storageIdentity } }), setNoteVisibility(request) {
  writes.push(request)
  if (request.expectedVersion !== project.version) throw Object.assign(new Error('Stale note'), { code: 'REVISION_CONFLICT' })
  Object.assign(project, { visibility: request.visibility, effectiveVisibility: request.visibility === 'inherit' ? 'private' : request.visibility,
    version: project.version + 1 })
  return { ...project }
} }
let server
mountApi({ register: route => { server = createServer(route.handler) } }, engine, () => {}, {
  authorize: req => req.headers['x-fixture-auth'] === 'yes' ? undefined : 401,
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = 'http://127.0.0.1:' + server.address().port + API_PATH
async function post(params, auth = true) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth && { 'x-fixture-auth': 'yes' }) },
    body: JSON.stringify({ method: 'notes.visibility.save', params }) })
}
try {
  const args = { storageIdentity, id: project.id, expectedVersion: 2, expectedVisibility: 'inherit', visibility: 'shared' }
  assert.equal((await post(args, false)).status, 401)
  assert.equal((await fetch(url + '/notes.visibility.save', { headers: { 'x-fixture-auth': 'yes' } })).status, 405)
  assert.equal((await post({ ...args, storageIdentity: 'old-store' })).status, 409)
  assert.equal(writes.length, 0)

  let panel, cursor = 0
  const slots = []
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], v => { slots[i] = v }] },
  }
  globalThis.window = { __ModuleLoader__: { load(def) { panel = def.factory(() => react).__internals.NoteVisibility } } }
  await import('../packages/memory-plugin/client.js')
  let refreshed = 0, item = { ...project }
  const api = async (method, params) => {
    assert.equal(method, 'notes.visibility.save')
    const res = await post({ ...params, profile: 'untrusted', ownerProjectId: 'forged', actor: 'agent' })
    const body = await res.json(); if (!body.ok) throw Object.assign(new Error(body.error.message), body.error)
    return body.value
  }
  const view = () => { cursor = 0; return panel({ item, lang: 'en', api, storageIdentity,
    onRefresh() { refreshed++; item = { ...project } } }) }
  const flat = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(flat) : [n, ...n.children.flatMap(flat)]
  const find = predicate => { const control = flat(view()).find(predicate); assert.ok(control); return control }
  const choose = value => find(n => n.type === 'select').props.onChange({ target: { value } })
  const save = () => find(n => n.type === 'button' && n.children.includes('Save visibility')).props.onClick()
  assert.match(JSON.stringify(view()), /project-A/)
  assert.match(JSON.stringify(view()), /Effective scope: Owner project only/)
  choose('shared'); assert.equal(writes.length, 0)
  assert.match(JSON.stringify(view()), /other projects in this profile/i)
  await save(); assert.equal(refreshed, 1)
  const { storageIdentity: ignored, ...expected } = args
  assert.deepEqual(writes, [expected]); assert.match(JSON.stringify(view()), /Effective scope: Across projects/)
  choose('private'); await save(); assert.equal(writes.at(-1).expectedVisibility, 'shared')
  assert.equal(writes.at(-1).expectedVersion, 3); assert.equal(refreshed, 2)
  choose('inherit'); project.version++; await save(); assert.equal(refreshed, 3); assert.equal(project.visibility, 'private')
  choose('inherit'); assert.match(JSON.stringify(view()), /Turning isolation off/)
  await save(); assert.equal(project.visibility, 'inherit'); assert.equal(refreshed, 4)
  item = { id: 'legacy', title: 'Old row', projectId: 'unverified project guess' }; slots.length = 0
  assert.match(JSON.stringify(view()), /Owner: Unconfirmed/); assert.doesNotMatch(JSON.stringify(view()), /Owner: General|unverified project guess/)
  assert.ok(!flat(view()).some(n => n.type === 'select'))
  item = { ...item, ownerKind: 'general', effectiveVisibility: 'session' }
  assert.match(JSON.stringify(view()), /Owner: General/); assert.match(JSON.stringify(view()), /Effective scope: Original session only/)
  console.log('Notebook visibility panel: ownership, effective scope, staged sharing, write/refresh, stale revision, and management HTTP boundaries passed.')
} finally { await new Promise(resolve => server.close(resolve)) }
