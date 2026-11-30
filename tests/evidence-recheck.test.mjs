import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { API_PATH, mountApi } from '../packages/memory-plugin/lib/api.js'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'

const event = (seq, type, data, options) => ({ seq, type, data, ...options })
const user = (seq, content) => event(seq, 'user/message', { content, role: 'user', source: { kind: 'user' } })
const log = () => {}

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'memory-evidence-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const workspace = join(temp, 'project')
  const foreign = join(temp, 'foreign')
  mkdirSync(workspace)
  mkdirSync(foreign)
  const execution = { cwd: workspace, sessionId: 'fixture-parent', turnId: '0' }
  const context = hostScope(execution, {})
  let disk
  const open = (settings, openHostSession) => createEngine({
    initialSettings: settings, openHostSession, log,
    store: { read: () => structuredClone(disk), write(value) { disk = structuredClone(value) } },
  })
  return { workspace, foreign, execution, context, open, get disk() { return disk }, set disk(value) { disk = value } }
}

function lookupTool(engine, name) {
  const tools = new Map()
  registerTools({ tools: { register(definition) { tools.set(definition.name, definition); return () => {} } } }, engine, log)
  return tools.get(name)
}

function managementQuery(engine) {
  let route
  mountApi({ register(value) { route = value; return () => {} } }, engine, log, {
    authorize: (req) => req.headers.cookie === 'synthetic-session=valid' ? undefined : 401,
  })
  return (method, params, authenticated = true) => new Promise((done) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ method, params }))]), {
      method: 'POST', url: API_PATH,
      headers: { host: '127.0.0.1', ...(authenticated && { cookie: 'synthetic-session=valid' }) },
    })
    route.handler(req, {
      setHeader() {},
      end(body) { done({ status: this.statusCode, ...JSON.parse(body) }) },
    })
  })
}

const fact = (key, evidenceRef, subject, attribute, value) => ({
  record: { schemaVersion: 2, kind: 'fact', scope: 'project', key, evidenceRefs: [evidenceRef],
    summary: key, payload: { subject, attribute, value } },
  ttlDays: 20,
})

test('ordinary get reopens exactly one authorized host event and distinguishes source changes, loss and failure', async (t) => {
  const box = fixture(t)
  const original = user(2, '请记住，冷却泵压力值是 14 kPa。')
  let row = original
  let failure
  let capturedWorkspace = box.workspace
  let opens = 0
  let reads = 0
  let onRead
  const engine = await box.open({}, async (id) => {
    opens += 1
    assert.equal(id, box.context.sessionId)
    if (failure) throw failure
    return { id, header: { id, cwd: capturedWorkspace, profile: 'default' }, async close() {},
      async read(seq, count) {
        reads += 1
        assert.equal(seq, 2)
        assert.equal(count, 1)
        await onRead?.()
        return { events: row ? [row] : [] }
      } }
  })
  await engine.observeCaptureEvents(box.context, { liveEvent: original })
  const reference = engine.meta().capture.pending[0].evidenceRef
  const saved = await engine.createItem(fact('coolant.pressure', reference, '冷却泵', '压力值', '14 kPa'), 'agent', { context: box.context })
  assert.equal(saved.state, 'active')
  const get = lookupTool(engine, 'memory_get')
  const read = async () => (await get.execute({ id: saved.itemId }, box.execution)).item
  assert.equal((await read()).evidence.evidence[0].recheck, 'verified')
  const beforeDenied = opens
  await assert.rejects(get.execute({ id: saved.itemId }, { ...box.execution, cwd: box.foreign }))
  await assert.rejects(get.execute({ id: saved.itemId }, { ...box.execution, profile: 'other' }))
  assert.equal(opens, beforeDenied, 'unauthorized callers cannot open a source')

  row = user(2, '请记住，冷却泵压力值是 15 kPa。')
  const changed = await read()
  assert.deepEqual(changed.evidence.missingEvidence, [{ ref: reference, reason: 'changed' }])
  assert.equal(changed.evidence.evidence[0].verification, 'stale')
  assert.equal(changed.record.verification, 'stale')
  assert.doesNotMatch(changed.evidence.evidence[0].quote, /15 kPa/u)
  assert.equal((await engine.getItemWithEvidence(saved.itemId)).evidence.evidence[0].recheck, 'changed')
  assert.equal((await engine.createItem(fact('cannot.certify', reference, '冷却泵', '压力值', '14 kPa'),
    'agent', { context: box.context })).state, 'candidate')

  row = undefined
  assert.equal((await read()).evidence.evidence[0].recheck, 'missing')
  failure = Object.assign(new Error('deleted'), { name: 'SessionPersistenceNotFoundError' })
  assert.equal((await read()).evidence.evidence[0].recheck, 'missing')
  failure = new Error('access denied')
  assert.equal((await read()).evidence.evidence[0].recheck, 'unavailable')
  assert.equal((await read()).record.verification, 'unknown')
  failure = undefined
  row = original
  capturedWorkspace = box.foreign
  const previousReads = reads
  assert.equal((await read()).evidence.evidence[0].recheck, 'unavailable')
  assert.equal(reads, previousReads, 'mismatched stored header cannot authorize a body read')

  capturedWorkspace = box.workspace
  onRead = () => engine.reviewRecord(saved.itemId, { action: 'revoke', reason: 'Retire the recorded fact', expectedRevision: 1 })
  await assert.rejects(read(), /找不到条目/u)
})

