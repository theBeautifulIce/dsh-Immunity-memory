import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { assetFingerprint } from './asset-content.js'

export const RECORD_SCHEMA = JSON.parse(readFileSync(new URL('./record.schema.json', import.meta.url), 'utf8'))
export const RECORD_NOTEBOOKS = {
  project: 'project', process: 'project', skill: 'skill', asset: 'asset',
  persona: 'persona', event: 'event', pitfall: 'pitfall',
}
export const RECORD_LAYERS = { rule: 'L4', preference: 'L2', fact: 'L2', decision: 'L2', todo: 'L5' }
export const RECORD_INPUT_FIELDS = ['record', 'layer', 'ttlDays', 'mutationId', 'quote', 'rationale']
const PROTECTED_FIELDS = ['actor', 'authority', 'active', 'verified', 'verification', 'run_id', 'source', 'recordMeta', 'migration']
const GLOBAL = /\b(?:globally|all (?:projects|workspaces))\b|全局|所有(?:项目|工作区)|跨项目/iu
const TEMPORARY = /\b(?:this (?:time|turn)|just for now)\b|这次|这一轮|本轮|这轮|仅本次/iu
const DURABLE = /\b(?:from now on|always|going forward|every time|remember|must|default)\b|以后|今后|始终|每次|默认|务必|必须|记住/iu

export function isDescriptiveRecord(record) {
  return ['persona', 'event', 'pitfall'].includes(record?.kind)
}

export function recordError(code, field, detail, retryable = false) {
  return Object.assign(new Error(detail), { code, path: field, retryable })
}

export function recordErrorResult(error, index = 0) {
  return {
    outcome: 'rejected', itemId: null, revision: null, state: 'rejected',
    errors: [{ index, path: error?.path ?? '', code: error?.code ?? 'WRITE_FAILED', retryable: error?.retryable === true, message: String(error?.message ?? error) }],
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function matchesType(value, type) {
  switch (type) {
    case 'object': return object(value)
    case 'array': return Array.isArray(value)
    case 'integer': return Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    default: return typeof value === type
  }
}

// The bundled schema uses this subset of draft 2020-12. Keep field paths in
// the validator so tools and the panel can show the precise repair location.
function invalidField(schema, value, field) {
  if (schema.$ref) return invalidField(RECORD_SCHEMA.$defs[schema.$ref.split('/').at(-1)], value, field)
  if (schema.type && !matchesType(value, schema.type)) return field
  if (Object.hasOwn(schema, 'const') && value !== schema.const) return field
  if (schema.enum && !schema.enum.includes(value)) return field
  if (schema.oneOf && schema.oneOf.filter((match) => !invalidField(match, value, field)).length !== 1) return field
  if (schema.not && !invalidField(schema.not, value, field)) return field
  if (typeof value === 'string') {
    const length = [...value].length
    if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? Infinity)) return field
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return field
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) return field
    if (schema.uniqueItems && new Set(value).size !== value.length) return field
    for (const [index, member] of value.entries()) {
      const error = schema.items && invalidField(schema.items, member, `${field}/${index}`)
      if (error) return error
    }
  }
  if (object(value)) {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) return `${field}/${key}`
    for (const [key, member] of Object.entries(value)) {
      const property = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties[key] : undefined
      if (property === undefined && schema.additionalProperties === false) return `${field}/${key}`
      const error = property && invalidField(property, member, `${field}/${key}`)
      if (error) return error
    }
  }
  for (const clause of schema.allOf ?? []) {
    const error = !invalidField(clause.if, value, field) && invalidField(clause.then, value, field)
    if (error) return error
  }
  return null
}

export function validateRecord(record) {
  const error = invalidField(RECORD_SCHEMA, record, '/record')
  if (error !== null) throw recordError('SCHEMA_INVALID', error, `记录字段不符合规范 ${error}`)
  if (record.kind === 'asset') checkAsset(record.payload)
  return record
}

export function recordPayload(record) {
  return Object.fromEntries(Object.keys(RECORD_SCHEMA.properties).map((key) => [key, record[key]]))
}

