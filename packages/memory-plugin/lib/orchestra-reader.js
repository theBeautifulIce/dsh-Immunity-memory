import { isAbsolute, win32 } from 'node:path'
import { canonicalWorkspace, hostScope, isUsable, isVisible } from './read-scope.js'
import { ordinaryMemoryTools } from './progressive-tools.js'
import { LAYER_IDS, layerEnabled, normalizeSettings } from './settings.js'
import { duplicateItemIds } from './store.js'
import { canReadEvidence, recordHash, recordPayload, validateRecord } from './records.js'

const identityFields = ['task_id', 'run_id', 'node_run_id', 'executor_session_id', 'role_id']
const attemptFields = [...identityFields, 'attempt', 'action_generation']
// The native Agent remains alive across a plugin reload. New ordinary tool
// registrations must keep an already isolated child excluded.
const isolated = globalThis[Symbol.for('dsh-immunity-memory.orchestra-isolated-agents')] ??= new WeakSet()
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fields = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key))

function readBinding(value) {
  if (!fields(value, attemptFields) || !attemptFields.every(key => Object.hasOwn(value, key)) || !identityFields.every(key => identifier(value[key]))
    || !Number.isSafeInteger(value.attempt) || value.attempt < 1
    || !Number.isSafeInteger(value.action_generation) || value.action_generation < 0) return
  return Object.freeze(Object.fromEntries(attemptFields.map(key => [key, value[key]])))
}

function readQuery(value) {
  if (value?.action === 'search' && fields(value, ['action', 'query', 'limit']) && typeof value.query === 'string'
    && value.query.trim().length && value.query.length <= 300
    && (value.limit === undefined || Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 20)) {
    return { action: 'search', query: value.query.trim(), limit: value.limit ?? 8 }
  }
  if (value?.action === 'get' && fields(value, ['action', 'id', 'revision', 'hash']) && identifier(value.id)
    && (value.revision === undefined || Number.isSafeInteger(value.revision) && value.revision > 0)
    && (value.hash === undefined || digest(value.hash))) {
    return { action: 'get', id: value.id, revision: value.revision, hash: value.hash }
  }
}

function isChild(agent) {
  return agent?.session?.header?.origin === 'subagent' && identifier(agent.session.id)
}

function hideOrdinaryTools(agent) {
  const ctx = agent.ctx
  let release
  let signature
  // DSH 0.3 lists only visible tools. Keep previous denials when our own
  // restriction hides them, including across synchronous tools/change events.
  const denied = new Set()
  const modern = typeof ctx.tools.getAll === 'function'
  const refresh = () => {
    const offered = modern ? ctx.tools.getAll(agent).map(tool => tool.name) : ctx.tools.view(agent).restrictableNames
    // 0.2 lists all restrictable names and rejects a denial for an unloaded name.
    if (!modern) denied.clear()
    else for (const name of ordinaryMemoryTools()) denied.add(name)
    for (const name of offered) if (name.startsWith('memory_')) denied.add(name)
    const names = [...denied].sort()
    const next = JSON.stringify(names)
    if (signature === next) return
    // Setting a restriction emits tools/change. Record the signature first.
    signature = next
    const previous = release
    release = names.length ? ctx.tools.restrict({ deny: names }) : undefined
    previous?.()
  }
  ctx.on('tools/change', refresh)
  refresh()
}

function projectScope(settings, profile, workspace, claimed, sessionId) {
  const root = canonicalWorkspace(workspace)
  const projects = new Set((settings.enhancement?.projectBindings ?? [])
    .filter(entry => entry.profile === profile && entry.workspaces.includes(root)).map(entry => entry.projectId))
  if (!root || projects.size > 1) return
  const projectId = projects.size ? [...projects][0] : root
  // A coordinator need only attest its original workspace. A separately
  // named Immunity project is resolved here, never selected by the model.
  if (claimed !== projectId && canonicalWorkspace(claimed) !== root) return
  const scope = hostScope({ role: 'managed', workspace: root, profile, projectId, sessionId, allowedProjectIds: [projectId] }, settings)
  if (scope.authorized && scope.projectId === projectId) return scope
}

