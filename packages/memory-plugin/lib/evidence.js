import { sourceMessageFromEvent } from './capture.js'
import { recordHash } from './records.js'
import { canonicalWorkspace } from './read-scope.js'

export async function recheckSessionEvidence(source, openHostSession) {
  const { seq, sessionId } = source
  if (!['user', 'assistant'].includes(source.role) || !Number.isSafeInteger(seq) || seq < 0 || !sessionId) {
    return { recheck: 'unavailable' }
  }
  let handle
  try {
    const signal = AbortSignal.timeout(2000)
    handle = await openHostSession?.(sessionId, signal)
    if (!handle) return { recheck: 'unavailable' }
    const { header } = handle
    if (handle.id !== sessionId || header?.id !== sessionId || (header.profile ?? 'default') !== source.profile
      || canonicalWorkspace(header.cwd) !== canonicalWorkspace(source.workspace)
      || seq < (handle.inheritedEventCount ?? 0)) return { recheck: 'unavailable' }
    const result = await handle.read(seq, 1, { signal })
    if (!Array.isArray(result?.events)) return { recheck: 'unavailable' }
    if (result.events.length === 0) return { recheck: 'missing' }
    const [event] = result.events
    const original = sourceMessageFromEvent(event)
    if (event.seq !== seq || original?.role !== source.role || recordHash(original.text) !== source.hash) {
      return { recheck: 'changed' }
    }
    return { recheck: 'verified', quote: original.text.slice(0, 2000) }
  } catch (error) {
    const kind = error?.name === 'SessionPersistenceNotFoundError' || error?.code === 'ENOENT'
      ? 'missing' : 'unavailable'
    return { recheck: kind }
  } finally {
    try { await handle?.close?.() } catch { /* the read result is already checked */ }
  }
}
