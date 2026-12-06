import { assetFingerprint, assetPage } from './asset-content.js'
import { isUtf8 } from 'node:buffer'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { isUsable, noteAvailable } from './read-scope.js'
import { layerEnabled, promptBudget } from './settings.js'
import { tokenize } from './text.js'

function normalized(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, ' ').trim()
}

function includesPhrase(query, phrase) {
  const clean = normalized(phrase)
  if (clean === '') return false
  return /^[a-z0-9 ]+$/.test(clean) ? ` ${query} `.includes(` ${clean} `) : query.includes(clean)
}

export function skillTriggerMatches(record, text) {
  if (!text || record?.kind !== 'skill') return false
  const query = normalized(text)
  return !record.payload.excludes.some(phrase => includesPhrase(query, phrase))
    && (includesPhrase(query, record.key) || record.payload.triggers.some(phrase => includesPhrase(query, phrase)))
}

function temporarilyExcepts(query, key) {
  const topic = normalized(key)
  return ['this time skip ', 'for this turn skip ', 'this time do not apply ', '这次跳过', '本轮跳过', '这次不执行']
    .some((prefix) => includesPhrase(query, prefix + topic))
}

const identity = (item) => ({
  id: item.id, revision: item.record.revision, hash: item.record.hash,
  key: item.record.key, summary: item.record.summary, layer: item.layer,
})
const scopeRank = (item) => ({ global: 1, project: 2, session: 3 })[item.record.scope] ?? 0
const byScope = (left, right) => scopeRank(right) - scopeRank(left)
const newestFirst = (left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt))
const PROJECT_CHOICE_LIMIT = 5

const executableText = data => data.locatorKind === 'inline_script' ||
  (['repo_path', 'local_path'].includes(data.locatorKind) && /\.(?:[cm]?[jt]s|py|ps1|sh|bash|rb|cmd|bat)$/iu.test(data.locator))

export function matchedFact(item, terms) {
  const record = item.record
  if (record?.kind !== 'fact' || record.state !== 'active' || record.verification !== 'verified' || !terms?.length) return false
  const fields = tokenize([record.payload.subject, record.payload.attribute, record.summary].join(' '))
  return terms.some(word => fields.has(word))
}

