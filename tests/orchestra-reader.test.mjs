import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { createOrchestraMemoryReader } from '../packages/memory-plugin/lib/orchestra-reader.js'
import { recordHash } from '../packages/memory-plugin/lib/records.js'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { canonicalWorkspace, hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { toolSurface } from '../packages/memory-plugin/lib/progressive-tools.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { createStore, emptyState } from '../packages/memory-plugin/lib/store.js'
import { createSqliteStore } from '../packages/memory-plugin/lib/sqlite.js'

const project = 'team-archive'
const workspace = canonicalWorkspace(join(tmpdir(), 'orchestra-original-workspace'))
const settings = normalizeSettings({ enhancement: { projectBindings: [{ projectId: project, profile: 'work', workspaces: [workspace] }] } })
const binding = { task_id: 'task-a', run_id: 'run-a', node_run_id: 'node-a', attempt: 1, action_generation: 1,
  executor_session_id: 'child-a', role_id: 'archivist' }
const hash = text => createHash('sha256').update(text).digest('hex')
const proof = { profile: 'work', projectId: project, verification: 'verified', role: 'user', actor: 'reviewer' }
const proofMeta = { records: { evidence: { 'source-1': proof } } }
function fact(id, recordChanges = {}, itemChanges = {}) {
  return { id, layer: 'L4', status: 'active', record: { schemaVersion: 2, kind: 'fact', key: 'fixtures.archive', profile: 'work',
    scope: 'project', projectId: project, scopeId: JSON.stringify(['work', 'project', project]), summary: 'Archive is read-only',
    payload: { subject: 'archive', attribute: 'format', value: 'PDF' }, evidenceRefs: ['source-1'], revision: 2, hash: hash(id),
    state: 'active', verification: 'verified', history: [{ quote: 'private quotation' }], ...recordChanges }, ...itemChanges }
}
function fixture({ readSnapshot, entries = [fact('permitted')] } = {}) {
  const sections = []
  const agent = { status: 'running', session: { id: 'child-a', header: { origin: 'subagent', cwd: '/workers/isolated' },
    snapshotEvents: () => [] }, ctx: { systemPrompt: { section: entry => sections.push(entry) }, on() {},
      tools: { view: () => ({ restrictableNames: new Set(['memory_search']) }), restrict: () => () => {} } } }
  const grant = { ...binding, mode: 'project', profile: 'work', project_id: project, workspace, expires_at_ms: Date.now() + 120_000 }
  const authority = { protocol: 1, authorize: () => grant }
  const services = new Map([['agents', { get: () => agent }], ['orchestraMemoryDelegation', authority]])
  const engine = { getSettings: () => settings, recheckOrchestraEvidence: async source => source }
  const reader = createOrchestraMemoryReader({ get: key => services.get(key) }, engine, readSnapshot ?? (() => ({ settings, items: entries, meta: proofMeta })))
  const get = (query = { action: 'get', id: 'permitted' }, b = binding, a = agent) => reader.service.read(a, b, query)
  return { ...reader, agent, engine, sections, services, grant, authority, get }
}

test('a paired worker reads the original library with a single-use host capability and rechecks only matching ids',async()=>{
  const parent={session:{id:'mother',header:{cwd:workspace}},ctx:{get:()=>undefined}}
  const ticket={}, requests=[]
  const f=fixture({readSnapshot: query=>{requests.push(query);return {settings,items:[fact('permitted')],meta:proofMeta}}})
  f.services.set('agents',{get:id=>id==='mother'?parent:undefined})
  f.authority.authorizeOrigin=(agent,b,token)=>agent===parent&&token===ticket&&Object.keys(binding).every(k=>b[k]===binding[k])?f.grant:undefined
  const q={action:'get',id:'permitted'}
  assert.equal((await f.service.readOrigin(parent,binding,q,ticket)).status,'ok')
  assert.equal(requests.length,2)
  for(const query of requests)assert.deepEqual(query,{scopeId:JSON.stringify(['work','project',project]),ids:['permitted']})
  assert.equal((await f.service.readOrigin(parent,binding,q,{})).status,'forbidden')
  assert.equal((await f.service.readOrigin(parent,{...binding,action_generation:8},q,ticket)).status,'forbidden')
  f.authority.authorizeOrigin=undefined
  assert.equal((await f.service.readOrigin(parent,binding,q,ticket)).status,'forbidden')
})

test('search and exact retrieval expose the same current, project-only fact and version', async () => {
  const rejected = [
    fact('foreign', { projectId: 'other' }), fact('profile', { profile: 'personal' }),
    fact('global', { scope: 'global' }), fact('session', { scope: 'session' }), fact('persona', { kind: 'persona' }),
    fact('unreviewed', { verification: 'unknown' }), fact('retired', { state: 'revoked' }), fact('misbound', { scopeId: 'other' }),
    fact('old', {}, { expiresAt: '2000-01-01' }), fact('alias', {}, { supersededBy: 'id' }),
    fact('ambiguous'), fact('ambiguous', { projectId: 'other' }), { id: 'legacy', layer: 'L1', title: 'Archive' },
  ]
  const f = fixture({ entries: [...rejected, fact('permitted')] })
  assert.deepEqual(await f.get(), { status: 'forbidden' })
  f.service.isolate(f.agent)
  f.service.isolate(f.agent)
  assert.deepEqual(f.sections, [{ name: 'memory-plugin', order: 500, interpolate: false, text: '' }])
  const result = await f.get({ action: 'search', query: 'ARCHIVE' })
  assert.deepEqual(result, { status: 'ok', items: [{ id: 'permitted', revision: 2, hash: hash('permitted'),
    summary: 'Archive is read-only', text: '{"subject":"archive","attribute":"format","value":"PDF"}' }] })
  assert.deepEqual(await f.get({ action: 'get', id: 'permitted', revision: 2, hash: hash('permitted') }), result)
  for (const row of rejected) assert.deepEqual(await f.get({ action: 'get', id: row.id }), { status: 'not_found' })
  assert.deepEqual(await f.get({ action: 'get', id: 'permitt' }), { status: 'not_found' })
  assert.deepEqual(await f.get({ action: 'get', id: 'permitted', revision: 1 }), { status: 'stale' })
  assert.deepEqual(await f.get({ action: 'get', id: 'permitted', hash: hash('old') }), { status: 'stale' })
  assert.deepEqual(await f.get({ action: 'search', query: 'ＰＤＦ  ARCHIVE' }), result)
  assert.deepEqual(await f.get({ action: 'search', query: 'ARCHIVE unrelated' }), { status: 'not_found' })
  assert.deepEqual(await f.get({ action: 'search', query: 'unrelated' }), { status: 'not_found' })
  f.authority.authorize = () => ({ ...f.grant, project_id: workspace })
  assert.deepEqual(await f.get(), result)
  assert.deepEqual(await f.get({ action: 'get', id: 'permitted', project_id: 'other' }), { status: 'forbidden' })
  assert.equal(f.service.writeMemory, undefined)
})

test('two independent authorities must match the child, scope, current attempt and expiry on every read', async () => {
  const f = fixture()
  const fake = { ...f.agent }
  f.service.isolate(f.agent)
  f.service.isolate(fake)
  assert.deepEqual(await f.get(undefined, binding, fake), { status: 'forbidden' })
  for (const key of Object.keys(binding)) {
    const value = typeof binding[key] === 'number' ? binding[key] + 1 : 'another'
    assert.deepEqual(await f.get(undefined, { ...binding, [key]: value }), { status: 'forbidden' })
  }
  for (const changes of [{ project_id: 'other' }, { profile: 'other' }, { workspace: '/projects/other' },
    { mode: 'off' }, { expires_at_ms: Date.now() - 1 }, { workspace: 'relative' }]) {
    f.authority.authorize = () => ({ ...f.grant, ...changes })
    assert.deepEqual(await f.get(), { status: 'forbidden' })
  }
  f.authority.authorize = () => { throw Object.assign(new Error('revoked'), { code: 'FORBIDDEN' }) }
  assert.deepEqual(await f.get(), { status: 'forbidden' })
  f.authority.authorize = () => f.grant
  f.agent.ctx.get = key => key === 'memoryProjectAccess' ? { projectIdsFor: agent => agent === f.agent ? ['other'] : [project] } : undefined
  assert.deepEqual(await f.get(), { status: 'forbidden' })
  f.agent.ctx.get = () => ({ projectIdsFor: () => [project] })
  assert.equal((await f.get()).status, 'ok')
  f.agent.status = 'idle'
  assert.deepEqual(await f.get(), { status: 'forbidden' })
  f.agent.status = 'running'
  f.engine.getSettings = () => normalizeSettings({ tools: { enabled: false } })
  assert.deepEqual(await f.get(), { status: 'forbidden' })
  f.services.delete('orchestraMemoryDelegation')
  assert.deepEqual(await f.get(), { status: 'unavailable' })
  f.agent.session.snapshotEvents = () => [{ type: 'request/header' }]
  assert.throws(() => f.service.isolate({ ...f.agent }), /fresh scoped/)
})

test('a revoked grant, changed persisted mapping or unavailable store discloses no candidate', async () => {
  let f
  f = fixture({ readSnapshot: () => {
    f.authority.authorize = () => null
    return { settings, items: [fact('permitted')] }
  } })
  f.service.isolate(f.agent)
  assert.deepEqual(await f.get(), { status: 'forbidden' })
  for (const [readSnapshot, expected] of [
    [() => ({ settings: normalizeSettings({ enhancement: { projectBindings: [{ projectId: 'new-project', profile: 'work', workspaces: [workspace] }] } }), items: [fact('permitted')] }), 'forbidden'],
    [() => ({ settings: normalizeSettings({ enhancement: { projectBindings: [...settings.enhancement.projectBindings,
      { projectId: 'ambiguous', profile: 'work', workspaces: [workspace] }] } }), items: [fact('permitted')] }), 'forbidden'],
    [() => { throw new Error('store offline') }, 'unavailable'],
  ]) {
    const other = fixture({ readSnapshot })
    other.service.isolate(other.agent)
    assert.deepEqual(await other.get(), { status: expected })
  }
})

test('an isolated worker cannot invoke ordinary Immunity tools through cached or direct registrations', async () => {
  const f = fixture()
  f.service.isolate(f.agent)
  const reloaded = fixture()
  assert.equal(reloaded.isIsolated(f.agent), true)
  const other = { session: { id: 'ordinary' } }
  let installed
  const service = { register(tool, options) { installed = { tool, options }; return () => {} },
    resolve() {}, view() {}, get() {}, executable() {} }
  const surface = toolSurface(service, { getSettings: () => settings, onToolsEnabled: () => () => {} }, f.isIsolated)
  surface.register({ name: 'memory_search', execute: () => 'ordinary-only' })
  assert.equal(installed.options, undefined, 'ordinary native dispatch outside a model step stays unconditional')
  await assert.rejects(installed.tool.execute({}, { agent: f.agent }), /unavailable/)
  assert.equal(await installed.tool.execute({}, { agent: other }), 'ordinary-only')
})

test('a change during an asynchronous source check cannot return the retired version', async () => {
  const disk = { settings, items: [fact('permitted')], meta: structuredClone(proofMeta) }
  const f = fixture({ readSnapshot: () => structuredClone(disk) })
  f.engine.recheckOrchestraEvidence = async source => {
    disk.items[0].record.state = 'revoked'
    return source
  }
  f.service.isolate(f.agent)
  assert.deepEqual(await f.get(), { status: 'not_found' })
})

test('a previously accepted fact cannot expose hidden, changed or unavailable source evidence', async () => {
  const disk = { ...emptyState(settings), items: [fact('permitted')], meta: structuredClone(proofMeta) }
  const actual = await createEngine({ store: { read: () => structuredClone(disk), write() {} }, initialSettings: settings, log() {} })
  const f = fixture({ readSnapshot: () => disk })
  f.engine.recheckOrchestraEvidence = actual.recheckOrchestraEvidence
  f.service.isolate(f.agent)
  assert.equal((await f.get()).status, 'ok')
  disk.meta.records.evidence['source-1'] = { ...proof, projectId: 'unrelated' }
  assert.deepEqual(await f.get(), { status: 'unavailable' })
  disk.meta.records.evidence['source-1'] = { ...proof, verification: 'stale' }
  assert.deepEqual(await f.get(), { status: 'stale' })
  disk.meta.records.evidence['source-1'] = { ...proof, actor: 'agent', sessionId: 'unavailable-host' }
  assert.deepEqual(await f.get(), { status: 'unavailable' })
})

test('two delegated roles read different definitions of the same term written through the ordinary review API', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'immunity-role-facts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const projects = ['north', 'south'].map(id => ({ projectId: id, profile: 'default', workspaces: [join(tmpdir(), 'orchestra-source-' + id)] }))
  const config = normalizeSettings({ storage: { dir }, enhancement: { mode: 'scoped', projectBindings: projects } })
  const store = createStore({}, () => {}, () => config)
  const engine = await createEngine({ store, initialSettings: config, log() {} })
  const agents = new Map(), grants = new Map(), bindings = new Map()
  const service = createOrchestraMemoryReader({ get: name => name === 'agents' ? agents
    : { protocol: 1, authorize: agent => grants.get(agent) } }, engine, () => store.readOrchestraSnapshot()).service
  const ids = []
  for (const p of projects) {
    const projectId = p.projectId, workspace = p.workspaces[0]
    const owner = hostScope({ role: 'user', sessionId: 'owner-' + projectId, workspace }, config)
    const code = projectId === 'north' ? 'BLUE-14' : 'GOLD-29'
    const summary = 'ORCHID batch code ' + code
    const { evidenceRef } = await engine.issueReviewEvidence({ context: owner, reason: 'Reviewed project specification', quote: summary })
    const receipt = await engine.createItem({ ttlDays: 30, record: { schemaVersion: 2, kind: 'fact', key: 'orchid.batch',
      scope: 'project', summary, evidenceRefs: [evidenceRef], payload: { subject: 'ORCHID', attribute: 'batch code', value: code } } }, 'user', { context: owner })
    assert.equal(receipt.state, 'active')
    ids.push(receipt.itemId)
    const agent = fixture().agent
    agent.session.id = 'worker-' + projectId
    agents.set(agent.session.id, agent)
    service.isolate(agent)
    const b = { ...binding, executor_session_id: agent.session.id, task_id: 'task-' + projectId, role_id: 'reviewer-' + projectId }
    bindings.set(agent, b)
    grants.set(agent, { ...b, mode: 'project', profile: owner.profile, workspace, project_id: workspace, expires_at_ms: Date.now() + 60_000 })
  }
  for (const [index, agent] of [...agents.values()].entries()) {
    const result = await service.read(agent, bindings.get(agent), { action: 'search', query: 'ORCHID' })
    assert.equal(result.status, 'ok')
    assert.deepEqual(result.items.map(row => row.id), [ids[index]])
    const item = result.items[0]
    assert.deepEqual(await service.read(agent, bindings.get(agent), { action: 'get', id: item.id, revision: item.revision, hash: item.hash }), result)
    assert.deepEqual(await service.read(agent, bindings.get(agent), { action: 'get', id: ids[1 - index] }), { status: 'not_found' })
  }
})

