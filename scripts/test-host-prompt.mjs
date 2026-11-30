import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (!process.argv[2]) throw new Error('Usage: node scripts/test-host-prompt.mjs <installed @deepseek-ai module directory> [extracted plugin directory]')
const installed = resolve(process.argv[2])
const packageDir = resolve(process.argv[3] ?? fileURLToPath(new URL('../packages/memory-plugin/', import.meta.url)))
const real = (pkg) => import(pathToFileURL(join(installed, pkg, 'lib/index.js')))
const { apply } = await import(pathToFileURL(join(packageDir, 'index.js')))
const { hostScope } = await import(pathToFileURL(join(packageDir, 'lib/read-scope.js')))
const { recheckSessionEvidence } = await import(pathToFileURL(join(packageDir, 'lib/evidence.js')))
const { Context } = await real('cordis')
const { SystemPrompt, renderPrompt } = await real('dsh-system-prompt')
const { SessionStore } = await real('dsh-session')
const { assembleContextFor } = await real('dsh-agent')
const { createUserMessage } = await real('dsh-llm')
const { ToolsService } = await real('dsh-tools')
const nativeToolExecutor = await real('dsh-tool-executor-native')
const jsonlPersistence = await real('dsh-session-persistence-jsonl')
const root = mkdtempSync(join(tmpdir(), 'dsh-memory-prompt-real-'))
process.env.DSH_HOME = root
const host = new Context()
const prompt = new SystemPrompt(host, { includeHarnessIdentity: false })
const sessions = new SessionStore(host)
const toolService = new ToolsService(host)
const executor = host.plugin(nativeToolExecutor)
// Keep persistence off the live event bus to control exactly when an original is committed.
const historyHost = new Context()
const persistencePlugin = historyHost.plugin(jsonlPersistence, { root: join(root, 'sessions'), listConcurrency: 2 })
const handlers = new Map()
const tools = new Map()
const admission = new WeakMap()
const disposers = []
const persisted = new Map()
const quiet = () => {}
const userMessage = (text) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const pluginCtx = {
  systemPrompt: prompt, logger: { info: quiet, warn: quiet, error: quiet },
  tools: { register: (def) => {
    tools.set(def.name, def)
    return toolService.register(def, { when: ({ agent }) => admission.get(agent)?.has(def.name) ?? !admission.has(agent) })
  } },
  get: (name) => name === 'sessionPersistence' ? historyHost.get(name) : undefined, provide: () => quiet, inject: () => quiet,
  effect: (fn) => { const cleanup = fn(); if (cleanup) disposers.push(cleanup); return cleanup },
  on(name, fn) { const rows = handlers.get(name) ?? []; rows.push(fn); handlers.set(name, rows); return quiet },
}
const cwdA = join(root, 'a')
const cwdB = join(root, 'b')
mkdirSync(cwdA)
mkdirSync(cwdB)
try {
  await persistencePlugin.await()
  await executor.await()
  const persistence = historyHost.get('sessionPersistence')
  assert.ok(persistence)
  await apply(pluginCtx, { enhancement: { mode: 'scoped' }, storage: { engine: 'json', dir: root, autoBackup: false },
    performance: { nativeCore: false }, maintenance: { autoRun: false },
    prompt: { fullInject: false, overrideBudget: true, topN: 5, maxChars: 1200 } })
  assert.ok(handlers.get('agent/pre-step')?.length)
  const agent = (cwd, id) => ({ session: sessions.create(id, { meta: { cwd } }),
    ctx: { get: () => ({ stateOf: () => ({ openTurnStartSeq: 0 }) }) } })
  const a = agent(cwdA, 'synthetic-a')
  const b = agent(cwdB, 'synthetic-b')
  async function seed(owner, text) {
    const session = owner.session
    session.append('turn/start', { turn: 1 })
    session.append('user/message', userMessage(text), { surfaceOp: 'append' })
    const step = handlers.get('agent/pre-step').at(-1)
    await step({ agent: owner }, async () => null)  // first enrollment at end
    session.append('user/message', userMessage(text), { surfaceOp: 'append' })
    await step({ agent: owner }, async () => null)
  }
  await seed(a, '请记住 Synthetic-Alpha {{raw-braces}}')
  await seed(b, '请记住 Synthetic-Beta')
  async function assemble(owner) {
    if (!owner) return prompt.assemble()
    const signal = new AbortController().signal
    const selection = { provider: 'synthetic', model: 'synthetic' }
    const toolSet = await toolService.resolve({ agent: owner, modelSelection: selection, signal })
    try {
      return await prompt.assemble({ ...assembleContextFor(owner, signal), modelSelection: selection, toolSet })
    } finally {
      toolSet.dispose()
    }
  }
  const render = async (owner) => renderPrompt(await assemble(owner))
  const first = await render(a)
  const second = await render(b)
  const unscoped = await render()
  assert.match(first, /Synthetic-Alpha \{\{raw-braces\}\}/u)
  assert.doesNotMatch(first, /Synthetic-Beta|dsh_memory_plugin_context/u)
  assert.match(second, /Synthetic-Beta/u)
  assert.doesNotMatch(second, /Synthetic-Alpha/u)
  assert.doesNotMatch(unscoped, /Synthetic-Alpha|Synthetic-Beta/u)
  const generatedToolInstruction = /\bmemory_(?:capture|write|update|notes|get|diff|search)\b/u
  assert.doesNotMatch(first, generatedToolInstruction)
  const unknownToolSet = renderPrompt(await prompt.assemble(assembleContextFor(a)))
  assert.doesNotMatch(unknownToolSet, /Synthetic-Alpha|待处理信号/u)
  assert.doesNotMatch(unknownToolSet, generatedToolInstruction)
  admission.set(a, new Set())
  const hidden = await assemble(a)
  assert.deepEqual(hidden.tools, [])
  assert.doesNotMatch(renderPrompt(hidden), /Synthetic-Alpha|待处理信号/u)
  assert.doesNotMatch(renderPrompt(hidden), generatedToolInstruction)
  admission.set(a, new Set(['memory_notes']))
  const notesOnly = await assemble(a)
  assert.deepEqual(notesOnly.tools.map(({ name }) => name), ['memory_notes'])
  assert.match(notesOnly.tools[0].description, /entry IDs/u)
  assert.doesNotMatch(notesOnly.tools[0].description, /memory_get/u)
  assert.doesNotMatch(renderPrompt(notesOnly), /Synthetic-Alpha|待处理信号/u)
  admission.set(a, new Set(['memory_write']))
  const writeOnly = await assemble(a)
  assert.deepEqual(writeOnly.tools.map(({ name }) => name), ['memory_write'])
  assert.match(renderPrompt(writeOnly), /角色画像/u)
  assert.doesNotMatch(renderPrompt(writeOnly), /Synthetic-Alpha|待处理信号/u)
  admission.delete(a)
  const restored = await assemble(a)
  assert.ok(restored.tools.some(({ name }) => name === 'memory_capture'))
  assert.match(renderPrompt(restored), /Synthetic-Alpha|待处理信号/u)
  const child = {
    session: { id: 'synthetic-child', header: { cwd: cwdA, origin: 'subagent', delegationDepth: 1 } },
  }
  assert.doesNotMatch(await render(child), /Synthetic-Alpha/u)

  async function saveOriginal(session) {
    let entry = persisted.get(session.id)
    if (!entry) {
      entry = { handle: await persistence.create(session.header), saved: 0 }
      persisted.set(session.id, entry)
    }
    await entry.handle.append(session.snapshotEvents(entry.saved, session.seq))
    entry.saved = session.seq
    await entry.handle.flush()
  }

  async function rule(key, action, verify, size, saveSource = true) {
    const content = `确认本项目今后启用规则\n条件：发版检查\n动作：${action}\n验收：${verify}`
    const original = a.session.append('user/message', userMessage(content), { surfaceOp: 'append' })
    await handlers.get('agent/pre-step').at(-1)({ agent: a }, async () => null)
    const pending = await render(a)
    const excerpt = content.replace(/\s+/gu, ' ').slice(0, 70)
    const row = pending.split('\n').find((line) => line.includes(excerpt) && /证据 ev_[\w-]+/u.test(line))
    const ref = row?.match(/证据 (ev_[\w-]+)/u)?.[1]
    assert.ok(ref, `No evidence from the original message for ${key}`)
    if (saveSource) await saveOriginal(a.session)
    const captured = JSON.parse(readFileSync(join(root, 'store.json'), 'utf8')).meta.records.evidence[ref]
    assert.equal(captured.seq, original.seq)
    const checked = await recheckSessionEvidence(captured, (id, signal) => persistence.open(id, 'read', { signal }))
    assert.equal(checked.recheck, saveSource ? 'verified' : 'missing', `Source reread failed for ${key}`)
    const value = await tools.get('memory_write').execute({ ttlDays: 9, ...(saveSource && { quote: content }), record: {
      schemaVersion: 2, kind: 'rule', scope: 'project', key, summary: size,
      evidenceRefs: [ref], payload: { when: '发版检查', action, verify },
    } }, { agent: a })
    assert.equal(value.state, saveSource ? 'active' : 'candidate', JSON.stringify(value))
    return value.itemId
  }
  const missingId = await rule('missing.source', '读取未落盘原件', '确认原件已归档', '缺少宿主原件', false)
  assert.doesNotMatch(await render(a), new RegExp(missingId))
  const shortId = await rule('short.rule', '读取局部报告', '核对签名有效', '短规则')
  const longId = await rule('long.rule', '长规则动作'.repeat(140), '长规则验收'.repeat(140), '候选超预算规则')
  const claim = handlers.get('agent/inbox/claimed').at(-1)
  claim({ agent: a, message: { role: 'user', source: { kind: 'user' }, content: '发版检查' } })
  const planned = await render(a)
  assert.match(planned, new RegExp(shortId))
  assert.doesNotMatch(planned, new RegExp(longId))
  assert.doesNotMatch(planned, new RegExp(missingId))
  assert.match(planned, /### 记事本目录/u)
  admission.set(a, new Set())
  const withoutTools = await render(a)
  assert.match(withoutTools, /### 记事本目录/u)
  assert.match(withoutTools, new RegExp(shortId))
  assert.doesNotMatch(withoutTools, generatedToolInstruction)
  assert.doesNotMatch(withoutTools, /Synthetic-Beta|待处理信号/u)
  admission.delete(a)
  const result = await tools.get('memory_context').execute({ query: '发版检查' }, { agent: a })
  assert.ok(result.trace.included.some(({ id }) => id === shortId))
  assert.ok(result.trace.omitted.includes(longId))
  const projectId = hostScope({ agent: a }).projectId
  const childResult = await tools.get('memory_context').execute({ query: '发版检查' }, { agent: child, allowedProjectIds: [projectId] })
  assert.ok(childResult.rules.some(({ id }) => id === shortId))
  await assert.rejects(tools.get('memory_write').execute({ record: {} }, { agent: child, allowedProjectIds: [projectId] }), { code: 'WRITE_FORBIDDEN' })
  const { verifySurface } = await import('./bench-tool-surface.mjs')
  const { registerTools } = await import(pathToFileURL(join(packageDir, 'lib/tools.js')))
  const surfaces = await verifySurface(installed, registerTools)
  console.log('Native executor tool declaration bytes:', Object.fromEntries(Object.entries(surfaces).map(([key, row]) => [key, row.bytes])))
  console.log('DSH real ToolsService and native executor passed admitted, empty, unknown, and read-only exposure checks with SystemPrompt and scoped evidence')
} finally {
  for (const dispose of disposers.reverse()) await dispose()
  try {
    for (const { handle } of persisted.values()) await handle.close()
    await executor.dispose()
    await persistencePlugin.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
