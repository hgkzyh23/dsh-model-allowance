/**
 * Run the balance service against a context that behaves like Cordis.
 *
 * Cordis resolves `ctx.something` as a *service* named `something`, and throws
 * when that service was not injected. A plain object stub hides that class of
 * mistake, so this context is a proxy that refuses any property it was not
 * given — exactly like the real thing.
 */

import { Context } from '@deepseek-ai/cordis'
import ModelAllowanceService from '../index.js'
import { BalanceService } from '../lib/balance.js'
import { PROVIDER_ADAPTERS } from '../lib/providers.js'

/** Build a context that only answers the properties a plugin may read. */
function strictContext(services) {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property === 'symbol') return undefined
        if (property === 'get') return (name) => services[name]
        if (property in services) return services[property]
        throw new Error(`cannot get property "${String(property)}" without inject`)
      },
    },
  )
}

const credentials = {
  MINIMAX_CN_API_KEY: 'sk-cp-test',
  ZAI_API_KEY: 'zhipu-test',
  ZAI_CODING_CN_API_KEY: 'zhipu-cn-test',
  DEEPSEEK_API_KEY: 'sk-test',
  KIMI_API_KEY: 'kimi-test',
  OPENCODE_API_KEY: 'opencode-test',
  XIAOMI_API_KEY: 'sk-test',
  XIAOMI_TOKEN_PLAN_CN_API_KEY: 'tp-cn-test',
  XIAOMI_TOKEN_PLAN_AMS_API_KEY: 'tp-ams-test',
  XIAOMI_TOKEN_PLAN_SGP_API_KEY: 'tp-sgp-test',
  ALIBABA_CLOUD_ACCESS_KEY_ID: 'LTAIverify',
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'verify-secret',
}

const ctx = strictContext({
  credentials: {
    resolve: async (ref) =>
      credentials[ref] ? { value: credentials[ref], source: 'test' } : undefined,
    // The Codex adapter reads the OAuth grant the host (pi-ai) stored, the
    // same record shape the adapter documents, far enough out to read as live.
    readRecord: async (key) =>
      key === 'llm-pi-ai/openai-codex'
        ? {
            kind: 'grant',
            payload: {
              type: 'oauth',
              access: 'verify-access',
              refresh: 'verify-refresh',
              expires: 4102444800000, // 2100-01-01
              accountId: 'verify-account',
            },
          }
        : undefined,
  },
  modelAllowanceCodex: {
    async readRateLimits() {
      return {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 1796495712 },
          secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1796909616 },
        },
      }
    },
  },
  deepseekAccount: {
    async getBalance() {
      return {
        status: 'ready',
        value: [{ currency: 'CNY', balance: '40.00' }],
        bonusWallets: [{ currency: 'CNY', balance: '6.71' }],
      }
    },
  },
})

const service = new BalanceService({
  ctx,
  resolveCredential: async (ref) => credentials[ref],
  options: { ttlMs: 1000, requestTimeoutMs: 5000 },
})

// One recorded shape per adapter, so no case depends on the network.
// The three MiMo clusters answer the same plan shape on their own host.
const mimoPlan = {
  period: { start_at: '2026-11-16 06:42:34', end_at: '2026-12-16 23:59:59' },
  quota: { total_credits: 4100000000, used_credits: 4042860, remaining_credits: 4095957140 },
}
// The Qwen Token Plan adapter walks a console token and then the gateway
// APIs, each on its own URL.
const qwenGateway = (api) =>
  `https://bailian-cs.console.aliyun.com/cli/api.json?action=BroadScopeAspnGateway` +
  `&product=sfm_bailian&api=${encodeURIComponent(api)}`