export function inspectAsset(item, scope, inputs = {}, { excerpt = false, assetOffset, expectedFingerprint } = {}) {
  const data = item.record.payload
  const missingInputs = data.inputs.filter((name) => !Object.hasOwn(inputs ?? {}, name)
    || inputs[name] == null || (typeof inputs[name] === 'string' && !inputs[name].trim()))
  const info = {
    ...identity(item), locator: data.locator, locatorKind: data.locatorKind, usage: data.usage,
    inputs: data.inputs, check: data.check, versionHint: data.versionHint ?? null, missingInputs,
    status: 'unknown', fingerprint: null, checkedAt: null,
  }
  const readSource = assetOffset !== undefined && scope.authorized && isUsable(item)
    && item.record.state === 'active' && item.record.verification === 'verified'
  if (data.locatorKind === 'inline_script') {
    if (!scope.authorized || typeof data.sourceText !== 'string') return info
    const bytes = Buffer.from(data.sourceText)
    const fingerprint = assetFingerprint(bytes)
    const status = data.versionHint && data.versionHint.toLowerCase() !== fingerprint ? 'stale' : 'verified'
    return { ...info, fingerprint, status, sourceAvailable: status === 'verified', checkedAt: new Date().toISOString(), byteLength: bytes.length,
      ...(readSource && status === 'verified' && { source: assetPage(bytes, fingerprint, assetOffset, expectedFingerprint) }) }
  }
  if (!['repo_path', 'local_path'].includes(data.locatorKind) || !scope.authorized) return info
  try {
    if (data.locatorKind === 'repo_path' && (!scope.workspace || isAbsolute(data.locator))) return info
    if (data.locatorKind === 'local_path' && !isAbsolute(data.locator)) return info
    const file = realpathSync.native(data.locatorKind === 'repo_path'
      ? resolve(scope.workspace, data.locator) : data.locator)
    const withinWorkspace = (path) => {
      if (!scope.workspace) return false
      const within = relative(scope.workspace, path)
      return within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within)
    }
    if (data.locatorKind === 'repo_path') {
      // Host scopes already hold a canonical workspace. Resolving the file
      // below it still detects symlinks and rejects a path that moved away.
      if (!withinWorkspace(file)) return info
    }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    let bytes
    try {
      const stat = fstatSync(fd, { bigint: true })
      const pathStat = lstatSync(file, { bigint: true })
      if (!stat.isFile() || !pathStat.isFile() || stat.size > 8n * 1024n * 1024n
        || stat.dev !== pathStat.dev || stat.ino !== pathStat.ino
        || (data.locatorKind === 'repo_path' && !withinWorkspace(realpathSync.native(file)))) return info
      const buffer = Buffer.allocUnsafe(Number(stat.size) + 1)
      let read = 0
      while (read < buffer.length) {
        const count = readSync(fd, buffer, read, buffer.length - read, null)
        if (count === 0) break
        read += count
      }
      if (read !== Number(stat.size)) return info
      bytes = buffer.subarray(0, read)
    } finally {
      closeSync(fd)
    }
    const fingerprint = assetFingerprint(bytes)
    const expected = /^sha256:[a-f0-9]{64}$/i.test(data.versionHint ?? '') ? data.versionHint.toLowerCase() : item.record.review?.assetFingerprint ?? null
    const status = expected === null ? 'unknown' : expected === fingerprint ? 'verified' : 'stale'
    const readable = withinWorkspace(file) && isUtf8(bytes) && !bytes.includes(0)
    let verifiedExcerpt
    if (excerpt && status === 'verified') {
      const text = bytes.subarray(0, 1700).toString('utf8')
      if (!/[\u0000\ufffd]/u.test(text)) verifiedExcerpt = text
    }
    return {
      ...info, checkedAt: new Date().toISOString(), fingerprint,
      status, sourceAvailable: status === 'verified' && readable, byteLength: bytes.length, ...(verifiedExcerpt !== undefined && { verifiedExcerpt }),
      ...(readSource && status === 'verified' && readable
        && { source: assetPage(bytes, fingerprint, assetOffset, expectedFingerprint) }),
    }
  } catch (error) {
    if (['ASSET_NOT_TEXT', 'INVALID_ARGUMENT', 'REVISION_CONFLICT'].includes(error.code)) throw error
    return { ...info, checkedAt: new Date().toISOString(), status: ['ENOENT', 'ENOTDIR'].includes(error?.code) ? 'missing' : 'unknown' }
  }
}

export function resolveSkillAsset(assets, key, scope, inputs, { review = false } = {}) {
  const found = assets.filter(item => item.record.key === key).sort(byScope)
  if (!found.length) return { key, status: 'missing' }
  if (found.length > 1 && scopeRank(found[0]) === scopeRank(found[1])) return { key, status: 'unknown' }
  const item = found[0]
  if (review && !executableText(item.record.payload)) return { key, status: item.record.verification }
  const info = inspectAsset(item, scope, inputs)
  if (item.record.verification !== 'verified' || (executableText(item.record.payload) && info.status === 'verified' && !info.sourceAvailable)) {
    return { ...info, status: 'unknown' }
  }
  return info
}

