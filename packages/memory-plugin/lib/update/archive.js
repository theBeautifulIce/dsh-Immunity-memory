import { gunzipSync } from 'node:zlib'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN, digest, stable, LIMIT, validDigest } from './releases.js'

const required = [
  'index.js', 'client.js', 'package.json', 'README.md', 'icon.svg', 'cordis.patch.yml',
  'lib/engine.js', 'lib/api.js', 'lib/storage.js', 'lib/settings.js', 'lib/store.js', 'lib/sqlite.js',
  'lib/go-store.js', 'lib/native.js', 'lib/orchestra-reader.js', 'lib/update/desktop.js',
  'lib/update/install.js', 'lib/update/controller.js', 'lib/update/archive.js', 'lib/update/releases.js',
  'assets/endfield.css', 'locale/zh.json', 'locale/en.json',
  'bin/win32-x64/memory-service.exe', 'native/win32-x64/memory-core.exe',
]
const allowed = /^(?:lib\/(?:update\/)?[a-z0-9-]+\.(?:js|json)|lib\/record\.schema\.json|assets\/[a-zA-Z0-9-]+\.(?:css|woff2?|txt)|locale\/[a-zA-Z-]+\.json)$/
function validPath(name) {
  return required.includes(name) || allowed.test(name)
}

function assertManifest(pkg, version) {
  if (pkg.name !== PLUGIN || !stable(pkg.version) || pkg.version !== version || pkg.type !== 'module'
    || pkg.main !== 'index.js' || pkg.exports?.['.'] !== './index.js' || pkg.exports?.['./client'] !== './client.js'
    || pkg.dsh?.bundle?.patch !== './cordis.patch.yml' || pkg.dsh?.client?.platform !== 'web'
    || pkg.dsh.client.immediately !== true || JSON.stringify(pkg.dsh.client.inject) !== '["@deepseek-ai/dsh-client-ui-conversation"]'
    || ['dependencies','optionalDependencies','peerDependencies','bundledDependencies','bundleDependencies','scripts','bin','workspaces']
      .some(key => Object.hasOwn(pkg, key))) throw Error('incompatible memory plugin')
}

function octal(block) {
  const value = block.toString('latin1').replace(/[\0 ]+$/, '')
  if (!/^[0-7]+$/.test(value)) throw Error('invalid tar field')
  return Number.parseInt(value, 8)
}

// Accept the small, regular-file-only USTAR subset produced by npm pack. Never extract untrusted paths.
export function inspect(bytes, ref) {
  if (!validDigest(ref?.sha256) || bytes.length !== ref.bytes || bytes.length > LIMIT || digest(bytes) !== ref.sha256) {
    throw Error('archive mismatch')
  }
  const tar = gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 })
  const files = new Map()
  const names = new Set()
  let pos = 0
  for (; pos + 512 <= tar.length; ) {
    const header = tar.subarray(pos, pos + 512)
    if (header[0] === 0) break
    const sum = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)
    if (sum !== octal(header.subarray(148,156)) || header.toString('latin1',257,263) !== 'ustar\0'
      || header[156] !== 48 || header.subarray(157,257).some(Boolean) || header.subarray(345).some(Boolean)) {
      throw Error('invalid or non-regular tar member')
    }
    const field = header.subarray(0, 100)
    const entry = field.toString('latin1').replace(/\0+$/, '')
    const name = entry.slice(8)
    const size = octal(header.subarray(124,136))
    pos += 512
    if (!entry.startsWith('package/') || !validPath(name) || names.has(name.toLowerCase())
      || files.size >= 256 || !size || pos + size > tar.length) throw Error('unexpected archive entry')
    names.add(name.toLowerCase())
    files.set(name, tar.subarray(pos, pos + size))
    pos += Math.ceil(size / 512) * 512
  }
  if (tar.length % 512 || pos + 1024 > tar.length || tar.subarray(pos).some(Boolean)
    || required.some(name => !files.has(name))) throw Error('incomplete package')
  assertManifest(JSON.parse(files.get('package.json').toString()), ref.version)
  const patch = files.get('cordis.patch.yml').toString().replace(/^\s*#.*$/gm, '').trim()
  if (!/^- insert:\s+- id: memory-plugin\s+name: dsh-memory-plugin\s+config:\s+enabled: true$/.test(patch)
    || !files.get('client.js').includes('window.__ModuleLoader__.load') || !files.get('index.js').includes('export async function apply(')) {
    throw Error('invalid bundle')
  }
  return files
}

export function verifyTree(root, files) {
  const pending = new Set(files.keys())
  function visit(dir, prefix) {
    if (!lstatSync(dir).isDirectory()) throw Error('unexpected link')
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name
      const path = join(dir, entry.name)
      if (entry.isDirectory() && [...files.keys()].some(key => key.startsWith(name + '/'))) visit(path, name + '/')
      else if (!entry.isFile() || !pending.delete(name) || !readFileSync(path).equals(files.get(name))) throw Error('installed file mismatch')
    }
  }
  visit(root, '')
  if (pending.size) throw Error('installed file missing')
  return files.size
}