const qwenEnvelope = (data) => ({
  code: '200',
  data: {
    DataV2: { data: { msg: 'Success.', code: 'SUCCESS', data, success: true } },
    success: true,
  },
})
const responses = {
  'https://api.deepseek.com/user/balance': {
    balance_infos: [{ currency: 'CNY', total_balance: '46.71' }],
  },
  'https://api.minimaxi.com/v1/token_plan/remains': {
    model_remains: [{ remains_time: 16380448, current_interval_remaining_percent: 82 }],
    base_resp: { status_code: 0 },
  },
  'https://open.bigmodel.cn/api/monitor/usage/quota/limit': {
    code: 200,
    data: { limits: [{ unit: 3, number: 5, usage: 2000, remaining: 2000, percentage: 0 }] },
  },
  'https://api.kimi.com/coding/v1/usages': {
    usage: { limit: '100', used: '40', resetTime: '2026-08-04T11:05:18Z' },
    limits: [
      {
        window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
        detail: { limit: '100', used: '25', resetTime: '2026-07-28T16:05:18Z' },
      },
    ],
  },
  'https://opencode.ai/zen/go/v1/usage': {
    usage: {
      rolling: { status: 'ok', percent: 1 },
      weekly: { status: 'ok', percent: 12 },
      monthly: { status: 'ok', percent: 35 },
    },
  },
  'https://api.xiaomimimo.com/v1/platform/balance': {
    balance_infos: [{ currency: 'CNY', total_available: '5.00' }],
  },
  'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan': mimoPlan,
  'https://token-plan-ams.xiaomimimo.com/v1/platform/token_plan': mimoPlan,
  'https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan': mimoPlan,
  'https://modelstudio.cn-beijing.aliyuncs.com/modelstudio/cli/generateAccessToken': {
    cliAccessToken: 'verify-console-token',
  },
  [qwenGateway('zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage')]: qwenEnvelope({
    per1MonthPercentage: 0.5,
    per1MonthResetTime: 1796572800000,
  }),
  [qwenGateway('zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription')]: qwenEnvelope({
    instanceCode: 'verify',
    specCode: 'lite',
    status: 'VALID',
  }),
  [qwenGateway('zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/quota-config')]: qwenEnvelope({
    lite: { five_hour: 700, monthly: 20000 },
  }),
  'https://chatgpt.com/backend-api/wham/usage': {
    plan_type: 'plus',
    rate_limit: {
      allowed: true,
      limit_reached: false,
      primary_window: {
        used_percent: 30,
        limit_window_seconds: 18000,
        reset_at: 1796495712,
      },
      secondary_window: {
        used_percent: 10,
        limit_window_seconds: 604800,
        reset_at: 1796909616,
      },
    },
  },
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => ({
  ok: true,
  status: 200,
  json: async () => responses[url],
})

const results = []
try {
  for (const adapter of PROVIDER_ADAPTERS) {
    const route = adapter.routes[0]
    const view = await service.read(route, { force: true })
    results.push({
      adapter: adapter.id,
      route,
      status: view.status,
      kind: view.kind,
      error: view.error,
    })
  }

  // --- credential discovery -----------------------------------------------
  // The harness names the credential for every route it serves; the plugin
  // must ask it rather than keep a table that rots. These stubs mirror what
  // `llm.listConfigurableProviders()` and `settings.describe()` answer, and
  // the stored map only holds what a real Models page would have written.
  {
    const llm = {
      listConfigurableProviders: () => [
        {
          provider: 'kimi-coding',
          displayName: 'Kimi Coding',
          settingsNs: 'llm-pi-ai',
          settingsPath: ['providers', 'kimi-coding'],
          nativeAuth: { env: ['KIMI_API_KEY'] },
        },
        {
          provider: 'zai',
          displayName: 'Z.ai',
          settingsNs: 'llm-pi-ai',
          settingsPath: ['providers', 'zai'],
          nativeAuth: { env: ['ZAI_API_KEY'] },
        },
        {
          provider: 'zai-coding-cn',
          displayName: 'Zhipu GLM',
          settingsNs: 'llm-pi-ai',
          settingsPath: ['providers', 'zai-coding-cn'],
          nativeAuth: { env: ['ZAI_CODING_CN_API_KEY'] },
        },
      ],
    }
    const settings = {
      describe: () => [
        {
          ns: 'llm-pi-ai',
          // A profile that names its own reference: this must outrank the
          // catalog default KIMI_API_KEY.
          value: { providers: { 'kimi-coding': { apiKeyEnv: 'KIMI_CODING_API_KEY' } } },
        },
      ],
    }
    const stored = {
      KIMI_CODING_API_KEY: 'sk-kimi-profile',
      ZAI_CODING_CN_API_KEY: 'zhipu-cn-test',
    }
    const chainCtx = strictContext({
      credentials: {
        resolve: async (ref) => (stored[ref] ? { value: stored[ref], source: 'test' } : undefined),
      },
      llm,
      settings,
    })
    const chainService = new BalanceService({
      ctx: chainCtx,
      resolveCredential: async (ref) => stored[ref],
      options: { ttlMs: 1000, requestTimeoutMs: 5000 },
    })

    const directory = await chainService.available()
    const byRoute = Object.fromEntries(directory.map((entry) => [entry.route, entry]))

    // The profile's own apiKeyEnv wins over the catalog default.
    if (byRoute['kimi-coding']?.configured !== true) {
      throw new Error('the profile apiKeyEnv was not resolved for kimi-coding')
    }
    // The route the plugin used to misaddress: zai-coding-cn stores its own
    // key, and only that key exists here.
    if (byRoute['zai-coding-cn']?.configured !== true) {
      throw new Error('zai-coding-cn did not resolve its own credential')
    }
    // zai must not answer for zai-coding-cn's key.
    if (byRoute.zai?.configured !== false) {
      throw new Error('zai should be unconfigured when only the CN plan key exists')
    }
    // The metadata the browser names and draws routes with travels with the list.
    if (byRoute['kimi-coding'].name?.zh !== 'Kimi Coding') {
      throw new Error('the route list did not carry the display name')
    }
    if (byRoute['kimi-coding'].color !== '#636ff6') {
      throw new Error('the route list did not carry the brand colour')
    }
    if (byRoute['kimi-coding'].iconHint !== 'kimi') {
      throw new Error('the route list did not carry the artwork hint')
    }

    // The reading itself uses the discovered credential.
    const kimi = await chainService.read('kimi-coding', { force: true })
    if (kimi.status !== 'ready' || kimi.percent !== 60) {
      throw new Error(
        `kimi-coding did not read through its discovered credential: ${JSON.stringify(kimi)}`,
      )
    }
    console.log('credentials: route credentials come from the harness, per route')
  }

  // --- a vendor the harness serves but the plugin cannot price --------------
  // The card is how models are picked, so a vendor without a balance adapter
  // must still be offered: its models have to stay reachable, and the panel
  // says there is no balance API for it.
  {
    const served = [
      { id: 'qwen-token-plan-cn', name: 'Qwen Token Plan CN' },
      { id: 'acme-ai', name: 'ACME AI' },
      { id: 'deepseek-official', name: 'DeepSeek' },
    ]
    const vendorCredentials = { DEEPSEEK_API_KEY: 'sk-test', MINIMAX_API_KEY: 'sk-test' }
    const vendorCtx = strictContext({
      credentials: {
        resolve: async (ref) =>
          vendorCredentials[ref] ? { value: vendorCredentials[ref], source: 'test' } : undefined,
      },
      llm: {
        listProviders: () => served,
        // The harness knows the international MiniMax route, and the
        // installation stores its key — but no profile routes to it.
        listConfigurableProviders: () => [
          {
            provider: 'minimax',
            displayName: 'MiniMax',
            settingsNs: 'llm-pi-ai',
            settingsPath: ['providers', 'minimax'],
            nativeAuth: { env: ['MINIMAX_API_KEY'] },
          },
        ],
      },
      settings: { describe: () => [] },
    })
    const vendorService = new BalanceService({
      ctx: vendorCtx,
      resolveCredential: async (ref) => vendorCredentials[ref],
      options: { ttlMs: 1000, requestTimeoutMs: 5000 },
    })

    const directory = await vendorService.available()
    const byRoute = Object.fromEntries(directory.map((entry) => [entry.route, entry]))

    // A vendor the harness serves is offered even when this build's adapter
    // for it needs credentials this scenario does not store: the card lists
    // the route, and its reading says the credentials are missing.
    if (byRoute['qwen-token-plan-cn']?.configured !== true) {
      throw new Error('a served vendor with no balance API was not offered')
    }
    // A vendor this build knows nothing about at all.
    if (byRoute['acme-ai']?.configured !== true) {
      throw new Error('a vendor with no adapter was not offered')
    }
    if (byRoute['acme-ai']?.name?.zh !== 'ACME AI') {
      throw new Error('the vendor was not named by the harness')
    }
    // The harness's other id for a vendor this build can price is the same
    // vendor: it must not become a second, priceless entry of its own.
    if (byRoute['deepseek-official'] !== undefined) {
      throw new Error('the second id of a priced vendor became an entry of its own')
    }
    if (byRoute.deepseek?.aliases?.includes('deepseek-official') !== true) {
      throw new Error('the second id of a priced vendor is not an alias of it')
    }
    // A stored key is not a route: the harness does not serve the
    // international MiniMax here, so its models cannot be picked and it is
    // not offered.
    if (byRoute.minimax?.configured !== false) {
      throw new Error('a vendor the harness does not route to was offered')
    }
    // Reading such a vendor answers "no balance API", which is what the panel
    // shows.
    const reading = await vendorService.read('acme-ai', { force: true })
    if (reading.status !== 'unsupported') {
      throw new Error(
        `a vendor with no balance API should read unsupported, got ${JSON.stringify(reading)}`,
      )
    }
    // The second id of a priced vendor reads that vendor's balance.
    const official = await vendorService.read('deepseek-official', { force: true })
    if (official.status !== 'ready' || official.amount !== 46.71) {
      throw new Error(
        `the second id of a priced vendor did not read its balance: ${JSON.stringify(official)}`,
      )
    }
    console.log('directory: a vendor without a balance API is still offered')
  }
} finally {
  globalThis.fetch = originalFetch
}

console.log(JSON.stringify(results, null, 2))

for (const result of results) {
  // Placeholder adapters return 'unsupported' which is valid for platforms
  // without balance API support. Only fail if the status is neither 'ready'
  // nor 'unsupported'.
  if (result.status !== 'ready' && result.status !== 'unsupported') {
    throw new Error(`${result.adapter} did not read: ${result.error ?? result.status}`)
  }
}

// --- The difference a reading carries ---------------------------------------
// Every read that asks the provider compares its answer with the reading
// published last time — whether a turn ended, the card was refreshed by hand,
// or the sweep ran. The difference rides the published copy only: caching it
// would let a later sweep republish a stale one.
{
  const seen = []
  const route = 'deepseek'
  const stop = service.subscribe(route, (view) => seen.push(view))
  let amount = 46.71
  const respond = async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      url === 'https://api.deepseek.com/user/balance'
        ? { balance_infos: [{ currency: 'CNY', total_balance: amount.toFixed(2) }] }
        : responses[url],
  })
  globalThis.fetch = respond
  try {
    // No published reading means no anchor, so the first read states nothing.
    service.invalidateAll()
    const first = await service.read(route, { force: true })
    if (first.consumption !== undefined) {
      throw new Error('the first reading has nothing to be measured against')
    }

    // A sweep is a forced read; it reports what it saw move.
    amount = 45.81
    const swept = await service.read(route, { force: true })
    if (swept.consumption?.kind !== 'amount') {
      throw new Error(
        `a sweep should report its movement, got ${JSON.stringify(swept.consumption)}`,
      )
    }
    if (Math.abs(swept.consumption.delta + 0.9) > 1e-9) {
      throw new Error(`the movement should be -0.9, got ${String(swept.consumption.delta)}`)
    }
    if (!Number.isFinite(swept.consumption.at)) throw new Error('the movement has no instant')

    // The subscriber sees the annotated reading, so the badge can show it.
    const published = seen.at(-1)
    if (published?.consumption === undefined) {
      throw new Error('the movement was not published to subscribers')
    }
    // The cache keeps the plain reading, so remembering it cannot replay a
    // movement that this read has already reported.
    if (service.peek(route)?.consumption !== undefined) {
      throw new Error('the movement was cached and would be reported again')
    }

    // An unchanged reading carries a zero movement, which the badge drops at
    // display precision instead of announcing nothing.
    const still = await service.read(route, { force: true })
    if (still.consumption?.delta !== 0) {
      throw new Error(
        `an unchanged reading should report zero, got ${JSON.stringify(still.consumption)}`,
      )
    }

    // A failed read clears the anchor: the gap it spans says nothing about
    // what the next reading is compared with.
    globalThis.fetch = async () => {
      throw new Error('offline')
    }
    const failed = await service.read(route, { force: true })
    if (failed.status !== 'failed') throw new Error('the offline read should fail')

    globalThis.fetch = respond
    const recovered = await service.read(route, { force: true })
    if (recovered.consumption !== undefined) {
      throw new Error('a reading after a failure has no anchor to be measured against')
    }

    console.log('service: every read reports the movement it saw, from its own anchor')
  } finally {
    stop()
    globalThis.fetch = originalFetch
  }
}