async function readFacts(snapshot, scope, query, recheck, expires) {
  if (!Array.isArray(snapshot?.items)) return { status: 'unavailable' }
  const settings = normalizeSettings(snapshot.settings ?? {})
  const mapped = projectScope(settings, scope.profile, scope.workspace, scope.projectId, scope.sessionId)
  if (settings.enabled === false || settings.tools?.enabled === false || !mapped || mapped.projectId !== scope.projectId) {
    return { status: 'forbidden' }
  }
  const ambiguous = duplicateItemIds(snapshot.items)
  const items = []
  const evidence = snapshot.meta?.records?.evidence ?? {}
  // A model may give several keywords in a different order. Require every
  // keyword on one authorized fact. Never union hits across records or scopes.
  const normalize = value => value.normalize('NFKC').toLowerCase()
  const terms = query.action === 'search' ? normalize(query.query).split(/\s+/u).filter(Boolean) : []
  if (query.action === 'search' && !terms.length) return { status: 'not_found' }
  let unavailable = false
  for (const item of snapshot.items) {
    if (Date.now() >= expires) return { status: 'forbidden' }
    const record = item?.record
    if (!record || !identifier(item.id) || ambiguous.has(item.id) || query.action === 'get' && query.id !== item.id
      || record.kind !== 'fact' || record.scope !== 'project' || record.projectId !== scope.projectId || record.profile !== scope.profile
      || record.scopeId !== JSON.stringify([scope.profile, 'project', scope.projectId]) || record.state !== 'active' || record.verification !== 'verified'
      || !isVisible(item, mapped) || !isUsable(item) || !LAYER_IDS.includes(item.layer) || !layerEnabled(settings, item.layer)
      || !Number.isSafeInteger(record.revision) || record.revision < 1 || !digest(record.hash)) continue
    try { validateRecord(recordPayload(record)) } catch { continue }
    const text = JSON.stringify(record.payload)
    if (terms.length) {
      const parts = [record.summary, record.key, text].map(normalize)
      if (!terms.every(term => parts.some(part => part.includes(term)))) continue
    }
    if (query.action === 'get' && (query.revision !== undefined && query.revision !== record.revision
      || query.hash !== undefined && query.hash !== record.hash)) return { status: 'stale' }
    const sources = record.evidenceRefs.filter(ref => Object.hasOwn(evidence, ref)).map(ref => evidence[ref])
      .filter(source => source?.projectId === mapped.projectId && source.profile === mapped.profile && canReadEvidence(source, mapped))
    const checked = await Promise.all(sources.map(source => recheck(source, mapped, record)))
    if (!checked.some(source => source.verification === 'verified')) {
      const stale = checked.some(source => source.verification === 'stale')
      if (query.action === 'get') return { status: stale ? 'stale' : 'unavailable' }
      if (!stale) unavailable = true
      continue
    }
    items.push({ id: item.id, revision: record.revision, hash: record.hash, summary: record.summary, text })
    if (query.action === 'get' || items.length >= query.limit) break
  }
  return items.length ? { status: 'ok', items } : { status: unavailable ? 'unavailable' : 'not_found' }
}

/** Cordis host service. The model can supply only the query at the caller's
 * tool. Authority comes from the independently registered live coordinator
 * and the exact local DSH Agent, never from a supplied workspace or ticket. */
