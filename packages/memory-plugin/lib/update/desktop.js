import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { identity, updatesDir } from './install.js'
import { PLUGIN } from './releases.js'

const entry = fileURLToPath(import.meta.url)
export const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

function environment() {
  const allowed = /^(?:path|pathext|systemroot|windir|comspec|userprofile|homedrive|homepath|home|appdata|localappdata|tmp|temp|tmpdir|lang|lc_all|xdg_config_home|xdg_cache_home|xdg_data_home)$/i
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)))
  if (process.platform === 'win32') {
    const system = join(process.env.SystemRoot, 'System32')
    env.PATH = system + ';' + (process.env.PATH ?? '')
    env.ComSpec = join(system, 'cmd.exe')
  }
  return env
}

export function desktopInstaller(profile, storage) {
  if (profile?.name !== 'desktop' || !profile.home || !profile.dir || !isAbsolute(profile.home) || !isAbsolute(profile.dir)) return
  const { dir, home } = profile
  const directory = updatesDir(home)
  const runtime = resolve(dirname(process.execPath), process.platform === 'darwin' ? '../Resources/runtime' : 'resources/runtime')
  const win = process.platform === 'win32'
  const node = join(runtime, 'primary-runtime', 'dependencies', 'node', 'bin', win ? 'node.exe' : 'node')
  const command = join(runtime, 'cli', 'bin', win ? 'dsh.cmd' : 'dsh')
  const path = (job, name) => join(directory, job.ticket, name)
  function check() {
    const current = identity(home)
    if (current.from !== version || !existsSync(node) || !existsSync(command)
      || realpathSync(dir) !== realpathSync(join(home, 'profiles', 'desktop'))
      || realpathSync(entry) !== realpathSync(join(dir, 'node_modules', PLUGIN, 'lib', 'update', 'desktop.js'))) {
      throw Error('unsupported host')
    }
    return current
  }
  try { check() } catch { return }

  return {
    directory,
    stage(release, bytes, automatic, record) {
      const ticket = randomUUID()
      const cwd = join(directory, ticket)
      const job = { ...check(), ...release, ticket, automatic, home, command, storage: storage && resolve(storage),
        owner: process.pid, desktop: process.ppid, executable: process.execPath }
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
      try {
        writeFileSync(join(cwd, 'package.json'), '{"type":"module"}', { flag: 'wx' })
        for (const name of ['archive.js', 'install.js', 'releases.js']) copyFileSync(join(dirname(entry), name), join(cwd, name))
        writeFileSync(join(cwd, 'candidate.tgz'), bytes, { flag: 'wx', mode: 0o600 })
        const child = spawn(node, ['install.js', JSON.stringify(job)], {
          cwd, detached: true, windowsHide: true, shell: false, stdio: 'ignore', env: environment(),
        })
        child.on('error', () => {}) // The parent also checks for a missing worker on the next status read.
        child.unref()
        if (!child.pid) throw Error('worker not started')
        record({ ticket, pid: child.pid, automatic })
        writeFileSync(join(cwd, 'armed'), '', { flag: 'wx', mode: 0o600 })
      } catch (error) {
        rmSync(join(cwd, 'candidate.tgz'), { force: true })
        throw error
      }
    },
    phase(job) {
      let value
      try { value = readFileSync(path(job, 'phase'), 'utf8') } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (value === 'installed' || value === 'failed') return value
      try { process.kill(job.pid, 0) } catch (error) {
        if (error.code === 'ESRCH') return 'failed'
        throw error
      }
      return value === 'ready' || value === 'installing' ? value : 'verifying'
    },
    cancel(job) {
      const cancelled = path(job, 'cancelled')
      try { renameSync(path(job, 'armed'), cancelled) } catch (error) {
        if (error.code === 'ENOENT' && (existsSync(cancelled) || ['installed','failed'].includes(this.phase(job)))) return
        throw Error('安装已开始或状态已变化，请刷新后核对。')
      }
    },
  }
}
