import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'

import { canonicalWorkspace, normalizeProjectBindings } from '../packages/memory-plugin/lib/read-scope.js'
import { loadSqlite } from '../packages/memory-plugin/lib/sqlite.js'
import { agreedSource, protectedReason, sourceCoordinates, verifySessionSources } from './optimize-legacy-memory.mjs'

const { DatabaseSync } = loadSqlite()
const TABLES = ['memories', 'events', 'assets']
const CATEGORIES = ['project', 'skill', 'asset', 'pitfall', 'persona', 'event', 'reference']
const RETENTIONS = ['preference', 'persona', 'rule', 'todo']
const ARCHIVE = 'notebook_migration_origins'
const USAGE = 'node scripts/migrate-notebooks.mjs <memory.sqlite3> [--sessions <root>] [--reviewed <assignments.json>] [--apply --backup <new-backup.sqlite3>]'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const serialize = JSON.stringify
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const strings = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.trim()) : []
const ordered = (values) => [...new Set(values)].sort()
const absolute = (value) => typeof value === 'string' && (isAbsolute(value) || win32.isAbsolute(value))
const normalizeText = (value) => value.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim()

function parse(value) {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

export function notebookOrigin(table, row) {
  const raw = parse(table === 'memories' ? row.metadata : table === 'assets' ? row.data : row.content)
  const serializedNote = table !== 'events' || (typeof raw?.content === 'string' && raw.content === row.summary)
  const details = isObject(raw?.itemDetails) ? raw.itemDetails : serializedNote && isObject(raw) ? raw : {}
  const title = row.title ?? row.name ?? ''
  const body = table === 'events'
    ? typeof raw?.content === 'string' && (raw.itemDetails || raw.content === row.summary)
      ? raw.content : row.content || row.summary || ''
    : row.description ?? row.content ?? ''
  const createdAt = row.created_at ?? row.timestamp
  const status = row.status ?? details.status ?? raw?.status ?? 'active'
  const layer = row.layer ?? details.layer ?? (table === 'assets' ? 'L4' : 'L5')
  const tags = strings(table === 'memories' ? details.tags : parse(row.tags))
  return {
    table, row, raw, details, title, body, layer, tags, status, createdAt,
    updatedAt: row.updated_at ?? details.updatedAt ?? raw?.updatedAt ?? createdAt,
    id: row.id, key: `${table}/${row.id}`, digest: hash(`${title}\0${body}`),
    legacyNotebook: table === 'memories' ? null : table === 'events' ? 'daily' : 'asset',
  }
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name)
}

function rowsHash(rows) {
  return hash(serialize(rows.map(serialize).sort()))
}

function rowHashes(db, tables) {
  const tracked = new Set([
    ...TABLES, 'relationships', 'changelog', 'config', 'schema_migrations', 'service_migrations',
    'legacy_memory_review', 'snapshot_revision', ARCHIVE,
  ])
  return Object.fromEntries(tables.filter((table) => tracked.has(table) || table.startsWith('orchestra_memory_'))
    .map((table) => [table, rowsHash(db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all())]))
}

function historyIndex(db) {
  const index = new Map()
  for (const row of db.prepare("SELECT timestamp, session_id, change_details FROM changelog WHERE operation = 'change' ORDER BY timestamp, id").all()) {
    const change = parse(row.change_details)
    if (typeof change?.itemId !== 'string') continue
    const entries = index.get(change.itemId) ?? []
    entries.push(change)
    index.set(change.itemId, entries)
  }
  return index
}

