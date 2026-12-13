/**
 * 模型可调用的记忆工具。
 *
 * 这些工具和设置页调用的是同一个引擎实例（lib/engine.js），所以"用户在界面里看到的"
 * 和"模型读到的"永远是同一份数据。
 */
import { TOOL_NAMES } from './engine.js'
import { toolSurface } from './progressive-tools.js'
import { CAPTURE_TRIGGERS, captureLabel } from './capture.js'
import { LAYERS, STORED_NOTEBOOK_IDS } from './settings.js'
import { message } from './store.js'
import { RECORD_SCHEMA, recordError, recordErrorResult } from './records.js'
import { hostScope } from './read-scope.js'

const LAYER_ENUM = LAYERS.map((layer) => layer.id)
const WRITABLE_LAYER_ENUM = LAYERS.filter((layer) => layer.immutable !== true).map((layer) => layer.id)
const RECORD_INPUT = {
  type: 'object',
  description: 'Structured writes only. Omit this field entirely for ordinary content writes. Use only evidenceRefs issued by this host. Never invent IDs or use a quote as an ID.',
  required: RECORD_SCHEMA.required,
  properties: {
    schemaVersion: { type: 'number', enum: [2] },
    kind: RECORD_SCHEMA.properties.kind,
    key: { type: 'string' },
    summary: { type: 'string' },
    scope: RECORD_SCHEMA.properties.scope,
    evidenceRefs: { type: 'array', items: { type: 'string' } },
    payload: {
      type: 'object',
      description: 'rule: when/action/verify. preference: when/value. fact: subject/attribute/value. decision: context/choice/rationale. todo: action/doneWhen. project: goal/status/next. process: parentKey/result/next. skill: triggers/excludes/prerequisites/steps/checks/assetKeys (stable asset keys). asset: locatorKind/locator/usage/inputs/check. Save a portable script as inline_script with filename in locator and complete sourceText. For repo_path use a project-relative file and versionHint=sha256:<hex>. persona: name/observations/optional context. event: event/observation/optional opinion, opinionBy and occurredAt. pitfall: problem/solution/optional cause and prevention.',
      additionalProperties: true,
    },
  },
  additionalProperties: false,
}
const MUTATION_ID = { type: 'string', description: 'When the host has no stable call ID, reuse the same key to retry the same request.' }
const recordReceiptProperties = {
  outcome: { type: 'string' }, state: { type: 'string' },
  itemId: { oneOf: [{ type: 'string' }, { type: 'null' }] },
  revision: { oneOf: [{ type: 'number' }, { type: 'null' }] },
  mutationId: { type: 'string' },
  errors: { type: 'array', items: { type: 'object', additionalProperties: true } },
}

function renderRecordReceipt(value) {
  if (value.errors?.length) return text(value.errors.map((error) => `${error.code} ${error.path} ${error.message}`).join('\n'))
  return text(`${value.outcome} · ${value.itemId} · 修订 ${value.revision}`)
}

function mutationContext(engine, exec) {
  const scope = hostScope(exec, engine.getSettings())
  if (scope.role === 'subagent' || scope.role === 'managed' || exec?.writeAuthorized === false || exec?.authorized === false
    || (engine.getSettings().enhancement?.mode === 'scoped' && scope.writeAuthorized !== true)) {
    throw recordError('WRITE_FORBIDDEN', '', '当前宿主上下文只有只读记忆权限')
  }
  return scope
}

async function recordReceipt(operation) {
  try {
    return await operation()
  } catch (error) {
    return recordErrorResult(error)
  }
}

const itemSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    type: { type: 'string', enum: ['memory', 'note'] },
    layer: { type: 'string', enum: LAYER_ENUM },
    layerName: { type: 'string' },
    // 输出 schema 只接受单值 type（JsonSchemaNode），可空字段用 oneOf 表达。
    notebook: { oneOf: [{ type: 'string', enum: STORED_NOTEBOOK_IDS }, { type: 'null' }] },
    title: { type: 'string' },
    content: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: { type: 'string' } },
    importance: { type: 'number' },
    status: { type: 'string' },
    pinned: { type: 'boolean' },
    expiresAt: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    key: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    source: { type: 'object', additionalProperties: true },
    supersedes: { type: 'array', items: { type: 'string' } },
    supersededBy: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    updatedAt: { type: 'string' },
    accessCount: { type: 'number' },
    score: { type: 'number' },
    record: { type: 'object', additionalProperties: true },
    migration: { type: 'object', additionalProperties: true },
    pitfall: { type: 'object', additionalProperties: true },
    pitfallStructured: { type: 'boolean' },
    historical: { type: 'object', additionalProperties: true },
    evidence: { type: 'object', additionalProperties: true },
    asset: { type: 'object', additionalProperties: true },
  },
  required: ['id', 'title', 'layer'],
}

const writeOutput = {
  schema: {
    type: 'object',
    properties: {
      item: itemSchema,
      duplicateOf: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      saved: { type: 'boolean' },
      droppedRefs: { type: 'array', items: { type: 'string' } },
      ...recordReceiptProperties,
    },
    required: ['saved'],
  },
  render(args, value) {
    if (value?.outcome) return renderRecordReceipt(value)
    const item = value?.item
    if (item === undefined) return text(`没有保存任何内容：${String(args?.content ?? '').slice(0, 80)}`)
    const tags = item.tags.length > 0 ? `，标签 ${item.tags.join('/')}` : ''
    const dropped = Array.isArray(value?.droppedRefs) ? value.droppedRefs : []
    return text(`已保存到 ${item.layer}（${item.layerName}）：${item.title}（重要度 ${item.importance}${tags}）`
      + (value?.duplicateOf ? `\n注意：与已有记忆 ${value.duplicateOf} 高度相似，可能重复。` : '')
      + (dropped.length > 0
        ? `\n注意：${dropped.length} 个引用没有对上（${dropped.join('、')}）。请核对当前可访问条目的完整 ID 后再补。`
        : '')
      + `\nid: ${item.id}`)
  },
}

