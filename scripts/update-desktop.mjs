// Install this checkout's exact release into a closed Desktop profile. No code is loaded from the archive.
import { parseArgs } from 'node:util'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import { version } from '../packages/memory-plugin/lib/update/desktop.js'
import { confirm, identity, install } from '../packages/memory-plugin/lib/update/install.js'
import { LIMIT } from '../packages/memory-plugin/lib/update/releases.js'
import { inspect } from '../packages/memory-plugin/lib/update/archive.js'

const { values: args } = parseArgs({ options: {
  package: { type: 'string' }, sha256: { type: 'string' }, dsh: { type: 'string' },
  'dsh-home': { type: 'string' }, storage: { type: 'string' }, plan: { type: 'boolean' },
} })
const home = resolve(args['dsh-home'] || process.env.DSH_HOME || join(homedir(), '.dsh'))
if (!args.package || !args.dsh || !args.sha256 || !isAbsolute(args.dsh) || statSync(args.package).size > LIMIT) {
  throw Error('Usage: node scripts/update-desktop.mjs --package FILE --sha256 HEX --dsh ABSOLUTE_DESKTOP_CLI [--dsh-home HOME] [--storage DIR] [--plan]')
}
const bytes = readFileSync(args.package)
const job = { ...identity(home), home, command: args.dsh, storage: args.storage && resolve(args.storage),
  executable: process.platform === 'darwin' ? 'DeepSeek Harness' : 'deepseek-harness',
  version, sha256: args.sha256.toLowerCase(), bytes: bytes.length }
confirm(job)
if (args.plan) console.log(JSON.stringify({ stage: 'plan', from: job.from, version, files: inspect(bytes, job).size }))
else console.log(JSON.stringify(await install(job, bytes)))
