import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'

// Real native executor declarations, not a provider payload or a token estimate.
export async function verifySurface(installed, register = registerTools) {
  const real = pkg => import(pathToFileURL(join(resolve(installed), pkg, 'lib/index.js')))
  const [{ Context }, { SystemPrompt }, { ToolsService }, { createScope }, native] = await Promise.all(
    ['cordis','dsh-system-prompt','dsh-tools','dsh-scope','dsh-tool-executor-native'].map(real))
  const host = new Context()
  const prompt = new SystemPrompt(host, { includeHarnessIdentity: false })
  const service = new ToolsService(host)
  const executor = host.plugin(native)
  await executor.await()
  const settings = { tools: { enabled: true, progressive: false } }
  const engine = { getSettings: () => settings, stats: () => ({ total: 0 }) }
  const install = () => register({ tools: service }, engine, (_level, text) => { throw new Error(text) })
  let turn = 1
  const agent = id => ({ session: { id, header: { cwd: process.cwd() } },
    ctx: { get: () => ({ stateOf: () => ({ openTurnStartSeq: turn }) }) } })
  const a = agent('surface-a'), b = agent('surface-b'), child = agent('child')
  child.session.header.origin = 'subagent'
  const scope = createScope(host, a)
  const snapshots = []
  async function step(owner) {
    const context = { agent: owner, modelSelection: { model: 'no-request', provider: 'no-request' }, signal: new AbortController().signal }
    const set = await service.resolve(context)
    snapshots.push(set)
    const tools = (await prompt.assemble({ ...context, scope: owner, toolSet: set })).tools
    const names = tools.map(tool => tool.name).sort()
    return { names, bytes: Buffer.byteLength(JSON.stringify(tools)), get: name => service.executable(name, owner, set) }
  }
  const rows = {}
  const measure = (key, step) => rows[key] = { count: step.names.length, bytes: step.bytes, names: step.names }
  let stop = install()
  try {
    const full = await step(a)
    measure('full', full)
    assert.equal(full.names.length, 14)
    stop(); settings.tools.progressive = true; stop = install()
    const cold = await step(a)
    measure('cold', cold)
    assert.deepEqual(cold.names, ['memory_context','memory_discover','memory_get','memory_notes','memory_search'])
    assert.ok(cold.bytes < full.bytes)
    const discover = (action, name) => cold.get('memory_discover').execute({ action, ...(name ? {name} : {}) }, {agent:a})
    assert.ok((await discover('list')).names.includes('memory_write'))
    await assert.rejects(discover('load','pwsh'), /unavailable/)
    await discover('load','memory_stats')
    assert.deepEqual(await (await step(a)).get('memory_stats').execute({}, {agent:a}), {total:0})
    await discover('unload','memory_stats')
    await discover('load','memory_write')
    assert.equal(cold.get('memory_write'), undefined)
    const warm = await step(a)
    measure('writeLoaded', warm)
    const write = warm.get('memory_write')
    assert.ok(write)
    assert.deepEqual((await step(b)).names, cold.names)
    assert.ok(!(await step(child)).names.includes('memory_discover'))
    await discover('unload','memory_write')
    await assert.rejects(write.execute({}, {agent:a}), /unavailable/)
    assert.deepEqual((await step(a)).names, cold.names)
    await discover('load','memory_write')
    const lift = scope.ctx.tools.restrict({ deny: ['memory_write'] })
    try {
      assert.ok(!(await discover('list')).names.includes('memory_write'))
      await assert.rejects(discover('load','memory_write'), /unavailable/)
      assert.equal(warm.get('memory_write'), undefined)
      await assert.rejects(write.execute({}, {agent:a}), /unavailable/)
    } finally { lift() }
    assert.deepEqual((await step(a)).names, cold.names)
    await discover('load','memory_write')
    turn++
    assert.deepEqual((await step(a)).names, cold.names)
    await assert.rejects(write.execute({}, {agent:a}), /unavailable/)
    settings.tools.enabled = false
    assert.deepEqual((await step(a)).names, [])
    await assert.rejects(discover('list'), /unavailable/)
    settings.tools.enabled = true
    const stale = cold.get('memory_discover')
    stop()
    assert.deepEqual((await step(a)).names, [])
    await assert.rejects(stale.execute({action:'list'}, {agent:a}), /unavailable/)
    return rows
  } finally {
    stop(); snapshots.forEach(set => set.dispose()); await scope.dispose(); await executor.dispose()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/bench-tool-surface.mjs <installed @deepseek-ai module directory>')
  console.log(JSON.stringify(await verifySurface(process.argv[2]), null, 2))
}
