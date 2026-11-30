import { isDeepStrictEqual } from 'node:util'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const provider = 'minimax-cn'
const modelId = 'MiniMax-M3.1-Flash'
const endpoint = 'https://api.minimaxi.com/anthropic'
const messagesUrl = endpoint + '/v1/messages'
const credentialRef = 'MINIMAX_CN_API_KEY'
const requestScope = new AsyncLocalStorage()
const transientFailures = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'ABORTED'])
let host
let releaseFetch
let activeRequests = 0

export const adapterMetadata = Object.freeze({
  provider, model: modelId, endpoint, protocol: 'anthropic-messages',
  implementation: 'DSH desktop / dsh-llm-pi-ai',
  seedTransmitted: false,
  seedSupport: 'The DSH Anthropic Messages route has no model seed parameter. Fixture seeds only vary fixture order.',
})

function failure(code, detail) {
  const error = new Error(detail ?? `MiniMax provider request failed (${code})`)
  error.code = code
  error.retryable = transientFailures.has(code)
  return error
}

async function openHost() {
  const dshPackage = process.env.PAIRED_EVAL_DSH_PACKAGE ?? join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const require = createRequire(pathToFileURL(resolve(dshPackage)))
  const load = (name) => import(pathToFileURL(require.resolve(name)))
  const [{ Context }, llm, piAi, credentials, yaml] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-llm'), load('@deepseek-ai/dsh-llm-pi-ai'),
    load('@deepseek-ai/dsh-credentials-local'), load('js-yaml'),
  ])
  const dshHome = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
  // The desktop patch may contain Cordis expressions for other plugins.
  // Read those as inert scalar text and keep their source out of errors.
  const expression = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar' })
  let desktop
  try {
    desktop = yaml.load(await readFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'), {
      schema: yaml.DEFAULT_SCHEMA.extend([expression]),
    })
  } catch {
    throw failure('DESKTOP_CONFIG_UNREADABLE', 'The DSH desktop patch could not be read or parsed.')
  }
  if (!Array.isArray(desktop)) throw failure('DESKTOP_CONFIG_UNREADABLE', 'Expected a DSH desktop patch containing a list of entries.')
  const plugin = desktop.find((entry) => entry.id === 'llm-pi-ai' && entry.name === '@deepseek-ai/dsh-llm-pi-ai')
  const route = plugin?.config?.providers?.[provider]
  const selection = desktop.find((entry) => entry.id === 'agent-default-model')?.config
  if (selection?.provider !== provider || selection.model !== modelId
    || !route?.models?.some((model) => model.id === modelId) || route.apiKeyEnv !== credentialRef
    || (route.baseURL && route.baseURL !== endpoint) || (route.api && route.api !== adapterMetadata.protocol)) {
    throw failure('DESKTOP_ROUTE_CHANGED', 'The DSH desktop MiniMax model, endpoint, protocol, or credential reference changed.')
  }
  const ctx = new Context()
  try {
    await ctx.plugin(credentials.default, { dshHome, path: join(dshHome, '.credentials.yaml'), watch: false })
    await ctx.plugin(llm.default)
    await ctx.plugin(piAi, { providers: { [provider]: route } })
    return { llm: ctx.llm, BlockAssembler: llm.BlockAssembler }
  } catch {
    await ctx.fiber.dispose()
    throw failure('DSH_HOST_INIT', 'The local DSH model and managed credentials services could not be initialized.')
  }
}

async function readProviderIdentity(response) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (!reader) return null
  let text = ''
  let charsRead = 0
  try {
    while (charsRead < 65_536) {
      const { value, done } = await reader.read()
      if (done) break
      charsRead += value.length
      text += value
      let lineBreak
      while ((lineBreak = text.indexOf('\n')) >= 0) {
        const line = text.slice(0, lineBreak)
        text = text.slice(lineBreak + 1)
        if (!line.startsWith('data:')) continue
        const event = JSON.parse(line.slice(5))
        if (event.type === 'message_start') {
          return { model: event.message.model, id: event.message.id }
        }
      }
    }
    return null
  } catch {
    return null
  } finally {
    void reader.cancel().catch(() => {})
  }
}

