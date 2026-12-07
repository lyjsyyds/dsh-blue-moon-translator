// 蓝月翻译 · 会话头部面板（低 / 中 / 高）
// 走插件自己的回环路由 /api/blue-moon-translator/config，不依赖设置命名空间。
window.__ModuleLoader__.load({
  id: 'dsh-blue-moon-translator',
  factory(require) {
    const React = require('react')
    const SLOT = 'conversation.session.header.utilities'
    const ROUTE = '/api/blue-moon-translator/config'
    const LEVELS = [
      { value: 'brief', label: '低', hint: '开工、关键变化和交付时简短说明' },
      { value: 'standard', label: '中', hint: '开工说明，按阶段更新发现和下一步' },
      { value: 'verbose', label: '高', hint: '多步工作更频繁地说明发现和依据' },
    ]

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
      const title = ready
        ? `播报详细度（全局，立即生效）：点一下切换${state.note ? ' · ' + state.note : ''}`
        : `播报详细度未就绪：${state.note || state.status}`

      return React.createElement(
        'div',
        { title, role: 'group', 'aria-label': '播报详细度', onClick: ready ? undefined : () => void read(),
          style: { display: 'inline-flex', alignItems: 'center', gap: 2, padding: '1px 3px', borderRadius: 6, fontSize: 12,
            lineHeight: '18px', color: 'var(--dsw-alias-text-secondary, inherit)',
            border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,0.25))',
            opacity: ready ? 1 : 0.6, userSelect: 'none', cursor: ready ? 'default' : 'pointer' } },
        React.createElement('span', { style: { padding: '0 4px', opacity: 0.75 } }, ready ? '播报' : '播报?'),
        ...LEVELS.map((item) => {
          const active = ready && state.level === item.value
          return React.createElement('button', {
            key: item.value, type: 'button', disabled: !ready || state.busy, title: item.hint,
            onClick: (event) => { event.stopPropagation(); void choose(item.value) },
            style: { all: 'unset', cursor: ready ? 'pointer' : 'default', padding: '0 6px', borderRadius: 4,
              color: active ? 'var(--dsw-alias-text-primary, inherit)' : 'inherit',
              background: active ? 'var(--dsw-alias-bg-selected, rgba(127,127,127,0.18))' : 'transparent',
              fontWeight: active ? 600 : 400 },
          }, item.label)
        }),
      )
    }

    const apply = (ctx) => ctx.slots.inject(SLOT, () =>
      ctx.slots.register({ name: SLOT, id: 'blue-moon-level', order: 30, label: () => '播报详细度' }, Panel))

    return { inject: ['slots'], apply }
  },
})
