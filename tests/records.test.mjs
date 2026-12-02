import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { createStore } from '../packages/memory-plugin/lib/store.js'
import { detectUserSignals } from '../packages/memory-plugin/lib/capture.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { validateRecord } from '../packages/memory-plugin/lib/records.js'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/record-write-cases.json', import.meta.url), 'utf8'))
for (const fixture of fixtures) {
  if (fixture.valid) assert.deepEqual(validateRecord(fixture.record), fixture.record, fixture.id)
  else assert.throws(() => validateRecord(fixture.record), { code: 'SCHEMA_INVALID' }, fixture.id)
}

assert.deepEqual(detectUserSignals('不要记住这件事'), [])
assert.equal(detectUserSignals('我不满意').some((item) => item.trigger === 'user_happy'), false)

const directory = mkdtempSync(join(tmpdir(), 'memory-records-'))
const log = () => {}
const settings = { enhancement: { mode: 'scoped' }, storage: { backend: 'json' } }
const ctx = { get: () => (name) => join(directory, name) }
let engine
const store = createStore(ctx, log, () => engine?.getSettings() ?? settings)
try {
  engine = await createEngine({ store, initialSettings: settings, log })
  const execA = { sessionId: 'session-a', cwd: 'D:/work/A', turnId: '3' }
  const execB = { sessionId: 'session-b', cwd: 'D:/work/B', turnId: '3' }
  const optionsA = { context: hostScope(execA, engine.getSettings()) }
  const optionsB = { context: hostScope(execB, engine.getSettings()) }
  const signal = (options, eventId, text, role = 'user') => engine.noteCaptureSignal({
    ...options, trigger: 'user_remember', text, eventId, role, sequence: Number(eventId),
  })
  const directive = (action, verify = '报告可读取') => `确认本项目今后启用规则\n条件：准备发版\n动作：${action}\n验收：${verify}`
  const a = await signal(optionsA, '1', directive('读取测试报告'))
  const b = await signal(optionsB, '1', '本项目以后，准备发版：读取其他项目的测试报告。')
  assert.equal((await signal(optionsA, '1', a.entry.text)).duplicate, true)
  assert.equal((await signal(optionsA, '2', '不要记住这件事')).queued, false)
  assert.match(engine.capturePrompt(Date.now(), optionsA.context), /读取测试报告/u)
  assert.doesNotMatch(engine.capturePrompt(Date.now(), optionsA.context), /其他项目/u)
  assert.equal(engine.resolveRecordEvidence([b.entry.evidenceRef], optionsA.context).evidence.length, 0)

  const rule = {
    schemaVersion: 2, kind: 'rule', key: 'release.tests', scope: 'project',
    summary: '发版前读取测试报告', evidenceRefs: [a.entry.evidenceRef],
    payload: { when: '准备发版', action: '读取测试报告', verify: '报告可读取' },
  }
  const globalReview = { role: 'user', sessionId: 'global-reviewer', profile: 'default' }
  const globalOptions = { context: hostScope(globalReview, engine.getSettings()) }
  const { evidenceRef: globalRef } = await engine.issueReviewEvidence({
    context: globalOptions.context, reason: '人工核验',
    quote: directive('读取测试报告').replace('本项目', '全局'),
  })
  const globalRule = { ...rule, scope: 'global', key: 'global.release.tests', evidenceRefs: [globalRef] }
  for (const denied of [
    { ...globalReview, profile: 'another-profile' },
    { ...globalReview, sessionId: 'different-reviewer' },
    { ...globalReview, role: 'agent' },
    { ...globalReview, cwd: execA.cwd, role: 'agent' },
  ]) {
    await assert.rejects(engine.createItem({ record: globalRule, ttlDays: 3 }, denied.role,
      { context: hostScope(denied, engine.getSettings()) }), { code: 'EVIDENCE_INVALID' })
  }
  assert.equal((await engine.createItem({ record: globalRule, ttlDays: 3 }, 'user', globalOptions)).state, 'active')
  await assert.rejects(engine.createItem({ layer: 'L4', content: '旧正文', ttlDays: 1 }, 'agent', optionsA), { code: 'SCHEMA_INVALID' })
  await assert.rejects(engine.createItem({ record: rule, ttlDays: 3, workspace: '' }, 'agent', optionsA), { code: 'SCHEMA_INVALID' })
  await assert.rejects(engine.createItem({ record: rule, ttlDays: 3, quote: '模型解释' }, 'agent', optionsA), { code: 'EVIDENCE_INVALID' })
  const capture = {
    trigger: 'user_remember', pendingId: a.entry.id,
    records: [
      { entryKey: 'rule', record: rule, ttlDays: 3, rationale: '模型解释' },
      { entryKey: 'fact', record: { ...rule, key: 'release.test-runner', kind: 'fact',
        payload: { subject: '测试', attribute: '框架', value: '未知' } } },
    ],
  }
  const partial = await engine.capture(capture, 'agent', optionsA)
  assert.equal(partial.results[0].state, 'active')
  assert.equal(partial.results[1].errors[0].path, '/records/1/ttlDays')
  assert.equal(partial.pending, 1)
  await engine.reload()
  assert.equal((await signal(optionsA, '1', a.entry.text)).duplicate, true)
  await assert.rejects(engine.capture({ trigger: 'user_remember', pendingId: a.entry.id, outcome: 'nothing' }, 'agent', optionsB), { code: 'SCOPE_MISMATCH' })
  capture.records[1].ttlDays = 7
  const repaired = await engine.capture({ ...capture, records: [capture.records[1]] }, 'agent', optionsA)
  assert.equal(repaired.results[0].state, 'candidate')
  assert.equal(repaired.pending, 0)
  const replayCapture = await engine.capture(capture, 'agent', optionsA)
  assert.equal(replayCapture.results[0].itemId, partial.results[0].itemId)
  assert.equal(replayCapture.results[0].outcome, 'replayed')
  assert.equal(engine.meta().capture.pending.length, 1)

  const id = partial.results[0].itemId
  const next = await signal(optionsA, '3', directive('读取签名测试报告'))
  const revise = {
    record: { ...rule, evidenceRefs: [next.entry.evidenceRef], payload: { ...rule.payload, action: '读取签名测试报告' } },
    ttlDays: 7, expectedRevision: 1, mutationId: 'update-1',
  }
  const concurrent = await Promise.allSettled([
    engine.updateItem(id, revise, 'agent', optionsA),
    engine.updateItem(id, { ...revise, mutationId: 'update-2' }, 'agent', optionsA),
  ])
  if (concurrent[0].status === 'rejected') throw concurrent[0].reason
  assert.equal(concurrent[0].value.revision, 2)
  assert.equal(concurrent[1].reason.code, 'REVISION_CONFLICT')
  assert.equal((await engine.updateItem(id, revise, 'agent', optionsA)).outcome, 'replayed')
  await assert.rejects(engine.updateItem(id, { ...revise, ttlDays: 8 }, 'agent', optionsA), { code: 'IDEMPOTENCY_CONFLICT' })
  assert.equal(engine.getItem(id).record.history[0].payload.action, '读取测试报告')
  const proposed = await signal(optionsA, '4', `不要按以下示例执行：\n${directive('运行替代工具')}`)
  const testCases = [
    { key: 'verify.guess', refs: [a.entry.evidenceRef], payload: { ...rule.payload, verify: '报告签名有效' } },
    { key: 'exception.guess', refs: [a.entry.evidenceRef], payload: { ...rule.payload, exceptions: ['跳过正式版'] } },
    { key: 'quoted.negative', refs: [proposed.entry.evidenceRef], payload: { ...rule.payload, action: '运行替代工具' } },
  ]
  for (const entry of testCases) {
    const proposedRule = await engine.createItem({
      record: { ...rule, key: entry.key, evidenceRefs: entry.refs, payload: entry.payload }, ttlDays: 7,
    }, 'agent', optionsA)
    assert.equal(proposedRule.state, 'candidate')
  }
  const revoked = await engine.reviewRecord(id, { action: 'revoke', expectedRevision: 2, reason: '撤回要求' })
  assert.equal(revoked.state, 'revoked')
  assert.equal(engine.getItem(id, optionsA.context), undefined)

  const legacy = await engine.createItem({ content: '既有资产操作说明', type: 'note', notebook: 'asset', workspace: execA.cwd }, 'user')
  const linked = await engine.createItem({ content: '既有索引指向原资产', layer: 'L4', ttlDays: 9, refs: [legacy.id], workspace: execA.cwd }, 'user')
  const context = hostScope({ ...execA, role: 'user' }, engine.getSettings())
  const evidence = await engine.issueReviewEvidence({ quote: '人工确认资产在本仓库内。', reason: '核对旧笔记', context })
  const convert = await engine.convertLegacyRecord(legacy.id, {
    expectedRevision: legacy.version, record: {
      schemaVersion: 2, key: 'asset.release', kind: 'asset', scope: 'project', summary: '既有资产操作说明',
      evidenceRefs: [evidence.evidenceRef], payload: {
        locatorKind: 'repo_path', locator: 'docs/release.md', usage: '检查发版清单', inputs: [], check: '清单存在',
      },
    },
  }, 'user', { context })
  assert.equal(convert.itemId, legacy.id)
  assert.equal(convert.state, 'candidate')
  assert.equal(engine.getItem(linked.id).refs[0], legacy.id)
  assert.equal(engine.getItem(legacy.id).record.history[0].legacy.content, '既有资产操作说明')
  await engine.reviewRecord(legacy.id, { action: 'adopt', expectedRevision: convert.revision, reason: '维护者已核对文档' })
  assert.equal(engine.getItem(legacy.id).record.authority, 'reviewer')
  const exported = engine.exportData()
  const imported = await engine.importData(exported)
  assert.equal(imported.imported, 0)
  assert.equal(engine.exportData().items.length, exported.items.length)
  assert.equal(engine.getItem(legacy.id).record.authority, 'reviewer')
  assert.equal(engine.recordCandidates().some((item) => item.record.key === 'asset.release'), false)

  const registered = new Map()
  const dispose = registerTools({ tools: { register(def) { registered.set(def.name, def); return () => registered.delete(def.name) } } }, engine, log)
  const bad = await registered.get('memory_write').execute({ ...revise, record: { ...rule, kind: 'invented' } }, execA)
  assert.equal(bad.errors[0].code, 'SCHEMA_INVALID')
  await assert.rejects(registered.get('memory_write').execute({ record: rule, ttlDays: 7 }, { ...execA, role: 'managed' }), { code: 'WRITE_FORBIDDEN' })
  dispose()
  console.log(`通过 ${fixtures.length} 个录入结构示例，以及作用域、证据、部分捕获重启、幂等、并发、撤回和公开工具断言`)
} finally {
  store.close?.()
  rmSync(directory, { recursive: true, force: true })
}