const searchOutput = {
  schema: {
    type: 'object',
    properties: {
      total: { type: 'number' },
      items: { type: 'array', items: itemSchema },
    },
    required: ['total', 'items'],
  },
  render(args, value) {
    const items = value?.items ?? []
    if (items.length === 0) return text(`没有找到与「${String(args?.query ?? '')}」相关的记忆。`)
    const lines = items.map((item, index) => {
      const score = typeof item.score === 'number' ? ` 得分 ${item.score}` : ''
      return `${index + 1}. [${item.layer}·${item.layerName}·重要度${item.importance}] ${item.title}${score}\n   ${clip(item.content, 200)}\n   id: ${item.id}`
    })
    return text(`命中 ${value?.total ?? items.length} 条，显示前 ${items.length} 条：\n${lines.join('\n')}`)
  },
}

const notesOutput = {
  schema: {
    type: 'object',
    properties: {
      total: { type: 'number' },
      items: { type: 'array', items: { type: 'object', additionalProperties: true } },
      groups: { type: 'array', items: { type: 'object', additionalProperties: true } },
      totalNotes: { type: 'number' },
    },
    required: ['total', 'items'],
  },
  render(args, value) {
    const items = value?.items ?? []
    const offset = Math.max(0, Math.trunc(Number(args?.offset) || 0))
    if (items.length === 0) {
      if (offset > 0 && value?.total > 0)
        return text(`当前会话可见范围内命中 ${value.total} 条；从偏移 ${offset} 开始没有更多条目。`)
      const notebook = String(args?.notebook ?? '')
      return text(notebook === ''
        ? '当前会话可见范围内没有匹配的条目。'
        : `记事本 ${notebook} 在当前会话可见范围内没有匹配的条目。`)
    }
    const groups = (value?.groups ?? [])
      .map((group) => `${group.name ?? group.id}（${group.count} 条）`)
      .join('，')
    const lines = items.map((item, index) => {
      const mark = item.referenced === true ? '★ ' : ''
      const version = item.revision == null ? '' : ` · r${item.revision} · ${item.hash}`
      const triggers = item.triggers?.length ? `\n   适用：${item.triggers.join('、')}；排除：${item.excludes.join('、') || '—'}` : ''
      const owner = item.ownerKind === 'general' ? '通用' : item.ownerProjectId ?? '未确认'
      return `${offset + index + 1}. ${mark}${item.title}\n   ${clip(item.summary, 120)}\n   id: ${item.id} · ${item.kind ?? item.notebookName ?? item.notebook}${version} · 归属：${owner} · 有效范围：${item.effectiveVisibility ?? '未确认'}${triggers}`
    })
    return text([
      `当前会话可见笔记 ${value?.totalNotes ?? 0} 条（不是管理面板的全库总数）；分类：${groups === '' ? '（无）' : groups}`,
      `当前范围命中 ${value?.total ?? items.length} 条，显示第 ${offset + 1}–${offset + items.length} 条：`,
      ...lines,
      '',
      '★ 是被索引条目引用的细节。此清单提供条目 ID，供可用的全文读取能力使用。',
    ].join('\n'))
  },
}

const getOutput = {
  schema: {
    type: 'object',
    properties: { item: itemSchema },
    required: ['item'],
  },
  render(args, value) {
    const item = value?.item
    if (item === undefined) return text(`找不到条目 ${String(args?.id ?? '')}`)
    return text([
      `# ${item.title}`,
      `分层：${item.layer}（${item.layerName}）  类型：${item.type}  重要度：${item.importance}  状态：${item.status}`,
      `标签：${item.tags.length > 0 ? item.tags.join('、') : '（无）'}`,
      Array.isArray(item.questions) && item.questions.length > 0 ? `能回答：${item.questions.join(' / ')}` : '',
      item.key !== null && item.key !== undefined ? `实体键：${item.key}` : '',
      item.source?.quote ? `${item.record ? '历史存证摘录' : '来源原话'}：${clip(item.source.quote, 300)}` : '',
      item.supersededBy ? `已被 ${item.supersededBy} 取代` : '',
      `创建：${item.createdAt}  更新：${item.updatedAt}  访问：${item.accessCount} 次`,
      item.expiresAt !== null ? `到期：${item.expiresAt}` : '',
      item.record ? `版本：r${item.record.revision} · ${item.record.hash}` : '',
      item.record?.authority === 'observation' ? '记录性质：有来源的描述与观点。' : '',
      item.record?.parentItemId ? `父项目：${item.record.parentItemId}` : '',
      item.evidence ? `证据：${JSON.stringify(item.evidence)}` : '',
      item.asset ? `资产核验：${JSON.stringify(item.asset)}` : '',
      item.historical ? `历史修订：${JSON.stringify(item.historical)}` : '',
      '',
      item.content,
    ].filter((line) => line !== '').join('\n'))
  },
}

const updateOutput = {
  schema: {
    type: 'object',
    properties: {
      item: itemSchema,
      droppedRefs: { type: 'array', items: { type: 'string' } },
      ...recordReceiptProperties,
    },
  },
  render(args, value) {
    if (value?.outcome) return renderRecordReceipt(value)
    const item = value?.item
    if (item === undefined) return text(`没有更新任何内容（${String(args?.id ?? '')}）`)
    const dropped = Array.isArray(value?.droppedRefs) ? value.droppedRefs : []
    return text(`已更新 ${item.id}：${item.title}（重要度 ${item.importance}，状态 ${item.status}）`
      + (dropped.length > 0
        ? `\n注意：${dropped.length} 个引用没有对上（${dropped.join('、')}）。请核对当前可访问条目的完整 ID 后再补。`
        : ''))
  },
}

const deleteOutput = {
  schema: {
    type: 'object',
    properties: {
      deleted: { type: 'number' },
      ids: { type: 'array', items: { type: 'string' } },
    },
    required: ['deleted'],
  },
  render(args, value) {
    return text(`已删除 ${value?.deleted ?? 0} 条记忆。`)
  },
}

const statsOutput = {
  schema: {
    type: 'object',
    properties: {
      total: { type: 'number' },
      memories: { type: 'number' },
      notes: { type: 'number' },
      byLayer: { type: 'object', additionalProperties: true },
      byStatus: { type: 'object', additionalProperties: true },
      averageImportance: { type: 'number' },
      writes: { type: 'number' },
      searches: { type: 'number' },
    },
    required: ['total'],
  },
  render(args, value) {
    const layers = Object.entries(value?.byLayer ?? {})
      .filter(([, count]) => count > 0)
      .map(([layer, count]) => `${layer} ${count}`)
      .join('，')
    return text([
      `共 ${value?.total ?? 0} 条（记忆 ${value?.memories ?? 0} / 记事 ${value?.notes ?? 0}）`,
      `分层分布：${layers === '' ? '空' : layers}`,
      `平均重要度 ${value?.averageImportance ?? 0}，累计写入 ${value?.writes ?? 0} 次，检索 ${value?.searches ?? 0} 次`,
    ].join('\n'))
  },
}

