// This file is copied out of node_modules before an update. Only the running version supplies code.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync,
  rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { inspect, verifyTree } from './archive.js'
import { PLUGIN, digest, newer, stable } from './releases.js'

const json = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
const profile = home => join(home, 'profiles', 'desktop')
const installed = home => join(profile(home), 'node_modules', PLUGIN)
export const updatesDir = home => join(home, 'memory-updater', 'desktop-releases')
const alive = pid => {
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

export function identity(home) {
  const manifest = json(join(profile(home), 'package.json'))
  const current = json(join(installed(home), 'package.json'))
  const dependency = manifest.dependencies?.[PLUGIN]
  if (!isAbsolute(home) || !lstatSync(installed(home)).isDirectory() || current.name !== PLUGIN || !stable(current.version)
    || typeof dependency !== 'string' || !/^(?:file:|https:\/\/).*\.tgz$/i.test(dependency)
    || !manifest.dsh?.profile?.bundles?.includes(PLUGIN)) throw Error('unmanaged installation')
  return { from: current.version, dependency }
}

export function confirm(job) {
  const { from, dependency } = identity(job.home)
  if (from !== job.from || dependency !== job.dependency || !newer(job.version, from)) throw Error('installation changed')
  if (!job.ticket) return // An explicit offline invocation has no pending Desktop ticket.
  const state = json(join(updatesDir(job.home), 'settings.json'))
  if (state.job?.ticket !== job.ticket || state.job.pid !== process.pid || state.job.automatic !== job.automatic
    || job.automatic && state.automatic !== true || state.latest?.version !== job.version
    || state.latest?.sha256 !== job.sha256 || state.latest?.bytes !== job.bytes) throw Error('permission changed')
}

function ensureClosed(executable) {
  const opts = { windowsHide: true, timeout: 7000, encoding: 'utf8' }
  if (process.platform === 'win32') {
    const result = execFileSync(join(process.env.SystemRoot, 'System32', 'tasklist.exe'), ['/FO','CSV','/NH'], opts)
    if (!result.includes('","') || /^"DeepSeek Harness\.exe",/im.test(result)) throw Error('quit Desktop before installing')
  } else {
    const names = execFileSync('/bin/ps', ['-A','-ww','-o','comm='], opts)
    const name = basename(executable)
    if (!names.trim() || names.split('\n').some(row => {
      const cmd = basename(row.trim())
      return cmd === name || (process.platform === 'linux' && cmd === name.slice(0,15))
    })) throw Error('quit Desktop before installing')
  }
}

function callDesktop(command, home, archive) {
  if (!/\/resources\/runtime\/cli\/bin\/dsh(?:\.cmd)?$/i.test(command.replaceAll('\\','/'))
    || !readFileSync(command, 'utf8').includes('dsh-desktop-host')) throw Error('Desktop CLI required')
  const args = ['plugin','--profile','desktop','add',archive]
  const options = { cwd: dirname(archive), windowsHide: true, stdio: 'ignore', env: { ...process.env, DSH_HOME: home } }
  if (process.platform === 'win32') {
    const all = [command, ...args]
    if (all.some(arg => /["%!\r\n\0]/.test(arg))) throw Error('unsupported batch path')
    const line = '"' + all.map(arg => '"' + arg + '"').join(' ') + '"'
    execFileSync(join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d','/v:off','/s','/c',line],
      { ...options, windowsVerbatimArguments: true })
  } else execFileSync(command, args, options)
}

// Keep the old plugin and a consistent SQLite snapshot, including committed WAL contents.
async function backup(job, root) {
  mkdirSync(root, { mode: 0o700 })
  for (const name of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml']) {
    const file = join(profile(job.home), name)
    if (existsSync(file)) copyFileSync(file, join(root, name))
  }
  let size = 0
  function snapshot(source, destination) {
    mkdirSync(destination, { mode: 0o700 })
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const before = join(source, entry.name), after = join(destination, entry.name)
      if (entry.isDirectory() && entry.name !== 'node_modules') snapshot(before, after)
      else if (entry.isFile() && (size += lstatSync(before).size) <= 64 * 1024 * 1024) {
        copyFileSync(before, after)
        if (!readFileSync(after).equals(readFileSync(before))) throw Error('inconsistent plugin backup')
      } else throw Error('unsupported plugin tree')
    }
  }
  snapshot(installed(job.home), join(root, PLUGIN))
  const storage = job.storage || join(job.home, 'storages', PLUGIN)
  const database = join(storage, 'memory.sqlite3')
  const store = join(storage, 'store.json')
  if (existsSync(store)) copyFileSync(store, join(root, 'store.json'))
  if (existsSync(database)) {
    const { DatabaseSync, backup: copyDatabase } = await import('node:sqlite')
    const target = join(root, 'memory.sqlite3')
    const db = new DatabaseSync(database, { readOnly: true })
    try { await copyDatabase(db, target) } finally { db.close() }
    const copy = new DatabaseSync(target, { readOnly: true })
    try {
      if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('database backup check failed')
    } finally { copy.close() }
  }
}

// Orchestra 0.2.5 verifies its archive before taking its profile lock. A free lock
// during that window does not mean it is safe to start another package manager.
export function orchestraPending(home) {
  const dir = join(home, 'orchestra-updater', 'desktop-releases')
  let job
  try { job = json(join(dir, 'settings.json')).job } catch { return false }
  if (!Number.isSafeInteger(job?.pid) || job.pid <= 0 || typeof job.ticket !== 'string'
    || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.ticket)) return false
  const at = name => join(dir, job.ticket, name)
  if (existsSync(at('cancelled')) || !alive(job.pid)) return false
  try {
    if (['installed','failed'].includes(readFileSync(at('phase'), 'utf8'))) return false
  } catch { /* A live worker can still be verifying. */ }
  return existsSync(at('armed')) || existsSync(at('claimed'))
}

async function claimLock(home, wait) {
  const parent = join(home, 'orchestra-updater')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const lock = join(parent, 'desktop.update-lock')
  for (let i = 0; ; i++) {
    if (orchestraPending(home)) {
      if (!wait || i >= 150) throw Error('Orchestra update pending')
      await delay(1000)
      continue
    }
    try { mkdirSync(lock); break } catch (error) {
      if (error.code !== 'EEXIST' || !wait || i >= 150) throw error
      await delay(1000)
    }
  }
  return lock
}

export async function install(job, bytes, hooks = {}) {
  const files = inspect(bytes, job)
  const closed = hooks.ensureClosed ?? ensureClosed
  const guard = () => { confirm(job); closed(job.executable) }
  // While Orchestra is installing, its CLI may itself appear as Desktop and
  // the shared profile can be between writes. Re-read both after taking the lock.
  if (!job.ticket) guard()
  const lock = await claimLock(job.home, !!job.ticket)
  const owner = join(lock, 'owner.json')
  const operation = join(job.home, 'memory-updater', 'operations', randomUUID())
  const receipt = { version: job.version, previous: job.from, sha256: job.sha256, startedAt: Date.now(), stage: 'backup' }
  try {
    writeFileSync(owner, JSON.stringify({ pid: process.pid }), { flag: 'wx' })
    guard()
    mkdirSync(operation, { recursive: true, mode: 0o700 })
    await backup(job, join(operation, 'backup'))
    const archive = join(operation, PLUGIN + '-' + job.version + '.tgz')
    writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 })
    if (digest(readFileSync(archive)) !== job.sha256) throw Error('persistent package mismatch')
    const before = json(join(profile(job.home), 'package.json'))
    receipt.stage = 'install'
    guard()
    await (hooks.callDesktop ?? callDesktop)(job.command, job.home, archive)
    receipt.stage = 'verify'
    const after = json(join(profile(job.home), 'package.json'))
    const dependency = after.dependencies?.[PLUGIN]
    if (!dependency?.startsWith('file:') || resolve(profile(job.home), dependency.slice(5)) !== resolve(archive)
      || !after.dsh?.profile?.bundles?.includes(PLUGIN)
      || before.dsh.profile.bundles.some(name => !after.dsh.profile.bundles.includes(name))
      || Object.entries(before.dependencies).some(([key, value]) => key !== PLUGIN && value !== after.dependencies[key])) {
      throw Error('unexpected profile change')
    }
    receipt.files = verifyTree(installed(job.home), files)
    receipt.stage = 'installed'
    return { operation, ...receipt }
  } finally {
    try {
      if (existsSync(operation)) writeFileSync(join(operation, 'receipt.json'), JSON.stringify({ ...receipt, endedAt: Date.now() }))
    } finally {
      rmSync(owner, { force: true })
      rmdirSync(lock)
    }
  }
}

async function waitForExit(job) {
  function progress(phase) {
    writeFileSync('phase.tmp', phase, { mode: 0o600 })
    renameSync('phase.tmp', 'phase')
  }
  try {
    // The parent records the ticket before arming. Do not leave an orphan if the parent died.
    for (let i = 0; !existsSync('armed') && !existsSync('cancelled') && i < 100 && alive(job.owner); i++) await delay(100)
    if (!existsSync('armed')) return
    const bytes = readFileSync('candidate.tgz')
    inspect(bytes, job)
    confirm(job)
    progress('ready')
    while (existsSync('armed') && (alive(job.owner) || alive(job.desktop))) await delay(1000)
    if (!existsSync('armed')) return
    renameSync('armed','claimed')
    progress('installing')
    await install(job, bytes)
    progress('installed')
  } catch {
    progress('failed')
    process.exitCode = 1
  } finally {
    rmSync('candidate.tgz', { force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const job = JSON.parse(process.argv[2])
  if (!job?.ticket || !Number.isSafeInteger(job.owner) || !Number.isSafeInteger(job.desktop)) throw Error('missing update ticket')
  await waitForExit(job)
}