function reviewerOptions(raw, origins, archived) {
  if (!isObject(raw)) throw new Error('Reviewed assignments must be an object keyed by physical table/id')
  const options = new Map()
  for (const [key, item] of Object.entries(raw)) {
    if (!isObject(item) || !/^[a-f0-9]{64}$/u.test(item.digest)) throw new Error('Invalid reviewed assignment digest')
    const source = origins.get(key)
    if (source?.digest !== item.digest && archived.get(key) !== item.digest) throw new Error('Reviewed assignment no longer matches the source row')
    if (item.category !== undefined && !CATEGORIES.includes(item.category)) throw new Error('Invalid reviewed category')
    if (item.workspace !== undefined && !absolute(item.workspace)) throw new Error('Reviewed workspace must be absolute')
    if (item.placement !== undefined && (item.placement !== 'personal' || item.workspace || item.projectId)) {
      throw new Error('Personal placement cannot assign a project or workspace')
    }
    if (item.duplicateOf !== undefined && (typeof item.duplicateOf !== 'string' || !item.duplicateOf.trim() || item.retain)) {
      throw new Error('Invalid reviewed duplicate alias')
    }
    if (item.preferVariant !== undefined && item.preferVariant !== true) throw new Error('Invalid reviewed variant selection')
    if (item.historical !== undefined && (item.historical !== true || item.retain)) throw new Error('Invalid historical placement')
    for (const field of ['projectId', 'profile']) {
      if (item[field] !== undefined && (typeof item[field] !== 'string' || !item[field].trim() || item[field].length > 160)) {
        throw new Error('Invalid reviewed scope')
      }
    }
    if (item.payload !== undefined && !isObject(item.payload)) throw new Error('Reviewed payload must be an object')
    if (item.retain === true && !RETENTIONS.includes(item.retention)) throw new Error('Retained entry needs a reviewed retention reason')
    if (item.pointerText !== undefined && (item.retain !== true || typeof item.pointerText !== 'string' || !item.pointerText.trim())) {
      throw new Error('Pointer text needs a retained entry')
    }
    if (item.pointerTitle !== undefined && (item.pointerText === undefined || typeof item.pointerTitle !== 'string'
        || !item.pointerTitle.trim() || /[\r\n]/u.test(item.pointerTitle) || [...item.pointerTitle].length > 200)) {
      throw new Error('Invalid replacement pointer title')
    }
    if (item.detailHistorical !== undefined && (item.detailHistorical !== true || item.pointerText === undefined)) {
      throw new Error('Historical detail requires a rewritten pointer')
    }
    options.set(key, item)
  }
  return options
}

function ownerFor(origin, reviewed, bindings) {
  if (reviewed?.placement === 'personal') return null
  const source = origin.hint
  if (!reviewed?.workspace && (source.workspaceConflict || !absolute(source.workspace))) return null
  const workspace = canonicalWorkspace(reviewed?.workspace ?? source.workspace)
  if (/[\\/]\.dsh[\\/]profiles(?:[\\/]|$)/iu.test(workspace)) return null
  const profile = reviewed?.profile ?? origin.source?.profile ?? source.profile ?? 'default'
  const matches = ordered(bindings.filter((entry) => entry.profile === profile && entry.workspaces.includes(workspace))
    .map((entry) => entry.projectId))
  // An explicit reviewed subject may identify a bound project, never create a new binding.
  if (reviewed?.projectId && !matches.includes(reviewed.projectId)
      && (matches.length > 0 || reviewed.projectId !== workspace)) {
    throw new Error('Reviewed project ID does not match a stored workspace binding')
  }
  if (matches.length > 1 && !reviewed?.projectId) return null
  return { projectId: reviewed?.projectId ?? matches[0] ?? workspace, profile, workspace }
}

function categoryFor(origin, owner, reviewed) {
  if (reviewed?.category) return reviewed.category
  if (origin.details.notebook === 'pitfall') return 'pitfall'
  if (reviewed?.retention === 'persona' || reviewed?.retention === 'preference') return 'persona'
  // A historical daily note records an observation. A broad asset notebook does
  // not establish a locator, and prose about tools does not establish a skill.
  if (origin.table === 'events') return 'event'
  return owner ? 'project' : 'reference'
}

function legacyPayload(origin, category, reviewed) {
  if (reviewed?.payload) return reviewed.payload
  if (category === 'event') return { event: origin.title, observation: origin.body, recordedAt: origin.createdAt }
  return { title: origin.title, summary: origin.body.split(/\r?\n/u).find((line) => line.trim())?.trim().slice(0, 320) ?? '' }
}