const usageOutput = {
  schema: {
    type: 'object',
    properties: {
      calls: { type: 'number' },
      queryTokens: { type: 'number' },
      resultTokens: { type: 'number' },
      totalTokens: { type: 'number' },
      allTime: { type: 'object', additionalProperties: true },
      byTool: { type: 'object', additionalProperties: true },
      byType: { type: 'object', additionalProperties: true },
      recent: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
    required: ['calls', 'totalTokens'],
  },
  render(args, value) {
    const type = value?.filters?.type ?? '全部'
    return text([
      `智能体查询记事本/记忆的 token 用量（${type}）`,
      `调用 ${value?.calls ?? 0} 次：查询 ${value?.queryTokens ?? 0} + 结果 ${value?.resultTokens ?? 0} = ${value?.totalTokens ?? 0} token`,
      `累计：${value?.allTime?.calls ?? 0} 次，${(value?.allTime?.queryTokens ?? 0) + (value?.allTime?.resultTokens ?? 0)} token`,
      value?.recent?.length > 0
        ? `最近一次：${value.recent[0].tool} / ${value.recent[0].type} / ${value.recent[0].totalTokens ?? (value.recent[0].queryTokens + value.recent[0].resultTokens)} token`
        : '还没有带过滤条件的用量记录。',
    ].join('\n'))
  },
}

const consolidateOutput = {
  schema: {
    type: 'object',
    properties: {
      candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
      decision: { type: 'string' },
      item: itemSchema,
      record: { type: 'object', additionalProperties: true },
    },
    required: [],
  },
  render(args, value) {
    if (Array.isArray(value?.candidates)) {
      if (value.candidates.length === 0) return text('当前没有达到阈值的固化候选。')
      return text(`固化候选 ${value.candidates.length} 条（需智能体审计后 approve/reject）：\n`
        + value.candidates.map((candidate, index) => `${index + 1}. ${candidate.id} [${candidate.layer}] ${candidate.title}`
          + `，信号 ${candidate.signals} 次（写入 ${candidate.breakdown?.create ?? 0}/更新 ${candidate.breakdown?.update ?? 0}/命中 ${candidate.breakdown?.hit ?? 0}）`
          + ` → 建议 ${candidate.suggestedLayer}（永久，不再过期）`).join('\n'))
    }
    if (value?.decision === 'approve') {
      return text(`已固化 ${value.item?.id}：${value.record?.fromLayer} → ${value.record?.toLayer}（不可变、永久），已写入审计。`)
    }
    if (value?.decision === 'reject') {
      return text(`已记录拒绝固化 ${value.item?.id}；出现新的强化信号后会重新进入候选。`)
    }
    return text('固化操作完成。')
  },
}

const pitfallOutput = {
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      item: { oneOf: [itemSchema, { type: 'null' }] },
      items: { type: 'array', items: itemSchema },
      total: { type: 'number' },
      found: { type: 'boolean' },
      query: { type: 'string' },
      advice: { type: 'string' },
    },
    required: [],
  },
  render(args, value) {
    const action = String(args?.action ?? 'search')
    if (action === 'record' || action === 'update') {
      const item = value?.item
      return text(item === undefined || item === null
        ? '踩坑笔记未保存。'
        : `已${action === 'record' ? '记录' : '更新'}踩坑「${item.title}」，id: ${item.id}。`)
    }
    if (action === 'check') {
      const items = value?.items ?? []
      if (value?.found !== true) return text(`没有找到相关历史踩坑。\n${value?.advice ?? ''}`.trim())
      return text(`找到 ${items.length} 条相关踩坑，先复用已有解决办法：\n`
        + items.map((item, index) => `${index + 1}. ${item.title}\n   现象：${clip(item.pitfall?.problem || item.content, 160)}\n   解决：${clip(item.pitfall?.solution || '（见正文）', 220)}\n   id: ${item.id}`).join('\n'))
    }
    const items = value?.items ?? []
    if (items.length === 0) return text(`没有找到与「${String(args?.query ?? '')}」相关的踩坑笔记。`)
    return text(`踩坑笔记 ${value?.total ?? items.length} 条，显示 ${items.length} 条：\n`
      + items.map((item, index) => `${index + 1}. ${item.title} [${item.layer}]\n   现象：${clip(item.pitfall?.problem || item.content, 140)}\n   解决：${clip(item.pitfall?.solution || '（见正文）', 180)}\n   id: ${item.id}`).join('\n'))
  },
}

const linkOutput = {
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      id: { type: 'string' },
      count: { type: 'number' },
      links: { type: 'array', items: { type: 'object', additionalProperties: true } },
      link: { oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] },
      removed: { type: 'number' },
    },
    required: ['action'],
  },
  render(args, value) {
    const action = String(value?.action ?? args?.action ?? 'list')
    if (action === 'link') {
      const link = value?.link
      if (link === undefined || link === null) return text('关联未建立。')
      return text(`已建立人工关联：${String(value?.id ?? '')} ↔ ${String(link.id ?? '')}`
        + `（权重 ${Number(link.weight ?? 1).toFixed(2)}）`)
    }
    if (action === 'unlink') return text(`已解除关联 ${value?.removed ?? 0} 条。`)
    const links = value?.links ?? []
    if (links.length === 0) return text(`条目 ${String(value?.id ?? '')} 还没有关联条目。`)
    return text(`条目 ${String(value?.id ?? '')} 有 ${links.length} 条关联：\n`
      + links.map((link, index) => {
        const title = typeof link.title === 'string' && link.title !== '' ? link.title : String(link.id ?? '')
        return `${index + 1}. ${title}（${String(link.edgeType ?? 'manual')} · ${Number(link.weight ?? 1).toFixed(2)}）\n   id: ${String(link.id ?? '')}`
      }).join('\n'))
  },
}

