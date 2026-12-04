/**
 * Client half of the daily quota meter: one thin bar below the composer showing how much
 * of the relay's daily budget is left as a percentage and an amount.
 *
 * It reads the Host half's same-origin `/dsh-quota/status` resource, so the API key never
 * enters the browser. Every stage reports itself back through that resource so the Host can
 * distinguish "did not render" from "rendered but not visible".
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-quota-meter',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'quotaMeter'
    const DEFAULT_REFRESH_MS = 5000
    const STATUS_PATH = '/dsh-quota/status'

    const DICTS = {
      en: {
        loading: 'Reading quota…',
        unavailable: 'Quota unavailable',
        unconfigured: 'Quota key not configured',
        noCap: 'no daily cap',
        title: '{spent} spent of {limit} · resets {time}',
      },
      zh: {
        loading: '正在读取额度…',
        unavailable: '额度不可用',
        unconfigured: '未配置额度密钥',
        noCap: '无每日上限',
        title: '已用 {spent} / {limit} · {time} 重置',
      },
    }

    const FALLBACK = DICTS.en

    const TONE = {
      brand: 'var(--dsw-alias-brand-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
    }

    /**
     * Report one diagnostic stage to the Host. Never throws, never blocks rendering.
     * @param probe - the stage name.
     * @param message - optional detail.
     */
    function report(probe, message) {
      try {
        const query = `probe=${encodeURIComponent(probe)}&message=${encodeURIComponent(message ?? '')}`
        fetch(`${STATUS_PATH}?${query}`, { cache: 'no-store' }).catch(() => {})
      } catch {
        /* diagnostics must never break the bar */
      }
    }

    /**
     * Poll the Host resource. The Host reports the interval it wants, so one config value
     * drives both halves; a hidden page stops fetching and one visibility change catches up.
     * @returns the load phase and the last payload.
     */
    function useQuota() {
      const [state, setState] = React.useState({ phase: 'loading', payload: null })
      React.useEffect(() => {
        let active = true
        let timer
        let busy = false
        let delay = DEFAULT_REFRESH_MS

        function schedule() {
          if (!active) return
          if (timer !== undefined) clearTimeout(timer)
          timer = setTimeout(run, delay)
        }

        async function run() {
          if (!active || busy) return
          if (document.hidden) {
            schedule()
            return
          }
          busy = true
          try {
            const response = await fetch(STATUS_PATH, { cache: 'no-store', headers: { accept: 'application/json' } })
            const payload = await response.json()
            if (active) {
              setState({ phase: 'ready', payload })
              if (typeof payload.refreshMs === 'number' && payload.refreshMs >= 1000) delay = payload.refreshMs
            }
          } catch (error) {
            if (active) setState({ phase: 'failed', payload: null })
            delay = Math.max(DEFAULT_REFRESH_MS, 15000)
            report('fetch-failed', error instanceof Error ? error.message : String(error))
          } finally {
            busy = false
          }
          schedule()
        }

        function onVisibilityChange() {
          if (document.hidden) return
          delay = DEFAULT_REFRESH_MS
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          run()
        }

        document.addEventListener('visibilitychange', onVisibilityChange)
        run()

        return () => {
          active = false
          if (timer !== undefined) clearTimeout(timer)
          document.removeEventListener('visibilitychange', onVisibilityChange)
        }
      }, [])
      return state
    }

    /**
     * Re-render when the locale dictionary or active locale changes.
     * @param locale - the Client locale service.
     */
    function useLocaleRevision(locale) {
      const [, bump] = React.useReducer((count) => count + 1, 0)
      React.useEffect(() => {
        if (locale === undefined) return undefined
        return locale.subscribe(() => bump())
      }, [locale])
    }

    /** @param ratio @returns a one-decimal percentage, or `100` when effectively full. */
    function percentText(ratio) {
      const percent = (typeof ratio === 'number' ? ratio : 0) * 100
      return percent >= 99.95 ? '100' : percent.toFixed(1)
    }

    /** @param value @returns US-dollar text. */
    function moneyText(value) {
      return typeof value === 'number' ? `$${value.toFixed(2)}` : '$—'
    }

    /** @param iso @returns local clock time. */
    function clockText(iso) {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return String(iso)
      try {
        return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      } catch {
        return date.toLocaleTimeString()
      }
    }

    /**
     * Fill a localized template with already-formatted values.
     * @param template - text carrying `{name}` placeholders.
     * @param values - placeholder replacements.
     * @returns the filled text.
     */
    function fill(template, values) {
      const source = typeof template === 'string' ? template : ''
      return source.replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const locale = ctx.locale
        const t = locale.bind(NS)

        /**
         * Translate one key, falling back to English text and then to the key itself.
         * @param key - dictionary key.
         * @returns the display text.
         */
        function text(key) {
          try {
            const value = t(key)
            if (typeof value === 'string' && value.length > 0) return value
          } catch {
            /* fall through */
          }
          return FALLBACK[key] ?? key
        }

        ctx.effect(() => locale.register(NS, 'en', DICTS.en))
        ctx.effect(() => locale.register(NS, 'zh', DICTS.zh))
        ctx.effect(() => locale.register(NS, 'zh-CN', DICTS.zh))

        let activeLocale = ''
        try {
          activeLocale = String(locale.getSnapshot().active)
        } catch {
          /* reporting only */
        }
        report('client-apply', `locale=${activeLocale}`)

        /**
         * Render the bar; a render failure reports itself and shows a readable fallback
         * instead of blanking the slot entry.
         * @returns the bar element.
         */
        function QuotaBar() {
          try {
            return renderBar()
          } catch (error) {
            report('render-error', error instanceof Error ? error.message : String(error))
            return h(
              'div',
              { style: { fontSize: '11px', lineHeight: '16px', padding: '2px 0', color: 'var(--dsw-alias-state-error-primary)' } },
              'quota meter: render error',
            )
          }
        }

        /** @returns the bar element. */
        function renderBar() {
          const state = useQuota()
          useLocaleRevision(locale)

          React.useEffect(() => {
            report('mount')
          }, [])

          const payload = state.payload
          const ready = state.phase === 'ready' && payload !== null && payload.status === 'ok'
          const hasCap = ready && typeof payload.maxBudget === 'number' && payload.maxBudget > 0

          let label
          let used = 0
          let tone = 'brand'
          let tooltip

          if (hasCap) {
            used = Math.min(1, Math.max(0, payload.spend / payload.maxBudget))
            tone = used >= 0.95 ? 'error' : used >= 0.8 ? 'warn' : 'brand'
            label = `${percentText(used)}% · ${moneyText(payload.spend)}`
            tooltip = fill(text('title'), {
              spent: moneyText(payload.spend),
              limit: moneyText(payload.maxBudget),
              time: payload.resetAt === null ? '—' : clockText(payload.resetAt),
            })
          } else if (ready) {
            label = `${moneyText(payload.spend)} · ${text('noCap')}`
          } else if (state.phase === 'loading') {
            label = text('loading')
          } else if (state.phase === 'ready' && payload !== null && payload.code === 'unconfigured') {
            label = text('unconfigured')
          } else {
            label = text('unavailable')
          }

          return h(
            'div',
            {
              role: 'status',
              title: tooltip,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                flex: '0 0 auto',
                minHeight: '18px',
                padding: '2px 0',
                fontSize: '11px',
                lineHeight: '14px',
                color: 'var(--dsw-alias-label-secondary)',
                userSelect: 'none',
              },
            },
            h(
              'div',
              {
                style: {
                  flex: '0 0 auto',
                  width: '44px',
                  height: '3px',
                  borderRadius: '2px',
                  background: 'var(--dsw-alias-border-l1)',
                  overflow: 'hidden',
                },
              },
              h('div', {
                style: {
                  width: `${(used * 100).toFixed(2)}%`,
                  height: '100%',
                  borderRadius: '2px',
                  background: TONE[tone],
                  transition: 'width 240ms ease',
                },
              }),
            ),
            h(
              'span',
              { style: { flex: '0 0 auto', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } },
              label,
            ),
          )
        }

        ctx.effect(() =>
          ctx.slots.inject('conversation.composer.dock', () =>
            ctx.slots.register(
              { name: 'conversation.composer.dock', id: 'quota-meter', order: 20 },
              QuotaBar,
            ),
          ),
        )
      },
    }
  },
})
