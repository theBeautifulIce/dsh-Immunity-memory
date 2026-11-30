import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const dir = mkdtempSync(join(tmpdir(), 'memory-legacy-optimize-'))
const source = join(dir, 'legacy.sqlite3')
const backup = join(dir, 'backup.sqlite3')
try {
  const db = new DatabaseSync(source)
  try {
    db.exec(`
      CREATE TABLE memories (id TEXT, layer TEXT, type TEXT, title TEXT, content TEXT, status TEXT, metadata TEXT);
      CREATE TABLE events (id TEXT, title TEXT, summary TEXT, content TEXT, session_id TEXT);
      CREATE TABLE assets (id TEXT, name TEXT, description TEXT, data TEXT);
      CREATE TABLE changelog (id INTEGER, timestamp TEXT, session_id TEXT, operation TEXT, change_details TEXT);
      CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO memories VALUES
        ('fixed-collision','L0','memory','Fixed','protected record','active','{}'),
        ('mixed-content','L4','note','Shared title','different original','active','{"notebook":"asset","source":{"workspace":"D:/synthetic-a","sessionId":"a"}}'),
        ('same-source','L4','note','Exact title','exact original','active','{"notebook":"asset"}'),
        ('mixed-source','L4','note','Same title','same content','active','{"notebook":"asset","source":{"workspace":"D:/synthetic-a","sessionId":"a"}}');
      INSERT INTO assets VALUES
        ('fixed-collision','Mirror','unprotected copy','{}'),
        ('mixed-content','Shared title','another original','{"status":"active","source":{"workspace":"D:/synthetic-b","sessionId":"b"}}'),
        ('same-source','Exact title','exact original','{"status":"active"}'),
        ('mixed-source','Same title','same content','{"status":"active","source":{"workspace":"D:/synthetic-b","sessionId":"b"}}');
      INSERT INTO events VALUES ('mixed-content','Third title','third original','third original','c');
    `)
  } finally {
    db.close()
  }
  const script = fileURLToPath(new URL('../scripts/optimize-legacy-memory.mjs', import.meta.url))
  const run = (...flags) => JSON.parse(execFileSync(process.execPath, [script, source, ...flags], { encoding: 'utf8' }))
  const dryRun = run()
  assert.equal(dryRun.projected, 3)
  assert.equal(dryRun.collisions, 2)
  assert.deepEqual(dryRun.excluded, { immutable: 1 })
  const applied = run('--apply', '--backup', backup)
  assert.equal(applied.changed, true)
  assert.equal(applied.baseline.sha256, dryRun.baseline.sha256)
  const first = new DatabaseSync(backup, { readOnly: true })
  const optimized = new DatabaseSync(source, { readOnly: true })
  try {
    for (const table of ['memories', 'assets', 'events', 'config', 'changelog']) {
      assert.deepEqual(optimized.prepare(`SELECT * FROM ${table} ORDER BY id`.replace('config ORDER BY id', 'config ORDER BY key')).all(),
        first.prepare(`SELECT * FROM ${table} ORDER BY id`.replace('config ORDER BY id', 'config ORDER BY key')).all())
    }
    const { entries } = JSON.parse(optimized.prepare('SELECT payload FROM legacy_memory_review WHERE id = 1').get().payload)
    assert.equal(new Set(entries.map(({ itemId }) => itemId)).size, 3)
    assert.equal(entries.some(({ itemId }) => itemId === 'fixed-collision'), false)
    const [body, provenance] = ['mixed-content', 'mixed-source'].map((id) => entries.find(({ itemId }) => itemId === id))
    assert.deepEqual(body.missing, ['collision', 'evidence', 'project'])
    assert.deepEqual(provenance.sourceHint, { verification: 'unknown' })
    assert.equal(body.collision.rows, 3)
    assert.equal(provenance.collision.digests.length, 1)
    assert.equal(entries.find(({ itemId }) => itemId === 'same-source').collision, undefined)
  } finally {
    first.close()
    optimized.close()
  }
  assert.equal(run('--apply', '--backup', join(dir, 'again.sqlite3')).changed, false)
  console.log('Legacy optimizer preserves physical rows and marks duplicate-ID collisions once')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