test('memory_context and notes.context recheck the same displayed proof as memory_get', async (t) => {
  const box = fixture(t)
  const original = user(7, '确认本项目今后启用规则\n条件：巡检\n动作：核对登记簿\n验收：找到当天记录')
  const settings = normalizeSettings({ enhancement: { mode: 'scoped' } })
  let row = original
  let opens = 0
  let onRead
  const engine = await box.open(settings, async (id) => {
    opens += 1
    assert.equal(id, box.context.sessionId)
    return { id, header: { id, cwd: box.workspace, profile: 'default' }, async close() {},
      async read(seq, count) {
        assert.equal(seq, 7)
        assert.equal(count, 1)
        await onRead?.()
        return { events: row ? [row] : [] }
      } }
  })
  await engine.observeCaptureEvents(box.context, { liveEvent: original })
  const reference = engine.meta().capture.pending[0].evidenceRef
  const receipt = await engine.createItem({ record: {
    schemaVersion: 2, kind: 'rule', scope: 'project', key: 'inspection.ledger',
    summary: '巡检时核对登记簿', evidenceRefs: [reference],
    payload: { when: '巡检', action: '核对登记簿', verify: '找到当天记录' },
  }, ttlDays: 20 }, 'agent', { context: box.context })
  assert.equal(receipt.state, 'active')
  const tool = lookupTool(engine, 'memory_context')
  const get = lookupTool(engine, 'memory_get')
  const params = { query: '本轮要巡检', workspace: box.workspace }
  const management = managementQuery(engine)
  const scoped = () => tool.execute({ query: params.query }, box.execution)
  const admin = () => management('notes.context', params)
  assert.equal((await management('notes.context', params, false)).status, 401)
  assert.equal((await scoped()).evidence[0].refs[0].recheck, 'verified')
  assert.equal((await admin()).value.evidence[0].refs[0].recheck, 'verified')

  for (const [eventRow, reason] of [[user(7, '原文已改写，核对另一份材料。'), 'changed'], [null, 'missing']]) {
    row = eventRow
    const previous = opens
    const injected = engine.promptDigest(Date.now(), box.workspace, { scope: box.context })
    assert.doesNotMatch(injected, /原文已改写/u)
    assert.equal(opens, previous, 'synchronous injection does not reread session history')
    const direct = (await get.execute({ id: receipt.itemId }, box.execution)).item.evidence
    const returned = await admin()
    assert.equal(returned.status, 200)
    for (const result of [await scoped(), returned.value]) {
      assert.deepEqual(result.evidence[0].refs, direct.evidence)
      assert.equal(result.evidence[0].refs[0].verification, 'stale')
      assert.deepEqual(result.missingEvidence, [{ id: receipt.itemId, ref: reference, reason }])
      assert.equal(result.rules[0].action, '核对登记簿')
      assert.deepEqual(result.trace.applicable, [receipt.itemId])
    }
  }

  row = original
  const beforeForeign = opens
  assert.equal((await tool.execute({ query: params.query }, { ...box.execution, cwd: box.foreign })).evidence.length, 0)
  assert.equal((await management('notes.context', { ...params, workspace: box.foreign })).value.evidence.length, 0)
  assert.equal(opens, beforeForeign)

  onRead = () => engine.replaceSettings(normalizeSettings({
    enhancement: { mode: 'scoped', projectBindings: [{ projectId: 'new-owner', workspaces: [box.workspace] }] },
  }))
  const rebinding = await admin()
  assert.equal(rebinding.status, 409)
  assert.equal(rebinding.error.code, 'REVISION_CONFLICT')
  assert.equal(rebinding.value, undefined)
  onRead = undefined
  await engine.replaceSettings(settings)

  let childHasAccess = true
  const delegated = { agent: {
    session: { id: 'child-session', header: { cwd: box.workspace, origin: 'subagent' } },
    ctx: { get: (key) => key === 'memoryProjectAccess'
      ? { projectIdsFor: () => childHasAccess ? [box.context.projectId] : [] } : undefined },
  } }
  assert.equal((await tool.execute({ query: params.query }, delegated)).evidence[0].refs[0].recheck, 'verified')
  onRead = () => { childHasAccess = false }
  await assert.rejects(tool.execute({ query: params.query }, delegated), { code: 'REVISION_CONFLICT' })

  onRead = () => engine.reviewRecord(receipt.itemId, { action: 'revoke', reason: '撤回规则', expectedRevision: 1 })
  await assert.rejects(scoped(), { code: 'REVISION_CONFLICT' })
})

