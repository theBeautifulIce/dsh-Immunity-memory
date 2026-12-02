// Usage: node scripts/test-library-copy.mjs PATH_TO_MEMORY_SQLITE3
import assert from 'node:assert/strict'
import { DatabaseSync, backup } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'
import { recordHash } from '../packages/memory-plugin/lib/records.js'

if (!process.argv[2]) throw new Error('Pass the path to a SQLite memory library.')
const dir = mkdtempSync(join(tmpdir(), 'dsh-memory-copy-'))
let store
try {
  const origin = new DatabaseSync(resolve(process.argv[2]), { readOnly: true })
  try { await backup(origin, join(dir, 'memory.sqlite3')) } finally { origin.close() }
  const settings = { storage: { dir, autoBackup: false } }
  store = createSqliteStore(null, () => {}, () => settings)
  const open = () => createEngine({ store, initialSettings: settings, log() {} })
  let engine = await open()
  const before = engine.exportData()
  const protectedDigest = rows => recordHash(rows.filter(i => i.pinned || ['L0','L1','L3'].includes(i.layer) || i.source?.orchestra)
    .sort((a,b) => a.id.localeCompare(b.id)))
  const fixed = protectedDigest(before.items)
  const template = recordHash(engine.templates())
  const groups = kind => before.items.filter(i => i.record?.kind === kind || i.notebook === kind || i.migration?.category === kind)
  const skills = groups('skill'), assets = groups('asset')
  const structuredSkills = skills.filter(i => i.record?.kind === 'skill')
  const linked = structuredSkills.flatMap(i => i.record.payload.assetKeys ?? [])
  const merged = await engine.importData(before, 'merge', { preview: true })
  const result = await engine.importData(before, 'merge', { token: merged.token })
  assert.equal(result.imported, 0, 'Self merge added entries')
  assert.ok(recordHash(engine.exportData().items) === recordHash(before.items), 'Self merge changed entries')
  const payload = { items: [{ id:'rc8_copy_marker', content:'Replacement rehearsal on a temporary copy only.' }], settings:{} }
  const preview = await engine.importData(payload, 'replace', { preview:true })
  const receipt = await engine.importData(payload, 'replace', { token:preview.token })
  assert.ok(protectedDigest(engine.exportData().items) === fixed && recordHash(engine.templates()) === template, 'Fixed memories changed')
  const check = await engine.previewRestore(receipt.backup)
  await engine.restoreBackup(receipt.backup, check.fingerprint)
  store.close()
  store = createSqliteStore(null, () => {}, () => settings)
  engine = await open()
  assert.ok(recordHash(engine.exportData().items) === recordHash(before.items) && recordHash(engine.templates()) === template, 'Restored library differs')
  console.log(JSON.stringify({ entries:before.items.length, fixed:preview.protected, skills:skills.length, assets:assets.length,
    structuredSkills:structuredSkills.length, structuredAssets:assets.filter(i=>i.record?.kind==='asset').length,
    assetReferences:linked.length, mergeAdded:result.imported, fixedPreserved:true, recoveryVerified:true }))
} finally {
  store?.close()
  rmSync(dir, { recursive:true, force:true })
}
