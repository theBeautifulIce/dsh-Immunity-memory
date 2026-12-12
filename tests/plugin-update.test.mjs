import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { createUpdates } from '../packages/memory-plugin/lib/update/controller.js'
import { digest, downloadRelease, newer, parseRelease, PLUGIN } from '../packages/memory-plugin/lib/update/releases.js'
import { confirm, identity, install, orchestraPending, updatesDir } from '../packages/memory-plugin/lib/update/install.js'
import { inspect } from '../packages/memory-plugin/lib/update/archive.js'
import { version } from '../packages/memory-plugin/lib/update/desktop.js'

const payload = Buffer.from('test download')
function release(v = '0.6.2', data = payload) {
  const name = PLUGIN + '-' + v + '.tgz'
  return { draft: false, prerelease: false, tag_name: 'v' + v, assets: [{
    state: 'uploaded', name, digest: 'sha256:' + digest(data), size: data.length,
    browser_download_url: 'https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/download/v' + v + '/' + name,
  }] }
}
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-memory-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('only a unique stable asset in this project and a higher version qualify', () => {
  assert.ok(newer('0.6.10', '0.6.9'))
  for (const v of ['0.5.9','0.6.0','0.6.1-rc.2','0.06.9','0.6.9+build','../1.0.0']) assert.equal(newer(v, '0.6.0'), false)
  assert.equal(parseRelease(release()).sha256, digest(payload))
  for (const prop of [{ draft: true }, { prerelease: true }, { tag_name: 'v0.6.2-rc.1' },
    { assets: [] }, { assets: [...release().assets, ...release().assets] }]) assert.throws(() => parseRelease({ ...release(), ...prop }))
  for (const prop of [{ state: 'pending' }, { name: 'source.zip' }, { size: 1e9 }, { digest: null },
    { browser_download_url: 'https://github.com/other/plugin/releases/other.tgz' }]) {
    assert.throws(() => parseRelease({ ...release(), assets: [{ ...release().assets[0], ...prop }] }))
  }
})

test('rejects redirects outside the asset service, second redirects, truncation and mismatched digests', async () => {
  const ref = parseRelease(release())
  const run = request => downloadRelease(ref, new AbortController().signal, request)
  for (const target of ['https://example.com/file', 'https://user@release-assets.githubusercontent.com/a']) {
    await assert.rejects(run(async () => Response.redirect(target)))
  }
  const asset = 'https://release-assets.githubusercontent.com/test'
  await assert.rejects(run(async () => Response.redirect(asset)))
  for (const body of ['too small', 'too long for this package', 'fake download']) await assert.rejects(run(async () => new Response(body)))
  assert.deepEqual(await run(async (url, init) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.headers.Authorization, undefined)
    return url === asset ? new Response(payload) : Response.redirect(asset)
  }), payload)
})

function setup(t, directory = temporary(t)) {
  const stop = new AbortController()
  t.after(() => stop.abort())
  const fx = {
    directory, remote: release(), calls: [], stages: [], phase: 'ready', allowed: true,
    async request(url) {
      fx.calls.push(url)
      if (fx.wait) await fx.wait
      if (fx.offline) throw Error('offline')
      return url.endsWith('/latest') ? Response.json(fx.remote) : new Response(fx.body ?? payload)
    },
    installer: {
      directory,
      stage(ref, data, automatic, record) {
        assert.deepEqual(data, fx.body ?? payload)
        fx.stages.push(ref)
        record({ ticket: crypto.randomUUID(), pid: process.pid, automatic })
      },
      phase() {
        if (fx.unreadable) throw Error('read error')
        return fx.phase
      },
      cancel(job) {
        if (fx.claimed) throw Error('already installing')
        fx.cancelled = job.ticket
      },
    },
  }
  const { action, status } = createUpdates({ current: '0.6.0', authorized: () => fx.allowed,
    signal: stop.signal, installer: fx.installer, request: fx.request })
  return Object.assign(fx, { status, stop, act: (op, args = {}) => action({ action: op, ...args }),
    schedule: () => { const { version, sha256 } = status().latest; return action({ action: 'schedule', version, sha256 }) },
    async done() {
      for (let i = 0; i < 100; i++) {
        if (!['downloading','checking'].includes(status().phase)) return status()
        await delay(5)
      }
      throw Error('update did not settle')
    },
  })
}

