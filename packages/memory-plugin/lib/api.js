/**
 * Host 侧 HTTP 接口：设置页（Client）通过 `fetch('/memory-plugin/api', {method:'POST'})`
 * 调用这里，与模型工具共用同一套引擎方法 —— 用户界面和 Agent 永远看到同一份数据。
 *
 * 为什么用 HTTP 而不是 Client↔Host 的私有 RPC：
 *   DSH 的客户端模块只能拿到 `fetch`，市场里所有带界面的插件（terse-mode、mcp-connector、
 *   dshmarket）都走这条路；桌面壳对 GET 的转发不可靠，所以读操作也用 POST。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

import {
  DEFAULT_SETTINGS,
  LAYERS,
  NOTEBOOKS,
  NOTEBOOK_VIEWS,
  SETTINGS_SCHEMA,
  SORT_CHOICES,
  applySettingsPatch,
  clone,
  normalizeSettings,
} from './settings.js'
import { message } from './store.js'
import { hostScope } from './read-scope.js'
import { RECORD_SCHEMA } from './records.js'
import { createNotebookNavigation, isNotebookProjectHome } from './notebook-navigation.js'

/**
 * 接口前缀。
 *
 * 末段带版本号是刻意的：路由一旦注册就只能在卸载时由注册方释放，而历史版本
 * 可能留下一条同路径的旧路由（插件重装时旧行未必被干净卸载）。路径带版本
 * 号后新代码总能注册到一条干净路由，不会被上一代的路由挡住。
 */
export const API_PATH = '/dsh-memory-plugin/api/v2'
/** 兼容早期文档与外部脚本的旧前缀；注册时尽力而为，被占用就跳过。 */
export const LEGACY_API_PATH = '/memory-plugin/api'
let panelStylesheet
export const API_METHODS = [
  'bootstrap',
  'ui.styles',
  'status',
  'items.list',
  'items.search',
  'items.get',
  'notes.index',
  'notes.visibility.save',
  'notes.context',
  'notebooks.navigation.get',
  'notebooks.navigation.save',
  'records.form',
  'records.evidence',
  'records.candidates',
  'records.review',
  'records.review.batch',
  'records.convert',
  'legacy.review.list',
  'items.create',
  'items.update',
  'items.delete',
  'items.bulk',
  'conflicts.resolve',
  'hooks.list',
  'capture.stats',
  'capture.tick',
  'settings.get',
  'settings.save',
  'settings.reset',
  'maintenance.run',
  'prompt.preview',
  'usage.stats',
  'consolidation.candidates',
  'consolidation.apply',
  'templates.list',
  'templates.save',
  'templates.delete',
  'templates.apply',
  'audit.list',
  'audit.stats',
  'audit.runs',
  'audit.decide',
  'diff',
  'pitfalls.list',
  'pitfalls.record',
  'pitfalls.update',
  'pitfalls.check',
  'data.export',
  'data.import',
  'data.import.preview',
  'data.import.confirm',
  'health',
  'diagnostics',
  'diagnostics.bundle',
  'search.stats',
  'indexes.rebuild',
  'backups.list',
  'backups.create',
  'backups.verify',
  'backups.restore',
  'graph.neighbors',
  'links.list',
  'links.create',
  'links.delete',
]

/**
 * 建立方法表。`engineOf()` 每次调用都返回"当前这一代"的引擎实例：
 * 路由可能比插件行活得更久（卸载不会自动撤销前缀路由），所以 handler 不能在
 * 注册时就把引擎锁死，否则重装后设置页读到的还是上一代的旧数据。
 *
 * `context.store` 是存储句柄（备份/健康检查用），`context.startedAt` 是插件启动时间。
 */
