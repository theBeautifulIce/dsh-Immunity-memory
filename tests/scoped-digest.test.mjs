import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'
import { normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { emptyState } from '../packages/memory-plugin/lib/store.js'

test('scoped budget keeps relevant, fixed, and pinned legacy memories within current read scope', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'memory-scoped-digest-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const a = join(folder, 'a')
  const b = join(folder, 'b')
  mkdirSync(a)
  mkdirSync(b)
  const now = Date.now()
  const settings = normalizeSettings({
    enhancement: { mode: 'scoped' },
    prompt: { fullInject: false, overrideBudget: true, topN: 20, maxChars: 6000 },
  })
  const scope = (turnId, additional = {}) => hostScope({
    workspace: a, sessionId: 'routing-test', turnId, ...additional,
  }, settings)
  const snapshot = emptyState(settings)
  snapshot.meta.ttlBackfillVersion = 1
  const memory = (id, content, workspace = a, extra = {}) => ({
    id, title: id, content, workspace, source: { kind: 'user', workspace },
    type: 'memory', layer: 'L4', status: 'active', ttlDays: 30,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), ...extra,
  })
  snapshot.items = [
    memory('related', 'Release train inventory uses local-artifact-id.'),
    memory('unrelated', 'The cafeteria stocks blueberry preserves.'),
    memory('fixed', 'Fixed personal fallback.', null, { layer: 'L1' }),
    memory('pinned', 'Pinned milestone.', a, { pinned: true }),
    memory('foreign', 'Release train uses foreign-artifact-id.', b),
    memory('expiring', 'Release train uses temporary-artifact-id.', a, {
      expiresAt: new Date(now + 5000).toISOString(),
    }),
    memory('check-release', 'Check the release train gate.', a, {
      record: {
        schemaVersion: 2, kind: 'rule', scope: 'project', key: 'check-release', profile: 'default',
        projectId: scope('1').projectId, summary: 'Check the release train gate',
        payload: { when: 'release train', action: 'Read the checklist', verify: 'Checklist opened', exceptions: ['skip gate'] },
        authority: 'reviewer', evidenceRefs: [], state: 'active', verification: 'verified', revision: 1,
      },
    }),
  ]
  const engine = await createEngine({
    store: { read: () => structuredClone(snapshot), write: () => {} }, initialSettings: settings, log: () => {},
  })
  const render = (context, time = now) => engine.promptDigest(time, a, { scope: context })
  const context = scope('1')
  engine.noteTurnContext({ scope: context, kind: 'user', text: 'release train' })
  const fresh = render(context)
  assert.match(fresh, /local-artifact-id/u)
  assert.match(fresh, /temporary-artifact-id/u)
  assert.match(fresh, /Fixed personal fallback/u)
  assert.match(fresh, /Pinned milestone/u)
  assert.match(fresh, /Read the checklist/u)
  assert.doesNotMatch(fresh, /cafeteria|foreign-artifact-id/u)
  assert.doesNotMatch(fresh, /memory_write/u)
  assert.equal(render(context), fresh)
  const withCapture = engine.promptDigest(now, a, { scope: context, captureAdmission: 'capture' })
  engine.confirmPromptDelivery(context, withCapture)
  assert.equal(engine.injectionStats(now, a, { scope: context }).delivery, 'observed')
  assert.equal(engine.promptDigest(now, a, { scope: context, captureAdmission: 'none' }), withCapture)
  assert.equal(engine.injectionStats(now, a, { scope: context }).delivery, 'prepared')
  assert.doesNotMatch(render(context, now + 6000), /temporary-artifact-id/u)
  assert.match(engine.getItem('unrelated', context).content, /cafeteria/u)

  engine.noteTurnContext({ scope: context, kind: 'user', text: 'skip gate for release train' })
  const overridden = render(context)
  assert.match(overridden, /local-artifact-id/u)
  assert.doesNotMatch(overridden, /Read the checklist|cafeteria|foreign-artifact-id/u)
  assert.deepEqual(engine.injectionStats(now, a, { scope: context }).overridden.map(({ id }) => id), ['check-release'])

  const delegated = scope('1', { role: 'subagent', allowedProjectIds: [] })
  assert.match(render(delegated), /Fixed personal fallback/u)
  assert.doesNotMatch(render(delegated), /artifact-id|Pinned milestone|Read the checklist/u)

  await engine.replaceSettings({ ...settings, prompt: { ...settings.prompt, template: 'dev' } })
  assert.match(render(context), /与当前代码冲突时以实际代码为准/u)
  assert.doesNotMatch(render(context), /memory_write/u)
  await engine.saveTemplate({ name: 'Custom', header: 'Keep the custom header.', topN: 20, maxChars: 6000 })
  assert.match(render(context), /Keep the custom header/u)

  await engine.replaceSettings({ ...settings, prompt: { ...settings.prompt, fullInject: true } })
  assert.match(render(context), /cafeteria/u)
  await engine.replaceSettings({ ...settings, enhancement: { ...settings.enhancement, mode: 'legacy' } })
  assert.match(render(context), /cafeteria/u)
  await engine.replaceSettings({ ...settings, enhancement: { ...settings.enhancement, mode: 'shadow' } })
  assert.match(render(context), /cafeteria/u)
})