test('host replay issues artifact evidence from a frozen trusted verifier and rechecks changed/deleted files', async (t) => {
  const box = fixture(t)
  const path = 'checks.txt'
  const report = join(box.workspace, path)
  const text = '出口温度为 18℃\n'
  writeFileSync(report, text)
  const sha256 = 'sha256:' + createHash('sha256').update(text).digest('hex')
  const timestamp = new Date().toISOString()
  const rule = {
    id: 'temperature-rule', type: 'memory', layer: 'L4', status: 'active',
    title: '归档巡检结果', content: '核对巡检报告', workspace: box.context.workspace, createdAt: timestamp, updatedAt: timestamp,
    record: { schemaVersion: 2, kind: 'rule', state: 'active', scope: 'project', key: 'report.ready',
      profile: box.context.profile, projectId: box.context.projectId, revision: 1, authority: 'user',
      verification: 'verified', evidenceRefs: [], summary: '归档巡检结果', payload: { when: '巡检', action: '归档', verify: '核对摘要' } },
  }
  const settings = normalizeSettings({
    enhancement: { mode: 'legacy', ruleVerifiers: [{ itemId: rule.id, revision: 1, version: 'v1',
      sequence: ['fixture-report'], artifact: { path, sha256 } }] },
  })
  box.disk = { items: [rule], settings, meta: { ttlBackfillVersion: 1 } }
  let engine = await box.open(settings)
  const events = [
    event(0, 'turn/start', { turn: 1 }),
    event(1, 'tool/call', { turn: 1, step: 1, callId: 'fixture-call', name: 'fixture-report' }),
    event(2, 'tool/result', { turn: 1, step: 1, message: { role: 'user', source: { kind: 'tool', callId: 'fixture-call' },
      content: [{ type: 'tool-result', toolCallId: 'fixture-call', isError: false, content: [] }] } },
      { surfaceOp: 'append', sourceEventSeqs: [1] }),
    event(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const batch = (end, liveEvent) => ({ end, liveEvent, ownFrom: 0, read: (from, to) => events.slice(from, to) })
  assert.equal((await engine.noteCaptureSignal({ context: box.context, trigger: 'artifact_verified',
    role: 'artifact', text: 'Model asserted verification', eventId: 'fake' })).queued, false)
  const foreign = hostScope({ ...box.execution, cwd: box.foreign }, settings)
  await engine.observeCaptureEvents(foreign, batch(1, events[0]))
  assert.equal((await engine.observeCaptureEvents(foreign, batch(4, events[3]))).queued, 0)
  await engine.observeCaptureEvents(box.context, batch(1, events[0]))
  engine = await box.open(settings)
  assert.equal((await engine.observeCaptureEvents(box.context, batch(4))).queued, 1, 'restart resumes accepted turn binding')
  assert.equal((await engine.observeCaptureEvents(box.context, batch(4, events[3]))).queued, 0, 'event replays idempotently')
  const pending = engine.meta().capture.pending.find((entry) => entry.trigger === 'artifact_verified')
  assert.ok(pending?.evidenceRef)
  assert.match(engine.capturePrompt(Date.now(), box.context), new RegExp(pending.evidenceRef, 'u'))
  assert.doesNotMatch(engine.capturePrompt(Date.now(), foreign), new RegExp(pending.evidenceRef, 'u'))
  const saved = await engine.createItem(fact('artifact.temperature', pending.evidenceRef, '出口', '温度', '18℃'),
    'agent', { context: box.context })
  assert.equal(saved.state, 'active')
  assert.equal((await engine.getItemWithEvidence(saved.itemId, box.context)).evidence.evidence[0].role, 'artifact')
  assert.equal((await engine.getItemWithEvidence(saved.itemId, box.context)).evidence.evidence[0].recheck, 'verified')
  await assert.rejects(engine.createItem(fact('foreign.artifact', pending.evidenceRef, '出口', '温度', '18℃'),
    'agent', { context: foreign }), { code: 'EVIDENCE_INVALID' })

  writeFileSync(report, '出口温度为 28℃\n')
  let reopened = await engine.getItemWithEvidence(saved.itemId, box.context)
  assert.equal(reopened.evidence.evidence[0].recheck, 'changed')
  assert.doesNotMatch(reopened.evidence.evidence[0].quote, /28℃/u)
  assert.equal((await engine.createItem(fact('cannot.certify.artifact', pending.evidenceRef, '出口', '温度', '18℃'),
    'agent', { context: box.context })).state, 'candidate')
  rmSync(report)
  reopened = await engine.getItemWithEvidence(saved.itemId, box.context)
  assert.equal(reopened.evidence.evidence[0].recheck, 'missing')
})