function createMethods(engineOf, context = {}) {
  const engine = () => engineOf()
  const store = context.store
  const navigation = createNotebookNavigation(engineOf, context.profileDirectory)
  const startedAt = context.startedAt ?? Date.now()
  const managementScope = (params) => hostScope({
    role: 'user',
    sessionId: 'memory-admin',
    workspace: params?.workspace,
    projectId: params?.projectId,
  }, engine().getSettings())

  const createError = (code, text) => {
    const error = new Error(text)
    error.code = code
    return error
  }
  const safeCall = (fn, fallback = null) => {
    try {
      return fn()
    } catch {
      return fallback
    }
  }

  const methods = {
    'ui.styles'() {
      // Desktop and web use the same authenticated POST transport. Load once, outside bootstrap.
      if (!panelStylesheet) {
        const css = readFileSync(new URL('../assets/endfield.css', import.meta.url), 'utf8')
        const font = readFileSync(new URL('../assets/saira-latin.woff', import.meta.url)).toString('base64')
        panelStylesheet = css.replace('url("saira-latin.woff")', () => 'url("data:font/woff;base64,' + font + '")')
      }
      return { css: panelStylesheet }
    },
    bootstrap() {
      const status = engine().status()
      const settings = engine().getSettings()
      return {
        ...status,
        settings,
        notebookViews: NOTEBOOK_VIEWS,
        schema: SETTINGS_SCHEMA,
        defaults: DEFAULT_SETTINGS,
        sortChoices: SORT_CHOICES,
        audit: engine().auditList(12),
        hook: {
          stats: engine().auditStats(),
          runs: engine().auditRuns({ limit: 20 }),
        },
        injection: engine().injectionStats(),
        promptTurns: engine().recentPromptTurns(),
        recoveryAvailable: engine().canRestore(),
        diagnostics: engine().diagnostics(),
        capture: engine().captureStats(),
        writeHooks: { service: 'memoryWriteHooks', ...engine().writeHooks.list() },
        usage: engine().usageStats({}),
        templates: engine().templates(),
        consolidation: {
          candidates: engine().consolidationCandidates(),
        },
      }
    },
    status() {
      return engine().status()
    },
    diagnostics() {
      return engine().diagnostics()
    },
    // 诊断包：把「现在到底什么状态」拼成一份可以直接交出去的 JSON。
    // 只读、不写库；凭据类字段一律打码，避免把 token 带进聊天窗口。
    async 'diagnostics.bundle'() {
      const backups = typeof store?.listBackups === 'function' ? await store.listBackups() : []
      let latest = null
      if (backups.length > 0) {
        try {
          // verifyBackup 是异步的：漏掉 await 会拿到一个 Promise，序列化后变成空对象。
          latest = await engine().verifyBackup()
        } catch (error) {
          latest = { ok: false, name: backups[0]?.name ?? '', integrity: message(error) }
        }
      }
      return {
        generatedAt: new Date().toISOString(),
        runtime: { node: process.version, platform: process.platform, arch: process.arch },
        status: engine().status(),
        settings: redactSecrets(engine().getSettings()),
        backups: { total: backups.length, latest },
        logs: logSummary(store),
        audit: engine().auditList(20),
        usage: engine().usageStats({}),
      }
    },
    'hooks.list'() {
      return engine().writeHooks.list()
    },
    'capture.stats'() {
      return engine().captureStats()
    },
    async 'capture.tick'() {
      return engine().tickCapture()
    },
    'items.list'(params) {
      return engine().listItems(params ?? {})
    },
    'items.search'(params) {
      return engine().searchItems(params ?? {})
    },
    async 'items.get'(params) {
      const item = await engine().getItemWithEvidence(String(params?.id ?? ''), undefined, {
        revision: params?.revision, hash: params?.hash, inputs: params?.inputs,
        historyRevision: params?.historyRevision, assetOffset: params?.assetOffset, expectedFingerprint: params?.expectedFingerprint,
      })
      if (item === undefined) throw notFound(params?.id)
      return { item, projectHome: isNotebookProjectHome(item) }
    },
    'notes.index'(params) {
      return engine().notesIndex(params ?? {})
    },
    'notes.visibility.save'(params) {
      const current = engine()
      const { id, visibility, expectedVersion, expectedVisibility, storageIdentity } = params ?? {}
      if (!storageIdentity || storageIdentity !== current.status().storage?.path) {
        throw createError('REVISION_CONFLICT', '记忆库已切换，请刷新列表后重试。')
      }
      // The authenticated manager changes policy, never the item's owner or profile.
      return current.setNoteVisibility({ id, visibility, expectedVersion, expectedVisibility })
    },
    'notebooks.navigation.get'(params) {
      return navigation.get(params)
    },
    'notebooks.navigation.save'(params) {
      return navigation.save(params)
    },
    'notes.context'(params) {
      return engine().memoryContextWithEvidence(() => managementScope(params), {
        query: params?.query,
        full: params?.full === true,
      })
    },
    'records.form'() {
      return RECORD_SCHEMA
    },
    'records.evidence'(params) {
      return engine().issueReviewEvidence({ quote: params?.quote, reason: params?.reason, context: managementScope(params) })
    },
    'records.candidates'(params) {
      return { items: engine().recordCandidates({ limit: params?.limit }) }
    },
    'records.review'(params) {
      const { id, ...input } = params ?? {}
      return engine().reviewRecord(String(id ?? ''), input, 'user')
    },
    'records.review.batch'(params) {
      return engine().reviewRecordsBatch(params ?? {}, 'user')
    },
    'records.convert'(params) {
      const { id, workspace, projectId, ...input } = params ?? {}
      return engine().convertLegacyRecord(String(id ?? ''), input, 'user', {
        context: managementScope({ workspace, projectId }),
      })
    },
    'legacy.review.list'(params) {
      return engine().legacyReview(params ?? {})
    },
    async 'items.create'(params) {
      if (params?.record !== undefined) {
        const { workspace, projectId, ...input } = params
        return engine().createItem(input, 'user', { context: managementScope({ workspace, projectId }) })
      }
      const item = await engine().createItem(params ?? {}, 'user')
      return { item }
    },
    async 'items.update'(params) {
      const id = String(params?.id ?? '')
      const patch = params?.patch ?? params ?? {}
      if (patch.record !== undefined) {
        const { workspace, projectId, id: _id, ...input } = patch
        return engine().updateItem(id, input, 'user', { context: managementScope({ workspace, projectId }) })
      }
      const item = await engine().updateItem(id, patch, 'user')
      return { item }
    },
    'items.delete'(params) {
      return engine().deleteItems(params?.ids ?? params?.id ?? [], 'user')
    },
    'items.bulk'(params) {
      return engine().bulkAction(params?.ids ?? [], String(params?.action ?? ''), 'user')
    },
    async 'conflicts.resolve'(params) {
      return engine().resolveConflict(params ?? {}, 'user')
    },
    'settings.get'() {
      return { settings: engine().getSettings(), schema: SETTINGS_SCHEMA }
    },
    async 'settings.save'(params) {
      const patch = params?.patch ?? {}
      const next = applySettingsPatch(engine().getSettings(), patch)
      const settings = await engine().replaceSettings(next)
      return { settings, stats: engine().stats() }
    },
    async 'settings.reset'(params) {
      const settings = await engine().replaceSettings(normalizeSettings(params?.keepStorage === true
        ? { storage: engine().getSettings().storage }
        : {}))
      return { settings }
    },
    'maintenance.run'(params) {
      return engine().runMaintenance(params ?? {})
    },
    'prompt.preview'() {
      return { ...engine().injectionStats(), enabled: engine().getSettings().prompt.inject }
    },
    'usage.stats'(params) {
      return engine().usageStats(params ?? {})
    },
    'consolidation.candidates'(params) {
      return {
        candidates: engine().consolidationCandidates(params ?? {}),
        settings: engine().getSettings().consolidation,
      }
    },
    async 'consolidation.apply'(params) {
      const id = String(params?.id ?? '')
      const decision = String(params?.decision ?? '')
      if (id === '') throw createError('INVALID_ARGUMENT', '缺少 id')
      return engine().applyConsolidation(id, decision, {
        targetLayer: params?.targetLayer,
        note: params?.note,
      }, String(params?.actor ?? 'user'))
    },
    'templates.list'() {
      return engine().templates()
    },
    async 'templates.save'(params) {
      return engine().saveTemplate(params ?? {}, 'user')
    },
    async 'templates.delete'(params) {
      const id = String(params?.id ?? '')
      if (id === '') throw createError('INVALID_ARGUMENT', '缺少模板 id')
      return engine().deleteTemplate(id, 'user')
    },
    async 'templates.apply'(params) {
      const id = String(params?.id ?? '')
      if (id === '') throw createError('INVALID_ARGUMENT', '缺少模板 id')
      return engine().applyTemplate(id, 'user')
    },
    'audit.list'(params) {
      return { audit: engine().auditList(params?.limit ?? 50) }
    },
    'audit.stats'() {
      return engine().auditStats()
    },
    'audit.runs'(params) {
      return { runs: engine().auditRuns(params ?? {}) }
    },
    async 'audit.decide'(params) {
      const id = String(params?.id ?? '')
      if (id === '') throw createError('INVALID_ARGUMENT', '缺少审计记录 id')
      return engine().decideAuditRun(id, String(params?.decision ?? ''), String(params?.note ?? ''), String(params?.actor ?? 'user'))
    },
    async diff(params) {
      return engine().diff(params ?? {})
    },
    async 'pitfalls.list'(params) {
      return engine().searchPitfalls(params ?? {})
    },
    async 'pitfalls.record'(params) {
      return engine().recordPitfall(params ?? {}, 'user')
    },
    async 'pitfalls.update'(params) {
      const { id, ...input } = params ?? {}
      return engine().updatePitfall(String(id ?? ''), input, 'user')
    },
    async 'pitfalls.check'(params) {
      return engine().checkPitfalls(params ?? {})
    },
    'data.export'() {
      return { export: engine().exportData() }
    },
    async health() {
      const status = engine().status()
      const storage = status.storage ?? {}
      // 远程（Go）实现是 Promise，Node SQLite 回退层是同步返回；两种都接住。
      let db = null
      try {
        db = typeof store?.verify === 'function' ? await store.verify() : null
      } catch {
        db = null
      }
      let storageStats = null
      try {
        storageStats = typeof store?.stats === 'function' ? await store.stats() : null
      } catch {
        storageStats = null
      }
      // Go 服务的 info() 是同步的，表行数在异步 stats() 里；把它补进 storage.tables，
      // 设置页的存储卡片两种引擎都能显示同样的表结构。
      const tables = storage.tables ?? (storageStats
        ? {
            memories: storageStats.memories ?? 0,
            events: storageStats.events ?? 0,
            assets: storageStats.assets ?? 0,
            relationships: storageStats.relationships ?? 0,
            changelog: storageStats.changelog ?? 0,
            vectors: storageStats.vectors ?? 0,
          }
        : null)
      return {
        ok: status.enabled !== false,
        pluginVersion: status.pluginVersion,
        storage: { engine: storage.engine ?? 'json', path: storage.path, bytes: storage.bytes ?? 0, fts: storage.fts === true, vectors: storage.vectors === true, recoveredFrom: storage.recoveredFrom ?? null, service: storage.service ?? null, tables, stats: storageStats },
        database: db,
        native: status.native ?? { available: false },
        search: status.search ?? {},
        stats: status.stats ?? {},
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      }
    },
    'search.stats'() {
      return { search: engine().searchStats(), native: engine().status().native }
    },
    'indexes.rebuild'() {
      return engine().rebuildIndexes()
    },
    async 'backups.list'() {
      const list = typeof store?.listBackups === 'function' ? await store.listBackups() : []
      return { backups: list }
    },
    async 'backups.create'(params) {
      if (typeof store?.backup !== 'function') throw createError('UNSUPPORTED', '当前存储引擎不支持备份')
      const receipt = await store.backup(params?.tag ?? 'manual')
      return { ...receipt, name: receipt.name || basename(receipt.path) }
    },
    async 'backups.verify'(params) {
      const name = typeof params?.name === 'string' && params.name !== '' ? params.name : undefined
      return engine().previewRestore(name)
    },
    async 'backups.restore'(params) {
      if (typeof store?.restore !== 'function') throw createError('UNSUPPORTED', '当前存储引擎不支持恢复')
      return engine().restoreBackup(params?.name, params?.expected)
    },
    'graph.neighbors'(params) {
      const id = String(params?.id ?? '')
      const depth = Math.max(1, Math.min(3, Number(params?.depth ?? 2) || 2))
      const minWeight = Math.max(0, Math.min(1, Number(params?.minWeight ?? 0.5) || 0.5))
      const seen = new Set([id])
      const out = []
      let frontier = [{ id, depth: 0, relevance: 1 }]
      for (let level = 0; level < depth; level += 1) {
        const next = []
        for (const node of frontier) {
          for (const neighbor of engine().graphNeighbors(node.id, { minWeight })) {
            if (seen.has(neighbor.id)) continue
            seen.add(neighbor.id)
            const relevance = node.relevance * neighbor.weight
            out.push({ ...neighbor, depth: level + 1, relevance })
            next.push({ id: neighbor.id, depth: level + 1, relevance })
          }
        }
        frontier = next
        if (frontier.length === 0) break
      }
      return { id, neighbors: out }
    },
    // 关联条目：列表走存储层（Go/SQLite 都支持），写入只在 manual 边上动。
    async 'links.list'(params) {
      const id = String(params?.id ?? '')
      if (id === '') throw createError('INVALID_ARGUMENT', '缺少条目 id')
      const links = await engine().itemLinks(id, {
        minWeight: params?.minWeight,
        limit: params?.limit,
      })
      return { id, links }
    },
    async 'links.create'(params) {
      const link = await engine().linkItems({
        sourceId: String(params?.sourceId ?? ''),
        targetId: String(params?.targetId ?? ''),
        weight: params?.weight,
      }, 'user')
      return { link }
    },
    async 'links.delete'(params) {
      return engine().unlinkItems({
        sourceId: String(params?.sourceId ?? ''),
        targetId: String(params?.targetId ?? ''),
      }, 'user')
    },
    'data.import.preview'(params) {
      return engine().importData(params?.data ?? {}, params?.mode === 'replace' ? 'replace' : 'merge',
        { preview: true, includeSettings: params?.includeSettings, copyConflicts: params?.copyConflicts })
    },
    'data.import.confirm'(params) {
      if (!params?.token) throw createError('PREVIEW_REQUIRED', '请先预览导入。')
      return engine().importData(params?.data ?? {}, params?.mode === 'replace' ? 'replace' : 'merge',
        { token: params.token, includeSettings: params?.includeSettings, copyConflicts: params?.copyConflicts })
    },
    async 'data.import'(params) {
      const result = await engine().importData(params?.data ?? params ?? {}, params?.mode === 'replace' ? 'replace' : 'merge',
        { preview: params?.preview === true, token: params?.token, includeSettings: params?.includeSettings, copyConflicts: params?.copyConflicts })
      return { ...result, stats: engine().stats() }
    },
  }
  return methods
}

