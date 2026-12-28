/*
 * HN User Tags service worker: serializes all state changes, fetches URL tag
 * lists, and schedules the next due refresh with chrome.alarms.
 */
importScripts("lib/core.js");

const H = self.HNUT;
const storage = chrome.storage.local;

const DEFAULT_TAGS_FILE = "lists/default.json";
const GITHUB_LISTS_BASE =
  "https://raw.githubusercontent.com/MICHAELscrypt/hn-user-tags/refs/heads/main/lists/";
const BUNDLED_URL_LISTS = Object.freeze([
  {
    id: "lst_meethn",
    name: "MeetHN",
    file: "lists/meethn.json",
    url: GITHUB_LISTS_BASE + "meethn.json",
  },
  {
    id: "lst_10k_karma",
    name: "10k Karma",
    file: "lists/10k-karma.json",
    url: GITHUB_LISTS_BASE + "10k-karma.json",
  },
]);

let stateQueue = Promise.resolve();
const refreshPromises = new Map();
let lastLoggedError = "";

function logError(error) {
  const message = H.errorMessage(error);
  if (message !== lastLoggedError) {
    lastLoggedError = message;
    console.error("[HN User Tags]", error);
  }
}

function withStateLock(task) {
  const result = stateQueue.then(task, task);
  stateQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

async function loadState() {
  const stored = await storage.get(H.STORAGE_KEY);
  return H.sanitizeState(stored ? stored[H.STORAGE_KEY] : undefined);
}

async function persistState(state) {
  await storage.set({ [H.STORAGE_KEY]: state });
}

async function loadBundledList(file) {
  const response = await fetch(chrome.runtime.getURL(file));
  if (!response.ok) {
    throw new Error("Could not load bundled list " + file + ".");
  }
  return H.parseListJson(await response.text());
}

// Seed the default manual tags and bundled URL lists once, on install. A
// separate storage marker keeps them from coming back after the user removes
// or edits them and the extension later updates.
async function seedInstallDefaults() {
  return withStateLock(async () => {
    const marker = await storage.get(H.INSTALL_SEED_KEY);
    if (marker && marker[H.INSTALL_SEED_KEY]) return false;

    const state = await loadState();
    const [defaultUsers, ...bundledUsers] = await Promise.all([
      loadBundledList(DEFAULT_TAGS_FILE),
      ...BUNDLED_URL_LISTS.map((definition) => loadBundledList(definition.file)),
    ]);
    const now = Date.now();

    for (const username of Object.keys(defaultUsers)) {
      if (H.hasOwn(state.manual, username)) continue;
      const tags = H.sanitizeTagList(defaultUsers[username]);
      if (!tags.length) continue;
      H.setOwn(state.manual, username, { tags, updatedAt: now });
    }

    BUNDLED_URL_LISTS.forEach((definition, index) => {
      const alreadyPresent = state.lists.some(
        (list) => list.id === definition.id || list.url === definition.url
      );
      if (alreadyPresent) return;
      const users = H.sanitizeUsersMap(bundledUsers[index]);
      state.lists.push({
        id: definition.id,
        name: definition.name,
        url: definition.url,
        intervalMinutes: H.NEVER_INTERVAL_MINUTES,
        users,
        etag: null,
        lastModified: null,
        lastUpdatedAt: Object.keys(users).length ? now : null,
        lastAttemptAt: null,
        nextRefreshAt: null,
        lastError: null,
        createdAt: now,
      });
    });

    await storage.set({
      [H.STORAGE_KEY]: state,
      [H.INSTALL_SEED_KEY]: true,
    });
    await scheduleFromState(state);
    return true;
  });
}

// Callback-style wrappers keep alarm scheduling compatible with all MV3
// Chrome versions, and failures here must never break a state update.
function clearAlarm() {
  if (!chrome.alarms) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      chrome.alarms.clear(H.ALARM_NAME, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (_error) {
      resolve();
    }
  });
}

function createAlarm(when) {
  if (!chrome.alarms) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      chrome.alarms.create(H.ALARM_NAME, { when }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (_error) {
      resolve();
    }
  });
}

function scheduleFromState(state) {
  const times = state.lists
    .map((list) => list.nextRefreshAt)
    .filter((time) => Number.isFinite(time));
  if (!times.length) return clearAlarm();
  const next = Math.min.apply(null, times);
  return createAlarm(Math.max(next, Date.now() + 1000));
}

async function mutateState(mutator) {
  return withStateLock(async () => {
    const state = await loadState();
    const outcome = (await mutator(state)) || {};
    const next = outcome.state || state;
    await persistState(next);
    await scheduleFromState(next);
    return { state: next, result: outcome.result };
  });
}

