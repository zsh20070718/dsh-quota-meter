/**
 * Host half of the daily quota meter.
 *
 * Reads the spending budget that the LiteLLM relay sets on the API key serving this
 * profile, serves it to the Client half as a same-origin JSON resource, and registers
 * the `quota_status` tool so the agent answers quota questions without the UI.
 *
 * The credential never leaves the Host: the Client half only ever sees the derived
 * amounts, never the key or the upstream URL.
 */

const DEFAULTS = {
  baseURL: 'http://localhost:4000/',
  credentialRef: 'RELAY_API_KEY',
  refreshMs: 5000,
  cacheMs: 4000,
  timeoutMs: 8000,
  routePath: '/dsh-quota/status',
}

export const name = 'quota-meter'
export const inject = ['webServer', 'credentials', 'tools']

/**
 * Register the quota resource and the quota tool.
 * @param ctx - registrant context carrying the web server, credentials, and tools.
 * @param config - optional row config overriding `DEFAULTS`.
 */
export function apply(ctx, config) {
  const settings = resolveSettings(config)

  let cachedAt = 0
  let cachedPayload = null
  let inflight = null
  /** Client-half self-reports, so the Host can tell "not rendering" from "not visible". */
  const probes = []

  /** @param code @param reason @returns a failed snapshot. */
  function failure(code, reason) {
    return { status: 'failed', code, reason, fetchedAt: new Date().toISOString() }
  }

  /**
   * Read the current budget, reusing a short cache and collapsing concurrent reads.
   * Failures are cached like successes so a down relay is queried once per interval.
   * @returns the snapshot.
   */
  function readQuota() {
    const now = Date.now()
    if (cachedPayload !== null && now - cachedAt < settings.cacheMs) return Promise.resolve(cachedPayload)
    if (inflight !== null) return inflight
    inflight = queryQuota()
      .then((payload) => {
        cachedPayload = payload
        cachedAt = Date.now()
        return payload
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }

  /** @returns a fresh snapshot read from the relay. */
  async function queryQuota() {
    let resolved
    try {
      resolved = await ctx.credentials.resolve(settings.credentialRef)
    } catch (error) {
      return failure('credential-error', describeError(error))
    }
    if (resolved === undefined || typeof resolved.value !== 'string' || resolved.value.length === 0) {
      return failure('unconfigured', `credential ${settings.credentialRef} is not configured`)
    }

    let response
    try {
      response = await fetch(endpoint(settings.baseURL, 'key/info'), {
        headers: { authorization: `Bearer ${resolved.value}`, accept: 'application/json' },
        signal: AbortSignal.timeout(settings.timeoutMs),
      })
    } catch (error) {
      return failure('network', describeError(error))
    }
    if (!response.ok) return failure(`http-${response.status}`, `the relay answered HTTP ${response.status}`)

    let body
    try {
      body = await response.json()
    } catch {
      return failure('bad-json', 'the relay returned a body that is not JSON')
    }

    const info = pickKeyInfo(body)
    if (info === undefined) return failure('unexpected', 'the relay response carries no key info')
    return snapshot(info, settings.refreshMs)
  }

  /**
   * Remember one Client-half self-report carried as query parameters.
   * A malformed probe must never break the status read.
   * @param request - the incoming request.
   */
  function recordProbe(request) {
    try {
      const url = new URL(request.url, 'http://127.0.0.1')
      const probe = url.searchParams.get('probe')
      if (probe === null) return
      probes.push({
        at: new Date().toISOString(),
        probe: probe.slice(0, 40),
        message: (url.searchParams.get('message') ?? '').slice(0, 300),
      })
      if (probes.length > 40) probes.shift()
    } catch {
      /* corrupted report: ignore it */
    }
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: settings.routePath,
      resource: async (request) => {
        recordProbe(request)
        const payload = await readQuota()
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        })
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-quota/diag',
      resource: async () =>
        new Response(
          JSON.stringify({
            probes,
            routePath: settings.routePath,
            credentialRef: settings.credentialRef,
            baseURL: settings.baseURL,
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          },
        ),
    }),
  )

  ctx.effect(() =>
    ctx.tools.register({
      name: 'quota_status',
      description:
        "Report the daily spending budget of the API relay that serves this session: the amount spent in the current budget window, the daily cap, the remaining amount and percent, and when the budget resets. Use it when the user asks how much quota or budget is left.",
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['status', 'summary', 'spent', 'limit', 'remaining', 'percentRemaining', 'resetsAt'],
          properties: {
            status: { type: 'string', description: "`ok` when a budget was read, `unavailable` when the relay or credential failed." },
            summary: { type: 'string', description: 'One-line human-readable report.' },
            spent: { type: 'string', description: 'Amount spent in the current budget window, or an empty string.' },
            limit: { type: 'string', description: 'Daily cap, or an empty string when the key has none.' },
            remaining: { type: 'string', description: 'Amount left in the current window, or an empty string.' },
            percentRemaining: { type: 'string', description: 'Share of the cap that is left, such as `99.7%`, or an empty string.' },
            resetsAt: { type: 'string', description: 'Local time of the next budget reset, or an empty string.' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.summary }],
      },
      async execute() {
        return toolValue(await readQuota())
      },
    }),
  )
}