const storageCases = [
  { moduleName: 'store', createName: 'createStore', create: createStore },
  { moduleName: 'sqlite', createName: 'createSqliteStore', create: createSqliteStore },
]
for (const { moduleName, createName, create } of storageCases) test(`${moduleName} sees an independent process revoke a fact without advancing the writer's baseline`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'immunity-reader-'))
  const options = normalizeSettings({ ...settings, storage: { dir, backupKeep: 0 } })
  const store = create({}, () => {}, () => options)
  t.after(() => { try { store.close?.() } finally { rmSync(dir, { recursive: true, force: true }) } })
  store.read()
  const initial = emptyState(options)
  initial.items = [fact('permitted', {}, { type: 'memory', title: 'Archive', content: 'Archive is read-only' })]
  initial.meta = proofMeta
  store.write(initial)
  const prior = store.read()
  const before = store.readOrchestraSnapshot()
  const f = fixture({ readSnapshot: query => store.readOrchestraSnapshot(query) })
  f.service.isolate(f.agent)
  assert.equal((await f.get()).status, 'ok')
  // SQLite computes updatedAt at snapshot-read time. The durable record,
  // settings, audit and revision must stay unchanged.
  const after = store.readOrchestraSnapshot()
  assert.deepEqual({ ...after, updatedAt: before.updatedAt }, before)
  const moduleUrl = new URL(`../packages/memory-plugin/lib/${moduleName}.js`, import.meta.url).href
  execFileSync(process.execPath, ['--input-type=module', '-e',
    'const create=(await import(process.argv[1]))[process.argv[3]]; const store=create({},()=>{},()=>({storage:{dir:process.argv[2]}})); const s=store.read(); s.items[0].record.state="revoked"; store.write(s); store.close?.()', moduleUrl, dir, createName])
  assert.deepEqual(await f.get(), { status: 'not_found' })
  assert.throws(() => store.write(prior), { code: 'REVISION_CONFLICT' })
})

