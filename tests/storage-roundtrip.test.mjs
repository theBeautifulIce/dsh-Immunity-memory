import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { zstdCompressSync } from 'node:zlib'
import { test } from 'node:test'
import { createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'
import { createStore } from '../packages/memory-plugin/lib/store.js'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'

const quiet = () => {}
const now = new Date().toISOString()
const fromA = { kind: 'agent', workspace: 'A', sessionId: 'session-a', quote: 'Exact words', rationale: 'Explanation' }
const note = (id, notebook) => ({
  id, notebook, type: 'note', layer: notebook === 'asset' ? 'L4' : 'L5', title: id, content: 'record body',
  status: 'archived', accessCount: 4, importance: 7, version: 3, tags: ['legacy'], refs: ['original'],
  questions: ['Where?'], indexMode: true, pinned: false, createdAt: now, updatedAt: now,
  lastAccessAt: now, ttlDays: 14, expiresAt: now, source: fromA,
  record: { schemaVersion: 2, kind: 'asset', revision: 3, scope: 'project', projectId: 'project-a' },
})

for (const [kind, create] of [['Node SQLite', createSqliteStore], ['JSON', createStore]]) {
  test(`${kind} roundtrips notes, joins receipts atomically and rejects stale saves`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-rt-'))
    const settings = () => ({ storage: { dir, backupKeep: 0 } })
    let first = create(null, quiet, settings)
    let second
    try {
      const entries = [
        note('asset_a', 'asset'), note('daily_a', 'daily'),
        { ...note('event_a', 'event'), record: { schemaVersion: 2, kind: 'event', revision: 3,
          payload: { event: 'Unit inspection', observation: 'The gauge read 12', opinion: 'Confirm on next visit', opinionBy: 'Operator' } } },
        { ...note('pitfall_a', 'pitfall'), record: { schemaVersion: 2, kind: 'pitfall', revision: 3,
          payload: { problem: 'Configuration load failed', solution: 'Rebuild the generated config' } } },
        { ...note('migrated_a', 'project'), record: undefined, type: 'memory',
          source: { ...fromA, projectId: 'project-a' },
          migration: { category: 'project', projectId: 'project-a', profile: 'default', needsReview: false } },
      ]
      const meta = { records: { mutations: { transfer: { itemId: 'asset_a', revision: 3 } } }, capture: { pending: ['p1'] } }
      first.write({ items: entries, meta, audit: [], createdAt: now })
      first.close?.()
      first = create(null, quiet, settings)
      const loaded = first.read()
      assert.deepEqual(loaded.meta, meta)
      for (const expected of entries) {
        const stored = loaded.items.find((item) => item.id === expected.id)
        for (const key of ['source', 'refs', 'record', 'migration', 'notebook', 'questions', 'ttlDays', 'expiresAt', 'version', 'status', 'indexMode']) {
          assert.deepEqual(stored[key], expected[key], `${expected.id}.${key}`)
        }
      }
      second = create(null, quiet, settings)
      const stale = second.read()
      loaded.meta.capture.pending.push('p2')
      first.write(loaded)
      stale.items = []
      assert.throws(() => second.write(stale), { code: 'REVISION_CONFLICT' })
      assert.deepEqual(second.read().meta.capture.pending, ['p1', 'p2'])
      assert.equal(second.read().items.length, entries.length)
    } finally {
      first.close?.()
      second?.close?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

for (const [kind, create] of [['Node SQLite', createSqliteStore], ['JSON', createStore]]) {
  test(`${kind} quarantines duplicate physical rows during settings, writes, and replacement`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-q-'))
    const settings = { storage: { dir, backupKeep: 0 } }
    const makeStore = () => create(null, quiet, () => settings)
    let store = makeStore()
    const id = 'legacy_collision'
    const fixed = { ...note(id, 'asset'), title: 'Original memory', type: 'memory', layer: 'L4', record: undefined }
    const daily = { ...note(id, 'daily'), title: 'Distinct original daily', record: undefined }
    const change = { at: now, action: 'change', kind: 'change', actor: 'user', change: { itemId: id, operation: 'create' } }
    try {
      if (kind === 'JSON') {
        writeFileSync(store.path, JSON.stringify({ items: [fixed, daily], settings, audit: [change], meta: {} }))
      } else {
        store.write({ items: [fixed], settings, audit: [change], meta: {} })
        store.raw().prepare(`INSERT INTO events (id, timestamp, event_type, title, summary, content, tags, session_id)
          VALUES (?, ?, 'daily', ?, ?, ?, '[]', ?)`).run(id, now, daily.title, daily.content, daily.content, 's1')
      }
      const readPhysical = () => kind === 'JSON'
        ? [store.read().items.filter((item) => item.id === id), store.read().audit.filter((entry) => entry.change?.itemId === id)]
        : [
            ...['memories', 'events', 'assets'].map((table) => store.raw().prepare(`SELECT * FROM ${table} WHERE id = ?`).all(id)),
            store.raw().prepare('SELECT * FROM changelog WHERE target_id = ?').all(id),
          ]
      const originals = readPhysical()
      let engine = await createEngine({ store, initialSettings: settings, log: quiet })
      assert.equal(engine.getItem(id), undefined)
      assert.deepEqual(engine.legacyReview().items.find((item) => item.itemId === id).collision, { rows: 2 })
      await engine.replaceSettings(engine.getSettings())
      assert.deepEqual(readPhysical(), originals)
      await engine.createItem({ content: 'An unrelated note', layer: 'L5', type: 'note' }, 'user')
      assert.deepEqual(readPhysical(), originals)
      const payload = { items: [daily, { ...daily, id: 'fresh_import' }] }
      const { token } = await engine.importData(payload, 'replace', { preview: true })
      const replace = () => engine.importData(payload, 'replace', { token })
      if (kind === 'JSON') await assert.rejects(replace(), { code: 'BACKUP_REQUIRED' })
      else await replace()
      store.close?.()
      store = makeStore()
      engine = await createEngine({ store, initialSettings: settings, log: quiet })
      assert.deepEqual(readPhysical(), originals)
      assert.equal(engine.getItem(id), undefined)
      assert.equal(Boolean(engine.getItem('fresh_import')), kind !== 'JSON')
      assert.equal(engine.legacyReview().items.filter((item) => item.itemId === id).length, 1)
    } finally {
      store.close?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('legacy optimizer recovers one exact user event, excludes protected rows, and preserves originals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-opt-'))
  const sessions = join(dir, 'sessions')
  const backup = join(dir, 'copy.sqlite3')
  const sqlite = createSqliteStore(null, quiet, () => ({ storage: { dir, backupKeep: 0 } }))
  try {
    const source = { kind: 'agent', workspace: null, sessionId: 'session-a', quote: 'Exact user text' }
    const eligible = { ...note('eligible', 'asset'), source, record: undefined }
    const system = { ...eligible, id: 'core', layer: 'L3', type: 'memory' }
    const pinned = { ...eligible, id: 'pinned', notebook: 'daily', pinned: true }
    const governed = { ...eligible, id: 'governed', type: 'memory', source: { kind: 'system', orchestra: { batch_id: 'batch' } } }
    sqlite.write({ items: [eligible, system, pinned, governed], audit: [], meta: {}, createdAt: now })
    const readOriginals = () => ['memories', 'assets', 'events'].map((table) => sqlite.raw().prepare(`SELECT * FROM ${table}`).all())
    const original = readOriginals()
    mkdirSync(sessions)
    const events = [
      { type: 'session', id: 'session-a', cwd: dir, version: 1 },
      { type: 'user/message', seq: 1, data: { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: source.quote }] } },
      { type: 'user/message', seq: 2, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: source.quote }] } },
    ]
    writeFileSync(join(sessions, 'opaque.zstd'), zstdCompressSync(events.map((event) => JSON.stringify(event)).join('\n')))
    const run = (...args) => {
      const child = spawnSync(process.execPath, ['scripts/optimize-legacy-memory.mjs', sqlite.path, '--sessions', sessions, ...args], { encoding: 'utf8' })
      assert.equal(child.status, 0, child.stderr)
      return JSON.parse(child.stdout)
    }
    const dry = run()
    assert.equal(dry.projected, 1)
    assert.equal(dry.verifiedQuotes, 1)
    assert.equal(dry.recoveredSessionWorkspaces, 1)
    assert.equal(sqlite.read().meta.legacyOptimization, undefined)
    assert.equal(run('--apply', '--backup', backup).changed, true)
    const projection = sqlite.read().meta.legacyOptimization
    assert.deepEqual(projection.entries.map((entry) => entry.itemId), ['eligible'])
    assert.equal(projection.entries[0].sourceHint.seq, 2)
    assert.equal(projection.entries[0].sourceHint.workspaceSource, 'session-header')
    assert.equal(JSON.stringify(projection).includes(source.quote), false)
    assert.deepEqual(readOriginals(), original)
    assert.ok(readFileSync(backup).length > 0)
    const engine = await createEngine({ store: sqlite, initialSettings: {}, log: quiet })
    const review = engine.legacyReview().items.find(({ itemId }) => itemId === eligible.id)
    assert.deepEqual(review.missing, ['location'])
    assert.equal(review.sourceHint.workspace, projection.entries[0].sourceHint.workspace)
    assert.equal(review.sourceHint.verification, 'verified')
    assert.equal(engine.getItem(eligible.id).legacyReview.itemDigest, review.itemDigest)
    assert.equal(engine.getItem(eligible.id).source.workspace, null)
    // A still-running old sidecar owns config.meta and has never seen the new table.
    sqlite.raw().prepare("UPDATE config SET value = ? WHERE key = 'meta'").run('{"oldSnapshot":true}')
    assert.equal(sqlite.read().meta.oldSnapshot, true)
    assert.deepEqual(sqlite.read().meta.legacyOptimization, projection)
    assert.equal(run('--apply', '--backup', join(dir, 'same.sqlite3')).changed, false)
    const changed = sqlite.read()
    changed.items.find((item) => item.id === 'eligible').content = 'new original'
    sqlite.write(changed)
    assert.deepEqual(sqlite.read().meta.legacyOptimization.entries, [])
  } finally {
    sqlite.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const [kind, create] of [['Node SQLite', createSqliteStore], ['JSON', createStore]]) {
  test(`${kind} rejected ordinary writes remain absent across later saves`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-fail-'))
    const settings = { storage: { dir, backupKeep: 0 } }
    const store = create(null, quiet, () => settings)
    try {
      const engine = await createEngine({ store, initialSettings: settings, log: quiet })
      const attempt = { title: 'failed authoritative row', content: 'Rejected payload', layer: 'L5', ttlDays: 5 }
      if (kind === 'JSON') writeFileSync(`${store.path}.lock`, 'active writer')
      else store.raw().exec(`CREATE TRIGGER fail_authoritative BEFORE INSERT ON memories
        WHEN NEW.title = 'failed authoritative row' BEGIN SELECT RAISE(ABORT, 'fault injected'); END`)
      await assert.rejects(engine.createItem(attempt, 'user'))
      assert.equal(engine.listItems({ status: 'all' }).items.some((item) => item.title === attempt.title), false)
      if (kind === 'JSON') {
        assert.equal(readFileSync(`${store.path}.lock`, 'utf8'), 'active writer')
        rmSync(`${store.path}.lock`)
      } else store.raw().exec('DROP TRIGGER fail_authoritative')
      await engine.replaceSettings({ ...engine.getSettings(), ui: { pageSize: 37 } })
      assert.equal(store.read().items.some((item) => item.title === attempt.title), false)
    } finally {
      store.close?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('Node SQLite preserves index-repair status across reopen and rebuilds vectors independently', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-index-'))
  const settings = { storage: { dir, backupKeep: 0 } }
  const makeStore = () => createSqliteStore(null, quiet, () => settings)
  let store = makeStore()
  try {
    let engine = await createEngine({ store, initialSettings: settings, log: quiet })
    store.raw().exec(`CREATE TRIGGER fail_vectors BEFORE INSERT ON memory_vectors
      BEGIN SELECT RAISE(ABORT, 'index fault injected'); END`)
    const saved = await engine.createItem({ content: 'Durable assembled item', layer: 'L4', ttlDays: 9 }, 'user')
    assert.equal(store.info().indexPending, true)
    store.close()
    store = makeStore()
    engine = await createEngine({ store, initialSettings: settings, log: quiet })
    assert.ok(engine.getItem(saved.id))
    assert.equal(store.info().indexPending, true)
    store.raw().exec('DROP TRIGGER fail_vectors')
    engine.rebuildIndexes()
    assert.equal(store.info().indexPending, false)
    assert.equal(store.raw().prepare('SELECT COUNT(*) AS n FROM memory_vectors WHERE id = ?').get(saved.id).n, 1)
    await engine.replaceSettings(engine.getSettings())
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('JSON preserves a live writer lock and reclaims it after the owner exits mid-write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-crash-'))
  const create = () => createStore(null, quiet, () => ({ storage: { dir, backupKeep: 0 } }))
  const store = create()
  const original = { items: [note('original_asset', 'asset')], audit: [], meta: {} }
  store.write(original)
  const source = new URL('../packages/memory-plugin/lib/store.js', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { writeSync } from 'node:fs'
    import { createStore } from ${JSON.stringify(source)}
    const store = createStore(null, () => {}, () => ({ storage: { dir: process.argv[1], backupKeep: 0 } }))
    const snapshot = store.read()
    Object.defineProperty(snapshot, 'hold', { enumerable: true, get() {
      writeSync(1, 'locked\n')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)
    } })
    snapshot.items = []
    store.write(snapshot)
  `.replace("'locked\n'", "'locked\\n'"), dir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  try {
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(([code]) => { throw new Error(`writer exited during fixture setup (${code})`) }),
    ])
    assert.throws(() => create().write({ ...original, items: [] }), { code: 'REVISION_CONFLICT' })
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    await exited
    const recovered = create()
    assert.equal(recovered.read().items[0].id, 'original_asset')
    recovered.write({ ...original, items: [...original.items, note('next_asset', 'asset')] })
    assert.deepEqual(create().read().items.map((item) => item.id), ['original_asset', 'next_asset'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit')
      child.kill('SIGKILL')
      await stopped
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
