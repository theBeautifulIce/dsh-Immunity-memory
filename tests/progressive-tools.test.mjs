import assert from 'node:assert/strict'
import test from 'node:test'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'

const queries = ['memory_context','memory_get','memory_notes','memory_search']
function oldHost(config) {
  const definitions = new Map()
  const service = { register(def) { definitions.set(def.name, def); return () => definitions.delete(def.name) } }
  const settings = normalizeSettings({ tools: config })
  const stop = registerTools({tools:service}, {getSettings:()=>settings}, () => {})
  return { definitions, stop, settings }
}
test('legacy registration defaults to 14 and both switches survive normalization', () => {
  const {definitions, settings, stop} = oldHost({})
  assert.equal(settings.tools.progressive, false)
  assert.equal(definitions.size, 14)
  stop()
  assert.equal(definitions.size, 0)
  for (const progressive of [false,true]) {
    const off = oldHost({enabled:false, progressive})
    assert.equal(off.definitions.size, 0)
    off.stop()
  }
})
test('unsupported host registers only queries, denies stale calls after disable and unload', async () => {
  const {definitions, settings, stop} = oldHost({progressive:true})
  assert.deepEqual([...definitions.keys()].sort(), queries)
  const stale = definitions.get('memory_get')
  settings.tools.enabled = false
  await assert.rejects(stale.execute({},{}), /unavailable/)
  stop()
  settings.tools.enabled = true
  await assert.rejects(stale.execute({},{}), /unavailable/)
})
test('host advertising lookup but ignoring register.when cannot expose optional tools', () => {
  const defs = new Map()
  const tools = { register(def) { defs.set(def.name,def);return () => defs.delete(def.name) },
    resolve() {}, view() { return {registrations:new Map()} }, get(name) { return defs.get(name) }, executable() {} }
  const disabled = registerTools({tools},{getSettings:()=>({tools:{enabled:false,progressive:true}})},()=>{})
  assert.equal(defs.size, 0)
  disabled()
  const stop = registerTools({tools},{getSettings:()=>({tools:{progressive:true}})},()=>{})
  assert.deepEqual([...defs.keys()].sort(), queries)
  stop()
})