const diffOutput = {
  schema: {
    type: 'object',
    properties: {
      range: { type: 'object', additionalProperties: true },
      filters: { type: 'object', additionalProperties: true },
      total: { type: 'number' },
      offset: { type: 'number' },
      limit: { type: 'number' },
      counts: { type: 'object', additionalProperties: true },
      changes: { type: 'array', items: { type: 'object', additionalProperties: true } },
      retention: { type: 'object', additionalProperties: true },
    },
    required: ['total', 'changes'],
  },
  render(args, value) {
    const changes = value?.changes ?? []
    const range = value?.range ?? {}
    if (changes.length === 0) {
      return text(`时间范围 ${range.since ?? '?'} → ${range.until ?? '?'} 内没有变更记录。`)
    }
    return text(`时间范围 ${range.since ?? '?'} → ${range.until ?? '?'}：共 ${value?.total ?? changes.length} 条变更`
      + `（显示 ${changes.length} 条，保留 ${value?.retention?.kept ?? '?'}/${value?.retention?.limit ?? '?'} 条）：\n`
      + changes.map((change, index) => {
        const where = change.layer !== '' ? `${change.layer}${change.notebook ? `·${change.notebook}` : ''}` : change.notebook ?? ''
        return `${index + 1}. ${change.at} [${change.operation}] ${change.entity === 'note' ? '笔记' : '记忆'} ${change.title}`
          + `${where !== '' ? `（${where}）` : ''}\n   ${change.summary ?? ''}\n   id: ${change.itemId}  操作者: ${change.actor}`
      }).join('\n'))
  },
}

const captureOutput = {
  schema: {
    type: 'object',
    properties: {
      saved: { type: 'boolean' },
      trigger: { type: 'string' },
      created: { type: 'number' },
      itemIds: { type: 'array', items: { type: 'string' } },
      skipped: { type: 'number' },
      errors: { type: 'number' },
      pending: { type: 'number' },
      outcome: { type: 'string' },
      mutationId: MUTATION_ID,
      results: { type: 'array', items: { type: 'object', additionalProperties: true } },
      errorDetails: recordReceiptProperties.errors,
    },
    required: ['saved', 'trigger', 'created', 'skipped', 'errors', 'pending'],
  },
  render(args, value) {
    const trigger = captureLabel(value?.trigger, 'zh')
    const failure = value?.errorDetails?.map((entry) => `${entry.path} ${entry.code} ${entry.message ?? entry.error ?? ''}`).join('\n')
    return text(`自动记忆（${trigger}）：新建 ${value?.created ?? 0} 条，跳过 ${value?.skipped ?? 0} 条，失败 ${value?.errors ?? 0} 条；待处理信号 ${value?.pending ?? 0} 条。`
      + (value?.itemIds?.length ? '\n' + value.itemIds.join(', ') : '')
      + (failure ? `\n${failure}` : ''))
  },
}

/**
 * 注册全部工具，返回释放函数。
 * ctx.tools.register(definition, options) 的 definition 必须带 output。
 */
