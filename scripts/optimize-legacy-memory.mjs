import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { loadSqlite } from '../packages/memory-plugin/lib/sqlite.js'
import { layerInfo } from '../packages/memory-plugin/lib/settings.js'
import { canonicalWorkspace } from '../packages/memory-plugin/lib/read-scope.js'

const { DatabaseSync } = loadSqlite()
const usage = 'node scripts/optimize-legacy-memory.mjs <memory.sqlite3> [--sessions <root>] [--apply --backup <new-backup.sqlite3>]'
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main()

function main() {
  const [source, ...args] = process.argv.slice(2)
  const flags = new Map()
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (!['--apply', '--backup', '--sessions'].includes(flag) || flags.has(flag)) throw new Error(usage)
    const value = flag === '--apply' ? true : args[++index]
    if (!value || (typeof value === 'string' && value.startsWith('--'))) throw new Error(usage)
    flags.set(flag, value)
  }
  const apply = flags.has('--apply')
  if (!source || apply !== flags.has('--backup')) throw new Error(usage)
  const sourcePath = resolve(source)
  if (!existsSync(sourcePath)) throw new Error('Memory database does not exist')
  const backupPath = apply ? resolve(flags.get('--backup')) : null
  if (backupPath && existsSync(backupPath)) throw new Error('Choose a new backup file')
  const sessionsRoot = flags.has('--sessions') ? resolve(flags.get('--sessions')) : null

  const db = new DatabaseSync(sourcePath, { readOnly: !apply })
  try {
    if (apply) db.exec('PRAGMA busy_timeout = 5000')
    let backup
    let projection
    let originalRows
    if (apply) {
      db.prepare('VACUUM INTO ?').run(backupPath)
      const copy = new DatabaseSync(backupPath, { readOnly: true })
      try {
        if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
          throw new Error('Backup integrity check failed')
        }
        backup = inventory(copy)
        originalRows = inventory(copy, { excludeProjection: true })
        projection = plan(copy, backup.tables, sessionsRoot)
      } finally {
        copy.close()
      }
    }
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const baseline = inventory(db)
      if (backup && backup.sha256 !== baseline.sha256) {
        throw new Error('The database changed while backing it up. Pause writers and retry with a new backup path.')
      }
      const row = db.prepare("SELECT value FROM config WHERE key = 'meta'").get()
      const meta = row ? JSON.parse(row.value) : {}
      if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Unsupported legacy metadata')
      const { entries, excluded } = projection ?? plan(db, baseline.tables, sessionsRoot)
      const projected = { version: 1, entries }
      const existing = baseline.tables.legacy_memory_review
        ? db.prepare('SELECT payload FROM legacy_memory_review WHERE id = 1').get()?.payload : undefined
      const changed = existing !== JSON.stringify(projected)
      if (apply && changed) {
        db.exec(`CREATE TABLE IF NOT EXISTS legacy_memory_review (
          id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL, updated_at TEXT NOT NULL
        )`)
        db.prepare(`INSERT INTO legacy_memory_review (id, payload, updated_at) VALUES (1, ?, ?)
          ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
          .run(JSON.stringify(projected), new Date().toISOString())
        const verification = inventory(db, { excludeProjection: true })
        if (verification.sha256 !== originalRows.sha256) {
          throw new Error('Original rows changed during optimization')
        }
      }
      db.exec('COMMIT')
      console.log(JSON.stringify({
        mode: apply ? 'apply' : 'dry-run', changed: apply && changed, backupPath,
        baseline, excluded, projected: entries.length,
        collisions: entries.filter((entry) => entry.collision).length,
        recoveredSessionWorkspaces: entries.filter((entry) => entry.sourceHint.workspaceSource === 'session-header').length,
        verifiedQuotes: entries.filter((entry) => entry.sourceHint.verification === 'verified').length,
        needsReview: Object.fromEntries(['location', 'project', 'evidence'].map((field) => [
          field, entries.filter((entry) => entry.missing.includes(field)).length,
        ])),
      }, null, 2))
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}

function decode(value) {
  if (value === undefined || value === null) return undefined
  try { return JSON.parse(value) } catch { return undefined }
}

function inventory(database, { excludeProjection = false } = {}) {
  const hash = createHash('sha256')
  const tables = {}
  const available = new Set(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    .map((row) => row.name))
  const tracked = ['memories', 'events', 'assets', 'relationships', 'changelog', 'config',
    'orchestra_memory_attempts', 'orchestra_memory_batches', 'orchestra_memory_receipts',
    'schema_migrations', 'service_migrations', 'legacy_memory_review']
  for (const table of tracked) {
    if ((excludeProjection && table === 'legacy_memory_review') || !available.has(table)) continue
    const rows = database.prepare(`SELECT * FROM ${table}`).all()
      .map((row) => JSON.stringify(row)).sort()
    const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    tables[table] = { count: rows.length, sha256: digest }
    hash.update(`${table}:${digest}\n`)
  }
  return { tables, sha256: hash.digest('hex') }
}

function plan(database, tables, sessionsRoot) {
  const governed = new Set(tables.orchestra_memory_receipts
    ? database.prepare('SELECT applied_item_id FROM orchestra_memory_receipts').all().map((row) => row.applied_item_id)
    : [])
  const excluded = {}
  const entries = []
  const sourceChecks = []
  const byId = new Map()
  const histories = new Map()
  const changes = database.prepare(`SELECT timestamp, session_id, change_details
    FROM changelog WHERE operation = 'change' ORDER BY timestamp, id`).all()
  for (const row of changes) {
    const change = decode(row.change_details)
    if (typeof change?.itemId !== 'string') continue
    const history = histories.get(change.itemId) ?? []
    history.push({ ...change, at: row.timestamp, sessionId: row.session_id })
    histories.set(change.itemId, history)
  }
  const candidates = [
    [null, database.prepare('SELECT id, layer, type, title, content, status, metadata AS data FROM memories')],
    ['daily', database.prepare('SELECT id, title, summary, content, content AS data, session_id FROM events')],
    ['asset', database.prepare('SELECT id, name AS title, description AS content, data FROM assets')],
  ]
  for (const [legacyNotebook, statement] of candidates) {
    for (const row of statement.all()) {
      const raw = decode(row.data)
      const item = raw?.itemDetails ?? raw ?? {}
      const layer = row.layer ?? item.layer ?? (legacyNotebook === 'asset' ? 'L4' : 'L5')
      const history = histories.get(row.id) ?? []
      const sessionId = item.source?.sessionId ?? row.session_id
      const body = legacyNotebook === 'daily' && typeof raw?.content === 'string'
        && (raw?.itemDetails || raw.content === row.summary) ? raw.content : row.content || row.summary
      const exact = history.filter(({ after }) => after?.id === row.id && after.title === row.title
        && (item.version === undefined || item.version === after.version)
        && after.contentTruncated !== true && after.content === body)
      const auditedSource = agreedSource(exact)
      const source = item.source ?? auditedSource
      const reason = protectedReason({ row, item, source, layer, governed, legacyNotebook, history })
      const notebook = legacyNotebook ?? item.notebook ?? (row.type === 'note' ? 'memory' : null)
      const sourceHint = sourceCoordinates({ source, sessionId, auditedSource })
      const archived = row.status ?? item.status ?? exact.at(-1)?.after?.status ?? 'unknown'
      const group = byId.get(row.id) ?? []
      group.push({
        entry: {
          itemId: row.id, notebook, status: archived, state: 'needsReview', missing: [], sourceHint,
          itemDigest: createHash('sha256').update(`${row.title ?? ''}\0${body ?? ''}`).digest('hex'),
          ...(exact.length && { auditHint: { at: exact.at(-1).at, itemVersion: exact.at(-1).after.version } }),
        },
        reason, quote: source?.quote,
      })
      byId.set(row.id, group)
    }
  }
  for (const [itemId, group] of byId) {
    const reason = ['governed', 'immutable', 'fixed', 'template', 'managed'].find((reason) => group.some((row) => row.reason === reason))
    if (reason) {
      excluded[reason] = (excluded[reason] ?? 0) + 1
      continue
    }
    const [{ entry, quote }] = group
    const disagree = group.some(({ entry: other }) => other.itemDigest !== entry.itemDigest
      || other.notebook !== entry.notebook || other.status !== entry.status
      || JSON.stringify(other.sourceHint) !== JSON.stringify(entry.sourceHint))
    if (disagree) {
      entries.push({
        itemId, notebook: group.every(({ entry: other }) => other.notebook === entry.notebook) ? entry.notebook : null,
        status: 'unknown', state: 'needsReview', missing: ['collision'], sourceHint: { verification: 'unknown' },
        collision: { rows: group.length, digests: [...new Set(group.map(({ entry }) => entry.itemDigest))].sort() },
      })
      continue
    }
    entries.push(entry)
    if (entry.sourceHint.sessionId) sourceChecks.push({ hint: entry.sourceHint, quote })
  }
  if (sessionsRoot) verifySessionSources(sessionsRoot, sourceChecks)
  for (const entry of entries) {
    if (entry.sourceHint.verification !== 'verified') entry.missing.push('evidence')
    if (!entry.sourceHint.workspace) entry.missing.push('project')
    if (entry.notebook === 'asset') entry.missing.push('location')
  }
  return { entries: entries.sort((left, right) => left.itemId.localeCompare(right.itemId)), excluded }
}

export function protectedReason({ row, item, source, layer, governed, legacyNotebook, history }) {
  if (governed.has(row.id) || source?.orchestra || row.id.startsWith('orch_')) return 'governed'
  if (layerInfo(layer).immutable || !/^L[0-7]$/.test(layer)) return 'immutable'
  if (item.pinned || item.fixed || item.immutable || item.consolidated || item.consolidatedFrom
      || ['fixed', 'consolidated'].includes(row.status ?? item.status)
      || history.some((change) => change.before?.pinned === true || change.after?.pinned === true
        || /^consolidat/.test(change.operation ?? '') || change.after?.fixed === true)) return 'fixed'
  if (row.id.startsWith('template:') || item.templateId || item.template || source?.kind === 'template') return 'template'
  if (item.record || (!legacyNotebook && !['memory', 'note'].includes(row.type))) return 'managed'
  return null
}

export function agreedSource(events) {
  const candidates = events.map((row) => row.after?.source).filter((source) =>
    source && typeof source === 'object' && !Array.isArray(source))
  if (candidates.length === 0 || candidates.some((candidate) =>
    JSON.stringify(candidate) !== JSON.stringify(candidates[0]))) return undefined
  return candidates[0]
}

export function sourceCoordinates({ source, sessionId, auditedSource }) {
  const hint = { verification: 'unknown' }
  if (source) hint.origin = source === auditedSource ? 'exact-audit' : 'stored-source'
  if (typeof source?.workspace === 'string' && source.workspace.trim() !== '') hint.workspace = canonicalWorkspace(source.workspace)
  if (typeof sessionId === 'string' && sessionId.trim() !== '') hint.sessionId = sessionId
  if (typeof source?.kind === 'string') hint.kind = source.kind
  if (Number.isSafeInteger(source?.turn) && source.turn >= 0) hint.turn = source.turn
  if (typeof source?.quote === 'string' && source.quote.trim() !== '' && hint.sessionId) {
    hint.quoteDigest = createHash('sha256').update(source.quote).digest('hex')
  }
  return hint
}

export function verifySessionSources(root, checks) {
  const targets = new Map()
  for (const input of checks) {
    const inputs = targets.get(input.hint.sessionId) ?? []
    inputs.push(input)
    targets.set(input.hint.sessionId, inputs)
  }
  const resolved = new Map()
  const ambiguous = new Set()
  const dirs = [root]
  // Session names are opaque. Only a matching first-row header can bind a source.
  while (dirs.length) {
    const dir = dirs.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        dirs.push(path)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.zstd')) continue
      let rows
      try {
        if (statSync(path).size > 32 * 1024 * 1024) continue
        const jsonl = zstdDecompressSync(readFileSync(path), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8')
        rows = jsonl.split(/\r?\n/)
      } catch {
        continue
      }
      const header = decode(rows[0])
      if (header?.type !== 'session' || !targets.has(header.id) || typeof header.cwd !== 'string'
          || (!isAbsolute(header.cwd) && !win32.isAbsolute(header.cwd))) continue
      if (resolved.has(header.id)) {
        ambiguous.add(header.id)
        continue
      }
      const workspace = canonicalWorkspace(header.cwd)
      const quotes = new Map()
      for (const line of rows.slice(1)) {
        const event = decode(line)
        if (event?.type !== 'user/message' || event.data?.role !== 'user' || event.data?.source?.kind !== 'user'
            || !Number.isSafeInteger(event.seq) || event.seq < 0 || !Array.isArray(event.data.content)
            || header.isSeeded === true || Number(header.delegationDepth) > 0 || header.origin?.startsWith('subagent')) continue
        const texts = event.data.content.filter((part) => part?.type === 'text' && typeof part.text === 'string')
          .map((part) => part.text)
        if (texts.length === 0) continue
        for (const text of new Set([texts.join('\n'), ...texts])) {
          if (quotes.has(text)) quotes.set(text, null)
          else quotes.set(text, event.seq)
        }
      }
      resolved.set(header.id, { workspace, quotes })
    }
  }
  for (const [id, inputs] of targets) {
    const located = resolved.get(id)
    if (!located || ambiguous.has(id)) continue
    for (const { hint, quote } of inputs) {
      if (hint.workspace && hint.workspace !== located.workspace) {
        hint.workspaceConflict = true
        continue
      }
      if (!hint.workspace && located.workspace) {
        hint.workspace = located.workspace
        hint.workspaceSource = 'session-header'
      }
      const seq = hint.quoteDigest ? located.quotes.get(quote) : null
      if (Number.isSafeInteger(seq)) {
        hint.seq = seq
        hint.verification = 'verified'
      }
    }
  }
}