export function checkRecordInput(input, update) {
  const allowed = new Set([...RECORD_INPUT_FIELDS, ...(update ? ['expectedRevision'] : [])])
  for (const field of Object.keys(input)) {
    if (!allowed.has(field)) throw recordError('SCHEMA_INVALID', `/${field}`, `不支持字段 ${field}`)
  }
  if (update && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)) {
    throw recordError('SCHEMA_INVALID', '/expectedRevision', '更新需要正整数 expectedRevision')
  }
  for (const field of ['quote', 'rationale', 'mutationId']) {
    const value = input[field]
    if (value !== undefined && (typeof value !== 'string' || value.length > (field === 'mutationId' ? 240 : 2000) || !value.trim())) {
      throw recordError('SCHEMA_INVALID', `/${field}`, `无效的 ${field}`)
    }
  }
  const record = validateRecord(input.record)
  if (!Object.hasOwn(RECORD_NOTEBOOKS, record.kind) &&
    (!Number.isSafeInteger(input.ttlDays) || input.ttlDays < 1 || input.ttlDays > 3650)) {
    throw recordError('TTL_REQUIRED', '/ttlDays', 'ttlDays 必须是 1 到 3650 的整数天数')
  }
  return record
}

function checkAsset({ locatorKind, locator, sourceText, versionHint }) {
  const field = '/record/payload/locator'
  if (locatorKind === 'inline_script') {
    if (!sourceText?.trim() || !sourceText.isWellFormed() || sourceText.includes('\0')) {
      throw recordError('SCHEMA_INVALID', '/record/payload/sourceText', '请提供完整的 UTF-8 脚本文本。')
    }
    if (versionHint && versionHint.toLowerCase() !== assetFingerprint(sourceText)) {
      throw recordError('SCHEMA_INVALID', '/record/payload/versionHint', '脚本正文与所填 SHA-256 不符。')
    }
  } else if (sourceText !== undefined) {
    throw recordError('SCHEMA_INVALID', '/record/payload/sourceText', '嵌入脚本请选择 inline_script。')
  }
  if (locatorKind === 'repo_path' && (path.win32.isAbsolute(locator) || path.posix.isAbsolute(locator)
    || /^[a-z]:/iu.test(locator) || locator.split(/[\\/]/u).includes('..'))) {
    throw recordError('SCHEMA_INVALID', field, '仓库资产必须使用仓库内相对路径')
  }
  if (locatorKind === 'local_path' && !path.isAbsolute(locator) && !path.win32.isAbsolute(locator)) {
    throw recordError('SCHEMA_INVALID', field, '本机资产必须使用绝对路径')
  }
  if (locatorKind === 'url') {
    const url = URL.parse(locator)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw recordError('SCHEMA_INVALID', field, '链接需要无凭据的 HTTP(S) URL')
    }
  }
}

export function checkLegacyFields(input) {
  for (const field of [...PROTECTED_FIELDS, ...(input?.record === undefined ? [] : ['record'])]) {
    if (Object.hasOwn(input ?? {}, field)) throw recordError('SCHEMA_INVALID', `/${field}`, `字段 ${field} 由服务端维护`)
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!object(value)) return value
  return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, canonical(value[key])]))
}

