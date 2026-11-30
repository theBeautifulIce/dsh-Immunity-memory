/**
 * 记忆审计钩子的纯函数与门控测试，不依赖 DSH 运行时。
 *
 * 运行：node tests/audit.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../packages/memory-plugin/lib/store.js'
import { createEngine } from '../packages/memory-plugin/lib/engine.js'
import { applySettingsPatch, normalizeSettings } from '../packages/memory-plugin/lib/settings.js'
import { createAuditHook, parseAuditVerdict, summarizeUsage } from '../packages/memory-plugin/lib/audit.js'
import { hostScope } from '../packages/memory-plugin/lib/read-scope.js'

const sandbox = mkdtempSync(join(tmpdir(), 'dsh-memory-audit-'))
process.on('exit', () => rmSync(sandbox, { recursive: true, force: true }))

const log = () => {}
const ref = { engine: null }
const ctx = { get: () => (name) => join(sandbox, name) }
const store = createStore(ctx, log, () => ref.engine?.getSettings() ?? normalizeSettings({}))
const engine = await createEngine({ store, initialSettings: normalizeSettings({}), getSettings: () => normalizeSettings({}), log })
ref.engine = engine

let passed = 0
async function test(title, run) {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${title}`)
  } catch (error) {
    console.error(`  FAIL ${title}`)
    throw error
  }
}

const userEvent = {
  type: 'user/message',
  data: {
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: '我们统一使用 pnpm 10，别再混用 npm。' }],
  },
}
const backgroundEvent = {
  type: 'user/message',
  data: {
    role: 'user',
    source: { kind: 'plugin', plugin: 'dsh-subagent' },
    content: [{ type: 'text', text: 'Background subagent finished and will do no further work.' }],
  },
}

function fakeAgent() {
  return {
    session: {
      snapshotEvents: () => [
        userEvent,
        backgroundEvent,
        { type: 'assistant/message', usage: { inputTokens: 70, outputTokens: 20, cacheReadTokens: 5 } },
      ],
    },
  }
}

function fakeSubagents(verdict) {
  const calls = []
  return {
    calls,
    service: {
      startActivation: async (spec) => {
        calls.push({ provider: spec.provider, label: spec.label, request: spec.request, delivery: spec.delivery })
        return {
          localAgent: {
            session: {
              snapshotEvents: () => [{ type: 'assistant/message', usage: { inputTokens: 70, outputTokens: 20, cacheReadTokens: 5 } }],
            },
          },
          result: Promise.resolve({ structured: verdict, output: [], stopReason: 'completed' }),
          dispose: async () => {},
        }
      },
    },
  }
}

/** 模拟真实运行时：startActivation 只返回 childId/result，没有 localAgent。 */
function persistentSubagents(verdict, { usage, openError } = {}) {
  return {
    service: {
      startActivation: async () => ({
        childId: 'child-audit-1',
        result: Promise.resolve({ structured: verdict, output: [], stopReason: 'completed' }),
        dispose: async () => {},
      }),
      ctx: {
        get: (name) => name === 'sessionPersistence'
          ? {
              open: async () => {
                if (openError) throw openError
                return {
                  read: async () => ({ events: [{ type: 'assistant/message', data: { usage } }] }),
                  close: async () => {},
                }
              },
            }
          : undefined,
      },
    },
  }
}

await test('审计 verdict 解析兼容对象、代码围栏和无效输出', async () => {
  assert.deepEqual(parseAuditVerdict({ verdict: 'approve', confidence: 0.8, reason: 'ok' }), {
    verdict: 'approve', confidence: 0.8, reason: 'ok', targetId: null,
  })
  const fenced = parseAuditVerdict('```json\n{"verdict":"reject","confidence":0.95,"reason":"与用户原话矛盾"}\n```')
  assert.equal(fenced.verdict, 'reject')
  assert.equal(fenced.confidence, 0.95)
  const invalid = parseAuditVerdict('看起来没问题')
  assert.equal(invalid.verdict, 'needs_user')
  assert.equal(invalid.confidence, 0)
})

