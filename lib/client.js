// 蓝月翻译 · 会话头部面板（低 / 中 / 高）
// 走插件自己的回环路由 /api/blue-moon-translator/config，不依赖设置命名空间。
// 手机端（dsh-go）头部空间窄：只渲染一个胶囊，点一下循环切换，不再铺三个按钮。
window.__ModuleLoader__.load({
  id: 'dsh-blue-moon-translator',
  factory(require) {
    const React = require('react')
    const SLOT = 'conversation.session.header.utilities'
    const ROUTE = '/api/blue-moon-translator/config'
    const ORDER = ['brief', 'standard', 'verbose']
    const LABEL = { brief: '低', standard: '中', verbose: '高' }
    const HINT = {
      brief: '低：开工、关键变化和交付时简短说明',
      standard: '中：开工说明，按阶段更新发现和下一步',
      verbose: '高：多步工作更频繁地说明发现和依据',
    }

    function Panel() {
      const [state, setState] = React.useState({ status: 'loading', level: null, note: '', busy: false })

      const read = React.useCallback(async () => {
        try {
          const response = await fetch(ROUTE, { headers: { accept: 'application/json' } })
          if (!response.ok) { setState({ status: 'error', level: null, note: `读取失败 HTTP ${response.status}`, busy: false }); return }
          const body = await response.json()
          setState({ status: 'ready', level: body.intensity || null, note: '', busy: false })
        } catch (error) {
          setState({ status: 'error', level: null, note: String((error && error.message) || error), busy: false })
        }
      }, [])

      React.useEffect(() => {
        void read()
        const timer = setInterval(() => { setState((s) => { if (s.status !== 'ready') void read(); return s }) }, 4000)
        return () => clearInterval(timer)
      }, [read])

      const choose = async (value) => {
        if (state.busy || state.status !== 'ready' || state.level === value) return
        setState((s) => ({ ...s, busy: true, level: value }))
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ intensity: value }),
          })
          const body = response.ok ? await response.json() : null
          if (body && body.ok) setState({ status: 'ready', level: body.intensity, note: '', busy: false })
          else { setState((s) => ({ ...s, busy: false, note: `写入失败 HTTP ${response.status}` })); void read() }
        } catch (error) {
          setState((s) => ({ ...s, busy: false, note: String((error && error.message) || error) }))
          void read()
        }
      }

      const ready = state.status === 'ready'
      const level = ready && ORDER.includes(state.level) ? state.level : null
      const next = level ? ORDER[(ORDER.indexOf(level) + 1) % ORDER.length] : 'standard'
      const text = !ready ? '播报?' : level ? `播报·${LABEL[level]}` : '播报关'
      const title = ready
        ? `播报详细度（全局，立即生效）：当前${level ? LABEL[level] + '（' + HINT[level] + '）' : '关闭'}，点一下切换到${LABEL[next]}${state.note ? ' · ' + state.note : ''}`
        : `播报详细度未就绪：${state.note || state.status}`

      return React.createElement('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': Boolean(level),
        'aria-label': title,
        title,
        disabled: state.busy,
        onClick: (event) => {
          event.stopPropagation()
          if (!ready) void read()
          else void choose(next)
        },
        style: {
          all: 'unset', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          padding: '1px 8px', borderRadius: 999, fontSize: 12, lineHeight: '18px',
          whiteSpace: 'nowrap', userSelect: 'none',
          color: level ? 'var(--dsw-alias-text-primary, inherit)' : 'var(--dsw-alias-text-secondary, inherit)',
          border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,0.25))',
          background: level ? 'var(--dsw-alias-bg-selected, rgba(127,127,127,0.18))' : 'transparent',
          opacity: ready ? 1 : 0.6,
          cursor: ready ? 'pointer' : 'pointer',
        },
      }, text)
    }

    const apply = (ctx) => {
      try {
        return ctx.slots.inject(SLOT, () =>
          ctx.slots.register({ name: SLOT, id: 'blue-moon-level', order: 30, label: () => '播报详细度' }, Panel))
      } catch (error) {
        console.warn('[蓝月翻译] 头部面板未挂载', error?.message || error)
        return undefined
      }
    }

    return { inject: ['slots'], apply }
  },
})
