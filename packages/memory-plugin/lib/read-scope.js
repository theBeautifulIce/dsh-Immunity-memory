import { realpathSync } from 'node:fs'
import { isAbsolute, normalize, win32 } from 'node:path'
import { isDescriptiveRecord } from './records.js'

const stringValue = (value) => typeof value === 'string' && value.trim() !== '' ? value.trim() : null
const coordinate = (value) => Number.isSafeInteger(value) ? String(value) : stringValue(value)

// Keep prompt, capture and delegated reads on the same host turn.
export function hostTurnStart(ctx, session) {
  const agents = ctx?.get?.('agents')
  if (typeof agents?.turnBoundaryOf === 'function') return agents.turnBoundaryOf(session)?.openTurnStartSeq
  return ctx?.get?.('sessionProjections')?.stateOf?.(session, 'turnBoundary')?.openTurnStartSeq
}

export function canonicalWorkspace(value) {
  const path = stringValue(value)
  if (path === null || path === '*') return null
  if (!isAbsolute(path)) return win32.isAbsolute(path) ? win32.normalize(path).toLowerCase() : path
  let canonical
  try {
    canonical = realpathSync.native(path)
  } catch {
    canonical = normalize(path)
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

export function normalizeProjectBindings(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 200).flatMap((entry) => {
    const projectId = stringValue(entry?.projectId)
    if (projectId === null || projectId.length > 160 || !Array.isArray(entry.workspaces)) return []
    const profile = stringValue(entry.profile) ?? 'default'
    const workspaces = [...new Set(entry.workspaces.slice(0, 100).map(canonicalWorkspace).filter(Boolean))]
    return workspaces.length === 0 ? [] : [{ projectId, profile, workspaces }]
  })
}

export function hostScope(input = {}, settings = {}, { prompt = false } = {}) {
  const agent = input?.agent
  const session = agent?.session ?? input?.session
  const sessionId = stringValue(session?.id ?? input?.sessionId ?? agent?.id ?? agent?.sessionId)
  const workspace = canonicalWorkspace(session?.header?.cwd ?? input?.workspace ?? input?.cwd ?? session?.cwd ?? session?.workspace ?? agent?.workspace)
  const profile = stringValue(input?.profile ?? session?.header?.profile) ?? 'default'
  const origin = session?.header?.origin ?? session?.origin
  const requestedRole = input?.role
  const isChild = origin === 'subagent' || origin === 'subagent-run' || Number(session?.header?.delegationDepth) > 0
  const role = requestedRole === 'managed' || input?.managed === true ? 'managed'
    : isChild || requestedRole === 'subagent' ? 'subagent'
      : requestedRole === 'user' ? 'user'
        : agent != null || sessionId !== null || workspace !== null ? 'agent' : 'unknown'
  const bound = settings.enhancement?.projectBindings ?? []
  const matches = bound.filter((entry) => entry.profile === profile && entry.workspaces.includes(workspace))
  const candidates = [...new Set(matches.map((entry) => entry.projectId))]
  const selected = stringValue(input?.projectId)
  const projectId = workspace === null ? null
    : candidates.length === 0 ? workspace
      : selected !== null && candidates.includes(selected) ? selected
        : candidates.length === 1 ? candidates[0] : null
  let turnId = coordinate(input?.turnId)
  if (turnId === null && session !== undefined) {
    try {
      turnId = coordinate(hostTurnStart(agent?.ctx, session))
    } catch {
      // A host without the projection may still support workspace-scoped reads.
    }
  }
  const delegated = role === 'subagent' || role === 'managed'
  let allowed = input?.allowedProjectIds
  if (delegated && allowed === undefined) {
    try {
      // An explicitly composed host service may authorize this exact live
      // agent. A parent's workspace alone only identifies a potential project.
      allowed = agent?.ctx?.get?.('memoryProjectAccess')?.projectIdsFor?.(agent)
    } catch {
      allowed = undefined
    }
  }
  const scoped = projectId !== null && (!prompt || sessionId !== null)
    && (!delegated || (Array.isArray(allowed) && allowed.includes(projectId)))
  const authorized = scoped && input?.authorized !== false
  const legacyWorkspaces = authorized ? [...new Set(bound.filter((entry) => entry.profile === profile && entry.projectId === projectId)
    .flatMap((entry) => entry.workspaces))]
    .filter((path) => new Set(bound.filter((entry) => entry.profile === profile && entry.workspaces.includes(path))
      .map((entry) => entry.projectId)).size === 1) : []
  if (authorized && candidates.length === 0) legacyWorkspaces.push(workspace)
  return Object.freeze({
    profile, sessionId, workspace: authorized ? workspace : null, projectId: authorized ? projectId : null,
    turnId, role, authorized,
    writeAuthorized: !delegated && role !== 'unknown' && input?.writeAuthorized !== false && input?.authorized !== false,
    toolCallId: stringValue(input?.callId ?? input?.toolCallId),
    legacyWorkspaces: Object.freeze(legacyWorkspaces),
    contextMode: authorized ? 'scoped' : delegated ? 'restricted' : 'global',
  })
}

// Sharing grants access to the current reusable entry, not the owner's project,
// sessions, evidence or history. Unknown kinds stay project-local.
const reusableKinds = new Set(['skill', 'pitfall', 'persona', 'event'])
export function shareableNote(item, now = Date.now()) {
  const r = item.record
  return r?.scope === 'project' && stringValue(r.profile) !== null && stringValue(r.projectId) !== null
    && reusableKinds.has(r.kind) && r.state === 'active' && r.verification === 'verified'
    && !item.identityAmbiguous && !item.scopeUnassigned && !item.source?.scopeUnassigned && isUsable(item, now)
}
export function noteVisibility(item) {
  const value = item.record?.visibility
  return value == null || value === 'inherit' ? 'inherit' : value === 'shared' ? 'shared' : 'private'
}
export function sharedByPolicy(item, projectIsolation, now) {
  const value = noteVisibility(item)
  return shareableNote(item, now) && (value === 'shared' || (value === 'inherit' && projectIsolation === false))
}
export function isVisible(item, scope, resolveWorkspace = canonicalWorkspace, projectIsolation = true, now = Date.now()) {
  if (item.identityAmbiguous === true) return false
  if (scope == null) return true
  if (item.scopeUnassigned === true || item.source?.scopeUnassigned === true) return false
  if (item.migration != null && item.record == null) {
    const { projectId, profile, needsReview } = item.migration
    return needsReview === false && scope.authorized === true && projectId != null
      && projectId === scope.projectId && profile === scope.profile
  }
  const record = item.record
  if (record != null) {
    if ((record.profile ?? 'default') !== scope.profile || record.state !== 'active') return false
    if (record.scope === 'global') return record.verification === 'verified'
    if (record.scope === 'session' && isDescriptiveRecord(record)) {
      return scope.writeAuthorized === true && scope.sessionId != null && record.sessionId === scope.sessionId
        && (record.projectId ?? null) === (scope.projectId ?? null)
    }
    if (!scope.authorized) return false
    if (record.projectId !== scope.projectId) return scope.projectId != null && ['user', 'agent'].includes(scope.role)
      && sharedByPolicy(item, projectIsolation, now)
    if (record.scope === 'session') {
      return scope.sessionId != null && record.sessionId === scope.sessionId
        && (record.turnId == null || record.turnId === scope.turnId)
    }
    return record.scope === 'project'
  }
  if (item.source?.projectId && item.source.profile) {
    return scope.authorized === true && item.source.projectId === scope.projectId && item.source.profile === scope.profile
  }
  const rawWorkspace = stringValue(item.workspace ?? item.source?.workspace)
  if (rawWorkspace !== null && rawWorkspace !== '*') {
    if (!scope.authorized) return false
    const allowed = scope.legacyWorkspaces ?? [scope.workspace]
    return allowed.length > 0 && allowed.includes(resolveWorkspace(rawWorkspace))
  }
  return item.source?.orchestra != null || (item.source?.kind === 'user' && item.source.legacyShared === true)
    || (['L0', 'L1', 'L3'].includes(item.layer)
    && ['user', 'system'].includes(item.source?.kind))
}

export function isUsable(item, now = Date.now()) {
  return item.status === 'active' && item.duplicateOf == null && item.supersededBy == null
    && (item.expiresAt == null || Date.parse(item.expiresAt) > now)
}

export function noteAvailable(item, scope, byId, now = Date.now(), resolveWorkspace = canonicalWorkspace, projectIsolation = true) {
  if (!isVisible(item, scope, resolveWorkspace, projectIsolation, now)) return false
  if (scope == null || item.record?.kind !== 'process') return true
  const parent = byId.get(item.record.parentItemId)
  return parent != null && isVisible(parent, scope, resolveWorkspace) && isUsable(parent, now)
    && parent.record?.payload?.status !== 'archived'
}
