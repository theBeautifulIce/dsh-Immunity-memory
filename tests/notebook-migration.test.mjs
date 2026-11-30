import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { canonicalWorkspace, hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { DB_FILE, createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'
import { migrateNotebooks, notebookOrigin } from '../scripts/migrate-notebooks.mjs'

const dir = mkdtempSync(join(tmpdir(), 'memory-notebook-migration-'))
const path = join(dir, DB_FILE)
const local = resolve(dir, 'local')
const foreign = resolve(dir, 'foreign')
const now = '2026-01-01T00:00:00.000Z'
const settings = normalizeSettings({ storage: { dir, engine: 'sqlite' }, enhancement: { mode: 'scoped' } })
const backend = () => createSqliteStore({}, () => {}, () => settings)

try {
  const initial = backend()
  initial.read()
  initial.close()
  const db = new DatabaseSync(path)
  try {
    const insert = db.prepare(`INSERT INTO memories
      (id, layer, type, title, content, metadata, created_at, updated_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')`)
    const origin = (id, title, body, source, type = 'note', layer = 'L4', rest = {}) =>
      insert.run(id, layer, type, title, body, JSON.stringify({ ...(source && { source }), ...rest }), now, now)
    const source = (workspace, quote) => ({ kind: 'user', workspace, quote })
    origin('fixed', 'Fixed', 'Keep byte-for-byte.', null, 'memory', 'L3')
    origin('pinned', 'Pinned', 'Keep byte-for-byte.', null, 'memory', 'L4', { pinned: true })
    origin('receipt', 'Governed', 'Keep byte-for-byte.', null, 'memory')
    origin('policy', 'Policy', 'Prior edition.', null)
    origin('policy-copy', 'Policy', 'Reviewed current edition.', null)
    origin('alpha', 'Project work', 'Reviewed work.', source(local, 'canonical quote'), 'memory')
    origin('alpha-copy', 'Project work', 'Reviewed work.\r\n', source(local, 'alias quote'))
    origin('alpha-placeholder', 'Project work', 'Incomplete draft.', source(local, 'placeholder quote'))
    origin('foreign-copy', 'Project work', 'Reviewed work.', source(foreign))
    origin('pointer', 'Old title', 'Old project snapshot.\nThe complete history stays available.', source(local), 'memory')
    origin('unknown', 'Unowned', 'Unresolved ownership.', null)
    origin('old-pitfall', 'Failure on first run', 'An unstructured but useful diagnosis.', source(local), 'note', 'L4', { notebook: 'pitfall' })
    db.prepare(`INSERT INTO assets (id, asset_type, name, description, created_at)
      VALUES ('policy', 'notebook', 'Policy', 'Reviewed current edition.', ?)`).run(now)
    db.exec(`CREATE TABLE orchestra_memory_receipts (applied_item_id TEXT PRIMARY KEY, content_hash TEXT);
      INSERT INTO orchestra_memory_receipts VALUES ('receipt', 'integrity');
      INSERT INTO relationships VALUES ('legacy-edge', 'alpha-copy', 'policy', 'manual', 1, '${now}', '{}')`)
  } finally {
    db.close()
  }

  const lookup = new DatabaseSync(path, { readOnly: true })
  let reviewed
  try {
    const write = (table, id, values) => [`${table}/${id}`, {
      digest: notebookOrigin(table, lookup.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)).digest,
      ...values,
    }]
    reviewed = Object.fromEntries([
      write('memories', 'policy', { category: 'reference', placement: 'personal' }),
      write('assets', 'policy', { category: 'reference', placement: 'personal', preferVariant: true }),
      write('memories', 'policy-copy', { category: 'reference', placement: 'personal' }),
      write('memories', 'alpha-placeholder', { workspace: local, duplicateOf: 'alpha' }),
      write('memories', 'pointer', {
        retain: true, retention: 'todo', pointerTitle: 'Current work', pointerText: 'Continue the verified project task.',
        detailHistorical: true,
      }),
    ])
  } finally {
    lookup.close()
  }

  const unsafe = { ...reviewed, 'memories/alpha-placeholder': { ...reviewed['memories/alpha-placeholder'], duplicateOf: 'foreign-copy' } }
  assert.throws(() => migrateNotebooks(path, { reviewed: unsafe }), /same scope and category/)
  assert.throws(() => migrateNotebooks(path, { reviewed: { ...reviewed, 'memories/policy': {
    ...reviewed['memories/policy'], digest: '0'.repeat(64),
  } } }), /no longer matches/)
  const dryRun = migrateNotebooks(path, { reviewed })
  assert.equal(dryRun.changed, false)
  assert.equal(dryRun.pending, 1)
  assert.equal(dryRun.aliases, 3)
  assert.equal(dryRun.resolvedIds, 1)
  assert.equal(dryRun.companions, 1)

  const backupPath = join(dir, 'backup.sqlite3')
  const applied = migrateNotebooks(path, { reviewed, apply: true, backupPath })
  assert.equal(applied.changed, true)
  assert.equal(applied.after.brokenRefs, 0)
  assert.equal(applied.after.duplicatePhysicalIds, 0)
  assert.equal(migrateNotebooks(path, { reviewed, apply: true, backupPath: join(dir, 'reapply.sqlite3') }).changed, false)

  const before = new DatabaseSync(backupPath, { readOnly: true })
  const after = new DatabaseSync(path, { readOnly: true })
  try {
    const fixedSql = "SELECT * FROM memories WHERE id IN ('fixed', 'pinned', 'receipt') ORDER BY id"
    assert.deepEqual(before.prepare(fixedSql).all(), after.prepare(fixedSql).all())
    for (const table of ['orchestra_memory_receipts', 'relationships', 'changelog']) {
      assert.deepEqual(before.prepare(`SELECT * FROM ${table}`).all(), after.prepare(`SELECT * FROM ${table}`).all())
    }
    const variants = after.prepare("SELECT source_table, original_row FROM notebook_migration_origins WHERE original_id = 'policy'").all()
    assert.equal(variants.length, 2)
    for (const { source_table, original_row } of variants) {
      assert.equal(original_row, JSON.stringify(before.prepare(`SELECT * FROM ${source_table} WHERE id = 'policy'`).get()))
    }
  } finally {
    before.close()
    after.close()
  }

  const store = backend()
  try {
    const engine = await createEngine({ store, initialSettings: settings, getSettings: () => settings, log: () => {} })
    const own = hostScope({ workspace: local, sessionId: 'test' }, settings)
    const other = hostScope({ workspace: foreign, sessionId: 'test' }, settings)
    const canonical = engine.getItem('alpha', own)
    assert.equal(canonical.type, 'note')
    assert.equal(canonical.migration.projectId, canonicalWorkspace(local))
    assert.equal(engine.getItem('alpha', other), undefined)
    assert.equal(engine.getItem('alpha', own).migration.aliasIds, undefined)
    assert.equal(engine.getItem('alpha-copy').source.quote, 'alias quote')
    assert.equal(engine.getItem('alpha-placeholder').content, 'Incomplete draft.')
    assert.equal(engine.getItem('alpha-placeholder').duplicateOf, 'alpha')
    assert.equal(engine.getItem('foreign-copy', other).migration.projectId, canonicalWorkspace(foreign))
    assert.equal(engine.getItem('foreign-copy', own), undefined)
    const policy = engine.getItem('policy')
    assert.equal(policy.content, 'Reviewed current edition.')
    assert.equal(policy.migration.placement, 'personal')
    assert.deepEqual(policy.migration.aliasIds, ['policy-copy'])
    assert.equal(engine.getItem('policy', own), undefined)
    assert.equal(engine.getItem('unknown', own), undefined)
    const pitfall = engine.getItem('old-pitfall', own)
    assert.equal(pitfall.migration.category, 'pitfall')
    assert.equal(pitfall.migration.projectId, canonicalWorkspace(local))
    assert.equal(pitfall.content, 'An unstructured but useful diagnosis.')
    assert.deepEqual(engine.notesIndex({ notebook: 'project', scope: own, limit: 100 }).items.map(({ id }) => id), ['alpha'])
    const adminIds = engine.notesIndex({ notebook: 'reference', includeArchived: true, limit: 100 }).items.map(({ id }) => id)
    assert.equal(adminIds.includes('policy'), true)
    assert.equal(adminIds.includes('policy-copy'), false)
    const pointer = engine.getItem('pointer', own)
    assert.equal(pointer.title, 'Current work')
    assert.equal(pointer.indexMode, true)
    assert.equal(pointer.refs.length, 1)
    const detail = engine.getItem(pointer.refs[0], own)
    assert.equal(detail.status, 'archived')
    assert.match(detail.content, /complete history/)
  } finally {
    store.close()
  }
  console.log('Notebook migration preserves provenance and governed rows, consolidates duplicates, and keeps project scopes isolated')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
