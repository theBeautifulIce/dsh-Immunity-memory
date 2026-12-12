/**
 * 宿主接口（lib/api.js）的端到端测试：用真实 http 服务 + 真实引擎，模拟客户端调用。
 *
 * 运行：node tests/api.test.mjs
 */
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore, lockSnapshot } from '../packages/memory-plugin/lib/store.js'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { API_PATH, LEGACY_API_PATH, mountApi } from '../packages/memory-plugin/lib/api.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { createNotebookNavigation } from '../packages/memory-plugin/lib/notebook-navigation.js'

const sandbox = mkdtempSync(join(tmpdir(), 'dsh-memory-api-'))
process.on('exit', () => rmSync(sandbox, { recursive: true, force: true }))

const log = () => {}
const ctx = { get: () => (name) => join(sandbox, name) }
const ref = { engine: null }
const store = createStore(ctx, log, () => ref.engine?.getSettings() ?? normalizeSettings({}))
const engine = await createEngine({ store, initialSettings: normalizeSettings({}), getSettings: () => normalizeSettings({}), log })
ref.engine = engine

const routes = []
const signedSession = 'dsh-test-session=approved'
const profileDirectory = join(sandbox, 'profile-A')
const authorize = (req) => req.headers.cookie === signedSession ? undefined : 401
const fakeWebServer = {
  register(route) {
    routes.push(route)
    return () => {}
  },
}
const updateCalls = []
const desktopUpdates = { action: params => { updateCalls.push(params); return { automatic: false } } }
mountApi(fakeWebServer, engine, log, { authorize, profileDirectory, updates: () => desktopUpdates })
assert.equal(routes.length, 1)
assert.equal(routes[0].kind, 'prefix')
assert.equal(routes[0].path, API_PATH)

const server = createServer((req, res) => routes[0].handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const url = `http://127.0.0.1:${port}${API_PATH}`

async function call(method, params) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: signedSession },
    body: JSON.stringify({ method, params: params ?? {} }),
  })
  const body = await response.json()
  return { status: response.status, body }
}

