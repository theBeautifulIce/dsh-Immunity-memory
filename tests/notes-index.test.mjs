/**
 * 记事本渐进式加载的自检脚本。
 *
 * 跑法：node tests/notes-index.test.mjs
 * 覆盖：
 *   - 提示词末尾只挂「每本多少条」的分类目录，不再逐条列标题；
 *   - memory_notes 能按分类 / 关键词列出记事索引（id、标题、一行摘要、是否被引用）；
 *   - memory_notes 记进用量账本（按工具拆分）；
 *   - 拿到 id 后能用 memory_get 取全文；
 *   - 目录里的条数与清单里的条数一致。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../packages/memory-plugin/lib/store.js'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'

const sandbox = mkdtempSync(join(tmpdir(), 'dsh-memory-notes-'))
process.on('exit', () => rmSync(sandbox, { recursive: true, force: true }))

const log = () => {}
const ctx = { get: () => (name) => join(sandbox, name) }
const ref = { engine: null }
const store = createStore(ctx, log, () => ref.engine?.getSettings() ?? normalizeSettings({}))
const engine = await createEngine({ store, initialSettings: normalizeSettings({}), getSettings: () => normalizeSettings({}), log })
ref.engine = engine

let passed = 0
async function test(title, run) {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${title}`)
  } catch (error) {
    console.error(`  FAIL ${title}`)
    throw error
  }
}

// 造几本记事：一本日常、一本踩坑、一本资产。
const dailyNote = await engine.createItem({
  type: 'note',
  notebook: 'daily',
  workspace: sandbox,
  title: '10 月 10 日巡检记录',
  content: '上午巡了三个机柜，散热风扇全部正常，机房温度 26 度。',
}, 'user')
const pitfallNote = await engine.createItem({
  type: 'note',
  notebook: 'pitfall',
  title: '巡检时端口连不上',
  content: '端口被上一台设备的残留会话占着，重启交换机后恢复。',
}, 'user')
const assetNote = await engine.createItem({
  type: 'note',
  notebook: 'asset',
  title: '机柜供电总闸位置',
  content: '供电总闸在 B 通道尽头，红色带盖开关，旁边贴着示意图。',
}, 'user')

// 一条索引记忆：细节挂在 pitfallNote 上。
await engine.createItem({
  layer: 'L4',
  title: '巡检端口连不上的处理办法',
  content: '端口连不上先查残留会话，重启交换机就好。',
  refs: [pitfallNote.id],
  indexMode: true,
  importance: 5,
  ttlDays: 30,
}, 'agent')

await test('提示词末尾只挂分类目录，不逐条列标题', async () => {
  const digest = engine.promptDigest()
  assert.ok(digest.includes('### 记事本目录'), '注入末尾要挂记事本目录')
  assert.doesNotMatch(digest, /\bmemory_(?:notes|get)\b/u)
  assert.equal(digest.includes('巡检记录'), false, '目录里不该出现具体标题')
  assert.equal(digest.includes(dailyNote.id), false, '目录里不该出现具体 id')
})

await test('目录里的条数与库里的记事条数一致', async () => {
  const stats = engine.injectionStats()
  assert.equal(stats.notesIndexCount, 3, '目录要数出全部三条记事')
  assert.equal(stats.notesIndexGroups, 3, '目录要按本分组')
})

await test('notesIndex 按分类列清单', async () => {
  const index = engine.notesIndex({ notebook: 'pitfall' })
  assert.equal(index.total, 1)
  assert.equal(index.items[0].id, pitfallNote.id)
  assert.equal(index.items[0].notebook, 'pitfall')
  assert.equal(index.items[0].kind, 'pitfall')
  assert.ok(index.items[0].summary.includes('残留会话'), '摘要要能看出这条讲什么')
  assert.ok(index.groups.some((group) => group.id === 'project' && group.count === 1), '分类计数要覆盖项目记事')
  assert.equal(index.groups.some((group) => ['memory', 'daily'].includes(group.id)), false)
})

await test('notesIndex 按关键词过滤', async () => {
  const index = engine.notesIndex({ keyword: '供电' })
  assert.equal(index.total, 1)
  assert.equal(index.items[0].id, assetNote.id)
})

await test('被索引条目引用的记事标 referenced', async () => {
  const index = engine.notesIndex({})
  const referenced = index.items.filter((item) => item.referenced === true)
  assert.equal(referenced.length, 1)
  assert.equal(referenced[0].id, pitfallNote.id)
})

await test('memory_notes 工具能列清单并渲染文字', async () => {
  const registered = new Map()
  const fakeCtx = {
    get: () => (name) => join(sandbox, name),
    tools: {
      register: (definition) => {
        registered.set(definition.name, definition)
        return () => registered.delete(definition.name)
      },
    },
  }
  const dispose = registerTools(fakeCtx, engine, log)
  try {
    assert.ok(registered.has('memory_notes'), 'memory_notes 要注册上')
    const def = registered.get('memory_notes')
    const value = await def.execute({ notebook: 'daily' }, { cwd: sandbox, sessionId: 'notes-index-fixture' })
    assert.equal(value.total, 1)
    assert.equal(value.items[0].id, dailyNote.id)
    const blocks = def.output.render({ notebook: 'daily' }, value)
    assert.equal(blocks[0].type, 'text')
    assert.ok(blocks[0].text.includes('巡检记录'), '渲染里要能看到标题')
    assert.ok(blocks[0].text.includes(dailyNote.id), '渲染里要能看到 id')
    assert.match(blocks[0].text, /可用的全文读取能力/u)
    assert.match(blocks[0].text, /当前会话可见笔记/u)
    const exec = { cwd: sandbox, sessionId: 'notes-index-fixture' }
    const page = { sort: 'title', offset: 1, limit: 1 }
    const second = { ...value, offset: 1, total: 2, totalNotes: 2 } // renderer fixture for page two
    assert.match(def.output.render(page, second)[0].text, /显示第 2–2 条/u)
    const end = { notebook: 'daily', offset: 1 }
    assert.match(def.output.render(end, await def.execute(end, exec))[0].text, /命中 1 条；从偏移 1 开始没有更多条目/u)
  } finally {
    dispose()
  }
})

await test('memory_notes 记进用量账本', async () => {
  const usage = engine.usageStats({ tool: 'memory_notes' })
  assert.ok(usage.calls >= 1, 'memory_notes 的调用要记进账本')
  assert.ok(usage.totalTokens > 0)
})

await test('拿到 id 后能用 memory_get 取全文', async () => {
  const index = engine.notesIndex({ notebook: 'pitfall' })
  const full = engine.getItem(index.items[0].id)
  assert.ok(full.content.includes('重启交换机'), '全文要能读到完整正文')
})

await test('普通宿主消息支持自主记录、更新及按范围重开角色与事件', async () => {
  const registered = new Map()
  const dispose = registerTools({ tools: { register(definition) {
    registered.set(definition.name, definition)
    return () => registered.delete(definition.name)
  } } }, engine, log)
  const call = (tool, args, exec) => registered.get(tool).execute(args, exec)
  const exec = { cwd: sandbox, sessionId: 'descriptive-agent', turnId: '1' }
  const context = hostScope(exec, engine.getSettings())
  const noteEvent = (seq, content, source = 'user') => ({ seq, type: 'user/message',
    data: { role: 'user', source: { kind: source }, content } })
  const source = noteEvent(2, '新同事林岚在现场巡检中记录了两个压力读数。')
  try {
    assert.equal(engine.getSettings().enhancement.mode, 'legacy')
    await engine.observeCaptureEvents(context, { liveEvent: source })
    const ref = engine.capturePrompt(Date.now(), context).match(/ev_[0-9a-f-]+/iu)?.[0]
    assert.ok(ref, '普通消息需要可引用证据')
    assert.equal(engine.meta().records?.evidence?.[ref], undefined)
    const shape = { schemaVersion: 2, kind: 'persona', scope: 'project', key: 'lin.lan',
      summary: '林岚巡检画像', evidenceRefs: [ref],
      payload: { name: '林岚', observations: ['在现场巡检中记录了两个压力读数。'] } }
    const wrong = await call('memory_write', { record: shape }, { ...exec, sessionId: 'foreign', cwd: 'other-workspace' })
    assert.equal(wrong.errors[0].code, 'EVIDENCE_INVALID')
    const nextTurn = await call('memory_write', { record: shape }, { ...exec, turnId: '2' })
    assert.equal(nextTurn.errors[0].code, 'EVIDENCE_INVALID')
    await assert.rejects(() => call('memory_write', { record: shape }, {
      ...exec, role: 'subagent', allowedProjectIds: [context.projectId],
    }), { code: 'WRITE_FORBIDDEN' })
    const persona = await call('memory_write', { record: shape }, exec)
    assert.equal(persona.state, 'active')
    assert.equal(engine.getItem(persona.itemId).record.authority, 'observation')
    const record = { ...shape, kind: 'event', key: 'pressure-reading', summary: '巡检记录的读数',
      payload: { event: '现场巡检', observation: '记录了两个压力读数', opinion: '读数应该按时点并列呈现', opinionBy: '助手' } }
    const captured = await call('memory_capture', { trigger: 'manual', records: [{ entryKey: 'reading', record }] }, exec)
    const eventId = captured.results[0].itemId
    const notes = await call('memory_notes', { notebook: 'event' }, exec)
    assert.deepEqual(notes.items.map((item) => item.id), [eventId])
    assert.equal(engine.notesIndex({ notebook: 'project' }).items.some((item) => item.id === eventId), false)
    assert.doesNotMatch(engine.promptDigest(Date.now(), sandbox, { scope: context }), /按时点并列呈现/u)
    await engine.reload()
    const got = await call('memory_get', { id: eventId }, exec)
    assert.equal(got.item.record.payload.opinionBy, '助手')
    assert.equal(got.item.evidence.evidence[0].ref, ref)
    const updated = await call('memory_update', { id: eventId, expectedRevision: 1, record: {
      ...record, payload: { ...record.payload, opinion: '并列呈现每次读数' },
    } }, exec)
    assert.equal(updated.revision, 2)
    assert.equal((await engine.searchItems({ query: '巡检记录的读数', notebook: 'event', scope: context })).items[0].id, eventId)
    const fact = { ...shape, kind: 'fact', key: 'attempted.promotion',
      payload: { subject: '林岚', attribute: '压力读数', value: '两个' } }
    const denied = await call('memory_write', { record: fact, ttlDays: 30 }, exec)
    assert.equal(denied.errors[0].code, 'EVIDENCE_INVALID')
    const noProject = { sessionId: 'standalone', turnId: '3' }
    const standalone = hostScope(noProject, engine.getSettings())
    await engine.observeCaptureEvents(standalone, { liveEvent: noteEvent(4, '请不要记录这件事。') })
    await engine.observeCaptureEvents(standalone, { liveEvent: noteEvent(5, '投影不能充当证据', 'injected') })
    assert.doesNotMatch(engine.capturePrompt(Date.now(), standalone), /ev_[0-9a-f-]+/iu)
    await engine.observeCaptureEvents(standalone, { liveEvent: noteEvent(6, '林岚整理了公开访谈。') })
    const sessionRef = engine.capturePrompt(Date.now(), standalone).match(/ev_[0-9a-f-]+/iu)[0]
    const standaloneResult = await call('memory_write', { record: {
      ...shape, key: 'standalone.lin', scope: 'session', evidenceRefs: [sessionRef],
      payload: { name: '林岚', observations: ['整理了公开访谈。'] },
    } }, noProject)
    assert.equal(standaloneResult.state, 'active')
    assert.ok(engine.getItem(standaloneResult.itemId, hostScope({ ...noProject, turnId: '4' }, engine.getSettings())))
    assert.equal(engine.getItem(standaloneResult.itemId, context), undefined)

    const factSignal = await engine.noteCaptureSignal({ context, eventId: 'fact-1',
      role: 'user', trigger: 'user_remember', text: '请记住，巡检流程的频率是每月。' })
    const projectFact = await call('memory_write', { ttlDays: 30, record: {
      ...fact, key: 'inspection.frequency', summary: '巡检频率', evidenceRefs: [factSignal.entry.evidenceRef],
      payload: { subject: '巡检流程', attribute: '频率', value: '每月' },
    } }, exec)
    assert.equal(projectFact.state, 'active')
    assert.equal(engine.getItem(projectFact.itemId).type, 'memory')
    const projectNotes = await call('memory_notes', { notebook: 'project', projectId: context.projectId }, exec)
    assert.ok(projectNotes.items.some((item) => item.id === projectFact.itemId && item.kind === 'fact'))
    assert.equal(engine.listItems({ type: 'memory', excludeCatalog: true }).items.some((item) => item.id === projectFact.itemId), false)
  } finally {
    dispose()
  }
})

await test('迁移条目按唯一归属呈现，审核隔离且归档别名可回查', async () => {
  const timestamp = new Date().toISOString()
  const source = { kind: 'import', workspace: sandbox, profile: 'default',
    quote: 'isolated source text from a different conversation', sessionId: 'foreign-source',
    role: 'user', actor: 'foreign author', turn: 12, rationale: 'private rationale' }
  const projectId = hostScope({ workspace: sandbox }, {}).projectId
  const project = { category: 'project', kind: 'project', placement: 'project', profile: 'default', projectId, needsReview: false }
  const personal = { category: 'event', kind: 'event', placement: 'personal', projectId: null, needsReview: false }
  const pending = { category: 'reference', kind: 'reference', placement: 'pending', projectId: null, needsReview: true }
  const row = (id, type, migration, extra = {}) => ({
    id, type, layer: 'L4', notebook: migration.category, title: id, content: '完整的历史资料',
    createdAt: timestamp, source, migration, ...extra,
  })
  const state = { items: [
    row('project_home', 'note', project),
    row('test_project_memory', 'memory', { ...project, kind: 'reference' }),
    row('test_project_alias', 'note', project, { status: 'archived', duplicateOf: 'test_project_memory' }),
    row('test_personal_event', 'note', personal, { source: { kind: 'import', scopeUnassigned: true } }),
    row('test_needs_review', 'note', pending),
  ] }
  const catalog = await createEngine({ store: { read: () => state, write() {} }, log })
  const management = { includeArchived: true, excludeReview: true }
  assert.deepEqual(catalog.notesIndex({ ...management, notebook: 'project', parentId: 'project_home' }).items
    .map((item) => item.id), ['test_project_memory'])
  assert.deepEqual(catalog.notesIndex({ ...management, notebook: 'event' }).items.map((item) => item.id), ['test_personal_event'])
  assert.equal(catalog.notesIndex({ ...management, notebook: 'reference' }).total, 0)
  assert.deepEqual(catalog.notesIndex({ notebook: 'review' }).items.map((item) => item.id), ['test_needs_review'])
  assert.equal(catalog.getItem('test_project_alias').duplicateOf, 'test_project_memory')
  const exec = { cwd: sandbox, sessionId: 'catalog-agent' }
  const scope = hostScope(exec, catalog.getSettings())
  const scopedRow = catalog.getItem('test_project_memory', scope)
  assert.ok(scopedRow)
  for (const field of ['quote', 'sessionId', 'role', 'actor', 'turn', 'rationale']) {
    assert.equal(scopedRow.source[field], undefined)
    assert.equal(catalog.listItems({ scope }).items.find((item) => item.id === 'test_project_memory').source[field], undefined)
    assert.equal(catalog.getItem('test_project_memory').source[field], source[field])
  }
  const scopedSearch = await catalog.searchItems({ query: 'test_project_memory', scope, notebook: 'project' })
  assert.equal(scopedSearch.items.find((item) => item.id === 'test_project_memory').source.quote, undefined)
  assert.equal(catalog.getItem('test_personal_event', scope), undefined)
  assert.equal(catalog.getItem('test_needs_review', scope), undefined)
  assert.equal(catalog.getItem('test_project_memory', hostScope({ ...exec, profile: 'other' }, {})), undefined)
})

await test('踩坑笔记支持旧工具写入和编辑，也能读取结构化、迁移与工作区数据', async () => {
  const exec = { cwd: sandbox, sessionId: 'pitfall-project', turnId: '17' }
  const context = hostScope(exec, engine.getSettings())
  const saved = await engine.recordPitfall({
    problem: '启动时读取了过期缓存', cause: '缓存键失效', solution: '删除缓存后重新启动',
  }, 'agent', { context })
  assert.equal(saved.item.notebook, 'pitfall')
  assert.equal(engine.getItem(saved.item.id, context).pitfall.cause, '缓存键失效')
  assert.equal(engine.getItem(saved.item.id, context).pitfallStructured, true)
  assert.equal(engine.notesIndex({ notebook: 'pitfall', projectId: context.projectId, scope: context }).total, 1)
  const touched = await engine.updatePitfall(saved.item.id, {
    expectedVersion: saved.item.version, prevention: '升级时重新生成缓存键',
  }, 'agent', { context })
  assert.equal(touched.item.pitfall.prevention, '升级时重新生成缓存键')
  assert.equal(touched.item.pitfall.solution, saved.item.pitfall.solution)
  await assert.rejects(engine.updatePitfall(saved.item.id, {
    expectedVersion: saved.item.version, solution: '过期修改',
  }), { code: 'REVISION_CONFLICT' })
  const otherScope = hostScope({ ...exec, cwd: 'other-pitfall-project' }, engine.getSettings())
  const otherProfile = hostScope({ ...exec, profile: 'pitfall-personal' }, engine.getSettings())
  assert.equal(engine.notesIndex({ notebook: 'pitfall', scope: otherScope }).total, 0)
  assert.equal(engine.getItem(saved.item.id, otherProfile), undefined)
  await assert.rejects(engine.updatePitfall(saved.item.id, { solution: '越权修改' }, 'agent', { context: otherScope }), { code: 'NOT_FOUND' })
  await engine.observeCaptureEvents(context, { liveEvent: {
    seq: 18, type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: '重置了图表模块的路径才能加载图表。' },
  } })
  const evidenceRef = engine.capturePrompt(Date.now(), context).match(/ev_[0-9a-f-]+/iu)[0]
  const record = await engine.createItem({ record: {
    schemaVersion: 2, kind: 'pitfall', key: 'chart-module-load', scope: 'project',
    evidenceRefs: [evidenceRef], summary: '图表组件加载问题',
    payload: { problem: '组件未加载', solution: '重置图表模块路径' },
  } }, 'agent', { context })
  assert.equal(record.state, 'active')
  await engine.reload()
  assert.equal(engine.getItem(record.itemId, context).pitfall.solution, '重置图表模块路径')
  const search = await engine.searchPitfalls({ query: '图表组件', scope: context, projectId: context.projectId })
  assert.ok(search.items.some((item) => item.id === record.itemId && item.pitfall.solution === '重置图表模块路径'))
  assert.equal((await engine.searchPitfalls({ projectId: otherScope.projectId, scope: context })).total, 0)
  const raw = '已同步给合作方。\n\n## 现象\n加载失败。\n\n## 解决办法\n清理旧状态。\n\n## 附录\n复查结果。'
  const historical = await engine.createItem({ type: 'note', notebook: 'pitfall', content: raw }, 'user')
  const historicalFull = engine.getItem(historical.id)
  assert.equal(historicalFull.pitfallStructured, false)
  assert.equal(historicalFull.pitfall.solution, '清理旧状态。')
  await assert.rejects(engine.updatePitfall(historical.id, { solution: '可能覆盖附录' }), { code: 'PITFALL_FORMAT_UNSUPPORTED' })
  assert.equal(engine.getItem(historical.id).content, raw)
})

await engine.deleteItems([dailyNote.id, pitfallNote.id, assetNote.id], 'user')

console.log(`\n通过 ${passed} 项 ✅`)