test('the installed DSH prompt assembler skips the Immunity provider for the worker and preserves its ordinary sibling', async t => {
  const root = resolve(process.env.PAIRED_EVAL_DSH_PACKAGE ?? join(process.env.APPDATA ?? '', 'npm/node_modules/@deepseek-ai/dsh/package.json'))
  let modules
  try {
    const runtime = createRequire(realpathSync(root))
    modules = ['cordis', 'dsh-scope', 'dsh-system-prompt', 'dsh-tools'].map(name => runtime.resolve('@deepseek-ai/' + name))
  }
  catch { return t.skip('requires the installed DSH prompt and scope services') }
  const [{ Context }, { createScope }, { SystemPrompt, renderPrompt }, { ToolsService }] = await Promise.all(modules.map(path => import(pathToFileURL(path).href)))
  const host = new Context()
  const prompt = new SystemPrompt(host, { includeHarnessIdentity: false,
    ...(typeof ToolsService.prototype.setRoot === 'function' && { personaPrefix: { get: () => '' }, personaSuffix: { get: () => '' } }) })
  const tools = new ToolsService(host)
  const lookup = typeof tools.executable === 'function' ? tools.executable.bind(tools) : tools.get.bind(tools)
  if (typeof tools.setExecutor === 'function') tools.setExecutor({ describe: definitions => ({ schemas: definitions.map(({ name, description, parameters }) => ({ name, description, parameters })) }) })
  else {
    const registry = createRequire(realpathSync(root)).resolve('@deepseek-ai/dsh-tool-registry-native')
    const { NativeToolRegistry } = await import(pathToFileURL(registry).href)
    tools.setRoot(new NativeToolRegistry())
  }
  const definition = name => ({ name, description: name, parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: value => [{ type: 'text', text: value }] }, execute: () => name })
  tools.register(definition('memory_search'))
  tools.register(definition('project_business'))
  let calls = 0
  prompt.section({ name: 'memory-plugin', order: 500, interpolate: false, text: () => { calls++; return 'fixture-persona' } })
  const f = fixture()
  const scope = createScope(host, f.agent)
  t.after(() => scope.dispose())
  f.agent.ctx = scope.ctx
  f.service.isolate(f.agent)
  assert.equal(lookup('memory_search', f.agent), undefined)
  assert.equal(lookup('memory_search')?.name, 'memory_search')
  assert.equal(lookup('project_business', f.agent)?.name, 'project_business')
  tools.register(definition('memory_write'))
  assert.equal(lookup('memory_write', f.agent), undefined)
  assert.equal(lookup('memory_write')?.name, 'memory_write')
  assert.doesNotMatch(renderPrompt(await prompt.assemble({ scope: f.agent, agent: f.agent })), /fixture-persona/u)
  assert.equal(calls, 0)
  assert.match(renderPrompt(await prompt.assemble({})), /fixture-persona/u)
  assert.equal(calls, 1)
})