export function createOrchestraMemoryReader(ctx, engine, readSnapshot) {
  function isolate(agent) {
    if (isolated.has(agent)) return
    if (!isChild(agent) || typeof agent.ctx?.systemPrompt?.section !== 'function' || typeof agent.ctx?.on !== 'function'
      || (typeof agent.ctx?.tools?.getAll !== 'function' && typeof agent.ctx?.tools?.view !== 'function')
      || typeof agent.ctx?.tools?.restrict !== 'function'
      || typeof agent.session.snapshotEvents !== 'function'
      || agent.session.snapshotEvents().some(event => ['request/header', 'system/message', 'turn/start'].includes(event.type))) {
      throw new Error('Orchestra memory isolation requires a fresh scoped DSH child')
    }
    // DSH resolves the nearest section of each name before evaluating text.
    // This shadows the whole Immunity persona/digest without touching other agents.
    agent.ctx.systemPrompt.section({ name: 'memory-plugin', order: 500, interpolate: false, text: '' })
    hideOrdinaryTools(agent)
    isolated.add(agent)
  }
  const resident = (agent, binding) => isolated.has(agent) && isChild(agent)
    && agent.session.id === binding.executor_session_id && agent.status === 'running'
    && ctx.get('agents')?.get(agent.session.id) === agent

  async function authorize(agent, binding, ticket) {
    const live = () => ticket ? ctx.get('agents')?.get(agent.session.id) === agent : resident(agent, binding)
    if (!live()) return { status: 'forbidden' }
    const authority = ctx.get('orchestraMemoryDelegation')
    if (authority?.protocol !== 1 || typeof authority.authorize !== 'function') return { status: 'unavailable' }
    const grant = ticket ? await authority.authorizeOrigin?.(agent, binding, ticket) : await authority.authorize(agent, binding)
    if (!live() || grant?.mode !== 'project' || !attemptFields.every(key => grant[key] === binding[key])
      || !identifier(grant.profile) || !identifier(grant.project_id) || typeof grant.workspace !== 'string'
      || !(isAbsolute(grant.workspace) || win32.isAbsolute(grant.workspace))
      || !Number.isSafeInteger(grant.expires_at_ms) || grant.expires_at_ms <= Date.now()) return { status: 'forbidden' }
    const settings = engine.getSettings()
    if (settings.enabled === false || settings.tools?.enabled === false) return { status: 'forbidden' }
    // The worker may have a separate working directory. Map the ORIGINAL
    // workspace with this library's own bindings, and require an exact match.
    const scope = projectScope(settings, grant.profile, grant.workspace, grant.project_id, binding.executor_session_id)
    if (!scope) return { status: 'forbidden' }
    const nativeAccess = agent.ctx?.get?.('memoryProjectAccess')
    if (nativeAccess != null) {
      const allowed = await nativeAccess.projectIdsFor?.(agent)
      if (!Array.isArray(allowed) || !allowed.includes(scope.projectId)) return { status: 'forbidden' }
    }
    return { status: 'authorized', scope, expires: grant.expires_at_ms }
  }
  async function readAuthorized(agent, rawBinding, rawQuery, ticket) {
    const binding = readBinding(rawBinding)
    const query = readQuery(rawQuery)
    if (!binding || !query) return { status: 'forbidden' }
    try {
      const first = await authorize(agent, binding, ticket)
      if (first.status !== 'authorized') return first
      // Use a detached storage read. An independently opened companion must
      // see current revisions without replacing the regular writer's CAS baseline.
      const checked = new Map()
      const proofKey = (source, record) => recordHash([record.revision, record.hash, recordPayload(record), source])
      const verify = async (source, scope, record) => {
        const key = proofKey(source, record)
        const proof = await engine.recheckOrchestraEvidence(source, scope, record)
        checked.set(key, proof.verification)
        return proof
      }
      const scopeId = JSON.stringify([first.scope.profile, 'project', first.scope.projectId])
      const found = []
      let after = ''
      let missing = 'not_found'
      do {
        if (Date.now() >= first.expires) return { status: 'forbidden' }
        const page = await readSnapshot({ scopeId, ...(query.action === 'get' ? { ids: [query.id] } : { after }) })
        const result = await readFacts(page, first.scope, query, verify, first.expires)
        if (result.status === 'ok') found.push(...result.items)
        else if (!['not_found', 'unavailable'].includes(result.status)) return result
        else if (result.status === 'unavailable') missing = result.status
        if (!page?.next || query.action === 'get' || found.length >= query.limit) break
        if (page.next === after) return { status: 'unavailable' }
        after = page.next
      } while (true)
      let result = { status: missing }
      if (found.length) {
        const ids = found.slice(0, query.action === 'get' ? 1 : query.limit).map(item => item.id)
        const verified = (source, _scope, record) => ({ verification: checked.get(proofKey(source, record)) ?? 'unknown' })
        result = await readFacts(await readSnapshot({ scopeId, ids }), first.scope, query, verified, first.expires)
      }
      const last = await authorize(agent, binding, ticket)
      if (last.status !== 'authorized') return last
      if (first.expires <= Date.now() || last.scope.projectId !== first.scope.projectId || last.scope.profile !== first.scope.profile
        || last.scope.workspace !== first.scope.workspace) return { status: 'forbidden' }
      return result
    } catch (error) {
      return { status: ['FORBIDDEN', 'STALE_GENERATION', 'LEASE_EXPIRED'].includes(error?.code) ? 'forbidden' : 'unavailable' }
    }
  }
  return { service: Object.freeze({ protocol: 1, isolate,
    read: (agent, binding, query) => readAuthorized(agent, binding, query),
    readOrigin: (agent, binding, query, ticket) => ticket && typeof ticket === 'object'
      ? readAuthorized(agent, binding, query, ticket) : Promise.resolve({ status: 'forbidden' }),
  }), isIsolated: agent => isolated.has(agent) }
}
