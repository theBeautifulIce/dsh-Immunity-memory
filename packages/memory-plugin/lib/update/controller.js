import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { latestRelease, downloadRelease, newer, validDigest, validRelease } from './releases.js'

const day = 24 * 60 * 60 * 1000
const ticket = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
const object = x => x && typeof x === 'object' && !Array.isArray(x)
const shape = (x, keys) => object(x) && Object.keys(x).every(k => keys.includes(k))
const validState = x => shape(x, ['automatic','checkedAt','latest','skipped','job']) && typeof x.automatic === 'boolean'
  && (x.checkedAt === undefined || Number.isSafeInteger(x.checkedAt) && x.checkedAt >= 0)
  && (x.latest === undefined || shape(x.latest, ['version','sha256','bytes']) && validRelease(x.latest))
  && (x.skipped === undefined || Array.isArray(x.skipped) && x.skipped.every(validDigest))
  && (x.job === undefined || x.latest && shape(x.job, ['ticket','pid','automatic']) && ticket(x.job.ticket)
    && Number.isSafeInteger(x.job.pid) && x.job.pid > 0 && typeof x.job.automatic === 'boolean')

export function createUpdates({ current, installer, signal, authorized, request, now = Date.now }) {
  const file = installer && join(installer.directory, 'settings.json')
  let state = { automatic: false }
  let active, problem, timer
  let damaged = false
  try {
    if (file && existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      if (!validState(saved)) throw Error('bad state')
      state = saved
    }
  } catch { damaged = true }

  const supported = () => !!installer && !damaged && !signal.aborted && authorized()
  function commit(change) {
    const updated = { ...state, ...change }
    if (!supported() || !validState(updated)) throw Error('更新设置暂时不可写。')
    mkdirSync(installer.directory, { recursive: true, mode: 0o700 })
    const temp = file + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(updated), { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
    state = updated
  }
  function status() {
    const view = { current, supported: supported(), automatic: state.automatic, latest: state.latest,
      checkedAt: state.checkedAt, available: newer(state.latest?.version, current), phase: 'idle' }
    if (damaged) return { ...view, phase: 'damaged' }
    if (active) return { ...view, phase: active.phase }
    if (problem) return { ...view, phase: problem }
    if (!state.job || !installer) return view
    let phase
    try { phase = installer.phase(state.job) } catch { phase = 'uncertain' }
    return { ...view, phase, ticket: state.job.ticket }
  }
  const pending = () => ['ready', 'verifying', 'installing', 'uncertain'].includes(status().phase)
  function start(intent) {
    if (!supported() || active || pending()) return
    const automatic = intent.action === 'automatic'
    const task = { abort: new AbortController(), phase: 'checking' }
    const stop = AbortSignal.any([signal, task.abort.signal])
    const live = () => active === task && !stop.aborted && supported() && (!automatic || state.automatic)
    active = task
    problem = undefined
    // The host never waits on GitHub or on the exit installer.
    void (async () => {
      try {
        const latest = await latestRelease(stop, request)
        if (!live()) return
        commit({ latest, checkedAt: now(), job: undefined })
        if (intent.action === 'check' || !newer(latest.version, current)) return
        if (automatic && state.skipped?.includes(latest.sha256)) return
        if (!automatic && (latest.version !== intent.version || latest.sha256 !== intent.sha256)) {
          problem = 'changed'
          return
        }
        task.phase = 'downloading'
        const data = await downloadRelease(latest, stop, request)
        if (!live()) return
        installer.stage(latest, data, automatic, job => commit({ job,
          skipped: state.skipped?.filter(hash => hash !== latest.sha256) }))
      } catch {
        if (live()) problem = task.phase === 'checking' ? 'checkFailed' : 'downloadFailed'
      } finally {
        if (active === task) active = undefined
      }
    })()
  }

  function cancel(disable) {
    if (!state.job) throw Error('安装安排已变化，请刷新。')
    installer.cancel(state.job)
    commit({ job: undefined, skipped: [...new Set([...(state.skipped ?? []), state.latest.sha256])],
      ...(disable ? { automatic: false } : {}) })
    problem = undefined
  }
  function action(input) {
    if (!object(input)) throw Error('无效的更新操作。')
    const only = (...keys) => shape(input, ['action', ...keys])
    if (input.action === 'status' && only()) return status()
    if (!supported()) throw Error('此安装方式不支持在线更新。')
    if (input.action === 'cancel' && only('ticket') && ticket(input.ticket) && input.ticket === state.job?.ticket) {
      cancel(false)
    } else if (input.action === 'automatic' && only('enabled') && typeof input.enabled === 'boolean') {
      if (!input.enabled) {
        active?.abort.abort()
        active = undefined
        if (state.job?.automatic) cancel(true)
        else commit({ automatic: false })
      } else {
        if (active || pending()) throw Error('已有更新正在处理。')
        commit({ automatic: true })
        start(input)
      }
    } else if ((input.action === 'check' && only()) ||
      (input.action === 'schedule' && only('version','sha256') && newer(input.version, current)
        && input.version === state.latest?.version && input.sha256 === state.latest.sha256)) {
      if (active || pending()) throw Error('已有更新正在处理。')
      start(input)
    } else throw Error('版本或安装安排已变化，请重新检查。')
    return status()
  }
  function tick() {
    if (signal.aborted) return
    if (state.automatic && (!state.checkedAt || now() - state.checkedAt >= day || state.checkedAt > now())) {
      start({ action: 'automatic' })
    }
    timer = setTimeout(tick, 3600000)
    timer.unref?.()
  }
  if (installer && !damaged && !signal.aborted) {
    timer = setTimeout(tick, 30000)
    timer.unref?.()
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }
  return { action, status }
}