export function recordHash(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

export function recordsMeta(current) {
  const meta = (current.meta.records ??= {})
  meta.evidence ??= {}
  meta.mutations ??= {}
  meta.observations ??= {}
  meta.watermarks ??= {}
  return meta
}

export function targetScope(record, context) {
  if (context?.writeAuthorized !== true || !context.profile || !context.sessionId) {
    throw recordError('SCOPE_MISMATCH', '/record/scope', '缺少可信宿主身份或写入授权')
  }
  const requested = record.scope
  const { profile, projectId, sessionId, turnId } = context
  let scopeId
  if (requested === 'project' && projectId) scopeId = JSON.stringify([profile, 'project', projectId])
  if (requested === 'session' && isDescriptiveRecord(record)) scopeId = JSON.stringify([profile, 'session', sessionId, projectId ?? null])
  else if (requested === 'session' && turnId != null) scopeId = JSON.stringify([profile, 'turn', sessionId, turnId])
  if (requested === 'global') scopeId = JSON.stringify([profile, 'global'])
  if (!scopeId) throw recordError('SCOPE_MISMATCH', '/record/scope', '宿主未解析出此记录所需的项目或轮次')
  return { profile, projectId: requested === 'global' ? null : (projectId ?? null), sessionId, turnId: turnId ?? null, scopeId }
}

export function canReadEvidence(evidence, context, descriptive = false) {
  if (!evidence || !context?.profile || evidence.profile !== context.profile) return false
  if (evidence.descriptiveOnly === true && !descriptive) return false
  if (descriptive && context.writeAuthorized === true && context.sessionId != null
      && evidence.sessionId === context.sessionId && evidence.projectId === (context.projectId ?? null)) return true
  if (context.authorized === false) return isGlobalReviewEvidence(evidence, context)
  if (evidence.sessionId === context.sessionId && evidence.projectId === (context.projectId ?? null)) return true
  if (evidence.global === true) return true
  return Boolean(evidence.projectId && evidence.projectId === context.projectId && evidence.role !== 'subagent')
}

function isGlobalReviewEvidence(source, context) {
  return context.role === 'user' && context.writeAuthorized === true && context.contextMode === 'global'
    && context.sessionId != null && source.sessionId === context.sessionId && source.projectId == null
    && source.role === 'user' && source.actor === 'reviewer' && source.global === true && source.verification === 'verified'
}

export function getRecordEvidence(input, record, evidenceIndex, context) {
  const descriptive = isDescriptiveRecord(record)
  const sources = record.evidenceRefs.map((id, index) => {
    const source = Object.hasOwn(evidenceIndex, id) ? evidenceIndex[id] : undefined
    if (!source || !canReadEvidence(source, context, descriptive) || (record.scope === 'global' && source.actor === 'reviewer'
        && (context.role !== 'user' || source.sessionId !== context.sessionId))) {
      throw recordError('EVIDENCE_INVALID', `/record/evidenceRefs/${index}`, '证据不存在或不在当前授权范围')
    }
    if (record.scope === 'session' && (source.sessionId !== context.sessionId || (!descriptive && source.turnId !== context.turnId))) {
      throw recordError('SCOPE_MISMATCH', `/record/evidenceRefs/${index}`, '临时记录需要本轮证据')
    }
    if (record.scope === 'project' && source.projectId !== context.projectId) {
      throw recordError('SCOPE_MISMATCH', `/record/evidenceRefs/${index}`, '项目记录需要项目内证据')
    }
    return source
  })
  const quoteSource = input.quote === undefined ? undefined : sources.find((source) => source.verification === 'verified' && source.quote.includes(input.quote))
  if (!quoteSource && input.quote !== undefined) throw recordError('EVIDENCE_INVALID', '/quote', '引文必须逐字出现在已核验证据中')
  if (record.scope === 'global' && !sources.some((source) => source.role === 'user' && source.global && source.verification === 'verified')) {
    throw recordError('SCOPE_MISMATCH', '/record/scope', '全局记录需要明确的跨项目用户授权')
  }
  if (record.scope !== 'session' && sources.some((source) => source.role === 'user' && TEMPORARY.test(source.quote))
    && !sources.some((source) => source.role === 'user' && !TEMPORARY.test(source.quote) && DURABLE.test(source.quote))) {
    throw recordError('SCOPE_MISMATCH', '/record/scope', '本轮要求只能写入本轮作用域')
  }
  return { sources, quote: input.quote ?? (sources.find((source) => source.verification === 'verified')?.quote ?? null) }
}

export function evidenceScope(quote, role) {
  return role === 'user' && GLOBAL.test(quote) && DURABLE.test(quote) && !TEMPORARY.test(quote)
}

export function recordAuthority(record, sources) {
  const verified = sources.filter((source) => source.verification === 'verified')
  const verification = verified.length ? 'verified' : sources.some((source) => source.verification === 'stale') ? 'stale' : 'unknown'
  const user = verified.filter((source) => source.role === 'user')
  if (isDescriptiveRecord(record)) return { state: 'active', authority: 'observation', verification }
  if (['rule', 'preference', 'decision'].includes(record.kind) && user.some((source) => userSupports(source, record))) {
      return { state: 'active', authority: 'user', verification }
  }
  if (record.kind === 'fact' && verified.some((source) => ['user', 'tool', 'artifact'].includes(source.role)
    && [record.payload.subject, record.payload.attribute, String(record.payload.value)].every((fragment) => source.quote.includes(fragment)))) {
    return { state: 'active', authority: 'evidence', verification }
  }
  return { state: 'candidate', authority: 'proposal', verification }
}

function userSupports(source, record) {
  const { kind, scope, payload } = record
  const directive = { project: '确认本项目今后启用', global: '确认全局今后启用', session: '确认仅本轮启用' }[scope]
  const subject = { rule: '规则', preference: '偏好', decision: '决定' }[kind]
  if (scope === 'global' && !source.global) return false
  const fields = kind === 'rule'
    ? [['条件', payload.when], ['动作', payload.action], ['验收', payload.verify]]
    : kind === 'preference'
      ? [['条件', payload.when], ['偏好', payload.value]]
      : [['背景', payload.context], ['决定', payload.choice], ['理由', payload.rationale]]
  if (payload.exceptions?.length) fields.push(['例外', JSON.stringify(payload.exceptions)])
  if (payload.revisitWhen) fields.push(['复核条件', payload.revisitWhen])
  if (fields.some(([, value]) => /[\r\n]/u.test(value))) return false
  const expected = [`${directive}${subject}`, ...fields.map(([key, value]) => `${key}：${value}`)].join('\n')
  return source.quote.replace(/\r\n/g, '\n').trim() === expected
}
