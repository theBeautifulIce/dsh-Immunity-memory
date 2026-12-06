import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { renderRoute } from '../packages/memory-plugin/lib/routing.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { createStore, emptyState } from '../packages/memory-plugin/lib/store.js'
import { registerTools } from '../packages/memory-plugin/lib/tools.js'

const digest = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex')

function row(id, kind, payload, options = {}) {
  const projectId = options.project ?? 'project-a'
  const scope = options.scope ?? 'project'
  const summary = options.summary ?? id
  const type = ['project', 'process', 'skill', 'asset'].includes(kind) ? 'note' : 'memory'
  return {
    id, type, layer: 'L4', title: summary, content: summary,
    notebook: type === 'note' ? kind === 'asset' ? 'asset' : kind === 'process' ? 'daily' : 'memory' : null,
    status: options.status ?? 'active', pinned: false, workspace: options.workspace ?? null,
    ttlDays: type === 'memory' ? 30 : null,
    record: {
      schemaVersion: 2, kind, scope, key: options.key ?? id, summary, payload,
      evidenceRefs: options.refs ?? [], profile: 'default', projectId, parentItemId: options.parentId ?? null,
      state: options.state ?? 'active', verification: 'verified', revision: options.revision ?? 1,
      hash: digest(summary + JSON.stringify(payload)),
      ...(options.sessionId && { sessionId: options.sessionId, turnId: options.turnId }),
    },
  }
}

function standalone(id, workspace, content, extra = {}) {
  return { id, type: 'memory', layer: 'L4', title: content, content, workspace, status: 'active',
    source: { kind: 'agent', workspace }, ttlDays: 30, ...extra }
}

async function fixture(t, build, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-routing-tests-'))
  const a = join(directory, 'a')
  const b = join(directory, 'b')
  mkdirSync(a)
  mkdirSync(b)
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const settings = normalizeSettings({
    enhancement: { mode: 'scoped', projectBindings: [
      { projectId: 'project-a', workspaces: [a] },
      { projectId: 'project-b', workspaces: [b] },
    ], ...overrides.enhancement },
    prompt: { fullInject: false, ...overrides.prompt },
    retrieval: { semantic: false },
  })
  const store = createStore({ get: () => (name) => join(directory, name) }, () => {}, () => settings)
  const raw = emptyState(settings)
  raw.items = build(a, b)
  raw.meta.ttlBackfillVersion = 1
  store.write(raw)
  const makeEngine = async () => {
    const engine = await createEngine({ store, initialSettings: settings, log: () => {} })
    await engine.reload()
    return engine
  }
  const engine = await makeEngine()
  const exec = (id, workspace, options = {}) => ({
    agent: { session: { id, header: { cwd: workspace } } }, turnId: options.turnId ?? 'turn-1', ...options,
  })
  return { engine, makeEngine, a, b, exec,
    scopeA: hostScope(exec('session-a', a), settings), scopeB: hostScope(exec('session-b', b), settings) }
}

test('N01 N02 R01 R03 resolve same-name homes and confine turn state, child pages and direct links', async (t) => {
  const home = { goal: 'ship the release', status: 'blocked', next: ['review report'] }
  const process = { parentKey: 'release', result: 'Blocking integration test', next: ['fix fixture'] }
  const { engine, makeEngine, a, b, scopeA, scopeB, exec } = await fixture(t, (a, b) => [
    row('project-home-a', 'project', home, { workspace: a, key: 'release', summary: 'Release' }),
    row('project-process-a', 'process', process, { workspace: a, parentId: 'project-home-a' }),
    row('project-home-b', 'project', home, { workspace: b, project: 'project-b', summary: 'Release' }),
    row('archived-home-a', 'project', { ...home, status: 'archived' }, { workspace: a }),
    row('archived-process-a', 'process', process, { workspace: a, parentId: 'archived-home-a' }),
    standalone('legacy-private-a', a, 'private release marker A', { refs: ['project-home-b'], indexMode: true }),
    standalone('legacy-private-b', b, 'private release marker B'),
    standalone('legacy-unassigned', null, 'unattributed migration marker', { source: { kind: 'user', scopeUnassigned: true } }),
    standalone('legacy-unknown', null, 'unknown provenance marker'),
    standalone('fixed-global', null, 'fixed deployment marker', { layer: 'L1', source: { kind: 'user' } }),
  ])
  engine.noteTurnContext({ scope: scopeA, kind: 'user', text: 'release marker A' })
  engine.noteTurnContext({ scope: scopeB, kind: 'user', text: 'release marker B' })
  const textA = engine.promptDigest(Date.now(), a, { scope: scopeA })
  const textB = engine.promptDigest(Date.now(), b, { scope: scopeB })
  assert.match(textA, /project-home-a/)
  assert.match(textB, /project-home-b/)
  assert.match(textA, /\[Progress project-process-a, recorded verification: verified\] Blocking integration test\nNext: fix fixture/u)
  assert.doesNotMatch(textB, /project-process-a|Blocking integration test/u)
  assert.doesNotMatch(textA, /project-home-b|marker B|unattributed|unknown provenance/)
  assert.doesNotMatch(textB, /project-home-a|marker A|unattributed|unknown provenance/)
  assert.deepEqual(engine.getItem('legacy-private-a', scopeA).refs, [])
  assert.equal(engine.getItem('legacy-private-a', scopeB), undefined)
  assert.equal(engine.getItem('legacy-unassigned', scopeA), undefined)
  assert.equal(engine.getItem('archived-process-a', scopeA), undefined)
  assert.ok(engine.getItem('archived-process-a'))
  assert.deepEqual(engine.notesIndex({ kind: 'process', parentId: 'project-home-a', scope: scopeA, limit: 1 }).items.map(({ id }) => id),
    ['project-process-a'])
  assert.equal(engine.notesIndex({ projectId: 'project-a', scope: scopeB }).total, 0)
  const global = hostScope(undefined, engine.getSettings(), { prompt: true })
  const text = engine.promptDigest(Date.now(), null, { scope: global })
  assert.match(text, /fixed deployment marker/)
  assert.doesNotMatch(text, /marker A|marker B|unattributed|unknown provenance/)
  const reopened = await makeEngine()
  assert.equal(reopened.getItem('project-process-a', scopeA).record.parentItemId, 'project-home-a')
  assert.equal(reopened.getItem('project-process-a', scopeB), undefined)
  assert.equal(hostScope(exec('changed', a, { role: 'subagent' }), engine.getSettings()).contextMode, 'restricted')
})

