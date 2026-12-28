/*
 * Shared helpers for HN User Tags. Loaded as a classic script in the content
 * script, options page and service worker, and exported for Node tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.HNUT = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const STORAGE_KEY = "hnutState";
  const INSTALL_SEED_KEY = "hnutInstallSeeded";
  const ALARM_NAME = "hnut-refresh";
  const STATE_VERSION = 1;

  const NEVER_INTERVAL_MINUTES = 0;
  const DEFAULT_INTERVAL_MINUTES = 24 * 60;
  const INTERVAL_OPTIONS = Object.freeze([
    { minutes: 15, label: "Every 15 minutes" },
    { minutes: 60, label: "Every hour" },
    { minutes: 6 * 60, label: "Every 6 hours" },
    { minutes: 12 * 60, label: "Every 12 hours" },
    { minutes: 24 * 60, label: "Every 24 hours" },
    { minutes: 3 * 24 * 60, label: "Every 3 days" },
    { minutes: 7 * 24 * 60, label: "Every 7 days" },
    { minutes: NEVER_INTERVAL_MINUTES, label: "Never" },
  ]);
  const ALLOWED_INTERVALS = new Set(INTERVAL_OPTIONS.map((option) => option.minutes));

  const MAX_TAG_LENGTH = 60;
  const MAX_TAGS_PER_USER = 30;
  const MAX_LIST_NAME_LENGTH = 80;
  const MAX_URL_LENGTH = 2048;
  const MAX_ERROR_LENGTH = 500;

  // HN usernames are short ASCII names. The limit is deliberately a little
  // more generous than the site's own rules, while still excluding separators.
  const USERNAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
  const LIST_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
  const META_MAPPING_KEYS = new Set(["version", "exportedAt", "generatedAt", "$schema"]);

  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  // Define an own property safely, including for keys such as "__proto__".
  function setOwn(object, key, value) {
    Object.defineProperty(object, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return object;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function emptyState() {
    return { version: STATE_VERSION, manual: {}, lists: [] };
  }

  function truncate(value, length) {
    return value.length > length ? value.slice(0, length - 1) + "…" : value;
  }

  function errorMessage(error, fallback) {
    if (error && typeof error.message === "string" && error.message) return error.message;
    if (typeof error === "string" && error) return error;
    return fallback || "Something went wrong.";
  }

  function normalizeUsername(value) {
    if (typeof value !== "string") return null;
    const username = value.trim();
    return USERNAME_RE.test(username) ? username : null;
  }

  /**
   * Extract an HN username from a link href such as "user?id=pg".
   * Only links to the HN user page on news.ycombinator.com are accepted.
   */
  function parseUserHref(href, base) {
    if (typeof href !== "string" || !href.trim()) return null;
    let url;
    try {
      url = new URL(href.trim(), base || "https://news.ycombinator.com/");
    } catch (_error) {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.hostname !== "news.ycombinator.com") return null;
    if (url.pathname !== "/user") return null;
    const id = url.searchParams.get("id");
    return id === null ? null : normalizeUsername(id);
  }

  function normalizeTag(value) {
    if (typeof value !== "string") return "";
    return value
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  // The inline editor uses commas to separate tags.
  function splitTagInput(value) {
    if (typeof value !== "string") return [];
    return value
      .split(",")
      .map((part) => normalizeTag(part))
      .filter(Boolean);
  }

  /**
   * Strict tag cleaning for user input and remote lists. Throws with a message
   * suitable for showing in the UI. A string is treated as one tag; arrays are
   * deduplicated case-insensitively.
   */
  function cleanTagList(raw) {
    const source = typeof raw === "string" ? [raw] : raw;
    if (!Array.isArray(source)) throw new Error('"tags" must be an array of strings.');
    const tags = [];
    const seen = new Set();
    for (let index = 0; index < source.length; index += 1) {
      const item = source[index];
      if (typeof item !== "string") {
        throw new Error("Tag #" + (index + 1) + " must be a string.");
      }
      const tag = normalizeTag(item);
      if (!tag) continue;
      if (tag.length > MAX_TAG_LENGTH) {
        throw new Error(
          'Tag "' + truncate(tag, 28) + '" is longer than ' + MAX_TAG_LENGTH + " characters."
        );
      }
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
      if (tags.length > MAX_TAGS_PER_USER) {
        throw new Error("A user can have at most " + MAX_TAGS_PER_USER + " tags.");
      }
    }
    return tags;
  }

  // Forgiving variant used when loading already-stored state.
  function sanitizeTagList(raw) {
    const source = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : [];
    const tags = [];
    const seen = new Set();
    for (const item of source) {
      if (typeof item !== "string") continue;
      const tag = normalizeTag(item);
      if (!tag || tag.length > MAX_TAG_LENGTH) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
      if (tags.length >= MAX_TAGS_PER_USER) break;
    }
    return tags;
  }

  function normalizeManualTags(raw) {
    if (!Array.isArray(raw)) throw new Error("Tags must be an array of strings.");
    return cleanTagList(raw);
  }

  function validateListUrl(value) {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("Enter a list URL.");
    }
    let url;
    try {
      url = new URL(value.trim());
    } catch (_error) {
      throw new Error("Enter a valid URL, starting with https:// or http://.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("Only http:// and https:// URLs are supported.");
    }
    if (url.username || url.password) {
      throw new Error("URLs with a username or password are not supported.");
    }
    url.hash = "";
    if (url.href.length > MAX_URL_LENGTH) {
      throw new Error("That URL is too long (maximum " + MAX_URL_LENGTH + " characters).");
    }
    return url.href;
  }

  // Match pattern for chrome.permissions requests. Match patterns do not
  // include ports, so a non-default port is covered by the hostname pattern.
  function hostPermissionPattern(url) {
    const parsed = new URL(url);
    return parsed.protocol + "//" + parsed.hostname + "/*";
  }

  function suggestListName(value) {
    let url;
    try {
      url = new URL(value);
    } catch (_error) {
      return "Tag list";
    }
    const segments = url.pathname.split("/").filter(Boolean);
    let candidate = "";
    if (segments.length) {
      try {
        candidate = decodeURIComponent(segments[segments.length - 1]);
      } catch (_error) {
        candidate = segments[segments.length - 1];
      }
      candidate = candidate.replace(/\.json$/i, "").replace(/[-_]+/g, " ");
    } else {
      candidate = url.hostname.replace(/^www\./i, "");
    }
    candidate = normalizeTag(candidate);
    if (!candidate) candidate = url.hostname.replace(/^www\./i, "") || "Tag list";
    if (candidate.length > MAX_LIST_NAME_LENGTH) {
      candidate = candidate.slice(0, MAX_LIST_NAME_LENGTH).trim();
    }
    return candidate || "Tag list";
  }

  function normalizeListName(value, url) {
    let name = normalizeTag(typeof value === "string" ? value : "");
    if (!name) name = suggestListName(url);
    if (name.length > MAX_LIST_NAME_LENGTH) {
      throw new Error("List name must be " + MAX_LIST_NAME_LENGTH + " characters or fewer.");
    }
    return name;
  }

  function normalizeIntervalMinutes(value) {
    if (ALLOWED_INTERVALS.has(value)) return value;
    throw new Error("Choose a valid refresh interval.");
  }

  function intervalLabel(minutes) {
    const option = INTERVAL_OPTIONS.find((item) => item.minutes === minutes);
    return option ? option.label : "Every " + minutes + " minutes";
  }

  function intervalMs(minutes) {
    return minutes * 60 * 1000;
  }

  function computeNextRefreshAt(intervalMinutes, from) {
    if (intervalMinutes === NEVER_INTERVAL_MINUTES) return null;
    const base = Number.isFinite(from) ? from : Date.now();
    return base + intervalMs(intervalMinutes);
  }

  function isListDue(list, now) {
    const reference = now === undefined ? Date.now() : now;
    return Boolean(list) && Number.isFinite(list.nextRefreshAt) && list.nextRefreshAt <= reference;
  }

  function slugify(value, fallback) {
    const slug = String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50)
      .replace(/-+$/g, "");
    return slug || fallback || "list";
  }

  /**
   * Parse the JSON format used for URL lists and exports.
   *
   * Canonical:
   *   { "version": 1, "users": { "pg": ["Y Combinator", "Founder"] } }
   *
   * Also accepted:
   *   { "users": [{ "username": "pg", "tags": ["Y Combinator"] }] }
   *   [{ "username": "pg", "tags": ["Y Combinator"] }]
   *   { "pg": ["Y Combinator"], "dang": "Moderator" }
   */
  function parseListJson(input) {
    let data = input;
    if (typeof input === "string") {
      try {
        data = JSON.parse(input.replace(/^\uFEFF/, ""));
      } catch (_error) {
        throw new Error("The response is not valid JSON.");
      }
    }

    let rawEntries = [];
    let hasUsersCollection = false;
    if (Array.isArray(data)) {
      rawEntries = data;
    } else if (isPlainObject(data)) {
      if (hasOwn(data, "users")) {
        hasUsersCollection = true;
        if (Array.isArray(data.users)) {
          rawEntries = data.users;
        } else if (isPlainObject(data.users)) {
          rawEntries = Object.keys(data.users).map((key) => ({
            username: key,
            tags: data.users[key],
          }));
        } else {
          throw new Error('"users" must be an object mapping usernames to tags, or an array.');
        }
      } else if (hasOwn(data, "username") || hasOwn(data, "user")) {
        rawEntries = [data];
      } else {
        const keys = Object.keys(data).filter((key) => {
          if (!META_MAPPING_KEYS.has(key)) return true;
          const value = data[key];
          // Metadata such as "version": 1 or "exportedAt": "..." is not a user.
          // A tag-like value under the same key is treated as a username.
          return typeof value === "string" || Array.isArray(value);
        });
        rawEntries = keys.map((key) => ({ username: key, tags: data[key] }));
      }
    } else {
      throw new Error("Expected a JSON object or array of users.");
    }

    if (!rawEntries.length && !hasUsersCollection) {
      throw new Error('No users found. Expected a "users" object, for example {"users":{"pg":["YC"]}}.');
    }

    const users = {};
    for (let index = 0; index < rawEntries.length; index += 1) {
      const entry = rawEntries[index];
      if (!isPlainObject(entry)) {
        throw new Error("User entry #" + (index + 1) + " must be an object.");
      }
      const rawName = hasOwn(entry, "username") ? entry.username : hasOwn(entry, "user") ? entry.user : null;
      const username = normalizeUsername(rawName);
      if (!username) {
        throw new Error("User entry #" + (index + 1) + ' needs a valid "username".');
      }
      if (!hasOwn(entry, "tags")) {
        throw new Error('User "' + username + '" is missing "tags".');
      }
      let tags;
      try {
        tags = cleanTagList(entry.tags);
      } catch (error) {
        throw new Error('User "' + username + '": ' + errorMessage(error));
      }
      if (!tags.length) continue;
      if (hasOwn(users, username)) {
        try {
          tags = cleanTagList(users[username].concat(tags));
        } catch (error) {
          throw new Error('User "' + username + '": ' + errorMessage(error));
        }
      }
      setOwn(users, username, tags);
    }
    return users;
  }

  function sanitizeUsersMap(raw) {
    const users = {};
    if (!isPlainObject(raw)) return users;
    for (const key of Object.keys(raw)) {
      const username = normalizeUsername(key);
      if (!username) continue;
      let tags = sanitizeTagList(raw[key]);
      if (!tags.length) continue;
      if (hasOwn(users, username)) {
        tags = sanitizeTagList(users[username].concat(tags));
      }
      setOwn(users, username, tags);
    }
    return users;
  }

  function timestampOrNull(value) {
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function clearText(value, maxLength) {
    if (typeof value !== "string") return null;
    const text = value.trim();
    return text ? text.slice(0, maxLength) : null;
  }

  function sanitizeList(raw) {
    if (!isPlainObject(raw)) return null;
    if (typeof raw.id !== "string" || !LIST_ID_RE.test(raw.id)) return null;
    let url;
    try {
      url = validateListUrl(raw.url);
    } catch (_error) {
      return null;
    }
    let name = normalizeTag(typeof raw.name === "string" ? raw.name : "");
    if (!name) name = suggestListName(url);
    if (name.length > MAX_LIST_NAME_LENGTH) {
      name = name.slice(0, MAX_LIST_NAME_LENGTH).trim();
    }
    const intervalMinutes = ALLOWED_INTERVALS.has(raw.intervalMinutes)
      ? raw.intervalMinutes
      : DEFAULT_INTERVAL_MINUTES;
    const now = Date.now();
    const lastAttemptAt = timestampOrNull(raw.lastAttemptAt);
    return {
      id: raw.id,
      name: name || "Tag list",
      url,
      intervalMinutes,
      users: sanitizeUsersMap(raw.users),
      etag: clearText(raw.etag, 1024),
      lastModified: clearText(raw.lastModified, 256),
      lastUpdatedAt: timestampOrNull(raw.lastUpdatedAt),
      lastAttemptAt,
      nextRefreshAt:
        intervalMinutes === NEVER_INTERVAL_MINUTES
          ? null
          : timestampOrNull(raw.nextRefreshAt) ||
            computeNextRefreshAt(intervalMinutes, lastAttemptAt || now),
      lastError: clearText(raw.lastError, MAX_ERROR_LENGTH),
      createdAt: timestampOrNull(raw.createdAt) || now,
    };
  }

  function sanitizeState(raw) {
    const state = emptyState();
    if (!isPlainObject(raw)) return state;
    const now = Date.now();

    if (isPlainObject(raw.manual)) {
      for (const key of Object.keys(raw.manual)) {
        const username = normalizeUsername(key);
        if (!username) continue;
        const entry = raw.manual[key];
        const rawTags = Array.isArray(entry) ? entry : isPlainObject(entry) ? entry.tags : null;
        const tags = sanitizeTagList(rawTags);
        if (!tags.length) continue;
        const updatedAt =
          isPlainObject(entry) && Number.isFinite(entry.updatedAt) && entry.updatedAt > 0
            ? entry.updatedAt
            : now;
        setOwn(state.manual, username, { tags, updatedAt });
      }
    }

    if (Array.isArray(raw.lists)) {
      const seenIds = new Set();
      for (const candidate of raw.lists) {
        const list = sanitizeList(candidate);
        if (!list || seenIds.has(list.id)) continue;
        seenIds.add(list.id);
        state.lists.push(list);
      }
    }
    return state;
  }

  function manualUsers(manual) {
    const users = {};
    if (!isPlainObject(manual)) return users;
    for (const key of Object.keys(manual)) {
      const username = normalizeUsername(key);
      if (!username) continue;
      const entry = manual[key];
      const tags = sanitizeTagList(Array.isArray(entry) ? entry : isPlainObject(entry) ? entry.tags : null);
      if (!tags.length) continue;
      if (hasOwn(users, username)) {
        setOwn(users, username, sanitizeTagList(users[username].concat(tags)));
      } else {
        setOwn(users, username, tags);
      }
    }
    return users;
  }

  function compareUsernames(a, b) {
    const lowerA = a.toLowerCase();
    const lowerB = b.toLowerCase();
    if (lowerA < lowerB) return -1;
    if (lowerA > lowerB) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  // Build the canonical, re-importable JSON structure. Users are sorted so
  // repeated exports are stable and diffs stay small.
  function buildExport(users) {
    const safe = sanitizeUsersMap(users);
    const sorted = {};
    for (const username of Object.keys(safe).sort(compareUsernames)) {
      setOwn(sorted, username, safe[username]);
    }
    return { version: STATE_VERSION, users: sorted };
  }

  function exportJson(users) {
    return JSON.stringify(buildExport(users), null, 2) + "\n";
  }

  function getManualTags(state, username) {
    if (!isPlainObject(state) || !isPlainObject(state.manual) || !hasOwn(state.manual, username)) {
      return [];
    }
    const entry = state.manual[username];
    return sanitizeTagList(Array.isArray(entry) ? entry : isPlainObject(entry) ? entry.tags : []);
  }

  /**
   * Merge a user's manual tags and tags from all URL lists. Each tag appears
   * once (case-insensitively), in manual-first, list-order priority, with the
   * sources recorded.
   */
  function getUserTags(state, username) {
    const items = [];
    const byKey = new Map();
    const add = (rawTag, isManual, listName) => {
      const tag = normalizeTag(rawTag);
      if (!tag) return;
      const key = tag.toLowerCase();
      let item = byKey.get(key);
      if (!item) {
        item = { text: tag, manual: false, lists: [] };
        byKey.set(key, item);
        items.push(item);
      }
      if (isManual) {
        item.manual = true;
      } else if (listName && !item.lists.includes(listName)) {
        item.lists.push(listName);
      }
    };

    for (const tag of getManualTags(state, username)) add(tag, true, null);

    if (isPlainObject(state) && Array.isArray(state.lists)) {
      for (const list of state.lists) {
        if (!isPlainObject(list) || !isPlainObject(list.users) || !hasOwn(list.users, username)) continue;
        const tags = Array.isArray(list.users[username]) ? list.users[username] : [];
        const listName = typeof list.name === "string" && list.name ? list.name : "Tag list";
        for (const tag of tags) add(tag, false, listName);
      }
    }
    return items;
  }

  // Remote tags for one user, including those that duplicate a manual tag
  // (the editor shows remote tags separately and read-only).
  function getRemoteTags(state, username) {
    return getUserTags(state, username).filter((item) => item.lists.length > 0);
  }

  function formatRelativeTime(timestamp, now) {
    const reference = now === undefined ? Date.now() : now;
    const diff = timestamp - reference;
    const abs = Math.abs(diff);
    if (abs < 45000) return "just now";
    const format = (value, unit) => {
      const text = value + " " + unit + (value === 1 ? "" : "s");
      return diff > 0 ? "in " + text : text + " ago";
    };
    const minutes = Math.max(1, Math.round(abs / 60000));
    if (minutes < 60) return format(minutes, "minute");
    const hours = Math.max(1, Math.round(abs / 3600000));
    if (hours < 24) return format(hours, "hour");
    const days = Math.max(1, Math.round(abs / 86400000));
    return format(days, "day");
  }

  return Object.freeze({
    STORAGE_KEY,
    INSTALL_SEED_KEY,
    ALARM_NAME,
    STATE_VERSION,
    NEVER_INTERVAL_MINUTES,
    DEFAULT_INTERVAL_MINUTES,
    INTERVAL_OPTIONS,
    ALLOWED_INTERVALS,
    MAX_TAG_LENGTH,
    MAX_TAGS_PER_USER,
    MAX_LIST_NAME_LENGTH,
    MAX_URL_LENGTH,
    USERNAME_RE,
    LIST_ID_RE,
    hasOwn,
    setOwn,
    isPlainObject,
    emptyState,
    errorMessage,
    truncate,
    normalizeUsername,
    parseUserHref,
    normalizeTag,
    splitTagInput,
    cleanTagList,
    sanitizeTagList,
    normalizeManualTags,
    validateListUrl,
    hostPermissionPattern,
    suggestListName,
    normalizeListName,
    normalizeIntervalMinutes,
    intervalLabel,
    intervalMs,
    computeNextRefreshAt,
    isListDue,
    slugify,
    parseListJson,
    sanitizeUsersMap,
    sanitizeList,
    sanitizeState,
    manualUsers,
    buildExport,
    exportJson,
    getManualTags,
    getUserTags,
    getRemoteTags,
    formatRelativeTime,
  });
});