export function registerTools(ctx, engine, log, isIsolated) {
  const surface = toolSurface(ctx.tools, engine, isIsolated)
  const disposers = []
  const register = (definition) => {
    try {
      // 工具的返回值必须是无损 JSON：undefined / 函数 / NaN 都要先清掉，
      // 否则宿主会拒收（"value is not lossless JSON"），模型看到的是工具失败。
      const wrapped = {
        ...definition,
        async execute(args, exec) {
          return toLossless(await definition.execute(args, exec))
        },
      }
      const remove = surface.register(wrapped)
      if (remove) disposers.push(remove)
    } catch (error) {
      log('warn', `注册工具 ${definition.name} 失败：${message(error)}`)
    }
  }

  register({
    name: 'memory_write',
    description: 'Save a durable memory or notebook entry for later sessions. For ordinary writes use top-level content, layer, ttlDays and quote, without record. Scoped writes require a structured record with host evidence. Never mix these formats or guess evidenceRefs. Decide the mutable layer yourself from the meaning of the content; there is no server-side default layer. Prefer one focused fact per call. For L4 learning items and L5 todos: keep the body to one line, put the detail in a notebook entry (type=note), then link it with refs and set indexMode=true, so the detail loads only when it is needed.',
    parameters: {
      type: 'object',
      properties: {
        record: RECORD_INPUT,
        mutationId: MUTATION_ID,
        rationale: { type: 'string' },
        content: { type: 'string', description: 'The fact or note to keep, in the user\'s language.' },
        title: { type: 'string', description: 'Short title. Generated from content when omitted.' },
        layer: {
          type: 'string',
          enum: WRITABLE_LAYER_ENUM,
          description: 'Choose the layer yourself by meaning: L2 evolving thoughts, L4 project learnings, L5 todos/in-progress work, L6 short-lived facts, L7 current context. Required; immutable L0/L1/L3 are not writable.',
        },
        type: { type: 'string', enum: ['memory', 'note'], description: 'memory = long-term memory, note = notebook entry.' },
        notebook: { type: 'string', enum: STORED_NOTEBOOK_IDS, description: 'Notebook id, only for type=note. Prefer current categories. The older memory and daily values are accepted for legacy writes. Use a structured record for a person profile or event perspective.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Short tags for retrieval.' },
        questions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 4 short questions this memory can answer, phrased the way the user would actually ask (for example "我怎么才能不把钱花超"). Write them from the source wording, never copy the answer. They are indexed with the same weight as the title, so this is the main lever for being recalled later.',
        },
        importance: { type: 'number', description: '1-10, default 5. Higher means it survives longer and ranks higher.' },
        ttlDays: {
          type: 'number',
          description: 'Freshness period in days. Required for every memory in a mutable layer (writes fail without it). Choose according to how long the fact stays true; notes ignore it.',
        },
        key: {
          type: 'string',
          description: 'Stable entity key (for example "user/editor" or "project/build-command"). Writing the same key again updates the existing entry instead of creating a duplicate.',
        },
        quote: {
          type: 'string',
          description: 'Short verbatim quote from the user or source that justifies this memory.',
        },
        workspace: {
          type: 'string',
          description: 'Legacy field, accepted when it agrees with the host workspace.',
        },
        supersedes: {
          type: 'array',
          items: { type: 'string' },
          description: 'IDs of older entries this one replaces. They are archived and hidden from normal retrieval.',
        },
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Notebook entry ids that hold the details of this memory. An index entry keeps one line here and lets the detail load only when it is needed.',
        },
        indexMode: {
          type: 'boolean',
          description: 'Render this memory as a one-line pointer at injection time: the body stays short and the details live in the linked notebook entries (refs).',
        },
      },
    },
    output: writeOutput,
    async execute(args, exec) {
      const context = mutationContext(engine, exec)
      if (Object.hasOwn(args ?? {}, 'record') || engine.getSettings().enhancement?.mode === 'scoped') {
        const receipt = await recordReceipt(() => engine.createItem(args ?? {}, 'agent', { context }))
        return { ...receipt, saved: receipt.state === 'active' || receipt.state === 'candidate' }
      }
      // 引用先解析一遍：手抄少一个字符的 id 纠正成真 id，认不出来的当众报出来，
      // 不再让引擎静默吞掉。
      const resolution = Array.isArray(args?.refs)
        ? await engine.resolveRefs(args.refs, context)
        : { refs: [], dropped: [] }
      const item = await engine.createItem({
        ...args,
        refs: resolution.refs,
        workspace: args.workspace === undefined ? workspaceOf(exec) : args.workspace,
        sessionId: sessionIdOf(exec),
        turn: typeof exec?.turn === 'number' ? exec.turn : undefined,
      }, 'agent', { context })
      return {
        saved: true,
        item: toToolItem(item),
        duplicateOf: item.duplicateOf ?? null,
        droppedRefs: resolution.dropped,
      }
    },
  })

  register({
    name: 'memory_search',
    description: 'Search long-term memory and notebooks by keywords. Call it before assuming the user has no prior context on a topic. Chinese and English both work.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, in the user\'s language.' },
        limit: { type: 'number', description: 'How many results to return (1-50).' },
        layer: { type: 'string', enum: LAYER_ENUM, description: 'Restrict to one layer.' },
        notebook: { type: 'string', enum: STORED_NOTEBOOK_IDS, description: 'Restrict to a notebook category. The older memory and daily values select entries with that historical category.' },
        type: { type: 'string', enum: ['memory', 'note'], description: 'Restrict to memories or notebook entries.' },
        status: { type: 'string', enum: ['active', 'archived', 'conflicted', 'all'], description: 'Default active.' },
        workspace: {
          type: 'string',
          description: 'Legacy filter accepted for compatibility. Authorization comes from the current host context.',
        },
      },
      required: ['query'],
    },
    output: searchOutput,
    async execute(args, exec) {
      const result = await engine.searchItems({
        ...(args ?? {}),
        workspace: undefined,
        scope: hostScope(exec, engine.getSettings()),
        actor: 'agent',
      })
      return { ...result, items: result.items.map(toToolItem) }
    },
  })

  register({
    name: 'memory_get',
    description: 'Read one entry by ID. For a reviewed script asset request assetOffset=0, then follow nextOffset with expectedFingerprint until null. Concatenate source.text in order.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Exact item ID from a notebook listing, a search result or a write receipt.' },
        revision: { type: 'number', description: 'Revision of the selected structured record.' },
        hash: { type: 'string', description: 'Version hash of the selected structured record.' },
        historyRevision: { type: 'number', description: 'Open a historical revision for evidence review.' },
        inputs: { type: 'object', additionalProperties: true, description: 'Named inputs available for asset readiness. Values are not returned or saved.' },
        assetOffset: { type: 'integer', minimum: 0, description: 'UTF-8 byte offset of a verified script source page.' },
        expectedFingerprint: { type: 'string', description: 'Fingerprint from the first page; required for continuation.' },
      },
      required: ['id'],
    },
    output: getOutput,
    async execute(args, exec) {
      const item = await engine.getItemWithEvidence(String(args?.id ?? ''), hostScope(exec, engine.getSettings()),
        { revision: args?.revision, hash: args?.hash, historyRevision: args?.historyRevision, inputs: args?.inputs,
          assetOffset: args?.assetOffset, expectedFingerprint: args?.expectedFingerprint })
      if (item === undefined) {
        throw new Error(`找不到条目 ${String(args?.id ?? '')}：请从当前可访问的条目中确认并完整复制 ID`)
      }
      return { item: toToolItem(item) }
    },
  })

  register({
    name: 'memory_notes',
    description: 'List notes visible to this session. totalNotes counts visible notes, total counts filtered matches, and items contains one page. Keep filters and sort unchanged. Advance offset by items.length. Use entry IDs to read full notes when permitted. A listing alone cannot support a merge, move or full review.',
    parameters: {
      type: 'object',
      properties: {
        notebook: { type: 'string', enum: STORED_NOTEBOOK_IDS, description: 'Restrict to one notebook. The older memory and daily values select entries with that historical category. Omit to list every notebook.' },
        kind: RECORD_SCHEMA.properties.kind,
        projectId: { type: 'string', description: 'Filter by an already authorized project id.' },
        parentId: { type: 'string', description: 'List process notes under this project homepage id.' },
        keyword: { type: 'string', description: 'Filter by title, body or tag, in the user\'s language.' },
        limit: { type: 'number', description: 'How many entries to return (1-200, default 20).' },
        offset: { type: 'number', description: 'Skip this many entries, for paging.' },
        sort: { type: 'string', enum: ['updated', 'created', 'importance', 'title'], description: 'Sort order, default updated.' },
        workspace: {
          type: 'string',
          description: 'Legacy filter accepted for compatibility. Authorization comes from the current host context.',
        },
      },
    },
    output: notesOutput,
    async execute(args, exec) {
      const result = engine.notesIndex({
        ...(args ?? {}),
        workspace: undefined,
        scope: hostScope(exec, engine.getSettings()),
        actor: 'agent',
      })
      return result
    },
  })

  register({
    name: 'memory_context',
    description: 'Read relevant verified facts, project state, applicable rules, skill versions, required assets and evidence gaps in the current host context.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The task to match against rules and skills.' },
        skillKey: { type: 'string', description: 'Explicitly select a skill key in the current scope.' },
        projectItemId: { type: 'string', description: 'Select a visible project homepage by ID. When multiple projects match, projectChoices lists matching IDs.' },
        assetInputs: { type: 'object', additionalProperties: true,
          description: 'Map each required asset key to the available named inputs. Values are not returned or saved.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) { return text(JSON.stringify(value)) },
    },
    async execute(args, exec) {
      return engine.memoryContextWithEvidence(() => hostScope(exec, engine.getSettings()),
        { query: args?.query, skillKey: args?.skillKey, projectItemId: args?.projectItemId,
          assetInputs: args?.assetInputs, verifiedPrerequisites: exec?.verifiedPrerequisites })
    },
  })

  register({
    name: 'memory_update',
    description: 'Update an existing memory: correct a fact, change importance, move it to another layer, archive it or add tags.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Item id.' },
        record: RECORD_INPUT,
        expectedRevision: { type: 'number' },
        mutationId: MUTATION_ID,
        rationale: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        questions: { type: 'array', items: { type: 'string' }, description: 'Replace the stored questions (up to 4).' },
        importance: { type: 'number', description: '1-10.' },
        layer: { type: 'string', enum: WRITABLE_LAYER_ENUM, description: 'Move to another mutable layer when the meaning changes.' },
        status: { type: 'string', enum: ['active', 'archived', 'expired', 'conflicted'] },
        pinned: { type: 'boolean', description: 'Pinned items are never auto-archived or auto-expired.' },
        ttlDays: {
          type: 'number',
          description: 'Freshness period in days. Required when changing title/content/tags/importance/layer of a mutable memory; the new expiry starts from now.',
        },
        key: { type: 'string', description: 'Change the stable entity key; conflicts with another active entry in the same layer are rejected.' },
        quote: { type: 'string', description: 'Short verbatim quote that justifies this update.' },
        supersedes: {
          type: 'array',
          items: { type: 'string' },
          description: 'IDs of older entries this update replaces; they are archived and hidden.',
        },
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Replace the notebook entry ids this entry points to (the details behind an index entry).',
        },
        indexMode: { type: 'boolean', description: 'Turn the one-line pointer rendering of this entry on or off.' },
      },
      required: ['id'],
    },
    output: updateOutput,
    async execute(args, exec) {
      const { id, ...patch } = args ?? {}
      const rawId = String(id ?? '')
      const context = mutationContext(engine, exec)
      if (Object.hasOwn(patch, 'record') || engine.getSettings().enhancement?.mode === 'scoped') {
        return recordReceipt(() => engine.updateItem(rawId, patch, 'agent', { context }))
      }
      const found = engine.getItem(rawId, workspaceOf(exec))
      if (found === undefined) {
        throw new Error(`找不到条目 ${rawId}：请从当前可访问的条目中确认并完整复制 ID`)
      }
      const itemId = found.id
      let droppedRefs = []
      if (Array.isArray(patch.refs)) {
        const resolution = await engine.resolveRefs(patch.refs, context)
        patch.refs = resolution.refs
        droppedRefs = resolution.dropped
      }
      if (typeof exec?.turn === 'number') patch.turn = exec.turn
      const item = await engine.updateItem(itemId, patch, 'agent', { context })
      return { item: toToolItem(item), droppedRefs }
    },
  })

  register({
    name: 'memory_forget',
    description: 'Delete memories by id. Use it when the user asks to forget something or a memory is provably wrong.',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'One or more item ids.' },
      },
      required: ['ids'],
    },
    output: deleteOutput,
    async execute(args, exec) {
      const context = mutationContext(engine, exec)
      const ids = Array.isArray(args?.ids) ? args.ids : []
      const scope = workspaceOf(exec)
      const resolved = []
      for (const id of ids) {
        const found = engine.getItem(String(id), scope)
        if (found === undefined) {
          throw new Error(`找不到条目 ${String(id)}：请从当前可访问的条目中确认并完整复制 ID`)
        }
        resolved.push(found.id)
      }
      return await engine.deleteItems(resolved, 'agent', { context })
    },
  })

  register({
    name: 'memory_usage',
    description: 'Report how many tokens the agent spent querying memory and notebooks: query tokens, returned result tokens, totals by tool/type and recent calls.',
    parameters: {
      type: 'object',
      properties: {
        since: { type: 'string', description: 'ISO date/time lower bound, e.g. 2026-11-01.' },
        tool: { type: 'string', description: 'Filter by tool name, e.g. memory_search.' },
        type: { type: 'string', enum: ['memory', 'note'], description: 'Filter by queried content type.' },
      },
    },
    output: usageOutput,
    async execute(args, exec) {
      return engine.usageStats({ ...(args ?? {}), scope: hostScope(exec, engine.getSettings()) })
    },
  })

  register({
    name: 'memory_consolidate',
    description: 'Review and act on memory consolidation: list candidates that were repeatedly written, updated or retrieved, then approve moving a stable fact into L1 core thoughts or L3 instincts (both immutable and permanent), or reject it. Every decision is audited.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'approve', 'reject'], description: 'list = show pending candidates; approve/reject = record an audited decision.' },
        id: { type: 'string', description: 'Candidate item id (required for approve/reject).' },
        targetLayer: { type: 'string', enum: ['L1', 'L3'], description: 'L1 core thoughts or L3 instincts; both immutable and permanent. Defaults to auto by source layer.' },
        note: { type: 'string', description: 'Audit note: why it should or should not be consolidated.' },
      },
      required: ['action'],
    },
    output: consolidateOutput,
    async execute(args, exec) {
      const action = String(args?.action ?? 'list')
      if (action === 'list') {
        return { candidates: engine.consolidationCandidates({ limit: args?.limit, scope: hostScope(exec, engine.getSettings()) }) }
      }
      if (action !== 'approve' && action !== 'reject') throw new Error('action 只能是 list、approve 或 reject')
      const id = String(args?.id ?? '')
      if (id === '') throw new Error('approve/reject 必须提供 id')
      const context = mutationContext(engine, exec)
      return await engine.applyConsolidation(id, action, {
        context,
        targetLayer: args?.targetLayer,
        note: args?.note,
      }, 'agent')
    },
  })

  register({
    name: 'memory_pitfall',
    description: 'Record, update, search or check pitfall notes with symptoms, root causes and reusable fixes. Use action=check before debugging a familiar error and action=record after solving a new one. Use memory_update for a structured pitfall record.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['record', 'update', 'search', 'check'], description: 'Create, edit, search, or check for applicable pitfall notes.' },
        id: { type: 'string', description: 'Existing pitfall note ID for update.' },
        expectedVersion: { type: 'number', description: 'Version returned by the original pitfall note.' },
        query: { type: 'string', description: 'Task, error message or keywords. Required for check.' },
        projectId: { type: 'string', description: 'Filter search or check to one authorized project.' },
        problem: { type: 'string', description: 'What happened / the symptom. Required for record.' },
        cause: { type: 'string', description: 'Root cause, if known.' },
        solution: { type: 'string', description: 'The fix or workaround. Required for record.' },
        prevention: { type: 'string', description: 'How to avoid it next time.' },
        title: { type: 'string', description: 'Short title; defaults to the problem.' },
        layer: { type: 'string', enum: WRITABLE_LAYER_ENUM, description: 'Defaults to L4.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Extra tags; “踩坑” is added automatically.' },
        limit: { type: 'number', description: 'Max results (1-50, default 10; check defaults to 5).' },
      },
      required: ['action'],
    },
    output: pitfallOutput,
    async execute(args, exec) {
      const action = String(args?.action ?? 'search')
      if (action === 'record') {
        const context = mutationContext(engine, exec)
        const result = await engine.recordPitfall(args ?? {}, 'agent', { context })
        return { action, ...result, item: toToolItem(result.item) }
      }
      if (action === 'update') {
        const context = mutationContext(engine, exec)
        const { id, ...patch } = args ?? {}
        const result = await engine.updatePitfall(String(id ?? ''), patch, 'agent', { context })
        return { action, ...result, item: toToolItem(result.item) }
      }
      if (action === 'search') {
        const result = await engine.searchPitfalls({ ...(args ?? {}), actor: 'agent', scope: hostScope(exec, engine.getSettings()) })
        return { action, ...result, items: result.items.map(toToolItem) }
      }
      if (action === 'check') {
        const result = await engine.checkPitfalls({ ...(args ?? {}), scope: hostScope(exec, engine.getSettings()) })
        return { action, ...result, items: result.items.map(toToolItem) }
      }
      throw new Error('action 只能是 record、update、search 或 check')
    },
  })

  register({
    name: 'memory_link',
    description: 'Inspect and edit manual links between memories and notebook entries. Automatic links only follow literal overlap, so two entries that describe the same thing in different words stay apart, and a wrong automatic neighbour cannot be corrected. Use action=list to see the links of one entry, action=link to connect two entries you have judged to be the same thread, action=unlink to drop a link you judged wrong. Manual links survive automatic rebuilds and are written to the audit log.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'link', 'unlink'],
          description: 'list = show the links of `id`; link / unlink = edit the link between `id` and `targetId`.',
        },
        id: { type: 'string', description: 'Entry id returned by memory_search or memory_write.' },
        targetId: { type: 'string', description: 'The other entry id, required for link and unlink.' },
        weight: { type: 'number', description: 'Optional 0-1 strength for link; default 1.' },
        limit: { type: 'number', description: 'How many links to list, 1-30, default 10.' },
      },
      required: ['action', 'id'],
    },
    output: linkOutput,
    async execute(args, exec) {
      const action = String(args?.action ?? 'list')
      const id = String(args?.id ?? '')
      if (id === '') throw new Error('需要 id：先用 memory_search 找到条目')
      if (action === 'list') {
        const scope = hostScope(exec, engine.getSettings())
        const self = engine.getItem(id, scope)
        if (self === undefined) throw new Error(`找不到条目 ${id}`)
        const canonical = self.id
        const raw = await engine.itemLinks(canonical, { limit: Number(args?.limit) || 10, scope })
        const links = raw.flatMap((link) => {
          const other = engine.getItem(String(link.id ?? ''), scope)
          if (other === undefined) return []
          return [{
            id: String(link.id ?? ''),
            edgeType: String(link.edgeType ?? 'manual'),
            weight: Number(link.weight ?? 1),
            title: other?.title ?? '',
            layer: other?.layer ?? null,
          }]
        })
        return { action, id: canonical, count: links.length, links }
      }
      const targetId = String(args?.targetId ?? '')
      if (targetId === '') throw new Error('需要 targetId：要连到哪一条')
      const context = mutationContext(engine, exec)
      if (action === 'link') {
        const link = await engine.linkItems({ sourceId: id, targetId, weight: args?.weight }, 'agent', { context })
        return { action, id, targetId, link: { id: String(link?.id ?? targetId), weight: Number(link?.weight ?? 1) } }
      }
      if (action === 'unlink') {
        const result = await engine.unlinkItems({ sourceId: id, targetId }, 'agent', { context })
        return { action, id, targetId, removed: Number(result?.removed ?? 0) }
      }
      throw new Error('action 只能是 list、link 或 unlink')
    },
  })

  register({
    name: 'memory_diff',
    description: 'Show what changed in memories and notebooks during a time range, optionally filtered by entity type, memory layer, item id or operation. Reads the structured change history; use it to review recent updates or reconcile conflicting context.',
    parameters: {
      type: 'object',
      properties: {
        since: { type: 'string', description: 'ISO time or date lower bound; default 7 days ago.' },
        until: { type: 'string', description: 'ISO time or date upper bound; default now.' },
        entity: { type: 'string', enum: ['memory', 'note', 'all'], description: 'Restrict to memories, notebooks, or all.' },
        layer: { type: 'string', enum: LAYER_ENUM, description: 'Restrict to one memory layer.' },
        itemId: { type: 'string', description: 'Restrict to one item.' },
        operation: { type: 'string', description: 'create/update/delete/bulk/consolidate.' },
        limit: { type: 'number', description: 'Page size 1-200, default 50.' },
        offset: { type: 'number', description: 'Pagination offset.' },
        includeContent: { type: 'boolean', description: 'Include full before/after content; default only a 240-char preview.' },
      },
    },
    output: diffOutput,
    async execute(args, exec) {
      return engine.diff({ ...(args ?? {}), scope: hostScope(exec, engine.getSettings()) })
    },
  })

  register({
    name: 'memory_capture',
    description: 'Capture useful facts and notebook entries. Use structured persona or event records when you independently notice a person, event or attributed perspective worth recalling. Keep opinions in the opinion field and cite the source. The same tool also handles correction, feedback, explicit memory requests, and review prompts. Pass outcome "nothing" after reviewing a signal if nothing is worth keeping.',
    parameters: {
      type: 'object',
      properties: {
        mutationId: MUTATION_ID,
        records: {
          type: 'array',
          items: {
            type: 'object',
            required: ['entryKey', 'record'],
            properties: {
              entryKey: { type: 'string' }, record: RECORD_INPUT, layer: { type: 'string', enum: WRITABLE_LAYER_ENUM },
              ttlDays: { type: 'number' }, quote: { type: 'string' }, rationale: { type: 'string' },
            },
          },
        },
        trigger: { type: 'string', enum: CAPTURE_TRIGGERS, description: 'What triggered this capture.' },
        pendingId: { type: 'string', description: 'Pending signal id shown in the prompt; it is cleared after a successful capture.' },
        outcome: { type: 'string', enum: ['captured', 'nothing'], description: 'Use "nothing" after reviewing a signal when nothing should be saved.' },
        summary: { type: 'string', description: 'Short reason or review conclusion, stored in the capture run.' },
        facts: {
          type: 'array',
          description: 'Durable facts. layer and ttlDays are required for mutable memory layers; choose them from the content, not a fixed default.',
          items: {
            type: 'object',
            properties: {
              layer: { type: 'string', enum: WRITABLE_LAYER_ENUM },
              title: { type: 'string' },
              content: { type: 'string' },
              ttlDays: { type: 'number' },
              importance: { type: 'number' },
              tags: { type: 'array', items: { type: 'string' } },
              questions: { type: 'array', items: { type: 'string' }, description: 'Up to 4 questions this fact can answer, in the user phrasing.' },
              key: { type: 'string' },
              workspace: { type: 'string' },
              reason: { type: 'string', description: 'Why this fact/layer/TTL was chosen.' },
              quote: { type: 'string', description: 'Verbatim quote in the pending event.' },
            },
            required: ['layer', 'content'],
          },
        },
        notes: {
          type: 'array',
          description: 'Notebook entries; code deduplicates same-notebook content before writing.',
          items: {
            type: 'object',
            properties: {
              notebook: { type: 'string', enum: STORED_NOTEBOOK_IDS, description: 'Prefer current categories. The older memory and daily values are accepted for legacy writes.' },
              title: { type: 'string' },
              content: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              questions: { type: 'array', items: { type: 'string' }, description: 'Up to 4 questions this note can answer, in the user phrasing.' },
              importance: { type: 'number' },
              reason: { type: 'string' },
              quote: { type: 'string', description: 'Verbatim quote in the pending event.' },
            },
            required: ['notebook', 'content'],
          },
        },
      },
      required: ['trigger'],
    },
    output: captureOutput,
    async execute(args, exec) {
      const context = mutationContext(engine, exec)
      let result
      try {
        result = await engine.capture(args ?? {}, 'agent', { context })
      } catch (error) {
        if (engine.getSettings().enhancement?.mode !== 'scoped' && !Object.hasOwn(args ?? {}, 'records')) throw error
        return { saved: false, trigger: args?.trigger ?? 'manual', created: 0, skipped: 0, errors: 1, pending: 0,
          outcome: 'rejected', errorDetails: recordErrorResult(error).errors }
      }
      return {
        saved: result.created.length > 0 || result.skipped.length > 0,
        trigger: result.run.trigger,
        created: result.created.length,
        itemIds: result.created.map(entry => entry.id ?? entry.itemId).filter(Boolean),
        skipped: result.skipped.length,
        errors: result.errors.length,
        pending: result.pending,
        ...(result.outcome && { outcome: result.outcome, results: result.results, mutationId: result.mutationId }),
        errorDetails: result.errors,
      }
    },
  })

  register({
    name: 'memory_stats',
    description: 'Report how many memories exist, how they are distributed across layers and how often memory was written or searched.',
    parameters: { type: 'object', properties: {} },
    output: statsOutput,
    async execute(_args, exec) {
      const stats = engine.stats(hostScope(exec, engine.getSettings()))
      return stats
    },
  })

  if (surface.discovery) register(surface.discovery)

  return () => {
    surface.stop()
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 释放失败不应阻塞卸载
      }
    }
    disposers.length = 0
  }
}

