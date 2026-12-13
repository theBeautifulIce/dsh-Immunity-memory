import assert from 'node:assert/strict'
import test from 'node:test'
import { authorizeMemoryRequest, mountApi } from '../packages/memory-plugin/lib/api.js'
import { hostTurnStart } from '../packages/memory-plugin/lib/read-scope.js'

test('DSH 0.3 requires a live owner, even when the host also has the old API', () => {
  const stop = new AbortController()
  const owner = { signal: stop.signal, principal: { kind: 'owner' } }
  const modern = { admit() {}, requestRejection() { assert.fail('legacy route') } }
  assert.equal(authorizeMemoryRequest(modern, {}, owner), undefined)
  assert.equal(authorizeMemoryRequest(modern, {}, { ...owner, principal: { kind: 'other' } }), 403)
  assert.equal(authorizeMemoryRequest(modern, {}), 401)
  const desktop022 = { ...modern, admit: () => ({ peer: owner }) }
  assert.equal(authorizeMemoryRequest(desktop022, {}), undefined)
  assert.equal(authorizeMemoryRequest({ ...modern, admit: () => ({ rejection: 403 }) }, {}), 403)
  stop.abort()
  assert.equal(authorizeMemoryRequest(desktop022, {}), 401)
  assert.equal(authorizeMemoryRequest(modern, {}, owner), 401)
  assert.equal(authorizeMemoryRequest({}, {}, owner), 401)
  const old = { requestRejection: req => req.local ? undefined : 403 }
  assert.equal(authorizeMemoryRequest(old, { local: true }), undefined)
  assert.equal(authorizeMemoryRequest(old, {}), 403)
})

test('a revoked peer cannot finish a request started while still admitted', async () => {
  const stop = new AbortController()
  const peer = { signal: stop.signal, principal: { kind: 'owner' } }
  const routes = []
  let invoked = false
  mountApi({ register: route => routes.push(route) }, {}, () => {}, {
    authorize: (req, identity) => authorizeMemoryRequest({ admit() {} }, req, identity),
    updates: () => ({ action: () => { invoked = true } }),
  })
  const [route] = routes
  assert.equal(route.auth, 'required')
  const req = { method: 'POST', url: route.path, headers: { host:'localhost', 'content-type':'application/json', 'x-dsh-memory-update':'1' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { stop.abort(); yield Buffer.from('{"method":"plugin.update","params":{"action":"check"}}') } }
  const response = { setHeader() {}, end() {} }
  await route.handler(req, response, peer)
  assert.equal(response.statusCode, 401)
  assert.equal(invoked, false)
})

test('session turn boundaries use the current agent service, including an explicitly closed turn', () => {
  const session = {}
  const older = { stateOf: () => ({ openTurnStartSeq: 17 }) }
  let seq = 3
  const services = { agents: { turnBoundaryOf: s => {
    assert.equal(s, session)
    return { openTurnStartSeq: seq }
  } }, sessionProjections: older }
  const ctx = { get: k => services[k] }
  assert.equal(hostTurnStart(ctx, session), 3)
  seq = null
  assert.equal(hostTurnStart(ctx, session), null)
  delete services.agents
  assert.equal(hostTurnStart(ctx, session), 17)
})
