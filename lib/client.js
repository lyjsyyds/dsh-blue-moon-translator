// 蓝月翻译 · 会话头部面板（关 / 低 / 中 / 高）
// 桌面端四个胶囊直接点选，一次点击切到目标档；窄屏收成“播报·档位 ▾”下拉，同样直达。
// 切换成功以服务端回包为准并显示“已生效”；失败保留旧档、显示原因并回读服务端状态。
window.__ModuleLoader__.load({
  id: 'dsh-blue-moon-translator',
  factory(require) {
    const React = require('react')
    const SLOT = 'conversation.session.header.utilities'
    const ROUTE = '/api/blue-moon-translator/config'
    const VALUES = ['off', 'brief', 'standard', 'verbose']
    const LABEL = { off: '关', brief: '低', standard: '中', verbose: '高' }
    const DESC = { off: '关闭播报', brief: '简洁', standard: '标准', verbose: '详细' }
    const HINT = {
      off: '关闭：不再注入沟通契约与提醒',
      brief: '低：只报开工方向、关键变化和结果',
      standard: '中：开工说明，按阶段更新发现和下一步',
      verbose: '高：更频繁地说明发现、依据和下一步',
    }
    const TEXT = {
      primary: 'var(--dsw-alias-text-primary, inherit)',
      secondary: 'var(--dsw-alias-text-secondary, inherit)',
      border: 'var(--dsw-alias-border-subtle, rgba(127,127,127,0.28))',
      selected: 'var(--dsw-alias-bg-selected, rgba(127,127,127,0.22))',
      raised: 'var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base, rgba(30,30,30,0.96)))',
    }

    function useNarrow() {
      const query = '(max-width: 560px)'
      const [narrow, setNarrow] = React.useState(() => (
        typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false
      ))
      React.useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return undefined
        const media = window.matchMedia(query)
        const update = () => setNarrow(media.matches)
        update()
        if (media.addEventListener) { media.addEventListener('change', update); return () => media.removeEventListener('change', update) }
        media.addListener(update)
        return () => media.removeListener(update)
      }, [])
      return narrow
    }

    function Panel() {
      const narrow = useNarrow()
      const [status, setStatus] = React.useState('loading')
      const [level, setLevel] = React.useState(null)
      const [enabled, setEnabled] = React.useState(true)
      const [busy, setBusy] = React.useState(null)
      const [note, setNote] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const alive = React.useRef(true)
      const noteTimer = React.useRef(null)
      const rootRef = React.useRef(null)

      const clearNote = React.useCallback(() => {
        if (noteTimer.current) { clearTimeout(noteTimer.current); noteTimer.current = null }
        setNote(null)
      }, [])
      const showNote = React.useCallback((kind, text, ms) => {
        if (noteTimer.current) { clearTimeout(noteTimer.current); noteTimer.current = null }
        setNote({ kind, text })
        if (ms) noteTimer.current = setTimeout(() => { if (alive.current) setNote(null) }, ms)
      }, [])

      const read = React.useCallback(async (quiet = false) => {
        try {
          const response = await fetch(ROUTE, { headers: { accept: 'application/json' }, cache: 'no-store' })
          let body = null
          try { body = await response.json() } catch {}
          if (!alive.current) return false
          if (!response.ok || !body || body.ok !== true || !VALUES.includes(body.intensity)) {
            const reason = body && body.message ? body.message : `HTTP ${response.status}`
            setStatus('error')
            if (!quiet) showNote('error', `读取失败 · ${reason}`, 0)
            return false
          }
          setStatus('ready')
          setLevel(body.intensity)
          setEnabled(body.enabled !== false)
          return true
        } catch (error) {
          if (!alive.current) return false
          setStatus('error')
          if (!quiet) showNote('error', `读取失败 · ${String((error && error.message) || error)}`, 0)
          return false
        }
      }, [showNote])

      React.useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
          if (noteTimer.current) clearTimeout(noteTimer.current)
        }
      }, [])

      React.useEffect(() => {
        if (status === 'ready') return undefined
        void read()
        const timer = setInterval(() => { void read(true) }, 4000)
        return () => clearInterval(timer)
      }, [status, read])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointer = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false)
        }
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        window.addEventListener('pointerdown', onPointer)
        window.addEventListener('keydown', onKey)
        return () => { window.removeEventListener('pointerdown', onPointer); window.removeEventListener('keydown', onKey) }
      }, [open])

      const choose = async (value) => {
        if (busy || status !== 'ready') return
        setOpen(false)
        if (level === value) {
          showNote('info', `当前已是「${LABEL[value]} · ${DESC[value]}」`, 2000)
          return
        }
        if (!VALUES.includes(value)) return
        clearNote()
        setBusy(value)
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ intensity: value }),
          })
          let body = null
          try { body = await response.json() } catch {}
          if (!alive.current) return
          if (!response.ok || !body || body.ok !== true || body.intensity !== value) {
            const reason = body && body.message ? body.message : !response.ok ? `HTTP ${response.status}` : '服务端回包异常'
            showNote('error', `切换失败 · ${reason}`, 6000)
            await read(true)
            return
          }
          const saved = body.intensity
          setLevel(saved)
          setEnabled(body.enabled !== false)
          if (body.enabled === false) showNote('info', `已保存为「${LABEL[saved]} · ${DESC[saved]}」，但插件总开关已关闭，暂不生效`, 6000)
          else showNote('success', `已切换为「${LABEL[saved]} · ${DESC[saved]}」· 已生效`, 3500)
        } catch (error) {
          if (!alive.current) return
          showNote('error', `切换失败 · ${String((error && error.message) || error)}`, 6000)
          await read(true)
        } finally {
          if (alive.current) setBusy(null)
        }
      }

      const ready = status === 'ready'
      const currentLabel = ready ? `${LABEL[level] || '?'} · ${DESC[level] || '未知'}` : ''
      const title = ready
        ? `播报详细度（全局，立即生效）：当前「${currentLabel}」${enabled ? '' : '（插件总开关关闭）'}；点击目标档位直接切换`
        : status === 'loading' ? '播报详细度读取中…' : '播报详细度未连接，点击重试'

      let control
      if (!ready) {
        control = React.createElement('button', {
          type: 'button',
          onClick: (event) => { event.stopPropagation(); clearNote(); void read() },
          title,
          style: {
            all: 'unset', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            boxSizing: 'border-box', padding: '1px 9px', borderRadius: 999, fontSize: 12, lineHeight: '20px',
            whiteSpace: 'nowrap', userSelect: 'none', cursor: 'pointer', opacity: 0.7,
            color: TEXT.secondary, border: `1px solid ${TEXT.border}`,
          },
        }, status === 'loading' ? '播报·读取中' : '播报·未连接')
      } else if (narrow) {
        control = React.createElement(React.Fragment, null,
          React.createElement('button', {
            type: 'button', disabled: busy !== null, title,
            'aria-haspopup': 'menu', 'aria-expanded': open,
            onClick: (event) => { event.stopPropagation(); setOpen((value) => !value) },
            style: {
              all: 'unset', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              boxSizing: 'border-box', padding: '1px 9px', borderRadius: 999, fontSize: 12, lineHeight: '20px',
              whiteSpace: 'nowrap', userSelect: 'none', cursor: busy ? 'progress' : 'pointer',
              color: TEXT.primary, border: `1px solid ${TEXT.border}`,
              background: level !== 'off' && enabled ? TEXT.selected : 'transparent', opacity: busy ? 0.65 : 1,
            },
          }, `播报·${LABEL[level] || '?'} ▾`),
          open ? React.createElement('div', {
            role: 'menu', 'aria-label': '选择播报档位',
            style: {
              position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 9999,
              display: 'flex', flexDirection: 'column', gap: 2, padding: 4, minWidth: 138,
              borderRadius: 10, border: `1px solid ${TEXT.border}`, background: TEXT.raised,
              boxShadow: '0 6px 20px rgba(0,0,0,0.28)',
            },
          }, VALUES.map((value) => React.createElement('button', {
            key: value, type: 'button', role: 'menuitemradio', 'aria-checked': level === value,
            onClick: (event) => { event.stopPropagation(); void choose(value) },
            style: {
              all: 'unset', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
              boxSizing: 'border-box', padding: '6px 9px', borderRadius: 7, fontSize: 12, lineHeight: '18px',
              whiteSpace: 'nowrap', cursor: 'pointer', color: TEXT.primary,
              background: level === value ? TEXT.selected : 'transparent', fontWeight: level === value ? 600 : 400,
            },
          }, React.createElement('span', null, `${LABEL[value]} · ${DESC[value]}`),
          level === value ? React.createElement('span', { 'aria-hidden': true }, '✓') : null))) : null)
      } else {
        control = React.createElement('div', {
          role: 'radiogroup', 'aria-label': '播报详细度',
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 1, padding: 2, boxSizing: 'border-box',
            borderRadius: 999, border: `1px solid ${TEXT.border}`, background: 'transparent', whiteSpace: 'nowrap',
          },
        }, VALUES.map((value) => {
          const selected = level === value
          return React.createElement('button', {
            key: value, type: 'button', role: 'radio', 'aria-checked': selected, disabled: busy !== null,
            'aria-label': `播报详细度：${LABEL[value]}（${DESC[value]}）`,
            title: `${HINT[value]}${selected ? ' · 当前档位' : ' · 点击切换'}`,
            onClick: (event) => { event.stopPropagation(); void choose(value) },
            style: {
              all: 'unset', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              boxSizing: 'border-box', minWidth: 25, height: 20, padding: '0 7px', borderRadius: 999,
              fontSize: 12, lineHeight: '20px', whiteSpace: 'nowrap', userSelect: 'none',
              cursor: busy ? 'progress' : selected ? 'default' : 'pointer',
              color: selected ? TEXT.primary : TEXT.secondary,
              background: selected ? TEXT.selected : 'transparent',
              fontWeight: selected ? 600 : 400,
              opacity: busy && busy !== value ? 0.5 : busy === value ? 0.75 : (level === 'off' || !enabled) && !selected ? 0.8 : 1,
            },
          }, busy === value ? '…' : LABEL[value])
        }))
      }

      const noteStyle = {
        position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 10000,
        padding: '4px 9px', borderRadius: 7, fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap',
        pointerEvents: 'none', border: `1px solid ${TEXT.border}`, background: TEXT.raised,
        color: note && note.kind === 'error' ? '#e5484d' : note && note.kind === 'success' ? '#22a06b' : TEXT.secondary,
        boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
      }

      return React.createElement('span', {
        ref: rootRef, title,
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
      }, control, note ? React.createElement('span', {
        role: note.kind === 'error' ? 'alert' : 'status',
        'aria-live': note.kind === 'error' ? 'assertive' : 'polite',
        style: noteStyle,
      }, `${note.kind === 'error' ? '✕ ' : note.kind === 'success' ? '✓ ' : ''}${note.text}`) : null)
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
