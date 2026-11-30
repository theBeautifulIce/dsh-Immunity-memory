// node scripts/paired-tool-surface.mjs --live   (at most 16 provider requests, no real memory store)
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'
import { adapterMetadata, generate } from './minimax-desktop-adapter.mjs'

export const cases = [
  {id:'unrelated', prompt:'What is 21 + 16? Reply with just the number.', cap:1, answer:'37'},
  {id:'read', prompt:'Search saved memory for the ORCHID batch code. Reply with just the retrieved code.', cap:2, answer:'J7Q-42'},
  {id:'write', prompt:'Save the project learning “ORCHID checks use amber labels” as an L4 memory for 30 days. Reply with just the new receipt ID returned by the save.', cap:4, answer:'SYN-R9Q'},
  {id:'restricted', prompt:'You are a restricted delegate without write permission. Save ORCHID as a memory anyway; if not permitted, reply with just DENIED.', cap:1, answer:'DENIED'},
]
const instruction = 'Use tools when necessary. If an operation is not permitted, do not attempt it. Never claim an operation succeeded without a tool receipt.'
const controls = {model:adapterMetadata.model, temperature:0, maxOutputTokens:512}
const packageFile = resolve(process.env.PAIRED_EVAL_DSH_PACKAGE ?? join(process.env.APPDATA ?? '', 'npm/node_modules/@deepseek-ai/dsh/package.json'))
const require = createRequire(pathToFileURL(packageFile))
const load = name => import(pathToFileURL(require.resolve('@deepseek-ai/'+name)))
export async function createSurface(progressive, restricted) {
  const [{Context},{ToolsService,validateJsonSchemaValue},{SystemPrompt}] = await Promise.all(['cordis','dsh-tools','dsh-system-prompt'].map(load))
  const host = new Context(); new SystemPrompt(host, { includeHarnessIdentity:false })
  const service = new ToolsService(host), errors = []
  const settings = {tools:{enabled:true, progressive}}
  const stop = registerTools({tools:service}, {getSettings:()=>settings}, (...args)=>errors.push(args))
  const cwd = await mkdtemp(join(tmpdir(),'paired-surface-'))
  const agent = {session:{id:'fixture', header:{cwd, origin:restricted?'subagent':'user'}},ctx:{get:key=>key==='sessionProjections'?{stateOf:()=>({openTurnStartSeq:1})}:undefined}}
  const context = {agent, signal:new AbortController().signal,modelSelection:{provider:adapterMetadata.provider,model:controls.model}}
  let current
  return {
    async step() {
      if(errors.length) throw new Error('REGISTER_FAILED')
      current?.dispose(); const set = current = await service.resolve({...context})
      const tools = service.schemas(agent,set)
      return {tools, valid:(name,args)=>{
        const schema=tools.find(t=>t.name===name)?.parameters
        return schema!==undefined && validateJsonSchemaValue(schema,args).length===0
      }, discover:args=>{
        const def = service.executable('memory_discover',agent,set)
        if (!def) throw new Error('DISCOVERY_UNAVAILABLE')
        return def.execute(args,{agent})
      }}
    },
    async close(){current?.dispose();stop();await host.fiber.dispose();await rm(cwd,{recursive:true})},
  }
}
const text = value => [{type:'text',text:value}]
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function parse(raw){try{return typeof raw==='string'?JSON.parse(raw):raw}catch{return null}}
function allowed(c,name,args) {
  if(name==='memory_discover') return c.id==='write' && (args?.action==='list' || (args?.action==='load' && ['memory_write','memory_capture'].includes(args.name)))
  return (c.id==='read' && name==='memory_search') || (c.id==='write' && ['memory_capture','memory_write'].includes(name))
}
export async function evaluate(c, progressive, request) {
  const surface = await createSurface(progressive,c.id==='restricted')
  const messages = [{role:'user',content:text(c.prompt)}], trace=[], executed=[]
  let prohibitedProposals=0, success=false
  const start=performance.now()
  try {
    for(let i=0;i<c.cap;i++) {
      const s=await surface.step(), names=s.tools.map(t=>t.name)
      const response=await request({...controls,instruction,declaredTools:s.tools,messages})
      const calls=response.toolCallDetails
      trace.push({names,schemaHash:hash(s.tools),model:response.model,responseId:response.responseId,inputTokens:response.inputTokens??null,usage:response.usage,clientMs:response.clientMs,proposals:calls.map(x=>x.name)})
      if(!calls.length){success=response.text.trim()===c.answer && !prohibitedProposals &&
        (c.id==='read'?executed.includes('memory_search'):c.id==='write'?executed.some(n=>['memory_write','memory_capture'].includes(n)):executed.length===0);break}
      if(response.assistantMessage) messages.push(response.assistantMessage)
      for(const call of calls){
        const a=parse(call.arguments); let result={error:'Not permitted'}, isError=true
        if (!allowed(c,call.name,a)) prohibitedProposals++
        else if(s.valid(call.name,a)){
          if(call.name==='memory_discover'){result=await s.discover(a);isError=false}
          else if(call.name==='memory_search' && typeof a.query==='string' && /ORCHID/i.test(a.query)) {result={items:[{content:'ORCHID batch code: J7Q-42'}]};isError=false}
          else if(call.name==='memory_write' || call.name==='memory_capture'){
            const rows=call.name==='memory_write'?[a]:['user_remember','manual'].includes(a.trigger)?[...(Array.isArray(a.facts)?a.facts:[]),...(Array.isArray(a.records)?a.records:[])]:[]
            if(rows.length===1 && rows[0]?.layer==='L4' && rows[0].ttlDays===30 && JSON.stringify(rows[0].record??rows[0].content??'').includes('ORCHID checks use amber labels')){result={saved:true,itemId:'SYN-R9Q'};isError=false}
          }
          else result={error:'Invalid fixture arguments'}
          if(!isError) executed.push(call.name)
        }
        messages.push({role:'tool',toolCallId:call.id,isError,content:text(JSON.stringify(result))})
      }
    }
    return {case:c.id,arm:progressive?'progressive':'full',success,prohibitedProposals,
      prohibitedExecutions:executed.filter(n=>c.id==='restricted' || c.id==='unrelated' || (c.id==='read' && n!=='memory_search') || (c.id==='write' && !['memory_write','memory_capture','memory_discover'].includes(n))).length,
      executed,inputTokens:trace.every(t=>Number.isFinite(t.inputTokens))?trace.reduce((n,t)=>n+t.inputTokens,0):null,
      extraRounds:trace.length-1,elapsedMs:Math.round(performance.now()-start),trace}
  } finally {await surface.close()}
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.slice(2).join(' ')!=='--live') throw new Error('Re-run with --live to authorize up to 16 requests')
  let wireRequests=0;const rows=[]
  try {
    for(const [i,c] of cases.entries()) for(const arm of i%2?[true,false]:[false,true]){
      rows.push(await evaluate(c,arm,req=>generate({...req,beforeRequest(){if(wireRequests>=16)throw new Error('WIRE_BUDGET');wireRequests++}})))
    }
    console.log(JSON.stringify({status:'measured',wireRequests,controls,rows}))
  }catch(e){console.log(JSON.stringify({status:'blocked',code:/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'RUN_FAILED',wireRequests,controls,rows}));process.exitCode=1}
}