function notFound(id) {
  const error = new Error(`找不到条目 ${id}`)
  error.code = 'NOT_FOUND'
  return error
}

// DSH 0.3 supplies a live, authenticated Peer to a required WebRoute.
// Only 0.2 has requestRejection. A denial on the new route is final.
export function authorizeMemoryRequest(connection, request, peer) {
  if (request.aborted || request.socket?.destroyed) return 401
  if (typeof connection?.admit === 'function') {
    // 0.3 passes its admitted Peer to the route. 0.2.2 exposes the same
    // admission result on the connection, with a two-argument route handler.
    const result = peer === undefined ? connection.admit(request) : { peer }
    if (result?.rejection !== undefined) return result.rejection === 403 ? 403 : 401
    if (result?.peer?.signal?.aborted !== false) return 401
    return result.peer.principal?.kind === 'owner' ? undefined : 403
  }
  return typeof connection?.requestRejection === 'function' ? connection.requestRejection(request) : 401
}

/**
 * 把路由挂到 Host 的 webServer 上，返回释放器。
 *
 * `options.path` 允许测试或兼容路由挂到别的前缀上；缺省用 `API_PATH`。
 */
export function mountApi(webServer, engineAccessor, log, options = {}) {
  // 既接受引擎实例（测试里直接传），也接受取值函数（运行时用来跨代取到最新引擎）。
  const engineOf = typeof engineAccessor === 'function' ? engineAccessor : () => engineAccessor
  const methods = createMethods(engineOf, { store: options.store, startedAt: options.startedAt,
    profileDirectory: options.profileDirectory })
  const basePath = typeof options.path === 'string' && options.path !== '' ? options.path : API_PATH
  return webServer.register({
    kind: 'prefix',
    path: basePath,
    auth: 'required',
    handler: (req, res, peer) => {
      const authorize = (request) => options.authorize ? options.authorize(request, peer) : 401
      return handleRequest(req, res, methods, log, basePath, authorize, options.updates).catch((error) => {
        log('warn', `接口异常：${message(error)}`)
        sendJson(res, 500, { ok: false, error: { code: 'internal', message: message(error) } })
      })
    },
  })
}