/** 用原生 http 发请求，才能伪造 Host 头。 */
function rawPost(headers, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = request({
      host: '127.0.0.1',
      port,
      path: API_PATH,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...headers },
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, text }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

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

try {
  await test('更新只接受已认证本机面板的单次请求，禁止跨站、代理及旧式调用', async () => {
    const headers = { cookie: signedSession, 'x-dsh-memory-update': '1' }
    const request = { method: 'plugin.update', params: { action: 'status' } }
    for (const [input, status] of [
      [{ cookie: signedSession }, 403],
      [{ 'x-dsh-memory-update': '1' }, 401],
      [{ ...headers, 'sec-fetch-site': 'cross-site' }, 403],
      [{ ...headers, 'x-forwarded-for': '127.0.0.1' }, 403],
      [{ ...headers, origin: 'https://example.com' }, 403],
      [{ ...headers, 'content-type': 'text/plain' }, 403],
    ]) assert.equal((await rawPost(input, request)).status, status)
    assert.equal((await rawPost(headers, { ...request, target: 'other' })).status, 403)
    assert.equal((await fetch(url + '/plugin.update', { headers })).status, 403)
    assert.equal((await fetch(url + '?path=other', { headers: { ...headers, 'content-type': 'application/json' },
      method: 'POST', body: JSON.stringify(request) })).status, 403)
    assert.equal(updateCalls.length, 0)
    assert.equal((await rawPost(headers, request)).status, 200)
    assert.deepEqual(updateCalls, [{ action: 'status' }])
  })

  await test('可信 localhost 仍需认证，未认证请求既无法读取也无法签发证据', async () => {
    for (const method of ['bootstrap', 'ui.styles', 'items.list', 'records.evidence', 'records.review', 'records.review.batch',
      'notebooks.navigation.get', 'notebooks.navigation.save']) {
      const denied = await rawPost({}, { method, params: {} })
      assert.equal(denied.status, 401)
      assert.equal(JSON.parse(denied.text).error.code, 'authentication_required')
      assert.equal(JSON.parse(denied.text).value, undefined)
    }
    const forged = await rawPost({ cookie: 'dsh-test-session=forged' }, { method: 'records.evidence' })
    assert.equal(forged.status, 401)
  })

  await test('面板按需获取离线样式和完整字体，旧设置自动选择跟随宿主', async () => {
    const { body } = await call('ui.styles')
    const font = readFileSync(new URL('../packages/memory-plugin/assets/saira-latin.woff', import.meta.url))
    assert.ok(body.value.css.includes('data:font/woff;base64,' + font.toString('base64')))
    assert.ok(body.value.css.includes('prefers-reduced-motion: reduce'))
    assert.equal(normalizeSettings({ ui: { language: 'en' } }).ui.appearance, 'endfield-auto')
    assert.equal(normalizeSettings({ ui: { appearance: 'host' } }).ui.appearance, 'host')
  })

  await test('bootstrap 一次拿到设置、表单元数据与统计', async () => {
    const { status, body } = await call('bootstrap')
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.value.enabled, true)
    assert.ok(Array.isArray(body.value.schema) && body.value.schema.length >= 8)
    assert.equal(body.value.stats.total, 0)
    assert.ok(body.value.toolNames.includes('memory_search'))
    assert.ok(typeof body.value.storage.path === 'string')
    assert.equal(body.value.hook.stats.enabled, false)
    assert.ok(Array.isArray(body.value.hook.runs))
    assert.ok(body.value.diagnostics)
    assert.equal(body.value.writeHooks.service, 'memoryWriteHooks')
    assert.ok(Array.isArray(body.value.writeHooks.before))
    assert.ok(Array.isArray(body.value.writeHooks.after))
  })

  await test('mountApi 支持自定义路径（旧前缀兼容）', async () => {
    const seen = []
    const stub = { register(route) { seen.push(route); return () => {} } }
    mountApi(stub, engine, log, { path: LEGACY_API_PATH })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].path, LEGACY_API_PATH)
    assert.equal(seen[0].kind, 'prefix')
    assert.notEqual(API_PATH, LEGACY_API_PATH)
  })

  let createdId = ''
  await test('items.create 写入并返回完整条目', async () => {
    const { body } = await call('items.create', {
      title: '接口测试记忆',
      content: '这条记忆由接口测试写入，用来验证设置页与工具共用同一份数据。',
      tags: ['测试'],
      importance: 6,
      ttlDays: 30,
    })
    assert.equal(body.ok, true)
    assert.ok(body.value.item.id.startsWith('mem_'))
    createdId = body.value.item.id
  })

  await test('items.list 能读到刚写入的条目，并按类型过滤', async () => {
    const { body } = await call('items.list', { type: 'memory', status: 'usable' })
    assert.equal(body.value.total, 1)
    assert.equal(body.value.items[0].id, createdId)
    const notes = await call('items.list', { type: 'note' })
    assert.equal(notes.body.value.total, 0)
  })

  await test('items.search 命中中文关键词', async () => {
    const { body } = await call('items.search', { query: '接口测试' })
    assert.equal(body.value.total, 1)
    assert.ok(body.value.items[0].score > 0)
  })

  await test('items.update 修改标题，版本号递增', async () => {
    const { body } = await call('items.update', { id: createdId, patch: { title: '接口测试记忆（改）', ttlDays: 30 } })
    assert.equal(body.value.item.title, '接口测试记忆（改）')
    assert.equal(body.value.item.version, 2)
  })

  await test('items.bulk 置顶与取消置顶', async () => {
    const pinned = await call('items.bulk', { ids: [createdId], action: 'pin' })
    assert.equal(pinned.body.value.changed, 1)
    assert.equal(engine.getItem(createdId).pinned, true)
    await call('items.bulk', { ids: [createdId], action: 'unpin' })
    assert.equal(engine.getItem(createdId).pinned, false)
  })

  await test('settings.save 只落盘合法字段', async () => {
    const { body } = await call('settings.save', { patch: { ui: { pageSize: 55 }, bogus: 1 } })
    assert.equal(body.value.settings.ui.pageSize, 55)
    assert.equal(engine.getSettings().ui.pageSize, 55)
    await call('settings.save', { patch: { ui: { pageSize: 20 } } })
  })

  await test('settings.reset 恢复默认', async () => {
    await call('settings.save', { patch: { retrieval: { defaultLimit: 3 } } })
    const { body } = await call('settings.reset', {})
    assert.equal(body.value.settings.retrieval.defaultLimit, 8)
  })

  await test('maintenance.run 返回逐项报告', async () => {
    const { body } = await call('maintenance.run', { tasks: ['cleanup', 'archive'] })
    assert.equal(body.value.tasks.length, 2)
    assert.ok(body.value.totals.total >= 1)
  })

  await test('prompt.preview 给出注入文本', async () => {
    const { body } = await call('prompt.preview', {})
    assert.ok(body.value.text.includes('长期记忆'))
  })

  await test('templates.save / apply / delete 可管理分层自定义模板', async () => {
    const saved = await call('templates.save', {
      name: 'API 模板',
      header: '## API 自定义模板\n只注入与当前任务相关的条目。',
      topN: 3,
      maxChars: 520,
      layers: {
        L0: [{ title: 'API 身份', content: 'API 测试用的不可变身份。' }],
        L1: [{ title: 'API 原则', content: '先验证，再承诺。' }],
        L3: [{ title: 'API 反射', content: '风险先停下确认。' }],
      },
    })
    const id = saved.body.value.active
    assert.ok(id.startsWith('tpl_'))
    assert.ok(saved.body.value.list.some((entry) => entry.id === id && entry.custom === true))
    const savedTemplate = saved.body.value.list.find((entry) => entry.id === id)
    assert.equal(savedTemplate.layers.L0[0].title, 'API 身份')
    assert.equal(savedTemplate.layers.L3.length, 1)
    const preview = await call('prompt.preview', {})
    assert.ok(preview.body.value.text.includes('API 身份'))
    assert.ok(preview.body.value.text.includes('风险先停下确认'))
    const applied = await call('templates.apply', { id: 'default' })
    assert.equal(applied.body.value.active, 'default')
    const deleted = await call('templates.delete', { id })
    assert.equal(deleted.body.value.list.some((entry) => entry.id === id), false)
  })

  await test('踩坑可记录、从统一目录打开、编辑并检索', async () => {
    const recorded = await call('pitfalls.record', {
      problem: '接口测试：重复安装插件后接口路径冲突',
      cause: '旧前缀路由仍被上一代实例占用',
      solution: '改用带版本号的 API_PATH，并保留旧前缀兼容探测',
      prevention: '升级时同时验证新旧前缀',
    })
    const item = recorded.body.value.item
    assert.equal(item.notebook, 'pitfall')
    const listed = await call('notes.index', { notebook: 'pitfall' })
    assert.ok(listed.body.value.items.some(({ id }) => id === item.id))
    const opened = await call('items.get', { id: item.id })
    assert.equal(opened.body.value.item.pitfallStructured, true)
    const updated = await call('pitfalls.update', {
      id: item.id, expectedVersion: item.version, prevention: '升级后复测兼容接口',
    })
    assert.equal(updated.body.value.item.id, item.id)
    assert.equal(updated.body.value.item.pitfall.prevention, '升级后复测兼容接口')
    const checked = await call('pitfalls.check', { query: '接口路径冲突 重复安装' })
    assert.equal(checked.body.value.found, true)
    assert.ok(checked.body.value.items.length >= 1)
  })

  await test('diff 返回结构化变更与时间范围', async () => {
    const since = new Date(Date.now() - 60000).toISOString()
    const { body } = await call('diff', { since, entity: 'all', limit: 20 })
    assert.ok(body.value.total >= 1)
    assert.ok(Array.isArray(body.value.changes))
    assert.equal(body.value.range.since, since)
  })

  await test('diagnostics.bundle 一次带走状态、设置、备份与审计', async () => {
    const { body } = await call('diagnostics.bundle')
    const bundle = body.value
    assert.ok(typeof bundle.generatedAt === 'string' && bundle.generatedAt.length > 10)
    assert.ok(bundle.runtime.node.startsWith('v'))
    assert.ok(bundle.status !== undefined && bundle.status !== null)
    assert.ok(bundle.settings !== undefined && bundle.settings !== null)
    assert.ok(Array.isArray(bundle.audit))
    // JSON 存储没有 SQLite 备份列表：要明确说「0 份、没得校验」，而不是伪造通过。
    assert.equal(bundle.backups.total, 0)
    assert.equal(bundle.backups.latest, null)
    // 日志概览必须交代清楚「目录、几份、最新一份」，哪怕还一份都没有。
    assert.equal(typeof bundle.logs.dir, 'string')
    assert.equal(typeof bundle.logs.total, 'number')
    assert.ok(bundle.logs.dir.endsWith('logs'))
  })

  await test('diagnostics.bundle 会等异步备份校验，并把凭据打码', async () => {
    // 备份存在时 verifyBackup() 是 Promise：忘记 await 会被 JSON.stringify 化成 {}，
    // 面板上就变成"备份节是空的"。这一条专门盯住"带着备份时"的那条路径。
    const fakeEngine = {
      status: () => ({ storage: { engine: 'go' }, stats: { total: 1 } }),
      getSettings: () => ({ ui: { pageSize: 20 }, apiToken: 'secret-token' }),
      auditList: () => [],
      usageStats: () => ({ total: 0 }),
      verifyBackup: async () => ({ ok: true, name: 'backup-x.sqlite3', integrity: 'ok', items: 3, edges: 4, bytes: 10 }),
    }
    const fakeStore = { dir: join(sandbox, 'fake-logs'), listBackups: async () => [{ name: 'backup-x.sqlite3' }] }
    const inner = []
    mountApi({ register: (route) => { inner.push(route); return () => {} } }, fakeEngine, log, { store: fakeStore, authorize })
    const fakeServer = createServer((req, res) => inner[0].handler(req, res))
    await new Promise((resolve) => fakeServer.listen(0, '127.0.0.1', resolve))
    try {
      const port = fakeServer.address().port
      const response = await fetch(`http://127.0.0.1:${port}${API_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: signedSession },
        body: JSON.stringify({ method: 'diagnostics.bundle', params: {} }),
      })
      const body = await response.json()
      assert.equal(body.value.backups.latest.ok, true)
      assert.equal(body.value.backups.latest.items, 3)
      assert.equal(body.value.settings.apiToken, '***')
    } finally {
      fakeServer.close()
    }
  })

  await test('audit.list 记录过前面的写操作', async () => {
    const { body } = await call('audit.list', { limit: 10 })
    assert.ok(body.value.audit.length >= 1)
    assert.ok(body.value.audit.some((entry) => entry.kind === 'change'))
  })

  await test('audit.stats / runs / decide 暴露候选队列', async () => {
    const run = await engine.recordAuditRun({
      status: 'needs_user',
      tool: 'memory_write',
      action: 'create',
      enforced: true,
      verdict: 'needs_user',
      confidence: 0.4,
      reason: '接口测试候选',
      sourceQuote: '用户原话',
      proposed: { layer: 'L4', title: '接口候选', content: '从候选队列批准后写入的接口测试记忆。', ttlDays: 30 },
    })
    const stats = await call('audit.stats', {})
    assert.equal(stats.body.value.pending, 1)
    const runs = await call('audit.runs', { status: 'needs_user' })
    assert.equal(runs.body.value.runs[0].id, run.id)
    const decided = await call('audit.decide', { id: run.id, decision: 'approve', note: '接口测试' })
    assert.equal(decided.body.value.status, 'approved')
    assert.ok(decided.body.value.appliedItemId.startsWith('mem_'))
    const item = await engine.getItem(decided.body.value.appliedItemId)
    assert.equal(item.title, '接口候选')
  })

  await test('hooks.list 与 diagnostics 暴露新增可观测接口', async () => {
    const hooks = await call('hooks.list', {})
    assert.equal(hooks.status, 200)
    assert.ok(Array.isArray(hooks.body.value.before))
    assert.ok(Array.isArray(hooks.body.value.after))
    const diag = await call('diagnostics', {})
    assert.equal(diag.status, 200)
    assert.ok(typeof diag.body.value.health.score === 'number')
    assert.ok(Array.isArray(diag.body.value.slowQueries))
  })

  await test('capture.stats / tick 暴露自动记忆状态', async () => {
    const stats = await call('capture.stats', {})
    assert.equal(stats.status, 200)
    assert.equal(stats.body.value.enabled, true)
    assert.equal(typeof stats.body.value.pending, 'number')
    const tick = await call('capture.tick', {})
    assert.equal(tick.status, 200)
    assert.ok(Array.isArray(tick.body.value.queued))
  })

  await test('conflicts.resolve 可通过 API 保留一侧', async () => {
    const left = await call('items.create', {
      layer: 'L2',
      title: 'API 冲突甲方',
      content: '甲方主张使用统一的数据格式来减少接口适配成本。',
      ttlDays: 30,
      importance: 6,
    })
    const right = await call('items.create', {
      layer: 'L2',
      title: 'API 冲突乙方',
      content: '乙方主张保留各端格式，由网关在边界做转换。',
      ttlDays: 30,
      importance: 5,
    })
    assert.equal(left.status, 200)
    assert.equal(right.status, 200)
    const resolved = await call('conflicts.resolve', {
      winnerId: left.body.value.item.id,
      loserId: right.body.value.item.id,
      strategy: 'keep',
    })
    assert.equal(resolved.status, 200)
    assert.equal(resolved.body.value.winner.status, 'active')
    assert.equal(resolved.body.value.loser.status, 'archived')
    assert.equal(resolved.body.value.loser.supersededBy, left.body.value.item.id)
  })

  await test('data.export / data.import 往返', async () => {
    const exported = await call('data.export', {})
    assert.equal(exported.body.value.export.format, 'dsh-memory-plugin')
    const before = engine.stats().total
    const imported = await call('data.import', { data: exported.body.value.export, mode: 'merge' })
    assert.equal(imported.body.value.imported, 0)
    assert.equal(imported.body.value.details.unchanged.length, before)
    assert.equal(engine.stats().total, before)
  })

  await test('未知方法返回 404 且是 JSON 信封', async () => {
    const { status, body } = await call('nope.nope', {})
    assert.equal(status, 404)
    assert.equal(body.ok, false)
    assert.equal(body.error.code, 'unknown_method')
  })

  await test('非法参数返回 400 与可读消息', async () => {
    const { status, body } = await call('items.create', { content: '短' })
    assert.equal(status, 400)
    assert.equal(body.ok, false)
    assert.equal(body.error.code, 'TOO_SHORT')
  })

  await test('跨站 Host 被拒绝', async () => {
    const result = await rawPost({ host: 'evil.example.com', origin: 'http://evil.example.com' }, { method: 'status' })
    assert.equal(result.status, 403)
    assert.ok(result.text.includes('forbidden'))
  })

  await test('同源 GET 兜底也能读状态', async () => {
    const response = await fetch(`${url}/status`, { headers: { cookie: signedSession } })
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.value.version, 1)
  })

  await test('已登录管理页可签发证据，结构化校验返回字段，GET 不能写入', async () => {
    const denied = await fetch(`${url}/records.evidence`, { headers: { cookie: signedSession } })
    assert.equal(denied.status, 405)
    const evidence = await call('records.evidence', {
      workspace: 'D:/memory-api-project', quote: '在本项目登记此次发布技能和验收步骤。', reason: '人工核验',
    })
    assert.equal(evidence.status, 200)
    const record = { schemaVersion: 2, kind: 'skill', key: 'release.routine', scope: 'project',
      summary: '发布技能', evidenceRefs: [evidence.body.value.evidenceRef],
      payload: { triggers: ['发布'], excludes: [], prerequisites: [], checks: ['查看报告'], assetKeys: [] } }
    const invalid = await call('items.create', { workspace: 'D:/memory-api-project', record })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.error.path, '/record/payload/steps')
    const created = await call('items.create', { workspace: 'D:/memory-api-project',
      record: { ...record, payload: { ...record.payload, steps: ['打开发布报告'] } } })
    assert.equal(created.status, 200)
    assert.equal(created.body.value.state, 'candidate')
    const reviewed = await call('records.review', { id: created.body.value.itemId,
      action: 'adopt', expectedRevision: created.body.value.revision, checksPassed: true, reason: '报告已复核' })
    assert.equal(reviewed.status, 200)
    assert.equal(reviewed.body.value.state, 'active')
  })

  await test('批量审核逐条校验作用域和修订、可单独重试、成功回执持久化', async () => {
    assert.equal((await fetch(`${url}/records.review.batch`, { headers: { cookie: signedSession } })).status, 405)
    const workspace = 'D:/batch-review-project'
    const evidence = await call('records.evidence', { workspace, quote: '隔离批量审批测试来源。', reason: '测试存证' })
    const create = async (kind, key, payload) => {
      const { status, body } = await call('items.create', { workspace, record: {
        schemaVersion: 2, kind, key, scope: 'project', summary: key, evidenceRefs: [evidence.body.value.evidenceRef], payload,
      } })
      assert.equal(status, 200, JSON.stringify(body))
      assert.equal(body.value.state, 'candidate')
      const record = engine.getItem(body.value.itemId).record
      return { id: body.value.itemId, scopeId: record.scopeId, expectedRevision: record.revision }
    }
    const skill = await create('skill', 'batch.skill', { triggers: ['批次'], steps: ['核对资料'],
      excludes: [], prerequisites: [], checks: ['核验证据'], assetKeys: ['batch.asset'] })
    const asset = await create('asset', 'batch.asset', { locatorKind: 'repo_path', locator: 'reports/batch.md',
      usage: '审核', inputs: [], check: '核对报告' })
    const foreign = await create('project', 'batch.scope', { goal: '核对项目范围', status: 'active', next: [] })
    const stale = await create('project', 'batch.stale', { goal: '核对最新修订', status: 'active', next: [] })
    const request = { batchId: 'exercise-review-1', action: 'adopt', reason: '按条审核项目候选', entries: [
      { ...skill, checksPassed: true }, asset, { ...foreign, scopeId: 'other-project' }, { ...stale, expectedRevision: 99 },
    ] }
    const run = async (params) => {
      const response = await call('records.review.batch', params)
      assert.equal(response.status, 200, JSON.stringify(response.body))
      assert.equal(response.body.value.batchId, params.batchId)
      return response.body.value.results
    }
    const results = await run(request)
    assert.deepEqual(results.map(({ outcome }) => outcome), ['failed', 'active', 'failed', 'failed'])
    assert.deepEqual(results.map(({ errors }) => errors[0]?.code), ['EVIDENCE_INVALID', undefined, 'SCOPE_MISMATCH', 'REVISION_CONFLICT'])
    const approveSkill = await run({ ...request, entries: [request.entries[0]] })
    assert.equal(approveSkill[0].state, 'active')
    assert.equal(engine.getItem(skill.id).record.review.checksPassed, true)
    assert.equal(engine.getItem(asset.id).record.review.batchId, request.batchId)
    const replay = await run(request)
    assert.deepEqual(replay.map(({ outcome }) => outcome), ['replayed', 'replayed', 'failed', 'failed'])
    assert.equal(engine.getItem(asset.id).record.revision, asset.expectedRevision + 1)
    assert.equal(engine.getItem(foreign.id).record.state, 'candidate')
    assert.equal(engine.getItem(stale.id).record.state, 'candidate')
    const audit = (await call('audit.list', { limit: 50 })).body.value.audit
    assert.equal(audit.filter(({ action, detail }) => action === 'record.adopt' && detail.includes(request.batchId)).length, 2)
    assert.ok(audit.some(({ action, detail }) => action === 'record.review.failed' && detail.includes(request.batchId)
      && detail.includes(foreign.id) && detail.includes('SCOPE_MISMATCH')))
    const conflicting = await run({ ...request, reason: '不同理由', entries: [asset] })
    assert.equal(conflicting[0].errors[0].code, 'IDEMPOTENCY_CONFLICT')
    const rejected = await run({ ...request, batchId: 'exercise-review-2', action: 'reject', entries: [foreign, stale] })
    assert.deepEqual(rejected.map(({ state }) => state), ['rejected', 'rejected'])
    assert.equal((await call('records.review.batch', { ...request, action: 'revoke' })).status, 400)
    assert.equal((await call('records.review.batch', { ...request, entries: [asset, asset] })).status, 400)
    await assert.rejects(engine.reviewRecordsBatch(request, 'agent'), { code: 'WRITE_FORBIDDEN' })
    const restarted = await createEngine({ store, initialSettings: normalizeSettings({}), log })
    const persisted = await restarted.reviewRecordsBatch({ ...request, entries: [asset] }, 'user')
    assert.equal(persisted.results[0].outcome, 'replayed')
    assert.equal(restarted.getItem(asset.id).record.revision, asset.expectedRevision + 1)
  })

  await test('项目续做使用受认证的精确 ID，按 profile 和记忆库隔离并清理失效记录', async () => {
    const storageIdentity = engine.status().storage.path
    const base = { storageIdentity }
    const read = () => call('notebooks.navigation.get', base)
    const write = (view, projectId) => call('notebooks.navigation.save', { ...base, view, projectId })
    for (const method of ['notebooks.navigation.get', 'notebooks.navigation.save']) {
      assert.equal((await fetch(`${url}/${method}`, { headers: { cookie: signedSession } })).status, 405)
    }
    assert.equal((await read()).body.value, null)
    const create = async (workspace, goal) => {
      const evidence = (await call('records.evidence', { workspace, quote: goal, reason: '项目续做测试' })).body.value.evidenceRef
      const record = { schemaVersion: 2, kind: 'project', key: 'resume.home', scope: 'project',
        summary: '同名项目', evidenceRefs: [evidence], payload: { goal, status: 'active', next: [] } }
      const created = await call('items.create', { workspace, record })
      assert.equal(created.status, 200, JSON.stringify(created.body))
      const { itemId, revision } = created.body.value
      const reviewed = await call('records.review', { id: itemId, action: 'adopt', expectedRevision: revision, reason: '测试采纳' })
      assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body))
      return { id: itemId, revision: reviewed.body.value.revision, record, workspace }
    }
    const first = await create('D:/resume-project-a', '甲项目独立正文')
    const second = await create('D:/resume-project-b', '乙项目独立正文')
    assert.equal((await write('project', second.id.slice(0, -1))).body.value.saved, false)
    assert.equal((await write('project', second.id)).body.value.saved, true)
    const expected = { view: 'project', projectId: second.id }
    assert.deepEqual((await read()).body.value, expected)
    const fresh = createNotebookNavigation(() => engine, profileDirectory)
    assert.deepEqual(fresh.get(base), expected)
    const directory = join(sandbox, 'notebook-navigation')
    const checkpointFile = join(directory, readdirSync(directory)[0])
    assert.deepEqual(JSON.parse(readFileSync(checkpointFile, 'utf8')), expected)
    const unlock = lockSnapshot(checkpointFile)
    try {
      const conflict = await write('asset')
      assert.equal(conflict.status, 409)
      assert.equal(conflict.body.error.code, 'REVISION_CONFLICT')
      assert.deepEqual(JSON.parse(readFileSync(checkpointFile, 'utf8')), expected)
    } finally {
      unlock()
    }

    const otherProfile = createNotebookNavigation(() => engine, join(sandbox, 'profile-B'))
    assert.equal(otherProfile.get(base), null)
    assert.equal(otherProfile.save({ ...base, view: 'asset' }).saved, true)
    assert.deepEqual(fresh.get(base), expected)
    assert.deepEqual(otherProfile.get(base), { view: 'asset' })
    const differentPath = join(sandbox, 'different-store', 'store.json')
    const differentStore = createNotebookNavigation(() => ({
      status: () => ({ storage: { path: differentPath } }), getItem: engine.getItem,
    }), profileDirectory)
    assert.equal(differentStore.get({ storageIdentity: differentPath }), null)
    assert.equal(differentStore.save({ storageIdentity: differentPath, view: 'project', projectId: first.id }).saved, true)
    assert.deepEqual(fresh.get(base), expected)
    assert.equal((await call('notebooks.navigation.get', { storageIdentity: differentPath })).body.value, null)
    assert.equal((await call('notebooks.navigation.save', { storageIdentity: differentPath, view: 'asset' })).body.value.saved, false)

    const archive = await call('items.update', { id: second.id, patch: {
      workspace: second.workspace, expectedRevision: second.revision,
      record: { ...second.record, payload: { ...second.record.payload, status: 'archived' } },
    } })
    assert.equal(archive.status, 200, JSON.stringify(archive.body))
    const adoptArchive = await call('records.review', { id: second.id, action: 'adopt',
      expectedRevision: archive.body.value.revision, reason: '合成项目归档' })
    assert.equal(adoptArchive.status, 200, JSON.stringify(adoptArchive.body))
    assert.equal((await call('items.get', { id: second.id })).body.value.projectHome, false)
    assert.deepEqual((await read()).body.value, { view: 'project' })
    assert.equal((await write('project', first.id)).body.value.saved, true)
    const invisible = createNotebookNavigation(() => ({
      status: () => engine.status(), getItem: () => undefined,
    }), profileDirectory)
    assert.deepEqual(invisible.get(base), { view: 'project' })
    assert.deepEqual((await read()).body.value, { view: 'project' })
    const migrated = { id: 'migrated-project', type: 'note', status: 'active',
      migration: { category: 'project', kind: 'project', projectId: 'migrated-project-key', profile: 'default',
        placement: 'project', needsReview: false } }
    const companion = { ...migrated, id: 'migrated-companion', migration: { ...migrated.migration, detailOf: migrated.id } }
    const retainedPointer = { ...migrated, id: 'retained-pointer', type: 'memory',
      migration: { ...migrated.migration, retention: 'long-term' } }
    const old = createNotebookNavigation(() => ({
      status: () => engine.status(), getItem: (id) => [migrated, companion, retainedPointer].find((item) => item.id === id),
    }), profileDirectory)
    assert.equal(old.save({ ...base, view: 'project', projectId: companion.id }).saved, false)
    assert.equal(old.save({ ...base, view: 'project', projectId: retainedPointer.id }).saved, false)
    assert.equal(old.save({ ...base, view: 'project', projectId: migrated.id }).saved, true)
    assert.deepEqual(old.get(base), { view: 'project', projectId: migrated.id })
  })

  console.log(`\n${passed} 项通过`)
} finally {
  await new Promise((resolve) => server.close(resolve))
}