function text(value) {
  return [{ type: 'text', text: value }]
}

/**
 * 工具的条目视图：把双语的分层名压成模型友好的单语字符串
 * （`layerName` 在输出 schema 里声明为 string，直接透传 { zh, en } 会被宿主判为不匹配）。
 */
export function toToolItem(item) {
  if (item === null || typeof item !== 'object') return item
  if (item.record?.kind === 'asset') {
    const metadata = record => {
      if (!record?.payload) return record
      const { sourceText, ...payload } = record.payload
      return { ...record, payload, ...(record.history && { history: record.history.map(metadata) }),
        ...(record.pendingRevision && { pendingRevision: metadata(record.pendingRevision) }) }
    }
    item = { ...item, record: metadata(item.record),
      ...(item.historical && { historical: { ...item.historical, record: metadata(item.historical.record) } }) }
  }
  const label = item.layerName
  return {
    ...item,
    layerName: typeof label === 'string' ? label : label?.zh ?? label?.en ?? '',
  }
}

/**
 * 把任意返回值收敛成"无损 JSON"：
 *   - `undefined` / 函数 / symbol → 丢弃（数组里则变成 null）
 *   - `NaN` / `Infinity` → null
 *   - Date → ISO 字符串
 *   - 其余原始值、数组、普通对象递归处理
 * 宿主的工具结果校验只接受这种形状。
 */
export function toLossless(value) {
  if (value === undefined || value === null) return null
  const kind = typeof value
  if (kind === 'function' || kind === 'symbol') return null
  if (kind === 'number') return Number.isFinite(value) ? value : null
  if (kind === 'bigint') return String(value)
  if (kind !== 'object') return value
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (Array.isArray(value)) return value.map((entry) => toLossless(entry))
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue
    if (typeof entry === 'function' || typeof entry === 'symbol') continue
    out[key] = toLossless(entry)
  }
  return out
}

function clip(value, max) {
  const source = String(value ?? '').replace(/\s+/g, ' ').trim()
  return source.length <= max ? source : `${source.slice(0, max)}…`
}

function sessionIdOf(exec) {
  const candidate = exec?.sessionId ?? exec?.session?.id ?? exec?.agent?.session?.id ?? exec?.agent?.sessionId
  return typeof candidate === 'string' ? candidate : null
}

function workspaceOf(exec) {
  const candidate = exec?.workspace ?? exec?.cwd ?? exec?.agent?.workspace
    ?? exec?.agent?.session?.cwd ?? exec?.agent?.session?.workspace
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate : undefined
}

export { TOOL_NAMES }