// The Anthropic SDK uses this fetch. Record the evaluated controls without
// emitting the request body or reading authorization headers.
function observeFetch() {
  if (activeRequests++ === 0) {
    const originalFetch = globalThis.fetch
    const observedFetch = async (input, init) => {
      const observed = requestScope.getStore()
      if (!observed) return originalFetch(input, init)

      const url = new URL(input instanceof Request ? input.url : input)
      if (url.href !== messagesUrl && url.href !== messagesUrl + '?beta=true') {
        observed.invalidEndpoint = true
        throw failure('UNEXPECTED_ENDPOINT', 'The DSH route resolved an unexpected provider request endpoint.')
      }
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : await input.clone().text())
      const { model, temperature, max_tokens: maxOutputTokens } = body
      const seedTransmitted = Object.hasOwn(body, 'seed')
      if (model !== modelId || maxOutputTokens !== observed.maxOutputTokens
        || temperature !== observed.temperature || seedTransmitted) {
        observed.invalidControls = true
        throw failure('UNEXPECTED_CONTROLS', 'The provider request did not carry the requested model, temperature, and output cap.')
      }
      observed.wire = {
        model, temperature, maxOutputTokens, seedTransmitted,
        toolChoice: Object.hasOwn(body, 'tool_choice') ? body.tool_choice?.type ?? 'unspecified-type' : 'omitted',
      }
      if (observed.declaredTools) {
        const projected = body.tools?.map(({name, description, input_schema: parameters}) => ({name, description, parameters}))
        const expected = observed.declaredTools.map(({name, description, parameters}) => ({name, description, parameters}))
        if (!isDeepStrictEqual(projected, expected)) {
          observed.invalidSchemas = true
          throw failure('UNEXPECTED_SCHEMAS')
        }
        observed.beforeRequest?.()
      }
      const response = await originalFetch(input, { ...init, redirect: 'error' })
      if (response.ok) observed.identity = readProviderIdentity(response.clone())
      return response
    }
    globalThis.fetch = observedFetch
    releaseFetch = () => {
      if (globalThis.fetch === observedFetch) globalThis.fetch = originalFetch
    }
  }
  return () => {
    if (--activeRequests === 0) releaseFetch()
  }
}

export async function generate({ model, temperature, maxOutputTokens, instruction, context, prompt, toolNames, declaredTools, messages, beforeRequest }) {
  if (model !== modelId) throw failure('UNEXPECTED_MODEL', `The desktop adapter is pinned to ${modelId}.`)
  if (!Number.isFinite(temperature) || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) {
    throw failure('INVALID_CONTROLS', 'MiniMax requires a finite temperature and positive integer output cap.')
  }
  let runtime
  try {
    runtime = await (host ??= openHost())
  } catch (error) {
    if (['DESKTOP_ROUTE_CHANGED', 'DESKTOP_CONFIG_UNREADABLE', 'DSH_HOST_INIT'].includes(error?.code)) throw error
    throw failure('DSH_HOST_INIT', 'The installed DSH desktop profile or model packages could not be loaded.')
  }

  const request = {
    provider, model, temperature, maxTokens: maxOutputTokens,
    system: [instruction, context].filter(Boolean).join('\n\n'),
    messages: messages ?? [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    tools: declaredTools ?? toolNames.map((name) => ({
      name,
      description: `Synthetic evaluation tool ${name}.`,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    })),
    signal: AbortSignal.timeout(60_000),
  }
  const assembler = new runtime.BlockAssembler()
  const observed = { temperature, maxOutputTokens, declaredTools, beforeRequest }
  const stopObserving = observeFetch()
  const startedAt = performance.now()
  let terminal
  try {
    await requestScope.run(observed, async () => {
      for await (const chunk of runtime.llm.stream(request)) {
        assembler.push(chunk)
        if (chunk.type === 'finish') terminal = chunk
      }
    })
  } finally {
    stopObserving()
  }
  const clientMs = performance.now() - startedAt
  if (observed.invalidSchemas) throw failure('UNEXPECTED_SCHEMAS')
  if (observed.invalidEndpoint) throw failure('UNEXPECTED_ENDPOINT', 'MiniMax did not use the configured request endpoint.')
  if (observed.invalidControls) throw failure('UNEXPECTED_CONTROLS', 'MiniMax did not receive the requested sampling controls.')
  if (terminal?.reason.failure) {
    const { code } = terminal.reason.failure
    throw failure(typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'PROVIDER_ERROR')
  }
  const response = terminal?.replayState?.response
  const wireIdentity = await observed.identity
  if (!observed.wire || !wireIdentity?.model || !wireIdentity.id || wireIdentity.id !== response?.responseId) {
    throw failure('UNVERIFIED_RESPONSE', 'The MiniMax request controls or provider response identity could not be verified.')
  }
  const blocks = assembler.blocks()
  const calls = blocks.filter((block) => block.type === 'tool-call')
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens } = assembler.usage ?? {}
  return {
    model: wireIdentity.model, requestedModel: model, provider, responseId: wireIdentity.id,
    ...(declaredTools ? { assistantMessage: { role: 'assistant', source: { kind: 'model', provider: response.provider, model: response.model, replayState: terminal.replayState }, content: blocks } } : {}),
    toolCalls: calls.map((call) => call.name),
    toolCallDetails: calls.map(({ id, name, arguments: args }) => ({ ...(declaredTools ? { id } : {}), name, arguments: args })),
    text: blocks.filter((block) => block.type === 'text').map((block) => block.text).join(''),
    inputTokens: Number.isFinite(inputTokens) ? inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) : undefined,
    outputTokens, totalTokens,
    usage: { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens },
    finishReason: terminal.reason.kind, providerStopReason: response.stopReason, clientMs,
    seedTransmitted: false, requestControls: observed.wire,
  }
}