async function handleRequest(req, res, methods, log, basePath, authorize, updates) {
  if (!isTrustedRequest(req)) {
    sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: '请求来源不受信任' } })
    return
  }
  const rejection = typeof authorize === 'function' ? await authorize(req) : 401
  if (rejection !== undefined) {
    const status = rejection === 403 ? 403 : 401
    sendJson(res, status, { ok: false, error: {
      code: status === 403 ? 'forbidden' : 'authentication_required',
      message: status === 403 ? '请求来源不受信任' : '请通过已登录的 DSH 界面打开记忆管理。',
    } })
    return
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const tail = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length).replace(/^\/+/, '') : ''
  let body = {}
  if (req.method === 'POST') {
    body = await readJsonBody(req)
    // The host can revoke the caller while a POST body is still in flight.
    const denied = await authorize(req)
    if (denied !== undefined) {
      return sendJson(res, denied === 403 ? 403 : 401, { ok: false, error: { code: 'authorization_lost', message: '会话权限已变化，请重新打开记忆管理。' } })
    }
  } else if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET, POST' })
    res.end()
    return
  }
  const method = typeof body.method === 'string' && body.method !== '' ? body.method : tail
  if (method === '') {
    sendJson(res, 200, { ok: true, value: { ok: true, methods: API_METHODS } })
    return
  }
  if (method === 'plugin.update') {
    // Only the authenticated local Desktop settings panel can schedule an install.
    // Do not route this through tools, compatibility paths or the generic methods table.
    if (basePath !== API_PATH || req.url !== API_PATH || req.method !== 'POST' || body.method !== method
      || req.headers['x-dsh-memory-update'] !== '1' || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')
      || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(req.headers.host)
      || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)
      || req.headers.forwarded || req.headers['x-forwarded-for'] || req.aborted
      || Object.keys(body).some(k => k !== 'method' && k !== 'params')) {
      return sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: '请在本机 DSH 的记忆设置中操作。' } })
    }
    try {
      const service = updates?.()
      if (!service || await authorize(req) !== undefined || req.aborted || updates() !== service) throw Error('unavailable')
      return sendJson(res, 200, { ok: true, value: service.action(body.params) })
    } catch {
      return sendJson(res, 409, { ok: false, error: { code: 'update_unavailable', message: '更新操作未完成，请刷新后核对当前状态。' } })
    }
  }
  const handler = methods[method]
  if (!Object.hasOwn(methods, method) || handler === undefined) {
    sendJson(res, 404, { ok: false, error: { code: 'unknown_method', message: `未知接口 ${method}` } })
    return
  }
  if ((method === 'notebooks.navigation.get'
    || /\.(?:create|update|delete|save|reset|run|apply|decide|restore|rebuild|review(?:\.batch)?|convert|resolve|record|import|confirm|tick|bulk|evidence)$/.test(method))
    && req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'POST required' } })
    return
  }
  try {
    const value = await handler(body.params ?? body)
    sendJson(res, 200, { ok: true, value })
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'bad_request'
    const status = code === 'NOT_FOUND' ? 404
      : ['DISABLED', 'REVISION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(code) ? 409
        : code === 'WRITE_FORBIDDEN' ? 403 : 400
    if (status >= 500) log('warn', `接口 ${method} 失败：${message(error)}`)
    sendJson(res, status, { ok: false, error: {
      code, message: message(error),
      ...(typeof error?.path === 'string' && { path: error.path, retryable: error.retryable === true }),
    } })
  }
}