test('default is offline, checking alone never stages and confirmation binds to exact metadata', async t => {
  const fx = setup(t)
  assert.equal(fx.act('status').automatic, false)
  assert.equal(fx.calls.length, 0)
  for (const [op, args] of [['automatic',{ enabled: 'true' }],['check',{ url: 'other' }],['cancel',{}],['schedule',{}]]) {
    assert.throws(() => fx.act(op, args))
  }
  fx.act('check')
  await fx.done()
  assert.equal(fx.calls.length, 1)
  assert.equal(fx.stages.length, 0)
  fx.remote = release('0.6.2', Buffer.from('replacement'))
  fx.schedule()
  assert.equal((await fx.done()).phase, 'changed')
  assert.equal(fx.stages.length, 0)
  fx.remote = release()
  fx.act('check')
  await fx.done()
  fx.schedule()
  const ready = await fx.done()
  assert.equal(ready.phase, 'ready')
  assert.equal(ready.automatic, false)
  assert.throws(() => fx.act('check'))
  assert.throws(() => fx.act('cancel', { ticket: crypto.randomUUID() }))
  fx.act('cancel', { ticket: ready.ticket })
  assert.equal(fx.cancelled, ready.ticket)
  fx.schedule()
  assert.notEqual((await fx.done()).ticket, ready.ticket)
})

test('cancelled digests survive multiple releases and restart, a manual action can opt back in', async t => {
  const first = setup(t)
  first.act('automatic', { enabled: true })
  const ticket = (await first.done()).ticket
  first.act('cancel', { ticket })
  first.stop.abort()
  const second = setup(t, first.directory)
  assert.equal(second.status().automatic, true)
  second.body = Buffer.from('different')
  second.remote = release('0.6.3', second.body)
  second.act('automatic', { enabled: true })
  second.act('cancel', { ticket: (await second.done()).ticket })
  second.stop.abort()
  const after = setup(t, first.directory)
  after.act('automatic', { enabled: true })
  assert.equal((await after.done()).phase, 'idle')
  assert.equal(after.stages.length, 0)
  after.schedule()
  assert.equal((await after.done()).phase, 'ready')
  after.act('automatic', { enabled: false })
  assert.equal(after.status().phase, 'ready') // manually scheduled installation is independent
})

test('unreadable progress cannot abandon a ticket or report cancellation after claim', async t => {
  const fx = setup(t)
  fx.act('automatic', { enabled: true })
  const { ticket } = await fx.done()
  fx.unreadable = true
  assert.equal(fx.status().phase, 'uncertain')
  assert.throws(() => fx.act('check'))
  fx.claimed = true
  assert.throws(() => fx.act('automatic', { enabled: false }))
  assert.equal(fx.status().automatic, true)
  fx.claimed = false
  fx.act('automatic', { enabled: false })
  assert.equal(fx.cancelled, ticket)
  assert.equal(fx.status().automatic, false)
})

test('shutdown, revoked authority or disabling during a request cannot arm an install', async t => {
  for (const stop of [f => f.stop.abort(), f => { f.allowed = false }, f => f.act('automatic', { enabled: false })]) {
    const fx = setup(t)
    let resume
    fx.wait = new Promise(resolve => { resume = resolve })
    fx.act('automatic', { enabled: true })
    stop(fx)
    resume()
    await delay(10)
    assert.equal(fx.stages.length, 0)
  }
})

test('network failures permit retry, malformed settings cannot authorize a job', async t => {
  const fx = setup(t)
  fx.offline = true
  fx.act('check')
  assert.equal((await fx.done()).phase, 'checkFailed')
  fx.offline = false
  fx.act('check')
  assert.equal((await fx.done()).phase, 'idle')
  const dir = temporary(t)
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ automatic:true, job: { ticket:'../untrusted' } }))
  const damaged = setup(t, dir)
  assert.equal(damaged.status().phase, 'damaged')
  assert.throws(() => damaged.act('automatic', { enabled: true }))
  assert.equal(damaged.calls.length, 0)
})

