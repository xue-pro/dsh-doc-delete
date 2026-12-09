/* Session trash — browser half.
 * A quiet "cold storage" panel: hairline ledger rows, monospace metadata, one
 * warm accent for the countdown that actually matters.
 * The Host owns the moves; this file only calls POST /api/session-trash.
 */
window.__ModuleLoader__.load({
  id: 'dsh-doc-delete',
  factory(require) {
    const React = require('react');
    const { useEffect, useRef, useState } = React;
    const h = React.createElement;

    const ENDPOINT = '/api/session-trash';
    const NS = 'dsh-doc-delete';
    const VERSION = '1.0.3';
    const MONO = 'ui-monospace, "Cascadia Code", "JetBrains Mono", Consolas, "Courier New", monospace';

    const CSS = [
      /* scope + palette: host tokens first, tuned fallbacks second */
      '.dst-scope{--dst-text:var(--dsw-alias-label-primary,#1c1c1f);--dst-muted:var(--dsw-alias-label-secondary,#6c6c74);',
      '--dst-faint:var(--dsw-alias-label-tertiary,#9a9aa2);--dst-line:var(--dsw-alias-border-l2,rgba(0,0,0,.12));',
      '--dst-panel:var(--dsw-alias-bg-l1,#fff);--dst-sunk:var(--dsw-alias-bg-inset,rgba(0,0,0,.03));',
      '--dst-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.055));--dst-danger:var(--dsw-alias-state-error-primary,#c0392b);',
      '--dst-link:var(--dsw-alias-link,#2f6feb);--dst-overlay:var(--dsw-alias-bg-overlay,rgba(20,20,24,.44));',
      '--dst-warn:#b8791f;font-family:inherit;}',
      /* buttons */
      '.dst-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;font-size:13px;line-height:20px;',
      'color:var(--dst-text);background:transparent;border:1px solid transparent;border-radius:var(--dsw-radius-xs,4px);',
      'padding:2px 8px;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease,border-color .12s ease;}',
      '.dst-btn:hover:not(:disabled){background:var(--dst-hover);color:var(--dst-text);}',
      '.dst-btn:focus-visible{outline:2px solid var(--dst-link);outline-offset:-2px;}',
      '.dst-btn:disabled{opacity:.45;cursor:default;}',
      '.dst-icon-btn{width:26px;height:26px;padding:0;}',
      '.dst-solid{border-color:var(--dst-line);color:var(--dst-text);padding:5px 14px;font-weight:500;}',
      '.dst-solid:hover:not(:disabled){border-color:var(--dst-text);}',
      '.dst-ghost{border-color:transparent;padding:5px 12px;}',
      '.dst-ghost:hover:not(:disabled){border-color:var(--dst-line);}',
      '.dst-danger-text:hover:not(:disabled){color:var(--dst-danger);}',
      '.dst-danger-solid{border-color:var(--dst-line);color:var(--dst-danger);padding:5px 14px;font-weight:500;}',
      '.dst-danger-solid:hover:not(:disabled){background:var(--dst-danger);border-color:var(--dst-danger);color:#fff;}',
      /* overlay + panel */
      '.dst-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;',
      'background:var(--dst-overlay);backdrop-filter:blur(2px);animation:dst-fade .16s ease both;}',
      '@keyframes dst-fade{from{opacity:0}to{opacity:1}}',
      '@keyframes dst-rise{from{opacity:0;transform:translateY(10px) scale(.99)}to{opacity:1;transform:none}}',
      '@keyframes dst-row{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}',
      '@keyframes dst-shimmer{0%{background-position:-140% 0}100%{background-position:240% 0}}',
      '.dst-panel{position:relative;width:660px;max-width:calc(100vw - 40px);max-height:78vh;display:flex;flex-direction:column;',
      'background:var(--dst-panel);color:var(--dst-text);border:1px solid var(--dst-line);border-radius:var(--dsw-radius-lg,14px);',
      'box-shadow:0 32px 80px -24px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.06);overflow:hidden;animation:dst-rise .18s ease both;}',
      '.dst-panel::before{content:"";position:absolute;inset:0 0 auto;height:120px;pointer-events:none;',
      'background:linear-gradient(180deg,rgba(120,120,140,.07),transparent);}',
      /* header */
      '.dst-head{position:relative;display:flex;align-items:flex-start;gap:14px;padding:20px 22px 14px;}',
      '.dst-head-mark{width:34px;height:34px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;',
      'border:1px solid var(--dst-line);border-radius:10px;background:var(--dst-sunk);color:var(--dst-muted);}',
      '.dst-title{margin:0;font-size:16px;line-height:22px;font-weight:600;letter-spacing:.01em;}',
      '.dst-sub{margin:2px 0 0;font-size:12px;line-height:18px;color:var(--dst-text);opacity:.62;}',
      '.dst-count{font-family:' + MONO + ';font-size:11px;letter-spacing:.04em;padding:1px 7px;border-radius:999px;',
      'border:1px solid var(--dst-line);color:var(--dst-muted);background:var(--dst-sunk);}',
      '.dst-close{position:absolute;top:14px;right:14px;}',
      /* toolbar */
      '.dst-tools{display:flex;align-items:center;gap:10px;padding:0 22px 12px;}',
      '.dst-search{flex:1;display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:8px;',
      'border:1px solid var(--dst-line);background:var(--dst-sunk);color:var(--dst-faint);}',
      '.dst-search input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--dst-text);',
      'font:inherit;font-size:13px;}',
      '.dst-search input::placeholder{color:var(--dst-faint);}',
      '.dst-search:focus-within{border-color:var(--dst-link);}',
      '.dst-chip{font-size:12px;line-height:18px;padding:3px 10px;border-radius:999px;border:1px solid var(--dst-line);',
      'background:transparent;color:var(--dst-text);opacity:.7;cursor:pointer;transition:.12s ease;}',
      '.dst-chip:hover{opacity:1;}',
      '.dst-chip[aria-pressed="true"]{background:var(--dst-text);border-color:var(--dst-text);color:var(--dst-panel);opacity:1;}',
      '.dst-chip:focus-visible{outline:2px solid var(--dst-link);outline-offset:2px;}',
      /* list */
      '.dst-body{position:relative;overflow:auto;padding:0 22px;flex:1 1 auto;}',
      '.dst-group{font-family:' + MONO + ';font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--dst-text);opacity:.55;',
      'padding:14px 0 6px;}',
      '.dst-entry{display:grid;grid-template-columns:1fr auto;gap:14px;align-items:center;padding:12px 2px;',
      'border-top:1px solid var(--dst-line);cursor:default;animation:dst-row .2s ease both;}',
      '.dst-entry:first-of-type{border-top:none;}',
      '.dst-entry:hover{background:linear-gradient(90deg,var(--dst-hover),transparent 85%);}',
      '.dst-entry-main{min-width:0;}',
      '.dst-entry-title{font-size:14px;line-height:20px;font-weight:500;color:var(--dst-text);',
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dst-entry-meta{display:flex;align-items:center;gap:8px;margin-top:3px;color:var(--dst-text);opacity:.85;',
      'font-family:' + MONO + ';font-size:11px;line-height:16px;min-width:0;}',
      '.dst-path{display:block;width:100%;margin:0;padding:0;border:0;background:transparent;text-align:left;',
      'font:inherit;font-family:' + MONO + ';font-size:11px;line-height:16px;color:inherit;cursor:pointer;',
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:3px;}',
      '.dst-path:hover{color:var(--dst-text);opacity:1;text-decoration:underline;text-underline-offset:2px;}',
      '.dst-path:focus-visible{outline:2px solid var(--dst-link);outline-offset:1px;}',
      '.dst-path.copied{color:var(--dst-link);opacity:1;text-decoration:none;}',
      '.dst-entry-sub{margin-top:2px;flex-wrap:wrap;row-gap:2px;opacity:.7;}',
      '.dst-nowrap{white-space:nowrap;}',
      '.dst-entry-sub span{white-space:nowrap;}',
      '.dst-tabs{display:flex;gap:6px;padding:0 22px 10px;}',
      '.dst-tab{font-size:13px;line-height:20px;padding:4px 12px;border-radius:7px;border:1px solid transparent;',
      'background:transparent;color:var(--dst-text);opacity:.66;cursor:pointer;transition:.12s ease;}',
      '.dst-tab:hover{opacity:1;background:var(--dst-hover);}',
      '.dst-tab[aria-selected="true"]{opacity:1;border-color:var(--dst-line);background:var(--dst-sunk);font-weight:500;}',
      '.dst-tab:focus-visible{outline:2px solid var(--dst-link);outline-offset:2px;}',
      '.dst-ws-strip{display:flex;gap:6px;overflow-x:auto;padding:2px 0 10px;scrollbar-width:thin;}',
      '.dst-ws-strip .dst-chip{flex:0 0 auto;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dst-ws{margin-top:6px;border:1px solid var(--dst-line);border-radius:10px;overflow:hidden;}',
      '.dst-ws-head{display:flex;align-items:center;gap:10px;padding:9px 12px;background:var(--dst-sunk);',
      'font-family:' + MONO + ';font-size:11px;line-height:16px;}',
      '.dst-ws-path{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dst-text);opacity:.8;}',
      '.dst-ws-count{color:var(--dst-text);opacity:.55;flex:0 0 auto;}',
      '.dst-brow{display:flex;align-items:center;gap:10px;padding:8px 12px;border-top:1px solid var(--dst-line);}',
      '.dst-brow:hover{background:var(--dst-hover);}',
      '.dst-brow-title{flex:1 1 auto;min-width:0;font-size:13px;line-height:18px;overflow:hidden;text-overflow:ellipsis;',
      'white-space:nowrap;color:var(--dst-text);}',
      '.dst-brow-meta{flex:0 0 auto;font-family:' + MONO + ';font-size:11px;color:var(--dst-text);opacity:.6;}',
      '.dst-brow-running{flex:0 0 auto;font-size:11px;color:var(--dst-warn);}',
      '.dst-check{width:15px;height:15px;flex:0 0 auto;accent-color:var(--dst-link);cursor:pointer;}',
      '.dst-check:disabled{cursor:default;opacity:.4;}',
      '.dst-mono-id{opacity:.85;}',
      '.dst-dot{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.5;flex:0 0 auto;}',
      '.dst-entry-side{display:flex;align-items:center;gap:10px;}',
      '.dst-life{width:64px;height:3px;border-radius:2px;background:var(--dst-sunk);overflow:hidden;position:relative;}',
      '.dst-life i{display:block;height:100%;border-radius:2px;background:var(--dst-text);opacity:.45;}',
      '.dst-days{font-family:' + MONO + ';font-size:12px;line-height:16px;color:var(--dst-text);min-width:52px;text-align:right;}',
      '.dst-days.warn{color:var(--dst-warn);}',
      '.dst-days.urgent{color:var(--dst-danger);}',
      '.dst-actions{display:flex;align-items:center;gap:2px;opacity:.82;transition:opacity .12s ease;}',
      '.dst-entry:hover .dst-actions,.dst-entry:focus-within .dst-actions{opacity:1;}',
      /* states */
      '.dst-empty{padding:44px 12px 54px;text-align:center;color:var(--dst-text);opacity:.72;}',
      '.dst-empty-glyph{opacity:.32;margin-bottom:12px;}',
      '.dst-empty-title{font-size:14px;color:var(--dst-text);opacity:.9;margin-bottom:4px;}',
      '.dst-empty-hint{font-size:12px;line-height:18px;max-width:340px;margin:0 auto;}',
      '.dst-skeleton{height:56px;margin-top:10px;border-radius:8px;',
      'background:linear-gradient(90deg,var(--dst-sunk) 25%,var(--dst-hover) 40%,var(--dst-sunk) 60%);',
      'background-size:240% 100%;animation:dst-shimmer 1.2s linear infinite;}',
      '.dst-banner{margin:0 0 10px;padding:9px 12px;border-radius:8px;font-size:12px;line-height:18px;',
      'border:1px solid var(--dst-line);border-left:3px solid var(--dst-danger);background:var(--dst-sunk);color:var(--dst-text);}',
      '.dst-banner.ok{border-left-color:var(--dst-link);}',
      /* confirm / footer */
      '.dst-confirm{margin:6px 0 2px;padding:14px 16px;border:1px solid var(--dst-line);border-radius:10px;',
      'border-left:3px solid var(--dst-danger);background:var(--dst-sunk);}',
      '.dst-confirm-title{font-size:14px;line-height:20px;font-weight:500;}',
      '.dst-confirm-meta{font-family:' + MONO + ';font-size:11px;line-height:17px;color:var(--dst-text);opacity:.68;margin-top:4px;}',
      '.dst-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 22px;',
      'border-top:1px solid var(--dst-line);background:linear-gradient(180deg,transparent,var(--dst-sunk));}',
      '.dst-foot-hint{font-size:11px;line-height:16px;color:var(--dst-text);opacity:.6;}',
      '.dst-foot-actions{display:flex;gap:8px;}',
      '.dst-badge{min-width:16px;height:16px;border-radius:8px;padding:0 4px;font-size:11px;line-height:16px;',
      'display:inline-flex;align-items:center;justify-content:center;background:var(--dst-hover);color:var(--dst-muted);}',
    ].join('');

    /* ---------- shared store ---------- */

    let state = {
      entries: [], retentionDays: 30, loaded: false, loading: false, error: null, notice: null,
      open: false, pending: null, purgeTarget: null, busy: false, blocked: false,
      query: '', filter: 'all', tab: 'trash',
      workspaces: [], wsLoaded: false, wsLoading: false, selected: [], batchConfirm: null, batchWs: 0,
    };
    const listeners = new Set();
    function emit(patch) {
      state = Object.assign({}, state, patch);
      for (const listener of [...listeners]) listener();
    }
    let appCtx = null;

    /* ---------- host calls ---------- */

    async function api(body) {
      try {
        const response = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
        });
        let payload = null;
        try { payload = await response.json(); } catch { payload = null; }
        if (!response.ok) {
          return { ok: false, code: 'http-' + String(response.status), message: (payload && payload.message) || ('HTTP ' + String(response.status)) };
        }
        return payload || { ok: false, code: 'empty-response', message: '空的响应' };
      } catch (error) {
        return { ok: false, code: 'network', message: error instanceof Error ? error.message : String(error) };
      }
    }

    function reasonOf(result, action) {
      switch (result.code) {
        case 'running':
          return '会话正在运行（生成中，或在等你确认）。先点停止生成，等它停下来再删。';
        case 'not-found':
          return action === 'restore'
            ? '回收站里没有这个条目，可能已经被恢复或彻底删除。'
            : 'Host 的会话列表里没有它了，刷新页面再看一眼。';
        case 'entry-exists':
          return '回收站里已经有这个会话的条目，先在回收站里处理那一条。';
        case 'target-exists':
          return '原位置已经存在同名会话，程序不会覆盖它。先移走或重命名那个目录，再恢复。';
        case 'payload-missing':
          return '条目里找不到会话文件，只能彻底删除这一条。';
        case 'location-unavailable':
          return '后端没有给出会话文件路径，无法移动。换个会话试试，或者重启 Harness 让列表重新扫描。';
        case 'permission-denied':
        case 'EPERM':
        case 'EACCES':
          return '文件被占用或没有权限。关掉占用它的程序再试。';
        case 'path-conflict':
          return '目标路径冲突，恢复被拒绝。先处理原位置上的目录。';
        case 'no-space':
          return '磁盘空间不足，移动失败。清理空间后重试。';
        case 'busy':
          return 'Host 正忙，稍等一下再试。';
        case 'unavailable':
          return '这个 Host 组合缺少需要的服务，操作做不了。重启 Harness 再试。';
        case 'bad-request':
          return '请求格式不对，刷新页面再试。';
        case 'unknown-action':
          return '这个操作不被插件识别，可能是版本不匹配。';
        case 'internal-error':
          return 'Host 内部出错，具体原因见标题提示。';
        default:
          return result.message || '操作失败。';
      }
    }

    let reloadTimer = 0;

    /**
     * Last resort: rebuild the page when the sidebar list cannot be refreshed in
     * place. Only list-shaping operations call this, and never twice in a row.
     */
    function reloadSoon() {
      if (reloadTimer !== 0) return;
      reloadTimer = setTimeout(() => {
        try { globalThis.location.reload(); } catch { /* ignore */ }
      }, 700);
    }

    function sessionsService() {
      try {
        if (appCtx && appCtx.sessions) return appCtx.sessions;
        if (appCtx && typeof appCtx.get === 'function') return appCtx.get('sessions');
      } catch { /* fall through */ }
      return undefined;
    }

    /**
     * Refresh the sidebar list in place through the client session service.
     * @returns {boolean} whether a refresh was requested; `false` means the caller
     *   must fall back to a page reload.
     */
    function refreshSidebarList() {
      const sessions = sessionsService();
      if (!sessions || typeof sessions.refresh !== 'function') {
        try {
          console.warn('[dsh-doc-delete] client session service unavailable; falling back to a page reload');
        } catch { /* ignore */ }
        return false;
      }
      try {
        const pending = sessions.refresh();
        if (pending && typeof pending.catch === 'function') pending.catch(() => reloadSoon());
        return true;
      } catch {
        return false;
      }
    }

    async function refreshTrash() {
      emit({ loading: true });
      const result = await api({ action: 'list' });
      if (result.ok === false) {
        emit({ loading: false, error: reasonOf(result, 'list') });
        return;
      }
      emit({
        entries: Array.isArray(result.entries) ? result.entries : [],
        retentionDays: Number(result.retentionDays) || state.retentionDays,
        loaded: true,
        loading: false,
        error: null,
      });
      // Catalog rows were reconciled: the sidebar must drop them.
      if ((Number(result.repaired) || 0) > 0 && !refreshSidebarList()) reloadSoon();
    }

    async function trashSession(id, title) {
      emit({ busy: true, error: null, notice: null, blocked: false });
      const result = await api({ action: 'trash', id });
      if (result.ok === false) {
        emit({ busy: false, error: reasonOf(result, 'trash'), blocked: result.code === 'running' });
        return;
      }
      await refreshTrash();
      emit({ busy: false, pending: null, notice: '已把「' + (title || '会话') + '」移入回收站，30 天内可以恢复。' });
      if (!refreshSidebarList()) reloadSoon();
    }

    async function restoreSession(id, title) {
      emit({ busy: true, error: null, notice: null });
      const result = await api({ action: 'restore', id });
      if (result.ok === false) {
        emit({ busy: false, error: reasonOf(result, 'restore') });
        return;
      }
      await refreshTrash();
      emit({ busy: false, notice: '已恢复「' + (title || '会话') + '」，它回到原来的工作区列表里了。' });
      if (!refreshSidebarList()) reloadSoon();
    }

    async function purgeSession(id, title) {
      emit({ busy: true, error: null, notice: null });
      const result = await api({ action: 'purge', id });
      if (result.ok === false) {
        emit({ busy: false, error: reasonOf(result, 'purge') });
        return;
      }
      // A purge only shrinks the trash: the sidebar never listed this entry, so
      // there is nothing to rebuild and no reload.
      await refreshTrash();
      emit({ busy: false, purgeTarget: null, notice: '已彻底删除「' + (title || '会话') + '」，无法再恢复。' });
    }

    async function sweepTrash() {
      emit({ busy: true, error: null, notice: '正在清理已到期的条目…' });
      const result = await api({ action: 'sweep' });
      if (result.ok === false) {
        emit({ busy: false, notice: null, error: reasonOf(result, 'sweep') });
        return;
      }
      const purged = Number(result.purged) || 0;
      await refreshTrash();
      emit({ busy: false, notice: purged > 0 ? ('清掉了 ' + String(purged) + ' 个到期会话。') : '没有到期的会话。' });
    }

    /* ---------- helpers ---------- */

    function useStore() {
      const [, setTick] = useState(0);
      useEffect(() => {
        const listener = () => setTick((value) => value + 1);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }, []);
      return state;
    }

    const openTrash = (tab) => {
      emit({
        open: true, pending: null, purgeTarget: null, batchConfirm: null, error: null, notice: null, blocked: false,
        tab: tab === 'batch' ? 'batch' : 'trash',
      });
      void refreshTrash();
      if (tab === 'batch') void loadWorkspaces();
    };

    async function loadWorkspaces() {
      emit({ wsLoading: true, error: null });
      const result = await api({ action: 'sessions' });
      if (result.ok === false) {
        emit({ wsLoading: false, error: reasonOf(result, 'sessions') });
        return;
      }
      emit({
        workspaces: Array.isArray(result.workspaces) ? result.workspaces : [],
        wsLoaded: true, wsLoading: false, error: null,
      });
    }

    function toggleSelected(id) {
      const selected = state.selected.includes(id)
        ? state.selected.filter((value) => value !== id)
        : [...state.selected, id];
      emit({ selected });
    }

    function selectMany(ids, on) {
      const next = new Set(state.selected);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      emit({ selected: [...next] });
    }

    async function trashSelected(ids) {
      if (!Array.isArray(ids) || ids.length === 0) return;
      emit({ busy: true, error: null, notice: null });
      const result = await api({ action: 'trashMany', ids });
      if (result.ok === false) {
        emit({ busy: false, error: reasonOf(result, 'trashMany') });
        return;
      }
      const trashed = Number(result.trashed) || 0;
      const failed = Number(result.failed) || 0;
      await refreshTrash();
      const refreshed = refreshSidebarList();
      const failures = Array.isArray(result.results) ? result.results.filter((entry) => entry.ok !== true) : [];
      const firstFailure = failures.length > 0 ? reasonOf(failures[0], 'trash') : '';
      emit({
        busy: false,
        batchConfirm: null,
        selected: failures.map((entry) => entry.id),
        notice: trashed > 0
          ? ('已把 ' + String(trashed) + ' 个会话移入回收站' + (failed > 0 ? '，' + String(failed) + ' 个没动：' + firstFailure : '。'))
          : ('一个都没删除：' + (firstFailure || '未知原因')),
        error: null,
      });
      if (trashed > 0) {
        if (!refreshed) reloadSoon();
        void loadWorkspaces();
      } else if (failures.length > 0) void loadWorkspaces();
    }

    /* ---------- icons ---------- */

    function TrashIcon({ size }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size || 14, height: size || 14, 'aria-hidden': true, focusable: 'false',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M2.5 4.2h11' }),
        h('path', { d: 'M6 4.2V2.9h4v1.3' }),
        h('path', { d: 'M4.1 4.2l.7 9.1h6.4l.7-9.1' }),
        h('path', { d: 'M6.6 6.6v4.4M9.4 6.6v4.4' }),
      );
    }

    function ArchiveIcon({ size }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size || 16, height: size || 16, 'aria-hidden': true, focusable: 'false',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('rect', { x: 2.2, y: 3, width: 11.6, height: 3.2, rx: 1 }),
        h('path', { d: 'M3.4 6.2v6.1c0 .5.4.9.9.9h7.4c.5 0 .9-.4.9-.9V6.2' }),
        h('path', { d: 'M6.4 8.8h3.2' }),
      );
    }

    function SearchIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
      }, h('circle', { cx: 7, cy: 7, r: 4.2 }), h('path', { d: 'M10.2 10.2L13.5 13.5' }));
    }

    function CloseIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
      }, h('path', { d: 'M4 4l8 8M12 4l-8 8' }));
    }

    function BatchIcon({ size }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size || 14, height: size || 14, 'aria-hidden': true, focusable: 'false',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M2.4 4.2l1.1 1.1 2-2.2' }),
        h('path', { d: 'M2.4 9.4l1.1 1.1 2-2.2' }),
        h('path', { d: 'M8.2 4.2h5.4M8.2 9.4h5.4' }),
        h('path', { d: 'M8.2 13.6h5.4' }),
      );
    }

    /* ---------- formatting ---------- */

    function formatWhen(value) {
      if (!value) return '未知时间';
      const time = new Date(value);
      if (Number.isNaN(time.getTime())) return String(value);
      const pad = (n) => String(n).padStart(2, '0');
      return time.getFullYear() + '-' + pad(time.getMonth() + 1) + '-' + pad(time.getDate())
        + ' ' + pad(time.getHours()) + ':' + pad(time.getMinutes());
    }

    function formatSize(bytes) {
      const value = Number(bytes);
      if (!Number.isFinite(value) || value <= 0) return '';
      if (value < 1024) return value + ' B';
      if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
      return (value / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function dayBucket(iso) {
      const time = new Date(iso);
      if (Number.isNaN(time.getTime())) return '更早';
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const startOfYesterday = startOfToday - 86400000;
      const stamp = time.getTime();
      if (stamp >= startOfToday) return '今天';
      if (stamp >= startOfYesterday) return '昨天';
      return '更早';
    }

    function matches(entry, query, filter) {
      if (filter === 'expiring' && !(entry.daysLeft > 0 && entry.daysLeft <= 7)) return false;
      if (filter === 'expired' && entry.daysLeft > 0) return false;
      if (query === '') return true;
      const needle = query.toLowerCase();
      return [entry.title, entry.directory, entry.id].some((field) => typeof field === 'string' && field.toLowerCase().includes(needle));
    }

    /* ---------- panel ---------- */

    function TrashPanel() {
      const snapshot = useStore();
      const panel = useRef(null);

      useEffect(() => {
        if (!snapshot.open) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape' && !snapshot.busy) {
            emit({ open: false, pending: null, purgeTarget: null, batchConfirm: null, error: null, notice: null, blocked: false });
          }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [snapshot.open, snapshot.busy]);

      // Focus the first control once per opening. Tying this to `busy` would yank
      // focus to the close button every time an operation starts or finishes.
      useEffect(() => {
        if (!snapshot.open) return;
        const first = panel.current && panel.current.querySelector('button:not(:disabled),[data-autofocus]');
        if (first && typeof first.focus === 'function') first.focus();
      }, [snapshot.open]);

      if (!snapshot.open) return null;

      const close = () => {
        if (snapshot.busy) return;
        emit({ open: false, pending: null, purgeTarget: null, batchConfirm: null, error: null, notice: null, blocked: false });
      };

      const visible = snapshot.entries
        .filter((entry) => matches(entry, snapshot.query, snapshot.filter))
        .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
      const groups = [];
      for (const entry of visible) {
        const bucket = dayBucket(entry.deletedAt);
        const last = groups[groups.length - 1];
        if (last && last.bucket === bucket) last.entries.push(entry);
        else groups.push({ bucket, entries: [entry] });
      }

      const confirming = Boolean(snapshot.pending || snapshot.purgeTarget || snapshot.batchConfirm);
      const batchMode = snapshot.tab === 'batch';
      const selectedCount = snapshot.selected.length;

      const heading = snapshot.pending
        ? '删除会话'
        : snapshot.purgeTarget
          ? '彻底删除'
          : snapshot.batchConfirm
            ? '批量删除'
            : '会话回收站';
      const sub = snapshot.pending
        ? '移入回收站后 30 天内可恢复'
        : snapshot.purgeTarget
          ? '不可撤销，会话日志会从磁盘上消失'
          : snapshot.batchConfirm
            ? (String(snapshot.batchConfirm.ids.length) + ' 个会话一起移入回收站，30 天内可恢复')
            : ('保留 ' + String(snapshot.retentionDays) + ' 天 · 到期自动清理 · v' + VERSION);

      const switchTab = (tab) => {
        emit({ tab, error: null, notice: null, batchConfirm: null });
        if (tab === 'batch' && !snapshot.wsLoaded) void loadWorkspaces();
      };

      return h('div', {
        className: 'dst-scope dst-overlay', role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget) close(); },
      }, h('div', {
        className: 'dst-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': heading, ref: panel,
        onMouseDown: (event) => event.stopPropagation(),
      },
      h('div', { className: 'dst-head' },
        h('div', { className: 'dst-head-mark' }, h(ArchiveIcon, { size: 17 })),
        h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
          h('h2', { className: 'dst-title' }, heading, ' ',
            !confirming && snapshot.entries.length > 0
              ? h('span', { className: 'dst-count' }, String(snapshot.entries.length))
              : null),
          h('p', { className: 'dst-sub' }, sub)),
        h('button', {
          type: 'button', className: 'dst-btn dst-icon-btn dst-close', onClick: close, disabled: snapshot.busy,
          title: '关闭（Esc）', 'aria-label': '关闭',
        }, h(CloseIcon)),
      ),

      confirming ? null : h('div', { className: 'dst-tabs', role: 'tablist' },
        h('button', {
          type: 'button', className: 'dst-tab', role: 'tab', 'aria-selected': !batchMode,
          onClick: () => switchTab('trash'),
        }, '回收站'),
        h('button', {
          type: 'button', className: 'dst-tab', role: 'tab', 'aria-selected': batchMode,
          onClick: () => switchTab('batch'),
        }, '批量删除'),
      ),

      confirming || batchMode ? null : h('div', { className: 'dst-tools' },
        h('label', { className: 'dst-search' },
          h(SearchIcon),
          h('input', {
            type: 'search', value: snapshot.query, placeholder: '搜索标题、路径或会话 id',
            'aria-label': '搜索回收站', onChange: (event) => emit({ query: event.target.value }),
          })),
        ['all', 'expiring', 'expired'].map((key) => h('button', {
          key, type: 'button', className: 'dst-chip', 'aria-pressed': snapshot.filter === key,
          onClick: () => emit({ filter: key }),
        }, key === 'all' ? '全部' : key === 'expiring' ? '7 天内到期' : '已到期')),
      ),

      h('div', { className: 'dst-body' },
        snapshot.error ? h('div', { className: 'dst-banner', role: 'alert', title: snapshot.error }, snapshot.error) : null,
        snapshot.notice ? h('div', { className: 'dst-banner ok', role: 'status' }, snapshot.notice) : null,

        snapshot.pending ? h('div', { className: 'dst-confirm' },
          h('div', { className: 'dst-confirm-title' }, '「' + (snapshot.pending.title || '未命名会话') + '」'),
          h('div', { className: 'dst-confirm-meta' }, '移入回收站，30 天内随时可以恢复。'),
        ) : null,

        snapshot.purgeTarget ? h('div', { className: 'dst-confirm' },
          h('div', { className: 'dst-confirm-title' }, snapshot.purgeTarget.title || '未命名会话'),
          h('div', { className: 'dst-confirm-meta' }, '删除于 ' + formatWhen(snapshot.purgeTarget.deletedAt)
            + ' · ' + formatSize(snapshot.purgeTarget.sizeBytes) + ' · 日志与元数据一并删除'),
        ) : null,

        snapshot.batchConfirm ? h('div', { className: 'dst-confirm' },
          h('div', { className: 'dst-confirm-title' }, '选中的 ' + String(snapshot.batchConfirm.ids.length) + ' 个会话'),
          h('div', { className: 'dst-confirm-meta' }, '一起移入回收站，30 天内可以逐个恢复；正在运行的会话会被跳过。'),
        ) : null,

        confirming ? null
          : batchMode ? BatchList(snapshot)
            : LoadingOrList(snapshot, groups, visible),
      ),

      h('div', { className: 'dst-foot' },
        h('div', { className: 'dst-foot-hint' },
          snapshot.purgeTarget
            ? '这一步没有撤销，也没有系统回收站兜底。'
            : batchMode && !confirming
              ? (selectedCount > 0 ? ('已选 ' + String(selectedCount) + ' 个（仅当前 host 可见的会话）') : '勾选左侧方框，按工作区分组')
              : '删除的会话不会进入系统回收站。'),
        h('div', { className: 'dst-foot-actions' },
          h('button', { type: 'button', className: 'dst-btn dst-ghost', onClick: close, disabled: snapshot.busy },
            confirming ? '取消' : '关闭'),
          snapshot.pending ? h('button', {
            type: 'button', className: 'dst-btn dst-solid', disabled: snapshot.busy || snapshot.blocked,
            onClick: () => { void trashSession(snapshot.pending.id, snapshot.pending.title); },
          }, snapshot.busy ? '移入中…' : '移入回收站') : null,
          snapshot.purgeTarget ? h('button', {
            type: 'button', className: 'dst-btn dst-danger-solid', disabled: snapshot.busy,
            onClick: () => { void purgeSession(snapshot.purgeTarget.id, snapshot.purgeTarget.title); },
          }, snapshot.busy ? '删除中…' : '彻底删除') : null,
          snapshot.batchConfirm ? h('button', {
            type: 'button', className: 'dst-btn dst-solid', disabled: snapshot.busy,
            onClick: () => { void trashSelected(snapshot.batchConfirm.ids); },
          }, snapshot.busy ? '移入中…' : ('移入回收站（' + String(snapshot.batchConfirm.ids.length) + '）')) : null,
          !confirming && !batchMode ? h('button', {
            type: 'button', className: 'dst-btn dst-ghost dst-danger-text', disabled: snapshot.busy,
            onClick: () => { void sweepTrash(); },
          }, '清理已到期') : null,
          !confirming && batchMode ? h('button', {
            type: 'button', className: 'dst-btn dst-solid', disabled: snapshot.busy || selectedCount === 0,
            onClick: () => emit({ batchConfirm: { ids: [...snapshot.selected] }, error: null, notice: null }),
          }, '删除选中（' + String(selectedCount) + '）') : null,
        )),
      ));
    }

    /**
     * Batch tab: one workspace at a time, chosen from a workspace strip. Every
     * group keeps its own path, count and select-all, so sessions from different
     * workspaces are never mixed in one list.
     * Running sessions cannot be trashed, so their checkbox is disabled.
     */
    function BatchList(snapshot) {
      if (snapshot.wsLoading && !snapshot.wsLoaded) {
        return h('div', null, [0, 1, 2].map((key) => h('div', { key, className: 'dst-skeleton' })));
      }
      if (!snapshot.workspaces.length) {
        return h('div', { className: 'dst-empty' },
          h('div', { className: 'dst-empty-title' }, '没有可删除的会话'),
          h('p', { className: 'dst-empty-hint' }, '这个 Host 里没有登记会话的工作区，或者会话都已经在回收站里。'),
        );
      }

      const index = Math.min(Math.max(Number(snapshot.batchWs) || 0, 0), snapshot.workspaces.length - 1);
      const workspace = snapshot.workspaces[index];
      const ids = workspace.sessions.filter((session) => !session.running).map((session) => session.id);
      const allSelected = ids.length > 0 && ids.every((id) => snapshot.selected.includes(id));
      const folder = String(workspace.path || workspace.title || '').split(/[\\/]/).filter(Boolean).pop() || '未命名工作区';

      return h('div', null,
        h('div', { className: 'dst-ws-strip', role: 'tablist', 'aria-label': '工作区' },
          snapshot.workspaces.map((entry, position) => {
            const label = String(entry.path || entry.title || '').split(/[\\/]/).filter(Boolean).pop() || '未命名';
            return h('button', {
              key: entry.path || label,
              type: 'button', className: 'dst-chip', role: 'tab', 'aria-selected': position === index,
              'aria-pressed': position === index,
              title: entry.path,
              onClick: () => emit({ batchWs: position }),
            }, label + ' · ' + String(entry.sessions.length));
          })),
        h('div', { className: 'dst-ws' },
          h('div', { className: 'dst-ws-head' },
            h('input', {
              type: 'checkbox', className: 'dst-check', checked: allSelected, disabled: ids.length === 0 || snapshot.busy,
              'aria-label': '全选此工作区', onChange: () => selectMany(ids, !allSelected),
            }),
            h('span', { className: 'dst-ws-path', title: workspace.path },
              folder + '  ·  ' + (workspace.path || '（未命名工作区）')),
            h('span', { className: 'dst-ws-count' }, String(workspace.sessions.length) + ' 个'),
          ),
          workspace.sessions.length === 0
            ? h('div', { className: 'dst-empty' },
              h('div', { className: 'dst-empty-title' }, '这个工作区没有会话'),
              h('p', { className: 'dst-empty-hint' }, '会话都已删除，或还没在这个工作区里开始过对话。'))
            : workspace.sessions.map((session) => h('label', { className: 'dst-brow', key: session.id },
              h('input', {
                type: 'checkbox', className: 'dst-check', checked: snapshot.selected.includes(session.id),
                disabled: session.running || snapshot.busy,
                onChange: () => toggleSelected(session.id),
              }),
              h('span', { className: 'dst-brow-title', title: session.title || session.id }, session.title || '未命名会话'),
              session.running ? h('span', { className: 'dst-brow-running' }, '运行中') : null,
              h('span', { className: 'dst-brow-meta' },
                [formatSize(session.sizeBytes), session.createdAt ? formatWhen(new Date(session.createdAt).toISOString()) : '']
                  .filter(Boolean).join(' · ')),
            )),
        ));
    }

    function LoadingOrList(snapshot, groups, visible) {
      if (snapshot.loading && !snapshot.loaded) {
        return h('div', null, [0, 1, 2, 3].map((key) => h('div', { key, className: 'dst-skeleton' })));
      }
      if (!snapshot.entries.length) {
        return h('div', { className: 'dst-empty' },
          h('div', { className: 'dst-empty-glyph' }, h(TrashIcon, { size: 34 })),
          h('div', { className: 'dst-empty-title' }, '回收站是空的'),
          h('p', { className: 'dst-empty-hint' }, '在侧栏的会话行上悬停，点垃圾桶图标就能把它移进来；30 天内随时可以恢复。'),
        );
      }
      if (!visible.length) {
        return h('div', { className: 'dst-empty' },
          h('div', { className: 'dst-empty-title' }, '没有符合条件的条目'),
          h('p', { className: 'dst-empty-hint' }, '换个关键词，或把筛选切回「全部」。'),
        );
      }
      let index = 0;
      return h('div', null, groups.map((group) => h('div', { key: group.bucket },
        h('div', { className: 'dst-group' }, group.bucket),
        group.entries.map((entry) => h(EntryRow, {
          key: entry.id, entry, snapshot, delay: Math.min(index++, 8) * 22,
        })))));
    }

    /**
     * One trashed session. The path line is a button: clicking copies the full
     * workspace path, which the ellipsis otherwise hides.
     */
    function EntryRow({ entry, snapshot, delay }) {
      const [copied, setCopied] = useState(false);
      useEffect(() => {
        if (!copied) return undefined;
        const timer = setTimeout(() => setCopied(false), 1400);
        return () => clearTimeout(timer);
      }, [copied]);

      const directory = entry.directory || '';
      const copy = async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!directory) return;
        const ok = await copyText(directory);
        if (ok) setCopied(true);
      };

      return h('div', { className: 'dst-entry', style: { animationDelay: delay + 'ms' } },
        h('div', { className: 'dst-entry-main' },
          h('div', { className: 'dst-entry-title', title: entry.title || entry.id }, entry.title || '未命名会话'),
          h('div', { className: 'dst-entry-meta' },
            h('button', {
              type: 'button', className: 'dst-path' + (copied ? ' copied' : ''),
              title: directory ? '点击复制：' + directory : entry.id,
              'aria-label': directory ? '复制工作区路径：' + directory : '没有工作区路径',
              onClick: (event) => { void copy(event); },
            }, copied ? '已复制到剪贴板' : (directory || '（无工作区路径）')),
          ),
          h('div', { className: 'dst-entry-meta dst-entry-sub' },
            entry.sizeBytes ? h('span', null, formatSize(entry.sizeBytes)) : null,
            entry.sizeBytes ? h('span', { className: 'dst-dot' }) : null,
            h('span', { className: 'dst-nowrap' }, '删除于 ' + formatWhen(entry.deletedAt)),
            h('span', { className: 'dst-dot' }),
            h('span', { className: 'dst-nowrap dst-mono-id', title: entry.id }, entry.id.slice(0, 12) + '…'),
          )),
        h('div', { className: 'dst-entry-side' },
          h('div', { className: 'dst-life', title: '剩余 ' + String(entry.daysLeft) + ' 天' },
            h('i', { style: { width: Math.max(4, Math.round((entry.daysLeft / Math.max(1, snapshot.retentionDays)) * 100)) + '%' } })),
          h('span', {
            className: 'dst-days' + (entry.daysLeft <= 0 ? ' urgent' : entry.daysLeft <= 7 ? ' warn' : ''),
          }, entry.daysLeft > 0 ? String(entry.daysLeft) + ' 天' : '已到期'),
          h('div', { className: 'dst-actions' },
            h('button', {
              type: 'button', className: 'dst-btn dst-ghost', disabled: snapshot.busy,
              title: '把这个会话放回原工作区', onClick: () => { void restoreSession(entry.id, entry.title); },
            }, '恢复'),
            h('button', {
              type: 'button', className: 'dst-btn dst-ghost dst-danger-text', disabled: snapshot.busy,
              title: '立即彻底删除，不可恢复',
              onClick: () => emit({ purgeTarget: entry, error: null, notice: null }),
            }, '彻底删除'),
          )),
      );
    }

    /**
     * Copy to the clipboard, falling back to a hidden textarea when the page is
     * not a secure context (clipboard API missing or refused).
     * @param {string} text - text to copy.
     * @returns {Promise<boolean>} whether the copy succeeded.
     */
    async function copyText(text) {
      try {
        if (globalThis.navigator && globalThis.navigator.clipboard && typeof globalThis.navigator.clipboard.writeText === 'function') {
          await globalThis.navigator.clipboard.writeText(text);
          return true;
        }
      } catch { /* fall through to the legacy path */ }
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '-1000px';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(area);
        return ok;
      } catch {
        return false;
      }
    }

    /* ---------- slot entries ---------- */

    function FooterTrashButton(props) {
      const snapshot = useStore();
      const wide = props && props.wide === true;
      return h('span', { className: 'dst-scope', style: { display: 'inline-flex', alignItems: 'center' } },
        h('style', { 'data-plugin-css': NS }, CSS),
        h('button', {
          type: 'button', className: 'dst-btn', title: '会话回收站', 'aria-label': '会话回收站',
          onClick: () => openTrash('trash'),
        },
        h(TrashIcon, { size: 14 }),
        wide ? h('span', null, '回收站') : null,
        snapshot.entries.length > 0
          ? h('span', { className: 'dst-badge' }, String(snapshot.entries.length))
          : null),
        h(TrashPanel),
      );
    }

    /**
     * Second sidebar-footer entry: opens the same panel straight on the batch tab.
     * Users looked for batch delete next to the trash button, not inside it.
     */
    function FooterBatchButton(props) {
      const wide = props && props.wide === true;
      return h('span', { className: 'dst-scope', style: { display: 'inline-flex', alignItems: 'center' } },
        h('button', {
          type: 'button', className: 'dst-btn', title: '批量删除会话', 'aria-label': '批量删除会话',
          onClick: () => openTrash('batch'),
        },
        h(BatchIcon, { size: 14 }),
        wide ? h('span', null, '批量删除') : null),
      );
    }

    function DeleteRowButton(props) {
      const sessionId = props && props.sessionId;
      const title = props && props.displayTitle ? String(props.displayTitle) : '';
      if (!sessionId) return null;
      return h('button', {
        type: 'button', className: 'dst-scope dst-btn dst-icon-btn',
        title: '移入回收站（30 天内可恢复）', 'aria-label': '移入回收站（30 天内可恢复）',
        onClick: () => emit({ open: true, pending: { id: String(sessionId), title }, purgeTarget: null, error: null, notice: null, blocked: false }),
      }, h(TrashIcon, { size: 14 }));
    }

    /* ---------- plugin entry ---------- */

    return {
      name: NS,
      version: VERSION,
      inject: ['slots', 'locale'],
      /** Diagnostics for tests and DevTools: proves which refresh path is used. */
      __probe: {
        hasSessions: () => Boolean(sessionsService()),
        refreshSidebarList,
      },
      apply(ctx) {
        appCtx = ctx;
        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'dsh-doc-delete.footer', order: 20, locale: NS,
        }, FooterTrashButton)), 'dsh-doc-delete: footer action');
        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'dsh-doc-delete.batch', order: 21, locale: NS,
        }, FooterBatchButton)), 'dsh-doc-delete: footer batch action');
        ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.row.action', id: 'dsh-doc-delete.delete', order: 400, locale: NS,
        }, DeleteRowButton)), 'dsh-doc-delete: session row action');
        ctx.effect(() => {
          void refreshTrash();
          return () => {
            listeners.clear();
            state = Object.assign({}, state, { open: false, pending: null, purgeTarget: null });
            appCtx = null;
          };
        }, 'dsh-doc-delete: client state');
      },
    };
  },
});
