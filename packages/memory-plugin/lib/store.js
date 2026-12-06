/**
 * 记忆数据的落盘层。
 *
 * 位置：`<DSH_HOME>/storages/dsh-memory-plugin/store.json`
 *   —— 优先用 Harness 发布的 `dshHomePath` 解析器，拿不到就退回 $DSH_HOME / ~/.dsh。
 *   设置里填了 `storage.dir` 时以它为准（重启插件后生效）。
 *
 * 为什么不用 profile 的 `cordis.patch.yml` 存数据：那是用户拥有的配置文件，
 * 插件每次写都会和配置编辑器打架、丢注释。插件自己的 JSON 文件归插件所有，
 * 语义清楚：设置页的选择优先于 patch 行，删掉文件就回到出厂默认。
 *
 * 写盘策略：先写同目录的 `.tmp` 再 `rename`（原子替换），写之前按份数轮转备份。
 * 写入失败抛出错误，便于调用方撤销尚未落盘的变更。
 */
import { closeSync, copyFileSync, existsSync, linkSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'

export const STORE_FILE = 'store.json'
export const STORE_VERSION = 1

/** 解析数据文件路径。 */
export function resolveStorePath(ctx, settings) {
  const override = typeof settings?.storage?.dir === 'string' ? settings.storage.dir.trim() : ''
  if (override !== '') return join(override, STORE_FILE)
  try {
    const homePath = ctx?.get?.('dshHomePath')
    if (typeof homePath === 'function') return homePath('storages', 'dsh-memory-plugin', STORE_FILE)
  } catch {
    /* 退回环境变量 */
  }
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'storages', 'dsh-memory-plugin', STORE_FILE)
}

/** 空状态。 */
export function emptyState(settings) {
  const now = new Date().toISOString()
  return {
    version: STORE_VERSION,
    createdAt: now,
    updatedAt: now,
    settings,
    items: [],
    audit: [],
    meta: {
      lastMaintenance: null,
      lastReflect: null,
      lastCleanup: null,
      writes: 0,
      searches: 0,
      lastError: null,
      audit: { version: 1, runs: [] },
    },
  }
}

/**
 * 创建一个持久化句柄。
 *
 * @param ctx   Cordis 上下文（只用于解析路径）。
 * @param log   `(level, text) => void`。
 * @param getSettings 读取当前设置的函数（决定 storage.dir / backupKeep）。
 */
