import { hostScope } from './read-scope.js'

// Keep names even when hidden by an outer scope or waiting to be enabled.
// A new child can deny these before a tool is registered or reloaded.
const ordinary = new Set()
export const ordinaryMemoryTools = () => [...ordinary]

const resident = new Set(['memory_search', 'memory_get', 'memory_notes', 'memory_context'])
const discovery = 'memory_discover'

export function toolSurface(service, engine, isIsolated) {
  const initial = engine.getSettings().tools ?? {}
  const progressive = initial.progressive === true
  const capable = ['resolve', 'view', 'get', 'executable'].every(key => typeof service[key] === 'function')
  let alive = true
  let leases = new WeakMap()
  const definitions = new Map()
  const current = (name, agent) => !!agent && definitions.has(name) && service.get(name, agent) === definitions.get(name)
  function lease(exec, settings) {
    const agent = exec?.agent
    if (!agent?.session) return null
    const scope = hostScope({ ...exec, turnId: undefined }, settings)
    if (!scope.authorized || !scope.writeAuthorized || !scope.sessionId || !scope.turnId) {
      leases.delete(agent)
      return null
    }
    let entry = leases.get(agent)
    if (entry?.session !== agent.session || entry.turn !== scope.turnId) {
      entry = { session: agent.session, turn: scope.turnId, names: new Set() }
      leases.set(agent, entry)
    }
    return entry.names
  }
  const available = (name, exec, settings) => {
    if (isIsolated?.(exec?.agent)) return false
    if (!alive || settings.tools?.enabled === false) { leases = new WeakMap(); return false }
    if (!progressive || resident.has(name)) return true
    const agent = exec?.agent
    if (name !== discovery && !leases.get(agent)?.names.has(name)) return false
    const names = lease(exec, settings)
    if (!names || !current(discovery, agent)) { if (agent) leases.delete(agent); return false }
    if (!current(name, agent)) { names.delete(name); return false }
    return name === discovery || names.has(name)
  }
  return {
    register(definition) {
      const { name } = definition
      if (name.startsWith('memory_')) ordinary.add(name)
      if (!capable && (initial.enabled === false || (progressive && !resident.has(name)))) return
      const wrapped = { ...definition, async execute(args, exec) {
        if (!available(name, exec, engine.getSettings()) || (progressive && capable && !current(name, exec?.agent))) throw new Error('Memory tool is unavailable')
        return definition.execute(args, exec)
      } }
      const when = context => available(name, context, engine.getSettings())
      if (!progressive && capable && engine.onToolsEnabled) {
        let remove
        const sync = enabled => {
          if (!enabled) { remove?.(); remove = undefined }
          else if (!remove && alive) remove = service.register(wrapped)
        }
        definitions.set(name, wrapped)
        sync(initial.enabled !== false)
        const unsubscribe = engine.onToolsEnabled(sync)
        return () => { unsubscribe(); remove?.() }
      }
      const remove = service.register(wrapped, capable ? { when } : undefined)
      if (capable && (initial.enabled === false || (progressive && !resident.has(name)))) {
        let conditional = false
        try { conditional = service.view()?.registrations?.get(name)?.when === when }
        finally { if (!conditional) remove() }
        if (!conditional) return
      }
      definitions.set(name, wrapped)
      return remove
    },
    discovery: progressive && capable ? {
      name: discovery,
      description: 'List optional memory tools; load one for this turn or unload it. Call loaded tools normally from the next step.',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list','load','unload'] }, name: { type: 'string' } }, required: ['action'], additionalProperties: false },
      output: { schema: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } } }, required: ['names'] }, render: value => [{ type: 'text', text: value.names.join(', ') || '(none)' }] },
      execute({ action, name }, exec) {
        const names = lease(exec, engine.getSettings())
        const options = [...definitions.keys()].filter(key => key !== discovery && !resident.has(key) && current(key, exec.agent))
        for (const loaded of names) if (!options.includes(loaded)) names.delete(loaded)
        if (action === 'list') return { names: options }
        if (!options.includes(name) || !['load','unload'].includes(action)) throw new Error('Memory tool is unavailable')
        if (action === 'load') names.add(name)
        else names.delete(name)
        return { names: [...names].filter(key => options.includes(key)) }
      },
    } : null,
    stop() { alive = false; leases = new WeakMap(); definitions.clear() },
  }
}