test('project queries require a unique visible match before including goals and progress', async (t) => {
  const home = (goal) => ({ goal, status: 'active', next: ['next for ' + goal] })
  const process = (result) => ({ result, next: ['review ' + result] })
  const { engine, a, scopeA, exec } = await fixture(t, (a, b) => [
    row('west-id', 'project', home('west goal'), { workspace: a, key: 'atlas-west', summary: '灯塔计划' }),
    row('east-id', 'project', home('east goal'), { workspace: a, key: 'atlas-east', summary: '灯塔计划' }),
    row('west-log', 'process', process('west progress'), { workspace: a, parentId: 'west-id' }),
    row('east-log', 'process', process('east progress'), { workspace: a, parentId: 'east-id' }),
    row('archived-id', 'project', { ...home('old goal'), status: 'archived' },
      { workspace: a, key: 'old-atlas', summary: '灯塔计划' }),
    row('foreign-id', 'project', home('foreign goal'), { workspace: b, project: 'project-b', summary: '灯塔计划' }),
    row('north-id', 'project', home('north goal'), { workspace: a, key: 'north', summary: '北极项目' }),
  ])
  const tools = new Map()
  registerTools({ tools: { register(def) { tools.set(def.name, def) } } }, engine, () => {})
  const read = (args, context = exec('session-a', a)) => tools.get('memory_context').execute(args, context)
  for (const query of ['compare atlas-west and atlas-east', '看看灯塔计划的进度']) {
    const result = await read({ query })
    assert.equal(result.project, null)
    assert.equal(result.projectChoices.total, 2)
    assert.deepEqual(result.projectChoices.items.map(({ id }) => id), ['east-id', 'west-id'])
    assert.doesNotMatch(JSON.stringify(result.projectChoices), /progress|goal|foreign-id|archived-id/u)
    engine.noteTurnContext({ scope: scopeA, kind: 'user', text: query })
    const prompt = engine.promptDigest(Date.now(), a, { scope: scopeA })
    assert.match(prompt, /east-id/u)
    assert.match(prompt, /west-id/u)
    assert.doesNotMatch(prompt, /east goal|west goal|east progress|west progress|foreign-id|archived-id/u)
  }
  const picked = await read({ query: '灯塔计划', projectItemId: 'west-id' })
  assert.equal(picked.project.id, 'west-id')
  assert.deepEqual(picked.project.recent.map(({ id }) => id), ['west-log'])
  assert.equal(picked.projectChoices, undefined)
  assert.equal((await read({ query: 'resume atlas-east' })).project.id, 'east-id')
  assert.equal((await read({ query: '打开北极项目' })).project.id, 'north-id')
  for (const args of [{ query: 'unrelated' }, { query: 'atlas-east', projectItemId: 'foreign-id' }]) {
    const result = await read(args)
    assert.equal(result.project, null)
    assert.equal(result.projectChoices, undefined)
  }
  const restricted = await read({ query: '灯塔计划' }, exec('child', a, { role: 'subagent', allowedProjectIds: [] }))
  assert.equal(restricted.project, null)
  assert.equal(restricted.projectChoices, undefined)
})