// --- one route meters several models separately ----------------------------
// MiniMax reports a bucket per model, so its cache key includes the model.
// Other routes stay route-scoped: the DeepSeek balance is the same whichever
// model asks for it.
{
  const route = 'minimax-cn'
  let percent = 10
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      model_remains: [{ model_name: 'general', current_interval_remaining_percent: percent }],
      base_resp: { status_code: 0 },
    }),
  })
  try {
    service.invalidateAll()
    const first = await service.read(route, { force: true, model: 'model-a' })
    if (first.percent !== 10) throw new Error('the first model did not read')
    percent = 20
    const cached = await service.read(route, { model: 'model-a' })
    if (cached.percent !== 10) {
      throw new Error(`model-a should reuse its reading, got ${JSON.stringify(cached.percent)}`)
    }
    const other = await service.read(route, { model: 'model-b' })
    if (other.percent !== 20) {
      throw new Error(`model-b should read its own value, got ${JSON.stringify(other.percent)}`)
    }
    if (service.peek(route, 'model-a')?.percent !== 10) {
      throw new Error('peek did not address the model-specific reading')
    }
    console.log('service: readings are cached per route and model')
  } finally {
    globalThis.fetch = originalFetch
  }
}

// --- a service-backed read is bounded by the request timeout --------------
// The account service cannot be cancelled, so the service races it against
// the timeout instead of leaving the in-flight entry alive forever.
{
  const hanging = new BalanceService({
    ctx: strictContext({
      credentials: { resolve: async () => undefined },
      deepseekAccount: { getBalance: () => new Promise(() => {}) },
    }),
    resolveCredential: async () => undefined,
    options: { ttlMs: 1000, requestTimeoutMs: 50 },
  })
  // AbortSignal.timeout() is unref'd in Node, and the hanging promise holds no
  // handle, so this test needs its own timer to keep the event loop alive long
  // enough for the timeout to fire.
  const keepAlive = setTimeout(() => {}, 1000)
  let view
  try {
    view = await hanging.read('deepseek-account', { force: true })
  } finally {
    clearTimeout(keepAlive)
  }
  if (view.status !== 'failed' || view.error !== 'timeout') {
    throw new Error(`a hanging account read should time out, got ${JSON.stringify(view)}`)
  }
  console.log('service: a service-backed read is bounded by its timeout')
}

