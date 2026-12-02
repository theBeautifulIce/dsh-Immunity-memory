import { recordHash } from './records.js'

export function sameImportedItem(existing, incoming, original) {
  const fields = ['type','layer','notebook','title','content','tags','questions','refs','indexMode','importance',
    'status','pinned','key','workspace','supersedes','supersededBy','validTo','conflicts','duplicateOf','migration']
  for (const name of ['ttlDays', 'expiresAt', 'validFrom']) if (original[name] != null) fields.push(name)
  return !existing.record && !incoming.record
    && recordHash(fields.map(name => existing[name])) === recordHash(fields.map(name => incoming[name]))
}

export function settingsChanges(before, after, path = '') {
  if (recordHash(before) === recordHash(after)) return []
  const object = value => value != null && typeof value === 'object' && !Array.isArray(value)
  if (object(before) && object(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key =>
      settingsChanges(before[key] ?? null, after[key] ?? null, path ? path + '.' + key : key))
  }
  if (path === 'prompt.customTemplates') {
    const byId = list => Object.fromEntries(list.map(t => [t.id, t]))
    return settingsChanges(byId(before ?? []), byId(after ?? []), path + '.byId')
  }
  return [{ path, before, after }]
}

export function createImportPreviews() {
  const plans = new Map()
  return {
    save(token, plan) {
      const now = Date.now()
      for (const [key, entry] of plans) if (entry.expires <= now) plans.delete(key)
      if (plans.size >= 8) plans.delete(plans.keys().next().value)
      plans.set(token, { ...plan, expires: now + 5 * 60_000 })
    },
    take(token, fingerprint) {
      const entry = plans.get(token)
      if (!entry || entry.fingerprint !== fingerprint || entry.expires <= Date.now()) return null
      plans.delete(token)
      return entry
    },
    clear() { plans.clear() },
  }
}