// Construct the same regular-file USTAR layout as npm without downloading packages or running lifecycle scripts.
function fixture(change = () => {}) {
  const pkg = JSON.parse(readFileSync(new URL('../packages/memory-plugin/package.json', import.meta.url)))
  const entries = new Map(['index.js','client.js','package.json','README.md','icon.svg','cordis.patch.yml',
    'lib/engine.js','lib/api.js','lib/storage.js','lib/settings.js','lib/store.js','lib/sqlite.js',
    'lib/go-store.js','lib/native.js','lib/orchestra-reader.js','lib/update/desktop.js','lib/update/install.js',
    'lib/update/controller.js','lib/update/archive.js','lib/update/releases.js','assets/endfield.css',
    'locale/zh.json','locale/en.json','bin/win32-x64/memory-service.exe','native/win32-x64/memory-core.exe']
    .map(name => [name, 'fixture']))
  entries.set('client.js','window.__ModuleLoader__.load({})')
  entries.set('index.js','export async function apply(){}')
  entries.set('cordis.patch.yml',readFileSync(new URL('../packages/memory-plugin/cordis.patch.yml',import.meta.url)))
  change(entries, pkg)
  entries.set('package.json', JSON.stringify(pkg))
  const chunks = []
  for (const [name, value] of entries) {
    const data = Buffer.from(value)
    const header = Buffer.alloc(512)
    header.write('package/' + name)
    header.write(data.length.toString(8).padStart(11,'0'), 124)
    header.fill(32,148,156)
    header.write('0',156)
    header.write('ustar',257)
    header.write(header.reduce((n,x) => n+x,0).toString(8).padStart(7,'0') + '\0',148)
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  const bytes = gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]))
  return { bytes, ref: { version, bytes: bytes.length, sha256: digest(bytes) } }
}

test('package inspection rejects missing entry points, undeclared files, wrong plugins and install hooks', () => {
  const ok = fixture()
  assert.ok(inspect(ok.bytes, ok.ref).has('client.js'))
  assert.throws(() => inspect(ok.bytes, { ...ok.ref, sha256: '0'.repeat(64) }))
  for (const change of [
    entries => entries.delete('lib/update/install.js'),
    entries => entries.set('../escape', 'file'),
    entries => entries.set('bin/install.exe', 'file'),
    entries => entries.set('lib/other.txt', 'file'),
    (entries, pkg) => { pkg.scripts = { postinstall: 'unexpected' } },
    (entries, pkg) => { pkg.name = 'dsh-orchestra' },
    (entries, pkg) => { pkg.dsh.client.inject = [] },
  ]) {
    const { bytes, ref } = fixture(change)
    assert.throws(() => inspect(bytes, ref))
  }
})

function oldDesktop(t) {
  const home = temporary(t)
  const profile = join(home,'profiles','desktop'), root = join(profile,'node_modules',PLUGIN)
  const storage = join(home,'storages',PLUGIN)
  const pkgFile = join(profile,'package.json')
  const before = { dependencies: { [PLUGIN]:'file:previous.tgz', 'dsh-orchestra':'file:orchestra.tgz' },
    dsh: { profile: { bundles:[PLUGIN,'dsh-orchestra'] } } }
  mkdirSync(storage, { recursive:true })
  mkdirSync(root, { recursive:true })
  writeFileSync(pkgFile, JSON.stringify(before))
  writeFileSync(join(root,'package.json'),JSON.stringify({ name:PLUGIN, version:'0.6.0' }))
  writeFileSync(join(storage,'store.json'),'{"keep":true}')
  const input = fixture()
  const job = { ...input.ref, ...identity(home), home }
  return { home, root, pkgFile, before, job, storage, bytes:input.bytes,
    lock:join(home,'orchestra-updater','desktop.update-lock'),
    callDesktop(command, target, path) {
      assert.equal(target,home)
      const files = inspect(readFileSync(path), input.ref)
      for (const [name, bytes] of files) {
        const file = join(root,name)
        mkdirSync(dirname(file),{recursive:true})
        writeFileSync(file,bytes)
      }
      writeFileSync(pkgFile,JSON.stringify({ ...before, dependencies: { ...before.dependencies, [PLUGIN]:'file:' + path } }))
    },
  }
}

test('backs up committed WAL rows and the JSON store, leaves other plugins intact and verifies installed bytes', async t => {
  const fx = oldDesktop(t)
  const db = new DatabaseSync(join(fx.storage,'memory.sqlite3'))
  try {
    db.exec("pragma journal_mode=WAL;CREATE TABLE notes(id INTEGER);INSERT INTO notes VALUES(27)")
    const result = await install(fx.job, fx.bytes, { ensureClosed() {}, callDesktop:fx.callDesktop })
    assert.equal(result.stage, 'installed')
    const backup = join(result.operation,'backup')
    assert.equal(readFileSync(join(backup,'store.json'),'utf8'),'{"keep":true}')
    const copy = new DatabaseSync(join(backup,'memory.sqlite3'), { readOnly:true })
    try { assert.equal(copy.prepare('SELECT id FROM notes').get().id,27) } finally { copy.close() }
    assert.equal(db.prepare('SELECT id FROM notes').get().id,27)
    assert.equal(existsSync(fx.lock),false)
    assert.throws(() => confirm(fx.job))
  } finally { db.close() }
})