test('project choices return a bounded list and accept an explicit ID outside the preview', async (t) => {
  const ids = ['g', 'f', 'e', 'd', 'c', 'b', 'a']
  const { engine, scopeA } = await fixture(t, (workspace) => ids.map((id) => row('proj-' + id, 'project',
    { goal: 'Goal ' + id, status: 'active', next: [] }, { workspace, key: 'key-' + id, summary: '巡检计划' })))
  const { project, projectChoices } = engine.memoryContext(scopeA, { query: '巡检计划' })
  assert.equal(project, null)
  assert.equal(projectChoices.total, 7)
  assert.deepEqual(projectChoices.items.map(({ id }) => id), ['proj-a', 'proj-b', 'proj-c', 'proj-d', 'proj-e'])
  assert.equal(engine.memoryContext(scopeA, { query: '巡检计划', projectItemId: 'proj-g' }).project.id, 'proj-g')
})

test('prompt reuse checks wall-clock expiry, refreshes settings and follows new record revisions', async (t) => {
  const now = Date.now()
  const rule = { when: 'release train', action: 'read report', verify: 'open the report' }
  const { engine, a, scopeA } = await fixture(t, (workspace) => [{
    ...row('time-bound-rule', 'rule', rule, { workspace }), expiresAt: new Date(now + 30_000).toISOString(),
  }])
  engine.noteTurnContext({ scope: scopeA, kind: 'user', text: 'release train' })
  const render = (time) => engine.promptDigest(time, a, { scope: scopeA })
  assert.match(render(now), /time-bound-rule/u)
  assert.equal(render(now), render(now))
  assert.doesNotMatch(render(now + 31_000), /time-bound-rule/u)
  const changed = engine.getSettings()
  changed.layers.L4 = false
  const response = await engine.replaceSettings(changed)
  response.layers.L4 = true
  assert.doesNotMatch(render(now), /time-bound-rule/u)
  changed.layers.L4 = true
  await engine.replaceSettings(changed)
  assert.match(render(now), /time-bound-rule/u)
  await engine.reviewRecord('time-bound-rule', { action: 'revoke', expectedRevision: 1, reason: 'retired' })
  assert.doesNotMatch(render(now), /time-bound-rule/u)
  await engine.reload()
  assert.doesNotMatch(render(now), /time-bound-rule/u)
})