function groupBy(values, keyFor) {
  const groups = new Map()
  for (const value of values) {
    const key = keyFor(value)
    const collection = groups.get(key) ?? []
    collection.push(value)
    groups.set(key, collection)
  }
  return groups
}

function rank(left, right) {
  return Number(Boolean(right.resolved)) - Number(Boolean(left.resolved))
    || Number(Boolean(right.reviewed)) - Number(Boolean(left.reviewed))
    || Number(right.status === 'active') - Number(left.status === 'active')
    || Number(Boolean(right.source)) - Number(Boolean(left.source))
    || Number(right.table === 'memories') - Number(left.table === 'memories')
    || right.updatedAt.localeCompare(left.updatedAt)
    || left.id.localeCompare(right.id)
}

function placementFor(owner, reviewed, conflict) {
  if (conflict) return 'pending'
  if (owner) return 'project'
  return reviewed?.placement ?? 'pending'
}

function dedupIdentity({ owner, placement, category }) {
  return serialize([owner?.profile ?? null, owner?.projectId ?? null, placement, category])
}

function consolidate(canonicals) {
  const byId = new Map(canonicals.map((origin) => [origin.id, origin]))
  const manual = new Map()
  const reviewedAliases = new Set()
  for (const alias of canonicals) {
    if (!alias.reviewed?.duplicateOf) continue
    const anchor = byId.get(alias.reviewed.duplicateOf)
    if (!anchor || anchor === alias || anchor.reviewed?.duplicateOf || anchor.reviewed?.retain || anchor.conflict
        || alias.conflict || (alias.status === 'active' && anchor.status !== 'active')
        || dedupIdentity(anchor) !== dedupIdentity(alias)) {
      throw new Error('Reviewed duplicate must point to a distinct canonical entry in the same scope and category')
    }
    const aliases = manual.get(anchor) ?? []
    aliases.push(alias)
    manual.set(anchor, aliases)
    reviewedAliases.add(alias)
  }
  const automatic = canonicals.filter((origin) => !reviewedAliases.has(origin))
  const groups = groupBy(automatic, (origin) => origin.conflict || origin.reviewed?.retain || !origin.body.trim()
    ? origin.id : serialize([dedupIdentity(origin), origin.status, normalizeText(origin.title), normalizeText(origin.body)]))
  const anchors = []
  for (const group of groups.values()) {
    group.sort((left, right) => Number(Boolean(right.resolved)) - Number(Boolean(left.resolved))
      || Number(manual.has(right)) - Number(manual.has(left)) || rank(left, right))
    const [anchor, ...aliases] = group
    if (aliases.length && group.some((origin) => origin.reviewed?.payload)) {
      // Keep individually reviewed semantics available even when body wording is identical.
      for (const origin of group) anchors.push({ anchor: origin, aliases: manual.get(origin) ?? [] })
    } else {
      anchors.push({ anchor, aliases: [...aliases, ...group.flatMap((origin) => manual.get(origin) ?? [])] })
    }
  }
  return anchors
}