await test('usage 汇总按字段累加', async () => {
  const usage = summarizeUsage([
    { type: 'assistant/message', usage: { inputTokens: 10, outputTokens: 2 } },
    { type: 'assistant/message', usage: { inputTokens: 5, outputTokens: 1, cacheWriteTokens: 3 } },
  ])
  assert.deepEqual(usage, {
    inputTokens: 15,
    outputTokens: 3,
    cacheReadTokens: 0,
    cacheWriteTokens: 3,
    totalTokens: 21,
  })
})

await test('usage 汇总兼容会话事件的 data.usage', async () => {
  const usage = summarizeUsage([
    { type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 7 } } },
    { type: 'assistant/message', data: { usage: { inputTokens: 50, outputTokens: 10, cacheWriteTokens: 3 } } },
  ])
  assert.deepEqual(usage, {
    inputTokens: 150,
    outputTokens: 30,
    cacheReadTokens: 7,
    cacheWriteTokens: 3,
    totalTokens: 190,
  })
})

await test('批准候选会放行工具并记录累计 token', async () => {
  await engine.replaceSettings(applySettingsPatch(engine.getSettings(), {
    hook: { enabled: true, enforce: true, minConfidence: 0.7, timeoutSeconds: 10 },
  }))
  const fake = fakeSubagents({ verdict: 'approve', confidence: 0.95, reason: '来源明确' })
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  let nextCalled = 0
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-approve',
    arguments: { layer: 'L4', title: '包管理器', content: '团队统一使用 pnpm 10 管理工作区。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => {
    nextCalled += 1
    return { kind: 'allow' }
  })
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalled, 1)
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].provider, 'spawn')
  assert.equal(fake.calls[0].label, '记忆写入审计')
  assert.equal(fake.calls[0].delivery, 'parent')
  assert.equal(fake.calls[0].request.toolFilter.allow.length, 0)
  const stats = engine.auditStats()
  assert.equal(stats.approved, 1)
  assert.equal(stats.tokens.total, 95)
  assert.equal(engine.auditRuns({ status: 'approved' })[0].sourceQuote.includes('pnpm 10'), true)
})

await test('真实 activation 的 token 可从 sessionPersistence 回退读取', async () => {
  const fake = persistentSubagents(
    { verdict: 'approve', confidence: 0.9, reason: '来源明确' },
    { usage: { inputTokens: 900, outputTokens: 50, cacheReadTokens: 1 } },
  )
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  const before = engine.auditStats().tokens.total
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-persist-usage',
    arguments: { layer: 'L4', title: '持久化 token', content: '这条记忆用于验证子会话 token 回退。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow')
  assert.equal(engine.auditStats().tokens.total - before, 951)
})

await test('token 读取失败不影响审计放行', async () => {
  const fake = persistentSubagents(
    { verdict: 'approve', confidence: 0.9, reason: '来源明确' },
    { openError: new Error('session store offline') },
  )
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  const failedBefore = engine.auditStats().failed
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-persist-error',
    arguments: { layer: 'L4', title: 'token 读取失败', content: '读取失败时仍应按审计结论放行。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow')
  assert.equal(engine.auditStats().failed, failedBefore)
  const run = engine.auditRuns({ limit: 20 }).find((item) => item.callId === 'call-persist-error')
  assert.equal(run.status, 'approved')
  assert.equal(run.usage.totalTokens, 0)
})

await test('高置信度拒绝会阻止写入并记录原因', async () => {
  const fake = fakeSubagents({ verdict: 'reject', confidence: 0.92, reason: '用户没有表达这个偏好' })
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  let nextCalled = 0
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-reject',
    arguments: { layer: 'L4', title: '错误偏好', content: '用户喜欢使用 npm 而不是 pnpm。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => {
    nextCalled += 1
    return { kind: 'allow' }
  })
  assert.equal(decision.kind, 'deny')
  assert.ok(decision.reason.includes('没有表达'))
  assert.equal(nextCalled, 0)
  assert.equal(engine.auditStats().rejected, 1)
})