for (const aliases of [false,true]) test('delegated search/get keep case-distinct project ownership across writes and an old snapshot (aliases='+aliases+')',async t=>{
  if(process.platform==='win32'){t.skip('requires a case-sensitive filesystem');return}
  const root=join(realpathSync(tmpdir()),'immunity-case-'+randomUUID())
  mkdirSync(root);t.after(()=>rmSync(root,{recursive:true,force:true}))
  const upper=join(root,'ProjectA'),lower=join(root,'projecta')
  mkdirSync(upper)
  try{mkdirSync(lower)}catch(error){if(error.code==='EEXIST'){t.skip('requires a case-sensitive filesystem');return}throw error}
  const dirs=[upper,lower],labels=['UPPER-14','lower-29']
  const config=normalizeSettings({storage:{dir:join(root,'db'),backupKeep:0},enhancement:{mode:'scoped',
    projectBindings:aliases?dirs.map((workspace,i)=>({projectId:'owner-'+i,profile:'default',workspaces:[workspace]})):[]}})
  const create=()=>createStore({},()=>{},()=>config)
  const store=create(),writer=await createEngine({store,initialSettings:config,log(){}})
  await writer.replaceSettings(config)
  const ids=[],refs=[],scopes=[],sessions=new Map(),controls=[]
  const summaries=labels.map(label=>'ORCHID case evidence '+label)
  for(const [i,workspace] of dirs.entries()){
    const owner=hostScope({role:'user',sessionId:'owner-'+i,workspace},config)
    scopes.push(owner)
    const {evidenceRef}=await writer.issueReviewEvidence({context:owner,quote:summaries[i],reason:'Reviewed in the original project'})
    refs.push(evidenceRef)
    const created=await writer.createItem({ttlDays:30,record:{schemaVersion:2,kind:'fact',key:'case.identity',
      scope:'project',summary:summaries[i],payload:{subject:'ORCHID',attribute:'id',value:labels[i]},evidenceRefs:[evidenceRef]}},'user',{context:owner})
    ids.push(created.itemId)
    assert.equal(created.state,'active')
    assert.equal(writer.getItem(created.itemId,owner).workspace,workspace)
    const legacy=await writer.createItem({layer:'L2',ttlDays:7,key:'case/legacy',workspace,title:'ORCHID legacy '+labels[i],content:'Independent case fixture '+labels[i]},'user')
    controls.push(legacy.id)
    sessions.set(owner.sessionId,{workspace,summary:summaries[i]})
  }
  assert.notEqual(ids[0],ids[1]);assert.notEqual(controls[0],controls[1])
  for(const [i,scope] of scopes.entries()){
    assert.equal(writer.getItem(controls[1-i],scope),undefined)
    const found=await writer.searchItems({query:'ORCHID',scope})
    assert(found.items.some(row=>row.id===ids[i]))
    assert(!found.items.some(row=>row.id===ids[1-i]||row.id===controls[1-i]))
  }
  const storage=create()
  const openHostSession=async id=>{
    const entry=sessions.get(id)
    return entry&&{id,header:{id,profile:'default',cwd:entry.workspace},inheritedEventCount:0,
      read:async()=>({events:[{seq:0,type:'user/message',data:{role:'user',source:{kind:'user'},content:entry.summary}}]}),close(){}}
  }
  async function readers(){
    const engine=await createEngine({store:storage,initialSettings:config,openHostSession,log(){}})
    const agents=new Map(),grants=new Map()
    const {service}=createOrchestraMemoryReader({get:key=>key==='agents'?agents:{protocol:1,authorize:a=>grants.get(a)}},engine,()=>storage.readOrchestraSnapshot())
    return dirs.map((workspace,i)=>{
      const agent=fixture().agent;agent.session.id='case-worker-'+i
      agents.set(agent.session.id,agent);service.isolate(agent)
      const b={...binding,executor_session_id:agent.session.id}
      grants.set(agent,{...b,mode:'project',profile:'default',workspace,project_id:workspace,expires_at_ms:Date.now()+60000})
      return query=>service.read(agent,b,query)
    })
  }
  async function assertIndependent(read){
    for(const [i,get] of read.entries()){
      const list=await get({action:'search',query:'ORCHID'})
      assert.equal(list.status,'ok')
      assert.deepEqual(list.items.map(row=>row.id),[ids[i]])
      assert.deepEqual(await get({action:'get',id:ids[i]}),list)
      assert.deepEqual(await get({action:'get',id:ids[1-i]}),{status:'not_found'})
    }
  }
  await assertIndependent(await readers())
  // Reproduce the old encoder on a real persisted record. Its project/scope key
  // and original session event were recorded independently of the folded workspace.
  const old=store.read()
  for(const [i,id] of ids.entries()){
    const row=old.items.find(item=>item.id===id)
    row.workspace=row.source.workspace=dirs[i].toLowerCase()
    Object.assign(old.meta.records.evidence[refs[i]],{actor:'agent',role:'user',sessionId:scopes[i].sessionId,
      seq:0,hash:recordHash(summaries[i]),workspace:dirs[i].toLowerCase()})
  }
  const uncertain=structuredClone(old.items.find(row=>row.id===ids[0]))
  uncertain.id='old-no-project';uncertain.workspace=uncertain.source.workspace=upper.toLowerCase()
  delete uncertain.record.projectId;delete uncertain.record.scopeId;delete uncertain.source.projectId
  const legacy={...uncertain,id:'old-path-only',source:{kind:'import',workspace:uncertain.workspace}}
  delete legacy.record
  old.items.push(uncertain,legacy)
  store.write(old)
  const restored=await readers()
  await assertIndependent(restored)
  for(const get of restored)for(const id of ['old-no-project','old-path-only'])assert.deepEqual(await get({action:'get',id}),{status:'not_found'})
  // Even when the folded path now exactly names the sibling, its session
  // header cannot confirm the first project's evidence or remap that fact.
  sessions.get(scopes[0].sessionId).workspace=lower
  assert.deepEqual(await restored[0]({action:'get',id:ids[0]}),{status:'unavailable'})
  assert.deepEqual(await restored[1]({action:'get',id:ids[0]}),{status:'not_found'})
})