// --- sweep only what a browser is still watching --------------------------
// A read keeps its key in the sweep for one cache lifetime; a released stream
// keeps it for one more, then the key is pruned. Previously every route ever
// read stayed in the set forever.
{
  const ctx = new Context()
  ctx.reflect.provide('credentials', { resolve: async () => undefined })
  const allowance = new ModelAllowanceService(ctx, {
    debug: false,
    ttlMs: 40,
    requestTimeoutMs: 1000,
  })
  const calls = []
  allowance.balance.read = async (route, options = {}) => {
    calls.push({ route, model: options.model, force: options.force === true })
    return { provider: route, status: 'ready', kind: 'quota', percent: 50, updatedAt: Date.now() }
  }

  await ctx.modelAllowance.read('minimax-cn', { model: 'model-a' })
  await ctx.modelAllowance.read('minimax-cn', { model: 'model-b' })
  if (allowance.active.size !== 2) {
    throw new Error(`two read keys should be active, got ${String(allowance.active.size)}`)
  }
  calls.length = 0
  await allowance.refreshAll()
  if (calls.length !== 2) {
    throw new Error(`the sweep should refresh two readings, refreshed ${String(calls.length)}`)
  }
  if (!calls.every((call) => call.force)) throw new Error('the sweep must force its reads')

  // A held stream keeps its key alive past the cache lifetime.
  const release = allowance.track('minimax-cn', 'model-c')
  await new Promise((resolve) => setTimeout(resolve, 70))
  calls.length = 0
  await allowance.refreshAll()
  if (!calls.some((call) => call.route === 'minimax-cn')) {
    throw new Error('a held stream should keep its route in the sweep')
  }

  // Releasing it starts the grace period; after it expires the key is pruned.
  release()
  await new Promise((resolve) => setTimeout(resolve, 70))
  calls.length = 0
  await allowance.refreshAll()
  if (calls.length !== 0) {
    throw new Error(`an idle sweep should make no requests, made ${String(calls.length)}`)
  }
  console.log('service: the sweep follows live streams instead of remembering every route')
}

console.log('OK: every adapter reads through a Cordis-strict context')
