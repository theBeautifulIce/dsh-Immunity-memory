import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'

const log = () => {}
const options = { enhancement: { mode: 'scoped' } }
const scope = hostScope({ sessionId: 'own-session', cwd: process.cwd(), turnId: '200' }, options)
const evt = (seq, type, data = {}) => ({ seq, type, data })
const user = (seq, text, kind = 'user') => evt(seq, 'user/message', {
  role: 'user', source: { kind }, content: [{ type: 'text', text }],
})

function sandbox() {
  let persisted
  let failure = false
  let writes = 0
  const engine = () => createEngine({
    store: {
      read: () => structuredClone(persisted),
      write(value) {
        assert.equal(failure, false, 'interrupted save')
        persisted = structuredClone(value)
        writes += 1
      },
    },
    log, initialSettings: options,
  })
  return { engine, stopWrite: (value) => { failure = value }, writes: () => writes }
}

test('R06 resumes committed positions and turn coordinates after interrupted catch-up', async () => {
  const box = sandbox()
  let engine = await box.engine()
  const events = [
    user(0, '永远记住祖先的话'),
    user(1, '记住启用前的历史'),
    evt(2, 'turn/start'),
    user(3, '请记住 Alpha 的要求'),
    user(4, '记住内部投影', 'injected'),
    evt(5, 'system/message'),
    { ...user(6, '记住被替换的投影'), surfaceOp: { op: 'replace' } },
    user(7, '不要记住这件事'),
    evt(8, 'turn/end'),
    evt(9, 'turn/start'),
    user(10, '请记住 Beta 的要求'),
  ]
  const range = (end, extra = {}) => ({
    ownFrom: 1, end, read: (from, to) => events.slice(from, to), ...extra,
  })
  assert.equal((await engine.observeCaptureEvents(scope, range(2))).queued, 0)
  assert.deepEqual(engine.meta().capture.pending, [])
  assert.equal((await engine.observeCaptureEvents(scope, range(5, { liveEvent: events[4] }))).queued, 1)
  assert.equal(engine.meta().capture.pending[0].turnId, '2')
  box.stopWrite(true)
  await assert.rejects(engine.observeCaptureEvents(scope, range(events.length)), { code: 'PERSIST_FAILED' })
  assert.equal(engine.meta().capture.pending.length, 1)
  box.stopWrite(false)
  engine = await box.engine()
  const resumed = await engine.observeCaptureEvents(scope, range(events.length))
  assert.deepEqual(resumed, { consumed: 6, queued: 1, remaining: 0 })
  assert.deepEqual(engine.meta().capture.pending.map((entry) => [entry.turnId, entry.text]), [
    ['2', '请记住 Alpha 的要求'], ['9', '请记住 Beta 的要求'],
  ])
  const finalEvidence = engine.resolveRecordEvidence([engine.meta().capture.pending[1].evidenceRef], scope).evidence[0]
  assert.deepEqual([finalEvidence.seq, finalEvidence.turnId, finalEvidence.role], [10, '9', 'user'])
  const count = box.writes()
  await engine.observeCaptureEvents(scope, range(events.length))
  await engine.observeCaptureEvents(scope, range(5, { liveEvent: events[4] }))
  engine.capturePrompt(Date.now(), scope)
  engine.memoryContext(scope, { query: 'Alpha' })
  assert.equal(box.writes(), count)
  assert.equal((await engine.observeCaptureEvents({ ...scope, role: 'subagent' }, range(events.length))).queued, 0)
})

test('R06 legacy host indexes live evidence once without claiming it consumed history', async () => {
  const box = sandbox()
  let engine = await box.engine()
  const projection = user(41, '记住模型内部投影', 'injected')
  assert.equal((await engine.observeCaptureEvents(scope, { liveEvent: projection })).queued, 0)
  const message = user(42, '请记住今天的事项')
  assert.equal((await engine.observeCaptureEvents(scope, { liveEvent: message })).queued, 1)
  engine = await box.engine()
  assert.equal((await engine.observeCaptureEvents(scope, { liveEvent: message })).queued, 0)
  assert.equal(engine.meta().records.captureCursors, undefined)
})