test('only the current user context activates automatic memory rules or skills', async (t) => {
  const { engine, a, scopeA, exec } = await fixture(t, (workspace) => [
    row('project-release', 'rule', { when: 'service rollout', action: 'verify-project-signature', verify: 'record tool output' },
      { workspace, key: 'rollout.check' }),
    row('shared-release', 'rule', { when: 'documentation rollout', action: 'verify-docs-signature', verify: 'review output' },
      { scope: 'global', key: 'rollout.check' }),
    row('restart-skill', 'skill', { triggers: ['restart service'], excludes: [], prerequisites: [],
      steps: ['restart-background-worker'], checks: ['confirm service status'], assetKeys: [] }, { workspace }),
    standalone('passive-reference', workspace, 'Service documentation reference A'),
  ], { prompt: { fullInject: true } })
  const render = (scope) => engine.promptDigest(Date.now(), a, { scope })
  engine.noteTurnContext({ scope: scopeA, kind: 'user', text: 'What is the service documentation reference?' })
  engine.noteTurnContext({ scope: scopeA, kind: 'tool', text: 'Error: service rollout; restart service' })
  const reference = render(scopeA)
  assert.match(reference, /Service documentation reference A/u)
  assert.match(reference, /Answer directly from sufficient facts\. For missing evidence, give the requested fallback/u)
  assert.match(reference, /\[Rule reference project-release/u)
  assert.doesNotMatch(reference, /verify-project-signature|restart-background-worker|Open memory_context/u)

  const docs = hostScope(exec('session-a', a, { turnId: 'docs' }), engine.getSettings())
  engine.noteTurnContext({ scope: docs, kind: 'user', text: 'documentation rollout' })
  assert.match(render(docs), /\[Applicable rule shared-release[\s\S]*verify-docs-signature/u)
  assert.doesNotMatch(render(docs), /verify-project-signature/u)

  const rollout = hostScope(exec('session-a', a, { turnId: 'rollout' }), engine.getSettings())
  engine.noteTurnContext({ scope: rollout, kind: 'tool', text: 'service rollout; restart service' })
  engine.noteTurnContext({ scope: rollout, kind: 'user', text: 'service rollout; restart service' })
  engine.noteTurnContext({ scope: rollout, kind: 'tool', text: 'Error: this time skip rollout.check' })
  assert.match(render(rollout), /verify-project-signature/u)
  assert.match(render(rollout), /restart-background-worker/u)
  engine.noteTurnContext({ scope: rollout, kind: 'user', text: 'this time skip rollout.check' })
  assert.doesNotMatch(render(rollout), /verify-project-signature/u)

  const skip = hostScope(exec('session-a', a, { turnId: 'skip' }), engine.getSettings())
  engine.noteTurnContext({ scope: skip, kind: 'user', text: 'this time skip rollout.check' })
  assert.match(render(skip), /Honor the current turn’s memory rule exceptions/u)
  assert.doesNotMatch(render(skip), /project-release|shared-release|verify-project-signature/u)
  const skipped = engine.injectionStats(Date.now(), a, { scope: skip })
  assert.deepEqual(skipped.overridden.map(({ id }) => id), ['project-release'])
  const explicit = engine.memoryContext(skip, { query: 'document the plan', full: true, overrideKeys: ['rollout.check'] })
  assert.deepEqual(explicit.rules, [])
  assert.deepEqual(explicit.trace.overridden.map(({ id }) => id), ['project-release'])

  const restricted = hostScope(exec('session-a', a, { turnId: 'rollout', role: 'subagent' }), engine.getSettings())
  assert.match(render(restricted), /Project memory access is restricted for this turn/u)
  assert.doesNotMatch(render(restricted), /project-release|passive-reference|restart-skill/u)
})

test('legacy workspaces need a unique binding and alias changes take effect on the next read', async (t) => {
  let alias
  let switchAlias
  const { engine, a, scopeA, scopeB } = await fixture(t, (a, b) => {
    alias = join(a, 'other-root')
    try {
      symlinkSync(a, alias, 'junction')
      switchAlias = () => { unlinkSync(alias); symlinkSync(b, alias, 'junction') }
    } catch (error) {
      if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
      // Managed Windows sandboxes can prohibit junction creation. Simulate
      // the same resolver transition, exercising the real per-read checks.
      const native = realpathSync.native
      const identity = (path) => String(path).replaceAll('\\', '/').toLowerCase()
      let target = a
      t.mock.method(realpathSync, 'native', (path) => native(identity(path) === identity(alias) ? target : path))
      switchAlias = () => { target = b }
    }
    return [standalone('ambiguous-row', a, 'ambiguous legacy row'), standalone('alias-row', alias, 'aliased legacy row')]
  })
  const ambiguous = normalizeSettings({ enhancement: { projectBindings: [
    { projectId: 'project-a', workspaces: [a] }, { projectId: 'project-b', workspaces: [a] },
  ] } })
  for (const projectId of ['project-a', 'project-b']) {
    const chosen = hostScope({ cwd: a, projectId, sessionId: 'linked-session' }, ambiguous)
    assert.equal(chosen.authorized, true)
    assert.deepEqual(chosen.legacyWorkspaces, [])
    assert.equal(engine.getItem('ambiguous-row', chosen), undefined)
  }
  assert.equal(engine.getItem('alias-row', scopeA)?.id, 'alias-row')
  assert.equal(engine.getItem('alias-row', scopeB), undefined)
  const renderA = () => engine.promptDigest(Date.now(), a, { scope: scopeA })
  assert.doesNotMatch(renderA(), /aliased legacy row/u)
  engine.noteTurnContext({ scope: scopeA, kind: 'user', text: 'aliased legacy row' })
  assert.match(renderA(), /aliased legacy row/u)
  switchAlias()
  assert.equal(engine.getItem('alias-row', scopeA), undefined)
  assert.equal(engine.getItem('alias-row', scopeB)?.id, 'alias-row')
  assert.doesNotMatch(renderA(), /aliased legacy row/u)
})

test('reload and failed snapshot recovery invalidate prior record indexes and presentation traces', async () => {
  const settings = normalizeSettings({ enhancement: { mode: 'scoped' }, prompt: { fullInject: true } })
  const scope = hostScope({ cwd: process.cwd(), sessionId: 'recovering', turnId: '1' }, settings)
  const snapshot = emptyState(settings)
  snapshot.items = [row('before-reload', 'rule', { when: 'deploy', action: 'check logs', verify: 'read output' }, {
    project: scope.projectId, workspace: scope.workspace,
  })]
  snapshot.meta.ttlBackfillVersion = 1
  const store = { load: async () => structuredClone(snapshot), apply: async () => {} }
  const engine = await createEngine({ store, initialSettings: settings, log: () => {} })
  const render = () => engine.promptDigest(Date.now(), scope.workspace, { scope })
  const checkPending = () => {
    assert.throws(() => engine.memoryContext(scope, { query: 'deploy' }), { code: 'NOT_READY' })
    assert.equal(engine.injectionStats(Date.now(), scope.workspace, { scope }), null)
  }
  assert.match(render(), /before-reload/u)
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  store.load = () => { started.resolve(); return pending.promise }
  const reload = engine.reload()
  const failed = assert.rejects(reload, /load failed/u)
  await started.promise
  checkPending()
  pending.reject(new Error('load failed'))
  await failed
  checkPending()

  store.load = async () => structuredClone(snapshot)
  await engine.reload()
  assert.match(render(), /before-reload/u)
  const recovery = Promise.withResolvers()
  const recovering = Promise.withResolvers()
  store.load = () => { recovering.resolve(); return recovery.promise }
  store.apply = async () => { throw new Error('simulated snapshot conflict') }
  const write = engine.replaceSettings(settings)
  const rejected = assert.rejects(write, /snapshot conflict/u)
  await recovering.promise
  checkPending()
  recovery.resolve({ ...snapshot, items: [] })
  await rejected
  assert.doesNotMatch(render(), /before-reload/u)
})

test('public template responses cannot mutate in-memory settings', async (t) => {
  const { engine } = await fixture(t, () => [])
  const response = await engine.saveTemplate({ name: 'Isolated template', header: 'original header', topN: 5, maxChars: 900 })
  response.list.find(({ id }) => id === response.active).header = 'injected header'
  engine.templates().list.find(({ id }) => id === response.active).header = 'different header'
  assert.match(engine.promptDigest(), /original header/u)
  assert.doesNotMatch(engine.promptDigest(), /injected header|different header/u)
})

test('R02 scope precedes lexical index cutoff and cache hits', async (t) => {
  const { engine, scopeA, scopeB } = await fixture(t, (a, b) => [
    standalone('visible-a', a, 'specific needle with a long description and significant irrelevant context'),
    ...Array.from({ length: 420 }, (_, i) => standalone('foreign-b-' + i, b, 'needle needle needle')),
    standalone('unknown-provenance', null, 'needle needle'),
  ])
  const inA = await engine.searchItems({ query: 'needle', limit: 1, scope: scopeA })
  const inB = await engine.searchItems({ query: 'needle', limit: 1, scope: scopeB })
  const again = await engine.searchItems({ query: 'needle', limit: 1, scope: scopeA })
  assert.deepEqual(inA.items.map(({ id }) => id), ['visible-a'])
  assert.match(inB.items[0].id, /^foreign-b-/)
  assert.equal(again.items[0].id, 'visible-a')
  assert.equal(again.total, 1)
})

test('N03 N04 routes versioned skills, exclusions, ambiguity and asset invalidation', async (t) => {
  const common = { excludes: [], prerequisites: [], steps: ['load fixture'], checks: ['validate output'], assetKeys: [] }
  const { engine, scopeA, a, exec } = await fixture(t, (workspace) => [
    row('release-skill', 'skill', { ...common, triggers: ['release train'],
      excludes: ['documentation only'], assetKeys: ['release-artifact'] }, { workspace, revision: 4 }),
    row('docs-skill', 'skill', { ...common, triggers: ['check docs'] }, { workspace }),
    row('tool-asset', 'asset', { locatorKind: 'repo_path', locator: 'artifact.json', usage: 'Read the report',
      inputs: ['release-version'], check: 'Match the certified digest', versionHint: digest('good report') },
    { workspace, key: 'release-artifact' }),
  ])
  const path = join(a, 'artifact.json')
  writeFileSync(path, 'good report')
  const tools = new Map()
  registerTools({ tools: { register(def) { tools.set(def.name, def) } } }, engine, () => {})
  const runtime = exec('session-a', a)
  const ready = { 'release-version': 'version-that-must-not-be-echoed' }
  const withoutInput = await tools.get('memory_context').execute({ query: 'release train' }, runtime)
  assert.equal(withoutInput.skills.selected, null)
  assert.deepEqual(withoutInput.assets[0].missingInputs, ['release-version'])
  const selected = await tools.get('memory_context').execute({ query: 'continue the release train',
    assetInputs: { 'release-artifact': ready } }, runtime)
  assert.doesNotMatch(JSON.stringify(selected), /version-that-must-not-be-echoed/)
  const opened = await tools.get('memory_get').execute({ id: 'tool-asset', inputs: ready }, runtime)
  assert.deepEqual(opened.item.asset.missingInputs, [])
  assert.equal(selected.skills.selected.id, 'release-skill')
  assert.equal(selected.skills.selected.revision, 4)
  assert.deepEqual(selected.skills.selected.checks, ['validate output'])
  assert.equal(selected.assets[0].status, 'verified')
  const list = engine.notesIndex({ kind: 'skill', keyword: 'release-skill', scope: scopeA })
  assert.equal(engine.getItem(list.items[0].id, scopeA, { revision: 4, hash: list.items[0].hash }).id, 'release-skill')
  assert.throws(() => engine.getItem(list.items[0].id, scopeA, { revision: 3, hash: list.items[0].hash }), { code: 'REVISION_CONFLICT' })
  const excluded = engine.memoryContext(scopeA, { query: 'release train, documentation only, check docs' })
  assert.equal(excluded.skills.selected.id, 'docs-skill')
  const ambiguous = engine.memoryContext(scopeA, { query: 'release train and check docs' })
  assert.equal(ambiguous.skills.selected, null)
  assert.equal(ambiguous.skills.candidates.length, 2)
  engine.noteTurnContext({ scope: scopeA, kind: 'user', text: 'release train and check docs' })
  const ambiguousPrompt = engine.promptDigest(Date.now(), a, { scope: scopeA })
  assert.match(ambiguousPrompt, /\[Unselected skill release-skill/u)
  assert.match(ambiguousPrompt, /\[Unselected skill docs-skill/u)
  assert.doesNotMatch(ambiguousPrompt, /load fixture|validate output/u)
  writeFileSync(path, 'changed report')
  const stale = engine.memoryContext(scopeA, { query: 'release train' })
  assert.equal(stale.skills.selected, null)
  assert.equal(stale.assets[0].status, 'stale')
  const afterUpdate = hostScope(exec('session-a', a, { turnId: 'after-update' }), engine.getSettings())
  engine.noteTurnContext({ scope: afterUpdate, kind: 'user', text: 'release train' })
  const stalePrompt = engine.promptDigest(Date.now(), a, { scope: afterUpdate })
  assert.match(stalePrompt, /\[Asset tool-asset\] stale/u)
  assert.doesNotMatch(stalePrompt, /load fixture|validate output|artifact\.json|Read the report/u)
  rmSync(path)
  assert.equal(engine.memoryContext(scopeA, { query: 'release train' }).assets[0].status, 'missing')
})

test('R04 R05 rule priority, conflicts, overrides and trace reflect whole entries', async (t) => {
  const initial = { when: 'release', action: 'generic action', verify: 'successful build' }
  const specific = { ...initial, action: 'specific action', exceptions: ['documentation only'] }
  const { engine, scopeA, a } = await fixture(t, (workspace) => [
    row('general-rule', 'rule', initial, { scope: 'global', key: 'release.check' }),
    row('project-rule', 'rule', specific, { workspace, key: 'release.check', refs: ['ev-unavailable'] }),
    row('conflict-one', 'rule', initial, { workspace, key: 'release.docs' }),
    row('conflict-two', 'decision', { context: 'release', choice: 'conflicting choice' }, { workspace, key: 'release.docs' }),
    row('long-rule', 'rule', { ...initial, action: 'long incomplete '.repeat(80) }, { workspace, key: 'release.long' }),
  ], { prompt: { overrideBudget: true, topN: 10, maxChars: 394 } })
  const sorted = engine.memoryContext(scopeA, { query: 'release' })
  assert.ok(sorted.rules.some(({ id }) => id === 'project-rule'))
  assert.ok(sorted.rules.every(({ id }) => id !== 'general-rule'))
  assert.deepEqual(sorted.conflicts.map(({ id }) => id).sort(), ['conflict-one', 'conflict-two'])
  assert.ok(sorted.missingEvidence.some(({ ref }) => ref === 'ev-unavailable'))
  engine.noteTurnContext({ scope: scopeA, kind: 'user', text: 'release now' })
  const text = engine.promptDigest(Date.now(), a, { scope: scopeA })
  const trace = engine.injectionStats(Date.now(), a, { scope: scopeA })
  assert.ok(text.length <= 394)
  assert.match(text, /specific action/)
  assert.doesNotMatch(text, /long incomplete|generic action|conflicting choice/)
  assert.ok(trace.included.some(({ id }) => id === 'project-rule'))
  assert.ok(trace.omitted.includes('long-rule'))
  assert.equal(trace.overflow, true)
  const override = engine.memoryContext(scopeA, { query: 'release, this time skip release.check' })
  assert.ok(override.rules.every(({ key }) => key !== 'release.check'))
  assert.ok(override.trace.adherence.some(({ outcome }) => outcome === 'overridden'))
  const exception = engine.memoryContext(scopeA, { query: 'release, documentation only' })
  assert.ok(exception.rules.every(({ key }) => key !== 'release.check'))
})

test('compact routing preserves scoped state and a complete applicable action at the budget boundary', () => {
  const rule = { id: 'shared-read', revision: 1, summary: 'Read approved checklist',
    when: 'review', action: 'read_checklist', verify: 'Check the revision' }
  const otherwise = { rules: [rule], skills: { selected: null, candidates: [] }, project: null, assets: [], conflicts: [] }
  const action = '[Applicable rule shared-read r1] Read approved checklist\nWhen: review\nAction: read_checklist\nCheck: Check the revision'
  const overflow = 'Memory context overflow.'
  const settings = normalizeSettings({ prompt: { fullInject: true } })
  for (const [mode, overridden, compact] of [
    ['restricted', [], 'Project memory restricted.'],
    ['scoped', [{ id: 'skipped' }], 'Honor turn exceptions.'],
    ['restricted', [{ id: 'skipped' }], 'Project memory restricted. Honor turn exceptions.'],
  ]) {
    const result = { ...otherwise, trace: { mode, overridden, applicable: [rule.id] } }
    const budget = [compact, action].join('\n').length
    const exact = renderRoute(result, settings, budget)
    assert.equal(exact.text, [compact, action].join('\n'))
    assert.deepEqual(exact.trace.included.map(({ id }) => id), [rule.id])
    assert.deepEqual(exact.trace.overridden, overridden)
    const short = renderRoute(result, settings, budget - 1)
    assert.equal(short.text, [compact, overflow].join('\n'))
    assert.deepEqual(short.trace.omitted, [rule.id])
    assert.equal(short.trace.overflow, true)
    const statesOnly = renderRoute(result, settings, compact.length)
    assert.equal(statesOnly.text, compact)
    assert.equal(statesOnly.trace.overflow, true)
    for (let limit = 0; limit < compact.length; limit++) {
      const { text, trace } = renderRoute(result, settings, limit)
      assert.ok(text.length <= limit)
      assert.ok(['', overflow, 'Project memory restricted.', 'Honor turn exceptions.'].includes(text))
      assert.deepEqual(trace.omitted, [rule.id])
    }
  }
})

test('R07 trusted tool completion and independent artifact checks have separate outcomes', async (t) => {
  const { engine, a, scopeA, exec } = await fixture(t, (workspace) => [
    row('report-rule', 'rule', { when: 'release', action: 'run regression', verify: 'publish report' }, { workspace }),
  ], { enhancement: { ruleVerifiers: [{ itemId: 'report-rule', revision: 1, version: '1', sequence: ['test'],
    artifact: { path: 'release.txt', sha256: digest('OK') } }] } })
  const run = (scope, content, callId, emits = true) => {
    writeFileSync(join(a, 'release.txt'), content)
    engine.noteTurnContext({ scope, kind: 'user', text: 'release' })
    engine.promptDigest(Date.now(), a, { scope })
    if (emits) engine.observeToolOutcome(scope, 'test', true, callId)
    engine.finishTurnContext(scope)
    return engine.injectionStats(Date.now(), a, { scope }).adherence[0]
  }
  assert.deepEqual(run(scopeA, 'FAIL', 'call-1'), { id: 'report-rule', revision: 1, verifier: '1',
    outcome: 'violated', toolOutcome: 'passed', artifactOutcome: 'stale' })
  const next = hostScope(exec('session-a', a, { turnId: 'turn-2' }), engine.getSettings())
  assert.equal(run(next, 'OK', 'call-2').outcome, 'passed')
  const third = hostScope(exec('session-a', a, { turnId: 'turn-3' }), engine.getSettings())
  assert.equal(run(third, 'OK', 'call-3', false).outcome, 'unknown')
})

test('R08 agent read uses host scope only and leaves persisted memory unchanged', async (t) => {
  const { engine, a, b, exec } = await fixture(t, (a, b) => [
    row('a-home', 'project', { goal: 'a', status: 'active', next: [] }, { workspace: a }),
    row('b-home', 'project', { goal: 'b', status: 'active', next: [] }, { workspace: b, project: 'project-b' }),
  ])
  const tools = new Map()
  registerTools({ tools: { register(def) { tools.set(def.name, def) } } }, engine, () => {})
  const before = engine.exportData()
  const child = exec('child', a, { role: 'subagent' })
  const read = tools.get('memory_context')
  assert.equal((await read.execute({ query: 'a' }, child)).project, null)
  assert.equal((await read.execute({ query: 'a' }, { ...child, allowedProjectIds: ['project-a'] })).project.id, 'a-home')
  const after = engine.exportData()
  assert.deepEqual(after.items, before.items)
  assert.deepEqual(after.meta, before.meta)
  assert.equal((await tools.get('memory_notes').execute({ workspace: b, projectId: 'project-b' }, exec('session-a', a))).total, 0)
})

test('notebook sharing is a revocable read policy, not a new project or evidence grant', async t => {
  const payload = { problem: 'shared marker', cause: 'fixture', solution: 'retry', prevention: 'test' }
  const data = (id, workspace, patch = {}) => {
    const item = row(id, 'pitfall', payload, { workspace, summary: 'shared marker ' + id })
    return { ...item, type: 'note', notebook: 'pitfall', source: { kind: 'user', quote: 'private-evidence' },
      record: { ...item.record, history: [{ revision: 0, summary: 'private-history' }], ...patch } }
  }
  const { engine, scopeA, scopeB, a, b, exec } = await fixture(t, a => [
    data('shareable', a), data('unverified', a, { verification: 'unknown' }), data('candidate', a, { state: 'candidate' }),
    data('session-row', a, { scope: 'session', sessionId: 'session-a' }), row('home-row', 'project', {}, { workspace: a }),
    standalone('legacy-row', a, 'legacy marker'),
  ])
  const rowOf = () => engine.notesIndex().items.find(item => item.id === 'shareable')
  const set = (visibility, expected = rowOf()) => engine.setNoteVisibility({ id: expected.id, visibility,
    expectedVersion: expected.version, expectedVisibility: expected.visibility })
  const initial = engine.getSettings(); assert.equal(initial.enhancement.projectIsolation, true)
  const first = rowOf(); assert.equal(first.ownerProjectId, 'project-a'); assert.equal(first.visibility, 'inherit')
  assert.equal(engine.getItem('shareable', scopeB), undefined)
  await set('shared'); await assert.rejects(set('private', first), { code: 'REVISION_CONFLICT' })
  const remote = engine.getItem('shareable', scopeB); assert.equal(remote.id, 'shareable')
  assert.doesNotMatch(JSON.stringify(remote), /private-evidence|private-history/)
  assert.equal(engine.getItem('shareable', scopeB, { historyRevision: 0 }), undefined)
  assert.ok(engine.getItem('shareable', scopeA).source.quote)
  const query = () => engine.searchItems({ query: 'shared marker', scope: scopeB }); assert.ok((await query()).items.some(i => i.id === 'shareable'))
  assert.ok(engine.notesIndex({ scope: scopeB }).items.some(i => i.id === 'shareable'))
  const settings = engine.getSettings(); settings.enhancement.projectIsolation = false; await engine.replaceSettings(settings)
  await set('inherit'); assert.ok(engine.getItem('shareable', scopeB))
  for (const id of ['unverified', 'candidate', 'session-row', 'home-row', 'legacy-row']) assert.equal(engine.getItem(id, scopeB), undefined, id)
  for (const scope of [hostScope(exec('child', b, { role: 'subagent', allowedProjectIds: ['project-b'] }), settings),
    hostScope(exec('other', b, { profile: 'other' }), settings), hostScope({}, settings)]) assert.equal(engine.getItem('shareable', scope), undefined)
  await assert.rejects(engine.updateItem('shareable', { content: 'new text' }, 'agent', { context: scopeB }))
  await set('private'); await engine.reload(); assert.equal(rowOf().visibility, 'private')
  assert.equal(engine.getItem('shareable', scopeB), undefined); assert.ok(!(await query()).items.some(i => i.id === 'shareable'))
  assert.ok(engine.getItem('shareable', scopeA)); await set('inherit'); assert.ok(engine.getItem('shareable', scopeB))
  await engine.replaceSettings(initial); assert.equal(engine.getItem('shareable', scopeB), undefined)
})

test('manager may explicitly share a confirmed legacy reference without certifying it or granting writes', async t => {
  const { engine, scopeA, scopeB, a } = await fixture(t, () => [])
  const item = await engine.createItem({ type: 'note', notebook: 'reference', workspace: a,
    title: 'Reusable reference', content: 'legacy shared reference', quote: 'owner-only quote' }, 'user')
  const settings = engine.getSettings(); settings.enhancement.projectIsolation = false; await engine.replaceSettings(settings)
  const index = () => engine.notesIndex().items.find(i => i.id === item.id)
  const set = visibility => engine.setNoteVisibility({ id: item.id, visibility, expectedVisibility: index().visibility, expectedVersion: index().version })
  assert.equal(index().ownerKind, 'project'); assert.equal(index().visibilityEditable, true)
  assert.equal(engine.getItem(item.id, scopeB), undefined); await set('shared'); await engine.reload()
  assert.equal(engine.getItem(item.id, scopeB).content, 'legacy shared reference')
  assert.doesNotMatch(JSON.stringify(engine.getItem(item.id, scopeB)), /owner-only quote/)
  assert.equal(engine.notesIndex({ scope: scopeB }).items[0].id, item.id)
  await assert.rejects(engine.updateItem(item.id, { content: 'hijack' }, 'user', { context: scopeB }), { code: 'SCOPE_MISMATCH' })
  await assert.rejects(engine.deleteItems([item.id], 'agent', { context: scopeB }), { code: 'SCOPE_MISMATCH' })
  await engine.updateItem(item.id, { content: 'new private draft' }, 'user', { context: scopeA })
  assert.equal(engine.getItem(item.id, scopeB), undefined); assert.equal(index().effectiveVisibility, 'private')
  await set('private'); await engine.reload(); assert.equal(index().visibility, 'private'); assert.equal(engine.getItem(item.id, scopeB), undefined)
})
