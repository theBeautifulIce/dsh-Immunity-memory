import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { createGoStore } from '../packages/memory-plugin/lib/go-store.js'
import { createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'
import { createStore } from '../packages/memory-plugin/lib/store.js'

for (const [backend, create] of Object.entries({ SQLite: createSqliteStore, Go: createGoStore, JSON: createStore })) {
  test(backend + ': refuse invalid input, preview effects and recover the selected snapshot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rc6-import-'))
    const settings = { storage: { dir, backupKeep: 10 } }
    const open = () => create(null, () => {}, () => settings)
    let store = open()
    const engine = () => createEngine({ store, initialSettings: settings, log: () => {} })
    try {
      let e = await engine()
      const old = await e.createItem({ content: 'original reviewed note', type: 'note', layer: 'L5' }, 'user')
      await e.bulkAction([old.id], 'archive', 'user')
      const pinned = await e.createItem({ content: 'protected', pinned: true, layer: 'L4', ttlDays: 7 }, 'user')
      const original = e.exportData().items
      await assert.rejects(e.importData({ items: [{}] }, 'replace'), { code: 'EMPTY_IMPORT' })
      assert.deepEqual(e.exportData().items, original)
      const payload = { items: [{ id: 'new_item', content: 'replacement' }, {}, pinned] }
      await assert.rejects(e.importData(payload, 'replace'), { code: 'PREVIEW_REQUIRED' })
      const preview = () => e.importData(payload, 'replace', { preview: true })
      const apply = token => e.importData(payload, 'replace', { token })
      const p = await preview()
      assert.deepEqual([p.imported, p.skipped, p.deleted, p.protected], [1, 2, 1, 1])
      assert.deepEqual(e.exportData().items, original)
      if (backend === 'JSON') {
        await assert.rejects(apply(p.token), { code: 'BACKUP_REQUIRED' })
        assert.deepEqual(e.exportData().items, original)
        return
      }
      const early = basename((await store.backup('manual')).path)
      await e.createItem({ content: 'post-preview edit', layer: 'L4', ttlDays: 7 }, 'user')
      const late = basename((await store.backup('manual')).path)
      assert.notEqual(early, late)
      await assert.rejects(apply(p.token), { code: 'STALE_PREVIEW' })
      await assert.rejects(e.importData({ items: [{ content: 'changed file' }] }, 'replace', { token: (await preview()).token }), { code: 'STALE_PREVIEW' })
      const receipt = await apply((await preview()).token)
      assert.equal((await e.verifyBackup(receipt.backup)).ok, true)
      assert.deepEqual(e.exportData().items.map(i => i.id).sort(), [pinned.id, 'new_item'].sort())
      const doomed = await store.backup('bad')
      writeFileSync(doomed.path, 'invalid snapshot')
      await assert.rejects(e.restoreBackup(basename(doomed.path)), { code: 'INVALID_BACKUP' })
      const savedBackup = store.backup
      try {
        store.backup = () => doomed
        await assert.rejects(e.restoreBackup(early), { code: 'BACKUP_REQUIRED' })
        await assert.rejects(apply((await preview()).token), { code: 'BACKUP_REQUIRED' })
        assert.deepEqual(e.exportData().items.map(i => i.id).sort(), [pinned.id, 'new_item'].sort())
      } finally { store.backup = savedBackup }
      const checked = await e.previewRestore(early)
      await e.createItem({ content: 'later edit must survive stale restoration', layer: 'L4', ttlDays: 7 }, 'user')
      const afterEdit = e.exportData().items
      await assert.rejects(e.restoreBackup(early, checked.fingerprint), { code: 'STALE_PREVIEW' })
      await assert.rejects(e.restoreBackup('../' + early))
      assert.deepEqual(e.exportData().items, afterEdit)
      const report = await e.previewRestore(early)
      assert.equal(report.ok, true)
      if (backend === 'SQLite') settings.storage.backupKeep = 1
      await e.restoreBackup(early, report.fingerprint)
      await store.close()
      store = open()
      e = await engine()
      assert.deepEqual(e.exportData().items.map(i => [i.id, i.status]).sort(), original.map(i => [i.id, i.status]).sort())
    } finally {
      await store.close?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })
}
