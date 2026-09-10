(() => {
  'use strict';

  const TAG = '[workspace-speeddial-bridge]';
  const PREF_WORKSPACES = 'vivaldi.workspaces.list';
  const PREF_SD_ORDER = 'vivaldi.startpage.speed_dial.order';
  const PREF_SD_ACTIVE = 'vivaldi.startpage.speed_dial.restore_page_id';
  const DASHBOARD_LAYOUT_STORAGE_KEY = 'workspace-speeddial-bridge.dashboard-layout.v2';
  const DASHBOARD_LAYOUT_STORAGE_VERSION = 2;
  const DASHBOARD_GLOBAL_SCOPE = 'global';
  const DASHBOARD_LAYOUT_CLASS = 'workspace-speeddial-dashboard-layout';
  const DASHBOARD_LAYOUT_EDITING_CLASS = 'workspace-speeddial-dashboard-layout-editing';
  const DASHBOARD_WIDGET_CLASS = 'workspace-speeddial-managed-widget';
  const DASHBOARD_DRAGGING_CLASS = 'workspace-speeddial-widget-dragging';
  const DASHBOARD_RESIZING_CLASS = 'workspace-speeddial-widget-resizing';
  const DASHBOARD_DRAG_HANDLE_CLASS = 'workspace-speeddial-widget-drag-handle';
  const DASHBOARD_RESIZE_HANDLE_CLASS = 'workspace-speeddial-widget-resize-handle';
  const DASHBOARD_GRID = 24;
  const DASHBOARD_MIN_WIDGET_WIDTH = 168;
  const DASHBOARD_MIN_WIDGET_HEIGHT = 120;
  const DASHBOARD_MAX_WIDGET_WIDTH = 4096;
  const DASHBOARD_MAX_WIDGET_HEIGHT = 1200;
  const DASHBOARD_MAX_LAYOUT_HEIGHT = 4096;
  const DASHBOARD_MIN_LAYOUT_HEIGHT = 240;
  const DASHBOARD_BOTTOM_ACTION_SPACE = 96;
  const DASHBOARD_CATCHUP_DELAYS = [0, 40, 120, 280];
  const AUTO_SYNC_VISIBLE_SPEED_DIAL = false;
  const DEFAULT_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg">\n  <path d="M9.5 0.5H6.5V15.5H9.5V0.5Z" stroke-linecap="round" stroke-linejoin="round"/>\n  <path d="M3.5 10.5H0.5V15.5H3.5V10.5Z" stroke-linecap="round" stroke-linejoin="round"/>\n  <path d="M15.5 5.5H12.5V15.5H15.5V5.5Z" stroke-linecap="round" stroke-linejoin="round"/>\n</svg>\n';
  const isMain = location.pathname.endsWith('/main.html');
  const isWindow = location.pathname.endsWith('/window.html');
  let lastDashboardScope = DASHBOARD_GLOBAL_SCOPE;
  let dashboardLayoutMemoryStore = null;

  const norm = (value) => String(value || '').trim().toLocaleLowerCase();
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const log = (...args) => console.log(TAG, ...args);
  function asPromise(fn, ...args) {
    return new Promise((resolve, reject) => {
      try {
        const result = fn(...args, resolve);
        if (result && typeof result.then === 'function') result.then(resolve, reject);
      } catch (error) {
        reject(error);
      }
    });
  }
  const getPref = (path) => asPromise(vivaldi.prefs.get, path);
  const setPref = async (path, value) => vivaldi.prefs.set({ path, value });
  const getTree = () => asPromise(chrome.bookmarks.getTree);
  const getFolderIds = () => asPromise(vivaldi.bookmarksPrivate.getFolderIds);
  const createBookmark = (details) => asPromise(chrome.bookmarks.create, details);
  const updateBookmark = (id, details) => asPromise(chrome.bookmarks.update, id, details);
  const removeTree = (id) => asPromise(chrome.bookmarks.removeTree, id);

  function flatten(nodes, out = []) {
    for (const node of nodes || []) {
      out.push(node);
      if (node.children) flatten(node.children, out);
    }
    return out;
  }
  const byId = (items) => new Map(items.map((item) => [String(item.id), item]));
  function byName(items, key) {
    const map = new Map();
    for (const item of items) {
      const name = norm(item[key]);
      if (name && !map.has(name)) map.set(name, item);
    }
    return map;
  }
  async function snapshot(workspacesOverride) {
    const [workspacesPref, tree, folderIds] = await Promise.all([
      getPref(PREF_WORKSPACES),
      getTree(),
      getFolderIds(),
    ]);
    const all = flatten(tree);
    return {
      workspaces: workspacesOverride || (Array.isArray(workspacesPref) ? workspacesPref : []),
      dials: all.filter((item) =>
        String(item.parentId) === String(folderIds.bookmarks) &&
        (item.speeddial === true || item.meta_info?.Speeddial === 'true')
      ),
      all,
      rootId: String(folderIds.bookmarks),
      trashId: String(folderIds.trash),
    };
  }

  function webpackRequire() {
    let req;
    self.webpackChunkgapp_browser_react.push([[Math.random()], {}, (runtime) => { req = runtime; }]);
    return req;
  }

  async function startCore() {
    const req = webpackRequire();
    const workspaceActions = req(29104).Z;
    const workspaceStore = req(53454).Z;
    const windowStore = req(15489).ZP;
    const state = {
      busy: false,
      previous: null,
      map: {},
      lastWorkspaceId: null,
      lastDialId: null,
      suppressDialUntil: 0,
      pendingWorkspaceNames: {},
    };

    const currentWorkspaces = () => workspaceStore.getWorkspaces();
    const currentWindowId = () => windowStore.getLastActiveBrowserWindowId();
    const currentWorkspaceId = () => {
      const windowId = currentWindowId();
      const id = windowId != null ? workspaceStore.getActiveWorkspaceId(windowId) : undefined;
      return id != null ? String(id) : null;
    };
    function rebuildMap(data) {
      state.map = {};
      const workspaces = byName(data.workspaces, 'name');
      const dials = byName(data.dials, 'title');
      for (const [name, workspace] of workspaces) {
        const dial = dials.get(name);
        if (dial) state.map[String(workspace.id)] = String(dial.id);
      }
    }
    function rememberPendingWorkspaceName(name) {
      const key = norm(name);
      if (key) state.pendingWorkspaceNames[key] = Date.now() + 10000;
    }
    function hasPendingWorkspaceName(name) {
      const key = norm(name);
      if (!key) return false;
      const expires = state.pendingWorkspaceNames[key] || 0;
      if (expires > Date.now()) return true;
      delete state.pendingWorkspaceNames[key];
      return false;
    }
    function clearPendingWorkspaceName(name) {
      const key = norm(name);
      if (key) delete state.pendingWorkspaceNames[key];
    }
    async function dedupeWorkspacesByName(data) {
      const windowId = currentWindowId();
      if (windowId == null) return false;
      const groups = new Map();
      for (const workspace of data.workspaces) {
        const key = norm(workspace.name);
        if (!key) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(workspace);
      }

      const activeWorkspaceId = currentWorkspaceId();
      let changed = false;
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        const keep = group.find((workspace) => String(workspace.id) === activeWorkspaceId) || group[0];
        for (const workspace of group) {
          if (String(workspace.id) === String(keep.id)) continue;
          workspaceActions.removeWorkspace(windowId, Number(workspace.id));
          delete state.map[String(workspace.id)];
          changed = true;
          log('removed duplicate Workspace', workspace.name, workspace.id);
        }
      }
      return changed;
    }
    async function normalizeDialOrder(data) {
      let order = await getPref(PREF_SD_ORDER);
      order = Array.isArray(order) ? order.map((id) => String(id)) : [];
      const dialIds = data.dials.map((dial) => String(dial.id));
      const valid = new Set(dialIds);
      const normalized = order.filter((id, index) => valid.has(id) && order.indexOf(id) === index);
      for (const id of dialIds) {
        if (!normalized.includes(id)) normalized.push(id);
      }
      if (JSON.stringify(order) !== JSON.stringify(normalized)) {
        await setPref(PREF_SD_ORDER, normalized);
        log('normalized Speed Dial order', normalized);
      }
    }
    async function ensureRuntimeWorkspaces(data) {
      for (const workspace of data.workspaces) {
        if (!workspaceStore.getWorkspaceById(workspace.id)) {
          workspaceActions.addWorkspaceWithId(workspace.id, workspace.name, workspace.icon || DEFAULT_ICON, workspace.emoji);
        }
      }
    }
    async function promoteSelectedTopLevelFolderToDial(data) {
      const selectedId = String(await getPref(PREF_SD_ACTIVE) || '');
      if (!selectedId) return false;
      const selected = data.all.find((item) => String(item.id) === selectedId);
      if (!selected || selected.url || String(selected.parentId) !== String(data.rootId)) return false;
      if (selected.speeddial === true || selected.meta_info?.Speeddial === 'true') return false;
      await updateBookmark(selected.id, { speeddial: true });
      let order = await getPref(PREF_SD_ORDER);
      order = Array.isArray(order) ? [...order] : [];
      if (!order.some((id) => String(id) === String(selected.id))) {
        order.push(selected.id);
        await setPref(PREF_SD_ORDER, order);
      }
      log('promoted the active folder to a Speed Dial group', selected.title);
      return true;
    }
    async function createMissingPairs(data) {
      const workspacesByName = byName(data.workspaces, 'name');
      const dialsByName = byName(data.dials, 'title');
      const trashedDialsByName = byName(
        data.all.filter((item) =>
          String(item.parentId) === String(data.trashId) &&
          (item.speeddial === true || item.meta_info?.Speeddial === 'true')
        ),
        'title',
      );
      let order = await getPref(PREF_SD_ORDER);
      order = Array.isArray(order) ? [...order] : [];
      let orderChanged = false;
      const windowId = currentWindowId();

      for (const workspace of data.workspaces) {
        if (!dialsByName.has(norm(workspace.name))) {
          if (trashedDialsByName.has(norm(workspace.name))) {
            if (windowId != null) await workspaceActions.removeWorkspace(windowId, Number(workspace.id));
            continue;
          }
          const dial = await createBookmark({ parentId: data.rootId, title: workspace.name });
          await updateBookmark(dial.id, { speeddial: true });
          if (!order.some((id) => String(id) === String(dial.id))) {
            order.push(dial.id);
            orderChanged = true;
          }
          state.map[String(workspace.id)] = String(dial.id);
          dialsByName.set(norm(workspace.name), dial);
        }
      }
      for (const dial of data.dials) {
        const name = norm(dial.title);
        if (!workspacesByName.has(name) && !hasPendingWorkspaceName(dial.title)) {
          const id = Date.now() + Math.floor(Math.random() * 1000);
          const icon = data.workspaces[0]?.icon || DEFAULT_ICON;
          workspaceActions.addWorkspaceWithId(id, dial.title, icon, undefined);
          rememberPendingWorkspaceName(dial.title);
          state.map[String(id)] = String(dial.id);
          workspacesByName.set(name, { id, name: dial.title, icon });
        } else if (workspacesByName.has(name)) {
          clearPendingWorkspaceName(dial.title);
        }
      }
      if (orderChanged) await setPref(PREF_SD_ORDER, order);
    }
    async function propagateChanges(data) {
      if (!state.previous) return;
      const oldWorkspaces = byId(state.previous.workspaces);
      const newWorkspaces = byId(data.workspaces);
      const oldDials = byId(state.previous.dials);
      const newDials = byId(data.dials);
      const currentWorkspacesByName = byName(data.workspaces, 'name');
      const currentDialsByName = byName(data.dials, 'title');
      let order = await getPref(PREF_SD_ORDER);
      order = Array.isArray(order) ? [...order] : [];
      let orderChanged = false;
      const windowId = currentWindowId();

      for (const [workspaceId, dialId] of Object.entries(state.map)) {
        const oldWorkspace = oldWorkspaces.get(workspaceId);
        const newWorkspace = newWorkspaces.get(workspaceId);
        const oldDial = oldDials.get(dialId);
        const newDial = newDials.get(dialId);

        if (oldWorkspace && !newWorkspace && newDial) {
          if (currentWorkspacesByName.has(norm(oldWorkspace.name))) continue;
          await removeTree(dialId);
          order = order.filter((id) => String(id) !== String(dialId));
          orderChanged = true;
          delete state.map[workspaceId];
          continue;
        }
        if (oldDial && !newDial && newWorkspace) {
          if (currentDialsByName.has(norm(oldDial.title))) continue;
          if (windowId != null) await workspaceActions.removeWorkspace(windowId, Number(workspaceId));
          delete state.map[workspaceId];
          continue;
        }
        if (oldWorkspace && newWorkspace && oldDial && newDial) {
          const workspaceRenamed = oldWorkspace.name !== newWorkspace.name;
          const dialRenamed = oldDial.title !== newDial.title;
          if (workspaceRenamed && !dialRenamed) {
            await updateBookmark(dialId, { title: newWorkspace.name });
          } else if (dialRenamed && !workspaceRenamed) {
            workspaceActions.setName(Number(workspaceId), newDial.title);
          }
        }
      }
      if (orderChanged) await setPref(PREF_SD_ORDER, order);
    }
    async function syncWorkspaceToDial() {
      const workspaceId = currentWorkspaceId();
      if (!workspaceId || workspaceId === state.lastWorkspaceId) return;
      state.lastWorkspaceId = workspaceId;
      const dialId = state.map[workspaceId];
      if (!dialId) return;
      state.lastDialId = String(dialId);
      state.suppressDialUntil = Date.now() + 1500;
      if (String(await getPref(PREF_SD_ACTIVE) || '') !== String(dialId)) await setPref(PREF_SD_ACTIVE, String(dialId));
    }
    async function syncDialToWorkspace(data) {
      const dialId = String(await getPref(PREF_SD_ACTIVE) || '');
      if (!dialId || dialId === state.lastDialId) return;
      state.lastDialId = dialId;
      if (Date.now() < state.suppressDialUntil) return;
      const workspaceId = Object.keys(state.map).find((id) => String(state.map[id]) === dialId);
      if (!workspaceId || workspaceId === state.lastWorkspaceId) return;
      const index = currentWorkspaces().findIndex((workspace) => String(workspace.id) === String(workspaceId));
      const windowId = currentWindowId();
      if (index >= 0 && windowId != null) workspaceActions.activateWorkspaceByIndex(windowId, index);
    }
    async function tick() {
      if (state.busy) return;
      state.busy = true;
      try {
        let data = await snapshot(currentWorkspaces());
        await ensureRuntimeWorkspaces(await snapshot());
        data = await snapshot(currentWorkspaces());
        if (await promoteSelectedTopLevelFolderToDial(data)) data = await snapshot(currentWorkspaces());
        await normalizeDialOrder(data);
        await propagateChanges(data);
        data = await snapshot(currentWorkspaces());
        if (await dedupeWorkspacesByName(data)) data = await snapshot(currentWorkspaces());
        rebuildMap(data);
        await createMissingPairs(data);
        data = await snapshot(currentWorkspaces());
        if (await dedupeWorkspacesByName(data)) data = await snapshot(currentWorkspaces());
        rebuildMap(data);
        await syncWorkspaceToDial();
        await syncDialToWorkspace(data);
        state.previous = data;
      } catch (error) {
        console.warn(TAG, error);
      } finally {
        state.busy = false;
      }
    }
    log('core started');
    tick();
    setInterval(tick, 700);
    chrome.bookmarks.onCreated?.addListener(tick);
    chrome.bookmarks.onChanged?.addListener(tick);
    chrome.bookmarks.onRemoved?.addListener(tick);
  }

  function installDashboardLayoutStyle() {
    if (document.getElementById('workspace-speeddial-dashboard-layout-style')) return;
    const style = document.createElement('style');
    style.id = 'workspace-speeddial-dashboard-layout-style';
    style.textContent = `
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS} {
        --workspace-speeddial-layout-width: calc(100vw - 16px);
        --workspace-speeddial-layout-height: 520px;
        --workspace-speeddial-grid-size: ${DASHBOARD_GRID}px;
        position: relative !important;
        left: 50% !important;
        translate: -50% 0 !important;
        display: block !important;
        width: var(--workspace-speeddial-layout-width) !important;
        max-width: none !important;
        min-height: ${DASHBOARD_MIN_LAYOUT_HEIGHT}px !important;
        height: var(--workspace-speeddial-layout-height) !important;
        margin-bottom: ${DASHBOARD_BOTTOM_ACTION_SPACE}px !important;
        margin-left: auto !important;
        margin-right: auto !important;
        overflow: visible !important;
        transition: none !important;
        box-sizing: border-box !important;
      }
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS}::before {
        content: "";
        position: absolute;
        inset: 0;
        pointer-events: none;
        opacity: 0;
        background-image:
          linear-gradient(to right, color-mix(in srgb, var(--colorFg), transparent 88%) 1px, transparent 1px),
          linear-gradient(to bottom, color-mix(in srgb, var(--colorFg), transparent 88%) 1px, transparent 1px);
        background-size: var(--workspace-speeddial-grid-size) var(--workspace-speeddial-grid-size);
        transition: opacity 120ms ease-out;
        z-index: 0;
      }
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS}.${DASHBOARD_LAYOUT_EDITING_CLASS}::before {
        opacity: 0.4;
      }
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS} > .dashboard-widget.${DASHBOARD_WIDGET_CLASS} {
        position: absolute !important;
        left: 0 !important;
        top: 0 !important;
        width: var(--workspace-speeddial-widget-width) !important;
        height: var(--workspace-speeddial-widget-height) !important;
        min-width: 0 !important;
        min-height: 0 !important;
        margin: 0 !important;
        transform: translate(var(--workspace-speeddial-widget-x), var(--workspace-speeddial-widget-y)) !important;
        transition: box-shadow 120ms ease-out, opacity 120ms ease-out !important;
        box-sizing: border-box !important;
        z-index: 1;
      }
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS} > .dashboard-widget.${DASHBOARD_WIDGET_CLASS}.${DASHBOARD_DRAGGING_CLASS},
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS} > .dashboard-widget.${DASHBOARD_WIDGET_CLASS}.${DASHBOARD_RESIZING_CLASS} {
        z-index: 20;
        will-change: transform, width, height;
        box-shadow: 0 0 0 1px var(--colorHighlightBg), 0 10px 28px rgba(0, 0, 0, 0.32);
      }
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS} > .dashboard-widget.${DASHBOARD_WIDGET_CLASS} .dashboard-widget-header {
        cursor: grab;
      }
      .Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS} > .dashboard-widget.${DASHBOARD_WIDGET_CLASS}.${DASHBOARD_DRAGGING_CLASS} .dashboard-widget-header {
        cursor: grabbing;
      }
      .${DASHBOARD_DRAG_HANDLE_CLASS} {
        position: absolute;
        left: 6px;
        top: 6px;
        width: 22px;
        height: 22px;
        border-radius: 5px;
        cursor: grab;
        z-index: 30;
        touch-action: none;
        pointer-events: auto;
        opacity: 0.55;
        background:
          radial-gradient(circle, color-mix(in srgb, var(--colorFg), transparent 22%) 1.5px, transparent 2px) 2px 2px / 7px 7px;
      }
      .dashboard-widget.${DASHBOARD_DRAGGING_CLASS} .${DASHBOARD_DRAG_HANDLE_CLASS} {
        cursor: grabbing;
        opacity: 1;
      }
      .${DASHBOARD_RESIZE_HANDLE_CLASS} {
        position: absolute;
        right: 0;
        bottom: 0;
        width: 18px;
        height: 18px;
        border-bottom-right-radius: inherit;
        cursor: nwse-resize;
        z-index: 30;
        touch-action: none;
        pointer-events: auto;
      }
      .${DASHBOARD_RESIZE_HANDLE_CLASS}::before {
        content: "";
        position: absolute;
        right: 4px;
        bottom: 4px;
        width: 8px;
        height: 8px;
        border-right: 2px solid color-mix(in srgb, var(--colorFg), transparent 35%);
        border-bottom: 2px solid color-mix(in srgb, var(--colorFg), transparent 35%);
      }
      .${DASHBOARD_RESIZE_HANDLE_CLASS}:hover::before,
      .dashboard-widget.${DASHBOARD_RESIZING_CLASS} .${DASHBOARD_RESIZE_HANDLE_CLASS}::before {
        border-color: var(--colorHighlightBg);
      }
    `;
    document.head.appendChild(style);
  }

  function readDashboardLayoutStore() {
    if (dashboardLayoutMemoryStore) return dashboardLayoutMemoryStore;
    try {
      const raw = localStorage.getItem(DASHBOARD_LAYOUT_STORAGE_KEY);
      if (!raw) {
        dashboardLayoutMemoryStore = { version: DASHBOARD_LAYOUT_STORAGE_VERSION, scopes: {} };
        return dashboardLayoutMemoryStore;
      }
      const store = JSON.parse(raw);
      if (store && store.version === DASHBOARD_LAYOUT_STORAGE_VERSION && store.scopes && typeof store.scopes === 'object') {
        dashboardLayoutMemoryStore = store;
        return dashboardLayoutMemoryStore;
      }
    } catch (_) {
      // Ignore malformed or unavailable localStorage data.
    }
    dashboardLayoutMemoryStore = { version: DASHBOARD_LAYOUT_STORAGE_VERSION, scopes: {} };
    return dashboardLayoutMemoryStore;
  }

  function isDashboardLayoutStore(value) {
    return Boolean(value && value.version === DASHBOARD_LAYOUT_STORAGE_VERSION && value.scopes && typeof value.scopes === 'object');
  }

  function chromeStorageLocalGet(key) {
    return new Promise((resolve, reject) => {
      if (!globalThis.chrome?.storage?.local?.get) {
        resolve({});
        return;
      }
      globalThis.chrome.storage.local.get(key, (result) => {
        const error = globalThis.chrome.runtime?.lastError;
        if (error) reject(error);
        else resolve(result || {});
      });
    });
  }

  function chromeStorageLocalSet(value) {
    return new Promise((resolve, reject) => {
      if (!globalThis.chrome?.storage?.local?.set) {
        resolve();
        return;
      }
      globalThis.chrome.storage.local.set(value, () => {
        const error = globalThis.chrome.runtime?.lastError;
        if (error) reject(error);
        else resolve();
      });
    });
  }

  async function loadDashboardLayoutStore() {
    try {
      const result = await chromeStorageLocalGet(DASHBOARD_LAYOUT_STORAGE_KEY);
      const store = result[DASHBOARD_LAYOUT_STORAGE_KEY];
      if (isDashboardLayoutStore(store)) {
        dashboardLayoutMemoryStore = store;
        return store;
      }
    } catch (error) {
      console.warn(TAG, 'cannot load dashboard layout from chrome.storage.local', error);
    }

    const store = readDashboardLayoutStore();
    if (isDashboardLayoutStore(store)) {
      chromeStorageLocalSet({ [DASHBOARD_LAYOUT_STORAGE_KEY]: store }).catch((error) => {
        console.warn(TAG, 'cannot migrate dashboard layout to chrome.storage.local', error);
      });
    }
    return store;
  }

  function writeDashboardLayoutStore(store) {
    dashboardLayoutMemoryStore = store;
    try {
      localStorage.setItem(DASHBOARD_LAYOUT_STORAGE_KEY, JSON.stringify(store));
    } catch (error) {
      console.warn(TAG, 'cannot save dashboard layout to localStorage', error);
    }
    chromeStorageLocalSet({ [DASHBOARD_LAYOUT_STORAGE_KEY]: store }).catch((error) => {
      console.warn(TAG, 'cannot save dashboard layout to chrome.storage.local', error);
    });
  }

  function cloneDashboardLayoutScope(scope) {
    try {
      return JSON.parse(JSON.stringify(scope || {}));
    } catch (_) {
      return { ...(scope || {}) };
    }
  }

  function scopedDashboardLayout(store, scope) {
    if (!store.scopes || typeof store.scopes !== 'object') store.scopes = {};
    if (!store.scopes[scope] || typeof store.scopes[scope] !== 'object') store.scopes[scope] = {};
    if (
      scope !== DASHBOARD_GLOBAL_SCOPE &&
      Object.keys(store.scopes[scope]).length === 0 &&
      store.scopes[DASHBOARD_GLOBAL_SCOPE] &&
      Object.keys(store.scopes[DASHBOARD_GLOBAL_SCOPE]).length > 0
    ) {
      store.scopes[scope] = cloneDashboardLayoutScope(store.scopes[DASHBOARD_GLOBAL_SCOPE]);
    }
    return store.scopes[scope];
  }

  function currentDashboardScope() {
    const activeButton = document.querySelector('button.button-startpage.active[data-id]');
    if (activeButton?.dataset.id) lastDashboardScope = String(activeButton.dataset.id);
    return lastDashboardScope;
  }

  function findDashboardWidgets() {
    return document.querySelector('.Dashboard-Widgets:not(.Dashboard-Widgets-Drop)');
  }

  function dashboardWidgets(container) {
    return Array.from(container.querySelectorAll(':scope > .dashboard-widget'));
  }

  function mutationTouchesDashboardStructure(mutation) {
    const isDashboardNode = (node) =>
      node instanceof Element &&
      (
        node.classList.contains('Dashboard-Widgets') ||
        node.classList.contains('dashboard-widget') ||
        Boolean(node.querySelector?.('.Dashboard-Widgets, .dashboard-widget'))
      );
    return (
      isDashboardNode(mutation.target) ||
      Array.from(mutation.addedNodes).some(isDashboardNode) ||
      Array.from(mutation.removedNodes).some(isDashboardNode)
    );
  }

  function dashboardLayoutWidth(container) {
    const margin = window.innerWidth < 700 ? 8 : 16;
    const width = clamp(window.innerWidth - margin, 320, 4096);
    container.style.setProperty('--workspace-speeddial-layout-width', `${width}px`);
    return width;
  }

  function snapDashboardValue(value) {
    return Math.round(Number(value || 0) / DASHBOARD_GRID) * DASHBOARD_GRID;
  }

  function cleanDashboardDimension(value, min, max) {
    return clamp(snapDashboardValue(value), min, max);
  }

  function normalizeDashboardItem(item, containerWidth) {
    const maxWidth = Math.max(DASHBOARD_MIN_WIDGET_WIDTH, Math.min(DASHBOARD_MAX_WIDGET_WIDTH, containerWidth));
    const width = cleanDashboardDimension(item?.w || item?.width || 320, DASHBOARD_MIN_WIDGET_WIDTH, maxWidth);
    const height = cleanDashboardDimension(item?.h || item?.height || 240, DASHBOARD_MIN_WIDGET_HEIGHT, DASHBOARD_MAX_WIDGET_HEIGHT);
    const x = clamp(snapDashboardValue(item?.x), 0, Math.max(0, containerWidth - width));
    const y = clamp(snapDashboardValue(item?.y), 0, Math.max(0, DASHBOARD_MAX_LAYOUT_HEIGHT - height));
    return { x, y, w: width, h: height };
  }

  function normalizeDashboardResizeItem(item, containerWidth) {
    const x = clamp(snapDashboardValue(item?.x), 0, Math.max(0, containerWidth - DASHBOARD_MIN_WIDGET_WIDTH));
    const y = clamp(snapDashboardValue(item?.y), 0, Math.max(0, DASHBOARD_MAX_LAYOUT_HEIGHT - DASHBOARD_MIN_WIDGET_HEIGHT));
    const maxWidth = Math.max(DASHBOARD_MIN_WIDGET_WIDTH, Math.min(DASHBOARD_MAX_WIDGET_WIDTH, containerWidth - x));
    const width = cleanDashboardDimension(item?.w || 320, DASHBOARD_MIN_WIDGET_WIDTH, maxWidth);
    const height = cleanDashboardDimension(item?.h || 240, DASHBOARD_MIN_WIDGET_HEIGHT, DASHBOARD_MAX_WIDGET_HEIGHT);
    return { x, y, w: width, h: height };
  }

  function sameDashboardItem(a, b) {
    return Boolean(a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
  }

  function dashboardItemOverlaps(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function placeDashboardWidget(existingItems, proposed, containerWidth) {
    const item = normalizeDashboardItem(proposed, containerWidth);
    if (!existingItems.some((existing) => dashboardItemOverlaps(item, existing))) return item;

    for (let y = 0; y < DASHBOARD_MAX_LAYOUT_HEIGHT; y += DASHBOARD_GRID) {
      for (let x = 0; x <= Math.max(0, containerWidth - item.w); x += DASHBOARD_GRID) {
        const candidate = { ...item, x, y };
        if (!existingItems.some((existing) => dashboardItemOverlaps(candidate, existing))) return candidate;
      }
    }
    return item;
  }

  function defaultDashboardWidgetWidth(widget) {
    if (widget.classList.contains('regular')) return 240;
    return 320;
  }

  function defaultDashboardWidgetHeight(widget) {
    if (widget.classList.contains('regular')) return 180;
    if (widget.classList.contains('double_height')) return 360;
    return 264;
  }

  function measureNativeDashboardLayout(container, widgets) {
    const containerRect = container.getBoundingClientRect();
    const rects = new Map();
    for (const widget of widgets) {
      const rect = widget.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) continue;
      rects.set(widget, {
        x: snapDashboardValue(rect.left - containerRect.left),
        y: snapDashboardValue(rect.top - containerRect.top),
        w: snapDashboardValue(rect.width),
        h: snapDashboardValue(rect.height),
      });
    }
    return rects;
  }

  function stableDashboardKeyPart(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 180);
  }

  function dashboardWidgetLabel(widget) {
    const labelElement = widget.querySelector([
      '.dashboard-widget-header',
      '[class*="dashboard-widget-header"]',
      '[class*="WidgetHeader"]',
      '[class*="widget-header"]',
      '[class*="Title"]',
      '[class*="title"]',
    ].join(', '));
    return [
      labelElement?.textContent,
      widget.getAttribute('aria-label'),
      widget.getAttribute('title'),
    ].map(stableDashboardKeyPart).find(Boolean);
  }

  function dashboardWidgetType(widget) {
    return Array.from(widget.classList).find((className) =>
      /^Dashboard-.+(Widget|Webpage|Shortcuts)$/.test(className)
    ) || 'dashboard-widget';
  }

  function dashboardWidgetBaseKey(widget, index) {
    const dataKey = [
      widget.dataset.widgetId,
      widget.dataset.id,
      widget.dataset.itemId,
      widget.id,
    ].find(Boolean);
    if (dataKey) return `data:${stableDashboardKeyPart(dataKey)}`;

    const type = dashboardWidgetType(widget);
    const label = dashboardWidgetLabel(widget);
    if (label) return `${type}|label:${label}`;
    return `${type}|slot:${index}`;
  }

  function dashboardWidgetKeyMap(widgets) {
    const counts = new Map();
    const legacyCounts = new Map();
    const map = new Map();
    widgets.forEach((widget, index) => {
      const baseKey = dashboardWidgetBaseKey(widget, index);
      const count = counts.get(baseKey) || 0;
      counts.set(baseKey, count + 1);
      const key = `${baseKey}#${count}`;

      const legacyBaseKey = `${dashboardWidgetType(widget)}|slot:${index}`;
      const legacyCount = legacyCounts.get(legacyBaseKey) || 0;
      legacyCounts.set(legacyBaseKey, legacyCount + 1);
      widget.dataset.workspaceSpeeddialLegacyLayoutKey = `${legacyBaseKey}#${legacyCount}`;
      map.set(widget, key);
    });
    return map;
  }

  function ensureDashboardHandles(widget) {
    if (!Array.from(widget.children).some((child) => child.classList?.contains(DASHBOARD_DRAG_HANDLE_CLASS))) {
      const handle = document.createElement('span');
      handle.className = DASHBOARD_DRAG_HANDLE_CLASS;
      handle.title = 'Move widget';
      handle.setAttribute('aria-hidden', 'true');
      widget.appendChild(handle);
    }
    if (Array.from(widget.children).some((child) => child.classList?.contains(DASHBOARD_RESIZE_HANDLE_CLASS))) return;
    const handle = document.createElement('span');
    handle.className = DASHBOARD_RESIZE_HANDLE_CLASS;
    handle.title = 'Resize widget';
    handle.setAttribute('aria-hidden', 'true');
    widget.appendChild(handle);
  }

  function applyDashboardWidgetLayout(widget, item) {
    widget.classList.add(DASHBOARD_WIDGET_CLASS);
    widget.style.setProperty('--workspace-speeddial-widget-x', `${item.x}px`);
    widget.style.setProperty('--workspace-speeddial-widget-y', `${item.y}px`);
    widget.style.setProperty('--workspace-speeddial-widget-width', `${item.w}px`);
    widget.style.setProperty('--workspace-speeddial-widget-height', `${item.h}px`);
  }

  function updateDashboardLayoutHeight(container, items) {
    const contentHeight = items.reduce((max, item) => Math.max(max, item.y + item.h + DASHBOARD_GRID), 0);
    const height = clamp(
      contentHeight || DASHBOARD_MIN_LAYOUT_HEIGHT,
      DASHBOARD_MIN_LAYOUT_HEIGHT,
      DASHBOARD_MAX_LAYOUT_HEIGHT
    );
    container.style.setProperty('--workspace-speeddial-layout-height', `${height}px`);
  }

  function dashboardEventTarget(event) {
    return event.target instanceof Element ? event.target : event.target?.parentElement;
  }

  function isInteractiveDashboardTarget(target) {
    return Boolean(target?.closest(`button, input, textarea, select, option, a, [contenteditable="true"], .dashboard-widget-menubutton, .${DASHBOARD_RESIZE_HANDLE_CLASS}, .${DASHBOARD_DRAG_HANDLE_CLASS}`));
  }

  function isDashboardHeaderTarget(target) {
    return Boolean(target?.closest('.dashboard-widget-header, [class*="dashboard-widget-header"], [class*="WidgetHeader"], [class*="widget-header"]'));
  }

  function isDashboardTopDragZone(widget, event) {
    const rect = widget.getBoundingClientRect();
    return event.clientY >= rect.top && event.clientY <= rect.top + Math.min(52, Math.max(28, rect.height * 0.2));
  }

  function isDashboardDragTarget(widget, target, event) {
    if (target?.closest(`.${DASHBOARD_DRAG_HANDLE_CLASS}`)) return true;
    if (isInteractiveDashboardTarget(target)) return false;
    return isDashboardHeaderTarget(target) || isDashboardTopDragZone(widget, event);
  }

  function startDashboardLayout() {
    installDashboardLayoutStyle();

    const boundContainers = new WeakSet();
    const state = {
      action: null,
      queued: false,
      catchupTimers: [],
    };

    function applyDashboardLayoutIfIdle() {
      if (!state.action) applyDashboardLayout();
    }

    function scheduleApply() {
      if (state.queued) return;
      state.queued = true;
      requestAnimationFrame(() => {
        state.queued = false;
        applyDashboardLayoutIfIdle();
      });
    }

    function scheduleCatchupApply() {
      for (const timer of state.catchupTimers) clearTimeout(timer);
      state.catchupTimers = DASHBOARD_CATCHUP_DELAYS.map((delay) =>
        setTimeout(applyDashboardLayoutIfIdle, delay)
      );
    }

    function bindContainer(container) {
      if (boundContainers.has(container)) return;
      boundContainers.add(container);
      container.addEventListener('pointerdown', onDashboardPointerDown, true);
    }

    function applyDashboardLayout() {
      try {
        const container = findDashboardWidgets();
        if (!container) return;
        const widgets = dashboardWidgets(container);
        const nativeRects = container.classList.contains(DASHBOARD_LAYOUT_CLASS) ? new Map() : measureNativeDashboardLayout(container, widgets);
        container.classList.add(DASHBOARD_LAYOUT_CLASS);
        container.style.setProperty('--workspace-speeddial-grid-size', `${DASHBOARD_GRID}px`);
        bindContainer(container);

        if (!widgets.length) {
          updateDashboardLayoutHeight(container, []);
          return;
        }

        const containerWidth = dashboardLayoutWidth(container);
        const store = readDashboardLayoutStore();
        const scoped = scopedDashboardLayout(store, currentDashboardScope());
        const keyMap = dashboardWidgetKeyMap(widgets);
        const visibleItems = [];
        let changed = false;

        for (const widget of widgets) {
          const key = keyMap.get(widget);
          widget.dataset.workspaceSpeeddialLayoutKey = key;
          ensureDashboardHandles(widget);

          const legacyKey = widget.dataset.workspaceSpeeddialLegacyLayoutKey;
          if (!scoped[key] && legacyKey && scoped[legacyKey]) {
            scoped[key] = scoped[legacyKey];
            delete scoped[legacyKey];
            changed = true;
          }

          if (!scoped[key]) {
            const measured = nativeRects.get(widget);
            const proposed = {
              x: measured?.x || 0,
              y: measured?.y || 0,
              w: measured?.w || defaultDashboardWidgetWidth(widget),
              h: measured?.h || defaultDashboardWidgetHeight(widget),
            };
            scoped[key] = placeDashboardWidget(visibleItems, proposed, containerWidth);
            changed = true;
          }

          const normalized = normalizeDashboardItem(scoped[key], containerWidth);
          if (!sameDashboardItem(normalized, scoped[key])) {
            scoped[key] = normalized;
            changed = true;
          }
          applyDashboardWidgetLayout(widget, scoped[key]);
          visibleItems.push(scoped[key]);
        }

        updateDashboardLayoutHeight(container, visibleItems);
        if (changed) writeDashboardLayoutStore(store);
      } catch (error) {
        console.warn(TAG, 'dashboard layout failed', error);
      }
    }

    function onDashboardPointerDown(event) {
      if (event.button !== 0) return;
      const target = dashboardEventTarget(event);
      const container = event.currentTarget instanceof Element && event.currentTarget.classList.contains(DASHBOARD_LAYOUT_CLASS)
        ? event.currentTarget
        : target?.closest(`.Dashboard-Widgets.${DASHBOARD_LAYOUT_CLASS}`);
      if (!container) return;
      const resizeHandle = target?.closest(`.${DASHBOARD_RESIZE_HANDLE_CLASS}`);
      const widget = (resizeHandle || target)?.closest('.dashboard-widget');
      if (!widget || widget.parentElement !== container) return;

      const isResize = Boolean(resizeHandle);
      if (!isResize && !isDashboardDragTarget(widget, target, event)) return;

      const key = widget.dataset.workspaceSpeeddialLayoutKey;
      if (!key) return;

      const containerWidth = dashboardLayoutWidth(container);
      const store = readDashboardLayoutStore();
      const scope = currentDashboardScope();
      const scoped = scopedDashboardLayout(store, scope);
      const startItem = normalizeDashboardItem(scoped[key] || {}, containerWidth);
      scoped[key] = startItem;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      state.action = {
        type: isResize ? 'resize' : 'drag',
        pointerId: event.pointerId,
        container,
        widget,
        key,
        store,
        scoped,
        scope,
        startItem,
        currentItem: startItem,
        lastSavedAt: 0,
        startX: event.clientX,
        startY: event.clientY,
        containerWidth,
        visibleKeys: dashboardWidgets(container).map((item) => item.dataset.workspaceSpeeddialLayoutKey).filter(Boolean),
      };

      container.classList.add(DASHBOARD_LAYOUT_EDITING_CLASS);
      widget.classList.add(isResize ? DASHBOARD_RESIZING_CLASS : DASHBOARD_DRAGGING_CLASS);
      try {
        widget.setPointerCapture?.(event.pointerId);
      } catch (_) {
        // Pointer capture is an enhancement; document-level listeners still handle the drag.
      }
      document.addEventListener('pointermove', onDashboardPointerMove, true);
      document.addEventListener('pointerup', finishDashboardPointerAction, true);
      document.addEventListener('pointercancel', finishDashboardPointerAction, true);
    }

    function onDashboardPointerMove(event) {
      const action = state.action;
      if (!action || event.pointerId !== action.pointerId) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      const deltaX = event.clientX - action.startX;
      const deltaY = event.clientY - action.startY;
      const item = action.type === 'resize'
        ? normalizeDashboardResizeItem({
          ...action.startItem,
          w: action.startItem.w + deltaX,
          h: action.startItem.h + deltaY,
        }, action.containerWidth)
        : normalizeDashboardItem({
          ...action.startItem,
          x: action.startItem.x + deltaX,
          y: action.startItem.y + deltaY,
        }, action.containerWidth);

      action.currentItem = item;
      action.scoped[action.key] = item;
      applyDashboardWidgetLayout(action.widget, item);
      updateDashboardLayoutHeight(
        action.container,
        action.visibleKeys.map((key) => action.scoped[key]).filter(Boolean)
      );
      if (Date.now() - action.lastSavedAt > 250) {
        action.lastSavedAt = Date.now();
        writeDashboardLayoutStore(action.store);
      }
    }

    function finishDashboardPointerAction(event) {
      const action = state.action;
      if (!action || event.pointerId !== action.pointerId) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      action.scoped[action.key] = action.currentItem;
      writeDashboardLayoutStore(action.store);
      try {
        action.widget.releasePointerCapture?.(event.pointerId);
      } catch (_) {
        // The pointer may have been released outside the original widget.
      }
      action.widget.classList.remove(DASHBOARD_DRAGGING_CLASS, DASHBOARD_RESIZING_CLASS);
      action.container.classList.remove(DASHBOARD_LAYOUT_EDITING_CLASS);
      state.action = null;
      document.removeEventListener('pointermove', onDashboardPointerMove, true);
      document.removeEventListener('pointerup', finishDashboardPointerAction, true);
      document.removeEventListener('pointercancel', finishDashboardPointerAction, true);
      scheduleApply();
    }

    const observerTarget = document.body || document.documentElement;
    new MutationObserver((mutations) => {
      if (mutations.some(mutationTouchesDashboardStructure)) scheduleApply();
    }).observe(observerTarget, { childList: true, subtree: true });
    window.addEventListener('pointerdown', onDashboardPointerDown, true);
    window.addEventListener('resize', scheduleApply);
    window.addEventListener('focus', scheduleCatchupApply);
    window.addEventListener('pageshow', scheduleCatchupApply);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') scheduleCatchupApply();
    });
    readDashboardLayoutStore();
    scheduleCatchupApply();
    loadDashboardLayoutStore().finally(scheduleCatchupApply);
  }

  async function startWindowUi() {
    const currentWorkspaceTitle = () => document.querySelector('[data-name="WorkspaceButton"]')?.title || null;
    let lastWorkspaceTitle = currentWorkspaceTitle();
    let lastVisibleDialId = null;

    async function openCurrentWorkspaceDial() {
      const title = currentWorkspaceTitle();
      if (!title) return;
      const data = await snapshot();
      const dial = data.dials.find((item) => norm(item.title) === norm(title));
      if (!dial) return;
      await setPref(PREF_SD_ACTIVE, String(dial.id));
      document.querySelector('[data-name="NewTab"]')?.click();
    }
    async function syncVisibleDialToWorkspace() {
      const title = currentWorkspaceTitle();
      const activeButton = document.querySelector('button.button-startpage.active[data-id]');
      const activeDialId = activeButton?.dataset.id ? String(activeButton.dataset.id) : null;
      if (activeDialId && activeDialId !== lastVisibleDialId) {
        lastVisibleDialId = activeDialId;
        if (AUTO_SYNC_VISIBLE_SPEED_DIAL && String(await getPref(PREF_SD_ACTIVE) || '') !== activeDialId) {
          await setPref(PREF_SD_ACTIVE, activeDialId);
        }
      }
      if (!title) return;
      if (lastWorkspaceTitle == null) {
        lastWorkspaceTitle = title;
        return;
      }
      if (title === lastWorkspaceTitle) return;
      if (!activeButton) return;
      const data = await snapshot();
      const dial = data.dials.find((item) => norm(item.title) === norm(title));
      lastWorkspaceTitle = title;
      if (!AUTO_SYNC_VISIBLE_SPEED_DIAL) return;
      if (!dial || String(activeButton.dataset.id) === String(dial.id)) return;
      document.querySelector(`button.button-startpage[data-id="${CSS.escape(String(dial.id))}"]`)?.click();
    }
    function installButton() {
      if (document.getElementById('workspace-speeddial-open-button')) return;
      const workspaceButton = document.querySelector('[data-name="WorkspaceButton"]');
      if (!workspaceButton) return;
      const button = document.createElement('button');
      button.id = 'workspace-speeddial-open-button';
      button.className = 'ToolbarButton-Button';
      button.title = 'Open the Speed Dial group for the current Workspace';
      button.setAttribute('aria-label', button.title);
      button.textContent = '⌂';
      Object.assign(button.style, { minWidth: '28px', height: '28px', padding: '0 8px', marginLeft: '2px', borderRadius: '6px' });
      button.addEventListener('click', openCurrentWorkspaceDial);
      workspaceButton.parentElement?.after(button);
    }
    log('ui started');
    startDashboardLayout();
    installButton();
    setInterval(installButton, 1000);
    syncVisibleDialToWorkspace();
  }

  if (isMain) startCore();
  if (isWindow) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startWindowUi, { once: true });
    else startWindowUi();
  }
})();