function pickSkill(skills, assets, query, options, scope) {
  const words = tokenize(query)
  const matches = skills.flatMap((item) => {
    const payload = item.record.payload
    if (payload.excludes.some((phrase) => includesPhrase(query, phrase))) return []
    const explicit = options.skillKey === item.record.key || includesPhrase(query, item.record.key)
    const exact = explicit || payload.triggers.some((phrase) => includesPhrase(query, phrase))
    const overlap = [...tokenize([item.record.summary, ...payload.triggers].join(' '))].filter((word) => words.has(word)).length
    return exact || overlap > 0 ? [{ item, explicit, exact, overlap }] : []
  }).sort((left, right) => Number(right.explicit) - Number(left.explicit) || Number(right.exact) - Number(left.exact)
    || byScope(left.item, right.item) || right.overlap - left.overlap)
  const named = matches.filter((match) => match.explicit)
  const exact = named.length > 0 ? named : matches.filter((match) => match.exact)
  if (exact.length !== 1) {
    return { selected: null, assets: [], candidates: matches.slice(0, 2).map(({ item, exact: tied }) => ({
      ...identity(item), triggers: item.record.payload.triggers, excludes: item.record.payload.excludes,
      reason: tied ? 'ambiguous' : 'keyword',
    })) }
  }
  const { item } = exact[0]
  const data = item.record.payload
  const usedAssets = data.assetKeys.map(key => resolveSkillAsset(assets, key, scope, options.assetInputs?.[key]))
  const knownPrerequisites = new Set(Array.isArray(options.verifiedPrerequisites) ? options.verifiedPrerequisites : [])
  const missingPrerequisites = data.prerequisites.filter((value) => !knownPrerequisites.has(value))
  const blockers = [
    ...missingPrerequisites.map((value) => ({ prerequisite: value, status: 'unknown' })),
    ...usedAssets.filter((asset) => asset.status !== 'verified' || asset.missingInputs?.length > 0)
      .map(({ key, status, missingInputs }) => ({ key, status, missingInputs })),
  ]
  if (blockers.length > 0) {
    return { selected: null, assets: usedAssets, candidates: [{ ...identity(item), reason: 'blocked', blockers }] }
  }
  return { selected: { ...identity(item), ...data }, assets: usedAssets, candidates: [] }
}

function projectContext(items, options, query) {
  const homes = items.filter((item) => item.record.kind === 'project' && item.record.payload.status !== 'archived')
  let matches = homes
  if (options.projectItemId) {
    matches = homes.filter((entry) => entry.id === options.projectItemId)
  } else if (homes.length > 1) {
    matches = homes.filter(({ record }) => includesPhrase(query, record.key) || includesPhrase(query, record.summary))
  }
  if (matches.length > 1) {
    matches.sort((left, right) => left.record.key.localeCompare(right.record.key) || left.id.localeCompare(right.id))
    return { project: null, projectChoices: { total: matches.length, items: matches.slice(0, PROJECT_CHOICE_LIMIT).map(identity) } }
  }
  if (matches.length === 0) return { project: null }
  const [item] = matches
  const recent = items.filter((entry) => entry.record.kind === 'process' && entry.record.parentItemId === item.id)
    .sort(newestFirst).slice(0, 3)
    .map((entry) => ({ ...identity(entry), result: entry.record.payload.result, next: entry.record.payload.next,
      verification: entry.record.verification }))
  return { project: { ...identity(item), ...item.record.payload, recent } }
}