function plan(db, { sessions, reviewed }) {
  const tables = tableNames(db)
  const ids = new Set(tables.includes('orchestra_memory_receipts')
    ? db.prepare('SELECT applied_item_id FROM orchestra_memory_receipts').all().map((row) => row.applied_item_id) : [])
  const origins = TABLES.flatMap((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map((row) => notebookOrigin(table, row)))
  const completed = new Map(tables.includes(ARCHIVE)
    ? db.prepare(`SELECT source_table, original_id, content_digest FROM ${ARCHIVE}`).all()
      .map((row) => [`${row.source_table}/${row.original_id}`, row.content_digest]) : [])
  const overrides = reviewerOptions(reviewed, new Map(origins.map((origin) => [origin.key, origin])), completed)
  const histories = historyIndex(db)
  const checks = []
  const settings = parse(db.prepare("SELECT value FROM config WHERE key = 'settings'").get()?.value) ?? {}
  const bindings = normalizeProjectBindings(settings.enhancement?.projectBindings)
  const protectedRows = []
  const exclusions = {}
  const candidates = []
  const summary = {
    migrated: 0, aliases: 0, crossTableRowsArchived: 0, conflictingIds: 0, resolvedIds: 0, companions: 0,
    owned: 0, personal: 0, pending: 0, byCategory: {}, byRetention: {}, exclusions,
  }

  for (const group of groupBy(origins, (origin) => origin.id).values()) {
    for (const origin of group) {
      const history = histories.get(origin.id) ?? []
      const exact = history.filter(({ after }) => after?.id === origin.id && after.title === origin.title
        && (origin.details.version === undefined || origin.details.version === after.version)
        && after.contentTruncated !== true && after.content === origin.body)
      const auditedSource = agreedSource(exact)
      origin.source = origin.details.source ?? auditedSource
      origin.reason = protectedReason({ ...origin, item: { ...origin.raw, ...origin.details }, governed: ids, history })
      origin.hint = sourceCoordinates({ source: origin.source, auditedSource, sessionId: origin.source?.sessionId ?? origin.row.session_id })
      origin.reviewed = overrides.get(origin.key)
    }
    const reason = group.find((origin) => origin.reason)?.reason
    if (reason) {
      exclusions[reason] = (exclusions[reason] ?? 0) + group.length
      if (group.some((origin) => origin.reviewed && !completed.has(origin.key))) throw new Error('Reviewed assignment would alter a protected entry')
      protectedRows.push(...group)
      continue
    }
    if (group.every((origin) => completed.has(origin.key) || origin.details.migration?.version === 1)) continue
    if (group.some((origin) => completed.has(origin.key) || origin.details.migration?.version === 1)) {
      throw new Error('A new physical row conflicts with a previously migrated entry')
    }
    for (const origin of group) {
      if (origin.hint.sessionId) checks.push({ hint: origin.hint, quote: origin.source?.quote })
    }
    candidates.push(group)
  }
  if (sessions && checks.length) verifySessionSources(sessions, checks)
  const canonicals = []
  for (const group of candidates) {
    for (const origin of group) {
      origin.owner = ownerFor(origin, origin.reviewed, bindings)
      origin.category = categoryFor(origin, origin.owner, origin.reviewed)
    }
    group.sort(rank)
    const preferred = group.filter((origin) => origin.reviewed?.preferVariant)
    const chosen = preferred[0] ?? group[0]
    const knownOwners = ordered(group.filter((origin) => origin.owner).map((origin) => serialize(origin.owner)))
    const hasPersonal = group.some((origin) => origin.reviewed?.placement === 'personal')
    const ownershipConflict = knownOwners.length > 1 || (hasPersonal && knownOwners.length > 0)
    const contentConflict = group.some((origin) => origin.digest !== chosen.digest)
    if (preferred.length && (preferred.length !== 1 || ownershipConflict || !contentConflict)) {
      throw new Error('Reviewed selection must resolve one content conflict within the same ownership')
    }
    chosen.resolved = preferred.length === 1
    chosen.conflict = ownershipConflict || (contentConflict && !chosen.resolved)
    if (chosen.resolved) summary.resolvedIds += 1
    if (chosen.conflict) {
      if (group.some((origin) => origin.reviewed?.retain)) throw new Error('Cannot retain a conflicting legacy ID')
      chosen.owner = null
      chosen.category = 'reference'
      summary.conflictingIds += 1
    } else {
      chosen.owner = knownOwners.length === 1 ? parse(knownOwners[0]) : null
      if (!chosen.reviewed?.category) chosen.category = categoryFor(chosen, chosen.owner, chosen.reviewed)
    }
    chosen.placement = placementFor(chosen.owner, hasPersonal ? { placement: 'personal' } : chosen.reviewed, chosen.conflict)
    if (chosen.reviewed?.historical) chosen.status = 'archived'
    chosen.physicalRows = group
    canonicals.push(chosen)
    summary.crossTableRowsArchived += group.length - 1
  }

  const anchors = consolidate(canonicals)
  const occupied = new Set(origins.map((origin) => origin.id))
  for (const entry of anchors) {
    const { anchor, aliases } = entry
    const { owner, category, reviewed } = anchor
    summary.byCategory[category] = (summary.byCategory[category] ?? 0) + 1
    summary.migrated += 1
    summary.aliases += aliases.length
    if (owner) summary.owned += 1
    else summary[anchor.placement] += 1
    if (reviewed?.retain) {
      if (anchor.status !== 'active' || anchor.row.type !== 'memory') throw new Error('Only active long-term memory can be retained')
      const value = reviewed.pointerText ?? anchor.body
      if (/[\r\n]/u.test(value.trim()) || [...value.trim()].length > 200 || !value.trim()) {
        throw new Error('Retained entry needs a single line of at most 200 characters')
      }
      if (reviewed.pointerText !== undefined) {
        const id = `legacy_detail_${hash(serialize([anchor.id, anchor.digest])).slice(0, 24)}`
        if (occupied.has(id)) throw new Error('Legacy detail ID collision')
        occupied.add(id)
        entry.detailId = id
        summary.companions += 1
      }
      const refs = ordered([...refsFrom(anchor).filter((ref) => ref !== anchor.id), ...(entry.detailId ? [entry.detailId] : [])])
      if (['rule', 'todo'].includes(reviewed.retention) && (refs.length < 1 || refs.length > 2)) {
        throw new Error('Retained rule/spec or todo needs one or two detail references')
      }
      summary.byRetention[reviewed.retention] = (summary.byRetention[reviewed.retention] ?? 0) + 1
    }
  }
  return { anchors, protectedRows, tables, summary }
}

function stableConfig(db) {
  return rowsHash(db.prepare("SELECT * FROM config WHERE key != 'itemIndexPending'").all())
}

function evidence(origin) {
  const { sessionId, kind, turn, seq, quoteDigest, verification, workspace, workspaceSource, workspaceConflict } = origin.hint
  return {
    table: origin.table, id: origin.id, digest: origin.digest, notebook: origin.details.notebook ?? origin.legacyNotebook,
    sessionId, kind, turn, seq, quoteDigest, verification,
    observedWorkspace: workspace, workspaceSource, workspaceConflict,
  }
}

const refsFrom = (origin) => ordered(origin.physicalRows.flatMap((member) => strings(member.details.refs)))

function migratedSource(original, owner) {
  return {
    kind: 'legacy', ...original,
    workspace: owner?.workspace ?? null, scopeUnassigned: !owner,
    profile: owner?.profile, projectId: owner?.projectId,
  }
}

function persist(db, planned) {
  const { anchors, protectedRows, tables } = planned
  if (!anchors.length) return
  const before = rowHashes(db, tables)
  const beforeConfig = stableConfig(db)
  db.exec(`CREATE TABLE IF NOT EXISTS ${ARCHIVE} (
    source_table TEXT NOT NULL, original_id TEXT NOT NULL, canonical_id TEXT NOT NULL,
    content_digest TEXT NOT NULL, row_digest TEXT NOT NULL, original_row TEXT NOT NULL,
    PRIMARY KEY (source_table, original_id)
  )`)
  const archive = db.prepare(`INSERT INTO ${ARCHIVE} VALUES (?, ?, ?, ?, ?, ?)`)
  const insert = db.prepare(`INSERT INTO memories
    (id, layer, type, title, content, metadata, created_at, updated_at, last_accessed, access_count,
      importance_score, confidence, freshness_period, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const replace = (origin, metadata, {
    id = origin.id, title = origin.title, content = origin.body, type = 'note', status = origin.status,
  } = {}) => {
    const { row, raw } = origin
    insert.run(id, origin.layer, type, title, content, serialize(metadata), origin.createdAt, origin.updatedAt,
      row.last_accessed ?? row.last_used ?? origin.details.lastAccessAt ?? origin.updatedAt,
      row.access_count ?? row.usage_count ?? origin.details.accessCount ?? 0,
      row.importance_score ?? row.importance ?? raw?.importance ?? 0.5, row.confidence ?? null,
      row.freshness_period ?? (Number.isInteger(origin.details.ttlDays) ? origin.details.ttlDays * 86400 : null), status)
  }
  for (const { anchor, aliases, detailId } of anchors) {
    const originals = [anchor, ...aliases]
    const origins = originals.flatMap((origin) => origin.physicalRows)
    for (const original of origins) {
      const serialized = serialize(original.row)
      archive.run(original.table, original.id, anchor.id, original.digest, hash(serialized), serialized)
      db.prepare(`DELETE FROM ${original.table} WHERE id = ?`).run(original.id)
    }
    const { owner, category, reviewed } = anchor
    const migration = {
      version: 1, category, kind: category, projectId: owner?.projectId ?? null, profile: owner?.profile ?? null,
      workspace: owner?.workspace ?? null, needsReview: anchor.placement === 'pending', placement: anchor.placement,
      ownership: owner && (reviewed?.workspace ? 'reviewed' : 'historical-source'),
      payload: legacyPayload(anchor, category, reviewed), aliasIds: aliases.map(({ id }) => id),
      origins: origins.map(evidence), ...(anchor.conflict && { conflict: true }),
      ...(anchor.resolved && { chosenOrigin: { table: anchor.table, id: anchor.id, digest: anchor.digest } }),
      ...(reviewed?.historical && { historical: true }),
    }
    const source = migratedSource(anchor.source, owner)
    const tags = ordered(originals.flatMap((origin) => origin.physicalRows.flatMap((row) => row.tags)))
    const refs = ordered(originals.flatMap(refsFrom).filter((ref) => ref !== anchor.id))
    const metadata = {
      ...anchor.details, source, tags, refs, notebook: category, migration,
      ...(anchor.details.duplicateOf && { duplicateOf: anchor.details.duplicateOf }),
    }
    if (aliases.some((alias) => alias.id === anchor.details.duplicateOf)) delete metadata.duplicateOf
    if (reviewed?.retain) {
      metadata.notebook = null
      if (detailId) metadata.refs = ordered([...metadata.refs, detailId])
      if (reviewed.retention === 'rule' || reviewed.retention === 'todo') metadata.indexMode = true
      metadata.migration = {
        ...migration, retention: reviewed.retention,
        ...(detailId && { payload: { title: reviewed.pointerTitle?.trim() ?? anchor.title, summary: reviewed.pointerText.trim() } }),
      }
    }
    replace(anchor, metadata, {
      title: reviewed?.pointerTitle?.trim() ?? anchor.title,
      content: reviewed?.pointerText?.trim() ?? anchor.body,
      type: reviewed?.retain ? 'memory' : 'note',
    })
    if (detailId) {
      const detail = {
        ...metadata, notebook: category, indexMode: false, refs,
        migration: { ...migration, aliasIds: [], detailOf: anchor.id, ...(reviewed.detailHistorical && { historical: true }) },
      }
      delete detail.duplicateOf
      delete detail.supersededBy
      replace(anchor, detail, { id: detailId, status: reviewed.detailHistorical ? 'archived' : anchor.status })
    }
    for (const alias of aliases) {
      replace(alias, {
        ...alias.details, source: migratedSource(alias.source, owner), notebook: category, tags: alias.tags, refs: refsFrom(alias),
        duplicateOf: anchor.id,
        migration: {
          ...migration, chosenOrigin: undefined, aliasIds: [], historical: alias.reviewed?.historical,
          payload: legacyPayload(alias, category, alias.reviewed),
          origins: alias.physicalRows.map(evidence), canonicalId: anchor.id,
        },
      }, { status: 'archived' })
    }
  }
  const now = new Date().toISOString()
  // Go startup rebuilds FTS, semantic vectors and filter metadata from the new rows.
  db.prepare(`INSERT INTO config (key, value, updated_at) VALUES ('itemIndexPending', 'true', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(now)
  for (const origin of protectedRows) {
    if (serialize(db.prepare(`SELECT * FROM ${origin.table} WHERE id = ?`).get(origin.id)) !== serialize(origin.row)) {
      throw new Error('Migration modified a protected memory row')
    }
  }
  const after = rowHashes(db, tables)
  if (stableConfig(db) !== beforeConfig || Object.keys(before).some((table) =>
    !TABLES.includes(table) && !['config', 'snapshot_revision', ARCHIVE].includes(table) && after[table] !== before[table])) {
    throw new Error('Migration modified history, governed rows, relationships, or unrelated configuration')
  }
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Migrated database integrity check failed')
}

function validateBackup(db, backupPath) {
  db.prepare('VACUUM INTO ?').run(backupPath)
  const backup = new DatabaseSync(backupPath, { readOnly: true })
  try {
    if (backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup integrity check failed')
    return rowHashes(backup, tableNames(backup))
  } finally {
    backup.close()
  }
}

function diagnostics(db) {
  const physical = TABLES.flatMap((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => notebookOrigin(table, row)))
  const ids = new Set(physical.map(({ id }) => id))
  const activeLong = physical.filter((origin) => origin.row.type === 'memory' && origin.status === 'active')
  const references = physical.flatMap((origin) => strings(origin.details.refs))
  return {
    physical: physical.length, logical: ids.size,
    activeLong: activeLong.length, activeLongOver200: activeLong.filter(({ body }) => [...body].length > 200).length,
    duplicatePhysicalIds: physical.length - ids.size,
    inertAliases: physical.filter(({ details }) => Boolean(details.migration?.canonicalId)).length,
    brokenRefs: references.filter((id) => !ids.has(id)).length,
  }
}

export function migrateNotebooks(sourcePath, { backupPath, sessions = null, reviewed = {}, apply = false } = {}) {
  if (apply !== Boolean(backupPath) || !existsSync(sourcePath) || (backupPath && existsSync(backupPath))) throw new Error(USAGE)
  const db = new DatabaseSync(sourcePath, { readOnly: !apply })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const backup = apply ? validateBackup(db, backupPath) : null
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      if (backup && serialize(backup) !== serialize(rowHashes(db, tableNames(db)))) {
        throw new Error('Database changed while backing up. Pause all writers and choose a new backup path.')
      }
      const before = diagnostics(db)
      const migration = plan(db, { sessions, reviewed })
      if (apply) persist(db, migration)
      const after = apply ? diagnostics(db) : null
      if (after && after.brokenRefs > before.brokenRefs) throw new Error('Migration introduced unresolved references')
      db.exec('COMMIT')
      return {
        mode: apply ? 'apply' : 'dry-run', changed: Boolean(apply && migration.anchors.length), backupPath: backupPath ?? null,
        before, ...migration.summary, after,
      }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}

function main() {
  const [source, ...args] = process.argv.slice(2)
  const flags = new Map()
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (!['--sessions', '--reviewed', '--apply', '--backup'].includes(flag) || flags.has(flag)) throw new Error(USAGE)
    const value = flag === '--apply' ? true : args[++index]
    if (!value || (typeof value === 'string' && value.startsWith('--'))) throw new Error(USAGE)
    flags.set(flag, value)
  }
  if (!source || source.startsWith('--') || flags.has('--apply') !== flags.has('--backup')) throw new Error(USAGE)
  const pathFor = (flag) => flags.has(flag) ? resolve(flags.get(flag)) : undefined
  const reviewPath = pathFor('--reviewed')
  console.log(JSON.stringify(migrateNotebooks(resolve(source), {
    apply: flags.has('--apply'), backupPath: pathFor('--backup'), sessions: pathFor('--sessions'),
    reviewed: reviewPath === undefined ? {} : JSON.parse(readFileSync(reviewPath, 'utf8').replace(/^\uFEFF/u, '')),
  }), null, 2))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main()