await test('关闭 enforce 时拒绝只记录不阻断', async () => {
  await engine.replaceSettings(applySettingsPatch(engine.getSettings(), {
    hook: { enabled: true, enforce: false, minConfidence: 0.7 },
  }))
  const fake = fakeSubagents({ verdict: 'reject', confidence: 0.92, reason: '仅提示' })
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  let nextCalled = 0
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-shadow',
    arguments: { layer: 'L4', title: '影子模式', content: '影子模式下这条记忆仍然会被写入。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => {
    nextCalled += 1
    return { kind: 'allow' }
  })
  assert.equal(decision.kind, 'allow')
  assert.equal(nextCalled, 1)
  assert.equal(engine.auditStats().rejected, 2)
})

await test('needs_user 候选拦截后经人工批准才写入', async () => {
  await engine.replaceSettings(applySettingsPatch(engine.getSettings(), {
    hook: { enabled: true, enforce: true, minConfidence: 0.7 },
  }))
  const fake = fakeSubagents({ verdict: 'needs_user', confidence: 0.4, reason: '证据不足' })
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  const beforePending = engine.auditStats().pending
  let nextCalled = 0
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-needs-user',
    arguments: { layer: 'L4', title: '待确认候选', content: '这条内容需要人工确认后才能写入。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => {
    nextCalled += 1
    return { kind: 'allow' }
  })
  assert.equal(decision.kind, 'deny')
  assert.equal(nextCalled, 0)
  assert.equal(engine.auditStats().pending, beforePending + 1)

  const before = engine.stats().total
  const candidate = engine.auditRuns({ status: 'needs_user' })[0]
  const approved = await engine.decideAuditRun(candidate.id, 'approve', '人工确认', 'tester')
  assert.equal(approved.status, 'approved')
  assert.equal(typeof approved.appliedItemId, 'string')
  assert.equal(engine.stats().total, before + 1)
  const item = await engine.getItem(approved.appliedItemId)
  assert.equal(item.title, '待确认候选')

  // 重复批准不应重复写入。
  await engine.decideAuditRun(candidate.id, 'approve', '再次批准', 'tester')
  assert.equal(engine.stats().total, before + 1)
})

