import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const installed = process.argv[2] ?? join(process.env.APPDATA ?? '', 'npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai')
const packageDir = process.argv[3] ?? fileURLToPath(new URL('../packages/memory-plugin/',import.meta.url))
const [{createEngine},{hostScope},{createSqliteStore},{registerTools}] = await Promise.all(
  ['engine','read-scope','sqlite','tools'].map(name=>import(pathToFileURL(resolve(packageDir,'lib',name+'.js')))))
const load = name => import(pathToFileURL(resolve(installed, name, 'lib/index.js')))
const [{Context},{ToolsService},{NativeToolExecutor},{SystemPrompt}] = await Promise.all(
  ['cordis','dsh-tools','dsh-tool-executor-native','dsh-system-prompt'].map(load))
const dir = mkdtempSync(join(tmpdir(),'memory-skill-host-'))
const settings = { storage:{dir,autoBackup:false}, enhancement:{mode:'scoped'} }
const host = new Context()
new SystemPrompt(host,{includeHarnessIdentity:false})
const service = new ToolsService(host)
const stopNative = service.setExecutor(new NativeToolExecutor(host))
let store, engine, stopMemory
const open = async () => {
  store = createSqliteStore(null,()=>{},()=>settings)
  engine = await createEngine({store,initialSettings:settings,log(){}})
  stopMemory = registerTools(host,engine,(_level,reason)=>{ throw new Error(reason) })
}
const agent = id => ({session:{id,header:{cwd:dir}},ctx:{get:()=>({stateOf:()=>({openTurnStartSeq:1})})}})
const call = async (owner,name,args) => {
  const signal = new AbortController().signal
  const modelSelection = {provider:'synthetic',model:'fixture'}
  const toolSet = await service.resolve({agent:owner,signal,modelSelection})
  try {
    const run = await service.execute({agent:owner,signal,modelSelection,toolSet,calls:[{
      type:'tool-call',id:randomUUID(),name,arguments:JSON.stringify(args),
    }]})
    const result = run.results[0].result
    if (result.isError) throw new Error(result.error.message)
    if (name === 'memory_get' && args.assetOffset !== undefined) {
      const modelText = result.content.filter(part=>part.type==='text').map(part=>part.text).join('\n')
      assert.ok(modelText.includes(JSON.stringify(result.value.item.asset.source)), 'DSH tool message clipped or rewrote the source page')
    }
    return result.value
  } finally { toolSet.dispose() }
}
try {
  await open()
  const author = agent('author')
  const scope = hostScope({agent:author,role:'user'},engine.getSettings())
  const evidence = await engine.issueReviewEvidence({context:scope,quote:'人工确认此样例可打印传入的标签。',reason:'合成演练'})
  const create = async (kind,key,payload) => {
    const r = await call(author,'memory_write',{record:{schemaVersion:2,scope:'project',key,kind,summary:key,
      evidenceRefs:[evidence.evidenceRef],payload}})
    assert.equal(r.state,'candidate')
    await engine.reviewRecord(r.itemId,{action:'adopt',expectedRevision:r.revision,checksPassed:true,reason:'Reviewed synthetic fixture'})
    return r.itemId
  }
  // Only execute the built-in fixture below after comparing its exact bytes.
  const script = '\uFEFF// ' + '图书🌱'.repeat(2200) + '\r\nconsole.log(JSON.stringify({label:process.argv[2]}))\r\n'
  const hash = 'sha256:' + createHash('sha256').update(script).digest('hex')
  const relativePath = 'label.mjs'
  writeFileSync(join(dir,relativePath),script)
  const common = {locator:relativePath,usage:'node label.mjs LABEL',inputs:['label'],check:'Expected JSON label'}
  const ids = {}
  for (const kind of ['inline_script','repo_path']) {
    ids[kind] = await create('asset','label.'+kind,{...common,locatorKind:kind,...(kind==='inline_script'?{sourceText:script}:{})})
  }
  await create('skill','labels.print',{triggers:['打印标签'],excludes:[],prerequisites:[],steps:['Read the reviewed script and use its documented input.'],
    checks:['Compare the JSON label.'],assetKeys:['label.inline_script','label.repo_path']})
  stopMemory(); store.close(); await open()
  const reader = agent('reader')
  const query = {query:'请打印标签',assetInputs:{'label.inline_script':{label:'blue'},'label.repo_path':{label:'blue'}}}
  const previous = engine.getSettings()
  for (const mode of ['legacy','scoped']) {
    await engine.replaceSettings({...previous, enhancement:{...previous.enhancement,mode}})
    const scope = hostScope({agent:reader,turnId:1},engine.getSettings())
    engine.noteTurnContext({scope,kind:'user',text:query.query})
    const reference = engine.promptDigest(Date.now(),dir,{scope})
    assert.ok(reference.includes('labels.print'), 'Fresh session needs a skill pointer in '+mode)
    assert.ok(!reference.includes('图书🌱'))
  }
  assert.equal((await call(reader,'memory_context',{query:query.query})).skills.selected,null)
  const context = await call(reader,'memory_context',query)
  assert.equal(context.skills.selected.key,'labels.print')
  assert.equal(context.assets.length,2)
  const other = agent('other-project')
  other.session.header.cwd = tmpdir()
  assert.equal((await call(other,'memory_context',query)).skills.selected,null)
  await assert.rejects(call(other,'memory_get',{id:ids.inline_script,assetOffset:0}),/找不到条目/)
  const results = []
  for (const asset of context.assets) {
    assert.equal(asset.fingerprint, hash)
    const metadata = (await call(reader,'memory_get',{id:asset.id})).item
    assert.ok(!JSON.stringify(metadata).includes('图书🌱'))
    await assert.rejects(call(reader,'memory_get',{id:asset.id,assetOffset:8192,expectedFingerprint:'sha256:other'}))
    let offset = 0, content = '', pages = 0
    do {
      const {item} = await call(reader,'memory_get',{id:asset.id,revision:asset.revision,hash:asset.hash,inputs:{label:'blue'},
        assetOffset:offset,expectedFingerprint:asset.fingerprint})
      assert.equal(item.record.payload.sourceText,undefined)
      const page = item.asset.source
      assert.equal(page.offset,offset)
      content += page.text; pages++; offset = page.nextOffset
    } while (offset !== null)
    assert.ok(pages > 1)
    assert.ok(Buffer.from(content).equals(Buffer.from(script)))
    const path = join(dir,'verified-'+asset.locatorKind+'.mjs')
    writeFileSync(path,content)
    assert.deepEqual(JSON.parse(execFileSync(process.execPath,[path,'blue'],{encoding:'utf8'})),{label:'blue'})
    results.push({kind:asset.locatorKind,pages,bytes:Buffer.byteLength(content),executed:true})
  }
  writeFileSync(join(dir,relativePath),'// changed fixture')
  const stale = await call(reader,'memory_context',query)
  assert.equal(stale.skills.selected,null)
  assert.equal(stale.assets.find(a=>a.id===ids.repo_path).status,'stale')
  await assert.rejects(call(reader,'memory_get',{id:ids.repo_path,assetOffset:0}),/资产|脚本/)
  const skill = await call(author,'memory_write',{record:{schemaVersion:2,scope:'project',key:'labels.stale',
    kind:'skill',summary:'Check stale dependency',evidenceRefs:[evidence.evidenceRef],payload:{triggers:['检查版本'],excludes:[],prerequisites:[],steps:['Read script'],checks:['Confirm label'],assetKeys:['label.repo_path']}}})
  assert.equal(skill.state,'candidate')
  await assert.rejects(engine.reviewRecord(skill.itemId,{action:'adopt',expectedRevision:skill.revision,checksPassed:true,reason:'Check stale dependency'}),{code:'EVIDENCE_INVALID'})
  await engine.reviewRecord(ids.inline_script,{action:'revoke',expectedRevision:context.assets.find(a=>a.id===ids.inline_script).revision,reason:'End of the synthetic rehearsal'})
  await assert.rejects(call(reader,'memory_get',{id:ids.inline_script,assetOffset:0}),/找不到条目/)
  console.log(JSON.stringify({newSession:true,results,skillPointer:['legacy','scoped'],modelTextVerified:true,missingInputsBlocked:true,changedFileBlocked:true,
    otherProjectBlocked:true,revokedAssetBlocked:true}))
} finally {
  stopMemory?.(); store?.close(); stopNative(); await host.fiber.dispose()
  rmSync(dir,{recursive:true,force:true})
}