export function routeContext(items, scope, settings, options = {}, resolveEvidence = () => ({})) {
  const now = options.now ?? Date.now()
  const query = normalized(options.query)
  const byId = options.byId ?? new Map(items.map((item) => [item.id, item]))
  const visible = items.filter((item) => item.record != null && noteAvailable(item, scope, byId, now, undefined, settings.enhancement?.projectIsolation)
    && layerEnabled(settings, item.layer) && item.duplicateOf == null && item.supersededBy == null)
  const usable = visible.filter((item) => isUsable(item, now))
  const rules = []
  const conflicts = []
  const missingEvidence = []
  const byKey = new Map()
  const overrides = new Set(Array.isArray(options.overrideKeys) ? options.overrideKeys : [])
  const overridden = []
  const applicable = []
  const matched = new Set()
  for (const item of visible) {
    const entry = item.record
    if (!['rule', 'preference', 'decision'].includes(entry.kind)) continue
    if (entry.verification !== 'verified' || item.status === 'conflicted') {
      if (item.status === 'active' || item.status === 'conflicted') {
        const source = resolveEvidence(entry.evidenceRefs, scope)
        missingEvidence.push(...(source.missingEvidence ?? []).map((value) => ({ id: item.id, ...value })))
        if (item.status === 'conflicted') conflicts.push({ ...identity(item), evidence: source.evidence ?? [] })
      }
      continue
    }
    if (!isUsable(item, now)) continue
    const when = entry.payload.when ?? entry.payload.context
    const applies = includesPhrase(query, when)
    if (!applies && options.full !== true && (query !== '' || scope.authorized)) continue
    if (applies) matched.add(item.id)
    const group = byKey.get(entry.key) ?? []
    group.push(item)
    byKey.set(entry.key, group)
  }
  for (const group of byKey.values()) {
    const matches = group.filter((item) => matched.has(item.id))
    const relevant = (matches.length > 0 ? matches : group).sort(byScope)
    const preferred = relevant.filter((item) => scopeRank(item) === scopeRank(relevant[0]))
    const key = preferred[0].record.key
    if (overrides.has(key) || temporarilyExcepts(query, key)
      || (matches.length > 0 && preferred.some((item) => item.record.payload.exceptions?.some((exception) => includesPhrase(query, exception))))) {
      overridden.push(...preferred.map(identity))
      continue
    }
    if (preferred.length > 1) {
      for (const item of preferred) {
        const source = resolveEvidence(item.record.evidenceRefs, scope)
        conflicts.push({ ...identity(item), evidence: source.evidence ?? [] })
        missingEvidence.push(...(source.missingEvidence ?? []).map((value) => ({ id: item.id, ...value })))
      }
      continue
    }
    const item = preferred[0]
    rules.push({ ...identity(item), ...item.record.payload, scope: item.record.scope })
    if (matches.length > 0) applicable.push(item.id)
  }
  rules.sort((left, right) => Number(matched.has(right.id)) - Number(matched.has(left.id))
    || ({ global: 1, project: 2, session: 3 })[right.scope]
    - ({ global: 1, project: 2, session: 3 })[left.scope])
  const skills = pickSkill(usable.filter((item) => item.record.kind === 'skill' && item.record.verification === 'verified'),
    usable.filter((item) => item.record.kind === 'asset'), query, options, scope)
  const matchingFacts = options.factTerms?.length ? usable.filter(item => matchedFact(item, options.factTerms)).sort(byScope) : []
  const facts = matchingFacts.slice(0, 12).map(item => ({ ...identity(item), ...item.record.payload }))
  const selection = projectContext(usable, options, query)
  const { project } = selection
  const evidence = []
  for (const id of [project?.id, ...rules.map((rule) => rule.id), ...facts.map(item => item.id), ...project?.recent.map(({ id }) => id) ?? []]) {
    if (id === undefined) continue
    const source = resolveEvidence(byId.get(id).record.evidenceRefs, scope)
    missingEvidence.push(...(source.missingEvidence ?? []).map((value) => ({ id, ...value })))
    if (source.evidence?.length > 0) evidence.push({ id, refs: source.evidence })
  }
  return {
    rules, facts, factCount: matchingFacts.length, ...selection, skills: { selected: skills.selected, candidates: skills.candidates }, assets: skills.assets,
    conflicts, missingEvidence, evidence,
    trace: { mode: scope.contextMode, overridden, applicable },
  }
}

export function normalizeRuleVerifiers(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 200).flatMap((entry) => {
    if (typeof entry?.itemId !== 'string' || !Number.isInteger(entry.revision) || entry.revision < 1
      || typeof entry.version !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(entry.version)
      || !Array.isArray(entry.sequence) || entry.sequence.length > 16 || entry.sequence.length === 0
      || !entry.sequence.every((tool) => typeof tool === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(tool))) return []
    const artifact = entry.artifact
    if (artifact != null && (typeof artifact.path !== 'string' || artifact.path === '' || artifact.path.length > 2048
      || isAbsolute(artifact.path) || !/^sha256:[a-fA-F0-9]{64}$/.test(artifact.sha256 ?? ''))) return []
    return [{
      itemId: entry.itemId, revision: entry.revision, version: entry.version,
      sequence: [...entry.sequence],
      ...(artifact != null && { artifact: { path: artifact.path, sha256: artifact.sha256.toLowerCase() } }),
    }]
  })
}

