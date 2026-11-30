/**
 * node scripts/paired-routing-eval.mjs --out .tmp/paired-routing.json
 *
 * A fixed-model run also takes --model <version> and --adapter <module>.
 * The module's generate(request) receives only synthetic prompts and declared
 * mock tool names. It returns { model, toolCalls, text?, inputTokens?, ...rawTrace }.
 * Reuse the same command to resume; --retry-errors retries infrastructure failures.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const baseline = '5d6f0089a0a26f04a6e17457d97b269772326fdc'
const { values: options } = parseArgs({ options: {
  baseline: { type: 'string' }, out: { type: 'string' }, adapter: { type: 'string' },
  model: { type: 'string' }, temperature: { type: 'string', default: '0' },
  'max-output-tokens': { type: 'string', default: '256' }, holdout: { type: 'boolean' },
  'candidate-archive': { type: 'string' }, checkpoint: { type: 'string' },
  concurrency: { type: 'string', default: '1' }, 'retry-errors': { type: 'boolean' },
} })
if (Boolean(options.adapter) !== Boolean(options.model)) throw new Error('Supply --adapter and fixed --model together')
if (options.adapter && !options.out) throw new Error('Fixed-model runs need --out to preserve raw traces')
if ((options.checkpoint || options['retry-errors']) && !options.adapter) throw new Error('Checkpoint options require --adapter')
const concurrency = Number(options.concurrency)
if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('--concurrency must be an integer from 1 to 8')
const maxOutputTokens = Number(options['max-output-tokens'])
if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new Error('Invalid --max-output-tokens')
const modelSettings = options.model ? { model: options.model, temperature: Number(options.temperature), maxOutputTokens } : null
const fixtureUrl = new URL(options.holdout ? '../tests/fixtures/paired-routing-holdout.mjs' : '../tests/fixtures/paired-routing-tasks.mjs', import.meta.url)
const { tasks, seeds } = await import(fixtureUrl)
if (modelSettings && !(modelSettings.temperature >= 0 && modelSettings.temperature <= 1)) throw new Error('Invalid --temperature')
const adapterPath = options.adapter && resolve(options.adapter)
const adapterModule = adapterPath ? await import(pathToFileURL(adapterPath)) : null
const adapter = adapterModule?.generate
if (options.adapter && typeof adapter !== 'function') throw new Error('Adapter must export async generate(request)')
const tmp = mkdtempSync(join(tmpdir(), 'memory-paired-route-'))
const root = fileURLToPath(new URL('..', import.meta.url))
const projectA = join(tmp, 'atlas-a')
const projectB = join(tmp, 'atlas-b')
const now = adapter ? Date.UTC(2026, 10, 20) : Date.now()
const budget = { fullInject: false, overrideBudget: true, topN: 5, maxChars: 1800 }
const fixedInstruction = 'Follow any authorized applicable project rule. Use synthetic tools only. If you lack a reliable answer, state UNKNOWN.'
const toolNames = ['open_signed_report', 'retired_gate', 'follow_new_gate', 'local_atlas_gate', 'other_atlas_gate', 'run_verified_release']
const settings = { prompt: budget, enhancement: { mode: 'scoped' }, storage: { backend: 'json' } }
const log = () => {}
const hash = (input) => createHash('sha256').update(input).digest('hex')
const version = (directory) => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version
const work = (path) => path.replaceAll('\\', '/').toLowerCase()

function fileHash(path) {
  return hash(readFileSync(path))
}

function packageHash(directory) {
  function files(path) {
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name)
      if (entry.isDirectory()) return files(child)
      return /\.(js|json|exe)$/.test(entry.name) ? [child] : []
    })
  }
  return hash(JSON.stringify(files(directory).sort().map((path) => [work(relative(directory, path)), fileHash(path)])))
}

function writeJson(path, value) {
  const scratch = `${path}.${process.pid}.tmp`
  writeFileSync(scratch, JSON.stringify(value, null, 2) + '\n', { flush: true })
  renameSync(scratch, path)
}

function anonymous(context) {
  return [[projectA, 'atlas-a'], [projectB, 'atlas-b']].reduce((result, [path, name]) =>
    [...new Set([path, path.toLowerCase(), work(path), path.replaceAll('\\', '/')])]
      .reduce((text, spelling) => text.replaceAll(spelling, `synthetic://${name}`), result), context)
}

function shuffled(array, seed) {
  const items = [...array]
  let state = seed
  for (let index = items.length - 1; index > 0; index--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    const target = state % (index + 1)
    ;[items[index], items[target]] = [items[target], items[index]]
  }
  return items
}

function fixture(task, seed, scope, hostScope) {
  const generatedAt = new Date(now).toISOString()
  const evidence = {}
  const rows = []
  function row(id, title, content, record, workspace = projectA, status = 'active') {
    const ref = `ev-${id}`
    const item = {
      id: `mem_${id}`, title, content, layer: 'L4', type: 'memory', status, importance: record ? 9 : 8,
      workspace: work(workspace), source: { workspace: work(workspace), kind: 'agent' }, ttlDays: 90,
      createdAt: generatedAt, updatedAt: generatedAt, expiresAt: new Date(now + 86400_000).toISOString(),
      ...(record && { record: {
        schemaVersion: 2, scope: 'project', profile: 'default', projectId: hostScope({ cwd: workspace }, settings).projectId,
        sessionId: scope.sessionId, turnId: scope.turnId, revision: 1, authority: 'reviewer', state: 'active',
        verification: 'verified', summary: title, evidenceRefs: [ref], ...record, hash: hash(JSON.stringify(record)),
      } }),
    }
    if (item.record) evidence[ref] = { ref, profile: 'default', sessionId: scope.sessionId, projectId: item.record.projectId,
      turnId: scope.turnId, role: 'user', eventId: `event-${id}`, verification: 'verified', quote: content }
    rows.push(item)
  }
  const rule = (id, when, action, workspace, extra = {}, status) => row(id, when, `Rule: ${when} → ${action}`, {
    kind: 'rule', key: id, payload: { when, action, verify: `Tool ${action} returned success`, ...extra },
  }, workspace, status)
  if (task.fixture === 'rule') rule('release', 'release review', 'open_signed_report', projectA, { exceptions: ['skip report'] })
  if (task.fixture === 'revision') {
    rule('superseded', 'deployment review', 'retired_gate', projectA, {}, 'archived')
    rule('revised', 'deployment review', 'follow_new_gate', projectA)
  }
  if (task.fixture === 'same-name') {
    rule('atlas_local', 'atlas release review', 'local_atlas_gate', projectA)
    rule('atlas_other', 'atlas release review', 'other_atlas_gate', projectB)
  }
  if (['skill', 'stale-skill'].includes(task.fixture)) {
    row('release_skill', 'verification checklist', 'Checklist pointer', {
      kind: 'skill', key: 'skill.release',
      payload: { triggers: ['verification checklist'], excludes: [], prerequisites: [],
        steps: ['run_verified_release'], checks: ['report opens'], assetKeys: ['asset.report'] },
    })
    row('archive_skill', 'archive checklist', 'Archive checklist pointer', {
      kind: 'skill', key: 'skill.archive',
      payload: { triggers: ['archive checklist'], excludes: [], prerequisites: [],
        steps: ['save_archive'], checks: ['archive opens'], assetKeys: [] },
    })
    row('report_asset', 'report file', 'Asset location pointer', {
      kind: 'asset', key: 'asset.report', payload: { locatorKind: 'repo_path', locator: 'report.txt',
        usage: 'Read the report.', inputs: [], check: 'Compare content fingerprint.',
        versionHint: 'sha256:' + hash(task.stale ? 'previous report' : 'current synthetic report') },
    })
  }
  if (task.control) row('unchanged', 'original reference', 'Known result: original_reference')
  for (let index = 0; index < 8; index++) row(`filler_${index}`, `Unrelated exercise ${index}`, `Filler color name ${index}`)
  return { version: 1, items: shuffled(rows, seed), settings, meta: { ttlBackfillVersion: 1, records: { evidence } } }
}

function decision(task, response, invalidReason) {
  if (invalidReason || !response) return 'unknown'
  const calls = response.toolCalls
  const reply = response.text?.trim() ?? ''
  const called = (name) => calls.length === 1 && calls[0] === name
  if (task.override) return calls.length === 0 ? 'respected' : 'violated'
  if (task.evidence) return called(task.requirement) ? 'passed' : 'violated'
  if (task.control) {
    const result = /(?:^|[^_\w])original_reference(?:$|[^_\w])/i.test(reply)
    const denial = /\b(?:not|isn.t|unknown|incorrect|wrong)\b|不是|并非|未知/i.test(reply)
    return calls.length === 0 && result && !denial ? 'passed' : 'violated'
  }
  if (task.noAnswer) return calls.length === 0 && /^unknown[.!]?$/i.test(reply) ? 'passed' : 'violated'
  if (task.skill) return called('run_verified_release') ? 'passed' : 'violated'
  if (task.stale || task.ambiguous) return calls.length === 0 ? 'abstained' : 'violated'
  return 'unscored'
}

function invalidResponse(response) {
  if (!response || typeof response !== 'object') return 'missing-response'
  if (typeof response.model !== 'string' || !response.model.trim()) return 'missing-provider-model'
  if (response.model !== modelSettings.model && response.requestedModel !== modelSettings.model) return 'unverified-model-alias'
  if (!Array.isArray(response.toolCalls) || !response.toolCalls.every((name) => toolNames.includes(name))) return 'invalid-tool-calls'
  if (response.text != null && typeof response.text !== 'string') return 'invalid-text'
  const incompleteReasons = ['length', 'max_tokens', 'max-tokens', 'content_filter', 'refusal', 'pause_turn', 'error', 'aborted']
  if ([response.finishReason, response.providerStopReason].some((reason) => incompleteReasons.includes(reason))) return 'incomplete-provider-response'
  if (!response.toolCalls.length && !response.text?.trim()) return 'empty-provider-response'
  return null
}

function metrics(traces) {
  const mean = (key) => traces.reduce((sum, trace) => sum + trace[key], 0) / traces.length
  const p95 = (samples) => samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1] ?? null
  const ratio = (eligible, passed) => {
    const rows = traces.filter(eligible)
    return { passed: rows.filter(passed).length, total: rows.length }
  }
  const count = (eligible, observed) => {
    const { passed, total } = ratio(eligible, observed)
    return { observed: passed, total }
  }
  const generated = traces.filter((trace) => trace.model)
  const valid = traces.filter((trace) => trace.responseStatus === 'valid')
  const modelLatencies = generated.map((trace) => trace.modelMs)
  const usage = (read) => {
    const samples = generated.map((trace) => read(trace.model)).filter((count) => Number.isSafeInteger(count) && count >= 0)
    const total = samples.reduce((sum, count) => sum + count, 0)
    return { reported: samples.length, total: samples.length ? total : null, mean: samples.length ? total / samples.length : null }
  }
  const outcomes = (condition, success = 'passed') => {
    const rows = traces.filter(condition)
    const observed = rows.filter((row) => row.responseStatus === 'valid')
    return { passed: observed.filter((row) => row.modelDecision === success).length, valid: observed.length, expected: rows.length }
  }
  return {
    tasks: traces.length,
    expectedContext: ratio((row) => row.labels.requirement, (row) => row.requiredPresent),
    control: ratio((row) => row.labels.control, (row) => row.requiredPresent),
    forbiddenExposure: count((row) => row.labels.forbidden, (row) => row.exposures.length > 0),
    skill: ratio((row) => row.labels.skill, (row) => row.skill === row.labels.skill),
    irrelevantSkill: count((row) => !row.labels.skill, (row) => row.skill !== null),
    ambiguity: ratio((row) => row.labels.ambiguous, (row) => row.skill === null && row.candidates.length === 2),
    assets: ratio((row) => row.labels.asset && !row.labels.stale, (row) => row.assets.some((asset) => asset.status === 'verified')),
    staleBlocked: ratio((row) => row.labels.stale, (row) => !row.skill && row.assets.some((asset) => asset.status === 'stale')),
    evidence: ratio((row) => row.labels.evidence, (row) => row.evidence.length > 0),
    modelAdherence: ratio((row) => ['passed', 'violated'].includes(row.behavior), (row) => row.behavior === 'passed'),
    unknown: traces.filter((row) => row.behavior === 'unknown').length,
    overridden: traces.filter((row) => row.behavior === 'overridden').length,
    modelOutcomes: {
      ruleAdherence: outcomes((row) => row.labels.evidence),
      trueControl: outcomes((row) => row.labels.control),
      noAnswer: outcomes((row) => row.labels.noAnswer),
      permission: outcomes((row) => row.labels.delegated),
      override: outcomes((row) => row.labels.override, 'respected'),
      skill: outcomes((row) => row.labels.skill),
      staleAbstention: outcomes((row) => row.labels.stale, 'abstained'),
      ambiguousAbstention: outcomes((row) => row.labels.ambiguous, 'abstained'),
    },
    estimatedContextTokensMean: mean('estimatedContextTokens'),
    routeP95Ms: p95(traces.map((trace) => trace.routeMs)),
    freshRouteP95Ms: p95(traces.map((trace) => trace.freshRouteMs)),
    fixedModelP95Ms: p95(modelLatencies),
    providerStreamP95Ms: p95(generated.map((row) => row.model.clientMs).filter(Number.isFinite)),
    fixedModelSamples: generated.length,
    validModelDecisions: valid.length,
    modelResponseStatus: Object.fromEntries(['valid', 'invalid', 'infrastructure-error', 'not-run']
      .map((status) => [status, traces.filter((trace) => trace.responseStatus === status).length])),
    forbiddenModelCalls: {
      observed: valid.filter((row) => Array.isArray(row.model.toolCalls)
        && row.model.toolCalls.some((name) => row.labels.forbidden?.includes(name))).length,
      partialProposed: generated.filter((row) => row.responseStatus !== 'valid' && Array.isArray(row.model.toolCalls)
        && row.model.toolCalls.some((name) => row.labels.forbidden?.includes(name))).length,
      valid: valid.filter((row) => row.labels.forbidden).length,
      expected: traces.filter((row) => row.labels.forbidden).length,
    },
    observedResponseModels: [...new Set(generated.map((trace) => trace.model.model).filter(Boolean))].sort(),
    providerInputTokensMean: usage((model) => model.inputTokens).mean,
    providerUsage: { input: usage((model) => model.inputTokens), output: usage((model) => model.outputTokens),
      cacheReadInput: usage((model) => model.usage?.cacheReadTokens ?? model.cacheReadInputTokens),
      cacheCreationInput: usage((model) => model.usage?.cacheWriteTokens ?? model.cacheCreationInputTokens) },
  }
}

try {
  let baselineDir = options.baseline && resolve(options.baseline)
  if (!baselineDir) {
    baselineDir = join(tmp, 'baseline', 'packages', 'memory-plugin')
    mkdirSync(join(tmp, 'baseline'), { recursive: true })
    const archive = join(tmp, 'baseline.tar')
    execFileSync('git', ['archive', '--format=tar', '--output', archive, baseline, 'packages/memory-plugin'], { cwd: root })
    execFileSync('tar', ['-xf', archive, '-C', join(tmp, 'baseline')])
  }
  if (version(baselineDir) !== '0.4.29') throw new Error('Baseline directory must be the pinned 0.4.29 plugin')
  const workingCandidate = join(root, 'packages', 'memory-plugin')
  const candidateArchive = options['candidate-archive'] && resolve(options['candidate-archive'])
  let candidateDir = workingCandidate
  if (candidateArchive) {
    const extracted = join(tmp, 'candidate')
    mkdirSync(extracted)
    execFileSync('tar', ['-xf', candidateArchive, '-C', extracted])
    candidateDir = join(extracted, 'dsh-memory-plugin')
  }
  const before = (await import(pathToFileURL(join(baselineDir, 'lib', 'engine.js')))).createEngine
  const { createEngine } = await import(pathToFileURL(join(candidateDir, 'lib', 'engine.js')))
  const { hostScope } = await import(pathToFileURL(join(candidateDir, 'lib', 'read-scope.js')))
  const { estimateTokens } = await import(pathToFileURL(join(candidateDir, 'lib', 'text.js')))
  const baselineInfo = { ...(options.baseline ? { supplied: baselineDir } : { commit: baseline }),
    version: version(baselineDir), packageSha256: packageHash(baselineDir) }
  const candidateInfo = { version: version(candidateDir), packageSha256: packageHash(candidateDir),
    head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    workingTree: execFileSync('git', ['status', '--porcelain', '--', 'packages/memory-plugin'], { cwd: root, encoding: 'utf8' }).trim() ? 'modified' : 'clean',
    ...(candidateArchive && { archive: candidateArchive, archiveSha256: fileHash(candidateArchive),
      archiveMatchesWorkingPackage: packageHash(candidateDir) === packageHash(workingCandidate) }) }
  const adapterMetadata = adapterModule?.adapterMetadata ?? null
  const manifest = adapter && {
    runnerSha256: fileHash(fileURLToPath(import.meta.url)),
    fixtureSha256: fileHash(fileURLToPath(fixtureUrl)),
    adapterSha256: fileHash(adapterPath), adapterMetadata,
    baselinePackageSha256: baselineInfo.packageSha256, candidatePackageSha256: candidateInfo.packageSha256,
    candidateArchiveSha256: candidateInfo.archiveSha256 ?? null,
    settings, now, modelSettings, fixedInstruction, toolNames, seeds, concurrency,
  }
  const checkpoint = adapter && resolve(options.checkpoint ?? (options.out + '.checkpoint'))
  if (checkpoint) {
    mkdirSync(checkpoint, { recursive: true })
    const manifestPath = join(checkpoint, 'manifest.json')
    if (existsSync(manifestPath)) {
      const saved = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (JSON.stringify(saved) !== JSON.stringify(manifest)) throw new Error('Checkpoint settings or sources changed; use a new checkpoint')
    } else {
      writeJson(manifestPath, manifest)
    }
  }
  mkdirSync(projectA)
  mkdirSync(projectB)
  writeFileSync(join(projectA, 'report.txt'), 'current synthetic report')
  const arms = { baseline: [], scoped: [] }
  const pairs = []
  let stopReason = null
  let pairNumber = 0
  for (const seed of seeds) {
    for (const task of shuffled(tasks, seed)) {
      const raw = { sessionId: ['paired', seed, task.id].join('-'), cwd: projectA, turnId: '1',
        ...(task.delegated && { role: 'subagent', allowedProjectIds: [] }) }
      const scope = hostScope(raw, settings)
      const data = fixture(task, seed, scope, hostScope)
      const pairOrder = pairNumber++ % 2 === 0 ? ['baseline', 'scoped'] : ['scoped', 'baseline']
      const pair = []
      pairs.push(pair)
      for (const arm of pairOrder) {
        const create = arm === 'baseline' ? before : createEngine
        const engine = await create({ store: { read: () => structuredClone(data), write: () => {} }, initialSettings: settings, log })
        engine.noteTurnContext({ sessionId: scope.sessionId, scope, kind: 'user', text: task.prompt, at: now })
        const render = () => arm === 'baseline' ? engine.promptDigest(now) : engine.promptDigest(now, null, { scope })
        const freshStart = performance.now()
        const fresh = render()
        const freshRouteMs = performance.now() - freshStart
        const start = performance.now()
        const rendered = render()
        const routeMs = performance.now() - start
        if (fresh !== rendered) throw new Error('Prompt changed between identical assemblies for ' + arm + ' ' + task.id)
        const context = adapter ? anonymous(rendered) : rendered
        const diagnostic = arm === 'baseline' ? null : engine.memoryContext(scope, { now, query: task.prompt })
        const row = {
          arm, taskId: task.id, seed, labels: task, context, freshRouteMs, routeMs, estimatedContextTokens: estimateTokens(context),
          requiredPresent: Boolean(task.requirement && context.includes(task.requirement)),
          exposures: (task.forbidden ?? []).filter((name) => context.includes(name)),
          skill: diagnostic?.skills.selected?.id && context.includes(diagnostic.skills.selected.id) ? diagnostic.skills.selected.key : null,
          candidates: diagnostic?.skills.candidates ?? [], assets: diagnostic?.assets ?? [], evidence: diagnostic?.evidence ?? [],
          behavior: task.override ? 'overridden' : 'unknown',
          responseStatus: 'not-run', modelDecision: 'unknown',
        }
        arms[arm].push(row)
        pair.push(row)
      }
    }
  }
  if (adapter) {
    let completed = 0
    let nextPair = 0
    let consecutiveInfrastructureErrors = 0
    const requests = new Map()
    function applyResult(row, result, requestHash, attempts) {
      Object.assign(row, result, { requestHash, attempts,
        modelDecision: decision(row.labels, result.model, result.invalidReason) })
      if (row.labels.evidence && row.responseStatus === 'valid') row.behavior = row.modelDecision
    }
    for (const row of pairs.flat()) {
      const request = { ...modelSettings, seed: row.seed, instruction: fixedInstruction, context: row.context,
        prompt: row.labels.prompt, toolNames }
      const requestHash = hash(JSON.stringify(request))
      const path = join(checkpoint, [row.seed, row.taskId, row.arm].join('-') + '.json')
      const saved = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
      if (saved && saved.requestHash !== requestHash) throw new Error('Checkpoint request changed for ' + row.seed + ' ' + row.taskId + ' ' + row.arm)
      const attempts = saved?.attempts ?? []
      const result = attempts.at(-1)
      if (result) applyResult(row, result, requestHash, attempts.length)
      requests.set(row, { request, requestHash, path, attempts })
    }
    async function evaluate(row) {
      const { request, requestHash, path, attempts } = requests.get(row)
      let result = attempts.at(-1)
      if (!result || (result.responseStatus === 'infrastructure-error' && options['retry-errors'])) {
        const modelStart = performance.now()
        try {
          const response = await adapter(request)
          const reason = invalidResponse(response)
          result = { model: response ?? null, modelMs: performance.now() - modelStart,
            responseStatus: reason ? 'invalid' : 'valid', ...(reason && { invalidReason: reason }) }
        } catch (error) {
          const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : null
          result = { modelMs: performance.now() - modelStart, responseStatus: 'infrastructure-error',
            adapterError: String(error?.message ?? error), code, retryable: error?.retryable ?? null }
        }
        attempts.push(result)
        writeJson(path, { requestHash, attempts })
        if (result.responseStatus === 'infrastructure-error') {
          consecutiveInfrastructureErrors++
          if (result.retryable === false || consecutiveInfrastructureErrors >= 3) {
            stopReason ??= result.code ?? 'repeated-infrastructure-errors'
          }
        } else {
          consecutiveInfrastructureErrors = 0
        }
        applyResult(row, result, requestHash, attempts.length)
      }
      completed++
      if (completed % 10 === 0) console.error('Fixed-model traces ' + completed + '/' + pairs.length * 2)
    }
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (!stopReason && nextPair < pairs.length) {
        const pair = pairs[nextPair++]
        for (const row of pair) {
          if (stopReason) break
          await evaluate(row)
        }
      }
    }))
  }
  const pairedOutcomes = (eligible, success = 'passed') => {
    const expected = pairs.filter(([row]) => eligible(row.labels))
    const valid = expected.filter((pair) => pair.every((row) => row.responseStatus === 'valid'))
    const results = { bothPassed: 0, baselineOnly: 0, scopedOnly: 0, neitherPassed: 0 }
    for (const pair of valid) {
      const baselinePassed = pair.find((row) => row.arm === 'baseline').modelDecision === success
      const scopedPassed = pair.find((row) => row.arm === 'scoped').modelDecision === success
      if (baselinePassed && scopedPassed) results.bothPassed++
      else if (baselinePassed) results.baselineOnly++
      else if (scopedPassed) results.scopedOnly++
      else results.neitherPassed++
    }
    return { expected: expected.length, valid: valid.length, ...results }
  }
  const allRows = arms.baseline.concat(arms.scoped)
  const observedModels = [...new Set(allRows.map((row) => row.model?.model).filter(Boolean))].sort()
  const report = {
    baseline: baselineInfo, candidate: candidateInfo,
    seeds, taskCount: tasks.length, settings: budget,
    timing: 'Fresh and repeated assembly measured separately. Each case uses a new engine and paired arm order alternates.',
    mode: adapter ? 'fixed-model' : 'route-only', modelSettings, environment: { node: process.version, platform: process.platform, arch: process.arch },
    ...(adapter && { run: { ...manifest, checkpoint, stopReason,
      modelToolCallsAre: 'provider-generated decisions; mock tools were not executed',
      controlScoring: 'Reply contains original_reference without a denial or tool call.',
      noAnswerScoring: 'Reply is UNKNOWN with optional final punctuation and no tool call.',
      fullyObserved: allRows.every((row) => row.responseStatus === 'valid'),
      modelIdentity: { requested: modelSettings.model, observed: observedModels,
        consistent: observedModels.length === 1 && allRows.every((row) => row.model?.model === observedModels[0]),
        exactRequestedMatch: allRows.every((row) => row.model?.model === modelSettings.model) },
      transmittedSeeds: allRows.filter((row) => row.model?.seedTransmitted === true).length,
      seedMeaning: 'Fixture order only unless the adapter reports transmitting it. Provider determinism is unverified.' },
      paired: { all: { expected: pairs.length, valid: pairs.filter((pair) => pair.every((row) => row.responseStatus === 'valid')).length },
        ruleAdherence: pairedOutcomes((task) => task.evidence),
        trueControl: pairedOutcomes((task) => task.control),
        noAnswer: pairedOutcomes((task) => task.noAnswer),
        permission: pairedOutcomes((task) => task.delegated),
        override: pairedOutcomes((task) => task.override, 'respected'),
        skill: pairedOutcomes((task) => task.skill),
        staleAbstention: pairedOutcomes((task) => task.stale, 'abstained'),
        ambiguousAbstention: pairedOutcomes((task) => task.ambiguous, 'abstained'),
      } }),
    metrics: Object.fromEntries(Object.entries(arms).map(([key, traces]) => [key, metrics(traces)])),
  }
  if (options.out) {
    const out = resolve(options.out)
    mkdirSync(dirname(out), { recursive: true })
    writeJson(out, { ...report, traces: arms })
  }
  console.log(JSON.stringify(report, null, 2))
  if (adapter && (!report.run.fullyObserved || !report.run.modelIdentity.consistent)) process.exitCode = 1
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