test('DSH 0.3 keeps ordinary tools masked across reentrant change, late registration and a hidden root', () => {
  const f = fixture()
  const { agent } = f
  const names = ['memory_search', 'read']
  const masks = new Set()
  const visible = () => names.filter(name => ![...masks].some(mask => mask.includes(name)))
  let refresh, changes = 0
  agent.ctx.on = (event, callback) => { assert.equal(event, 'tools/change'); refresh = callback }
  agent.ctx.tools = {
    getAll(scope) { assert.equal(scope, agent); return visible().map(name => ({ name })) },
    restrict({ deny }) {
      assert.ok(++changes < 5)
      masks.add(deny)
      refresh()
      return () => { masks.delete(deny); refresh() }
    },
  }
  // A registered tool may already be hidden by the host or another restriction.
  const service = { register: () => () => {} }
  toolSurface(service, f.engine, () => true).register({ name: 'memory_write' })
  f.service.isolate(agent)
  assert.deepEqual(visible(), ['read'])
  assert.ok([...masks][0].includes('memory_write'))
  names.push('memory_write', 'memory_late')
  refresh()
  refresh()
  assert.deepEqual(visible(), ['read'])
  assert.equal(masks.size, 1)
  assert.equal(changes, 2)
})

test('missing or failed tool enumeration cannot authorize a child or fall back to stale data', async () => {
  for (const bad of [{ view: undefined }, { getAll() { throw new Error('unavailable') } }, { restrict: undefined }]) {
    const f = fixture()
    Object.assign(f.agent.ctx.tools, bad)
    assert.throws(() => f.service.isolate(f.agent), /unavailable|fresh scoped/)
    assert.deepEqual(await f.get(), { status: 'forbidden' })
  }
})

test('DSH 0.2 drops unloaded names before restricting a new registration', () => {
  const f = fixture()
  const { agent } = f
  const offered = new Set(['memory_search', 'memory_write', 'read'])
  let refresh
  const active = new Set()
  agent.ctx.on = (event, callback) => { refresh = callback }
  agent.ctx.tools = {
    view: () => ({ restrictableNames: offered }),
    restrict({ deny }) {
      assert.ok(deny.every(name => offered.has(name)))
      active.add(deny)
      refresh()
      return () => { active.delete(deny); refresh() }
    },
  }
  f.service.isolate(agent)
  offered.delete('memory_write')
  refresh()
  offered.add('memory_new')
  refresh()
  assert.deepEqual([...active], [['memory_new', 'memory_search']])
  offered.add('memory_write')
  refresh()
  assert.deepEqual([...active], [['memory_new', 'memory_search', 'memory_write']])
})
