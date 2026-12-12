/**
 * dsh-memory-plugin 的客户端设置页。
 *
 * 无构建步骤：整个文件就是浏览器直接执行的模块，只依赖 DSH 注入的 `react`。
 * 落点有两个：
 *   - `sidebar.panellist` + `main`：左侧栏的一枚图标，点开就是整页记忆库（主入口）；
 *   - `settings.section`：设置面板里的一页（保留，方便从设置直达）。
 *
 * 数据全部来自宿主接口 `/memory-plugin/api`（lib/api.js），与模型工具共用同一个引擎。
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory-plugin',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useCallback, useRef } = React

    // 接口前缀：新路径优先，旧前缀只作兼容（旧前缀可能被上一代插件的路由占着，
    // 那条路由读的是上一代的数据，所以必须把新路径排在前面）。
    const API_PATHS = ['/dsh-memory-plugin/api/v2', '/memory-plugin/api/v2', '/memory-plugin/api']
    const NS = 'dsh-memory-plugin'
    const STYLE_ID = 'dsh-memory-plugin-style'

    // ------------------------------------------------------------ 接口通道 --

    function apiCandidates() {
      const list = []
      const streamBase = globalThis.__DSH_TRANSPORT__?.streamBaseUrl
      for (const path of API_PATHS) {
        try {
          list.push(new URL(path, window.location.origin).toString())
        } catch {
          /* 忽略 */
        }
        try {
          if (document.baseURI) list.push(new URL(path.replace(/^\//, ''), document.baseURI).toString())
        } catch {
          /* 忽略 */
        }
        if (typeof streamBase === 'string' && streamBase !== '') {
          try {
            list.push(new URL(path.replace(/^\//, ''), streamBase).toString())
          } catch {
            /* 忽略 */
          }
        }
        list.push(path)
      }
      return [...new Set(list)]
    }

    async function postJson(url, body) {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: body.method === 'notebooks.navigation.save',
        headers: { 'content-type': 'application/json', ...(body.method === 'plugin.update' && { 'x-dsh-memory-update': '1' }) },
        body: JSON.stringify(body),
      })
      const text = await response.text()
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        const error = new Error(`接口返回了非 JSON 内容（HTTP ${response.status}）`)
        error.code = 'bad_response'
        error.status = response.status
        throw error
      }
      if (!response.ok || parsed === null || typeof parsed !== 'object' || parsed.ok !== true) {
        const error = new Error(parsed?.error?.message ?? `HTTP ${response.status}`)
        error.code = parsed?.error?.code ?? `http_${response.status}`
        error.path = parsed?.error?.path ?? ''
        error.status = response.status
        throw error
      }
      return parsed.value
    }

    function createApi() {
      let endpoint = null
      return async function call(method, params) {
        const body = { method, params: params ?? {} }
        const singleAttemptWrite = ['data.import.confirm', 'backups.restore', 'backups.create', 'notes.visibility.save', 'plugin.update'].includes(method)
        if (endpoint !== null) {
          try {
            return await postJson(endpoint, body)
          } catch (error) {
            // 只有"连不上"才允许换地址重试，避免写操作被执行两次。
            if (error instanceof TypeError && !singleAttemptWrite) {
              endpoint = null
            } else {
              throw error
            }
          }
        }
        let lastError
        for (const url of apiCandidates()) {
          try {
            const value = await postJson(url, body)
            endpoint = url
            return value
          } catch (error) {
            lastError = error
            if (singleAttemptWrite) throw error
            if (typeof error.status === 'number' && error.status < 500) {
              // 服务器明确报错（400/403/404），换地址也没用，直接抛出。
              throw error
            }
          }
        }
        throw lastError ?? new Error('无法连接记忆插件接口')
      }
    }

    const api = createApi()
    let themeRequest
    function loadTheme() {
      if (!themeRequest) themeRequest = api('ui.styles').then(result => result.css).catch(error => {
        themeRequest = null
        throw error
      })
      return themeRequest
    }
    const accessDenied = (error) => error?.status === 401 || error?.status === 403

    // ------------------------------------------------------------ 样式 ----

    const CSS = `
      .mp-root { display:flex; flex-direction:column; gap:12px; font-size:13px; line-height:1.5;
        color:var(--dsw-alias-label-primary,#1f2329); padding-bottom:12px }
      /* 侧边栏整页入口：沿用设置页的面板，但列表随视口长高，别停在 540px。 */
      .mp-page .mp-root { min-height:100% }
      .mp-page .mp-list { max-height:min(680px, calc(100vh - 300px)) }
      .mp-page .mp-list-plain { max-height:min(420px, calc(100vh - 380px)) }
      .mp-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap }
      .mp-title { font-size:16px; font-weight:650; letter-spacing:.01em }
      .mp-sub { color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; margin-top:2px }
      .mp-badges { display:flex; gap:6px; flex-wrap:wrap }
      .mp-badge { padding:2px 8px; border-radius:999px; font-size:11px;
        background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.06)); color:var(--dsw-alias-label-secondary,#6b7280) }
      .mp-tabs { display:flex; gap:2px; border-bottom:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); flex-wrap:wrap }
      .mp-tab { appearance:none; border:none; background:transparent; cursor:pointer; padding:7px 12px;
        font-size:13px; color:var(--dsw-alias-label-secondary,#6b7280);
        border-bottom:2px solid transparent; font-family:inherit }
      .mp-tab:hover { color:var(--dsw-alias-label-primary,#1f2329) }
      .mp-tab.is-active { color:var(--dsw-alias-label-primary,#1f2329); font-weight:600;
        border-bottom-color:var(--dsw-alias-brand-primary,#3b82f6) }
      .mp-panel { display:flex; flex-direction:column; gap:12px }
      .mp-toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap }
      .mp-note-list { list-style:none; padding:0; margin:0 }
      .mp-note-list li { border-bottom:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); padding:10px 0 }
      .mp-note-list li:last-child { border-bottom:none }
      .mp-note-link { color:var(--dsw-alias-brand-primary,#2163b3); text-align:left; font:inherit;
        font-weight:600; background:transparent; border:0; padding:4px 0; cursor:pointer }
      .mp-note-link:hover,.mp-note-link:focus-visible { text-decoration:underline }
      .mp-note-fields { display:grid; grid-template-columns:minmax(100px,auto) minmax(0,1fr); gap:6px 14px; margin:0 }
      .mp-note-fields dt { font-weight:600 }
      .mp-note-fields dd { margin:0; white-space:pre-wrap; overflow-wrap:anywhere }
      .mp-note-fields ul,.mp-note-fields ol { padding-left:18px; margin:0; white-space:normal }
      .mp-note-content { white-space:pre-wrap; overflow-wrap:anywhere; margin:0 }
      .mp-notebook-detail > .mp-title { margin:4px 0 0 }
      .mp-input,.mp-select,.mp-textarea { box-sizing:border-box; font-family:inherit; font-size:13px;
        color:var(--dsw-alias-label-primary,#1f2329); background:var(--dsw-alias-bg-layer-1,#fff);
        border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.14)); border-radius:8px; padding:6px 9px; outline:none }
      .mp-input:focus,.mp-select:focus,.mp-textarea:focus { border-color:var(--dsw-alias-brand-primary,#3b82f6) }
      .mp-textarea { resize:vertical; min-height:96px; line-height:1.6 }
      .mp-input.is-grow { flex:1 1 240px; min-width:180px }
      .mp-btn { appearance:none; font-family:inherit; font-size:13px; cursor:pointer; border-radius:8px;
        padding:6px 12px; border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.14));
        background:var(--dsw-alias-bg-layer-1,#fff); color:var(--dsw-alias-label-primary,#1f2329);
        transition:background .12s ease }
      .mp-btn:hover { background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.06)) }
      .mp-btn[disabled] { opacity:.5; cursor:not-allowed }
      .mp-btn.is-primary { background:var(--dsw-alias-brand-primary,#3b82f6); border-color:transparent; color:#fff }
      .mp-btn.is-primary:hover { filter:brightness(1.05) }
      .mp-btn.is-danger { color:var(--dsw-alias-state-error-primary,#dc2626);
        border-color:var(--dsw-alias-state-error-primary,#dc2626) }
      .mp-btn.is-ghost { border-color:transparent; background:transparent }
      .mp-split { display:flex; gap:12px; align-items:flex-start; flex-wrap:wrap }
      .mp-list { flex:1 1 340px; min-width:280px; max-height:540px; overflow:auto; border-radius:10px;
        border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1));
        background:var(--dsw-alias-bg-layer-1,#fff) }
      .mp-row { padding:9px 11px; border-bottom:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.07));
        cursor:pointer; display:flex; flex-direction:column; gap:3px }
      .mp-row:last-child { border-bottom:none }
      .mp-row:hover { background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.04)) }
      .mp-row.is-active { background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.06));
        box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#3b82f6) }
      .mp-row-title { font-weight:600; display:flex; align-items:center; gap:6px; flex-wrap:wrap }
      .mp-row-meta { font-size:11px; color:var(--dsw-alias-label-tertiary,#9ca3af); display:flex; gap:8px; flex-wrap:wrap }
      .mp-row-body { font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280);
        display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
      .mp-chip { font-size:11px; padding:1px 6px; border-radius:6px;
        background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.06)) }
      .mp-chip.is-warn { color:var(--dsw-alias-state-warning-primary,#b45309) }
      .mp-chip.is-bad { color:var(--dsw-alias-state-error-primary,#dc2626) }
      /* 分层徽章：颜色 + 粗体，扫列表时先看到层，不必读正文。 */
      .mp-layer-badge { display:inline-flex; align-items:center; gap:4px; font-size:11px; font-weight:700;
        padding:1px 7px; border-radius:6px; border:1px solid transparent; letter-spacing:.02em }
      .mp-layer-badge::before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor }
      .mp-layer-badge.is-large { font-size:12px; padding:3px 9px }
      .mp-layer-badge.is-l0 { color:#7c3aed; background:rgba(124,58,237,.12); border-color:rgba(124,58,237,.28) }
      .mp-layer-badge.is-l1 { color:#4f46e5; background:rgba(79,70,229,.12); border-color:rgba(79,70,229,.28) }
      .mp-layer-badge.is-l2 { color:#2563eb; background:rgba(37,99,235,.12); border-color:rgba(37,99,235,.28) }
      .mp-layer-badge.is-l3 { color:#0d9488; background:rgba(13,148,136,.12); border-color:rgba(13,148,136,.28) }
      .mp-layer-badge.is-l4 { color:#16a34a; background:rgba(22,163,74,.12); border-color:rgba(22,163,74,.28) }
      .mp-layer-badge.is-l5 { color:#b45309; background:rgba(180,83,9,.12); border-color:rgba(180,83,9,.28) }
      .mp-layer-badge.is-l6 { color:#ea580c; background:rgba(234,88,12,.12); border-color:rgba(234,88,12,.28) }
      .mp-layer-badge.is-l7 { color:#475569; background:rgba(71,85,105,.12); border-color:rgba(71,85,105,.28) }
      .mp-inject { gap:8px }
      .mp-inject-head { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap }
      .mp-inject-main { display:flex; align-items:baseline; gap:8px; flex-wrap:wrap }
      .mp-inject-tokens { font-size:22px; font-weight:750; line-height:1.1; letter-spacing:-.02em }
      .mp-inject-unit { font-size:11px; color:var(--dsw-alias-label-tertiary,#9ca3af) }
      .mp-meter { height:7px; border-radius:999px; overflow:hidden;
        background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.08)); display:flex }
      .mp-meter span { height:100%; display:block }
      .mp-meter span.is-l0 { background:#7c3aed } .mp-meter span.is-l1 { background:#4f46e5 }
      .mp-meter span.is-l2 { background:#2563eb } .mp-meter span.is-l3 { background:#0d9488 }
      .mp-meter span.is-l4 { background:#16a34a } .mp-meter span.is-l5 { background:#b45309 }
      .mp-meter span.is-l6 { background:#ea580c } .mp-meter span.is-l7 { background:#475569 }
      .mp-meter span.is-header { background:var(--dsw-alias-label-tertiary,#9ca3af) }
      .mp-layer-table { display:grid; grid-template-columns:1fr auto auto; gap:4px 10px; align-items:center; font-size:12px }
      .mp-layer-table .mp-hint { font-size:11px }
      .mp-bar { height:5px; border-radius:999px; background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.08)); overflow:hidden }
      .mp-bar span { display:block; height:100% }
      .mp-bar span.is-l0 { background:#7c3aed } .mp-bar span.is-l1 { background:#4f46e5 }
      .mp-bar span.is-l2 { background:#2563eb } .mp-bar span.is-l3 { background:#0d9488 }
      .mp-bar span.is-l4 { background:#16a34a } .mp-bar span.is-l5 { background:#b45309 }
      .mp-bar span.is-l6 { background:#ea580c } .mp-bar span.is-l7 { background:#475569 }
      .mp-usage-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:8px }
      .mp-kpi { border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); border-radius:8px; padding:8px 10px }
      .mp-kpi b { display:block; font-size:18px; line-height:1.2 }
      .mp-consolidate-row { border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); border-radius:8px; padding:8px 10px;
        display:flex; flex-direction:column; gap:6px }
      .mp-consolidate-content { white-space:pre-wrap; word-break:break-word; max-height:190px; overflow:auto;
        font-size:12px; line-height:1.65; background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.04));
        border-radius:6px; padding:6px 8px }
      /* 变更类型改用操作徽章内的小圆点标识，避免卡片左侧出现粗色条。 */
      .mp-change-card.is-create .mp-chip:first-child,
      .mp-change-card.is-delete .mp-chip:first-child,
      .mp-change-card.is-update .mp-chip:first-child,
      .mp-change-card.is-bulk .mp-chip:first-child,
      .mp-change-card.is-consolidate .mp-chip:first-child {
        display:inline-flex; align-items:center; gap:5px; font-weight:600;
      }
      .mp-change-card.is-create .mp-chip:first-child::before,
      .mp-change-card.is-delete .mp-chip:first-child::before,
      .mp-change-card.is-update .mp-chip:first-child::before,
      .mp-change-card.is-bulk .mp-chip:first-child::before,
      .mp-change-card.is-consolidate .mp-chip:first-child::before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor; flex:0 0 auto }
      .mp-change-card.is-create .mp-chip:first-child { color:#1a7f37; background:rgba(46,160,67,.12) }
      .mp-change-card.is-delete .mp-chip:first-child { color:#cf222e; background:rgba(207,34,46,.1) }
      .mp-change-card.is-update .mp-chip:first-child { color:#9a6700; background:rgba(191,135,0,.14) }
      .mp-change-card.is-bulk .mp-chip:first-child,
      .mp-change-card.is-consolidate .mp-chip:first-child { color:#8250df; background:rgba(130,80,223,.12) }
      .mp-diff { border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.14)); border-radius:8px;
        overflow:hidden; background:var(--dsw-alias-bg-layer-1,#fff);
        font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:11px; line-height:1.6 }
      .mp-diff-hunk { padding:4px 9px; background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.05));
        color:var(--dsw-alias-label-secondary,#57606a); border-top:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.08));
        font-size:10px; letter-spacing:.02em }
      .mp-diff-hunk:first-child { border-top:0 }
      .mp-diff-line { display:flex; align-items:flex-start; gap:6px; padding:2px 9px;
        border-left:3px solid transparent; white-space:pre-wrap; overflow-wrap:anywhere }
      .mp-diff-line.is-add { background:rgba(46,160,67,.13); border-left-color:var(--dsw-alias-state-success-primary,#2da44e) }
      .mp-diff-line.is-remove { background:rgba(207,34,46,.13); border-left-color:var(--dsw-alias-state-error-primary,#cf222e) }
      .mp-diff-line.is-context { color:var(--dsw-alias-label-tertiary,#6e7781) }
      .mp-diff-marker { flex:0 0 1.1em; text-align:center; font-weight:700; user-select:none }
      .mp-diff-line.is-add .mp-diff-marker { color:var(--dsw-alias-state-success-primary,#1a7f37) }
      .mp-diff-line.is-remove .mp-diff-marker { color:var(--dsw-alias-state-error-primary,#cf222e) }
      .mp-diff-code { flex:1 1 auto; min-width:0 }
      .mp-diff-field { font-weight:650; color:var(--dsw-alias-label-secondary,#57606a) }
      .mp-diff-value { color:var(--dsw-alias-label-primary,#1f2329) }
      .mp-diff-note { padding:5px 9px; border-top:1px dashed var(--dsw-alias-border-l2,rgba(15,23,42,.12));
        color:var(--dsw-alias-state-warning-primary,#9a6700); font-size:10px }
      .mp-template-manage { border:1px dashed var(--dsw-alias-border-l2,rgba(15,23,42,.2)); border-radius:8px;
        padding:8px 10px; display:flex; flex-direction:column; gap:8px }
      .mp-template-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap }
      .mp-template-editor { display:flex; flex-direction:column; gap:8px; border-top:1px dashed var(--dsw-alias-border-l2,rgba(15,23,42,.2));
        padding-top:8px }
      .mp-template-layers { display:flex; flex-direction:column; gap:10px; border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));
        border-radius:10px; padding:10px; background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.025)) }
      .mp-template-layers-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap }
      .mp-template-layer { display:flex; flex-direction:column; gap:8px; border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));
        border-radius:8px; padding:9px; background:var(--dsw-alias-bg-layer-1,#fff) }
      .mp-template-layer-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap }
      .mp-template-entry { display:flex; flex-direction:column; gap:6px; border-left:2px solid var(--dsw-alias-brand-primary,#3b82f6);
        padding:2px 0 2px 8px }
      .mp-template-entry-head { display:flex; align-items:center; gap:8px }
      .mp-template-entry-head .mp-input { flex:1 }
      .mp-template-shared { border:1px dashed var(--dsw-alias-border-l2,rgba(15,23,42,.2)); border-radius:8px;
        padding:8px 10px; display:flex; flex-direction:column; gap:3px }
      .mp-ttl-alert { border-left:3px solid var(--dsw-alias-state-warning-primary,#b45309); padding:5px 8px;
        background:rgba(180,83,9,.08); border-radius:6px; font-size:11px; color:var(--dsw-alias-state-warning-primary,#b45309) }
      .mp-editor { flex:1 1 420px; min-width:300px; display:flex; flex-direction:column; gap:10px;
        border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); border-radius:10px; padding:12px;
        background:var(--dsw-alias-bg-layer-1,#fff) }
      .mp-field { display:flex; flex-direction:column; gap:4px }
      .mp-label { font-size:12px; font-weight:600; color:var(--dsw-alias-label-secondary,#4b5563) }
      .mp-hint { font-size:11px; color:var(--dsw-alias-label-tertiary,#9ca3af); line-height:1.45 }
      .mp-grid2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:10px }
      .mp-card { border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); border-radius:10px;
        padding:12px; background:var(--dsw-alias-bg-layer-1,#fff); display:flex; flex-direction:column; gap:10px }
      .mp-card-title { font-size:13px; font-weight:650 }
      .mp-empty { padding:26px 14px; text-align:center; color:var(--dsw-alias-label-tertiary,#9ca3af); font-size:12px }
      .mp-toast { padding:7px 10px; border-radius:8px; font-size:12px;
        background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.06));
        color:var(--dsw-alias-label-primary,#1f2329); border-left:3px solid var(--dsw-alias-brand-primary,#3b82f6) }
      .mp-toast.is-error { border-left-color:var(--dsw-alias-state-error-primary,#dc2626) }
      .mp-switch { display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12px }
      .mp-switch input { width:15px; height:15px; accent-color:var(--dsw-alias-brand-primary,#3b82f6) }
      .mp-code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px;
        color:var(--dsw-alias-label-secondary,#6b7280); word-break:break-all }
      .mp-audit-block { display:flex; flex-direction:column; gap:3px; padding:6px 8px;
        border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); border-radius:8px }
      .mp-audit-label { font-size:11px; font-weight:600; color:var(--dsw-alias-label-secondary,#6b7280) }
      .mp-audit-body { font-size:11px; white-space:pre-wrap; word-break:break-word; line-height:1.5;
        color:var(--dsw-alias-label-primary,#1f2329); max-height:160px; overflow:auto }
      .mp-list-plain { display:flex; flex-direction:column; gap:6px; max-height:260px; overflow:auto }
      .mp-audit { font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280);
        display:flex; gap:8px; border-bottom:1px dashed var(--dsw-alias-border-l2,rgba(15,23,42,.1)); padding:4px 0 }
      .mp-group-head { font-size:12px; font-weight:700; letter-spacing:.02em;
        color:var(--dsw-alias-label-secondary,#4b5563); text-transform:none }
      .mp-pager { display:flex; gap:8px; align-items:center; justify-content:flex-end; font-size:11px;
        color:var(--dsw-alias-label-tertiary,#9ca3af) }
      .mp-layers { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:8px }
      .mp-layer { border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1)); border-radius:8px; padding:8px 10px;
        display:flex; align-items:center; justify-content:space-between; gap:8px }
      .mp-layer-name { font-size:12px; font-weight:600 }
      .mp-layer-desc { font-size:11px; color:var(--dsw-alias-label-tertiary,#9ca3af) }
    `

    function installStyles(ctx) {
      try {
        const styles = typeof ctx?.get === 'function' ? ctx.get('styles') : undefined
        if (styles !== undefined && styles !== null && typeof styles.insert === 'function') {
          styles.insert(CSS)
          return
        }
      } catch {
        /* 退回手动注入 */
      }
      try {
        if (typeof document === 'undefined' || document.head === null) return
        if (document.getElementById(STYLE_ID) !== null) {
          document.getElementById(STYLE_ID).textContent = CSS
          return
        }
        const element = document.createElement('style')
        element.id = STYLE_ID
        element.textContent = CSS
        document.head.appendChild(element)
      } catch {
        /* 样式失败不影响功能 */
      }
    }

    // ------------------------------------------------------------ 小工具 ----

    function resolveLang(settings) {
      const pref = settings?.ui?.language ?? 'auto'
      if (pref === 'zh' || pref === 'en') return pref
      const nav = typeof navigator !== 'undefined' && typeof navigator.language === 'string' ? navigator.language : ''
      return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en'
    }

    function labelOf(value, lang = 'zh') {
      if (value === null || value === undefined) return ''
      if (typeof value === 'string') return value
      if (typeof value === 'object') return value[lang] ?? value.zh ?? value.en ?? ''
      return String(value)
    }

    function cloneJson(value) {
      try {
        return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value))
      } catch {
        return JSON.parse(JSON.stringify(value))
      }
    }

    function getPath(target, path) {
      if (target === null || typeof target !== 'object') return undefined
      let current = target
      for (const key of String(path).split('.')) {
        if (current === null || typeof current !== 'object') return undefined
        current = current[key]
      }
      return current
    }

    function setPath(target, path, value) {
      const keys = String(path).split('.')
      let current = target
      for (let index = 0; index < keys.length - 1; index += 1) {
        if (current[keys[index]] === null || typeof current[keys[index]] !== 'object') current[keys[index]] = {}
        current = current[keys[index]]
      }
      current[keys[keys.length - 1]] = value
      return target
    }

    function formatTime(iso) {
      if (typeof iso !== 'string' || iso === '') return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return iso
      const pad = (value) => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value <= 0) return '0 B'
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
      return `${(value / 1024 / 1024).toFixed(2)} MB`
    }

    function StatusChip({ lang, item }) {
      const chips = []
      if (item.pinned) chips.push(h('span', { key: 'pin', className: 'mp-chip' }, lang === 'zh' ? '置顶' : 'pinned'))
      if (item.status === 'archived') chips.push(h('span', { key: 'arch', className: 'mp-chip' }, lang === 'zh' ? '已归档' : 'archived'))
      if (item.status === 'expired') chips.push(h('span', { key: 'exp', className: 'mp-chip is-warn' }, lang === 'zh' ? '已过期' : 'expired'))
      if (item.status === 'conflicted') chips.push(h('span', { key: 'con', className: 'mp-chip is-bad' }, lang === 'zh' ? '冲突' : 'conflict'))
      if (item.indexMode === true) chips.push(h('span', { key: 'idx', className: 'mp-chip' }, lang === 'zh' ? '索引' : 'index'))
      if (chips.length === 0) return null
      return h('span', { style: { display: 'inline-flex', gap: '4px' } }, chips)
    }

    function LayerBadge({ item, large, lang }) {
      const layer = String(item?.layer ?? 'L5')
      const name = labelOf(item?.layerName, lang)
      return h('span', {
        className: `mp-layer-badge is-${layer.toLowerCase()}${large === true ? ' is-large' : ''}`,
        title: `${layer} ${name}`.trim(),
      }, `${layer}${name === '' ? '' : ` ${name}`}`)
    }

    // ------------------------------------------------------------ 主组件 ----

    /**
     * 模板的不可变层编辑器。单独抽出来，既让新建/编辑共用同一套逐层表单，
     * 也方便渲染测试直接覆盖 L0/L1/L3 三组条目。
     */
    function TemplateLayerEditor({ draft, setDraft, saving, editableLayers, lang }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      if (draft === null) return null

      function updateEntry(layerId, index, patch) {
        setDraft((prev) => {
          if (prev === null) return prev
          const rows = [...(prev.layers?.[layerId] ?? [])]
          rows[index] = { ...(rows[index] ?? { title: '', content: '' }), ...patch }
          return { ...prev, layers: { ...(prev.layers ?? {}), [layerId]: rows } }
        })
      }

      function addEntry(layerId) {
        setDraft((prev) => {
          if (prev === null) return prev
          const rows = prev.layers?.[layerId] ?? []
          if (rows.length >= 20) return prev
          return { ...prev, layers: { ...(prev.layers ?? {}), [layerId]: [...rows, { title: '', content: '' }] } }
        })
      }

      function removeEntry(layerId, index) {
        setDraft((prev) => {
          if (prev === null) return prev
          const rows = (prev.layers?.[layerId] ?? []).filter((_, rowIndex) => rowIndex !== index)
          return { ...prev, layers: { ...(prev.layers ?? {}), [layerId]: rows } }
        })
      }

      function renderLayer(layer) {
        const rows = draft.layers?.[layer.id] ?? []
        return h('div', { key: layer.id, className: 'mp-template-layer' },
          h('div', { className: 'mp-template-layer-head' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
              h('span', { className: `mp-layer-badge is-${layer.id.toLowerCase()}` }, layer.id),
              h('span', { style: { fontWeight: 600 } }, labelOf(layer.name, lang)),
              h('span', { className: 'mp-hint' }, labelOf(layer.desc, lang))),
            h('button', {
              type: 'button',
              className: 'mp-btn',
              disabled: saving || rows.length >= 20,
              onClick: () => addEntry(layer.id),
            }, txt('添加条目', 'Add item'))),
          rows.length === 0
            ? h('div', { className: 'mp-hint' }, txt('这一层还没有条目，点击“添加条目”。', 'No entries in this layer yet. Click "Add item".'))
            : rows.map((entry, index) => h('div', { key: `${layer.id}-${index}`, className: 'mp-template-entry' },
              h('div', { className: 'mp-template-entry-head' },
                h('input', {
                  className: 'mp-input',
                  maxLength: 80,
                  placeholder: txt('条目标题，例如“身份”“核心原则”', 'Entry title, e.g. Identity or Core principle'),
                  value: entry.title,
                  onChange: (event) => updateEntry(layer.id, index, { title: event.target.value }),
                }),
                h('button', {
                  type: 'button',
                  className: 'mp-btn is-danger',
                  disabled: saving,
                  title: txt('删除这条不可变记忆', 'Delete this immutable memory'),
                  onClick: () => removeEntry(layer.id, index),
                }, txt('删除', 'Delete'))),
              h('textarea', {
                className: 'mp-textarea',
                rows: 4,
                maxLength: 5000,
                placeholder: txt('这一层固定不变的内容…', 'Immutable content for this layer…'),
                value: entry.content,
                onChange: (event) => updateEntry(layer.id, index, { content: event.target.value }),
              }))))
      }

      return h('div', { className: 'mp-template-layers' },
        h('div', { className: 'mp-template-layers-head' },
          h('div', null,
            h('div', { className: 'mp-label' }, txt('不可变层（随模板切换）', 'Immutable layers (switch with the template)')),
            h('div', { className: 'mp-hint' }, txt(
              '按 L0 灵魂层 → L1 思想核心 → L3 本能行为逐层填写；每条独立记忆都有标题和内容。',
              'Fill L0 Soul → L1 Core thoughts → L3 Instincts. Every entry is a separate titled memory.'))),
          h('span', { className: 'mp-chip' }, txt('L0 / L1 / L3', 'L0 / L1 / L3'))),
        editableLayers.map(renderLayer),
        h('div', { className: 'mp-template-shared' },
          h('div', { className: 'mp-label' }, txt('L2 思想流动 + L4-L7 可改写层：共享复用', 'L2 thought flow + L4-L7 mutable layers: shared')),
          h('div', { className: 'mp-hint' }, txt(
            '这些层来自共享记忆库，切换模板时不会复制、改写或删除；新模板只替换 L0/L1/L3 和注入预算。',
            'These layers live in the shared memory store. Switching templates never copies, rewrites or deletes them; a template only replaces L0/L1/L3 and the injection budget.'))))
    }

    /**
     * 顶部注入预算卡：默认只看总 token，展开后按层拆分。
     * 模板切换走 templates.apply；系统提示词下一轮就按新模板生成。
     */
    function InjectionCard({ api, lang, boot, notify, onChanged, onOpenId }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const injection = boot.injection ?? {}
      const templates = boot.templates?.list ?? []
      const [expanded, setExpanded] = useState(false)
      const [saving, setSaving] = useState(false)
      const [managing, setManaging] = useState(false)
      const [draft, setDraft] = useState(null)
      const [templateId, setTemplateId] = useState(boot.settings?.prompt?.template ?? injection.template?.id ?? 'default')
      const customTemplates = templates.filter((entry) => entry.custom === true)
      const editableLayers = (boot.layers ?? [])
        .filter((layer) => layer.id === 'L0' || layer.id === 'L1' || layer.id === 'L3')
        .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))

      useEffect(() => {
        setTemplateId(boot.settings?.prompt?.template ?? injection.template?.id ?? 'default')
      }, [boot.settings?.prompt?.template, injection.template?.id])

      async function switchTemplate(next) {
        setTemplateId(next)
        setSaving(true)
        try {
          await api('templates.apply', { id: next })
          notify(txt('模板已切换：L0/L1/L3 已替换，L2/L4-L7 共享记忆保持不变', 'Template switched: L0/L1/L3 replaced; shared L2/L4-L7 memories are unchanged'))
          await onChanged()
        } catch (error) {
          setTemplateId(boot.settings?.prompt?.template ?? 'default')
          notify(error.message, 'error')
        } finally {
          setSaving(false)
        }
      }

      function makeLayerDraft(source) {
        const out = {}
        for (const layer of editableLayers) {
          const rows = Array.isArray(source?.[layer.id]) ? source[layer.id] : []
          out[layer.id] = rows.length > 0
            ? rows.map((entry) => ({ title: entry.title ?? '', content: entry.content ?? '' }))
            : [{ title: '', content: '' }]
        }
        return out
      }

      function layerCounts(entry) {
        const counts = entry?.layers ?? {}
        return `L0 ${counts.L0?.length ?? 0} · L1 ${counts.L1?.length ?? 0} · L3 ${counts.L3?.length ?? 0}`
      }

      function openCreateTemplate() {
        setManaging(true)
        setDraft({
          name: txt('我的模板', 'My template'),
          header: txt('## 我的长期记忆\n下面是与当前对话相关的历史记忆，只在确实相关时使用。', '## My long-term memory\nRelevant memories from earlier sessions; use only when actually relevant.'),
          topN: 8,
          maxChars: 1400,
          layers: makeLayerDraft(null),
        })
      }

      function openEditTemplate(entry) {
        setManaging(true)
        setDraft({
          id: entry.id,
          name: labelOf(entry.name, lang),
          header: entry.header,
          topN: entry.topN,
          maxChars: entry.maxChars,
          layers: makeLayerDraft(entry.layers),
        })
      }

      async function saveTemplate() {
        if (draft === null) return
        setSaving(true)
        try {
          await api('templates.save', draft)
          notify(txt('模板已保存并切换：不可变层已替换，可改写层继续共享', 'Template saved and applied: immutable layers replaced; mutable layers stay shared'))
          setDraft(null)
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setSaving(false)
        }
      }

      async function removeTemplate(entry) {
        if (typeof window !== 'undefined' && !window.confirm(txt(
          `删除模板「${labelOf(entry.name, lang)}」？使用它的会话会回退到通用模板。`,
          `Delete template "${labelOf(entry.name, lang)}"? Sessions using it fall back to General.`))) return
        setSaving(true)
        try {
          await api('templates.delete', { id: entry.id })
          notify(txt('模板已删除', 'Template deleted'))
          if (draft?.id === entry.id) setDraft(null)
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setSaving(false)
        }
      }

      const layers = injection.layers ?? []
      const total = injection.tokens ?? 0
      const maxChars = injection.maxChars ?? 0
      const headerTokens = injection.headerTokens ?? 0
      const headerPercent = injection.headerPercent ?? 0
      const charPercent = maxChars > 0 ? Math.min(100, ((injection.chars ?? 0) / maxChars) * 100) : 0
      const activeName = injection.template?.name
      const activeLabel = typeof activeName === 'object' ? labelOf(activeName, lang) : (activeName ?? templateId)

      return h('div', { className: 'mp-card mp-inject' },
        h('div', { className: 'mp-inject-head' },
          h('div', null,
            h('div', { className: 'mp-card-title' }, txt('全库注入预估', 'Library-wide injection estimate')),
            h('div', { className: 'mp-inject-main' },
              h('span', { className: 'mp-inject-tokens' }, total.toLocaleString()),
              h('span', { className: 'mp-inject-unit' }, txt('token', 'tokens')),
              h('span', { className: 'mp-hint' }, txt(
                `${injection.itemCount ?? 0} 条 · 字符 ${injection.chars ?? 0}/${maxChars || '不限'}${injection.full ? ' · 全量注入' : ''}${injection.truncated ? ' · 已截断' : ''}`,
                `${injection.itemCount ?? 0} items · ${injection.chars ?? 0}/${maxChars || 'unlimited'} chars${injection.full ? ' · full injection' : ''}${injection.truncated ? ' · truncated' : ''}`)))),
          h('div', { className: 'mp-toolbar' },
            h('select', {
              className: 'mp-select',
              value: templateId,
              disabled: saving,
              title: txt('记忆模板（保存后立即生效）', 'Memory template (applies immediately)'),
              onChange: (event) => switchTemplate(event.target.value),
            }, templates.map((entry) => h('option', { key: entry.id, value: entry.id },
              `${labelOf(entry.name, lang)}${entry.custom === true ? txt('（自定义）', ' (custom)') : ''}`))),
            h('button', {
              type: 'button',
              className: 'mp-btn',
              disabled: saving,
              onClick: () => setManaging((value) => !value),
            }, managing ? txt('收起模板管理', 'Hide templates') : txt('管理模板', 'Manage templates')),
            h('button', {
              type: 'button',
              className: 'mp-btn',
              onClick: () => setExpanded((value) => !value),
            }, expanded ? txt('收起分层', 'Hide layers') : txt('展开分层', 'Show layers')))),
        h('div', { className: 'mp-hint' },
          `${txt('模板', 'template')} ${activeLabel} · ${txt('模式', 'mode')}：${injection.full ? txt('全量注入（整库原样，不裁剪）', 'full (entire store, no trimming)') : txt('预算裁剪', 'budgeted')} · ${txt('估算口径', 'estimate')}：CJK 1 字≈1 token，其它 4 字符≈1 token${injection.enabled ? '' : txt(' · 注入已关闭', ' · injection is off')}`),
        h('details', null, h('summary', null, txt('查看最近会话实际使用的记忆', 'Recent session memory delivery')),
          h('button', { type: 'button', className: 'mp-btn', onClick: onChanged }, txt('刷新会话记录', 'Refresh session records')),
          !(boot.promptTurns?.length) && h('p', null, txt('等待宿主准备下一轮提示。', 'Waiting for the next prompt assembly.')),
          (boot.promptTurns ?? []).map(turn => h('details', { key: JSON.stringify([turn.sessionId, turn.turnId, turn.projectId]) },
            h('summary', null, [turn.sessionId, turn.turnId, turn.delivery === 'observed' ? txt('已确认发送', 'Delivery observed') : txt('已准备', 'Prepared'), turn.chars + txt(' 字符', ' chars')].join(' · ')),
            h('div', { className: 'mp-toolbar' }, txt('选中', 'Included'), turn.included.map(i => i.readable
              ? h('button', { key: i.id, type: 'button', className: 'mp-btn', title: i.id, onClick: () => onOpenId(i.id) }, i.title)
              : h('span', { key: i.id, title: i.id }, i.title))),
            turn.omitted.length > 0 && h('p', null, txt('因预算省略', 'Omitted by budget') + ' · ' + turn.omitted.map(i => i.title + ' [' + i.id + ']').join(', '))))),
        managing
          ? h('div', { className: 'mp-template-manage' },
            h('div', { className: 'mp-toolbar', style: { justifyContent: 'space-between' } },
              h('span', { className: 'mp-label' }, txt('自定义模板', 'Custom templates')),
              h('button', {
                type: 'button',
                className: 'mp-btn is-primary',
                disabled: saving,
                onClick: openCreateTemplate,
              }, txt('新建模板', 'New template'))),
            customTemplates.length === 0
              ? h('div', { className: 'mp-hint' }, txt('还没有自定义模板。新建后可在上方下拉框随时切换。', 'No custom templates yet. Create one and switch to it from the dropdown above.'))
              : customTemplates.map((entry) => h('div', { key: entry.id, className: 'mp-template-row' },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, labelOf(entry.name, lang)),
                  h('div', { className: 'mp-hint' }, `${entry.id} · ${layerCounts(entry)} · topN ${entry.topN} · ${entry.maxChars} chars`)),
                h('div', { className: 'mp-toolbar' },
                  draft?.id === entry.id ? null : h('button', {
                    type: 'button',
                    className: 'mp-btn',
                    onClick: () => openEditTemplate(entry),
                  }, txt('编辑', 'Edit')),
                  h('button', {
                    type: 'button',
                    className: 'mp-btn is-danger',
                    disabled: saving,
                    onClick: () => removeTemplate(entry),
                  }, txt('删除', 'Delete'))))),
            draft !== null
              ? h('div', { className: 'mp-template-editor' },
                h('div', { className: 'mp-grid2' },
                  h('label', { className: 'mp-field' },
                    h('span', { className: 'mp-label' }, txt('模板名称', 'Name')),
                    h('input', {
                      className: 'mp-input',
                      maxLength: 40,
                      value: draft.name,
                      onChange: (event) => setDraft({ ...draft, name: event.target.value }),
                    })),
                  h('label', { className: 'mp-field' },
                    h('span', { className: 'mp-label' }, txt('注入条数', 'Top N')),
                    h('input', {
                      className: 'mp-input',
                      type: 'number',
                      min: 1,
                      max: 150,
                      value: draft.topN,
                      onChange: (event) => setDraft({ ...draft, topN: Number(event.target.value) }),
                    })),
                  h('label', { className: 'mp-field' },
                    h('span', { className: 'mp-label' }, txt('字符预算', 'Max chars')),
                    h('input', {
                      className: 'mp-input',
                      type: 'number',
                      min: 100,
                      max: 20000,
                      value: draft.maxChars,
                      onChange: (event) => setDraft({ ...draft, maxChars: Number(event.target.value) }),
                    }))),
                h('label', { className: 'mp-field' },
                  h('span', { className: 'mp-label' }, txt('头部说明（Markdown）', 'Header (Markdown)')),
                  h('textarea', {
                    className: 'mp-textarea',
                    rows: 4,
                    maxLength: 4000,
                    value: draft.header,
                    onChange: (event) => setDraft({ ...draft, header: event.target.value }),
                  })),
                h(TemplateLayerEditor, {
                  draft,
                  setDraft,
                  saving,
                  editableLayers,
                  lang,
                }),
                h('div', { className: 'mp-toolbar' },
                  h('button', {
                    type: 'button',
                    className: 'mp-btn is-primary',
                    disabled: saving || draft.name.trim() === '' || draft.header.trim() === '',
                    onClick: saveTemplate,
                  }, saving ? txt('保存中…', 'Saving…') : txt('保存并切换', 'Save and apply')),
                  h('button', {
                    type: 'button',
                    className: 'mp-btn',
                    onClick: () => setDraft(null),
                  }, txt('取消', 'Cancel'))))
              : null)
          : null,
        h('div', { className: 'mp-meter', title: `${charPercent.toFixed(1)}%` },
          headerPercent > 0 ? h('span', {
            className: 'is-header',
            title: `${txt('模板头', 'header')} ${headerTokens} token`,
            style: { width: `${headerPercent}%` },
          }) : null,
          layers.filter((layer) => (layer.tokens ?? 0) > 0).map((layer) => h('span', {
            key: layer.id,
            className: `is-${layer.id.toLowerCase()}`,
            style: { width: `${Math.max(1, layer.percent ?? 0)}%` },
          }))),
        expanded
          ? h('div', { className: 'mp-layer-table' },
            headerTokens > 0 ? h('div', { style: { display: 'contents' } },
              h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                h('span', { className: 'mp-chip' }, txt('模板头', 'header'))),
              h('span', { style: { textAlign: 'right', fontWeight: 600 } }, `${headerTokens}`),
              h('span', { className: 'mp-hint' }, `${headerPercent}%`)) : null,
            layers.map((layer) => h('div', { key: layer.id, style: { display: 'contents' } },
              h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                h('span', { className: `mp-layer-badge is-${layer.id.toLowerCase()}` }, layer.id),
                h('span', null, labelOf(layer.name, lang)),
                layer.count === 0 ? h('span', { className: 'mp-hint' }, txt('未注入', 'none')) : null),
              h('span', { style: { textAlign: 'right', fontWeight: 600 } }, `${layer.tokens ?? 0}`),
              h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: '90px' } },
                h('span', { className: 'mp-bar', style: { flex: 1 } },
                  h('span', { className: `is-${layer.id.toLowerCase()}`, style: { width: `${Math.max(0, Math.min(100, layer.percent ?? 0))}%` } })),
                h('span', { className: 'mp-hint' }, `${layer.percent ?? 0}%`)))))
          : null,
        h('div', { className: 'mp-hint' }, txt(
          '这是按注入文本估算的消耗，用于控制上下文预算；不是模型计费 token 的精确值。',
          'Estimated from the injected text to control the context budget; not an exact billing token count.')))
    }

    function MemoryLookup({ api, lang, onOpen, notify }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [query, setQuery] = useState('')
      const [matches, setMatches] = useState(null)
      const [busy, setBusy] = useState(false)
      async function lookup(event) {
        event.preventDefault()
        const term = query.trim()
        if (!term || busy) return
        setBusy(true)
        setMatches(null)
        try {
          if (/^[\w:-]+$/u.test(term)) {
            try {
              const { item } = await api('items.get', { id: term })
              if (item.id === term) { onOpen(item); return }
            } catch (error) { if (error.code !== 'NOT_FOUND') throw error }
          }
          const hits = await api('items.search', { query: term, status: 'all', limit: 8 })
          setMatches(hits.items)
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }
      return h('form', { className: 'mp-card mp-lookup', onSubmit: lookup },
        h('div', { className: 'mp-toolbar' },
          h('input', { className: 'mp-input', value: query, 'aria-label': txt('记忆编号或关键词', 'Memory ID or keywords'),
            placeholder: txt('全库查找 · 粘贴记忆编号或输入关键词', 'Search the library by memory ID or keyword'),
            onChange: event => { setQuery(event.target.value); setMatches(null) } }),
          h('button', { type: 'submit', className: 'mp-btn', disabled: busy || !query.trim() }, txt('查找或更正记忆', 'Find or correct a memory'))),
        matches && h('div', { className: 'mp-toolbar', 'aria-live': 'polite' }, matches.length
          ? matches.map(item => h('button', { key: item.id, type: 'button', className: 'mp-btn', title: item.id,
            onClick: () => onOpen(item) }, item.title)) : txt('没有找到相关记忆。', 'No matching memories.')))
    }

    function LibraryHeader({ stats, enabled, lang }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const layers = Array.from({ length: 8 }, (_, index) => 'L' + index)
      const counts = layers.map(layer => stats.byLayer?.[layer] ?? 0)
      const max = Math.max(1, ...counts)
      return h('header', { className: 'mp-library-head' },
        h('div', { className: 'mp-library-intro' },
          h('span', { className: 'mp-wordmark', lang: 'en' }, 'IMMUNITY / MEMORY'),
          h('h1', null, txt('记忆库', 'Memory library')),
          h('div', { className: 'mp-library-meta' },
            h('span', { className: 'mp-live', 'data-enabled': enabled }, enabled ? txt('已启用', 'Enabled') : txt('已停用', 'Disabled')),
            h('span', null, txt('记忆', 'Memories') + ' ' + (stats.memories ?? 0)),
            h('span', null, txt('记事', 'Notes') + ' ' + (stats.notes ?? 0)),
            stats.byStatus?.conflicted > 0 && h('span', { className: 'mp-conflict' }, txt('待处理冲突', 'Conflicts') + ' ' + stats.byStatus.conflicted))),
        h('figure', { className: 'mp-layer-chart' },
          h('figcaption', null, h('span', null, txt('分层分布', 'Entries by layer')), h('b', null, txt('共 ', 'Total ') + (stats.total ?? 0))),
          h('ol', null, layers.map((layer, index) => h('li', { key: layer, title: layer + ' · ' + counts[index],
            style: { '--level': counts[index] / max, '--order': index } },
            h('span', { className: 'mp-layer-plot', 'aria-hidden': true }, h('i', null)),
            h('span', { className: 'mp-layer-tick' }, layer), h('span', { className: 'mp-layer-value' }, counts[index]))))))
    }

    function MemorySettingsPage() {
      const [boot, setBoot] = useState(null)
      const [loadError, setLoadError] = useState('')
      const [tab, setTab] = useState('memory')
      const [notebookView, setNotebookView] = useState(null)
      const [opened, setOpened] = useState({ item: null, number: 0 })
      const [toast, setToast] = useState(null)
      const [themeCss, setThemeCss] = useState('')
      const workview = useRef(null)
      const leaving = useRef(null)
      const toastTimer = useRef(null)
      const pendingNavigation = useRef(Promise.resolve())

      const lostAccess = useCallback((error) => {
        setBoot(null)
        setLoadError(error.message)
      }, [])
      const loadNavigation = useCallback((storageIdentity) => pendingNavigation.current.catch(() => {})
        .then(() => api('notebooks.navigation.get', { storageIdentity })), [])
      const saveNavigation = useCallback((params) => {
        const pending = pendingNavigation.current.catch(() => {}).then(() => api('notebooks.navigation.save', params))
        pendingNavigation.current = pending
        return pending
      }, [])

      const notify = useCallback((text, kind) => {
        setToast(previous => ({ text, kind: kind ?? 'info', sequence: (previous?.sequence ?? 0) + 1 }))
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 3600)
      }, [])

      const refreshBoot = useCallback(async () => {
        try {
          const value = await api('bootstrap')
          setBoot(value)
          setLoadError('')
          return value
        } catch (error) {
          if (accessDenied(error)) lostAccess(error)
          else setLoadError(error.message)
          return null
        }
      }, [lostAccess])

      useEffect(() => {
        let alive = true
        api('bootstrap')
          .then((value) => {
            if (alive) setBoot(value)
          })
          .catch((error) => {
            if (alive) setLoadError(error.message)
          })
        return () => {
          alive = false
        }
      }, [])

      const lang = resolveLang(boot?.settings)
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const appearance = boot?.settings?.ui?.appearance ?? 'endfield-auto'
      const wantsTheme = Boolean(boot) && appearance !== 'host'
      useEffect(() => {
        if (!wantsTheme) return
        let alive = true
        loadTheme().then(css => { if (alive) setThemeCss(css) }).catch(() => {})
        return () => { alive = false }
      }, [wantsTheme])
      useEffect(() => () => {
        leaving.current?.cancel()
        clearTimeout(toastTimer.current)
      }, [])
      const themed = wantsTheme && Boolean(themeCss)
      function changeTab(next, prepare) {
        leaving.current?.cancel()
        leaving.current = null
        const switchView = () => { prepare?.(); setTab(next) }
        if (next === tab || !themed || !workview.current?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          switchView()
          return
        }
        const animation = workview.current.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-3px)' }],
          { duration: 100, easing: 'cubic-bezier(.7,0,.2,1)', fill: 'forwards' })
        leaving.current = animation
        animation.onfinish = () => {
          if (leaving.current !== animation) return
          leaving.current = null
          animation.cancel()
          switchView()
        }
      }

      if (boot === null) {
        return h('div', { className: 'mp-root' },
          h('div', { className: 'mp-head' },
            h('div', null,
              h('div', { className: 'mp-title' }, txt('记忆', 'Memory')),
              h('div', { className: 'mp-sub' }, loadError === ''
                ? txt('正在读取记忆库…', 'Loading the memory store…')
                : txt(`无法连接宿主接口：${loadError}`, `Cannot reach the host: ${loadError}`)))))
      }

      const settings = boot.settings
      const openEntry = item => {
        const structured = item.record || item.type === 'note'
        changeTab(structured ? 'notebooks' : 'memory', () => {
          setNotebookView(structured ? item.record?.state === 'candidate' ? 'review'
            : boot.notebookViews?.find(view => view.id === item.notebook)?.id ?? 'reference' : null)
          setOpened(previous => ({ item, number: previous.number + 1 }))
        })
      }
      const openId = id => api('items.get', { id }).then(({ item }) => openEntry(item)).catch(error => notify(error.message, 'error'))
      const stats = boot.stats ?? {}
      const storageIdentity = boot.storage?.path ?? settings.storage?.dir ?? ''
      const tabs = [
        { id: 'memory', label: txt('记忆', 'Memories'), count: stats.memories ?? 0 },
        { id: 'notebooks', label: txt('记事本', 'Notebooks') },
        { id: 'diff', label: txt('变更', 'Changes') },
        { id: 'usage', label: txt('用量', 'Usage') },
        { id: 'audit', label: txt('审计', 'Audit'), count: boot.hook?.stats?.pending ?? 0 },
        { id: 'consolidate', label: txt('固化', 'Consolidate'), count: boot.consolidation?.candidates?.length ?? 0 },
        { id: 'settings', label: txt('设置', 'Settings') },
        { id: 'maintenance', label: txt('维护', 'Maintenance') },
      ]

      const navigation = h('nav', { className: 'mp-tabs mp-main-tabs', 'aria-label': txt('记忆库导航', 'Library navigation') },
        tabs.map(entry => h('button', { key: entry.id, type: 'button', 'aria-current': tab === entry.id ? 'page' : undefined,
          className: 'mp-tab' + (tab === entry.id ? ' is-active' : ''),
          onClick: () => changeTab(entry.id, () => { setOpened({ item: null, number: 0 }); setNotebookView(null) }),
        }, entry.label, entry.count === undefined ? null : h('span', { className: 'mp-nav-count' }, ' ' + entry.count))))
      const injection = h(InjectionCard, { api, lang, boot, notify, onChanged: refreshBoot, onOpenId: openId })
      return h('div', { className: themed ? 'mp-root mp-endfield' : 'mp-root', 'data-tone': themed ? appearance.slice(9) : undefined },
        themed && h('style', null, themeCss),
        themed ? h(LibraryHeader, { stats, enabled: settings.enabled, lang }) : h('div', { className: 'mp-head' },
          h('div', null,
            h('div', { className: 'mp-title' }, txt('记忆', 'Memory')),
            h('div', { className: 'mp-sub' }, txt(
              '跨会话记住偏好、事实与决定；模型通过 memory_* 工具读写，你在这里查看和修改。',
              'Keeps preferences, facts and decisions across sessions. The model reads and writes through memory_* tools; you curate them here.',
            ))),
          h('div', { className: 'mp-badges' },
            h('span', { className: 'mp-badge' }, `${txt('总计', 'total')} ${stats.total ?? 0}`),
            h('span', { className: 'mp-badge' }, `${txt('记忆', 'memories')} ${stats.memories ?? 0}`),
            h('span', { className: 'mp-badge' }, `${txt('记事', 'notes')} ${stats.notes ?? 0}`),
            stats.byStatus?.conflicted > 0
              ? h('span', { className: 'mp-badge', style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)' } },
                `${txt('冲突', 'conflicts')} ${stats.byStatus.conflicted}`)
              : null,
            h('span', { className: 'mp-badge' }, settings.enabled ? txt('已启用', 'enabled') : txt('已停用', 'disabled')))),
        themed && navigation,
        h(MemoryLookup, { api, lang, notify, onOpen: openEntry }),
        themed ? h('details', { className: 'mp-context-drawer' },
          h('summary', null, txt('注入预估与最近会话', 'Prompt estimate and recent session')), injection) : injection,
        !themed && navigation,
        toast === null ? null : h('div', { key: 'notice-' + toast.sequence, className: `mp-toast mp-notification${toast.kind === 'error' ? ' is-error' : ''}`,
          role: toast.kind === 'error' ? 'alert' : 'status' }, toast.text),
        h('div', { key: tab, ref: workview, className: 'mp-workview' }, tab === 'memory'
          ? h(ItemBrowser, {
            key: tab + opened.number, initialItem: opened.item,
            api,
            lang,
            settings,
            kind: tab,
            notify,
            onChanged: refreshBoot,
          })
          : null,
        tab === 'notebooks'
          ? h(StructuredNotebooks, { key: storageIdentity + '/' + opened.number, api, lang, views: boot.notebookViews ?? [], initialView: notebookView, initialId: opened.item?.id,
            storageIdentity, loadNavigation, saveNavigation, onAccessLost: lostAccess, notify, onChanged: refreshBoot })
          : null,
        tab === 'settings'
          ? h(SettingsPanel, {
            api,
            lang,
            boot,
            notify,
            onSaved: refreshBoot,
          })
          : null,
        tab === 'diff'
          ? h(DiffPanel, { api, lang, notify })
          : null,
        tab === 'usage'
          ? h(UsagePanel, { api, lang, boot, notify })
          : null,
        tab === 'audit'
          ? h(AuditPanel, { api, lang, boot, notify, onChanged: refreshBoot,
            onOpenNotebookReview: () => changeTab('notebooks', () => { setNotebookView('review'); setOpened({ item: null, number: 0 }) }) })
          : null,
        tab === 'consolidate'
          ? h(ConsolidationPanel, { api, lang, boot, notify, onChanged: refreshBoot })
          : null,
        tab === 'maintenance'
          ? h(MaintenancePanel, { api, lang, boot, notify, onChanged: refreshBoot })
          : null),
      )
    }

    const RECORD_LABELS = {
      rule: ['规则', 'Rule'], preference: ['偏好', 'Preference'], fact: ['事实', 'Fact'],
      decision: ['决定', 'Decision'], todo: ['待办', 'To-do'], project: ['项目概况', 'Project overview'],
      process: ['过程笔记', 'Process note'], skill: ['技能', 'Skill'], asset: ['资产', 'Asset'],
      persona: ['角色画像', 'Person profile'], event: ['事件观点', 'Event and perspective'],
      pitfall: ['踩坑笔记', 'Pitfall'], problem: ['现象或报错', 'Symptom or error'],
      cause: ['根因', 'Root cause'], solution: ['解决办法', 'Solution'], prevention: ['预防措施', 'Prevention'],
      name: ['姓名或角色', 'Name or role'], observations: ['观察', 'Observations'], eventName: ['事件', 'Event'],
      observation: ['观察到的情况', 'Observation'], opinion: ['观点', 'Perspective'], opinionBy: ['观点归属', 'Perspective by'],
      occurredAt: ['发生时间', 'Occurred at'],
      global: ['全局', 'Global'], session: ['会话', 'Session'],
      planned: ['计划中', 'Planned'], active: ['进行中', 'In progress'], blocked: ['受阻', 'Blocked'],
      done: ['已完成', 'Done'], archived: ['已归档', 'Archived'],
      when: ['触发条件', 'When'], action: ['动作', 'Action'], verify: ['完成检查', 'Verification'],
      exceptions: ['例外', 'Exceptions'], value: ['值', 'Value'], subject: ['对象', 'Subject'],
      attribute: ['属性', 'Attribute'], unit: ['单位', 'Unit'], context: ['背景', 'Context'],
      choice: ['选项', 'Choice'], rationale: ['理由', 'Rationale'], revisitWhen: ['复核条件', 'When to revisit'],
      doneWhen: ['完成条件', 'Completion criteria'], dependsOn: ['依赖键', 'Dependency keys'],
      goal: ['目标', 'Goal'], status: ['状态', 'Status'], next: ['下一步', 'Next steps'],
      blockers: ['阻塞', 'Blockers'], parentKey: ['父项目键', 'Parent project key'],
      result: ['结果', 'Result'], artifactKeys: ['产物键', 'Artifact keys'], triggers: ['适用任务', 'Triggers'],
      excludes: ['排除条件', 'Exclusions'], prerequisites: ['前置条件', 'Prerequisites'],
      steps: ['有序步骤', 'Ordered steps'], checks: ['验收项', 'Checks'], assetKeys: ['资产键', 'Asset keys'],
      locatorKind: ['位置类型', 'Locator type'], locator: ['位置', 'Locator'], usage: ['用法', 'Usage'],
      inline_script: ['存入资产的脚本', 'Stored script'], sourceText: ['完整脚本原文', 'Complete script source'],
      inputs: ['所需输入', 'Inputs'], check: ['核验方法', 'Check'], versionHint: ['版本或 SHA-256 指纹', 'Version or SHA-256 fingerprint'],
    }

    function LegacyReviewHints({ hint, lang, compact = false }) {
      const src = hint?.sourceHint
      const audit = hint?.auditHint
      if (!src && !audit && !hint?.itemDigest) return null
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const workspace = src?.workspace ? [txt('建议工作区', 'Suggested workspace'), src.workspace] : null
      const read = [
        workspace,
        src?.workspaceConflict ? [txt('工作区', 'Workspace'), txt('现有归属与会话记录冲突', 'Stored workspace differs from the session log')] : null,
        src?.sessionId ? [txt('会话', 'Session'), src.sessionId] : null,
        src?.seq != null ? [txt('事件序号', 'Event sequence'), src.seq] : null,
        src?.verification ? [txt('原话核验', 'Quote verification'), src.verification === 'verified'
          ? txt('引文与原消息一致', 'Quote matches the original message') : txt('引文尚未与原消息核对', 'Quote not yet verified against the original message')] : null,
        !compact && audit?.at ? [txt('历史审计', 'Audit history'),
          [audit.at, audit.itemVersion == null ? null : `r${audit.itemVersion}`].filter(Boolean).join(' · ')] : null,
        !compact && hint?.itemDigest ? [txt('原记录摘要值', 'Source record digest'), hint.itemDigest] : null,
      ].filter(Boolean)
      return read.length ? h('dl', { className: 'mp-sub', 'aria-label': txt('历史来源线索', 'Historical source hints') },
        ...read.flatMap(([label, value]) => [h('dt', { key: label }, label), h('dd', { key: label + '-value' }, value)])) : null
    }

    function RecordForm({ api, lang, schema, source, kind, parent, onClose, onSaved }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const label = (name) => RECORD_LABELS[name]?.[lang === 'zh' ? 0 : 1] ?? name
      const existing = source?.record?.pendingRevision ?? source?.record
      const [type, setType] = useState(existing?.kind ?? kind)
      const [scope, setScope] = useState(existing?.scope ?? 'project')
      const suggestedWorkspace = source?.legacyReview?.sourceHint?.workspaceConflict
        ? undefined : source?.legacyReview?.sourceHint?.workspace
      const [workspace, setWorkspace] = useState(source?.workspace ?? suggestedWorkspace ?? parent?.workspace ?? '')
      const [projectId, setProjectId] = useState(existing?.projectId ?? parent?.record?.projectId ?? '')
      const [key, setKey] = useState(existing?.key ?? '')
      const [summary, setSummary] = useState(existing?.summary ?? source?.title ?? '')
      const [ttl, setTtl] = useState(String(existing?.ttlDays ?? source?.ttlDays ?? ''))
      const [refs, setRefs] = useState((existing?.evidenceRefs ?? []).join('\n'))
      const [quote, setQuote] = useState('')
      const [reason, setReason] = useState('')
      const [fields, setFields] = useState(existing?.payload
        ?? (kind === 'pitfall' ? source?.pitfall : undefined)
        ?? (parent ? { parentKey: parent.record.key } : {}))
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [intent] = useState(() => globalThis.crypto?.randomUUID?.() ?? `panel-${Date.now()}-${Math.random()}`)
      const def = schema.$defs[type]
      const note = ['project', 'process', 'skill', 'asset', 'persona', 'event', 'pitfall'].includes(type)
      const lines = (value) => String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
      const field = (id, title, value, onChange, props = {}) => h('label', { className: 'mp-field', key: id },
        h('span', null, title),
        h(props.multiline ? 'textarea' : 'input', {
          className: props.multiline ? 'mp-textarea' : 'mp-input',
          value, onChange: (event) => onChange(event.target.value), disabled: props.disabled,
          'aria-label': title,
          'aria-invalid': error?.path === id || undefined,
          type: props.inputType ?? 'text', rows: props.multiline ? 3 : undefined,
        }),
        error?.path === id ? h('span', { role: 'alert', className: 'mp-sub' }, error.message) : null)
      const select = (name, title, value, onChange, values, disabled = false) => h('label', { className: 'mp-field', key: name },
        h('span', null, title),
        h('select', { className: 'mp-select', value, disabled, onChange: (event) => onChange(event.target.value) },
          values.map((choice) => h('option', { key: choice, value: choice },
            name === '/record/scope' && choice === 'project' ? txt('项目', 'Project') : label(choice)))))
      const location = { workspace: workspace.trim(), projectId: projectId.trim() || undefined }
      const readDef = (property) => property.$ref ? schema.$defs[property.$ref.split('/').at(-1)] : property
      async function attest() {
        setBusy(true)
        setError(null)
        try {
          const result = await api('records.evidence', { ...location, quote, reason })
          setRefs((previous) => [...lines(previous), result.evidenceRef].join('\n'))
          setQuote('')
          setReason('')
        } catch (failure) {
          setError(failure)
        } finally { setBusy(false) }
      }
      async function save() {
        setBusy(true)
        setError(null)
        try {
          const payload = {}
          for (const [name, definition] of Object.entries(def.properties)) {
            const property = readDef(definition)
            const raw = fields[name] ?? ''
            if (name === 'sourceText' && fields.locatorKind !== 'inline_script') continue
            if (raw === '' && !def.required.includes(name)) continue
            if (property.type === 'array') payload[name] = Array.isArray(raw) ? raw : lines(raw)
            else if (type === 'fact' && name === 'value') {
              try {
                const scalar = JSON.parse(raw)
                payload[name] = typeof scalar === 'number' || typeof scalar === 'boolean' ? scalar : String(raw)
              } catch { payload[name] = String(raw) }
            } else payload[name] = name === 'sourceText' ? String(raw) : String(raw).trim()
          }
          const record = { schemaVersion: 2, kind: type, key: key.trim(), summary: summary.trim(), scope,
            evidenceRefs: lines(refs), payload }
          const input = { ...location, record, mutationId: intent,
            ...(note ? {} : { ttlDays: Number(ttl) }),
            ...(source ? { expectedRevision: existing?.revision ?? source.version } : {}) }
          const result = source == null ? await api('items.create', input)
            : existing == null ? await api('records.convert', { id: source.id, ...input })
              : await api('items.update', { id: source.id, patch: input })
          await onSaved(result.itemId, result.state)
        } catch (failure) {
          setError(failure)
        } finally { setBusy(false) }
      }
      return h('div', { className: 'mp-panel' },
        h('h3', null, source ? txt('编辑记录', 'Edit record') : txt('新建结构化记录', 'New structured record')),
        source?.legacyReview ? h(LegacyReviewHints, { hint: source.legacyReview, lang }) : null,
        error ? h('p', { role: 'alert', className: 'mp-sub' }, [error.path, error.message].filter(Boolean).join(' · ')) : null,
        select('/record/kind', txt('种类', 'Kind'), type, (value) => {
          setType(value)
          setFields({})
          if (['project', 'process', 'persona', 'event'].includes(value)) setScope('project')
        }, schema.properties.kind.enum.filter((candidate) => source == null || existing != null
          || ['project', 'process', 'skill', 'asset', 'persona', 'event', 'pitfall'].includes(candidate)), existing != null || parent != null),
        select('/record/scope', txt('作用域', 'Scope'), scope, setScope,
          scope === 'session' ? ['session'] : ['project', 'global'],
          source != null || parent != null || ['project', 'process', 'persona', 'event'].includes(type)),
        field('/workspace', txt('工作区', 'Workspace'), workspace, setWorkspace),
        field('/projectId', txt('项目 ID（工作区有多重绑定时）', 'Project ID (for workspaces with multiple bindings)'), projectId, setProjectId),
        field('/record/key', txt('稳定键', 'Stable key'), key, setKey, { disabled: existing != null }),
        field('/record/summary', txt('摘要', 'Summary'), summary, setSummary),
        ...Object.entries(def.properties).map(([name, definition]) => {
          if (name === 'sourceText' && fields.locatorKind !== 'inline_script') return null
          const property = readDef(definition)
          const id = '/record/payload/' + name
          const value = fields[name] ?? ''
          const saveField = (next) => setFields({ ...fields, [name]: next })
          const title = label(name === 'event' ? 'eventName' : name)
          return property.enum ? select(id, title, value, saveField, ['', ...property.enum]) :
            field(id, title, Array.isArray(value) ? value.join('\n') : value, saveField,
              { multiline: property.type === 'array' || ['sourceText', 'observation', 'opinion', 'problem', 'cause', 'solution', 'prevention'].includes(name),
                disabled: name === 'parentKey' && (parent != null || existing != null) })
        }),
        !note ? field('/ttlDays', txt('保鲜期（天）', 'TTL (days)'), ttl, setTtl, { inputType: 'number' }) : null,
        field('/record/evidenceRefs', txt('证据引用（每行一个）', 'Evidence references (one per line)'), refs, setRefs, { multiline: true }),
        h('details', null,
          h('summary', null, txt('登记人工证据', 'Record human evidence')),
          field('/quote', txt('核验过的支持原话', 'Verified supporting quote'), quote, setQuote, { multiline: true }),
          field('/reason', txt('核验理由', 'Verification reason'), reason, setReason),
          h('button', { type: 'button', className: 'mp-btn', disabled: busy || !quote.trim() || !reason.trim(), onClick: attest },
            txt('签发证据引用', 'Issue evidence reference'))),
        h('div', { className: 'mp-toolbar' },
          h('button', { type: 'button', className: 'mp-btn is-primary', disabled: busy, onClick: save }, txt('提交记录', 'Submit record')),
          h('button', { type: 'button', className: 'mp-btn', onClick: onClose }, txt('关闭', 'Close'))))
    }

    const NOTEBOOK_STATUS = {
      active: ['使用中', 'Active'], candidate: ['待审核', 'Pending approval'], needsReview: ['待整理', 'Needs review'],
      blocked: ['标识冲突', 'ID conflict'], rejected: ['已驳回', 'Rejected'], revoked: ['已撤回', 'Revoked'],
      conflicted: ['有冲突', 'Conflicted'],
      archived: ['已归档', 'Archived'], expired: ['已过期', 'Expired'], verified: ['证据已核验', 'Evidence verified'],
      unknown: ['证据待核验', 'Evidence unverified'], stale: ['证据已失效', 'Evidence stale'],
      observation: ['观察记录', 'Observation'], proposal: ['候选提案', 'Proposal'], reviewer: ['人工采纳', 'Human approved'],
      evidence: ['有证据支持', 'Evidence supported'], user: ['用户', 'User'], agent: ['智能体', 'Agent'],
      tool: ['工具', 'Tool'], artifact: ['产物', 'Artifact'],
      system: ['系统', 'System'], import: ['导入', 'Imported'], legacy: ['历史记录', 'Historical record'],
      migration: ['旧版记录迁入', 'Migrated from an older record'], originalQuote: ['引文与原消息一致', 'Quote matches the original message'],
      unverifiedQuote: ['引文尚未与原消息核对', 'Quote not yet verified against the original message'],
      project: ['缺少项目归属', 'Project missing'], location: ['缺少资料位置', 'Location missing'],
      collision: ['记录标识重复', 'Duplicate record IDs'],
    }

    function NotebookMetadata({ item, record, lang }) {
      const trusted = record?.verification ?? item.verification
      const authority = record?.authority ?? item.authority
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const label = (name) => NOTEBOOK_STATUS[name]?.[lang === 'zh' ? 0 : 1]
      const kind = record?.kind ?? item.kind ?? item.migration?.kind ?? (item.pitfall ? 'pitfall' : null)
      const hasInsight = ['event', 'persona'].includes(kind)
      const state = record?.state ?? (item.migration?.needsReview ? 'needsReview' : item.state)
      const source = record === item.record?.pendingRevision && record?.actor ? record.actor
        : item.migration ? 'migration' : item.source?.kind ?? item.sourceKind ?? (item.reviewType === 'legacy' ? 'legacy' : null)
      const confidence = item.source?.confidence ?? item.confidence
      const status = state === 'active' && item.status && item.status !== 'active' ? item.status : state ?? item.status
      const historicalQuote = item.historicalQuoteVerified ?? item.migration?.origins?.some((origin) => origin.verification === 'verified')
      const badges = [RECORD_LABELS[kind]?.[lang === 'zh' ? 0 : 1], label(status),
        label(source) ? txt(`来源：${label(source)}`, `Source: ${label(source)}`) : null,
        hasInsight ? label('observation') : label(authority), label(trusted),
        source === 'migration' && historicalQuote != null ? label(historicalQuote ? 'originalQuote' : 'unverifiedQuote') : null,
        Number.isFinite(confidence) ? txt(`来源置信度 ${Math.round(confidence * 100)}%`, `Source confidence ${Math.round(confidence * 100)}%`) : null]
      return h('div', { className: 'mp-toolbar' },
        [...new Set(badges.filter(Boolean))].map((value) => h('span', { key: value, className: 'mp-chip' }, value)))
    }

    function isPitfallNote(item) {
      return item?.pitfall != null || item?.notebook === 'pitfall' || item?.migration?.category === 'pitfall'
    }

    function NotebookDetails({ item, record, lang, onOpen }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const pending = record != null && record === item.record?.pendingRevision
      const evidence = pending ? item.pendingEvidence : item.evidence
      const quote = pending ? record.quote : item.source?.quote
      const sessionId = pending ? record.sessionId : item.source?.sessionId
      const recheckLabels = {
        verified: txt('已重新核对来源', 'Source rechecked'),
        missing: txt('原始来源缺失', 'Original source missing'),
        changed: txt('原始来源已变化', 'Original source changed'),
        unavailable: txt('暂时无法复核来源', 'Source recheck unavailable'),
      }
      const payload = record?.payload ?? (isPitfallNote(item) && item.pitfallStructured !== true
        ? {} : item.pitfall ?? item.migration?.payload ?? {})
      const location = [record?.projectId ?? item.migration?.projectId, item.workspace].filter(Boolean)
      const locations = [...new Map(location.map((value) => [value.replaceAll('\\', '/'), value])).values()]
      const assetStatus = {
        verified: txt('资料指纹已核对', 'Asset fingerprint verified'),
        stale: txt('资料指纹已变化', 'Asset fingerprint changed'),
        missing: txt('找不到资料', 'Asset missing'),
        unknown: txt('资料位置或版本待核验', 'Asset location or version unverified'),
      }[item.asset?.status]
      const fields = Object.entries(payload).flatMap(([key, value]) => {
        if (value == null || value === '' || (Array.isArray(value) && value.length === 0) || key === 'parentKey') return []
        const label = RECORD_LABELS[key === 'event' ? 'eventName' : key]?.[lang === 'zh' ? 0 : 1]
        if (!label) return []
        const content = Array.isArray(value)
          ? h(key === 'steps' ? 'ol' : 'ul', null, value.map((entry, index) => h('li', { key: index }, String(entry))))
          : key === 'status' ? RECORD_LABELS[value]?.[lang === 'zh' ? 0 : 1] ?? String(value) : String(value)
        return [h('dt', { key }, label), h('dd', { key: key + '-value' }, content)]
      })
      const refs = [...new Set([...(item.refs ?? []), item.migration?.detailOf].filter((ref) => ref && ref !== item.id))]
      return h(React.Fragment, null,
        h('h3', { className: 'mp-title' }, record?.summary ?? item.title),
        h(NotebookMetadata, { item, record, lang }),
        locations.length > 0 ? h('div', { className: 'mp-sub' }, locations.join(' · ')) : null,
        fields.length > 0 ? h('dl', { className: 'mp-note-fields' }, fields) : null,
        !record && fields.length === 0 ? h('p', { className: 'mp-note-content' }, item.content) : null,
        !record && fields.length > 0 ? h('details', null, h('summary', null, txt('原笔记', 'Original note')),
          h('p', { className: 'mp-note-content' }, item.content)) : null,
        item.asset ? h('div', { className: 'mp-sub' }, [assetStatus, item.asset.fingerprint, item.asset.checkedAt].filter(Boolean).join(' · ')) : null,
        item.legacyReview ? h(LegacyReviewHints, { hint: item.legacyReview, lang }) : null,
        refs.length > 0 ? h('div', { className: 'mp-toolbar' },
          h('span', null, txt('关联笔记', 'Linked notes')),
          refs.map((ref) => h('button', { key: ref, type: 'button', className: 'mp-note-link', onClick: () => onOpen(ref) }, ref))) : null,
        h('details', null, h('summary', null, txt('来源与修订', 'Source and revisions')),
          h('p', { className: 'mp-sub' }, [item.id, record?.revision != null ? `r${record.revision}` : null].filter(Boolean).join(' · ')),
          sessionId ? h('p', { className: 'mp-sub' }, txt(`会话 ${sessionId}`, `Session ${sessionId}`)) : null,
          quote ? h(React.Fragment, null, h('div', { className: 'mp-sub' }, txt('保存的原话', 'Saved excerpt')),
            h('blockquote', { className: 'mp-note-content' }, quote)) : null,
          item.migration?.origins?.length ? h('ul', null, item.migration.origins.map((origin, index) => h('li', { key: index },
            [origin.id, origin.sessionId, origin.seq != null ? txt(`事件 ${origin.seq}`, `Event ${origin.seq}`) : null,
              origin.verification === 'verified' ? txt('引文与原消息一致', 'Quote matches the original message') : txt('引文尚未与原消息核对', 'Quote not yet verified against the original message')]
              .filter(Boolean).join(' · ')))) : null,
          evidence?.evidence?.length ? h('ul', null, evidence.evidence.map((entry) => h('li', { key: entry.ref },
            h('span', { className: 'mp-sub' }, [NOTEBOOK_STATUS[entry.role]?.[lang === 'zh' ? 0 : 1],
              recheckLabels[entry.recheck], entry.at, entry.ref].filter(Boolean).join(' · ')),
            entry.quote && entry.quote !== quote ? h(React.Fragment, null,
              entry.recheck !== 'verified' ? h('div', { className: 'mp-sub' }, txt('保存的摘录', 'Saved excerpt')) : null,
              h('blockquote', { className: 'mp-note-content' }, entry.quote)) : null))) : null,
          evidence?.missingEvidence?.length ? h('p', { className: 'mp-sub' },
            txt('部分证据引用无法读取', 'Some evidence references are unavailable')) : null,
          item.record?.history?.length ? h('details', null, h('summary', null, txt('修订历史', 'Revision history')),
            h('pre', { className: 'mp-note-content' }, JSON.stringify(item.record.history, null, 2))) : null))
    }

    function NotebookReviewNeeds({ item, lang, compact = false }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      return h(React.Fragment, null,
        item.collision?.rows ? h('div', { className: 'mp-sub' }, txt(
          `${item.collision.rows} 条记录使用同一 ID`, `${item.collision.rows} rows share this ID`)) : null,
        item.missing?.length ? h('div', { className: 'mp-sub' }, item.missing.map((field) => field === 'evidence'
          ? txt('缺少核验证据', 'Verified evidence missing') : NOTEBOOK_STATUS[field]?.[lang === 'zh' ? 0 : 1])
          .filter(Boolean).join(' · ')) : null,
        h(LegacyReviewHints, { hint: item, lang, compact }))
    }

    function NoteVisibility({ item, api, lang, storageIdentity, onRefresh, notify }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const labels = { inherit: txt('跟随项目隔离开关', 'Use the project isolation setting'),
        shared: txt('允许其他项目读取', 'Allow other projects to read'), private: txt('始终仅所属项目可读', 'Always limit reading to the owner project') }
      const effective = { shared: txt('同一配置下的项目', 'Across projects in this profile'),
        private: txt('仅所属项目', 'Owner project only'), session: txt('仅创建这条笔记的会话', 'Original session only'),
        restricted: txt('受限', 'Restricted') }
      const owner = item.ownerProjectId || (item.ownerKind === 'general' ? txt('通用', 'General') : txt('未确认', 'Unconfirmed'))
      const value = draft ?? item.visibility
      const changed = value !== item.visibility
      const editable = item.visibilityEditable === true && storageIdentity && Object.hasOwn(labels, item.visibility)
        && Number.isSafeInteger(item.version)
      const kind = item.record?.kind ?? item.kind ?? item.migration?.kind
      const reason = item.visibilityEditable === true ? txt('请刷新列表后再调整。', 'Refresh the list before editing.')
        : item.status === 'archived' ? txt('已归档的记录不支持调整共享范围。', 'Archived entries do not support sharing changes.')
        : kind === 'project' ? txt('项目概况记录本项目的目标和进展，仅供所属项目读取。', 'Project overviews describe their own project and stay within it.')
        : item.ownerKind === 'unconfirmed' ? txt('项目归属未确认，暂不开放共享设置。', 'Sharing settings are unavailable until ownership is confirmed.')
        : item.effectiveVisibility === 'session' ? txt('会话记录仅供原会话读取。', 'Session entries stay within their original session.')
        : txt('此条目的共享范围由记忆插件管理。', 'The plugin manages sharing for this entry.')
      async function save() {
        if (!editable || !changed || busy) return
        setBusy(true)
        setError('')
        try {
          await api('notes.visibility.save', { storageIdentity, id: item.id ?? item.itemId, visibility: value,
            expectedVersion: item.version, expectedVisibility: item.visibility })
          setDraft(null)
          await onRefresh()
        } catch (err) {
          if (err.code === 'REVISION_CONFLICT') {
            setDraft(null)
            notify?.(err.message, 'error')
            await onRefresh()
          } else setError(err.message)
        } finally { setBusy(false) }
      }
      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-sub' }, txt(`所属项目：${owner}`, `Owner: ${owner}`)),
        h('div', { className: 'mp-sub' }, txt('读取范围：', 'Effective scope: ') + (effective[item.effectiveVisibility] ?? txt('未确认', 'Unconfirmed'))),
        editable ? h('div', { className: 'mp-toolbar' },
          h('label', null, txt('共享设置：', 'Visibility: '), h('select', { className: 'mp-select', value, disabled: busy,
            'aria-label': txt(`设置 ${item.title} 的可见性`, `Visibility for ${item.title}`),
            onChange: event => { setDraft(event.target.value); setError('') } },
          Object.entries(labels).map(([mode, label]) => h('option', { key: mode, value: mode }, label)))),
          changed ? h('button', { className: 'mp-btn', type: 'button', disabled: busy, onClick: save }, txt('保存共享设置', 'Save visibility')) : null) : h('div', { className: 'mp-sub' }, txt('共享设置（只读）：', 'Sharing (read-only): ') + reason),
        changed && value === 'shared' ? h('p', { role: 'status', className: 'mp-hint' }, txt(
          '保存后，本配置内的其他项目可检索并读取这条记事；归属不变。',
          'After saving, other projects in this profile can find and read this note. Its owner stays the same.')) : null,
        changed && value === 'inherit' ? h('p', { role: 'status', className: 'mp-hint' }, txt(
          '继承后，可见范围随项目隔离开关变化；关闭隔离时可能跨项目可读。',
          'Inherited visibility follows project isolation. Turning isolation off can make this note readable across projects.')) : null,
        error ? h('p', { role: 'alert' }, error) : null)
    }

    function NotebookList({ api, lang, view, parentId, version, onOpen, action, selected, onSelect, visible = true, storageIdentity, onRefresh, notify }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [keyword, setKeyword] = useState('')
      const [offset, setOffset] = useState(0)
      const [result, setResult] = useState(null)
      const size = 20
      const signature = JSON.stringify([view, parentId, keyword, offset, version])
      const current = result?.signature === signature ? result : null
      useEffect(() => {
        if (!visible) return
        let alive = true
        api('notes.index', { notebook: view, parentId, includeArchived: true, excludeReview: true, keyword, offset, limit: size })
          .then((value) => {
            if (!alive) return
            if (offset !== 0 && offset >= value.total) {
              setOffset(Math.max(0, Math.floor((value.total - 1) / size) * size))
            } else {
              setResult({ ...value, signature })
            }
          })
          .catch((error) => { if (alive) setResult({ signature, error: error.message }) })
        return () => { alive = false }
      }, [api, view, parentId, keyword, offset, signature, visible])
      if (!visible) return null
      const total = current?.total ?? 0
      return h('section', { className: 'mp-panel', 'aria-label': parentId ? txt('项目记录', 'Project entries') : undefined },
        h('div', { className: 'mp-toolbar' },
          h('input', { className: 'mp-input is-grow', value: keyword,
            'aria-label': txt('查找记事', 'Find notes'), placeholder: txt('查找记事', 'Find notes'),
            onChange: (event) => { setKeyword(event.target.value); setOffset(0) } }), action),
        current?.error ? h('p', { role: 'alert' }, current.error) : null,
        current == null ? h('p', { role: 'status', className: 'mp-sub' }, txt('正在读取记录…', 'Loading entries…')) : null,
        current && !current.error && total === 0 ? h('div', { className: 'mp-empty' }, txt('没有匹配的记录。', 'No matching entries.')) : null,
        total > 0 ? h('ul', { className: 'mp-note-list' }, (current.items ?? []).map((item) => {
          const id = item.id ?? item.itemId
          const canOpen = item.state !== 'blocked'
          const record = item.record?.pendingRevision ?? item.record
          const title = record?.summary ?? item.title
          const selectable = onSelect && item.reviewType === 'record' && record?.state === 'candidate'
            && typeof record.scopeId === 'string' && record.scopeId !== '' && Number.isSafeInteger(record.revision)
          const checked = selectable && selected.some((entry) => entry.id === id && entry.expectedRevision === record.revision
            && entry.scopeId === record.scopeId)
          return h('li', { key: id },
            h('div', { className: 'mp-toolbar' },
              selectable ? h('input', { type: 'checkbox', checked,
                disabled: !checked && selected.length >= 50 && !selected.some((entry) => entry.id === id),
                'aria-label': txt(`选择 ${title}`, `Select ${title}`),
                onChange: (event) => onSelect({ id, title, expectedRevision: record.revision, scopeId: record.scopeId, kind: record.kind },
                  event.target.checked) }) : null,
              canOpen ? h('button', { type: 'button', className: 'mp-note-link', onClick: () => onOpen(id, item) }, title) : h('strong', null, title)),
            h(NotebookMetadata, { item, record, lang }),
            h(NoteVisibility, { key: `${id}:${item.version}:${item.visibility}`, item, api, lang, storageIdentity, onRefresh, notify }),
            view === 'review' ? h(NotebookReviewNeeds, { item, lang, compact: true }) : null)
        })) : null,
        total > size ? h('div', { className: 'mp-toolbar' },
          h('button', { type: 'button', className: 'mp-btn', onClick: () => setOffset(offset - size), disabled: offset === 0 },
            txt('上一页', 'Previous')),
          h('span', { className: 'mp-sub', role: 'status' }, `${offset + 1}–${Math.min(offset + size, total)} / ${total}`),
          h('button', { type: 'button', className: 'mp-btn', onClick: () => setOffset(offset + size), disabled: offset + size >= total },
            txt('下一页', 'Next'))) : null)
    }

    function ReviewBatchPanel({ active, api, lang, selected, onSelect, onClear, onCompleted, storageIdentity }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [reason, setReason] = useState('')
      const key = 'dsh-memory-plugin.review-batch:' + storageIdentity
      const [journal, setJournal] = useState(() => {
        try {
          const saved = JSON.parse(window.sessionStorage?.getItem(key) ?? 'null')
          if (typeof saved?.attempt?.batchId === 'string' && Array.isArray(saved.attempt.entries) && Array.isArray(saved.results)) return saved
        } catch { /* storage unavailable */ }
        return null
      })
      const [busy, setBusy] = useState(false)
      const attempt = journal?.attempt
      const results = journal?.results ?? []
      const uncertain = journal?.awaiting === true
      const skills = selected.filter((entry) => entry.kind === 'skill')
      const cannotRetry = ['REVISION_CONFLICT', 'SCOPE_MISMATCH', 'IDEMPOTENCY_CONFLICT', 'SCHEMA_INVALID', 'NOT_FOUND']
      const retry = attempt?.entries.filter(({ id }) => {
        const result = results.find((row) => row.itemId === id)
        return result?.outcome === 'failed' && !cannotRetry.includes(result.errors?.[0]?.code)
      }) ?? []

      function remember(value) {
        setJournal(value)
        try {
          if (value) window.sessionStorage?.setItem(key, JSON.stringify(value))
          else window.sessionStorage?.removeItem(key)
        } catch { /* storage unavailable */ }
      }
      async function submit(request, original) {
        const waiting = { ...original, awaiting: true, error: '' }
        remember(waiting)
        setBusy(true)
        try {
          const response = await api('records.review.batch', request)
          const combined = new Map(waiting.results.map((entry) => [entry.itemId, entry]))
          for (const entry of response.results) combined.set(entry.itemId, entry)
          remember({ ...waiting, results: [...combined.values()], awaiting: false, auditWarning: response.auditWarning })
          onCompleted(response.results)
        } catch (failure) {
          remember({ ...waiting, error: failure.message })
        } finally {
          setBusy(false)
        }
      }
      function begin(action) {
        const request = {
          batchId: globalThis.crypto?.randomUUID?.() ?? `review-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          action, reason: reason.trim(),
          entries: selected.map(({ id, scopeId, expectedRevision, checksPassed }) => ({ id, scopeId, expectedRevision, checksPassed })),
        }
        submit(request, { attempt: { ...request, titles: Object.fromEntries(selected.map((entry) => [entry.id, entry.title])) }, results: [] })
      }
      function resend(onlyFailed) {
        const { titles: _titles, ...request } = attempt
        submit({ ...request, entries: onlyFailed ? retry : request.entries }, journal)
      }
      if (!active || (selected.length === 0 && !attempt)) return null
      const button = (label, run, disabled) => h('button', { type: 'button', className: 'mp-btn', onClick: run, disabled }, label)
      return h('section', { className: 'mp-card mp-panel', 'aria-label': txt('批量审核', 'Batch review') },
        selected.length > 0 ? h(React.Fragment, null,
          h('strong', null, txt(`批量审核 · 已选 ${selected.length} 条`, `Batch review · ${selected.length} selected`)),
          h('label', { className: 'mp-field' }, txt('批量审核理由', 'Batch review reason'),
            h('input', { className: 'mp-input', value: reason, disabled: busy, maxLength: 2000,
              onChange: (event) => setReason(event.target.value) })),
          skills.map((entry) => h('label', { key: entry.id }, h('input', { type: 'checkbox', checked: entry.checksPassed === true,
            disabled: busy, onChange: (event) => onSelect({ ...entry, checksPassed: event.target.checked }, true) }),
          txt(`验收项已通过 · ${entry.title}`, `Acceptance checks passed · ${entry.title}`))),
          h('div', { className: 'mp-toolbar' },
            button(txt('批量采纳', 'Adopt selected'), () => begin('adopt'), busy || uncertain || !reason.trim() || skills.some((entry) => !entry.checksPassed)),
            button(txt('批量驳回', 'Reject selected'), () => begin('reject'), busy || uncertain || !reason.trim()),
            button(txt('清空选择', 'Clear selection'), onClear, busy))) : null,
        attempt ? h('div', { className: 'mp-panel' },
          h('span', { className: 'mp-sub' }, txt(`批次 ${attempt.batchId}`, `Batch ${attempt.batchId}`)),
          busy ? h('span', { role: 'status' }, txt('正在审核…', 'Reviewing…')) : null,
          !busy && uncertain ? h('div', { role: 'alert' }, journal.error || txt('批次结果待确认', 'Batch result pending confirmation')) : null,
          journal.auditWarning ? h('div', { role: 'alert' }, txt('部分失败项的审计未能保存。', 'The audit log could not save some failed entries.')) : null,
          results.length > 0 ? h('ul', { className: 'mp-note-list', 'aria-label': txt('逐项审核结果', 'Review outcomes') },
            results.map((entry) => {
              const failure = entry.errors?.[0]
              const expectedRevision = attempt.entries.find(({ id }) => id === entry.itemId)?.expectedRevision
              return h('li', { key: entry.itemId }, h('strong', null, attempt.titles[entry.itemId] ?? entry.itemId),
                h('div', { className: 'mp-sub' }, failure ? `${failure.code} · ${failure.message} · ${txt('预期', 'Expected')} r${expectedRevision}`
                  : [NOTEBOOK_STATUS[entry.state]?.[lang === 'zh' ? 0 : 1] ?? entry.state,
                    entry.outcome === 'replayed' ? txt('已确认先前结果', 'Previous result confirmed') : null,
                    `r${entry.revision}`].filter(Boolean).join(' · ')))
            })) : null,
          h('div', { className: 'mp-toolbar' },
            uncertain ? button(txt('重新发送同一批次', 'Resend same batch'), () => resend(false), busy) : null,
            !uncertain && retry.length > 0 ? button(txt('重试失败项', 'Retry failed entries'), () => resend(true), busy) : null,
            button(txt('清除批次结果', 'Clear batch results'), () => remember(null), busy))) : null)
    }

    function StructuredNotebooks({ api, lang, views, initialView, initialId, storageIdentity = '', loadNavigation,
      saveNavigation, onAccessLost, notify, onChanged }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [view, setView] = useState(initialView ?? views[0]?.id ?? 'project')
      const [trail, setTrail] = useState(initialId ? [initialId] : [])
      const [reviewEntry, setReviewEntry] = useState(null)
      const [detail, setDetail] = useState(null)
      const [schema, setSchema] = useState(null)
      const [form, setForm] = useState(null)
      const [reason, setReason] = useState('')
      const [checks, setChecks] = useState(false)
      const [busy, setBusy] = useState(false)
      const [version, setVersion] = useState(0)
      const [selected, setSelected] = useState([])
      const navigationEpoch = useRef(0)
      const restoredProject = useRef(null)
      const lastCheckpoint = useRef(null)
      const viewIds = views.map(({ id: key }) => key).join(',')
      const remember = useCallback((category, projectId) => {
        if (!storageIdentity || !saveNavigation) return
        const signature = JSON.stringify([category, projectId ?? null])
        if (lastCheckpoint.current === signature) return
        lastCheckpoint.current = signature
        saveNavigation({ storageIdentity, view: category, ...(projectId && { projectId }) })
          .then(({ saved }) => {
            if (!saved && lastCheckpoint.current === signature) lastCheckpoint.current = null
          })
          .catch((error) => {
            if (lastCheckpoint.current !== signature) return
            lastCheckpoint.current = null
            if (accessDenied(error)) onAccessLost?.(error)
          })
      }, [storageIdentity, saveNavigation, onAccessLost])
      const id = trail.at(-1)
      const current = detail?.item?.id === id ? detail?.item ?? null : null
      const record = current?.record?.pendingRevision ?? current?.record
      const home = view !== 'review' && (detail?.projectHome || (record?.kind === 'project' && record.state === 'active')) ? current : null
      useEffect(() => {
        if (initialView || !storageIdentity || !loadNavigation || navigationEpoch.current !== 0) return
        let alive = true
        loadNavigation(storageIdentity).then((saved) => {
          if (!alive || navigationEpoch.current !== 0 || !saved || ![...viewIds.split(','), 'review'].includes(saved.view)) return
          setView(saved.view)
          const projectId = saved.view === 'project' ? saved.projectId : undefined
          lastCheckpoint.current = JSON.stringify([saved.view, projectId ?? null])
          if (projectId) {
            restoredProject.current = projectId
            setTrail([projectId])
          }
        }).catch((error) => {
          if (alive && navigationEpoch.current === 0 && accessDenied(error)) onAccessLost?.(error)
        })
        return () => { alive = false }
      }, [initialView, storageIdentity, loadNavigation, onAccessLost, viewIds])
      useEffect(() => {
        if (!id) return
        let alive = true
        const epoch = navigationEpoch.current
        const restored = restoredProject.current === id
        api('items.get', { id }).then(({ item, projectHome }) => {
          if (!alive || epoch !== navigationEpoch.current) return
          const validHome = item?.id === id && projectHome === true
          if (restored && !validHome) {
            restoredProject.current = null
            setTrail([])
            remember(view)
            return
          }
          if (view === 'project' && validHome) remember(view, id)
          setDetail({ item, projectHome: validHome })
        }).catch((error) => {
          if (!alive || epoch !== navigationEpoch.current) return
          if (accessDenied(error)) {
            setDetail(null)
            setTrail([])
            onAccessLost?.(error)
            return
          }
          if (restored && ['NOT_FOUND', 'SCOPE_MISMATCH'].includes(error.code)) remember(view)
          else notify(error.message, 'error')
          restoredProject.current = null
          setTrail((previous) => previous.slice(0, -1))
        })
        return () => { alive = false }
      }, [api, id, notify, version, view, remember, onAccessLost])
      useEffect(() => {
        let alive = true
        api('records.form').then((value) => { if (alive) setSchema(value) })
          .catch((error) => { if (alive) notify(error.message, 'error') })
        return () => { alive = false }
      }, [api, notify])
      const selectTrail = (next) => {
        navigationEpoch.current += 1
        restoredProject.current = null
        setTrail(next)
        if (next.at(-1) !== id) setDetail(null)
        setReviewEntry(null)
        setForm(null)
        setReason('')
        setChecks(false)
      }
      const open = (itemId, entry) => {
        const index = trail.indexOf(itemId)
        selectTrail(index < 0 ? [...trail, itemId] : trail.slice(0, index + 1))
        if (entry?.reviewType === 'legacy') setReviewEntry(entry)
      }
      function selectCandidate(entry, checked) {
        setSelected((previous) => {
          if (!checked) return previous.filter((value) => value.id !== entry.id)
          if (!previous.some((value) => value.id === entry.id)) return [...previous, entry]
          return previous.map((value) => value.id === entry.id ? entry : value)
        })
      }
      function batchCompleted(results) {
        const handled = new Set(results.map((entry) => entry.itemId))
        setSelected((previous) => previous.filter((entry) => !handled.has(entry.id)))
        setVersion((previous) => previous + 1)
        void onChanged()
      }
      function refreshVisibility() {
        setVersion(previous => previous + 1)
        return onChanged()
      }
      async function review(action) {
        setBusy(true)
        try {
          await api('records.review', { id, action, reason, checksPassed: checks, expectedRevision: record.revision })
          if (view === 'review') selectTrail([])
          else setReason('')
          setVersion((previous) => previous + 1)
          await onChanged()
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }
      async function saved(itemId, state) {
        if (state === 'candidate' && view !== 'review') {
          setView('review')
          selectTrail([itemId])
          remember('review')
        } else if (itemId !== id) open(itemId)
        else setForm(null)
        setVersion((previous) => previous + 1)
        notify(state === 'candidate' ? txt('已提交审核', 'Submitted for review') : txt('已保存', 'Saved'))
        await onChanged()
      }
      const button = (label, onClick, disabled = false) => h('button', { type: 'button', className: 'mp-btn', onClick, disabled }, label)
      const sessionScoped = record?.scope === 'session'
      const isPitfall = isPitfallNote(current)
      const rawPitfall = isPitfall && !record && current.pitfallStructured !== true
      const editable = current && !sessionScoped && !current.layerImmutable && !current.fixed && !current.consolidated && current.source?.orchestra == null
        && !current.id.startsWith('orch_') && !current.id.startsWith('template:')
      const convertible = editable && current.type === 'note' && !current.pinned && view === 'review'
      const canReview = record != null && (record.state === 'candidate' || (record.authority !== 'observation'
        && (record.state === 'active' || current.record?.history?.some((entry) => entry.state === 'active' && entry.itemStatus === 'active'))))
      const reviewActions = record?.state === 'candidate' ? [['adopt', txt('采纳', 'Adopt')], ['reject', txt('驳回', 'Reject')]]
        : [record?.state === 'active' && ['revoke', txt('撤回', 'Revoke')],
          current?.record?.history?.some((entry) => entry.state === 'active' && entry.itemStatus === 'active')
            && ['rollback', txt('回滚', 'Roll back')]].filter(Boolean)
      const startForm = (value) => {
        navigationEpoch.current += 1
        setForm(value)
      }
      const create = (kind, parent) => startForm({ kind, parent })
      return h('section', { className: 'mp-panel', 'aria-label': txt('记事本目录', 'Notebook catalog') },
        h('nav', { className: 'mp-tabs', 'aria-label': txt('记事本分类', 'Notebook categories') },
          [...views, { id: 'review', name: { zh: '待审核与整理', en: 'Review and organize' } }].map((entry) => h('button', {
            key: entry.id, type: 'button', className: `mp-tab${view === entry.id ? ' is-active' : ''}`,
            'aria-pressed': view === entry.id,
            onClick: () => { setView(entry.id); selectTrail([]); remember(entry.id) },
          }, entry.name[lang] ?? entry.name.en))),
        h(ReviewBatchPanel, { key: storageIdentity, storageIdentity, active: view === 'review', api, lang, selected,
          onSelect: selectCandidate, onClear: () => setSelected([]), onCompleted: batchCompleted }),
        h(NotebookList, { key: view, api, lang, view, version, storageIdentity, onRefresh: refreshVisibility, notify, onOpen: open, visible: id == null && form == null,
          selected, onSelect: view === 'review' ? selectCandidate : undefined,
          action: view === 'review' ? null : view === 'reference'
            ? button(txt('新建参考笔记', 'New reference note'), () => startForm({ mode: 'reference' }))
            : view === 'pitfall' ? button(txt('记录新踩坑', 'Record pitfall'), () => startForm({ mode: 'pitfall' }))
              : button(txt('新建记录', 'New record'), () => create(view), schema?.$defs?.[view] == null) }),
        id && !current ? h('p', { role: 'status', className: 'mp-sub' }, txt('正在读取记录…', 'Loading entry…')) : null,
        current ? h('article', { className: 'mp-card mp-panel mp-notebook-detail' },
          h('div', { className: 'mp-toolbar' },
            record?.parentItemId ? button(txt('返回父项目', 'Back to project'), () => open(record.parentItemId)) : null,
            button(trail.length > 1 ? txt('返回上条记录', 'Back to previous entry') : txt('返回列表', 'Back to list'),
              () => { selectTrail(trail.slice(0, -1)); if (trail.length === 1) remember(view) }),
            editable ? button(rawPitfall ? txt('编辑原文', 'Edit original text') : txt('编辑记录', 'Edit record'),
              () => setForm(record ? { source: current, kind: record.kind }
                : isPitfall && !rawPitfall ? { mode: 'pitfall', source: current } : { mode: 'legacy' }),
              record != null && schema == null) : null,
            convertible ? button(txt('整理为结构化记录', 'Convert to structured record'),
              () => setForm({ source: current, kind: isPitfall ? 'pitfall' : current.notebook === 'asset' ? 'asset' : 'event' }), schema == null) : null),
          h(NotebookDetails, { item: reviewEntry?.id === id && !record
            ? { ...current, state: reviewEntry.state, reviewType: 'legacy' } : current, record, lang, onOpen: open }),
          sessionScoped ? h('p', { className: 'mp-sub' }, txt('会话记录可在原会话中更新。', 'This record can be updated in its original conversation.')) : null,
          reviewEntry?.id === id && !record ? h(NotebookReviewNeeds, { item: current.legacyReview
            ? { missing: reviewEntry.missing } : reviewEntry, lang }) : null,
          canReview ? h('div', { className: 'mp-toolbar' },
            h('input', { className: 'mp-input', value: reason, 'aria-label': txt('审核理由', 'Review reason'),
              placeholder: txt('审核理由', 'Review reason'), onChange: (event) => setReason(event.target.value) }),
            record.kind === 'skill' && record.state === 'candidate'
              ? h('label', null, h('input', { type: 'checkbox', checked: checks, onChange: (event) => setChecks(event.target.checked) }),
                txt('验收项已通过', 'Acceptance checks passed')) : null,
            reviewActions.map(([action, label]) => h('span', { key: action },
              button(label, () => review(action), busy || !reason.trim() || (action === 'adopt' && record.kind === 'skill' && !checks))))) : null) : null,
        form?.kind && schema ? h(RecordForm, { ...form, api, lang, schema, onClose: () => setForm(null), onSaved: saved }) : null,
        form?.mode === 'reference' || (form?.mode === 'legacy' && current)
          ? h(PlainNoteForm, { item: current, api, lang, notify, onClose: () => setForm(null), onSaved: saved }) : null,
        form?.mode === 'pitfall' ? h(PitfallForm, { item: form.source, api, lang, notify, onClose: () => setForm(null), onSaved: saved }) : null,
        home && !form ? h('div', { className: 'mp-card mp-panel' },
          h('div', { className: 'mp-card-title' }, txt('项目记录', 'Project entries')),
          h(NotebookList, { key: home.id, api, lang, view: 'project', parentId: home.id, version, storageIdentity, onRefresh: refreshVisibility, notify, onOpen: open,
            action: record?.kind === 'project' ? button(txt('添加过程笔记', 'Add process note'), () => create('process', home),
              schema == null || home.status !== 'active' || record.payload?.status === 'archived') : null })) : null)
    }

    function PlainNoteForm({ item, api, lang, notify, onClose, onSaved }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [title, setTitle] = useState(item?.title ?? '')
      const [content, setContent] = useState(item?.content ?? '')
      const [busy, setBusy] = useState(false)
      async function save() {
        setBusy(true)
        try {
          const patch = { ...(title !== item?.title && { title }), ...(content !== item?.content && { content }) }
          const response = item ? await api('items.update', { id: item.id, patch })
            : await api('items.create', { type: 'note', notebook: 'reference', title, content })
          await onSaved(item?.id ?? response.item.duplicateOf ?? response.item.id)
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }
      return h('div', { className: 'mp-card mp-panel' },
        h('h3', { className: 'mp-card-title' }, item ? txt('编辑原笔记', 'Edit original note') : txt('新建参考笔记', 'New reference note')),
        h('label', { className: 'mp-field' }, txt('标题', 'Title'),
          h('input', { className: 'mp-input', value: title, onChange: (event) => setTitle(event.target.value) })),
        h('label', { className: 'mp-field' }, txt('正文', 'Content'),
          h('textarea', { className: 'mp-textarea', 'aria-label': txt('正文', 'Content'),
            value: content, onChange: (event) => setContent(event.target.value) })),
        h('div', { className: 'mp-toolbar' },
          h('button', { type: 'button', className: 'mp-btn is-primary', onClick: save, disabled: busy || !content.trim() }, txt('保存', 'Save')),
          h('button', { type: 'button', className: 'mp-btn', onClick: onClose }, txt('关闭', 'Close'))))
    }

    // -------------------------------------------------------- 记忆 / 记事 ----

    function ItemBrowser({ api, lang, settings, kind, notify, onChanged, initialItem }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const isNote = kind === 'note'
      const [query, setQuery] = useState('')
      const [appliedQuery, setAppliedQuery] = useState('')
      const [layer, setLayer] = useState('')
      const [status, setStatus] = useState('usable')
      const [sort, setSort] = useState('updated')
      const [notebook, setNotebook] = useState('')
      const [page, setPage] = useState(0)
      const [result, setResult] = useState({ items: [], total: 0, limit: settings.ui.pageSize })
      const [loading, setLoading] = useState(false)
      const [listError, setListError] = useState('')
      const [selectedId, setSelectedId] = useState(initialItem?.id ?? null)
      const [draft, setDraft] = useState(initialItem ? toDraft(initialItem) : null)
      const [creating, setCreating] = useState(false)
      const [saving, setSaving] = useState(false)

      const pageSize = settings.ui.pageSize

      const reload = useCallback(async () => {
        setLoading(true)
        try {
          const params = {
            type: kind,
            excludeCatalog: !isNote,
            layer: layer === '' ? undefined : layer,
            status,
            sort,
            limit: pageSize,
            offset: page * pageSize,
          }
          if (isNote && notebook !== '') params.notebook = notebook
          const value = appliedQuery === ''
            ? await api('items.list', params)
            : await api('items.search', { ...params, query: appliedQuery })
          setResult(value)
          setListError('')
        } catch (error) {
          setListError(error.message)
        } finally {
          setLoading(false)
        }
      }, [api, kind, isNote, layer, status, sort, page, pageSize, appliedQuery, notebook])

      useEffect(() => {
        reload()
      }, [reload])

      const current = useMemo(() => {
        if (selectedId === null) return null
        return result.items.find((item) => item.id === selectedId) ?? null
      }, [result.items, selectedId])

      useEffect(() => {
        if (current !== null) {
          setDraft(toDraft(current))
          setCreating(false)
        }
      }, [current?.id])

      function startCreate() {
        setSelectedId(null)
        setCreating(true)
        setDraft({
          title: '',
          content: '',
          tags: '',
          importance: settings.write.defaultImportance,
          // 用户新建时先选 L4，可在下拉框里改；智能体写入则由它自己判断层级。
          layer: 'L4',
          notebook: notebook === '' ? 'memory' : notebook,
          ttlDays: kind === 'note' ? '' : String(settings.write.defaultTtlDays ?? 30),
          pinned: false,
          status: 'active',
        })
      }

      function openItem(item) {
        setSelectedId(item.id)
        setCreating(false)
        setDraft(toDraft(item))
      }

      async function save() {
        if (draft === null) return
        setSaving(true)
        try {
          const payload = fromDraft(draft, kind, notebook)
          if (creating) {
            const value = await api('items.create', payload)
            notify(txt(`已新建：${value.item.title}`, `Created: ${value.item.title}`))
            setCreating(false)
            setSelectedId(value.item.id)
            setDraft(toDraft(value.item))
          } else if (selectedId !== null) {
            const value = await api('items.update', { id: selectedId, patch: payload })
            notify(txt('已保存', 'Saved'))
            setDraft(toDraft(value.item))
          }
          await reload()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setSaving(false)
        }
      }

      async function remove() {
        if (selectedId === null) return
        if (settings.ui.confirmDelete && typeof window !== 'undefined'
          && !window.confirm(txt('确定删除这条记忆吗？此操作不可撤销。', 'Delete this entry? This cannot be undone.'))) return
        try {
          await api('items.delete', { ids: [selectedId] })
          notify(txt('已删除', 'Deleted'))
          setSelectedId(null)
          setDraft(null)
          await reload()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      async function resolveConflict(otherId, strategy) {
        if (selectedId === null) return
        try {
          const value = await api('conflicts.resolve', {
            winnerId: selectedId,
            loserId: otherId,
            strategy,
          })
          notify(strategy === 'merge'
            ? txt('已合并并归档另一条', 'Merged and archived the other entry')
            : txt('已保留本条并归档另一条', 'Kept this entry and archived the other'))
          await reload()
          await onChanged()
          if (value.winner !== undefined) {
            setSelectedId(value.winner.id)
            setDraft(toDraft(value.winner))
          }
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      async function bulk(action, ids) {
        try {
          const value = await api('items.bulk', { ids, action })
          notify(txt(`已处理 ${value.changed ?? value.deleted ?? 0} 条`, `Updated ${value.changed ?? value.deleted ?? 0} item(s)`))
          await reload()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      const totalPages = Math.max(1, Math.ceil((result.total ?? 0) / pageSize))

      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-toolbar' },
          h('input', {
            className: 'mp-input is-grow',
            'aria-label': txt('在当前列表中筛选', 'Filter this list'),
            placeholder: txt('筛选当前列表 · 标题、正文或标签', 'Filter this list by title, body or tag'),
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                setPage(0)
                setAppliedQuery(query.trim())
              }
            },
          }),
          h('button', {
            type: 'button',
            className: 'mp-btn',
            onClick: () => {
              setPage(0)
              setAppliedQuery(query.trim())
            },
          }, txt('搜索', 'Search')),
          appliedQuery === '' ? null : h('button', {
            type: 'button',
            className: 'mp-btn is-ghost',
            onClick: () => {
              setQuery('')
              setAppliedQuery('')
              setPage(0)
            },
          }, txt('清除', 'Clear')),
          h('select', {
            className: 'mp-select',
            value: layer,
            onChange: (event) => {
              setPage(0)
              setLayer(event.target.value)
            },
          }, h('option', { value: '' }, txt('全部分层', 'All layers')),
            (boot_layers).map((entry) => h('option', { key: entry.id, value: entry.id }, `${entry.id} ${labelOf(entry.name, lang)}`))),
          h('select', {
            className: 'mp-select',
            value: status,
            onChange: (event) => {
              setPage(0)
              setStatus(event.target.value)
            },
          },
            h('option', { value: 'usable' }, txt('可用', 'Usable')),
            h('option', { value: 'active' }, txt('仅活跃', 'Active only')),
            h('option', { value: 'archived' }, txt('已归档', 'Archived')),
            h('option', { value: 'expired' }, txt('已过期', 'Expired')),
            h('option', { value: 'conflicted' }, txt('冲突', 'Conflicted')),
            h('option', { value: 'all' }, txt('全部状态', 'All statuses'))),
          h('select', {
            className: 'mp-select',
            value: sort,
            onChange: (event) => setSort(event.target.value),
          }, (sortChoices).map((entry) => h('option', { key: entry.value, value: entry.value }, labelOf(entry.label, lang)))),
          h('button', { type: 'button', className: 'mp-btn is-primary', onClick: startCreate },
            isNote ? txt('新建记事', 'New note') : txt('新建记忆', 'New memory'))),
        isNote
          ? h('div', { className: 'mp-toolbar' }, NOTEBOOK_FALLBACK.map((entry) => h('button', {
            key: entry.id,
            type: 'button',
            className: `mp-btn${notebook === entry.id ? ' is-primary' : ''}`,
            onClick: () => {
              setNotebook(entry.id)
              setPage(0)
            },
          }, labelOf(entry.name, lang))))
          : null,
        listError === '' ? null : h('div', { className: 'mp-toast is-error' }, listError),
        h('div', { className: 'mp-split' },
          h('div', { className: 'mp-list' },
            loading && result.items.length === 0
              ? h('div', { className: 'mp-empty' }, txt('加载中…', 'Loading…'))
              : result.items.length === 0
                ? h('div', { className: 'mp-empty' },
                  appliedQuery === ''
                    ? (isNote ? txt('还没有记事。', 'No notes yet.') : txt('还没有记忆。让模型记点什么，或点右上角新建。', 'No memories yet. Ask the model to remember something, or create one above.'))
                    : txt('没有匹配的条目。', 'Nothing matched.'))
                : result.items.map((item, index) => h('div', {
                  key: item.id,
                  role: 'button', tabIndex: 0, 'aria-pressed': item.id === selectedId,
                  style: { '--order': Math.min(index, 5) },
                  className: `mp-row${item.id === selectedId ? ' is-active' : ''}`,
                  onClick: () => openItem(item),
                  onKeyDown: event => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openItem(item) }
                  },
                },
                  h('div', { className: 'mp-row-title' },
                    h('span', null, item.title),
                    h(StatusChip, { lang, item })),
                  h('div', { className: 'mp-row-body' }, String(item.content).slice(0, 120)),
                  h('div', { className: 'mp-row-meta' },
                    settings.ui.showLayerBadges ? h(LayerBadge, { item, lang }) : null,
                    h('span', null, `${txt('重要度', 'importance')} ${item.importance}`),
                    typeof item.score === 'number' ? h('span', null, `${txt('得分', 'score')} ${item.score}`) : null,
                    h('span', null, formatTime(item.updatedAt))))),
            result.total > pageSize
              ? h('div', { className: 'mp-pager', style: { padding: '8px 10px' } },
                h('button', {
                  type: 'button',
                  className: 'mp-btn',
                  disabled: page === 0,
                  onClick: () => setPage((value) => Math.max(0, value - 1)),
                }, txt('上一页', 'Prev')),
                `${page + 1} / ${totalPages}`,
                h('button', {
                  type: 'button',
                  className: 'mp-btn',
                  disabled: page + 1 >= totalPages,
                  onClick: () => setPage((value) => value + 1),
                }, txt('下一页', 'Next')))
              : null),
          draft === null
            ? h('div', { className: 'mp-editor' },
              h('div', { className: 'mp-empty' },
                txt('从左侧选择一条，或点“新建”开始。', 'Pick an entry on the left, or use the new button.')))
            : h(ItemEditor, {
              lang,
              draft,
              setDraft,
              creating,
              saving,
              isNote,
              settings,
              api,
              items: result.items,
              notify,
              onSave: save,
              onDelete: remove,
              onResolveConflict: resolveConflict,
              onBulk: (action) => bulk(action, creating ? [] : [selectedId]),
              onClose: () => {
                setDraft(null)
                setSelectedId(null)
                setCreating(false)
              },
            })),
      )
    }

    function toDraft(item) {
      return {
        id: item.id,
        conflicts: Array.isArray(item.conflicts) ? item.conflicts : [],
        title: item.title ?? '',
        content: item.content ?? '',
        tags: (item.tags ?? []).join(', '),
        questions: (item.questions ?? []).join(' / '),
        workspace: item.workspace ?? '',
        importance: item.importance ?? 5,
        layer: item.layer ?? 'L5',
        notebook: item.notebook ?? 'memory',
        ttlDays: item.ttlDays === null || item.ttlDays === undefined ? '' : String(item.ttlDays),
        pinned: item.pinned === true,
        status: item.status ?? 'active',
        refs: Array.isArray(item.refs) ? item.refs.slice() : [],
        indexMode: item.indexMode === true,
      }
    }

    function fromDraft(draft, kind, notebook) {
      const ttlText = String(draft.ttlDays ?? '').trim()
      const payload = {
        type: kind,
        title: String(draft.title ?? ''),
        content: String(draft.content ?? ''),
        tags: String(draft.tags ?? '').split(/[,，;；\s]+/).map((tag) => tag.trim()).filter((tag) => tag !== ''),
        questions: String(draft.questions ?? '').split(/[\n/|]+/).map((question) => question.trim()).filter((question) => question !== ''),
        workspace: String(draft.workspace ?? '').trim(),
        importance: Number(draft.importance) || 5,
        layer: String(draft.layer ?? 'L5'),
        pinned: draft.pinned === true,
      }
      if (kind === 'note') payload.notebook = draft.notebook ?? (notebook === '' ? 'memory' : notebook)
      if (kind === 'memory') {
        payload.refs = Array.isArray(draft.refs) ? draft.refs.filter((id) => typeof id === 'string' && id !== '') : []
        payload.indexMode = draft.indexMode === true
      }
      if (ttlText !== '') payload.ttlDays = Number(ttlText)
      // 新建只给 active；已有条目的状态改动在编辑区显式提交。
      if (draft.status !== undefined) payload.status = draft.status
      return payload
    }

    /**
     * 索引模式：这条记忆在注入时只留一行要点，细节放进关联的记事本。
     * 需要细节时再按 id 取全文，长期留在记忆层里的内容就不会越堆越冗杂。
     */
    function IndexRefs({ api, lang, draft, update, notify }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [titles, setTitles] = useState({})
      const [query, setQuery] = useState('')
      const [hits, setHits] = useState([])
      const refs = Array.isArray(draft.refs) ? draft.refs : []
      const refKey = refs.join(',')

      useEffect(() => {
        let alive = true
        Promise.resolve(api('items.list', { type: 'note', limit: 50, sort: 'updated' }))
          .then((value) => {
            if (!alive) return
            const list = Array.isArray(value?.items) ? value.items : []
            setTitles((prev) => {
              const next = { ...prev }
              for (const entry of list) next[entry.id] = entry.title
              return next
            })
          })
          .catch(() => {})
        return () => { alive = false }
      }, [api])

      // 关联的记事可能不在最近一页里，单独补标题。
      useEffect(() => {
        const missing = refKey.split(',').filter((id) => id !== '' && titles[id] === undefined)
        if (missing.length === 0) return undefined
        let alive = true
        Promise.all(missing.map((id) => Promise.resolve(api('items.get', { id }))
          .then((value) => [id, value?.item?.title])
          .catch(() => [id, undefined])))
          .then((pairs) => {
            if (!alive) return
            setTitles((prev) => {
              const next = { ...prev }
              for (const pair of pairs) if (typeof pair[1] === 'string') next[pair[0]] = pair[1]
              return next
            })
          })
        return () => { alive = false }
      }, [api, refKey])

      async function search(text) {
        setQuery(text)
        if (String(text).trim() === '') {
          setHits([])
          return
        }
        try {
          const value = await api('items.search', { query: String(text).trim(), limit: 8 })
          setHits((value?.items ?? []).filter((entry) => entry.type === 'note' && entry.id !== draft.id))
        } catch (cause) {
          notify(cause.message, 'error')
        }
      }

      function add(target) {
        if (refs.includes(target.id)) return
        update('refs', [...refs, target.id])
        setTitles((prev) => ({ ...prev, [target.id]: target.title }))
        setQuery('')
        setHits([])
      }

      function remove(targetId) {
        update('refs', refs.filter((id) => id !== targetId))
      }

      return h('div', { className: 'mp-field' },
        h('span', { className: 'mp-label' }, txt('索引模式', 'Index mode')),
        h('span', { className: 'mp-switch' },
          h('input', {
            type: 'checkbox',
            checked: draft.indexMode === true,
            onChange: (event) => update('indexMode', event.target.checked),
          }),
          h('span', null, txt('只留一行要点，细节放关联记事本', 'One line here, details in the linked notes'))),
        h('span', { className: 'mp-hint' }, txt(
          '打开后，注入上下文时这条只出现一行要点和指向记事本的指针；需要细节时用 memory_get(条目 id) 取全文。',
          'When on, injection shows one line plus a pointer to the linked notes; fetch the full text with memory_get(id) when needed.')),
        refs.length === 0
          ? null
          : h('div', { className: 'mp-toolbar' }, refs.map((id) => h('span', { key: id, className: 'mp-chip' },
              `${titles[id] ?? id} `,
              h('button', {
                type: 'button',
                className: 'mp-btn is-ghost',
                onClick: () => remove(id),
              }, '×')))),
        h('input', {
          className: 'mp-input',
          value: query,
          placeholder: txt('搜记事标题，添加为细节来源', 'Search note titles to add a detail source'),
          onChange: (event) => search(event.target.value),
        }),
        hits.length === 0
          ? null
          : h('div', { className: 'mp-toolbar' }, hits.map((entry) => h('span', { key: entry.id, className: 'mp-chip' },
              `${entry.title} `,
              h('button', {
                type: 'button',
                className: 'mp-btn is-ghost',
                onClick: () => add(entry),
              }, txt('关联', 'Link'))))))
    }

    /**
     * 关联条目：列出人工关联（manual 边），并提供按标题/问法搜索后建立关联的入口。
     * 自动建边只按字面余弦算，判错的、字面不通但确实相关的，得有人来补。
     */
    function ItemRelations({ api, lang, itemId, items, notify }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [links, setLinks] = useState([])
      const [error, setError] = useState('')
      const [query, setQuery] = useState('')
      const [hits, setHits] = useState([])
      const [busy, setBusy] = useState(false)

      const titleOf = useCallback((id) => {
        const found = (items ?? []).find((entry) => entry.id === id)
        return found === undefined ? id : found.title
      }, [items])

      const reload = useCallback(async () => {
        try {
          const value = await api('links.list', { id: itemId })
          setLinks(Array.isArray(value?.links) ? value.links : [])
          setError('')
        } catch (cause) {
          setError(cause.message)
        }
      }, [api, itemId])

      useEffect(() => {
        reload()
      }, [reload])

      async function search(text) {
        setQuery(text)
        if (String(text).trim() === '') {
          setHits([])
          return
        }
        try {
          const value = await api('items.search', { query: String(text).trim(), limit: 8 })
          setHits((value?.items ?? []).filter((entry) => entry.id !== itemId))
        } catch (cause) {
          setError(cause.message)
        }
      }

      async function connect(targetId) {
        setBusy(true)
        try {
          await api('links.create', { sourceId: itemId, targetId })
          setQuery('')
          setHits([])
          await reload()
          notify(txt('已建立关联', 'Linked'))
        } catch (cause) {
          notify(cause.message, 'error')
        } finally {
          setBusy(false)
        }
      }

      async function disconnect(targetId) {
        setBusy(true)
        try {
          await api('links.delete', { sourceId: itemId, targetId })
          await reload()
        } catch (cause) {
          notify(cause.message, 'error')
        } finally {
          setBusy(false)
        }
      }

      return h('div', { className: 'mp-field' },
        h('span', { className: 'mp-label' }, txt('关联条目', 'Related entries')),
        h('span', { className: 'mp-hint' }, txt(
          '自动关联只看字面相似。语义上相关、字面不通的两条，在这里手动连上；人工关联不会被自动重建冲掉。',
          'Automatic links follow literal similarity only. Connect the ones that matter here; manual links survive rebuilds.')),
        links.length === 0
          ? h('div', { className: 'mp-hint' }, txt('还没有关联。', 'No links yet.'))
          : links.map((link) => h('div', {
            key: link.id,
            style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', padding: '4px 0' },
          },
            h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
              h('span', null, link.title !== undefined && link.title !== '' ? link.title : titleOf(link.id)),
              h('span', { className: 'mp-hint' }, `${link.layer !== undefined && link.layer !== '' ? `${link.layer} · ` : ''}${link.edgeType ?? 'manual'} · ${Number(link.weight ?? 1).toFixed(2)}`)),
            h('button', {
              type: 'button',
              className: 'mp-btn is-ghost',
              disabled: busy,
              onClick: () => disconnect(link.id),
            }, txt('解除', 'Unlink')))),
        h('input', {
          className: 'mp-input',
          value: query,
          placeholder: txt('按标题或问法搜索条目', 'Search a title or question'),
          onChange: (event) => search(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && hits.length > 0) connect(hits[0].id)
          },
        }),
        hits.length === 0
          ? null
          : h('div', { className: 'mp-card', style: { padding: '6px 8px', marginTop: '6px' } },
            hits.map((entry) => h('div', {
              key: entry.id,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '3px 0' },
            },
              h('span', null, entry.title),
              h('button', {
                type: 'button',
                className: 'mp-btn',
                disabled: busy,
                onClick: () => connect(entry.id),
              }, txt('关联', 'Link'))))),
        error === '' ? null : h('span', { className: 'mp-hint' }, error))
    }

    function ItemEditor({ lang, draft, setDraft, creating, saving, isNote, settings, api, items, notify, onSave, onDelete, onResolveConflict, onBulk, onClose }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const update = (key, value) => setDraft({ ...draft, [key]: value })
      const immutable = ['L0', 'L1', 'L3'].includes(draft.layer)
      // 不可变层只对智能体只读；用户本人在面板里可以改、可以删。
      const readOnly = false
      const ttlRequired = isNote !== true && immutable !== true
      const ttlMissing = ttlRequired && String(draft.ttlDays ?? '').trim() === ''

      return h('div', { className: 'mp-editor' },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
          h('div', { className: 'mp-card-title', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            creating
              ? (isNote ? txt('新建记事', 'New note') : txt('新建记忆', 'New memory'))
              : txt('编辑条目', 'Edit entry'),
            h(LayerBadge, { item: draft, large: true, lang })),
          h('button', { type: 'button', className: 'mp-btn is-ghost', onClick: onClose }, txt('关闭', 'Close'))),
        readOnly
          ? h('div', { className: 'mp-toast' }, txt(
            `${draft.layer} 对智能体只读；你可以直接修改。`,
            `${draft.layer} is read-only for the agent; you can edit it.`))
          : null,
        immutable
          ? h('div', { className: 'mp-hint' }, txt(
            '这一层（本能 / 核心）对智能体只读——它不能自己改；你改完立刻生效。',
            'This layer is read-only for the agent. Your own edits apply immediately.'))
          : null,
        creating || (draft.conflicts ?? []).length === 0
          ? null
          : h('div', { className: 'mp-toast', style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('strong', null, txt(`与 ${draft.conflicts.length} 条记忆存在冲突`, `${draft.conflicts.length} conflicting entr${draft.conflicts.length === 1 ? 'y' : 'ies'}`)),
            h('span', { className: 'mp-hint' }, txt(
              '解决冲突是显式动作：保留本条会归档对方；合并会把对方正文追加到本条并归档对方。',
              'Resolution is explicit: keep archives the other side; merge appends its body and archives it.')),
            (draft.conflicts ?? []).map((otherId) => h('div', {
              key: otherId,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
            },
              h('span', { className: 'mp-hint' }, otherId),
              h('div', { className: 'mp-toolbar' },
                h('button', {
                  type: 'button',
                  className: 'mp-btn',
                  onClick: () => onResolveConflict(otherId, 'keep'),
                }, txt('保留本条', 'Keep this')),
                h('button', {
                  type: 'button',
                  className: 'mp-btn is-primary',
                  onClick: () => onResolveConflict(otherId, 'merge'),
                }, txt('合并正文', 'Merge bodies')))))),
        h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, txt('标题', 'Title')),
          h('input', {
            className: 'mp-input',
            value: draft.title,
            disabled: readOnly,
            onChange: (event) => update('title', event.target.value),
          })),
        h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, txt('正文', 'Content')),
          h('textarea', {
            className: 'mp-textarea',
            rows: 9,
            value: draft.content,
            disabled: readOnly,
            onChange: (event) => update('content', event.target.value),
          })),
        h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, txt('标签', 'Tags')),
          h('input', {
            className: 'mp-input',
            value: draft.tags,
            placeholder: txt('用逗号分隔，例如：构建, 偏好', 'Comma separated, e.g. build, preference'),
            onChange: (event) => update('tags', event.target.value),
          })),
        h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, txt('能回答什么问题', 'Questions it answers')),
          h('input', {
            className: 'mp-input',
            value: draft.questions ?? '',
            placeholder: txt('用 / 分隔，写成他会问的句子，例如：怎么才能不把钱花超',
              'Separate with /, phrased as the user would ask'),
            onChange: (event) => update('questions', event.target.value),
          }),
          h('span', { className: 'mp-hint' }, txt(
            '这句话按标题的权重参与召回，写具体问法比堆关键词有用。',
            'Indexed like a second title; a concrete question beats keyword stuffing.'))),
        creating === false && api !== undefined && api !== null && draft.id !== undefined
          ? h(ItemRelations, { api, lang, itemId: draft.id, items, notify })
          : null,
        isNote
          ? null
          : h(IndexRefs, { api, lang, draft, update, notify }),
        h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, txt('项目空间', 'Project space')),
          h('input', {
            className: 'mp-input',
            value: draft.workspace ?? '',
            placeholder: txt('留空 = 所有项目可见的全局记忆', 'Empty = global, visible in every project'),
            onChange: (event) => update('workspace', event.target.value),
          }),
          h('span', { className: 'mp-hint' }, txt(
            '智能体写入时自动取当前工作目录；检索默认只看当前项目与全局记忆。',
            'Agent writes use the current working directory; searches see the current project plus global memories.'))),
        h('div', { className: 'mp-grid2' },
          h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, txt('分层', 'Layer')),
            h('select', {
              className: 'mp-select',
              value: draft.layer,
              disabled: readOnly,
              onChange: (event) => update('layer', event.target.value),
            }, LAYER_FALLBACK
              .filter((entry) => WRITABLE_LAYER_IDS.includes(entry.id) || entry.id === draft.layer)
              .map((entry) => h('option', { key: entry.id, value: entry.id }, `${entry.id} ${labelOf(entry.name, lang)}`)))),
          h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, txt('重要度', 'Importance')),
            h('input', {
              className: 'mp-input',
              type: 'number',
              min: 1,
              max: 10,
              value: draft.importance,
              disabled: readOnly,
              onChange: (event) => update('importance', Number(event.target.value)),
            })),
          isNote
            ? h('label', { className: 'mp-field' },
              h('span', { className: 'mp-label' }, txt('记事本', 'Notebook')),
              h('select', {
                className: 'mp-select',
                value: draft.notebook,
                onChange: (event) => update('notebook', event.target.value),
              }, NOTEBOOK_FALLBACK.map((entry) => h('option', { key: entry.id, value: entry.id }, labelOf(entry.name, lang)))),
              draft.notebook === 'memory'
                ? h('span', { className: 'mp-hint' }, txt('一句话就够：谁 / 在哪 / 叫什么 / 多少；需要交代来龙去脉的，放日常记事本。', 'One line is enough: who / where / what it is called / how much. Anything needing context belongs in daily notes.'))
                : null)
            : null,
          h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, ttlRequired
              ? txt('保鲜期（天）*', 'TTL (days) *')
              : txt('保鲜期（天）', 'TTL (days)')),
            h('input', {
              className: 'mp-input',
              type: 'number',
              min: 1,
              placeholder: ttlRequired
                ? txt('必填，例如 30', 'Required, e.g. 30')
                : txt('不可变层无需填写', 'Not needed for immutable layers'),
              value: draft.ttlDays,
              disabled: readOnly,
              onChange: (event) => update('ttlDays', event.target.value),
            }),
            ttlRequired
              ? h('span', { className: 'mp-hint' }, txt(
                '可修改层的记忆必须填写保鲜期；修改内容时会从当前时间重新计算到期日。',
                'Mutable memories must carry a freshness period; editing content restarts the expiry clock.'))
              : null,
            ttlMissing
              ? h('span', { className: 'mp-ttl-alert' }, txt(
                '缺少保鲜期：保存会被拒绝，请填写天数。',
                'Missing freshness period: saving is blocked until you enter a number of days.'))
              : null),
          h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, txt('状态', 'Status')),
            h('select', {
              className: 'mp-select',
              value: draft.status,
              disabled: readOnly,
              onChange: (event) => update('status', event.target.value),
            },
              h('option', { value: 'active' }, txt('活跃', 'Active')),
              h('option', { value: 'archived' }, txt('已归档', 'Archived')),
              h('option', { value: 'conflicted' }, txt('冲突', 'Conflicted')),
              h('option', { value: 'expired' }, txt('已过期', 'Expired')))),
          h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, txt('置顶', 'Pinned')),
            h('span', { className: 'mp-switch' },
              h('input', {
                type: 'checkbox',
                checked: draft.pinned === true,
                disabled: readOnly,
                onChange: (event) => update('pinned', event.target.checked),
              }),
              h('span', null, txt('自动维护时跳过', 'Skip automatic maintenance'))))),
        h('div', { className: 'mp-toolbar' },
          h('button', {
            type: 'button',
            className: 'mp-btn is-primary',
            disabled: saving || readOnly || ttlMissing,
            onClick: onSave,
          }, saving ? txt('保存中…', 'Saving…') : txt('保存', 'Save')),
          creating
            ? null
            : h('button', { type: 'button', className: 'mp-btn', disabled: readOnly, onClick: () => onBulk('promote') },
              txt('提升重要度', 'Promote')),
          creating
            ? null
            : h('button', {
              type: 'button',
              className: 'mp-btn',
              disabled: readOnly,
              onClick: () => onBulk(draft.status === 'archived' ? 'restore' : 'archive'),
            }, draft.status === 'archived' ? txt('恢复', 'Restore') : txt('归档', 'Archive')),
          creating
            ? null
            : h('button', { type: 'button', className: 'mp-btn is-danger', disabled: readOnly, onClick: onDelete },
              txt('删除', 'Delete'))))
    }

    // ------------------------------------------------------------ 审计页 ----

    function AuditPanel({ api, lang, boot, notify, onChanged, onOpenNotebookReview }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [stats, setStats] = useState(boot.hook?.stats ?? null)
      const [runs, setRuns] = useState(boot.hook?.runs ?? [])
      const [loading, setLoading] = useState(false)
      const [busy, setBusy] = useState('')
      const hook = boot.settings?.hook ?? {}
      const enabled = stats?.enabled ?? hook.enabled === true

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const [nextStats, nextRuns] = await Promise.all([
            api('audit.stats', {}),
            api('audit.runs', { limit: 500 }),
          ])
          setStats(nextStats)
          setRuns(nextRuns.runs ?? [])
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoading(false)
        }
      }, [api, notify])

      useEffect(() => {
        load()
      }, [load])

      async function toggle() {
        setBusy('toggle')
        try {
          await api('settings.save', { patch: { hook: { enabled: !enabled } } })
          await load()
          await onChanged()
          notify(!enabled ? txt('写入审计已启用', 'Write audit enabled') : txt('写入审计已关闭', 'Write audit disabled'))
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setBusy('')
        }
      }

      async function decide(run, decision) {
        // DSH 桌面端不保证实现 window.prompt；调用它可能直接抛错或挂起，
        // 导致按钮既不进入 busy 也不发请求。审计意见是可选字段，这里直接提交空备注。
        const note = ''
        setBusy(run.id)
        try {
          await api('audit.decide', { id: run.id, decision, note })
          notify(decision === 'approve' ? txt('已批准候选写入', 'Candidate approved and written') : txt('已拒绝候选', 'Candidate rejected'))
          await load()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setBusy('')
        }
      }

      const awaitingDecision = runs.filter((run) => run.enforced === true
        && !run.decision
        && (run.status === 'needs_user' || run.status === 'rejected'))
      const pendingRuns = awaitingDecision.filter((run) => run.structured !== true)
      const hasNotebookCandidates = awaitingDecision.some((run) => run.structured === true)
      const statusLabel = (status) => ({
        running: txt('判断中', 'running'),
        approved: txt('已通过', 'approved'),
        rejected: txt('已拒绝', 'rejected'),
        needs_user: txt('待确认', 'needs user'),
        failed: txt('失败放行', 'failed'),
      }[status] ?? status)
      const statusClass = (status) => status === 'rejected' || status === 'failed'
        ? 'is-bad'
        : status === 'needs_user' || status === 'running' ? 'is-warn' : ''

      // 审批与复盘都要先看「准备写入什么」，只看用户原话会让人不知道要记的到底是什么。
      const previewText = (value, limit) => {
        const text = String(value ?? '').trim()
        if (text === '') return ''
        return text.length <= limit
          ? text
          : `${text.slice(0, limit)}\n…（共 ${text.length} 字，以上为前 ${limit} 字）`
      }
      const proposedMeta = (run) => {
        const p = run?.proposed ?? {}
        const values = []
        if (p.type === 'note') values.push(txt('记事本条目', 'note entry'))
        if (p.importance !== undefined) values.push(`${txt('重要度', 'importance')} ${p.importance}`)
        if (p.ttlDays !== undefined) values.push(`${txt('有效期', 'ttl')} ${p.ttlDays} ${txt('天', 'd')}`)
        if (p.notebook !== undefined) values.push(`${txt('记事本', 'notebook')} ${p.notebook}`)
        if (Array.isArray(p.tags) && p.tags.length > 0) values.push(`${txt('标签', 'tags')} ${p.tags.join('、')}`)
        if (typeof p.key === 'string' && p.key !== '') values.push(`${txt('键', 'key')} ${p.key}`)
        return values
      }
      const proposedBlock = (run) => {
        const p = run?.proposed ?? {}
        const meta = proposedMeta(run)
        const body = previewText(p.content, 1200)
        const before = previewText(run?.before?.content, 800)
        return h('div', { className: 'mp-audit-block' },
          h('div', { className: 'mp-audit-label' }, txt('准备写入的记忆', 'Memory to be written')),
          p.title ? h('div', null, `${txt('标题', 'Title')}：${p.title}`) : null,
          body !== ''
            ? h('div', { className: 'mp-audit-body' }, body)
            : h('div', { className: 'mp-hint' }, txt('（正文为空）', '(empty content)')),
          meta.length > 0 ? h('div', { className: 'mp-row-meta' }, meta.join(' ｜ ')) : null,
          before !== ''
            ? h('div', { className: 'mp-audit-label', style: { marginTop: '4px' } }, txt('原内容（本次更新之前）', 'Existing content (before this update)'))
            : null,
          before !== '' ? h('div', { className: 'mp-audit-body' }, before) : null,
          run?.sourceQuote
            ? h('div', { className: 'mp-audit-label', style: { marginTop: '4px' } }, txt('用户原话', 'User quote'))
            : null,
          run?.sourceQuote ? h('div', { className: 'mp-code' }, run.sourceQuote.slice(0, 600)) : null)
      }

      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-inject-head' },
            h('div', null,
              h('div', { className: 'mp-card-title' }, txt('写入审计 Hook', 'Write audit hook')),
              h('div', { className: 'mp-hint' }, txt(
                '每次 memory_write / memory_update 前，由一个无工具权限的干净子智能体判断依据与长期价值；待写入的正文、元数据与更新前的原内容都会列在候选卡片里。失败、超时或服务缺失一律放行。',
                'Before every memory_write / memory_update, a clean tool-less subagent judges both evidence and long-term value; the pending content, metadata and the previous version are shown on each candidate. Failures, timeouts and missing services always allow the write.'))),
            h('div', { className: 'mp-toolbar' },
              h('button', {
                type: 'button',
                className: `mp-btn${enabled ? ' is-danger' : ' is-primary'}`,
                disabled: busy !== '' || loading,
                onClick: toggle,
              }, enabled ? txt('关闭审计', 'Disable audit') : txt('启用审计', 'Enable audit')),
              h('button', { type: 'button', className: 'mp-btn', disabled: loading, onClick: load },
                loading ? txt('刷新中…', 'Refreshing…') : txt('刷新', 'Refresh')))),
          h('div', { className: 'mp-usage-grid' },
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('累计审计', 'Audited writes')),
              h('b', null, stats?.total ?? 0)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('待确认 / 已拦截', 'Pending / blocked')),
              h('b', null, `${stats?.pending ?? 0} / ${stats?.blocked ?? 0}`)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('通过 / 拒绝', 'Approved / rejected')),
              h('b', null, `${stats?.approved ?? 0} / ${stats?.rejected ?? 0}`)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('审计 token 合计', 'Audit tokens')),
              h('b', null, stats?.tokens?.total ?? 0)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('输入 / 输出', 'Input / output')),
              h('b', null, `${stats?.tokens?.input ?? 0} / ${stats?.tokens?.output ?? 0}`)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('缓存读 / 写', 'Cache read / write')),
              h('b', null, `${stats?.tokens?.cacheRead ?? 0} / ${stats?.tokens?.cacheWrite ?? 0}`))),
          h('div', { className: 'mp-hint' }, txt(
            `阈值 ${Math.round((stats?.minConfidence ?? hook.minConfidence ?? 0.7) * 100)}%；强制模式${stats?.enforce === false ? '关闭（影子记录）' : '开启'}。待确认和已拦截的候选在批准后才会补写。`,
            `Threshold ${Math.round((stats?.minConfidence ?? hook.minConfidence ?? 0.7) * 100)}%; enforcement ${stats?.enforce === false ? 'off (shadow)' : 'on'}. Pending and blocked candidates are written only after approval.`))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, `${txt('候选队列', 'Candidate queue')} ${pendingRuns.length}`),
          hasNotebookCandidates && onOpenNotebookReview ? h('button', {
            type: 'button', className: 'mp-note-link', onClick: onOpenNotebookReview,
          }, txt('前往记事本审核结构化候选', 'Review structured candidates in Notebooks')) : null,
          pendingRuns.length === 0
            ? h('div', { className: 'mp-empty' }, txt('没有待人工确认的候选。', 'No candidates waiting for review.'))
            : h('div', { className: 'mp-list-plain' }, pendingRuns.map((run) => h('div', {
              key: run.id,
              className: 'mp-row',
              style: { display: 'flex', flexDirection: 'column', gap: '6px' },
            },
              h('div', { className: 'mp-row-title' },
                h('span', { className: `mp-chip ${statusClass(run.status)}` }, statusLabel(run.status)),
                h('span', null, run.title || run.tool),
                h('span', { className: 'mp-hint' }, `${Math.round((run.confidence ?? 0) * 100)}%`)),
              h('div', { className: 'mp-row-meta' },
                h('span', null, `${formatTime(run.at)} · ${run.tool}`),
                h('span', null, `${txt('层级', 'layer')} ${run.layer ?? '?'}`),
                run.usage?.totalTokens ? h('span', null, `${run.usage.totalTokens} token`) : null),
              proposedBlock(run),
              h('div', { className: 'mp-hint' }, run.reason || txt('审计员未给出理由', 'No reason supplied')),
              run.error ? h('div', { className: 'mp-hint', style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, run.error) : null,
              h('div', { className: 'mp-toolbar' },
                h('button', {
                  type: 'button',
                  className: 'mp-btn is-primary',
                  disabled: busy !== '',
                  onClick: () => decide(run, 'approve'),
                }, busy === run.id ? txt('处理中…', 'Working…') : txt('批准写入', 'Approve and write')),
                h('button', {
                  type: 'button',
                  className: 'mp-btn is-danger',
                  disabled: busy !== '',
                  onClick: () => decide(run, 'reject'),
                }, txt('拒绝', 'Reject')))))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('最近审计记录', 'Recent audit runs')),
          runs.length === 0
            ? h('div', { className: 'mp-empty' }, txt('还没有审计记录。', 'No audit runs yet.'))
            : h('div', { className: 'mp-list-plain' }, runs.map((run) => h('div', {
              key: run.id,
              className: 'mp-audit',
              style: { flexDirection: 'column', alignItems: 'stretch', gap: '3px' },
            },
              h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
                h('span', { className: `mp-chip ${statusClass(run.status)}` }, statusLabel(run.status)),
                h('span', null, run.title || run.tool),
                h('span', { className: 'mp-hint' }, `${formatTime(run.at)} · ${run.usage?.totalTokens ?? 0} token`)),
              h('div', { className: 'mp-hint' }, `${run.tool} · ${run.verdict ?? '-'} · ${Math.round((run.confidence ?? 0) * 100)}%${run.decision ? ` · ${run.decision.actor}` : ''}`),
              run.reason ? h('div', { className: 'mp-hint' }, run.reason) : null,
              run.proposed?.content
                ? h('div', { className: 'mp-audit-body' }, `${txt('写入内容', 'Written')}：${previewText(run.proposed.content, 300)}`)
                : null,
              run.appliedItemId ? h('div', { className: 'mp-code' }, `${txt('写入条目', 'applied item')} ${run.appliedItemId}`) : null))))))
    }

    // ------------------------------------------------------------ 用量页 ----

    function UsagePanel({ api, lang, notify }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [type, setType] = useState('note')
      const [stats, setStats] = useState(null)
      const [loading, setLoading] = useState(false)

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const value = await api('usage.stats', type === 'all' ? {} : { type })
          setStats(value)
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoading(false)
        }
      }, [api, type, notify])

      useEffect(() => {
        load()
      }, [load])

      const recent = stats?.recent ?? []
      const byType = stats?.byType ?? {}
      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-inject-head' },
            h('div', null,
              h('div', { className: 'mp-card-title' }, txt('智能体查询消耗的 token', 'Tokens spent by agent queries')),
              h('div', { className: 'mp-hint' }, txt(
                '只统计模型通过 memory_search 等工具发起的查询；结果里含记事本的查询都会计入“记事本”视图，设置页里翻列表不计入。',
                'Only agent calls through memory_search and related tools count; any query whose results include notebook entries counts toward the notebook view. Browsing here is not counted.'))),
            h('div', { className: 'mp-toolbar' },
              h('select', {
                className: 'mp-select',
                value: type,
                onChange: (event) => setType(event.target.value),
              },
                h('option', { value: 'note' }, txt('记事本', 'Notebooks')),
                h('option', { value: 'memory' }, txt('记忆', 'Memories')),
                h('option', { value: 'all' }, txt('全部', 'All'))),
              h('button', { type: 'button', className: 'mp-btn', disabled: loading, onClick: load },
                loading ? txt('刷新中…', 'Refreshing…') : txt('刷新', 'Refresh')))),
          h('div', { className: 'mp-usage-grid' },
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('调用次数', 'Calls')),
              h('b', null, stats?.calls ?? 0)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('查询 token', 'Query tokens')),
              h('b', null, stats?.queryTokens ?? 0)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('结果 token', 'Result tokens')),
              h('b', null, stats?.resultTokens ?? 0)),
            h('div', { className: 'mp-kpi' },
              h('span', { className: 'mp-hint' }, txt('合计 token', 'Total tokens')),
              h('b', null, stats?.totalTokens ?? 0))),
          h('div', { className: 'mp-hint' }, txt(
            `累计（不过滤）：${stats?.allTime?.calls ?? 0} 次，查询 ${stats?.allTime?.queryTokens ?? 0} + 结果 ${stats?.allTime?.resultTokens ?? 0} token。`,
            `All time (unfiltered): ${stats?.allTime?.calls ?? 0} calls, ${stats?.allTime?.queryTokens ?? 0} query + ${stats?.allTime?.resultTokens ?? 0} result tokens.`))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('当前筛选下的类型 / 工具', 'Type / tool for this filter')),
          h('div', { className: 'mp-layer-table' },
            Object.entries(byType).map(([key, bucket]) => h('div', { key, style: { display: 'contents' } },
              h('span', null, key === 'all' ? txt('未指定类型', 'unspecified') : key),
              h('span', { style: { textAlign: 'right' } }, `${bucket.queryTokens + bucket.resultTokens} token`),
              h('span', { className: 'mp-hint' }, `${bucket.calls} 次`))),
            Object.entries(stats?.byTool ?? {}).map(([key, bucket]) => h('div', { key, style: { display: 'contents' } },
              h('span', null, key),
              h('span', { style: { textAlign: 'right' } }, `${bucket.queryTokens + bucket.resultTokens} token`),
              h('span', { className: 'mp-hint' }, `${bucket.calls} 次`))))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('最近查询', 'Recent queries')),
          recent.length === 0
            ? h('div', { className: 'mp-empty' }, txt('当前筛选下还没有记录。', 'No usage recorded for this filter.'))
            : h('div', { className: 'mp-list-plain' }, recent.map((entry, index) => h('div', {
              key: `${entry.at}-${index}`,
              className: 'mp-audit',
              style: { flexDirection: 'column', gap: '2px' },
            },
              h('div', null, `${formatTime(entry.at)} · ${entry.tool} · ${entry.type}`),
              h('div', null, `${txt('查询', 'query')} ${entry.queryTokens} + ${txt('结果', 'result')} ${entry.resultTokens} token · ${entry.results} 条`),
              entry.query === '' ? null : h('div', { className: 'mp-code' }, entry.query))))))
    }

    // ------------------------------------------------------------ 固化页 ----

    function ConsolidationPanel({ api, lang, boot, notify, onChanged }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [candidates, setCandidates] = useState(boot.consolidation?.candidates ?? [])
      const [loading, setLoading] = useState(false)
      const [busyId, setBusyId] = useState('')
      const settings = boot.settings?.consolidation ?? {}

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const value = await api('consolidation.candidates', {})
          setCandidates(value.candidates ?? [])
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoading(false)
        }
      }, [api, notify])

      async function scan() {
        setLoading(true)
        try {
          await api('maintenance.run', { tasks: ['consolidate'] })
          notify(txt('已扫描强化信号', 'Scanned reinforcement signals'))
          await load()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoading(false)
        }
      }

      async function decide(candidate, decision) {
        // DSH 桌面端不保证实现 window.prompt；调用它可能抛错或挂起，导致
        // 按钮没有任何反应。审计意见是可选字段，直接提交空备注。
        const note = ''
        setBusyId(candidate.id)
        setLoading(true)
        try {
          await api('consolidation.apply', {
            id: candidate.id,
            decision,
            note,
            targetLayer: candidate.suggestedLayer,
          })
          notify(decision === 'approve'
            ? txt('已固化并写入审计', 'Consolidated and audited')
            : txt('已记录拒绝理由', 'Rejection recorded'))
          await load()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoading(false)
          setBusyId('')
        }
      }

      const stateLabel = (state) => ({
        new: txt('未登记', 'not proposed'),
        candidate: txt('待审计', 'pending audit'),
        rejected: txt('曾拒绝', 'rejected before'),
        approved: txt('已固化', 'consolidated'),
      }[state] ?? String(state))

      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-inject-head' },
            h('div', null,
              h('div', { className: 'mp-card-title' }, txt('固化审计', 'Consolidation audit')),
              h('div', { className: 'mp-hint' }, txt(
                `窗口 ${settings.windowDays ?? 14} 天内写入/更新/命中达到 ${settings.threshold ?? 4} 次的记忆会成为候选；确认后永久固化到 L1 思想核心或 L3 本能行为（不可变、无保鲜期），并写入审计日志。`,
                `Memories with ${settings.threshold ?? 4} writes/updates/hits within ${settings.windowDays ?? 14} days become candidates; approval permanently consolidates them into L1 core thoughts or L3 instincts (immutable, no TTL), with an audit record.`))),
            h('button', { type: 'button', className: 'mp-btn', disabled: loading, onClick: scan },
              loading ? txt('扫描中…', 'Scanning…') : txt('扫描强化信号', 'Scan signals'))),
          candidates.length === 0
            ? h('div', { className: 'mp-empty' }, txt(
              '没有待审计候选。反复出现的记忆会在这里出现；也可以先跑“扫描强化信号”。',
              'No candidates waiting. Repeated memories will show up here; run “Scan signals” to refresh.'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              candidates.map((candidate) => h('div', { key: candidate.id, className: 'mp-consolidate-row' },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  h(LayerBadge, { item: candidate, lang }),
                  h('strong', null, candidate.title),
                  h('span', { className: 'mp-chip' }, `${candidate.signals} 次信号`),
                  h('span', { className: 'mp-chip' }, stateLabel(candidate.state)),
                  h('span', { className: 'mp-hint' }, `${candidate.windowDays} 天`)),
                candidate.content === undefined || candidate.content === ''
                  ? h('div', { className: 'mp-hint' }, txt('（这条记忆没有正文内容）', '(this memory has no body text)'))
                  : h('div', { className: 'mp-consolidate-content' }, String(candidate.content)),
                h('div', { className: 'mp-hint' }, txt(
                  `写入 ${candidate.breakdown?.create ?? 0} · 更新 ${candidate.breakdown?.update ?? 0} · 命中 ${candidate.breakdown?.hit ?? 0}；建议 → ${candidate.suggestedLayer}（永久，不再过期）`,
                  `create ${candidate.breakdown?.create ?? 0} · update ${candidate.breakdown?.update ?? 0} · hit ${candidate.breakdown?.hit ?? 0}; suggested ${candidate.suggestedLayer} (permanent, never expires)`)),
                h('div', { className: 'mp-toolbar' },
                  h('button', { type: 'button', className: 'mp-btn is-primary', disabled: loading, onClick: () => decide(candidate, 'approve') },
                    busyId === candidate.id ? txt('固化中…', 'Consolidating…') : txt('审计通过并固化', 'Approve & consolidate')),
                  h('button', { type: 'button', className: 'mp-btn is-danger', disabled: loading, onClick: () => decide(candidate, 'reject') },
                    busyId === candidate.id ? txt('处理中…', 'Working…') : txt('拒绝', 'Reject'))))))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('规则', 'Rules')),
          h('div', { className: 'mp-hint' }, txt(
            `自动应用：${settings.autoApply === true ? '开启（维护任务会直接固化）' : '关闭（必须逐条审计）'} · 最低重要度 ${settings.minImportance ?? 6} · 单轮最多 ${settings.maxCandidates ?? 20} 条。`,
            `Auto-apply: ${settings.autoApply === true ? 'on (maintenance consolidates directly)' : 'off (every candidate needs an audit)'} · min importance ${settings.minImportance ?? 6} · max ${settings.maxCandidates ?? 20} per scan.`)),
          h('div', { className: 'mp-hint' }, txt(
            '固化动作会记录在维护页的审计日志里（consolidation.proposed / approved / rejected），包含时间、操作者与层级变化；固化后即永久保留。',
            'Decisions are recorded in the audit log (consolidation.proposed / approved / rejected) with time, actor and layer change; consolidated items are kept permanently.')))
      )
    }

    // -------------------------------------------------------- 踩坑 / 变更 ----

    function PitfallForm({ item, api, lang, notify, onClose, onSaved }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [form, setForm] = useState({
        title: item?.title ?? '',
        problem: item?.pitfall?.problem ?? '',
        cause: item?.pitfall?.cause ?? '',
        solution: item?.pitfall?.solution ?? '',
        prevention: item?.pitfall?.prevention ?? '',
      })
      const [workspace, setWorkspace] = useState('')
      const [busy, setBusy] = useState(false)
      const fields = [
        ['title', txt('标题（可选）', 'Title (optional)')],
        ['problem', txt('现象或报错', 'Symptom or error')],
        ['cause', txt('根因', 'Root cause')],
        ['solution', txt('解决办法', 'Solution')],
        ['prevention', txt('预防措施', 'Prevention')],
      ]
      async function save() {
        setBusy(true)
        try {
          const result = item
            ? await api('pitfalls.update', { id: item.id, expectedVersion: item.version, ...form })
            : await api('pitfalls.record', { ...form, layer: 'L4', ...(workspace.trim() && { workspace: workspace.trim() }) })
          await onSaved(item?.id ?? result.duplicateOf ?? result.item?.id ?? result.itemId)
        } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
      }
      return h('div', { className: 'mp-card mp-panel' },
        h('h3', { className: 'mp-card-title' }, item ? txt('编辑踩坑笔记', 'Edit pitfall') : txt('新增踩坑笔记', 'New pitfall')),
        !item ? h('label', { className: 'mp-field' }, txt('项目工作区（可选）', 'Project workspace (optional)'),
          h('input', { className: 'mp-input', value: workspace, onChange: (event) => setWorkspace(event.target.value) })) : null,
        fields.map(([key, label]) => h('label', { key, className: 'mp-field' }, label,
          h(key === 'title' ? 'input' : 'textarea', {
            className: key === 'title' ? 'mp-input' : 'mp-textarea',
            'aria-label': label,
            value: form[key], required: key === 'problem' || key === 'solution',
            onChange: (event) => setForm({ ...form, [key]: event.target.value }),
          }))),
        h('div', { className: 'mp-toolbar' },
          h('button', { type: 'button', className: 'mp-btn is-primary', disabled: busy || !form.problem.trim() || !form.solution.trim(),
            onClick: save }, txt('保存踩坑笔记', 'Save pitfall')),
          h('button', { type: 'button', className: 'mp-btn', onClick: onClose }, txt('取消', 'Cancel'))))
    }

    const DIFF_FIELD_ORDER = ['title', 'layer', 'notebook', 'tags', 'questions', 'importance', 'status', 'pinned', 'ttlDays', 'expiresAt', 'content']
    const DIFF_FIELD_LABELS = {
      zh: {
        title: '标题', layer: '记忆层', notebook: '记事本', tags: '标签', questions: '能回答什么问题', importance: '重要度',
        status: '状态', pinned: '置顶', ttlDays: '保鲜期', expiresAt: '过期时间', content: '正文',
      },
      en: {
        title: 'Title', layer: 'Layer', notebook: 'Notebook', tags: 'Tags', questions: 'Questions it answers', importance: 'Importance',
        status: 'Status', pinned: 'Pinned', ttlDays: 'TTL', expiresAt: 'Expires at', content: 'Content',
      },
    }
    const DIFF_OPERATION_LABELS = {
      zh: { create: '新增', update: '修改', delete: '删除', bulk: '批量操作', consolidate: '固化' },
      en: { create: 'Created', update: 'Updated', delete: 'Deleted', bulk: 'Bulk action', consolidate: 'Consolidated' },
    }
    const DIFF_LAYER_NAMES = {
      zh: { L0: '灵魂层', L1: '思想核心', L2: '思想流动', L3: '本能行为', L4: '学习行为', L5: '待办事项', L6: '轮转记忆', L7: '情境感知' },
      en: { L0: 'Soul', L1: 'Core ideas', L2: 'Flowing ideas', L3: 'Instincts', L4: 'Learned behaviour', L5: 'Todos', L6: 'Rotating memory', L7: 'Session context' },
    }
    const DIFF_NOTEBOOK_NAMES = {
      zh: { memory: '记忆', daily: '日常', asset: '资产', pitfall: '踩坑' },
      en: { memory: 'Memory', daily: 'Daily', asset: 'Assets', pitfall: 'Pitfalls' },
    }
    const DIFF_STATUS_NAMES = {
      zh: { active: '活跃', archived: '归档', expired: '过期', conflicted: '冲突' },
      en: { active: 'Active', archived: 'Archived', expired: 'Expired', conflicted: 'Conflicted' },
    }

    function splitDiffLines(value) {
      const text = String(value ?? '').replace(/\r\n?/g, '\n')
      return text === '' ? [] : text.split('\n')
    }

    /** 行级 LCS；超过 700 行或 25 万格时退回“整段删/整段增”，避免主线程卡顿。 */
    function buildLineDiff(beforeText, afterText) {
      const left = splitDiffLines(beforeText)
      const right = splitDiffLines(afterText)
      if (left.length === 0 && right.length === 0) return []
      if (left.length === 0) return right.map((text, index) => ({ type: 'add', text, afterLine: index + 1 }))
      if (right.length === 0) return left.map((text, index) => ({ type: 'remove', text, beforeLine: index + 1 }))
      if (left.length > 700 || right.length > 700 || left.length * right.length > 250000) {
        return [
          ...left.map((text, index) => ({ type: 'remove', text, beforeLine: index + 1 })),
          ...right.map((text, index) => ({ type: 'add', text, afterLine: index + 1 })),
        ]
      }
      const rows = left.length
      const cols = right.length
      const table = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1))
      for (let i = rows - 1; i >= 0; i -= 1) {
        for (let j = cols - 1; j >= 0; j -= 1) {
          table[i][j] = left[i] === right[j]
            ? table[i + 1][j + 1] + 1
            : Math.max(table[i + 1][j], table[i][j + 1])
        }
      }
      const result = []
      let i = 0
      let j = 0
      while (i < rows && j < cols) {
        if (left[i] === right[j]) {
          result.push({ type: 'context', text: left[i], beforeLine: i + 1, afterLine: j + 1 })
          i += 1
          j += 1
        } else if (table[i + 1][j] >= table[i][j + 1]) {
          result.push({ type: 'remove', text: left[i], beforeLine: i + 1 })
          i += 1
        } else {
          result.push({ type: 'add', text: right[j], afterLine: j + 1 })
          j += 1
        }
      }
      while (i < rows) {
        result.push({ type: 'remove', text: left[i], beforeLine: i + 1 })
        i += 1
      }
      while (j < cols) {
        result.push({ type: 'add', text: right[j], afterLine: j + 1 })
        j += 1
      }
      return result
    }

    function formatDiffDate(value) {
      if (value === null || value === undefined || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (number) => String(number).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function formatDiffValue(field, value, lang) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      if (field === 'layer') {
        if (value === null || value === undefined || value === '') return txt('（无）', '(none)')
        return `${value}${DIFF_LAYER_NAMES[lang]?.[value] ? ` · ${DIFF_LAYER_NAMES[lang][value]}` : ''}`
      }
      if (field === 'notebook') {
        if (value === null || value === undefined || value === '') return txt('（无）', '(none)')
        return DIFF_NOTEBOOK_NAMES[lang]?.[value] ?? String(value)
      }
      if (field === 'status') {
        if (value === null || value === undefined || value === '') return txt('（无）', '(none)')
        return DIFF_STATUS_NAMES[lang]?.[value] ?? String(value)
      }
      if (field === 'tags') {
        const tags = Array.isArray(value) ? value.filter((tag) => String(tag).trim() !== '') : []
        return tags.length === 0 ? txt('（无标签）', '(no tags)') : tags.map((tag) => `#${tag}`).join(' ')
      }
      if (field === 'questions') {
        const questions = Array.isArray(value) ? value.filter((question) => String(question).trim() !== '') : []
        return questions.length === 0 ? txt('（无）', '(none)') : questions.join(' / ')
      }
      if (field === 'pinned') return value ? txt('是', 'Yes') : txt('否', 'No')
      if (field === 'ttlDays') {
        if (value === null || value === undefined || value === '') return txt('永久', 'Permanent')
        return txt(`${value} 天`, `${value} days`)
      }
      if (field === 'expiresAt') return value ? formatDiffDate(value) : txt('永不过期', 'Never expires')
      if (value === null || value === undefined || value === '') return txt('（空）', '(empty)')
      if (typeof value === 'object') {
        try {
          return JSON.stringify(value)
        } catch {
          return String(value)
        }
      }
      return String(value)
    }

    /** 人类可读的统一 diff：同一视图里红色删除、绿色新增，正文按行做 LCS。 */
    function DiffView({ change, lang = 'zh' }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const labels = DIFF_FIELD_LABELS[lang] ?? DIFF_FIELD_LABELS.zh
      const before = change?.before ?? null
      const after = change?.after ?? null
      const changed = new Set(Array.isArray(change?.changed) ? change.changed : [])
      const whole = change?.operation === 'create' || change?.operation === 'delete'
      const present = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
      const fields = DIFF_FIELD_ORDER
        .filter((field) => present.has(field) && (whole || changed.size === 0 || changed.has(field)))
      for (const field of present) {
        if (!DIFF_FIELD_ORDER.includes(field) && field !== 'id' && field !== 'type' && field !== 'version'
          && !field.startsWith('content') && (whole || changed.has(field))) fields.push(field)
      }
      const blocks = []
      for (const field of fields) {
        if (field === 'content') continue
        const hasBefore = before !== null && Object.prototype.hasOwnProperty.call(before, field)
        const hasAfter = after !== null && Object.prototype.hasOwnProperty.call(after, field)
        if (!hasBefore && !hasAfter) continue
        const oldValue = hasBefore ? before[field] : undefined
        const newValue = hasAfter ? after[field] : undefined
        if (hasBefore && hasAfter && JSON.stringify(oldValue) === JSON.stringify(newValue)) continue
        const fieldLabel = labels[field] ?? field
        blocks.push(h('div', { key: `hunk-${field}`, className: 'mp-diff-hunk' }, `@@ ${fieldLabel} @@`))
        if (hasBefore) {
          blocks.push(h('div', { key: `old-${field}`, className: 'mp-diff-line is-remove' },
            h('span', { className: 'mp-diff-marker' }, '-'),
            h('span', { className: 'mp-diff-code' },
              h('span', { className: 'mp-diff-field' }, fieldLabel), '：',
              h('span', { className: 'mp-diff-value' }, formatDiffValue(field, oldValue, lang)))))
        }
        if (hasAfter) {
          blocks.push(h('div', { key: `new-${field}`, className: 'mp-diff-line is-add' },
            h('span', { className: 'mp-diff-marker' }, '+'),
            h('span', { className: 'mp-diff-code' },
              h('span', { className: 'mp-diff-field' }, fieldLabel), '：',
              h('span', { className: 'mp-diff-value' }, formatDiffValue(field, newValue, lang)))))
        }
      }
      const beforeContent = before?.content
      const afterContent = after?.content
      const contentTouched = (before !== null && Object.prototype.hasOwnProperty.call(before, 'content'))
        || (after !== null && Object.prototype.hasOwnProperty.call(after, 'content'))
      const hasContent = (beforeContent !== undefined && beforeContent !== null && beforeContent !== '')
        || (afterContent !== undefined && afterContent !== null && afterContent !== '')
      if (contentTouched && hasContent && (beforeContent !== afterContent)) {
        const rows = buildLineDiff(beforeContent, afterContent)
        blocks.push(h('div', { key: 'hunk-content', className: 'mp-diff-hunk' }, `@@ ${labels.content} @@`))
        const limited = rows.length > 500 ? rows.slice(0, 500) : rows
        for (let index = 0; index < limited.length; index += 1) {
          const row = limited[index]
          blocks.push(h('div', { key: `line-${index}`, className: `mp-diff-line is-${row.type}` },
            h('span', { className: 'mp-diff-marker' }, row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' '),
            h('span', { className: 'mp-diff-code' }, row.text === '' ? ' ' : row.text)))
        }
        if (rows.length > 500) {
          blocks.push(h('div', { key: 'line-limit', className: 'mp-diff-note' },
            txt(`差异较长，仅显示前 500 行（共 ${rows.length} 行）。`, `Long diff: showing first 500 of ${rows.length} lines.`)))
        }
        if (before?.contentPreview || after?.contentPreview) {
          blocks.push(h('div', { key: 'line-preview', className: 'mp-diff-note' },
            txt('正文当前为 240 字预览；勾选“完整正文”后重新查询可查看完整差异。',
              'Content is a 240-character preview; enable “Full content” and query again for the complete diff.')))
        } else if (before?.contentTruncated || after?.contentTruncated) {
          blocks.push(h('div', { key: 'line-truncated', className: 'mp-diff-note' },
            txt('原始正文超过 4000 字，差异基于截断后的内容。', 'Original content exceeded 4,000 characters; diff uses the truncated snapshot.')))
        }
      }
      if (blocks.length === 0) {
        blocks.push(h('div', { key: 'no-change', className: 'mp-diff-note' },
          txt('没有可展示的字段差异。', 'No displayable field changes.')))
      }
      return h('div', { className: 'mp-diff' },
        h('div', { className: 'mp-diff-hunk' },
          `@@ ${txt('版本', 'version')} ${before?.version ?? '∅'} → ${after?.version ?? '∅'} @@`),
        blocks)
    }

    function DiffPanel({ api, lang, notify }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const dateText = (offsetDays) => {
        const date = new Date(Date.now() - offsetDays * 86400000)
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      }
      const [since, setSince] = useState(() => dateText(7))
      const [until, setUntil] = useState(() => dateText(0))
      const [entity, setEntity] = useState('all')
      const [layer, setLayer] = useState('')
      const [operation, setOperation] = useState('')
      const [includeContent, setIncludeContent] = useState(false)
      const [result, setResult] = useState(null)
      const [loading, setLoading] = useState(false)

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const value = await api('diff', {
            since: `${since}T00:00:00`,
            until: `${until}T23:59:59`,
            entity,
            layer: layer === '' ? undefined : layer,
            operation: operation === '' ? undefined : operation,
            includeContent,
            limit: 200,
          })
          setResult(value)
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoading(false)
        }
      }, [api, since, until, entity, layer, operation, includeContent, notify])

      useEffect(() => {
        load()
      }, [])

      const changes = result?.changes ?? []
      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('时间段变更', 'Changes over time')),
          h('div', { className: 'mp-toolbar' },
            h('label', { className: 'mp-field' }, txt('开始', 'From'),
              h('input', { className: 'mp-input', type: 'date', value: since, onChange: (event) => setSince(event.target.value) })),
            h('label', { className: 'mp-field' }, txt('结束', 'To'),
              h('input', { className: 'mp-input', type: 'date', value: until, onChange: (event) => setUntil(event.target.value) })),
            h('label', { className: 'mp-field' }, txt('类型', 'Entity'),
              h('select', { className: 'mp-select', value: entity, onChange: (event) => setEntity(event.target.value) },
                h('option', { value: 'all' }, txt('全部', 'All')),
                h('option', { value: 'memory' }, txt('记忆', 'Memories')),
                h('option', { value: 'note' }, txt('笔记', 'Notes')))),
            h('label', { className: 'mp-field' }, txt('记忆层', 'Layer'),
              h('select', { className: 'mp-select', value: layer, onChange: (event) => setLayer(event.target.value) },
                h('option', { value: '' }, txt('全部层', 'All layers')),
                ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'].map((id) => h('option', { key: id, value: id }, id)))),
            h('label', { className: 'mp-field' }, txt('操作', 'Operation'),
              h('select', { className: 'mp-select', value: operation, onChange: (event) => setOperation(event.target.value) },
                h('option', { value: '' }, txt('全部操作', 'All operations')),
                ['create', 'update', 'delete', 'bulk', 'consolidate'].map((id) => h('option', { key: id, value: id }, id)))),
            h('label', { className: 'mp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '6px' } },
              h('input', { type: 'checkbox', checked: includeContent, onChange: (event) => setIncludeContent(event.target.checked) }),
              txt('完整正文', 'Full content')),
            h('button', { type: 'button', className: 'mp-btn is-primary', disabled: loading, onClick: load },
              loading ? txt('查询中…', 'Loading…') : txt('查询变更', 'Show changes'))),
          result === null ? null : h('div', { className: 'mp-hint' },
            `${result.range.since} → ${result.range.until} · ${txt('共', 'total')} ${result.total} ${txt('条', 'changes')}`
            + ` · ${txt('保留', 'retention')} ${result.retention?.kept ?? 0}/${result.retention?.limit ?? 0}`)),
        h('div', { className: 'mp-card' },
          changes.length === 0
            ? h('div', { className: 'mp-empty' }, txt('这个时间段没有变更记录。', 'No changes in this range.'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              changes.map((change, index) => h('div', {
                key: `${change.itemId}-${change.at}-${index}`,
                className: `mp-consolidate-row mp-change-card is-${change.operation}`,
              },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('span', { className: 'mp-chip' }, DIFF_OPERATION_LABELS[lang]?.[change.operation] ?? change.operation),
                h('strong', null, change.title),
                h('span', { className: 'mp-hint' }, `${formatDiffDate(change.at)} · ${change.actor}`),
                change.layer ? h('span', { className: 'mp-chip' }, `${change.layer}${change.notebook ? ` · ${DIFF_NOTEBOOK_NAMES[lang]?.[change.notebook] ?? change.notebook}` : ''}`) : null,
                h('span', { className: 'mp-code' }, change.itemId)),
              h('div', { className: 'mp-hint' },
                txt('变更字段：', 'Fields: '),
                (change.changed ?? []).map((field) => DIFF_FIELD_LABELS[lang]?.[field] ?? field).join(txt('、', ', ')) || txt('无', 'none')),
              change.reason ? h('div', { className: 'mp-hint' }, `${txt('原因', 'Reason')}：${change.reason}`) : null,
              h(DiffView, { change, lang }))))))
    }

    // ------------------------------------------------------------ 设置页 ----

    function PluginUpdates({ api, lang }) {
      const txt = (zh, en) => lang === 'zh' ? zh : en
      const [view, setView] = useState(null)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState(false)
      const sequence = useRef(0)
      const sending = useRef(false)
      const refresh = useCallback(async (params = { action: 'status' }) => {
        if (sending.current) return
        const write = params.action !== 'status'
        const id = ++sequence.current
        if (write) {
          sending.current = true
          setSaving(true)
        }
        try {
          const result = await api('plugin.update', params)
          if (sequence.current === id) {
            setView(result)
            setError(false)
          }
        } catch {
          if (sequence.current === id) setError(true)
        } finally {
          if (write) {
            sending.current = false
            setSaving(false)
          }
        }
      }, [api])
      useEffect(() => {
        void refresh()
        return () => { sequence.current++ }
      }, [refresh])
      const busy = ['checking','downloading','verifying','installing'].includes(view?.phase)
      const ready = ['ready','uncertain'].includes(view?.phase)
      useEffect(() => {
        if (!view || !view.supported || error || saving) return
        const timer = setTimeout(() => void refresh(), busy ? 900 : (ready ? 4000 : 30000))
        return () => clearTimeout(timer)
      }, [refresh, view, busy, ready, error, saving])
      const target = view?.latest
      const available = view?.available && !ready && !busy && !error && view.supported && view.phase === 'idle'
      const messages = {
        checking: txt('正在检查 GitHub 正式版…', 'Checking GitHub releases…'),
        downloading: txt('正在下载并核对 SHA-256…', 'Downloading and checking SHA-256…'),
        verifying: txt('正在核对插件包和当前安装…', 'Verifying package and installation…'),
        ready: txt('新版已准备好。请从「应用」正常退出 DSH，留出时间完成备份和安装。', 'Ready. Quit DSH from the app menu and allow time for backup and installation.'),
        installing: txt('正在安装，请稍后再打开 DSH。', 'Installing. Wait before reopening DSH.'),
        installed: txt('上次安装已完成。', 'Installation complete.'),
        failed: txt('上次更新未完成。请检查更新后重试。', 'The last update failed. Check for updates to retry.'),
        damaged: txt('更新记录无法读取，已停止自动更新。请先核对本机的更新记录。', 'Update state is unreadable. Automatic updates have stopped.'),
        uncertain: txt('暂时无法读取进度，安装安排已保留。', 'Progress unavailable. Your scheduled update is still recorded.'),
        changed: txt('发布包已变化，请重新检查并确认。', 'The release changed. Check again before confirming.'),
        checkFailed: txt('暂时无法获取正式版，请检查网络后重试。', 'Could not check for releases. Check your connection and try again.'),
        downloadFailed: txt('下载或校验未完成，请重新检查更新。', 'Download or verification failed. Check for updates again.'),
      }
      let status = messages[view?.phase]
      if (!status && !view) status = txt('正在读取本机版本…', 'Reading installed version…')
      else if (!status && !view.supported) status = txt('当前安装方式不支持在线更新，可从发布页下载插件包。', 'Use the release package for this installation.')
      else if (!status && !target) status = txt('仅接收 GitHub 正式版。', 'Stable GitHub releases only.')
      else if (!status) status = view.available ? txt('发现新版 ', 'Available ') + 'v' + target.version
        : txt('当前没有更高的正式版。', 'No newer stable release.')
      const button = (label, onClick, primary = false) => h('button', {
        type: 'button', className: 'mp-btn' + (primary ? ' is-primary' : ''), disabled: saving, onClick,
      }, label)
      return h('section', { className: 'mp-card mp-updates', 'aria-label': txt('插件更新', 'Plugin updates') },
        h('div', { className: 'mp-toolbar', style: { justifyContent: 'space-between' } },
          h('div', { className: 'mp-toolbar' },
            h('strong', { className: 'mp-card-title' }, txt('插件更新', 'Plugin updates')),
            view && h('span', { className: 'mp-chip' }, 'v' + view.current)),
          h('div', { className: 'mp-toolbar' },
            h('a', { href: 'https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/latest',
              target: '_blank', rel: 'noopener noreferrer', className: 'mp-sub' }, txt('发布说明 ↗', 'Release notes ↗')),
            error ? button(txt('刷新状态', 'Refresh status'), () => void refresh())
              : view?.supported && !busy && !ready && button(txt('检查更新', 'Check for updates'), () => void refresh({ action: 'check' })))),
        h('div', { className: 'mp-toolbar', style: { justifyContent: 'space-between' } },
          h('div', { className: 'mp-sub', role: error ? 'alert' : 'status', style: { flex: '1 1 190px' } },
            error ? txt('无法确认更新状态，请刷新后核对。', 'Unable to confirm update status. Refresh to check.')
              : ((ready || (busy && view.phase !== 'checking')) && target ? 'v' + target.version + ' · ' : '') + status,
            view?.checkedAt && !busy && !ready && !error && h('div', { className: 'mp-hint' },
              txt('上次检查 ', 'Last checked ') + new Date(view.checkedAt).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en'))),
          available && button(txt('下载 v', 'Download v') + target.version + txt('，退出后安装', ' and install on exit'),
            () => void refresh({ action: 'schedule', version: target.version, sha256: target.sha256 }), true),
          ready && !error && button(txt('取消本次更新', 'Cancel update'), () => void refresh({ action: 'cancel', ticket: view.ticket }))),
        view?.supported && h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l2,rgba(125,125,125,.24))', paddingTop: 10 } },
          h('label', { className: 'mp-switch' },
            h('input', { type: 'checkbox', role: 'switch', checked: view.automatic,
              disabled: error || saving || view.phase === 'installing' || (!view.automatic && (busy || ready)),
              onChange: e => void refresh({ action: 'automatic', enabled: e.target.checked }) }),
            txt('自动更新正式版', 'Automatically update to stable releases')),
          h('div', { className: 'mp-hint', style: { marginTop: 6 } },
            txt('仅本机生效。开启后每天检查，退出 DSH 后先备份再安装，不会自动重启。', 'For this device only. Checks daily, backs up and installs after you quit. No automatic restart.'))))
    }

    function SettingsPanel({ api, lang, boot, notify, onSaved }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [draft, setDraft] = useState(() => cloneJson(boot.settings))
      const [saving, setSaving] = useState(false)
      const [collapsed, setCollapsed] = useState({})
      const [bindings, setBindings] = useState('[]')
      const [verifiers, setVerifiers] = useState('[]')

      useEffect(() => {
        setDraft(cloneJson(boot.settings))
        setBindings(JSON.stringify(boot.settings.enhancement?.projectBindings ?? [], null, 2))
        setVerifiers(JSON.stringify(boot.settings.enhancement?.ruleVerifiers ?? [], null, 2))
      }, [boot.settings])

      const schema = boot.schema ?? []

      async function save() {
        setSaving(true)
        try {
          const patch = cloneJson(draft)
          delete patch.storage?.__note
          patch.enhancement ??= {}
          patch.enhancement.projectBindings = JSON.parse(bindings)
          patch.enhancement.ruleVerifiers = JSON.parse(verifiers)
          if (!Array.isArray(patch.enhancement.projectBindings) || !Array.isArray(patch.enhancement.ruleVerifiers)) {
            throw new Error(txt('项目绑定与规则验证器都需要 JSON 数组。', 'Project bindings and rule verifiers each require a JSON array.'))
          }
          const value = await api('settings.save', { patch })
          notify(txt('设置已保存', 'Settings saved'))
          await onSaved()
          setDraft(cloneJson(value.settings))
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setSaving(false)
        }
      }

      async function reset() {
        if (typeof window !== 'undefined' && !window.confirm(txt(
          '恢复全部设置为默认值？（记忆数据不受影响）',
          'Reset every setting to its default? (Memory data is untouched)'))) return
        try {
          const value = await api('settings.reset', {})
          notify(txt('已恢复默认设置', 'Settings reset'))
          setDraft(cloneJson(value.settings))
          await onSaved()
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      return h('div', { className: 'mp-panel' },
        h('div', { className: 'mp-toolbar', style: { justifyContent: 'space-between' } },
          h('div', { className: 'mp-sub' }, txt('记忆设置随记忆库备份。插件更新偏好只保存在本机。', 'Library settings are backed up with your data. Update preferences stay on this device.')),
          h('div', { className: 'mp-toolbar' },
            h('button', { type: 'button', className: 'mp-btn', onClick: reset }, txt('恢复默认', 'Reset defaults')),
            h('button', { type: 'button', className: 'mp-btn is-primary', disabled: saving, onClick: save },
              saving ? txt('保存中…', 'Saving…') : txt('保存设置', 'Save settings')))),
        h(PluginUpdates, { api, lang }),
        h('details', null,
          h('summary', null, txt('项目绑定与规则验证器', 'Project bindings and rule verifiers')),
          h('label', { className: 'mp-field' },
            h('span', null, txt('项目绑定 JSON', 'Project bindings JSON')),
            h('textarea', { className: 'mp-textarea', rows: 5, value: bindings, onChange: (event) => setBindings(event.target.value),
              placeholder: '[{"projectId":"project-a","profile":"default","workspaces":["/path/to/project-a"]}]' })),
          h('label', { className: 'mp-field' },
            h('span', null, txt('规则验证器 JSON', 'Rule verifiers JSON')),
            h('textarea', { className: 'mp-textarea', rows: 5, value: verifiers, onChange: (event) => setVerifiers(event.target.value),
              placeholder: '[{"itemId":"rule-id","revision":1,"version":"1","sequence":["test"]}]' }))),
        schema.map((group) => {
          const folded = collapsed[group.id] === true
          return h('div', { key: group.id, className: 'mp-card' },
            h('div', {
              style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' },
              onClick: () => setCollapsed({ ...collapsed, [group.id]: !folded }),
            },
              h('div', null,
                h('div', { className: 'mp-card-title' }, labelOf(group.title, lang)),
                group.desc === undefined ? null : h('div', { className: 'mp-hint' }, labelOf(group.desc, lang))),
              h('span', { className: 'mp-chip' }, folded ? '＋' : '－')),
            folded ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              (group.fields ?? []).map((field) => h(FieldControl, {
                key: field.path,
                field,
                lang,
                value: getPath(draft, field.path),
                onChange: (next) => setDraft((previous) => setPath(cloneJson(previous), field.path, next)),
              }))))
        }),
        h('div', { className: 'mp-toolbar', style: { justifyContent: 'flex-end' } },
          h('button', { type: 'button', className: 'mp-btn is-primary', disabled: saving, onClick: save },
            saving ? txt('保存中…', 'Saving…') : txt('保存设置', 'Save settings'))))
    }

    function FieldControl({ field, lang, value, onChange }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const label = typeof field.label === 'string' ? field.label : labelOf(field.label, lang)
      const hint = field.hint === undefined ? '' : labelOf(field.hint, lang)
      const unit = field.unit === undefined ? '' : labelOf(field.unit, lang)

      if (field.type === 'boolean') {
        return h('label', { className: 'mp-field' },
          h('span', { className: 'mp-switch' },
            h('input', {
              type: 'checkbox',
              checked: value === true,
              onChange: (event) => onChange(event.target.checked),
            }),
            h('span', { className: 'mp-layer-name' }, label)),
          hint === '' ? null : h('span', { className: 'mp-hint' }, hint))
      }

      if (field.type === 'select') {
        return h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, label),
          h('select', {
            className: 'mp-select',
            value: value ?? '',
            onChange: (event) => onChange(event.target.value),
          }, (field.options ?? []).map((option) => h('option', { key: option.value, value: option.value }, labelOf(option.label, lang)))),
          hint === '' ? null : h('span', { className: 'mp-hint' }, hint))
      }

      if (field.type === 'number') {
        return h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, label),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
            h('input', {
              className: 'mp-input',
              type: 'number',
              min: field.min,
              max: field.max,
              step: field.step,
              value: value ?? '',
              onChange: (event) => onChange(event.target.value === '' ? '' : Number(event.target.value)),
              style: { width: '130px' },
            }),
            unit === '' ? null : h('span', { className: 'mp-hint' }, unit)),
          hint === '' ? null : h('span', { className: 'mp-hint' }, hint))
      }

      if (field.type === 'textarea') {
        return h('label', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, label),
          h('textarea', {
            className: 'mp-textarea',
            rows: 3,
            value: value ?? '',
            onChange: (event) => onChange(event.target.value),
          }),
          hint === '' ? null : h('span', { className: 'mp-hint' }, hint))
      }

      return h('label', { className: 'mp-field' },
        h('span', { className: 'mp-label' }, label),
        h('input', {
          className: 'mp-input',
          value: value ?? '',
          placeholder: field.placeholder === undefined ? '' : labelOf(field.placeholder, lang),
          onChange: (event) => onChange(event.target.value),
        }),
        hint === '' ? null : h('span', { className: 'mp-hint' }, hint))
    }

    // ------------------------------------------------------------ 维护页 ----

    function MaintenancePanel({ api, lang, boot, notify, onChanged }) {
      const txt = (zh, en) => (lang === 'zh' ? zh : en)
      const [report, setReport] = useState(null)
      const [running, setRunning] = useState(false)
      const [prompt, setPrompt] = useState(null)
      const [audit, setAudit] = useState([])
      const [diagnostics, setDiagnostics] = useState(boot.diagnostics ?? null)
      const [importText, setImportText] = useState('')
      const [importMode, setImportMode] = useState('merge')
      const [preview, setPreview] = useState(null)
      const [backups, setBackups] = useState([])
      const [selected, setSelected] = useState('')
      const [verified, setVerified] = useState(null)
      const [busy, setBusy] = useState(false)
      const loadBackups = useCallback(async () => {
        try { setBackups((await api('backups.list', {})).backups ?? []) }
        catch (error) { notify(error.message, 'error') }
      }, [api, notify])
      useEffect(() => { loadBackups() }, [loadBackups])
      const [includeSettings, setIncludeSettings] = useState(false)
      const [copyConflicts, setCopyConflicts] = useState(false)
      const recoveryAvailable = boot.recoveryAvailable ?? boot.storage?.engine !== 'json'

      const loadAudit = useCallback(async () => {
        try {
          const value = await api('audit.list', { limit: 30 })
          setAudit(value.audit ?? [])
        } catch (error) {
          notify(error.message, 'error')
        }
      }, [api, notify])

      const loadDiagnostics = useCallback(async () => {
        try {
          setDiagnostics(await api('diagnostics', {}))
        } catch (error) {
          notify(error.message, 'error')
        }
      }, [api, notify])

      useEffect(() => {
        loadAudit()
        loadDiagnostics()
      }, [loadAudit, loadDiagnostics])

      async function run(tasks) {
        setRunning(true)
        try {
          const value = await api('maintenance.run', { tasks })
          setReport(value)
          notify(txt('维护完成', 'Maintenance finished'))
          await loadAudit()
          await loadDiagnostics()
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setRunning(false)
        }
      }

      async function previewPrompt() {
        try {
          const value = await api('prompt.preview', {})
          setPrompt(value)
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      async function exportData() {
        try {
          const value = await api('data.export', {})
          const text = JSON.stringify(value.export, null, 2)
          if (typeof document !== 'undefined') {
            const blob = new Blob([text], { type: 'application/json' })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = `dsh-memory-${new Date().toISOString().slice(0, 10)}.json`
            anchor.click()
            setTimeout(() => URL.revokeObjectURL(url), 2000)
          }
          notify(txt('已导出 JSON', 'Exported JSON'))
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      // 诊断包：版本、状态、设置（已打码）、备份校验、最近审计，一个文件带走。
      async function exportDiagnostics() {
        try {
          const value = await api('diagnostics.bundle', {})
          const text = JSON.stringify(value, null, 2)
          if (typeof document !== 'undefined') {
            const blob = new Blob([text], { type: 'application/json' })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = `dsh-memory-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
            anchor.click()
            setTimeout(() => URL.revokeObjectURL(url), 2000)
          }
          notify(txt('已导出诊断包', 'Exported diagnostics'))
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      async function backupNow() {
        setBusy(true)
        try {
          const value = await api('backups.create', { tag: 'manual' })
          const name = value.name ?? value.backup?.name ?? (value.path ?? value.backup?.path ?? '').split(/[\\/]/).pop()
          setSelected(name)
          setVerified(null)
          await loadBackups()
          notify(txt(`已备份：${name}`, `Backed up: ${name}`))
        } catch (error) {
          notify(error.message, 'error')
        }
        finally { setBusy(false) }
      }

      // 只「有备份文件」说明不了备份能用：真的打开它读一遍，数出条目再做完整性检查。
      async function verifyBackupNow(backupName) {
        setBusy(true)
        setVerified(null)
        try {
          const value = await api('backups.verify', backupName ? { name: backupName } : {})
          const report = value.verify ?? value
          const name = report.name ?? ''
          if (report.ok === true) {
            setSelected(report.name)
            setVerified(report.fingerprint ? report : null)
            notify(txt(
              `备份可用：${name}（${report.items ?? 0} 条，${report.edges ?? 0} 条关联）`,
              `Backup ok: ${name} (${report.items ?? 0} items, ${report.edges ?? 0} links)`,
            ))
          } else {
            notify(txt(
              `备份不可用：${name}（${report.integrity ?? '未知原因'}）`,
              `Backup failed: ${name} (${report.integrity ?? 'unknown'})`,
            ), 'error')
          }
        } catch (error) {
          notify(error.message, 'error')
        }
        finally { setBusy(false) }
      }

      async function restoreSelected() {
        if (!verified || verified.name !== selected) return
        setBusy(true)
        setVerified(null)
        try {
          await api('backups.restore', { name: selected, expected: verified.fingerprint })
          setPreview(null)
          notify(txt('已恢复：', 'Restored: ') + selected)
          await loadBackups()
          await loadAudit()
          await loadDiagnostics()
          await onChanged()
        } catch (error) { notify(error.message, 'error') }
        finally { setBusy(false) }
      }

      async function rebuildIndexes() {
        try {
          const value = await api('indexes.rebuild', {})
          notify(txt(`索引已重建（${value.items ?? 0} 条）`, `Indexes rebuilt (${value.items ?? 0} items)`))
          await onChanged()
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      async function importData(confirm = false) {
        let parsed
        try {
          parsed = JSON.parse(importText)
        } catch {
          notify(txt('粘贴的内容不是合法 JSON', 'That is not valid JSON'), 'error')
          return
        }
        setBusy(true)
        try {
          const value = await api(confirm ? 'data.import.confirm' : 'data.import.preview', {
            data: parsed, mode: importMode, token: confirm ? preview?.token : undefined, includeSettings, copyConflicts })
          if (!confirm) { setPreview(value); return }
          setPreview(null)
          await loadBackups()
          notify(txt(`导入 ${value.imported} 条（跳过 ${value.skipped}）`, `Imported ${value.imported} (skipped ${value.skipped})`))
          setImportText('')
          await loadAudit()
          await onChanged()
        } catch (error) {
          setPreview(null)
          notify(error.message, 'error')
        }
        finally { setBusy(false) }
      }

      const storage = boot.storage ?? {}
      const tasks = [
        { id: ['rotate'], label: txt('轮转清理', 'Rotate'), desc: txt('按重要性评分清理 L6/L7 低分条目（Go 服务批量评分）', 'Expire low-importance L6/L7 entries by importance score') },
        { id: ['cleanup'], label: txt('过期清理', 'Expire stale'), desc: txt('把超过保鲜期的条目标记为已过期', 'Mark entries past their TTL as expired') },
        { id: ['archive'], label: txt('归档', 'Archive'), desc: txt(`长期未更新且重要度≤4 的条目归档（>${boot.settings.maintenance.archiveAfterDays} 天）`, `Archive stale low-importance entries (>${boot.settings.maintenance.archiveAfterDays} days)`) },
        { id: ['dedupe'], label: txt('重复检测', 'Detect duplicates'), desc: txt('找出高度相似的条目并互相标记冲突', 'Mark near-duplicate entries as conflicts') },
        { id: ['reflect'], label: txt('反思提升', 'Reflect'), desc: txt('被反复检索到的记忆自动/建议提升重要度', 'Raise importance of memories retrieved repeatedly') },
        { id: ['consolidate'], label: txt('固化扫描', 'Consolidate'), desc: txt('扫描反复写入/更新/命中的记忆，生成待审计候选', 'Find repeatedly reinforced memories and queue them for audit') },
        { id: ['compact'], label: txt('压缩日志', 'Compact log'), desc: txt('按上限裁剪审计日志', 'Trim the audit log to the configured cap') },
      ]

      const health = diagnostics?.health ?? null
      const gradeLabel = health?.grade === 'healthy'
        ? txt('健康', 'Healthy')
        : health?.grade === 'attention' ? txt('需关注', 'Needs attention') : txt('有风险', 'At risk')
      const hitRate = diagnostics?.injection?.hitRate ?? 0
      return h('div', { className: 'mp-panel' },
        health === null ? null : h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('记忆健康分', 'Memory health')),
          h('div', { className: 'mp-grid2' },
            h('div', { className: 'mp-kpi' }, h('b', null, String(health.score)), txt('健康分 / 100', 'Score / 100')),
            h('div', { className: 'mp-kpi' }, h('b', null, gradeLabel), txt('总体状态', 'Overall')),
            h('div', { className: 'mp-kpi' }, h('b', null, String(health.counts.conflicted)), txt('待解决冲突', 'Unresolved conflicts')),
            h('div', { className: 'mp-kpi' }, h('b', null, `${Math.round(hitRate * 100)}%`), txt('最近注入命中率', 'Last injection hit rate'))),
          h('div', { className: 'mp-badges', style: { marginTop: '10px' } },
            (health.issues ?? []).length === 0
              ? h('span', { className: 'mp-badge' }, txt('没有发现明显问题', 'No obvious issues'))
              : (health.issues ?? []).map((issue) => h('span', {
                key: issue.id,
                className: 'mp-badge',
                style: issue.severity === 'high' ? { color: 'var(--dsw-alias-state-error-primary,#dc2626)' } : undefined,
              }, `${labelOf(issue.label, lang)} ${issue.count}`))),
          h('div', { className: 'mp-hint', style: { marginTop: '8px' } }, txt(
            '健康分由冲突、过期、缺保鲜期、长期未访问与重复项计算；注入命中率指最近一次注入的条目在检索中被用到的比例。',
            'Health combines conflicts, expiry, missing TTL, stale and duplicate entries. Hit rate is the share of the last injected entries later retrieved.'))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('维护任务', 'Maintenance')),
          h('div', { className: 'mp-hint' }, txt(
            '插件会按设置的间隔自动运行这些任务；也可以立刻手动跑一次。',
            'These run automatically on the configured interval; you can also run them now.')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            tasks.map((task) => h('div', {
              key: task.id[0],
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' },
            },
              h('div', null,
                h('div', { className: 'mp-layer-name' }, task.label),
                h('div', { className: 'mp-layer-desc' }, task.desc)),
              h('button', {
                type: 'button',
                className: 'mp-btn',
                disabled: running,
                onClick: () => run(task.id),
              }, txt('运行', 'Run'))))),
          h('div', { className: 'mp-toolbar' },
            h('button', {
              type: 'button',
              className: 'mp-btn is-primary',
              disabled: running,
              onClick: () => run(['limits', 'cleanup', 'rotate', 'archive', 'dedupe', 'reflect', 'consolidate', 'compact']),
            }, running ? txt('运行中…', 'Running…') : txt('全部运行', 'Run all')),
            h('button', { type: 'button', className: 'mp-btn', onClick: previewPrompt },
              txt('预览提示词注入', 'Preview prompt injection'))),
          report === null ? null : h('div', { className: 'mp-card', style: { background: 'var(--dsw-alias-bg-layer-2,rgba(15,23,42,.04))' } },
            h('div', { className: 'mp-hint' }, `${txt('运行时间', 'ran at')} ${formatTime(report.ranAt)}`),
            (report.tasks ?? []).map((task) => h('div', { key: task.task, className: 'mp-hint' },
              `• ${task.task}：${task.note}`)),
            report.totals === undefined ? null : h('div', { className: 'mp-hint' },
              `${txt('当前总计', 'total')} ${report.totals.total ?? 0}`)),
          prompt === null ? null : h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, txt('注入到系统提示词的文本', 'Text injected into the system prompt')),
            h('textarea', {
              className: 'mp-textarea',
              rows: 8,
              readOnly: true,
              value: prompt.text === '' ? txt('（当前没有注入内容：插件关闭、注入关闭或没有可用记忆）', '(Nothing is injected: disabled, injection off, or no usable memories)') : prompt.text,
            }))),
          // 2026-11-09 啸春：记事本按需检索、不常驻，但索引挂在提示词末尾——单独摆出来，
          // 免得要在一整篇注入文本里翻到最底部才看得见。
          // 2026-11-10：索引改成「分类目录」，只列每本多少条；标题清单走 memory_notes 工具。
          prompt === null || (prompt.notesIndex ?? '') === '' ? null : h('label', { className: 'mp-field' },
            h('span', { className: 'mp-label' }, txt(
              `记事本目录（${prompt.notesIndexGroups ?? 0} 类，${prompt.notesIndexCount ?? 0} 条；标题清单用 memory_notes 工具按需拉取）`,
              `Notebook directory (${prompt.notesIndexGroups ?? 0} groups, ${prompt.notesIndexCount ?? 0} entries; pull the title list on demand with memory_notes)`)),
            h('textarea', {
              className: 'mp-textarea',
              rows: 6,
              readOnly: true,
              value: prompt.notesIndex,
            })),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('可观测性', 'Observability')),
          h('div', { className: 'mp-grid2' },
            h('div', { className: 'mp-kpi' }, h('b', null, String(diagnostics?.injection?.injected ?? 0)), txt('最近注入条目', 'Last injected')),
            h('div', { className: 'mp-kpi' }, h('b', null, String(diagnostics?.injection?.used ?? 0)), txt('之后被检索', 'Later retrieved')),
            h('div', { className: 'mp-kpi' }, h('b', null, `${Math.round((diagnostics?.injection?.hitRate ?? 0) * 100)}%`), txt('命中率', 'Hit rate'))),
          h('div', { className: 'mp-toolbar' },
            h('button', { type: 'button', className: 'mp-btn', onClick: loadDiagnostics }, txt('刷新诊断', 'Refresh diagnostics'))),
          h('div', { className: 'mp-label', style: { marginTop: '10px' } }, txt('最近维护', 'Recent maintenance')),
          (diagnostics?.maintenanceRuns ?? []).length === 0
            ? h('div', { className: 'mp-hint' }, txt('还没有维护历史。', 'No maintenance history yet.'))
            : (diagnostics.maintenanceRuns ?? []).slice(-5).reverse().map((entry) => h('div', { key: entry.ranAt, className: 'mp-hint' },
              `${formatTime(entry.ranAt)} · ${(entry.tasks ?? []).length} ${txt('项任务', 'tasks')} · ${txt('共', 'total')} ${entry.totals?.total ?? 0}`)),
          h('div', { className: 'mp-label', style: { marginTop: '10px' } }, txt('慢查询', 'Slow queries')),
          (diagnostics?.slowQueries ?? []).length === 0
            ? h('div', { className: 'mp-hint' }, txt('没有超过阈值的检索。', 'No searches above the threshold.'))
            : (diagnostics.slowQueries ?? []).slice(-5).reverse().map((entry, index) => h('div', { key: `${entry.at}-${index}`, className: 'mp-hint' },
              `${formatTime(entry.at)} · ${entry.tookMs}ms · ${entry.results} ${txt('条', 'results')} · ${entry.path} · ${entry.query || '∅'}`))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('写入生命周期 Hook', 'Write lifecycle hooks')),
          h('div', { className: 'mp-hint' }, txt(
            '每次 createItem / updateItem 都会依次经过 before 与 after Hook；before 可以改写输入或拒绝写入，Hook 抛错时失败放行。',
            'Every createItem / updateItem passes through before and after hooks; before can rewrite or block a write, and hook errors fail open.')),
          h('div', { className: 'mp-grid2' },
            h('div', { className: 'mp-kpi' }, h('b', null, String((boot.writeHooks?.before ?? []).length)), txt('before Hook', 'before hooks')),
            h('div', { className: 'mp-kpi' }, h('b', null, String((boot.writeHooks?.after ?? []).length)), txt('after Hook', 'after hooks'))),
          (boot.writeHooks?.before ?? []).length === 0 && (boot.writeHooks?.after ?? []).length === 0
            ? h('div', { className: 'mp-hint' }, txt('当前没有注册额外 Hook；审计 Hook 仍在工具层独立运行。', 'No extra hooks are registered; the audit hook still runs separately at the tool layer.'))
            : h('div', { className: 'mp-badges', style: { marginTop: '10px' } },
              [...(boot.writeHooks?.before ?? []).map((entry) => `before:${entry.name}`),
                ...(boot.writeHooks?.after ?? []).map((entry) => `after:${entry.name}`)]
                .map((label) => h('span', { key: label, className: 'mp-badge' }, label)))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('自动记忆', 'Automatic capture')),
          h('div', { className: 'mp-grid2' },
            h('div', { className: 'mp-kpi' }, h('b', null, String(diagnostics?.capture?.pending ?? boot.capture?.pending ?? 0)), txt('待处理信号', 'Pending signals')),
            h('div', { className: 'mp-kpi' }, h('b', null, String(diagnostics?.capture?.runs ?? boot.capture?.runs ?? 0)), txt('捕获运行', 'Capture runs'))),
          h('div', { className: 'mp-hint' }, txt(
            '即时信号只入队提醒；写什么、写到哪一层、TTL 多长由智能体调用 memory_capture 决定，记事本条目由代码去重。',
            'Signals only queue a reminder; the agent decides what to write, which layer and TTL. Notebook entries are deduplicated by code.')),
          h('div', { className: 'mp-hint', style: { marginTop: '8px' } },
            `${txt('上次小时回顾', 'Last hourly review')} ${formatTime(diagnostics?.capture?.lastSmallReviewAt ?? boot.capture?.lastSmallReviewAt ?? null)} · `
            + `${txt('上次每日回顾', 'Last daily review')} ${formatTime(diagnostics?.capture?.lastLargeReviewAt ?? boot.capture?.lastLargeReviewAt ?? null)}`)),
          h('div', { className: 'mp-hint', style: { marginTop: '8px' } }, (() => {
            const cost = diagnostics?.capture?.cost ?? boot.capture?.cost ?? null
            if (cost === null || cost.reviews === 0) return txt('回顾成本：还没有小/大回顾的样本。', 'Review cost: no hourly or daily review yet.')
            const throttle = cost.backoff > 1 ? ` · ${txt('已限流', 'throttled')} ×${cost.backoff}` : ''
            return `${txt('回顾成本', 'Review cost')} ${cost.reviews}${txt(' 次，平均 ', ' runs, avg ')}${cost.avgPromptTokens}`
              + `${txt(' token/次，每 100 token 换回 ', ' tokens each, ')}${cost.per100Tokens}${txt(' 条记录', ' entries per 100 tokens')}${throttle}`
          })()),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('存储', 'Storage')),
          h('div', { className: 'mp-code' }, storage.path ?? ''),
          h('div', { className: 'mp-hint' },
            `${txt('引擎', 'engine')} ${storage.engine === 'go'
              ? 'Go 服务 (SQLite + FTS5)'
              : storage.engine === 'sqlite' ? 'Node SQLite（回退）' : 'JSON'}`),
          storage.service === undefined || storage.service === null
            ? null
            : h('div', { className: 'mp-hint' },
              `Go 服务 pid ${storage.service.pid ?? '-'} · port ${storage.service.port ?? '-'} · v${storage.service.version ?? '-'}`),
          h('div', { className: 'mp-hint' },
            (storage.tables === undefined || storage.tables === null
              ? ''
              : `memories ${storage.tables.memories} · events ${storage.tables.events} · assets ${storage.tables.assets} · vectors ${storage.tables.vectors ?? 0} · changelog ${storage.tables.changelog}`)
            + (boot.native === undefined || boot.native === null
              ? ''
              : ` · ${txt('原生核心', 'native core')} ${boot.native.available === true ? `v${boot.native.version ?? ''}` : 'JS 兜底'}`)),
          h('div', { className: 'mp-hint' },
            `${txt('文件', 'file')} ${storage.exists === true ? txt('存在', 'exists') : txt('尚未创建', 'not created yet')} · ${formatBytes(storage.bytes)} · ${storage.modifiedAt === null ? '' : formatTime(storage.modifiedAt)}`),
          h('div', { className: 'mp-toolbar' },
            h('button', { type: 'button', className: 'mp-btn', onClick: exportData }, txt('导出 JSON', 'Export JSON')),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy || !recoveryAvailable, onClick: backupNow }, txt('立即备份', 'Back up now')),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy, onClick: () => verifyBackupNow() }, txt('校验最新备份', 'Verify latest backup')),
            h('button', { type: 'button', className: 'mp-btn', onClick: exportDiagnostics }, txt('导出诊断包', 'Export diagnostics')),
            h('button', { type: 'button', className: 'mp-btn', onClick: rebuildIndexes }, txt('重建索引', 'Rebuild index')),
            h('button', { type: 'button', className: 'mp-btn', onClick: loadAudit }, txt('刷新审计日志', 'Refresh audit'))),
          h('div', { className: 'mp-toolbar' },
            h('select', { className: 'mp-select', 'aria-label': txt('选择备份', 'Select backup'), value: selected, disabled: busy,
              onChange: event => { setSelected(event.target.value); setVerified(null) } },
              h('option', { value: '' }, txt('选择备份', 'Select backup')),
              backups.map(b => h('option', { key: b.name, value: b.name }, b.name))),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy || !selected, onClick: () => verifyBackupNow(selected) }, txt('校验所选备份', 'Verify selected backup'))),
          verified && h('div', { className: 'mp-toolbar', role: 'status' },
            h('span', null, txt('将覆盖当前库；已校验：', 'Replace the current library with verified backup: ') + verified.name),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy, onClick: restoreSelected }, txt('确认恢复', 'Confirm restore')),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy, onClick: () => setVerified(null) }, txt('取消恢复', 'Cancel restore'))),
          h('div', { className: 'mp-hint' }, txt('归档和过期保留记录；删除当前库条目不会擦除旧备份，旧快照按备份保留策略轮转。', 'Archived and expired records remain stored. Deletion does not erase older backups; snapshots rotate under the retention policy.')),
          h('div', { className: 'mp-list-plain' },
            audit.length === 0
              ? h('div', { className: 'mp-hint' }, txt('审计日志为空。', 'The audit log is empty.'))
              : audit.map((entry, index) => h('div', { key: `${entry.at}-${index}`, className: 'mp-audit' },
                h('span', null, formatTime(entry.at)),
                h('span', null, entry.action),
                h('span', null, entry.detail))))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('导入', 'Import')),
          h('div', { className: 'mp-hint' }, txt(
            '粘贴此前导出的 JSON。合并会保留现有条目；替换会清空与导出不重叠的条目（保留置顶、不可变层及外部编排条目）。',
            'Paste a previously exported JSON. Merge keeps existing entries; replace drops entries not in the file (pinned, immutable and orchestrated entries are kept).')),
          h('textarea', {
            className: 'mp-textarea',
            rows: 5,
            placeholder: '{"format":"dsh-memory-plugin", …}',
            value: importText,
            disabled: busy,
            onChange: (event) => { setImportText(event.target.value); setPreview(null) },
          }),
          h('div', { className: 'mp-toolbar' },
            h('select', {
              className: 'mp-select',
              value: importMode,
              disabled: busy,
              onChange: (event) => { setImportMode(event.target.value); setPreview(null) },
            },
              h('option', { value: 'merge' }, txt('合并', 'Merge')),
              h('option', { value: 'replace', disabled: !recoveryAvailable }, txt('替换', 'Replace'))),
            !recoveryAvailable && h('span', null, txt('当前存储只支持合并', 'This store supports merge only')),
            h('label', null, h('input', { type: 'checkbox', disabled: busy,
              checked: importMode === 'replace' ? includeSettings : copyConflicts,
              onChange: event => { (importMode === 'replace' ? setIncludeSettings : setCopyConflicts)(event.target.checked); setPreview(null) } }),
              importMode === 'replace' ? txt('同时替换模板和设置', 'Also replace templates and settings') : txt('同编号不同内容另存副本', 'Keep a copy of conflicting contents')),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy || importText.trim() === '', onClick: () => importData(false) },
              txt('预览导入', 'Preview import'))),
          preview && h('div', { className: 'mp-toolbar', role: 'status' },
            h('span', null, txt(
              `导入 ${preview.imported} · 跳过 ${preview.skipped} · 删除 ${preview.deleted} · 保护 ${preview.protected}`,
              `Import ${preview.imported} · skip ${preview.skipped} · delete ${preview.deleted} · protect ${preview.protected}`)),
            preview.details && h('details', null, h('summary', null, txt('逐项影响', 'Affected entries')),
              Object.entries(preview.details).filter(([,ids]) => ids.length).map(([key,ids]) =>
                h('div', { key }, (lang === 'zh' ?
                  {added:'新增',replaced:'替换',removed:'删除',unchanged:'已存在',conflicts:'同编号冲突',protected:'受保护'}[key] : key) + ' · ' + ids.join(', ')))),
            preview.settingsChanges?.length > 0 && h('details', null, h('summary', null, preview.includeSettings ?
              txt('将更改的模板和设置', 'Template and settings changes to apply') : txt('文件中的设置差异（保留当前设置）', 'File settings differences (current settings retained)')),
              preview.settingsChanges.map(d => h('pre', { key: d.path }, d.path + '\n' + JSON.stringify(d.before) + ' → ' + JSON.stringify(d.after)))),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy, onClick: () => importData(true) }, txt('确认导入', 'Confirm import')),
            h('button', { type: 'button', className: 'mp-btn', disabled: busy, onClick: () => setPreview(null) }, txt('取消导入', 'Cancel import')))),
        h('div', { className: 'mp-card' },
          h('div', { className: 'mp-card-title' }, txt('诊断信息', 'Diagnostics')),
          h('div', { className: 'mp-hint' }, `${txt('版本', 'version')} ${boot.pluginVersion ?? ''} · ${txt('分层', 'layers')} ${(boot.layers ?? []).length}`),
          h('div', { className: 'mp-hint' }, `${txt('工具', 'tools')}：${(boot.toolNames ?? []).join(', ')}`),
          h('div', { className: 'mp-hint' }, `${txt('接口', 'API')}：POST ${API_PATHS[0]}`),
          h('div', { className: 'mp-hint' }, `${txt('上次维护', 'last maintenance')} ${formatTime(boot.stats?.lastMaintenance ?? '') || '—'}`)))
    }

    // ------------------------------------------------------ 静态兜底数据 ----

    // 设置页首屏就需要分层/记事本/排序列表；同时用接口返回值覆盖（见 SettingsPanel）。
    const LAYER_FALLBACK = [
      { id: 'L0', name: { zh: '灵魂层', en: 'Soul' } },
      { id: 'L1', name: { zh: '思想核心', en: 'Core ideas' } },
      { id: 'L2', name: '思想流动' },
      { id: 'L3', name: { zh: '本能行为', en: 'Instincts' } },
      { id: 'L4', name: { zh: '学习行为', en: 'Learned behaviour' } },
      { id: 'L5', name: { zh: '待办事项', en: 'Todos' } },
      { id: 'L6', name: { zh: '轮转记忆', en: 'Rotating memory' } },
      { id: 'L7', name: { zh: '情境感知', en: 'Session context' } },
    ]
    // 新建/移动只允许可修改层；不可变层只能通过固化进入。
    const WRITABLE_LAYER_IDS = ['L2', 'L4', 'L5', 'L6', 'L7']
    const NOTEBOOK_FALLBACK = [
      { id: '', name: { zh: '全部记事', en: 'All notes' } },
      { id: 'memory', name: { zh: '零碎记忆记事本', en: 'Fragment notes' } },
      { id: 'daily', name: { zh: '日常记事本', en: 'Daily notes' } },
      { id: 'asset', name: { zh: '资产记事本', en: 'Asset notes' } },
      { id: 'pitfall', name: { zh: '踩坑记事本', en: 'Pitfall notes' } },
    ]

    const boot_layers = LAYER_FALLBACK
    const sortChoices = [
      { value: 'updated', label: { zh: '最近更新', en: 'Recently updated' } },
      { value: 'created', label: { zh: '最近创建', en: 'Recently created' } },
      { value: 'importance', label: { zh: '重要度', en: 'Importance' } },
      { value: 'title', label: { zh: '标题', en: 'Title' } },
    ]

    // ------------------------------------------------------ 侧边栏整页入口 ----

    // 侧边栏图标与 main 面板共用同一个 id；宿主按下这个 id 切换主区域。
    const PANEL_ID = 'memory'

    // 16×16，跟随 currentColor，active 时保持全不透明。
    function MemoryPanelIcon({ size = 16, active = false }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        style: { opacity: active ? 1 : 0.78, display: 'block' },
      },
        h('ellipse', { cx: 8, cy: 4.1, rx: 4.7, ry: 2.1, stroke: 'currentColor', strokeWidth: 1.25 }),
        h('path', { d: 'M3.3 4.1v7.7c0 1.16 2.1 2.1 4.7 2.1s4.7-.94 4.7-2.1V4.1', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }),
        h('path', { d: 'M3.3 7.9c0 1.16 2.1 2.1 4.7 2.1s4.7-.94 4.7-2.1', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }))
    }

    // main 槽位是一个 overflow:hidden 的主列，必须自己当滚动容器，
    // 否则整页内容会超出但滚不动（与 gokifu 页面踩过的坑相同）。
    function MemoryPage() {
      return h('div', {
        className: 'mp-page',
        style: {
          height: '100%',
          minHeight: 0,
          boxSizing: 'border-box',
          overflowY: 'auto',
          overflowX: 'hidden',
          padding: 'clamp(8px, 2vw, 24px) clamp(8px, 2.3vw, 28px)',
        },
      }, h('div', { style: { width: '100%', maxWidth: '1180px', margin: '0 auto' } },
        h(MemorySettingsPage)))
    }

    // ------------------------------------------------------------ 注册 ----

    function label() {
      const nav = typeof navigator !== 'undefined' && typeof navigator.language === 'string' ? navigator.language : ''
      return nav.toLowerCase().startsWith('zh') ? '记忆' : 'Memory'
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        installStyles(ctx)
        try {
          if (typeof ctx.locale?.register === 'function') {
            ctx.effect(() => ctx.locale.register(NS, { zh: { 'nav.label': '记忆' }, en: { 'nav.label': 'Memory' } }), 'memory-plugin:locale')
          }
        } catch {
          /* 没有 locale 服务也不影响 */
        }
        // 主入口：侧边栏一枚图标 + 点击后的整页。
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => label(),
        }, MemoryPanelIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, MemoryPage))
        // 保留设置页入口：从设置也能直接打开同一套面板。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'memory-plugin',
          order: 60,
          label,
        }, MemorySettingsPage))
      },
      // 只为测试/调试暴露，宿主运行时不会用到。
      __internals: {
        LibraryHeader, MemorySettingsPage, MemoryPage, MemoryPanelIcon, ItemBrowser, ItemEditor, ItemRelations, SettingsPanel,
        MaintenancePanel, FieldControl, StatusChip, createApi, apiCandidates, PANEL_ID,
        InjectionCard, TemplateLayerEditor, UsagePanel, AuditPanel, ConsolidationPanel, LayerBadge, PitfallForm, DiffPanel, DiffView,
        LegacyReviewHints, RecordForm, StructuredNotebooks, NotebookDetails, ReviewBatchPanel, NoteVisibility,
      },
    }
  },
})
