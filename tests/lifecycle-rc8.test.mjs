import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { assetFingerprint, assetPage } from '../packages/memory-plugin/lib/asset-content.js'
import { createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { emptyState } from '../packages/memory-plugin/lib/store.js'

test('three merges, frozen previews, conflict choices and independent template consent', async t => {
  const dir = mkdtempSync(join(tmpdir(),'rc8-preview-'))
  const settings = {storage:{dir,autoBackup:false}}
  const store = createSqliteStore(null,()=>{},()=>settings)
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const e = await createEngine({store,initialSettings:settings,log(){}})
  const old = await e.createItem({layer:'L4',ttlDays:30,content:'ordinary original'},'user')
  await e.createItem({layer:'L4',ttlDays:30,pinned:true,content:'pinned original'},'user')
  const file = e.exportData()
  for (let n=0;n<3;n++) assert.equal((await e.importData(file)).imported,0)
  assert.equal(e.exportData().items.length,2)
  const changed = {items:[{...file.items.find(row=>row.id===old.id),content:'updated elsewhere'}]}
  const defaultMerge = await e.importData(changed)
  assert.deepEqual(defaultMerge.details.conflicts,[old.id])
  assert.equal(e.getItem(old.id).content,'ordinary original')
  const first = await e.importData(changed,'merge',{copyConflicts:true,preview:true})
  const second = await e.importData(changed,'merge',{copyConflicts:true,preview:true})
  const applied = await e.importData(changed,'merge',{copyConflicts:true,token:first.token})
  assert.deepEqual(applied.details,first.details)
  await assert.rejects(e.importData(changed,'merge',{copyConflicts:true,token:second.token}),{code:'STALE_PREVIEW'})
  assert.equal((await e.importData(changed,'merge',{copyConflicts:true})).imported,0)
  assert.equal(e.getItem(applied.details.added[0]).content,'updated elsewhere')
  await e.saveTemplate({id:'desk',name:'Desk',header:'Desk rules',topN:8,maxChars:1600,layers:{L0:[{title:'Keep',content:'MY_FIXED_TEXT'}]}})
  const p = await e.importData(file,'replace',{preview:true})
  assert.ok(p.settingsChanges.some(d=>d.path.includes('desk')))
  await e.importData(file,'replace',{token:p.token})
  assert.equal(e.templates().active,'desk')
  assert.ok(e.promptDigest().includes('MY_FIXED_TEXT'))
  const consent = await e.importData(file,'replace',{preview:true,includeSettings:true})
  await assert.rejects(e.importData(file,'replace',{token:consent.token}),{code:'STALE_PREVIEW'})
  const receipt = await e.importData(file,'replace',{token:consent.token,includeSettings:true})
  assert.equal(e.templates().active,'default')
  const verified = await e.previewRestore(receipt.backup)
  await e.restoreBackup(receipt.backup,verified.fingerprint)
  assert.equal(e.templates().active,'desk')
})

test('shadow matches real inclusion and omissions under one- and two-entry budgets', async () => {
  const workspace=process.cwd()
  const location={workspace,sessionId:'comparison',turnId:1}
  for (const topN of [1,2,8]) {
    const settings=normalizeSettings({enhancement:{mode:'shadow'},prompt:{fullInject:false,overrideBudget:true,topN,maxChars:2000}})
    const scope=hostScope(location,settings)
    let state=emptyState(settings)
    const base={workspace,type:'memory',layer:'L4',status:'active',ttlDays:30,source:{kind:'user',workspace}}
    state.items=[{...base,id:'packing-rule',title:'Packing check',content:'Count boxes',record:{schemaVersion:2,scope:'project',
      key:'packing',kind:'rule',summary:'Packing check',profile:scope.profile,projectId:scope.projectId,verification:'verified',
      state:'active',revision:1,evidenceRefs:[],payload:{when:'packing list',action:'COUNT_BLUE_BOXES',verify:'Report a count'}}},
      {...base,id:'wallpaper',title:'Wallpaper',content:'Prefer purple wallpaper',pinned:true}]
    const engine=await createEngine({initialSettings:settings,store:{read:()=>structuredClone(state),write:s=>{state=structuredClone(s)}},log(){}})
    engine.noteTurnContext({scope,kind:'user',text:'packing list'})
    engine.promptDigest(Date.now(),workspace,{scope})
    const prediction=engine.injectionStats(Date.now(),workspace,{scope}).shadow
    await engine.replaceSettings({...settings,enhancement:{...settings.enhancement,mode:'scoped'}})
    engine.noteTurnContext({scope,kind:'user',text:'packing list'})
    assert.match(engine.promptDigest(Date.now(),workspace,{scope}),/COUNT_BLUE_BOXES/)
    const actual=engine.injectionStats(Date.now(),workspace,{scope})
    assert.deepEqual(actual.included,prediction.included)
    assert.deepEqual(actual.omitted,prediction.omitted)
    if (topN===1) assert.ok(actual.omitted.includes('wallpaper'))
  }
})

test('script pages preserve UTF-8 boundaries, BOM and line endings and bind the continuation', () => {
  const bytes=Buffer.from('\uFEFF'+'x'.repeat(8188)+'🌱中\r\n')
  const hash=assetFingerprint(bytes)
  const first=assetPage(bytes,hash,0)
  assert.equal(first.nextOffset,8191)
  const last=assetPage(bytes,hash,first.nextOffset,hash)
  assert.deepEqual(Buffer.from(first.text+last.text),bytes)
  assert.equal(last.nextOffset,null)
  assert.throws(()=>assetPage(bytes,hash,first.nextOffset),{code:'REVISION_CONFLICT'})
  assert.throws(()=>assetPage(bytes,hash,8192,hash),{code:'INVALID_ARGUMENT'})
})