/**
 * Merge row config over the defaults, rejecting unusable values.
 * @param config - the row's config, possibly absent.
 * @returns the effective settings.
 */
function resolveSettings(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const routePath = typeof raw.routePath === 'string' && raw.routePath.startsWith('/') ? raw.routePath : DEFAULTS.routePath
  return {
    baseURL: typeof raw.baseURL === 'string' && raw.baseURL.length > 0 ? raw.baseURL : DEFAULTS.baseURL,
    credentialRef:
      typeof raw.credentialRef === 'string' && raw.credentialRef.length > 0 ? raw.credentialRef : DEFAULTS.credentialRef,
    refreshMs: positiveNumber(raw.refreshMs) ?? DEFAULTS.refreshMs,
    cacheMs: positiveNumber(raw.cacheMs) ?? DEFAULTS.cacheMs,
    timeoutMs: positiveNumber(raw.timeoutMs) ?? DEFAULTS.timeoutMs,
    routePath,
  }
}

/**
 * Locate the per-key info object in a relay response, tolerating both the wrapped
 * `{ info }` shape and a bare info body.
 * @param body - the parsed response.
 * @returns the info object, or undefined.
 */
function pickKeyInfo(body) {
  if (body === null || typeof body !== 'object') return undefined
  const wrapped = body.info
  if (wrapped !== null && typeof wrapped === 'object') return wrapped
  if ('spend' in body || 'max_budget' in body) return body
  return undefined
}

/**
 * Build a snapshot from one key-info object.
 * @param info - the relay's key info.
 * @param refreshMs - the polling interval the Client half should use.
 * @returns the snapshot.
 */
function snapshot(info, refreshMs) {
  const spend = finiteNumber(info.spend) ?? 0
  const maxBudget = finiteNumber(info.max_budget)
  const remaining = maxBudget === null ? null : Math.max(0, maxBudget - spend)
  const ratioRemaining = maxBudget === null || maxBudget <= 0 ? null : Math.min(1, remaining / maxBudget)
  return {
    status: 'ok',
    spend,
    maxBudget,
    remaining,
    ratioRemaining,
    refreshMs,
    budgetDuration: typeof info.budget_duration === 'string' ? info.budget_duration : null,
    resetAt: typeof info.budget_reset_at === 'string' ? info.budget_reset_at : null,
    fetchedAt: new Date().toISOString(),
  }
}

/**
 * Project a snapshot onto the tool's all-strings output schema.
 * @param payload - the snapshot.
 * @returns the tool value.
 */
function toolValue(payload) {
  if (payload.status !== 'ok') {
    return {
      status: 'unavailable',
      summary: `Quota is unavailable: ${payload.reason}`,
      spent: '',
      limit: '',
      remaining: '',
      percentRemaining: '',
      resetsAt: '',
    }
  }
  const spend = money(payload.spend)
  const resetsAt = payload.resetAt === null ? '' : localTime(payload.resetAt)
  if (payload.maxBudget === null) {
    return {
      status: 'ok',
      summary: `The key has no daily cap; ${spend} has been spent in the current budget window.`,
      spent: spend,
      limit: '',
      remaining: '',
      percentRemaining: '',
      resetsAt,
    }
  }
  const percent = `${((payload.ratioRemaining ?? 0) * 100).toFixed(1)}%`
  const limit = money(payload.maxBudget)
  const remaining = money(payload.remaining ?? 0)
  const reset = resetsAt === '' ? '' : ` Resets at ${resetsAt}.`
  return {
    status: 'ok',
    summary: `Remaining ${percent} of the daily cap (${remaining} of ${limit} left; ${spend} spent).${reset}`,
    spent: spend,
    limit,
    remaining,
    percentRemaining: percent,
    resetsAt,
  }
}

/**
 * Join a relay base URL and a path, tolerating a missing trailing slash.
 * @param baseURL - the relay base URL.
 * @param path - the relative path.
 * @returns the absolute URL.
 */
function endpoint(baseURL, path) {
  const base = baseURL.endsWith('/') ? baseURL : `${baseURL}/`
  return new URL(path, base).toString()
}

/** @param value @returns the value when finite, else null. */
function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** @param value @returns the value when it is a positive finite number, else undefined. */
function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** @param value @returns US-dollar text for a number. */
function money(value) {
  return `$${(typeof value === 'number' ? value : 0).toFixed(2)}`
}

/**
 * Format an ISO instant in the host's local time.
 * @param iso - the ISO instant.
 * @returns local date and time text.
 */
function localTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
  } catch {
    return date.toLocaleString()
  }
}

/** @param error @returns a short description of a thrown value. */
function describeError(error) {
  if (error instanceof Error) return error.name === 'TimeoutError' ? 'the relay did not answer in time' : error.message
  return String(error)
}