export function createStore(ctx, log, getSettings) {
  const settingsOf = () => (typeof getSettings === 'function' ? getSettings() : undefined)
  let path = resolveStorePath(ctx, settingsOf())
  let revision
  let hydratedItems
  let roleIndex

  const store = {
    get path() {
      return path
    },
    /** 数据目录（备份、诊断文件都放这里）。 */
    get dir() {
      return dirname(path)
    },
    /** 设置里的目录改过之后重新解析路径。 */
    refreshPath() {
      const next = resolveStorePath(ctx, settingsOf())
      if (next !== path) {
        path = next
        revision = undefined
        hydratedItems = undefined
        return true
      }
      return false
    },
    acceptHydratedState(state) {
      hydratedItems = new Map(state.items.map((item) => [item.id, JSON.stringify(item)]))
    },
    /** 文件信息，设置页展示用。 */
    info() {
      try {
        const stat = statSync(path)
        return { engine: 'json', path, dir: dirname(path), exists: true, bytes: stat.size, modifiedAt: stat.mtime.toISOString() }
      } catch {
        return { engine: 'json', path, dir: dirname(path), exists: false, bytes: 0, modifiedAt: null }
      }
    },
    readOrchestraSnapshot(query) {
      try {
        const bytes = readFileSync(path)
        if (!query) return JSON.parse(bytes)
        // JSON can be edited by an independent process. Compare the actual bytes
        // before reusing its detached index, even if timestamps were preserved.
        const digest = createHash('sha256').update(bytes).digest('hex')
        if (roleIndex?.digest !== digest) {
          const state = JSON.parse(bytes), byId = new Map(), byScope = new Map()
          for (const item of state.items) {
            const rows = byId.get(item.id) ?? []
            rows.push(item); byId.set(item.id, rows)
            if (typeof item.record?.scopeId !== 'string') continue
            const ids = byScope.get(item.record.scopeId) ?? new Set()
            ids.add(item.id); byScope.set(item.record.scopeId, ids)
          }
          roleIndex = { digest, byId, byScope: new Map([...byScope].map(([key, ids]) => [key, [...ids].sort()])),
            settings: state.settings, evidence: state.meta?.records?.evidence ?? {} }
        }
        const ordered = roleIndex.byScope.get(query.scopeId) ?? []
        let start = 0, end = ordered.length
        if (!query.ids && query.after) {
          while (start < end) {
            const middle = Math.floor((start + end) / 2)
            if (ordered[middle] <= query.after) start = middle + 1
            else end = middle
          }
        }
        const ids = query.ids ?? ordered.slice(start,start+64)
        const items = ids.flatMap(id => roleIndex.byId.get(id) ?? [])
        const evidence = Object.create(null)
        for (const item of items) for (const ref of item.record?.evidenceRefs ?? []) {
          if (Object.hasOwn(roleIndex.evidence,ref)) evidence[ref]=roleIndex.evidence[ref]
        }
        return {settings:roleIndex.settings,items,meta:{records:{evidence}},next:!query.ids && ids.length===64 ? ids.at(-1) : null}
      } catch (error) {
        if (error.code === 'ENOENT' && revision === null) return { items: [], settings: settingsOf() }
        throw error
      }
    },
    /**
     * 读取状态。文件不存在、损坏、版本不认识时返回 `undefined`，
     * 由调用方决定用空状态还是报错。
     */
    read() {
      let text
      try {
        text = readFileSync(path, 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        revision = null
        return undefined
      }
      try {
        const parsed = JSON.parse(text)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid memory snapshot')
        revision = parsed.storageRevision ?? null
        return parsed
      } catch (error) {
        log('warn', `store.json 解析失败（${message(error)}）`)
        try {
          copyFileSync(path, `${path}.corrupt-${Date.now()}`)
        } catch {
          /* 尽力而为 */
        }
        throw error
      }
    },
    /** 在带修订检查的文件锁下原子提交。 */
    write(state, { replaceAudit = false } = {}) {
      mkdirSync(dirname(path), { recursive: true })
      const unlock = lockSnapshot(path)
      const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`
      try {
        const persisted = readSnapshotForWrite(path)
        const actual = persisted?.storageRevision ?? null
        if (revision !== undefined && actual !== revision) {
          throw Object.assign(new Error('记忆库快照已经更新，请重新加载'), { code: 'REVISION_CONFLICT' })
        }
        const updatedAt = new Date().toISOString()
        const next = randomUUID()
        const quarantine = duplicateItemIds(persisted?.items)
        const originalItems = Array.isArray(persisted?.items) ? persisted.items : []
        const originalAudit = Array.isArray(persisted?.audit) ? persisted.audit : []
        const matchedItems = new Map(originalItems.map((item) => [item?.id, item]))
        const items = Array.isArray(state.items) ? state.items : []
        const audit = Array.isArray(state.audit) ? state.audit : []
        const mutableItems = items.filter((item) => !quarantine.has(item?.id))
        const mutableIds = new Set(mutableItems.map((item) => item.id))
        if (duplicateItemIds(mutableItems).size > 0) throw new Error('Snapshot contains duplicate item IDs')
        const unchangedRawItem = (item) => hydratedItems?.get(item.id) === JSON.stringify(item)
          ? matchedItems.get(item.id) ?? item : item
        const keepAudit = hydratedItems && !replaceAudit
          ? [...originalAudit, ...newAuditEntries(audit, originalAudit.map(auditSignature))]
          : [...audit.filter((entry) => !quarantine.has(entry?.change?.itemId)),
              ...originalAudit.filter((entry) => quarantine.has(entry?.change?.itemId))]
        const snapshot = {
          ...state, storageRevision: next, updatedAt,
          items: [...mutableItems.map(unchangedRawItem), ...originalItems.filter((item) => quarantine.has(item?.id)
            || (hydratedItems && !hydratedItems.has(item?.id) && !mutableIds.has(item?.id)))],
          audit: keepAudit,
        }
        writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, {
          flag: 'wx', flush: true,
        })
        rotateBackups(path, settingsOf()?.storage?.backupKeep ?? 0)
        renameSync(tmp, path)
        revision = next
        if (hydratedItems) hydratedItems = new Map(mutableItems.map((item) => [item.id, JSON.stringify(item)]))
        state.updatedAt = updatedAt
        return updatedAt
      } catch (error) {
        log('warn', `写入 ${path} 失败：${message(error)}`)
        throw error
      } finally {
        removeQuietly(tmp)
        unlock()
      }
    },
  }
  return store
}

function readSnapshotForWrite(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function duplicateItemIds(items) {
  const counts = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item?.id === 'string') counts.set(item.id, (counts.get(item.id) ?? 0) + 1)
  }
  return new Map([...counts].filter(([, count]) => count > 1))
}

export function auditSignature(entry) {
  return JSON.stringify([entry?.at, entry?.action, entry?.change?.itemId, entry?.change?.operation, entry?.actor])
}

/** Engine snapshots contain a bounded audit view. Persist newly added rows by identity. */
export function newAuditEntries(entries, storedSignatures) {
  const remaining = new Map()
  for (const signature of storedSignatures) remaining.set(signature, (remaining.get(signature) ?? 0) + 1)
  return entries.filter((entry) => {
    const signature = auditSignature(entry)
    const count = remaining.get(signature) ?? 0
    if (count > 0) remaining.set(signature, count - 1)
    return count === 0
  })
}

export function lockSnapshot(path) {
  const lock = `${path}.lock`
  const token = randomUUID()
  const owner = `${lock}.${token.slice(0, 12)}`
  const conflict = () => Object.assign(new Error(`记忆库已有写入锁：${lock}`), { code: 'REVISION_CONFLICT' })
  try {
    writeFileSync(owner, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' })
    try {
      linkSync(owner, lock)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const previous = snapshotLockOwner(lock)
      if (!previous || !definitelyDead(previous.pid)) throw conflict()
      // A guard unique to the previous lock prevents two reclaimers from
      // unlinking a replacement lock after another writer acquired it.
      const guard = `${lock}.recover-${previous.token}`
      let fd
      try {
        fd = openSync(guard, 'wx')
      } catch (claimError) {
        if (claimError.code === 'EEXIST') throw conflict()
        throw claimError
      }
      try {
        if (snapshotLockOwner(lock)?.token !== previous.token || !definitelyDead(previous.pid)) throw conflict()
        unlinkSync(lock)
        try {
          linkSync(owner, lock)
        } catch (claimError) {
          if (claimError.code === 'EEXIST') throw conflict()
          throw claimError
        }
      } finally {
        closeSync(fd)
        removeQuietly(guard)
      }
    }
    return () => removeQuietly(lock)
  } finally {
    removeQuietly(owner)
  }
}

function snapshotLockOwner(path) {
  try {
    const owner = JSON.parse(readFileSync(path, 'utf8'))
    if (Number.isSafeInteger(owner?.pid) && owner.pid > 0 && /^[0-9a-f-]{36}$/.test(owner?.token ?? '')) return owner
  } catch {
    // Fail closed if the lock cannot be read or has no proven owner.
  }
  return null
}

function definitelyDead(pid) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error.code === 'ESRCH'
  }
}

/** 把当前文件轮转成 store.bak-1.json … store.bak-N.json。 */
function rotateBackups(path, keep) {
  const count = Number.isFinite(keep) ? Math.max(0, Math.min(20, Math.trunc(keep))) : 0
  if (count === 0 || !existsSync(path)) return
  for (let index = count; index >= 2; index -= 1) {
    const from = `${path}.bak-${index - 1}`
    const to = `${path}.bak-${index}`
    if (!existsSync(from)) continue
    try {
      copyFileSync(from, to)
    } catch {
      /* 备份失败不阻塞保存 */
    }
  }
  try {
    copyFileSync(path, `${path}.bak-1`)
  } catch {
    /* 同上 */
  }
}

/** 删除临时文件（测试与手动修复用）。 */
export function removeQuietly(file) {
  try {
    unlinkSync(file)
  } catch {
    /* 不存在就算了 */
  }
}

export function message(error) {
  return error instanceof Error ? error.message : String(error)
}

