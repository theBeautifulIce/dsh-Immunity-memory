import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const install = process.argv[2] ?? join(process.env.APPDATA ?? '', 'npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai')
const packageDir = process.argv[3] ?? fileURLToPath(new URL('../packages/memory-plugin/', import.meta.url))
const load = (name) => import(pathToFileURL(resolve(install, name, 'lib/index.js')).href)
const loadMemory = (name) => import(pathToFileURL(resolve(packageDir, 'lib', name + '.js')).href)
const [{ createEngine }, { hostScope }, { registerTools }, { normalizeSettings }] = await Promise.all(
  ['engine', 'read-scope', 'tools', 'settings'].map(loadMemory),
)
const [{ Context }, persistencePlugin, { Session, SessionId, SESSION_FORMAT_VERSION },
  { createUserMessage, createAssistantMessage, createToolResultMessage }, { ToolsService }, { NativeToolExecutor }, { SystemPrompt }] = await Promise.all([
  'cordis', 'dsh-session-persistence-jsonl', 'dsh-session', 'dsh-llm', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-system-prompt',
].map(load))

const sandbox = mkdtempSync(join(tmpdir(), 'host-memory-evidence-'))
const workspace = join(sandbox, 'project')
const history = join(sandbox, 'sessions')
mkdirSync(workspace)
const ctx = new Context()
const plugin = ctx.plugin(persistencePlugin, { root: history, listConcurrency: 2 })
let stopTools
try {
  await plugin.await()
  const persistence = ctx.get('sessionPersistence')
  assert.ok(persistence)
  const id = SessionId(randomUUID())
  const session = Session.create(id, undefined, { id, cwd: workspace, createdAt: Date.now(), isSeeded: false,
    version: SESSION_FORMAT_VERSION })
  const agent = { id, ctx, session }
  const scope = hostScope({ agent, turnId: 0 }, {})
  const report = '出口温度为 18℃\n'
  writeFileSync(join(workspace, 'synthetic-inspection.txt'), report)
  const digest = 'sha256:' + createHash('sha256').update(report).digest('hex')
  const settings = normalizeSettings({ enhancement: { mode: 'legacy',
    ruleVerifiers: [{ itemId: 'real-host-verifier', revision: 1, version: 'v1', sequence: ['fixture-check'],
      artifact: { path: 'synthetic-inspection.txt', sha256: digest } }] } })
  const at = new Date().toISOString()
  let snapshot = { settings, meta: { ttlBackfillVersion: 1 }, items: [{
    id: 'real-host-verifier', type: 'memory', layer: 'L4', status: 'active', title: '巡检', content: '读取巡检报告',
    workspace: scope.workspace, createdAt: at, updatedAt: at, record: {
      schemaVersion: 2, kind: 'rule', state: 'active', scope: 'project', profile: scope.profile, projectId: scope.projectId,
      key: 'inspection', revision: 1, authority: 'user', verification: 'verified', summary: '巡检',
      payload: { when: '巡检', action: '读取巡检报告', verify: '文件哈希匹配' }, evidenceRefs: [],
    },
  }] }
  const open = () => createEngine({ initialSettings: settings, log() {},
    openHostSession: (sessionId, signal) => persistence.open(sessionId, 'read', { signal }),
    store: { read: () => structuredClone(snapshot), write: (state) => { snapshot = structuredClone(state) } } })
  let engine = await open()
  const start = session.append('turn/start', { turn: 1 })
  const source = (liveEvent) => ({
    liveEvent, end: liveEvent ? liveEvent.seq + 1 : session.seq, ownFrom: session.inheritedEventCount,
    read: (from, to) => session.snapshotEvents(from, to),
  })
  await engine.observeCaptureEvents(scope, source(start))
  session.append('step/start', { turn: 1, step: 1 })
  const note = session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '请记住，检验批次号为 TEST-Q9。' }],
  }), { surfaceOp: 'append' })
  const callId = randomUUID()
  session.append('assistant/message', { turn: 1, step: 1, message: createAssistantMessage({
    source: { provider: 'synthetic', model: 'synthetic' },
    content: [{ type: 'tool-call', id: callId, name: 'fixture-check', arguments: '{}' }],
  }) }, { surfaceOp: 'append' })
  const call = session.append('tool/call', { turn: 1, step: 1, callId, name: 'fixture-check', arguments: '{}' })
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
    callId, isError: false, content: [{ type: 'text', text: 'Synthetic operation complete.' }],
  }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const handle = await persistence.create(session.header)
  await handle.append(session.snapshotEvents())
  await handle.close()
  const clean = await persistence.open(id, 'read')
  await clean.close()
  engine = await open()
  assert.equal((await engine.observeCaptureEvents(scope, source())).queued, 2)
  assert.equal((await engine.observeCaptureEvents(scope, source())).queued, 0)
  const pending = engine.meta().capture.pending
  const fact = (key, ref, subject, attribute, value) => ({ record: {
    schemaVersion: 2, kind: 'fact', key, scope: 'project', summary: key, evidenceRefs: [ref],
    payload: { subject, attribute, value },
  }, ttlDays: 10 })
  new SystemPrompt(ctx, { includeHarnessIdentity: false })
  const nativeTools = new ToolsService(ctx)
  const stopNative = nativeTools.setExecutor(new NativeToolExecutor(ctx))
  stopTools = () => { stopMemory(); stopNative() }
  const stopMemory = registerTools(ctx, engine, () => {})
  const dispatch = async (name, input) => {
    const run = await nativeTools.execute({ agent, signal: new AbortController().signal, calls: [{
      type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(input),
    }] })
    assert.equal(run.results[0].result.isError, false, JSON.stringify(run.results[0].result))
    return run.results[0].result.value
  }
  const human = await dispatch('memory_write', fact('test.batch', pending.find((row) => row.trigger === 'user_remember').evidenceRef,
    '检验', '批次号', 'TEST-Q9'))
  const artifactSignal = pending.find((row) => row.trigger === 'artifact_verified')
  const captured = await dispatch('memory_capture', { trigger: 'artifact_verified', pendingId: artifactSignal.id,
    records: [{ entryKey: 'real-artifact-source', ...fact('test.outlet', artifactSignal.evidenceRef, '出口', '温度', '18℃') }] })
  assert.equal(human.state, 'active')
  const originalSettings = engine.getSettings()
  for (const [mode, fullInject] of [['legacy',true],['scoped',false]]) {
    await engine.replaceSettings({...originalSettings,enhancement:{...originalSettings.enhancement,mode},prompt:{...originalSettings.prompt,fullInject}})
    const next = hostScope({workspace,sessionId:'followup-'+mode,turnId:1},engine.getSettings())
    engine.noteTurnContext({scope:next,kind:'user',text:'检验批次号是什么？'})
    const prompt = engine.promptDigest(Date.now(),workspace,{scope:next})
    assert.ok(prompt.includes('TEST-Q9') && prompt.includes(human.itemId), 'Missing fact or ID in '+mode)
    const matched = (await dispatch('memory_context',{query:'检验批次号是什么？'})).facts
    assert.ok(matched.some(f=>f.id===human.itemId && f.value==='TEST-Q9'))
  }
  await engine.replaceSettings(originalSettings)
  const [artifact] = captured.results
  assert.equal(artifact.state, 'active')
  const get = async (itemId) => (await dispatch('memory_get', { id: itemId })).item
  const ruleDraft = await dispatch('memory_write', {
    record: { schemaVersion: 2, kind: 'rule', scope: 'project', key: 'inspection.ledger',
      summary: '核对登记簿', evidenceRefs: [pending.find((row) => row.trigger === 'user_remember').evidenceRef],
      payload: { when: '核对登记簿', action: '核对批次号', verify: '找到正确条目' } },
    ttlDays: 10,
  })
  assert.equal(ruleDraft.state, 'candidate')
  await engine.reviewRecord(ruleDraft.itemId, { action: 'adopt', expectedRevision: 1, reason: 'Synthetic reviewer approved the rule' })
  const contextForLedger = () => dispatch('memory_context', { query: '核对登记簿' })
  assert.equal((await contextForLedger()).evidence.find((entry) => entry.id === ruleDraft.itemId).refs[0].recheck, 'verified')
  const projectIds = []
  for (const site of ['north', 'south']) {
    const project = await dispatch('memory_write', { record: {
      schemaVersion: 2, kind: 'project', scope: 'project', key: 'inspection.' + site, summary: '巡检项目',
      evidenceRefs: [pending.find((row) => row.trigger === 'user_remember').evidenceRef],
      payload: { goal: 'Review ' + site + ' records', status: 'active', next: [] },
    } })
    assert.equal(project.state, 'candidate')
    await engine.reviewRecord(project.itemId, { action: 'adopt', expectedRevision: 1, reason: 'Approved synthetic project' })
    projectIds.push(project.itemId)
  }
  const choices = await dispatch('memory_context', { query: '巡检项目' })
  assert.equal(choices.project, null)
  assert.deepEqual(choices.projectChoices.items.map(({ id }) => id), projectIds)
  assert.doesNotMatch(JSON.stringify(choices.projectChoices), /Review (north|south) records/u)
  const selected = await dispatch('memory_context', { query: '巡检项目', projectItemId: projectIds[1] })
  assert.equal(selected.project.id, projectIds[1])
  assert.equal(selected.project.goal, 'Review south records')
  assert.equal((await get(human.itemId)).evidence.evidence[0].seq, note.seq)
  assert.equal((await get(human.itemId)).evidence.evidence[0].recheck, 'verified')
  assert.equal((await get(artifact.itemId)).evidence.evidence[0].recheck, 'verified')
  writeFileSync(join(workspace, 'synthetic-inspection.txt'), '出口温度为 30℃\n')
  assert.equal((await get(artifact.itemId)).evidence.evidence[0].recheck, 'changed')
  const files = readdirSync(history, { recursive: true }).filter((entry) => /\.jsonl(?:\.zstd)?$/u.test(entry))
  assert.equal(files.length, 1, `expected one synthetic source log, got ${files}`)
  rmSync(join(history, files[0]))
  assert.equal((await get(human.itemId)).evidence.evidence[0].recheck, 'missing')
  const missingContext = await contextForLedger()
  assert.equal(missingContext.evidence.find((entry) => entry.id === ruleDraft.itemId).refs[0].recheck, 'missing')
  assert.ok(missingContext.missingEvidence.some((entry) => entry.id === ruleDraft.itemId && entry.reason === 'missing'))
  assert.equal(missingContext.rules.find((entry) => entry.id === ruleDraft.itemId).action, '核对批次号')
  console.log(JSON.stringify({ nativeTools: ['memory_write', 'memory_capture', 'memory_get', 'memory_context'],
    pluginVersion: JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).version, hostSessionVersion: SESSION_FORMAT_VERSION,
    replayIssued: pending.map(({ trigger }) => trigger), reread: 'verified', changedArtifact: 'changed',
    deletedSource: 'missing', contextDeletedSource: 'missing', approvedRuleRetained: true,
    matchingProjects: choices.projectChoices.total, selectedProject: selected.project.key, newSessionFact:['legacy','scoped'] }, null, 2))
} finally {
  stopTools?.()
  try { await plugin.dispose() } finally { rmSync(sandbox, { recursive: true, force: true }) }
}