export function assessRule({ id, revision }, verifier, observations, scope, complete = false) {
  const result = {
    id, revision, verifier: verifier?.version ?? null, outcome: 'unknown',
    toolOutcome: 'unknown', artifactOutcome: verifier?.artifact ? 'unknown' : 'not-applicable',
  }
  if (!verifier || observations.length === 0) return result
  let count = 0
  let failed = false
  for (const observed of observations) {
    if (observed.name !== verifier.sequence[count]) continue
    if (!observed.succeeded) { failed = true; continue }
    count += 1
    if (count === verifier.sequence.length) break
  }
  if (count !== verifier.sequence.length) {
    if (complete) result.toolOutcome = result.outcome = failed || count > 0 ? 'violated' : 'unknown'
    return result
  }
  result.toolOutcome = 'passed'
  if (!verifier.artifact) {
    result.outcome = 'passed'
    return result
  }
  if (!complete) return result
  const asset = inspectAsset({ id, layer: 'L4', record: { revision, payload: {
    locatorKind: 'repo_path', locator: verifier.artifact.path, versionHint: verifier.artifact.sha256, inputs: [],
  } } }, scope)
  result.artifactOutcome = asset.status
  result.outcome = asset.status === 'verified' ? 'passed'
    : ['stale', 'missing'].includes(asset.status) ? 'violated' : 'unknown'
  return result
}