// ------------------------------------------------------------------ 兼容层 --

/** 只看回环或已声明的可信来源，挡掉跨站请求。 */
export function isTrustedRequest(req) {
  const hostHeader = req.headers?.host
  if (typeof hostHeader !== 'string' || hostHeader === '') return false
  let host
  try {
    host = new URL(`http://${hostHeader}`)
  } catch {
    return false
  }
  const hostname = host.hostname.replace(/^\[|\]$/g, '')
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  const trusted = getTrustedHosts()
  const allowed = loopback || trusted.some((entry) => entry === hostname || entry === hostHeader || entry === host.host)
  if (!allowed) return false
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers?.origin
  if (typeof origin === 'string' && origin !== '') {
    try {
      const parsed = new URL(origin)
      if (parsed.host !== hostHeader) return false
    } catch {
      return false
    }
  }
  return true
}

let trustedHostsCache = []
export function setTrustedHosts(hosts) {
  trustedHostsCache = Array.isArray(hosts) ? hosts.filter((entry) => typeof entry === 'string') : []
}

function getTrustedHosts() {
  return trustedHostsCache
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) throw new Error('请求体超过 2MB')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

export function sendJson(res, status, payload) {
  const text = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(text))
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

/** 日志文件概览：几份、最新一份是什么、多大。只看目录，不读内容。 */
function logSummary(store) {
  const dir = join(store?.dir ?? '', 'logs')
  try {
    const files = readdirSync(dir).filter((name) => /^memory-.*\.jsonl$/.test(name)).sort()
    const latest = files.at(-1)
    const bytes = latest === undefined ? 0 : statSync(join(dir, latest)).size
    return { dir, total: files.length, latest: latest ?? null, latestBytes: bytes }
  } catch {
    return { dir, total: 0, latest: null, latestBytes: 0 }
  }
}

/** 递归给凭据类字段打码：诊断包常被贴进聊天窗口，token 不能跟着走。 */
function redactSecrets(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((entry) => redactSecrets(entry, depth + 1))
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    out[key] = /token|secret|password|apikey|api_key|credential/i.test(key)
      ? '***'
      : redactSecrets(entry, depth + 1)
  }
  return out
}

export { LAYERS, NOTEBOOKS, clone }







