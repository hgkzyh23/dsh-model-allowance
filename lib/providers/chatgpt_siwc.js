import { CodexQuotaError, readLocalCodexRateLimits } from '../codex-quota.js'
import { asObject, bindingWindow, defineAdapter, KIND_QUOTA, parseAmount } from './shared.js'

const CONSOLE = 'https://chatgpt.com/settings/usage'

/** @returns {{unit: 'hour'|'day'|'week'|'month'|'unknown', count?: number}} */
function windowShape(minutes) {
  if (minutes === undefined || minutes <= 0) return { unit: 'unknown' }
  const hours = minutes / 60
  if (hours < 24) return { unit: 'hour', count: Math.round(hours) }
  const days = hours / 24
  if (days >= 7 && days < 28 && Number.isInteger(days / 7)) {
    return { unit: 'week', count: days / 7 }
  }
  if (days < 28) return { unit: 'day', count: Math.round(days) }
  return { unit: 'month', count: Math.round(days / 30) }
}

/** @returns {import('./shared.js').BalanceWindow | undefined} */
function projectWindow(raw, id) {
  const node = asObject(raw)
  const used = parseAmount(node.usedPercent)
  const duration = parseAmount(node.windowDurationMins)
  if (used === undefined || used < 0 || used > 100 || duration === undefined || duration <= 0) {
    return undefined
  }
  const shape = windowShape(duration)
  const resetAtSeconds = parseAmount(node.resetsAt)
  const resetAt =
    resetAtSeconds !== undefined && resetAtSeconds > 0 ? resetAtSeconds * 1000 : undefined
  return {
    id,
    unit: shape.unit,
    ...(shape.count === undefined ? {} : { count: shape.count }),
    remainingPercent: Math.round((100 - used) * 100) / 100,
    ...(resetAt === undefined ? {} : { resetAt }),
  }
}

function selectBucket(limits, model) {
  const root = asObject(limits)
  const byId = asObject(root.rateLimitsByLimitId)
  let entries = Object.entries(byId)
  if (entries.length === 0) {
    const single = asObject(root.rateLimits)
    if (Object.keys(single).length > 0) {
      const id = typeof single.limitId === 'string' && single.limitId ? single.limitId : 'codex'
      entries = [[id, single]]
    }
  }
  const modelBucket = model
    ? entries.find(([id, value]) => id === model || asObject(value).normalModelSlug === model)
    : undefined
  const shared = entries.find(([id]) => id === 'codex')
  const only =
    entries.length === 1 && !asObject(entries[0][1]).normalModelSlug ? entries[0] : undefined
  return asObject((modelBucket ?? shared ?? only)?.[1])
}

/** @returns {import('../providers.js').BalanceView} */
function projectQuota(route, limits, model) {
  const bucket = selectBucket(limits, model)
  const windows = [
    projectWindow(bucket.primary, 'session'),
    projectWindow(bucket.secondary, 'weekly'),
  ].filter((window) => window !== undefined)
  if (windows.length === 0) {
    return {
      provider: route,
      status: 'failed',
      kind: KIND_QUOTA,
      error: 'Codex returned no usable quota window for this model',
    }
  }
  const binding = bindingWindow(windows)
  return {
    provider: route,
    status: 'ready',
    kind: KIND_QUOTA,
    ...(binding?.remainingPercent === undefined ? {} : { percent: binding.remainingPercent }),
    ...(binding?.resetAt === undefined ? {} : { resetsAt: binding.resetAt }),
    windows,
    consoleUrl: CONSOLE,
  }
}

/** @param {import('../providers.js').AdapterEnv} env @returns {Promise<import('../providers.js').BalanceView>} */
async function readChatGptSiwc({ route, ctx, signal, model }) {
  const override = typeof ctx?.get === 'function' ? ctx.get('modelAllowanceCodex') : undefined
  const reader =
    typeof override?.readRateLimits === 'function'
      ? override.readRateLimits
      : readLocalCodexRateLimits
  try {
    const limits = await reader({ signal })
    return projectQuota(route, limits, model)
  } catch (error) {
    const unconfigured = error instanceof CodexQuotaError && error.code === 'unconfigured'
    return {
      provider: route,
      status: unconfigured ? 'unconfigured' : 'failed',
      kind: KIND_QUOTA,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

const RECORDED_HEALTHY = {
  rateLimitsByLimitId: {
    codex: {
      limitId: 'codex',
      planType: 'plus',
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1796495712 },
      secondary: { usedPercent: 78, windowDurationMins: 10080, resetsAt: 1796909616 },
    },
  },
}

function recordedService(value) {
  return { modelAllowanceCodex: { readRateLimits: async () => value } }
}

export const chatgptSiwcAdapters = [
  defineAdapter({
    id: 'chatgpt-siwc',
    routes: ['chatgpt-siwc'],
    kind: KIND_QUOTA,
    modelScoped: true,
    consoleUrl: CONSOLE,
    display: {
      name: { zh: 'ChatGPT', en: 'ChatGPT' },
      mark: { icon: 'openai', color: '#10A37F' },
    },
    readWithEnv: readChatGptSiwc,
    fixtures: [
      {
        name: 'the shared Codex plan reports both windows without an inference call',
        model: 'gpt-6.2-sol',
        services: recordedService(RECORDED_HEALTHY),
        expect: {
          status: 'ready',
          kind: KIND_QUOTA,
          percent: 0,
          resetsAt: 1796495712000,
          windows: [
            { id: 'session', unit: 'hour', count: 5, remainingPercent: 0, resetAt: 1796495712000 },
            { id: 'weekly', unit: 'week', count: 1, remainingPercent: 22, resetAt: 1796909616000 },
          ],
        },
      },
      {
        name: 'a model-specific bucket wins over the shared plan',
        model: 'gpt-6.2-sol',
        services: recordedService({
          rateLimitsByLimitId: {
            codex: {
              primary: { usedPercent: 100, windowDurationMins: 300 },
            },
            sol: {
              normalModelSlug: 'gpt-6.2-sol',
              primary: { usedPercent: 30, windowDurationMins: 300 },
              secondary: { usedPercent: 10, windowDurationMins: 10080 },
            },
          },
        }),
        expect: {
          status: 'ready',
          percent: 70,
          windows: [{ remainingPercent: 70 }, { remainingPercent: 90 }],
        },
      },
      {
        name: 'a single seven-day primary window reads as one week',
        services: recordedService({
          rateLimits: {
            primary: { usedPercent: 60, windowDurationMins: 10080 },
          },
        }),
        expect: {
          status: 'ready',
          percent: 40,
          windows: [{ id: 'session', unit: 'week', count: 1, remainingPercent: 40 }],
        },
        absent: ['windows[1]'],
      },
      {
        name: 'missing Codex login is unconfigured rather than a provider failure',
        services: {
          modelAllowanceCodex: {
            readRateLimits: async () => {
              throw new CodexQuotaError('unconfigured', 'Official Codex login not found')
            },
          },
        },
        expect: {
          status: 'unconfigured',
          kind: KIND_QUOTA,
          error: 'Official Codex login not found',
        },
      },
      {
        name: 'a changed response shape fails without inventing a reading',
        services: recordedService({ rateLimits: { planType: 'plus' } }),
        expect: { status: 'failed', kind: KIND_QUOTA },
      },
    ],
  }),
]
