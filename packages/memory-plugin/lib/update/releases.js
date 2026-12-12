import { createHash } from 'node:crypto'

export const PLUGIN = 'dsh-memory-plugin'
export const LIMIT = 65 * 1024 * 1024
export const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const stable = version => typeof version === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version)
const project = 'theBeautifulIce/dsh-Immunity-memory'
const latest = 'https://api.github.com/repos/' + project + '/releases/latest'
const fileName = version => PLUGIN + '-' + version + '.tgz'
const urlFor = version => 'https://github.com/' + project + '/releases/download/v' + version + '/' + fileName(version)

export function newer(version, current) {
  if (!stable(version) || !stable(current)) return false
  const parts = current.split('.').map(Number)
  for (const [i, value] of version.split('.').map(Number).entries()) {
    if (value !== parts[i]) return value > parts[i]
  }
  return false
}

export function validRelease(value) {
  return stable(value?.version) && validDigest(value.sha256)
    && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= LIMIT
}

export function parseRelease(data) {
  const version = data?.tag_name?.slice(1)
  if (data?.draft !== false || data.prerelease !== false || !stable(version)
    || data.tag_name !== 'v' + version || !Array.isArray(data.assets)) throw Error('invalid release')
  const matches = data.assets.filter(a => a?.name === fileName(version))
  const asset = matches[0]
  if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== urlFor(version)
    || typeof asset.digest !== 'string' || !asset.digest.startsWith('sha256:')) throw Error('invalid asset')
  const release = { version, sha256: asset.digest.slice(7), bytes: asset.size }
  if (!validRelease(release)) throw Error('invalid digest or size')
  return release
}

async function download(url, limit, asset, stop, request) {
  const init = { credentials: 'omit', redirect: 'manual', signal: AbortSignal.any([stop, AbortSignal.timeout(asset ? 90000 : 15000)]),
    headers: { 'User-Agent': PLUGIN, Accept: asset ? 'application/octet-stream' : 'application/vnd.github+json' } }
  let response = await request(url, init)
  if (asset && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const target = new URL(response.headers.get('location'))
    if (target.origin !== 'https://release-assets.githubusercontent.com' || target.username || target.password) {
      throw Error('unexpected asset host')
    }
    response = await request(target.href, init)
  }
  if (response.status !== 200 || response.redirected || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Error('release unavailable')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw Error('size exceeded')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}

export async function latestRelease(signal, request = fetch) {
  const response = await download(latest, 1024 * 1024, false, signal, request)
  return parseRelease(JSON.parse(response.toString('utf8')))
}

export async function downloadRelease(ref, signal, request = fetch) {
  if (!validRelease(ref)) throw Error('invalid reference')
  const bytes = await download(urlFor(ref.version), ref.bytes, true, signal, request)
  if (bytes.length !== ref.bytes || digest(bytes) !== ref.sha256) throw Error('archive mismatch')
  return bytes
}