test('refuses an active Orchestra lock, a reopened Desktop and failed backups before any install', async t => {
  for (const mode of ['locked','reopened','damaged']) {
    const fx = oldDesktop(t)
    if (mode === 'locked') mkdirSync(fx.lock, { recursive:true })
    if (mode === 'damaged') writeFileSync(join(fx.storage,'memory.sqlite3'),'invalid database')
    let calls = 0, checks = 0
    await assert.rejects(install(fx.job, fx.bytes, {
      ensureClosed() { if (++checks === 3 && mode === 'reopened') throw Error('opened') },
      callDesktop() { calls++ },
    }))
    assert.equal(calls,0)
    assert.equal(existsSync(fx.lock),mode === 'locked')
    assert.equal(identity(fx.home).from,'0.6.0')
  }
})

test('a zero exit with wrong files, missing sibling dependency or an interrupted install cannot report success', async t => {
  for (const mode of ['files','profile','interrupted']) {
    const fx = oldDesktop(t)
    await assert.rejects(install(fx.job, fx.bytes, { ensureClosed() {}, callDesktop(...args) {
      if (mode === 'interrupted') throw Error('CLI interrupted')
      fx.callDesktop(...args)
      if (mode === 'files') writeFileSync(join(fx.root,'index.js'),'corrupt')
      else {
        const after = JSON.parse(readFileSync(fx.pkgFile))
        delete after.dependencies['dsh-orchestra']
        writeFileSync(fx.pkgFile,JSON.stringify(after))
      }
    } }))
    assert.equal(existsSync(fx.lock),false)
    assert.equal(readFileSync(join(fx.storage,'store.json'),'utf8'),'{"keep":true}')
    const operations = join(fx.home,'memory-updater','operations')
    const [op] = readdirSync(operations)
    assert.ok(existsSync(join(operations,op,'backup',PLUGIN,'package.json')))
    assert.notEqual(JSON.parse(readFileSync(join(operations,op,'receipt.json'))).stage,'installed')
  }
})

test('an Orchestra worker takes precedence even before the shared lock exists, but completed or cancelled jobs do not block', async t => {
  const fx = oldDesktop(t)
  const dir = join(fx.home, 'orchestra-updater', 'desktop-releases')
  const job = { ticket:crypto.randomUUID(), pid:process.pid }
  const pending = join(dir, job.ticket)
  mkdirSync(pending, { recursive:true })
  writeFileSync(join(dir,'settings.json'), JSON.stringify({ job }))
  assert.equal(orchestraPending(fx.home),false)
  writeFileSync(join(pending,'armed'),'')
  assert.equal(orchestraPending(fx.home),true)
  writeFileSync(join(pending,'claimed'),'')
  rmSync(join(pending,'armed'))
  writeFileSync(join(pending,'phase'),'installing')
  assert.equal(orchestraPending(fx.home),true)
  assert.equal(existsSync(fx.lock),false)
  let calls = 0
  await assert.rejects(install(fx.job,fx.bytes,{ ensureClosed() {}, callDesktop() { calls++ } }), /Orchestra update pending/)
  assert.equal(calls,0)
  for (const state of ['installed','failed']) {
    writeFileSync(join(pending,'phase'),state)
    assert.equal(orchestraPending(fx.home),false)
  }
  writeFileSync(join(pending,'phase'),'ready')
  writeFileSync(join(pending,'cancelled'),'')
  assert.equal(orchestraPending(fx.home),false)
  writeFileSync(join(dir,'settings.json'),JSON.stringify({ job:{...job,ticket:'../../not-a-ticket'} }))
  assert.equal(orchestraPending(fx.home),false)
})

test('worker confirms the live ticket, version and opt-in again after waiting', t => {
  const fx = oldDesktop(t)
  const job = { ...fx.job, ticket:crypto.randomUUID(), automatic:true }
  const state = { automatic:true, job:{ ticket:job.ticket, pid:process.pid, automatic:true }, latest:fixture().ref }
  const dir = updatesDir(fx.home)
  mkdirSync(dir,{recursive:true})
  const save = value => writeFileSync(join(dir,'settings.json'),JSON.stringify(value))
  save(state)
  confirm(job)
  for (const change of [{ automatic:false }, { job:null }, { job:{ ...state.job, pid:1 } },
    { latest:{ ...state.latest,sha256:'f'.repeat(64) } }]) {
    save({ ...state, ...change })
    assert.throws(() => confirm(job))
  }
})