await test('审计服务缺失时失败放行', async () => {
  await engine.replaceSettings(applySettingsPatch(engine.getSettings(), {
    hook: { enabled: true, enforce: true },
  }))
  const hook = createAuditHook({ engine, getSubagents: () => undefined, log })
  let nextCalled = 0
  const decision = await hook.gate({
    name: 'memory_write',
    callId: 'call-missing',
    arguments: { layer: 'L4', title: '缺失服务', content: '没有 subagents 服务时仍然要允许写入。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => {
    nextCalled += 1
    return { kind: 'allow' }
  })
  assert.equal(decision.kind, 'allow')
  assert.equal(nextCalled, 1)
  assert.equal(engine.auditStats().failed, 1)
})

await test('审计起点持久化失败时 fail-open', async () => {
  const brokenEngine = {
    getSettings: () => ({ hook: { enabled: true, enforce: true } }),
    recordAuditRun: async () => { throw new Error('disk full') },
  }
  const hook = createAuditHook({ engine: brokenEngine, getSubagents: () => undefined, log })
  let nextCalled = 0
  const decision = await hook.gate({
    name: 'memory_write',
    arguments: { layer: 'L4', title: '起点失败', content: '审计账本写不进去时仍应允许写入。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => {
    nextCalled += 1
    return { kind: 'allow' }
  })
  assert.equal(decision.kind, 'allow')
  assert.equal(nextCalled, 1)
})

await test('startActivation 卡住时按超时放行', async () => {
  const runs = []
  const fakeEngine = {
    getSettings: () => ({ hook: { enabled: true, enforce: true, timeoutSeconds: 0.01 } }),
    recordAuditRun: async (input) => {
      const run = { ...input, id: input.id, usage: {} }
      runs.push(run)
      return run
    },
    finishAuditRun: async (id, patch) => {
      const run = runs.find((candidate) => candidate.id === id)
      Object.assign(run, patch)
      return run
    },
  }
  const hook = createAuditHook({
    engine: fakeEngine,
    minimumTimeoutMs: 20,
    getSubagents: () => ({ startActivation: () => new Promise(() => {}) }),
    log,
  })
  const started = Date.now()
  const decision = await hook.gate({
    name: 'memory_write',
    arguments: { layer: 'L4', title: '卡住的仲裁', content: '仲裁子智能体卡住时不能拖死工具调用。', ttlDays: 30 },
    agent: fakeAgent(),
  }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow')
  assert.ok(Date.now() - started < 1000, '超时应迅速返回')
  assert.equal(runs[0].status, 'failed')
})

await test('更新审计的提示词携带新旧内容与可读元数据', async () => {
  await engine.replaceSettings(applySettingsPatch(engine.getSettings(), {
    hook: { enabled: true, enforce: true, minConfidence: 0.7, timeoutSeconds: 10 },
  }))
  const existing = await engine.createItem({
    layer: 'L4',
    title: '包管理器旧版',
    content: '旧正文：团队使用 npm 8 管理依赖。',
    ttlDays: 30,
  }, 'user')
  const fake = fakeSubagents({ verdict: 'approve', confidence: 0.9, reason: '更新后更准确' })
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  const decision = await hook.gate({
    name: 'memory_update',
    callId: 'call-prompt-update',
    arguments: {
      id: existing.id,
      layer: 'L4',
      title: '包管理器新版',
      content: '新正文：团队统一使用 pnpm 10 管理依赖。',
      ttlDays: 60,
      importance: 8,
      tags: ['包管理器', '约定'],
    },
    agent: fakeAgent(),
  }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow')
  const prompt = fake.calls[0].request.prompt[0].text
  assert.ok(prompt.includes('新正文：团队统一使用 pnpm 10'), '提示词应带新正文')
  assert.ok(prompt.includes('旧正文：团队使用 npm 8'), '提示词应带旧正文')
  assert.ok(prompt.includes(`更新（目标条目 ${existing.id}）`), '提示词应标明更新目标')
  assert.ok(prompt.includes('重要度 8/10'), '提示词应带重要度')
  assert.ok(prompt.includes('有效期 60 天'), '提示词应带有效期')
  assert.ok(prompt.includes('标签 包管理器、约定'), '提示词应带标签')
  assert.ok(prompt.includes('必要条件'), '提示词应说明原话只是必要条件')
})

await test('更新被拒绝时 deny 文案包含新旧正文', async () => {
  await engine.replaceSettings(applySettingsPatch(engine.getSettings(), {
    hook: { enabled: true, enforce: true, minConfidence: 0.7 },
  }))
  const existing = await engine.createItem({
    layer: 'L4',
    title: '待改条目',
    content: '旧正文：保留关键配置 A 与回退路径。',
    ttlDays: 30,
  }, 'user')
  const fake = fakeSubagents({ verdict: 'reject', confidence: 0.93, reason: '新版本删掉了关键信息' })
  const hook = createAuditHook({ engine, getSubagents: () => fake.service, log })
  const decision = await hook.gate({
    name: 'memory_update',
    callId: 'call-deny-before',
    arguments: {
      id: existing.id,
      layer: 'L4',
      title: '待改条目',
      content: '新正文：配置 A 已不再需要。',
    },
    agent: fakeAgent(),
  }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'deny')
  assert.ok(decision.reason.includes('新正文：配置 A 已不再需要'), 'deny 文案应带待写入正文')
  assert.ok(decision.reason.includes('原内容（本次更新之前）'), 'deny 文案应标出旧内容段')
  assert.ok(decision.reason.includes('旧正文：保留关键配置 A'), 'deny 文案应带旧正文')
})

await test('启用写入审计时，事件观点可通过、拦截及在记事本内审核', async () => {
  const execution = { sessionId: 'event-audit-session', cwd: sandbox, turnId: 1 }
  const context = hostScope(execution, engine.getSettings())
  await engine.observeCaptureEvents(context, { liveEvent: {
    seq: 2, type: 'user/message', data: {
      role: 'user', source: { kind: 'user' }, content: '林岚先在现场读取了压力值，之后比较了历史读数。',
    },
  } })
  const ref = engine.capturePrompt(Date.now(), context).match(/ev_[0-9a-f-]+/iu)[0]
  const record = { schemaVersion: 2, scope: 'project', key: 'pressure.audit', kind: 'event',
    summary: '压力复测记录', evidenceRefs: [ref], payload: {
      event: '压力复测', observation: '林岚读取了压力值并比较历史读数', opinion: '分两次记录能帮助复核', opinionBy: '智能体',
    } }
  const approved = fakeSubagents({ verdict: 'approve', confidence: 0.96, reason: '来源与观点清楚' })
  const approve = createAuditHook({ engine, log, getSubagents: () => approved.service })
  const created = await approve.gate({ ...execution, callId: 'approved-event', name: 'memory_write', arguments: { record } },
    () => engine.createItem({ record }, 'agent', { context }))
  assert.equal(created.state, 'active')
  const prompt = approved.calls[0].request.prompt[0].text
  assert.match(prompt, /压力复测记录/u)
  assert.match(prompt, /分两次记录能帮助复核/u)
  assert.match(prompt, /林岚先在现场读取了压力值/u)
  assert.match(prompt, /opinionBy/u)

  const pendingBefore = engine.auditStats().pending
  const needsUser = fakeSubagents({ verdict: 'needs_user', confidence: 0.63, reason: '复核下次测量方案' })
  const defer = createAuditHook({ engine, log, getSubagents: () => needsUser.service })
  const proposed = { ...record, payload: { ...record.payload, opinion: '下次使用两个测点' } }
  const blocked = await defer.gate({ ...execution, callId: 'pending-event', name: 'memory_update',
    arguments: { id: created.itemId, expectedRevision: 1, record: proposed } },
  () => assert.fail('待核验的改写不能直接生效'))
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /下次使用两个测点/u)
  assert.match(needsUser.calls[0].request.prompt[0].text, /分两次记录能帮助复核/u)
  assert.equal(engine.getItem(created.itemId, context).record.payload.opinion, record.payload.opinion)
  assert.equal(engine.auditStats().pending, pendingBefore)
  const candidate = engine.notesIndex({ notebook: 'review' }).items.find((item) => item.id === created.itemId)
  assert.equal(candidate.record.pendingRevision.payload.opinion, proposed.payload.opinion)
  await assert.rejects(engine.decideAuditRun(blocked.auditRunId, 'approve'), { code: 'AUDIT_STRUCTURED_REVIEW' })
  await engine.reviewRecord(created.itemId, { action: 'adopt', reason: '核对过记录与提议', expectedRevision: 2 })
  assert.equal(engine.getItem(created.itemId, context).record.payload.opinion, proposed.payload.opinion)
  assert.equal(engine.getItem(created.itemId, context).record.authority, 'observation')

  let attempts = 0
  const other = { ...execution, cwd: 'outside-audit-workspace' }
  await assert.rejects(defer.gate({ ...other, callId: 'outside-event', name: 'memory_update',
    arguments: { id: created.itemId, expectedRevision: 3, record: proposed } }, () => {
    attempts += 1
    return engine.updateItem(created.itemId, { expectedRevision: 3, record: proposed }, 'agent',
      { context: hostScope(other, engine.getSettings()) })
  }), { code: 'SCOPE_MISMATCH' })
  assert.equal(attempts, 1)
  assert.equal(needsUser.calls.length, 1)
})

console.log(`\n${passed} 项通过，数据目录：${store.dir}`)