function makeListId() {
  if (self.crypto && typeof self.crypto.randomUUID === "function") {
    return "lst_" + self.crypto.randomUUID().replace(/-/g, "");
  }
  return "lst_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

async function hasHostPermission(url) {
  if (!chrome.permissions || typeof chrome.permissions.contains !== "function") return true;
  try {
    return await chrome.permissions.contains({ origins: [H.hostPermissionPattern(url)] });
  } catch (_error) {
    return false;
  }
}

async function fetchList(list) {
  if (!(await hasHostPermission(list.url))) {
    let host = list.url;
    try {
      host = new URL(list.url).hostname;
    } catch (_error) {
      // Keep the validated URL as a fallback label.
    }
    throw new Error(
      "Access to " + host + ' is not granted. Open Settings and click "Refresh now" on this list to grant it.'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const headers = {
      Accept: "application/json, text/plain;q=0.9, */*;q=0.1",
      "Cache-Control": "no-cache",
    };
    if (list.etag) headers["If-None-Match"] = list.etag;
    if (list.lastModified) headers["If-Modified-Since"] = list.lastModified;

    const response = await fetch(list.url, {
      method: "GET",
      headers,
      cache: "no-store",
      credentials: "omit",
      redirect: "follow",
      signal: controller.signal,
    });

    if (response.status === 304) {
      return {
        notModified: true,
        etag: response.headers.get("etag") || list.etag || null,
        lastModified: response.headers.get("last-modified") || list.lastModified || null,
      };
    }
    if (!response.ok) {
      throw new Error(
        "Server returned HTTP " +
          response.status +
          (response.statusText ? " " + response.statusText : "") +
          "."
      );
    }

    const text = await response.text();
    let users;
    try {
      users = H.parseListJson(text);
    } catch (error) {
      throw new Error("Invalid list JSON: " + H.errorMessage(error));
    }
    return {
      notModified: false,
      users,
      etag: response.headers.get("etag") || null,
      lastModified: response.headers.get("last-modified") || null,
    };
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("The request timed out after 15 seconds.");
    }
    if (error && (error.name === "TypeError" || error instanceof TypeError)) {
      throw new Error(
        "Could not reach the list URL. Check the address, your connection, and the server's CORS or access rules."
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function performRefresh(id, options) {
  const dueOnly = Boolean(options && options.dueOnly);
  const snapshot = await loadState();
  const list = snapshot.lists.find((item) => item.id === id);
  if (!list) throw new Error("That list no longer exists.");
  if (dueOnly && !H.isListDue(list, Date.now())) {
    return { state: snapshot, skipped: true, removed: false };
  }

  let outcome = null;
  let failure = null;
  try {
    outcome = await fetchList(list);
  } catch (error) {
    failure = error;
  }

  const now = Date.now();
  const finish = await mutateState((state) => {
    const target = state.lists.find((item) => item.id === id);
    if (!target || target.url !== list.url) {
      return { state, result: { removed: true } };
    }
    target.lastAttemptAt = now;
    if (failure) {
      target.lastError = H.truncate(H.errorMessage(failure, "Refresh failed."), 500);
      target.nextRefreshAt = H.computeNextRefreshAt(target.intervalMinutes, now);
    } else if (outcome.notModified) {
      target.lastUpdatedAt = now;
      target.lastError = null;
      target.nextRefreshAt = H.computeNextRefreshAt(target.intervalMinutes, now);
      if (outcome.etag) target.etag = outcome.etag;
      if (outcome.lastModified) target.lastModified = outcome.lastModified;
    } else {
      target.users = outcome.users;
      target.lastUpdatedAt = now;
      target.lastError = null;
      target.nextRefreshAt = H.computeNextRefreshAt(target.intervalMinutes, now);
      target.etag = outcome.etag || null;
      target.lastModified = outcome.lastModified || null;
    }
    return { state, result: { removed: false } };
  });

  if (finish.result.removed) {
    return { state: finish.state, removed: true };
  }
  if (failure) {
    const error = new Error(H.errorMessage(failure, "Refresh failed."));
    error.state = finish.state;
    throw error;
  }
  return { state: finish.state, removed: false };
}

// Concurrent requests for the same list (for example an alarm and a manual
// click) share one network request.
function refreshList(id, options) {
  const existing = refreshPromises.get(id);
  if (existing) return existing;
  const promise = performRefresh(id, options).finally(() => {
    if (refreshPromises.get(id) === promise) refreshPromises.delete(id);
  });
  refreshPromises.set(id, promise);
  return promise;
}

async function refreshDueLists() {
  const snapshot = await loadState();
  const now = Date.now();
  const dueIds = snapshot.lists.filter((list) => H.isListDue(list, now)).map((list) => list.id);
  for (const id of dueIds) {
    try {
      await refreshList(id, { dueOnly: true });
    } catch (_error) {
      // The failure is stored on the list and shown in its settings card.
    }
  }
  return loadState();
}

async function bootstrap() {
  let hasDue = false;
  await withStateLock(async () => {
    const state = await loadState();
    await scheduleFromState(state);
    hasDue = state.lists.some((list) => H.isListDue(list, Date.now()));
  });
  if (hasDue) await refreshDueLists();
}

async function handleAlarm() {
  await refreshDueLists();
  // Re-arm even if the alarm fired a moment before a list was due.
  await withStateLock(async () => {
    const state = await loadState();
    await scheduleFromState(state);
  });
}

async function handleMessage(message) {
  switch (message.type) {
    case "HNUT_GET_STATE": {
      return { ok: true, state: await loadState() };
    }

    case "HNUT_SET_MANUAL_TAGS": {
      const username = H.normalizeUsername(message.username);
      if (!username) throw new Error("Invalid username.");
      const tags = H.normalizeManualTags(message.tags);
      const { state } = await mutateState((draft) => {
        if (!tags.length) {
          delete draft.manual[username];
        } else {
          H.setOwn(draft.manual, username, { tags, updatedAt: Date.now() });
        }
        return { state: draft };
      });
      return { ok: true, state };
    }

    case "HNUT_ADD_LIST": {
      const url = H.validateListUrl(message.url);
      const name = H.normalizeListName(message.name, url);
      const intervalMinutes = H.normalizeIntervalMinutes(
        message.intervalMinutes === undefined
          ? H.DEFAULT_INTERVAL_MINUTES
          : message.intervalMinutes
      );
      const id = makeListId();
      await mutateState((draft) => {
        const now = Date.now();
        draft.lists.push({
          id,
          name,
          url,
          intervalMinutes,
          users: {},
          etag: null,
          lastModified: null,
          lastUpdatedAt: null,
          lastAttemptAt: null,
          nextRefreshAt:
            intervalMinutes === H.NEVER_INTERVAL_MINUTES ? null : now,
          lastError: null,
          createdAt: now,
        });
        return { state: draft };
      });
      try {
        const refreshed = await refreshList(id, { dueOnly: false });
        return { ok: true, state: refreshed.state, listId: id };
      } catch (error) {
        return {
          ok: true,
          state: await loadState(),
          listId: id,
          warning: H.errorMessage(error),
        };
      }
    }

    case "HNUT_REFRESH_LIST": {
      if (typeof message.id !== "string" || !message.id) throw new Error("Invalid list id.");
      const refreshed = await refreshList(message.id, { dueOnly: false });
      return { ok: true, state: refreshed.state, removed: refreshed.removed };
    }

    case "HNUT_SET_LIST_INTERVAL": {
      if (typeof message.id !== "string" || !message.id) throw new Error("Invalid list id.");
      const intervalMinutes = H.normalizeIntervalMinutes(message.intervalMinutes);
      const { state } = await mutateState((draft) => {
        const list = draft.lists.find((item) => item.id === message.id);
        if (!list) throw new Error("That list no longer exists.");
        list.intervalMinutes = intervalMinutes;
        list.nextRefreshAt = H.computeNextRefreshAt(intervalMinutes, Date.now());
        return { state: draft };
      });
      return { ok: true, state };
    }

    case "HNUT_REMOVE_LIST": {
      if (typeof message.id !== "string" || !message.id) throw new Error("Invalid list id.");
      const { state, result } = await mutateState((draft) => {
        const before = draft.lists.length;
        draft.lists = draft.lists.filter((item) => item.id !== message.id);
        return { state: draft, result: { removed: draft.lists.length !== before } };
      });
      return { ok: true, state, removed: result.removed };
    }

    default:
      throw new Error("Unknown request.");
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string" || message.type.indexOf("HNUT_") !== 0) {
    return undefined;
  }
  handleMessage(message).then(
    (response) => sendResponse(response),
    (error) => {
      sendResponse({
        ok: false,
        error: H.errorMessage(error),
        state: error && error.state ? error.state : undefined,
      });
    }
  );
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === H.ALARM_NAME) {
    handleAlarm().catch(logError);
  }
});

chrome.runtime.onStartup.addListener(() => {
  bootstrap().catch(logError);
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details && details.reason === "install") {
    seedInstallDefaults().catch(logError);
    try {
      const opening = chrome.runtime.openOptionsPage();
      if (opening && typeof opening.catch === "function") opening.catch(() => {});
    } catch (_error) {
      // Opening settings automatically is only a convenience.
    }
  }
  bootstrap().catch(logError);
});

if (chrome.action && chrome.action.onClicked) {
  chrome.action.onClicked.addListener(() => {
    try {
      const opening = chrome.runtime.openOptionsPage();
      if (opening && typeof opening.catch === "function") opening.catch(() => {});
    } catch (error) {
      logError(error);
    }
  });
}

// Service workers are ephemeral, so check for due lists whenever one starts.
bootstrap().catch(logError);
