import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { canonicalWorkspace } from './read-scope.js'
import { NOTEBOOK_IDS } from './settings.js'
import { lockSnapshot } from './store.js'

const views = new Set([...NOTEBOOK_IDS, 'review'])

export function isNotebookProjectHome(item) {
  if (item?.type !== 'note' || item.status !== 'active' || item.isExpired === true || item.identityAmbiguous
    || item.duplicateOf != null || item.supersededBy != null) return false
  const record = item?.record
  if (record) return record.kind === 'project' && record.scope === 'project' && record.state === 'active'
    && record.pendingRevision == null && record.payload?.status !== 'archived'
  const migrated = item.migration
  return migrated?.kind === 'project' && migrated.placement === 'project' && migrated.needsReview === false
    && migrated.projectId != null && migrated.profile != null && migrated.detailOf == null && !migrated.retention
}

function checkpoint(value) {
  if (value == null || !views.has(value.view)) return null
  if (value.projectId == null) return { view: value.view }
  // projectId is the stable catalog entry ID selected by the manager.
  if (value.view !== 'project' || typeof value.projectId !== 'string'
    || value.projectId.trim() !== value.projectId || !value.projectId || value.projectId.length > 200) return null
  return { view: value.view, projectId: value.projectId }
}

function remove(file) {
  try { unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
}

function put(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`
  mkdirSync(dirname(file), { recursive: true })
  try {
    writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, file)
  } finally {
    remove(temporary)
  }
}

function read(file) {
  try {
    return checkpoint(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export function createNotebookNavigation(engineOf, profileDirectory) {
  const profile = typeof profileDirectory === 'string' && isAbsolute(profileDirectory)
    ? canonicalWorkspace(profileDirectory) : null
  function location(expectedStore) {
    if (profile == null) return null
    const path = engineOf().status().storage?.path
    if (typeof path !== 'string' || !isAbsolute(path) || path !== expectedStore) return null
    const store = canonicalWorkspace(path)
    const namespace = createHash('sha256').update(JSON.stringify([profile, store])).digest('hex')
    return join(dirname(path), 'notebook-navigation', `${namespace}.json`)
  }
  function canRestore(id) {
    const item = engineOf().getItem(id)
    return item?.id === id && isNotebookProjectHome(item)
  }
  return {
    get(value) {
      const file = location(value?.storageIdentity)
      if (!file) return null
      const observed = read(file)
      if (observed === undefined) return null
      if (observed && (!observed.projectId || canRestore(observed.projectId))) return observed
      const unlock = lockSnapshot(file)
      try {
        const saved = read(file)
        if (!saved) {
          remove(file)
          return null
        }
        if (!saved.projectId || canRestore(saved.projectId)) return saved
        const fallback = { view: saved.view }
        put(file, fallback)
        return fallback
      } finally {
        unlock()
      }
    },
    save(value) {
      const file = location(value?.storageIdentity)
      if (!file) return { saved: false }
      const state = checkpoint(value)
      if (!state || (state.projectId && !canRestore(state.projectId))) return { saved: false }
      mkdirSync(dirname(file), { recursive: true })
      const unlock = lockSnapshot(file)
      try { put(file, state) } finally { unlock() }
      return { saved: true }
    },
  }
}
