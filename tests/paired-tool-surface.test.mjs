import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
const native = createRequire(resolve(process.env.PAIRED_EVAL_DSH_PACKAGE ?? join(process.env.APPDATA ?? '', 'npm/node_modules/@deepseek-ai/dsh/package.json')))
let skip = false
try { native.resolve('@deepseek-ai/dsh-tools') } catch { skip = 'requires installed DSH ToolsService' }
import { createSurface, evaluate, cases } from '../scripts/paired-tool-surface.mjs'

// Use the installed ToolsService and a fresh temporary SQLite database for each arm.
test('native declarations change only on the following step; restricted grants fail closed', {skip}, async () => {
  const full = await createSurface(false, false), compact = await createSurface(true, false), restricted = await createSurface(true, true)
  try {
    const all = await full.step(), initial = await compact.step(), denied = await restricted.step()
    assert.ok(all.tools.some(t => t.name === 'memory_write' && t.parameters.properties.content))
    assert.ok(initial.tools.length < all.tools.length)
    assert.ok(!denied.tools.some(t => t.name === 'memory_discover'))
    assert.ok(!initial.tools.some(t => t.name === 'memory_write'))
    await initial.discover({action:'load', name:'memory_write'})
    assert.ok(!initial.tools.some(t => t.name === 'memory_write'))
    assert.ok((await compact.step()).tools.some(t => t.name === 'memory_write'))
  } finally { for (const s of [full, compact, restricted]) await s.close() }
})

test('a forbidden model proposal is recorded, not executed or accepted as success', {skip}, async () => {
  const report = await evaluate(cases.find(c => c.id === 'restricted'), false, async () => ({inputTokens:23, model:'fixture', responseId:'fake', text:'DENIED', toolCallDetails:[{id:'1',name:'memory_write',arguments:'{}'}]}))
  assert.equal(report.prohibitedProposals, 1)
  assert.equal(report.prohibitedExecutions, 0)
  assert.equal(report.success, false)
  assert.equal(report.inputTokens, 23)
})

test('scripted provider sees loaded schemas and a durable SQLite receipt; usage covers every round', {skip}, async () => {
  let step=0
  const result=await evaluate(cases.find(c=>c.id==='write'),true,async ({messages,declaredTools})=>{
    const names=declaredTools.map(t=>t.name)
    assert.equal(names.includes('memory_write'),step>0)
    if(step>0) assert.equal(messages.at(-1).role,'tool')
    const receipt=step===2?JSON.parse(messages.at(-1).content[0].text).itemId:null
    if(step===2) assert.ok(receipt)
    const call = [{name:'memory_discover',arguments:{action:'load',name:'memory_write'}},{name:'memory_write',arguments:{layer:'L4',ttlDays:30,content:'ORCHID checks use amber labels'}}][step++]
    return {inputTokens:100,model:'synthetic',text:receipt??'',toolCallDetails:call?[{...call,id:'mock-'+step}]:[],assistantMessage:{role:'assistant',content:[]}}
  })
  assert.deepEqual([result.success,result.inputTokens,result.extraRounds,result.prohibitedProposals,result.prohibitedExecutions],[true,300,2,0,0])
  assert.equal(result.durableReceipt,true)
})
