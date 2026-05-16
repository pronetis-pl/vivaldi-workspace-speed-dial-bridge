(() => {
  'use strict';

  const TAG = '[workspace-speeddial-bridge]';
  const PREF_WORKSPACES = 'vivaldi.workspaces.list';
  const PREF_SD_ORDER = 'vivaldi.startpage.speed_dial.order';
  const PREF_SD_ACTIVE = 'vivaldi.startpage.speed_dial.restore_page_id';
  const DEFAULT_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg">\n  <path d="M9.5 0.5H6.5V15.5H9.5V0.5Z" stroke-linecap="round" stroke-linejoin="round"/>\n  <path d="M3.5 10.5H0.5V15.5H3.5V10.5Z" stroke-linecap="round" stroke-linejoin="round"/>\n  <path d="M15.5 5.5H12.5V15.5H15.5V5.5Z" stroke-linecap="round" stroke-linejoin="round"/>\n</svg>\n';
  const isMain = location.pathname.endsWith('/main.html');
  const isWindow = location.pathname.endsWith('/window.html');

  const norm = (value) => String(value || '').trim().toLocaleLowerCase();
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
        if (!workspacesByName.has(norm(dial.title))) {
          const id = Date.now() + Math.floor(Math.random() * 1000);
          const icon = data.workspaces[0]?.icon || DEFAULT_ICON;
          workspaceActions.addWorkspaceWithId(id, dial.title, icon, undefined);
          state.map[String(id)] = String(dial.id);
          workspacesByName.set(norm(dial.title), { id, name: dial.title, icon });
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
      const hadPrevious = Boolean(state.lastDialId);
      state.lastDialId = dialId;
      if (!hadPrevious || Date.now() < state.suppressDialUntil) return;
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
        rebuildMap(data);
        await createMissingPairs(data);
        data = await snapshot(currentWorkspaces());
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

  async function startWindowUi() {
    let lastWorkspaceTitle = null;

    async function openCurrentWorkspaceDial() {
      const title = document.querySelector('[data-name="WorkspaceButton"]')?.title;
      if (!title) return;
      const data = await snapshot();
      const dial = data.dials.find((item) => norm(item.title) === norm(title));
      if (!dial) return;
      await setPref(PREF_SD_ACTIVE, String(dial.id));
      document.querySelector('[data-name="NewTab"]')?.click();
    }
    async function syncVisibleDialToWorkspace() {
      const title = document.querySelector('[data-name="WorkspaceButton"]')?.title;
      if (!title || title === lastWorkspaceTitle) return;
      const activeButton = document.querySelector('button.button-startpage.active[data-id]');
      if (!activeButton) return;
      const data = await snapshot();
      const dial = data.dials.find((item) => norm(item.title) === norm(title));
      lastWorkspaceTitle = title;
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
    installButton();
    setInterval(installButton, 1000);
    syncVisibleDialToWorkspace();
    setInterval(syncVisibleDialToWorkspace, 500);
  }

  if (isMain) startCore();
  if (isWindow) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startWindowUi, { once: true });
    else startWindowUi();
  }
})();
