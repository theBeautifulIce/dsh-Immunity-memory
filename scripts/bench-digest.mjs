// Compare prompt assembly in two extracted plugin packages, using only in-memory data.
// node scripts/bench-digest.mjs <baseline plugin directory> <candidate plugin directory>
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const dirs = process.argv.slice(2)
if (dirs.length !== 2) throw new Error('Supply the baseline and candidate plugin directories')
const records = 240
const rounds = 32
const queriesPerRound = 6
const now = Date.now()
const stamp = new Date(now).toISOString()
const settings = { enhancement: { mode: 'scoped' }, prompt: { fullInject: false, overrideBudget: true, topN: 12, maxChars: 6000 } }
const samples = []
for (const directory of dirs) {
  const base = resolve(directory)
  const { createEngine } = await import(pathToFileURL(join(base, 'lib/engine.js')))
  const { hostScope } = await import(pathToFileURL(join(base, 'lib/read-scope.js')))
  samples.push({ version: JSON.parse(readFileSync(join(base, 'package.json'), 'utf8')).version,
    createEngine, hostScope, first: [], repeated: [] })
}

const items = Array.from({ length: records }, (_, index) => {
  const topic = 'topic-' + (index % 19)
  const keyword = 'ticket-' + index
  return {
    id: keyword, type: 'memory', layer: 'L4', status: 'active', title: '项目交付记录 ' + keyword,
    content: (topic + ' 记录交付批次和核对结果，完成后更新项目说明。 ').repeat(8) + keyword,
    tags: [topic], questions: ['查阅 ' + keyword], importance: 5, ttlDays: 30,
    workspace: process.cwd(), source: { kind: 'user', workspace: process.cwd() },
    createdAt: stamp, updatedAt: stamp,
  }
})
for (let round = 0; round < rounds; round++) {
  const order = round % 2 === 0 ? samples : [...samples].reverse()
  const reference = []
  for (const arm of order) {
    const engine = await arm.createEngine({
      initialSettings: settings, log() {},
      store: { read: () => ({ settings, meta: { ttlBackfillVersion: 1 }, items: structuredClone(items) }), write() {} },
    })
    for (let turn = 0; turn < queriesPerRound; turn++) {
      const target = (round * 7 + turn * 31) % records
      const query = '查阅交付 topic-' + (target % 19) + ' ticket-' + target
      const scope = arm.hostScope({ cwd: process.cwd(), sessionId: 'digest-benchmark', turnId: String(turn) }, settings)
      engine.noteTurnContext({ scope, kind: 'user', text: query })
      const start = performance.now()
      const prompt = engine.promptDigest(now, scope.workspace, { scope })
      const elapsed = performance.now() - start
      const times = turn === 0 ? arm.first : arm.repeated
      times.push(elapsed)
      assert.ok(prompt.includes('项目交付记录 ticket-' + target + '：'), 'Expected the requested record in the prompt')
      if (arm === order[0]) reference.push(prompt)
      else assert.equal(prompt, reference[turn], 'Rendered memory changed for ' + query)
    }
  }
}
function timings(values) {
  const ordered = [...values].sort((left, right) => left - right)
  const quantile = (ratio) => Number(ordered[Math.ceil(ordered.length * ratio) - 1].toFixed(3))
  return { count: ordered.length, p50Ms: quantile(0.5), p95Ms: quantile(0.95) }
}
console.log(JSON.stringify({ node: process.version, records, matchedPrompts: rounds * queriesPerRound,
  arms: samples.map(({ version, first, repeated }) => ({ version, first: timings(first), repeated: timings(repeated) })) }, null, 2))