export function renderRoute(result, settings, hardMax, additional = [], priorOmitted = []) {
  const full = settings.prompt.fullInject !== false
  const { topN, maxChars } = promptBudget(settings)
  const limit = full ? hardMax : Math.min(hardMax, maxChars)
  const chunks = []
  const push = (item, text, withoutSkill) => {
    if (item != null) chunks.push({ id: item.id, revision: item.revision ?? null, hash: item.hash ?? null, text, withoutSkill })
  }
  const applicable = new Set(result.trace.applicable)
  for (const item of result.rules) {
    const when = '\nWhen: ' + (item.when ?? item.context)
    if (!applicable.has(item.id)) {
      push(item, `[Rule reference ${item.id} r${item.revision}] ${item.summary}${when}`)
      continue
    }
    push(item, `[Applicable rule ${item.id} r${item.revision}] ${item.summary}${when}\nAction: ${item.action ?? item.value ?? item.choice}${item.verify ? '\nCheck: ' + item.verify : ''}`)
  }
  if (result.project !== null) {
    const item = result.project
    push(item, `[Project ${item.id}] ${item.summary}\nGoal: ${item.goal}\nStatus: ${item.status}\nNext: ${item.next.join('; ')}${item.blockers?.length ? '\nBlockers: ' + item.blockers.join('; ') : ''}`)
    for (const entry of item.recent) push(entry, `[Progress ${entry.id}, recorded verification: ${entry.verification}] ${entry.result}\nNext: ${entry.next.join('; ')}`)
  }
  const skill = result.skills.selected
  if (skill !== null) {
    push(skill, `[Selected skill ${skill.id} r${skill.revision} ${skill.hash}] ${skill.summary}\n${skill.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}\nChecks:\n${skill.checks.join('\n')}`)
  }
  for (const item of result.skills.candidates) {
    const matches = item.triggers?.join('; ')
    const excludes = item.excludes?.join('; ')
    const prerequisites = item.blockers?.flatMap((blocker) => blocker.prerequisite == null ? [] : [blocker.prerequisite])
    push(item, `[Unselected skill ${item.id} r${item.revision}] ${item.summary} (${item.reason})${matches ? '\nMatches: ' + matches : ''}${excludes ? '\nExcludes: ' + excludes : ''}${prerequisites?.length ? '\nUnverified prerequisites: ' + prerequisites.join('; ') : ''}`)
  }
  for (const item of result.assets) {
    const id = item.id ?? item.key
    const ready = skill !== null && item.status === 'verified' && !item.missingInputs?.length
    const missing = item.missingInputs?.length ? '; missing inputs: ' + item.missingInputs.join(', ') : ''
    const details = ready ? ` ${item.locator}\nUsage: ${item.usage}\nCheck: ${item.check}` + (item.sourceAvailable ? `\nRead verified source: memory_get(id="${id}", assetOffset=0).` : '') : ''
    const status = `[Asset ${id}] ${item.status}${missing}`
    push({ ...item, id }, status + details, ready ? status : undefined)
  }
  for (const item of result.conflicts) push(item, `[Unresolved conflict ${item.id}] ${item.summary}`)
  for (const item of result.projectChoices?.items ?? []) {
    push(item, `[Project choice ${item.id}] ${item.summary} (${item.key})`)
  }
  const critical = !full ? additional.filter(entry => entry.critical === true) : []
  if (critical.length) {
    const isAction = entry => applicable.has(entry.id) || (skill && entry.id === skill.id)
    chunks.splice(0, chunks.length, ...chunks.filter(isAction), ...critical, ...chunks.filter(entry => !isAction(entry)))
    chunks.push(...additional.filter(entry => entry.critical !== true))
  } else {
    chunks.push(...additional)
  }
  const footer = 'Memory context overflow.'
  const firstAction = chunks.find((entry) => applicable.has(entry.id) || (skill != null && entry.id === skill.id))
  const restricted = result.trace.mode === 'restricted'
  const overridden = (result.trace.overridden?.length ?? 0) > 0
  const lines = ['Memory context.']
  const compactStates = []
  if (restricted) {
    lines.push('Project memory access is restricted for this turn.')
    compactStates.push('Project memory restricted.')
  }
  if (overridden) {
    lines.push('Honor the current turn’s memory rule exceptions.')
    compactStates.push('Honor turn exceptions.')
  }
  if (result.projectChoices) lines.push('Several projects match. Confirm which project the user means before using its progress.')
  lines.push(firstAction
    ? 'Follow the current request. Use stored actions only from applicable rules or a selected skill.'
    : 'Answer directly from sufficient facts. For missing evidence, give the requested fallback. Call a tool only if its stated capability fits a concrete authorized need.')
  const guidance = lines.join(' ')
  const compact = compactStates.length > 0 ? compactStates.join(' ')
    : firstAction ? 'Use only applicable memory actions.' : 'Answer from facts. Report missing memory.'
  const overflowReserve = priorOmitted.length || chunks.length > 1 ? footer.length + 1 : 0
  const firstActionSpace = firstAction == null ? 0 : firstAction.text.length + overflowReserve + 1
  const needsSpace = firstAction != null && compact.length + firstActionSpace <= limit
    && guidance.length + firstActionSpace > limit
  const preferred = needsSpace || guidance.length + footer.length + 1 > limit ? compact : guidance
  const header = [preferred, ...compactStates].find((line) => line.length <= limit) ?? ''
  const text = header ? [header] : []
  const included = []
  const omitted = [...priorOmitted]
  let chars = header.length
  let skillIncluded = false
  for (const entry of chunks) {
    let part = skillIncluded ? entry.text : entry.withoutSkill ?? entry.text
    const room = limit - chars - overflowReserve - Number(text.length > 0)
    const prefix = '[' + entry.id + '] '
    if (entry.progressive && part.length > room && room >= prefix.length + 2 && part.startsWith(prefix)) {
      part = part.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…'
    }
    const size = part.length + Number(text.length > 0)
    if (chars + size + overflowReserve > limit || (!full && included.length >= topN)) {
      if (entry.id != null) omitted.push(entry.id)
      continue
    }
    text.push(part)
    chars += size
    if (entry.id != null) included.push({ id: entry.id, revision: entry.revision, hash: entry.hash })
    if (skill != null && entry.id === skill.id) skillIncluded = true
  }
  if (omitted.length > 0 && chars + footer.length + Number(text.length > 0) <= limit) text.push(footer)
  return { text: text.join('\n'), trace: { ...result.trace, full, included, omitted, overflow: omitted.length > 0 } }
}
