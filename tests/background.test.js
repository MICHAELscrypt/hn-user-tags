"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const H = require("../lib/core.js");

const ROOT = path.resolve(__dirname, "..");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResponse(body, options) {
  const opts = options || {};
  const status = opts.status === undefined ? 200 : opts.status;
  const headers = new Map(
    Object.entries(opts.headers || {}).map(([key, value]) => [key.toLowerCase(), String(value)])
  );
  const statusTexts = {
    200: "OK",
    304: "Not Modified",
    404: "Not Found",
    500: "Internal Server Error",
    503: "Service Unavailable",
  };
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: opts.statusText === undefined ? statusTexts[status] || "" : opts.statusText,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate, timeoutMs) {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > (timeoutMs || 1500)) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function createHarness(options) {
  const opts = options || {};
  const writes = new Map();
  if (opts.state !== undefined) writes.set(H.STORAGE_KEY, clone(opts.state));

  const listeners = { message: [], alarm: [], startup: [], installed: [], clicked: [] };
  const alarms = new Map();
  const requests = [];
  const grantedPermissions = new Set(opts.permissions || []);
  let fetchHandler = opts.fetch || (() => Promise.reject(new Error("Unexpected fetch")));
  let optionsPageOpened = 0;
  let uuidCounter = 0;

  const chrome = {
    storage: {
      local: {
        async get(key) {
          if (typeof key === "string") {
            return writes.has(key) ? { [key]: clone(writes.get(key)) } : {};
          }
          return {};
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) writes.set(key, clone(value));
        },
      },
    },
    alarms: {
      create(name, info, callback) {
        alarms.set(name, { ...info });
        if (callback) queueMicrotask(callback);
      },
      clear(name, callback) {
        alarms.delete(name);
        if (callback) queueMicrotask(callback);
      },
      onAlarm: { addListener: (fn) => listeners.alarm.push(fn) },
    },
    runtime: {
      lastError: undefined,
      getURL: (file) => "chrome-extension://hnut-test/" + String(file).replace(/^\//, ""),
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onStartup: { addListener: (fn) => listeners.startup.push(fn) },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) },
      async openOptionsPage() {
        optionsPageOpened += 1;
      },
    },
    permissions: {
      async contains({ origins }) {
        return origins.every((origin) => grantedPermissions.has(origin));
      },
      async request({ origins }) {
        for (const origin of origins) grantedPermissions.add(origin);
        return true;
      },
    },
    action: { onClicked: { addListener: (fn) => listeners.clicked.push(fn) } },
  };

  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    chrome,
    fetch: (url, init) => {
      if (typeof url === "string" && url.startsWith("chrome-extension://hnut-test/")) {
        const file = url.slice("chrome-extension://hnut-test/".length);
        return Promise.resolve()
          .then(() => fs.readFileSync(path.join(ROOT, file), "utf8"))
          .then((body) => makeResponse(body));
      }
      requests.push({ url, init });
      return fetchHandler(url, init);
    },
    crypto: {
      randomUUID: () => "00000000-0000-4000-8000-" + String(++uuidCounter).padStart(12, "0"),
    },
  };
  sandbox.self = sandbox;
  const context = vm.createContext(sandbox);
  sandbox.importScripts = (...files) => {
    for (const file of files) {
      vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), context, { filename: file });
    }
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, "background.js"), "utf8"), context, {
    filename: "background.js",
  });

  function send(message) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(clone(value));
      };
      let claimed = false;
      try {
        for (const listener of listeners.message) {
          if (listener(clone(message), {}, finish) === true) claimed = true;
        }
      } catch (error) {
        reject(error);
        return;
      }
      if (!claimed) queueMicrotask(() => finish(undefined));
    });
  }

  async function flushReady() {
    await flush();
  }

  await flushReady();
  if (opts.fetch && !opts.deferInitialFlush) await flushReady();

  return {
    send,
    chrome,
    writes,
    alarms,
    requests,
    listeners,
    getGrantedPermissions: () => grantedPermissions,
    grant: (pattern) => grantedPermissions.add(pattern),
    revoke: (pattern) => grantedPermissions.delete(pattern),
    setFetch(handler) {
      fetchHandler = handler;
    },
    getState() {
      return H.sanitizeState(clone(writes.get(H.STORAGE_KEY)));
    },
    getOptionsPageOpened: () => optionsPageOpened,
    async flush() {
      await flush();
    },
    async fireAlarm(name) {
      for (const listener of listeners.alarm) listener({ name: name === undefined ? H.ALARM_NAME : name });
      await flush();
    },
    async fireInstalled(reason) {
      for (const listener of listeners.installed) listener({ reason });
      await flush();
    },
    async fireStartup() {
      for (const listener of listeners.startup) listener();
      await flush();
    },
  };
}

const LIST_URL = "https://lists.example/tags.json";
const LIST_PERMISSION = "https://lists.example/*";

function listState(overrides) {
  const now = Date.now();
  return {
    version: 1,
    manual: {},
    lists: [
      Object.assign(
        {
          id: "lst_seed",
          name: "Seed list",
          url: LIST_URL,
          intervalMinutes: 1440,
          users: { pg: ["Y Combinator"] },
          etag: '"v1"',
          lastModified: "Wed, 21 Oct 2026 07:28:00 GMT",
          lastUpdatedAt: now - 100000,
          lastAttemptAt: now - 100000,
          nextRefreshAt: now + 100000,
          lastError: null,
          createdAt: now - 200000,
        },
        overrides || {}
      ),
    ],
  };
}

test("GET_STATE starts empty and manual tags can be set, deduplicated, and cleared", async () => {
  const h = await createHarness();
  const initial = await h.send({ type: "HNUT_GET_STATE" });
  assert.deepEqual(initial, { ok: true, state: { version: 1, manual: {}, lists: [] } });

  const saved = await h.send({
    type: "HNUT_SET_MANUAL_TAGS",
    username: "fassssst",
    tags: [" Google ", "google", "Works on Linux"],
  });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.state.manual.fassssst.tags, ["Google", "Works on Linux"]);
  assert.equal(typeof saved.state.manual.fassssst.updatedAt, "number");
  assert.deepEqual(h.getState().manual.fassssst.tags, ["Google", "Works on Linux"]);

  const cleared = await h.send({ type: "HNUT_SET_MANUAL_TAGS", username: "fassssst", tags: [] });
  assert.equal(cleared.ok, true);
  assert.equal(H.hasOwn(cleared.state.manual, "fassssst"), false);

  const badName = await h.send({ type: "HNUT_SET_MANUAL_TAGS", username: "bad name", tags: ["x"] });
  assert.equal(badName.ok, false);
  assert.match(badName.error, /Invalid username/);

  const tooLong = await h.send({
    type: "HNUT_SET_MANUAL_TAGS",
    username: "pg",
    tags: ["x".repeat(61)],
  });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /longer than 60/);

  const proto = await h.send({ type: "HNUT_SET_MANUAL_TAGS", username: "__proto__", tags: ["Test"] });
  assert.equal(proto.ok, true);
  assert.equal(H.hasOwn(proto.state.manual, "__proto__"), true);
  assert.equal(({}).tags, undefined);
});

test("ADD_LIST validates, fetches, stores read-only tags and cache headers, and schedules an alarm", async () => {
  const before = Date.now();
  const h = await createHarness({
    permissions: [LIST_PERMISSION],
    fetch: async () =>
      makeResponse(
        { version: 1, users: { pg: ["Y Combinator", "Founder"], dang: ["Moderator"] } },
        { headers: { ETag: '"etag-1"', "Last-Modified": "Wed, 21 Oct 2026 07:28:00 GMT" } }
      ),
  });

  const response = await h.send({
    type: "HNUT_ADD_LIST",
    name: "",
    url: "https://lists.example/tags.json#ignored",
    intervalMinutes: 1440,
  });
  assert.equal(response.ok, true);
  assert.equal(response.warning, undefined);
  assert.equal(response.listId, "lst_00000000000040008000000000000001");

  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, LIST_URL);
  assert.equal(h.requests[0].init.method, "GET");
  assert.equal(h.requests[0].init.cache, "no-store");
  assert.equal(h.requests[0].init.credentials, "omit");
  assert.equal(h.requests[0].init.redirect, "follow");
  assert.match(h.requests[0].init.headers.Accept, /application\/json/);
  assert.equal(h.requests[0].init.headers["If-None-Match"], undefined);

  assert.equal(response.state.lists.length, 1);
  const list = response.state.lists[0];
  assert.equal(list.name, "tags");
  assert.equal(list.url, LIST_URL);
  assert.equal(list.intervalMinutes, 1440);
  assert.deepEqual(list.users, { pg: ["Y Combinator", "Founder"], dang: ["Moderator"] });
  assert.equal(list.etag, '"etag-1"');
  assert.equal(list.lastModified, "Wed, 21 Oct 2026 07:28:00 GMT");
  assert.equal(list.lastError, null);
  assert.ok(list.lastUpdatedAt >= before);
  assert.equal(list.lastAttemptAt, list.lastUpdatedAt);
  assert.ok(list.nextRefreshAt >= list.lastUpdatedAt + 24 * 60 * 60 * 1000 - 5);
  assert.ok(list.createdAt >= before);

  const alarm = h.alarms.get(H.ALARM_NAME);
  assert.ok(alarm, "an alarm should be scheduled");
  assert.equal(alarm.when, list.nextRefreshAt);
  assert.deepEqual(h.getState().lists[0].users.pg, ["Y Combinator", "Founder"]);

  const bad = await h.send({ type: "HNUT_ADD_LIST", url: "ftp://lists.example/tags.json" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Only http/);

  const badInterval = await h.send({
    type: "HNUT_ADD_LIST",
    url: LIST_URL,
    intervalMinutes: 7,
  });
  assert.equal(badInterval.ok, false);
  assert.match(badInterval.error, /valid refresh interval/);
});

test("ADD_LIST keeps the list and records an error when the first fetch fails", async () => {
  const h = await createHarness({
    permissions: [LIST_PERMISSION],
    fetch: async () => makeResponse("nope", { status: 500 }),
  });
  const response = await h.send({
    type: "HNUT_ADD_LIST",
    name: "Broken list",
    url: LIST_URL,
    intervalMinutes: 60,
  });
  assert.equal(response.ok, true);
  assert.match(response.warning, /HTTP 500/);
  const list = response.state.lists[0];
  assert.equal(list.name, "Broken list");
  assert.deepEqual(list.users, {});
  assert.match(list.lastError, /Server returned HTTP 500/);
  assert.equal(list.lastUpdatedAt, null);
  assert.equal(typeof list.lastAttemptAt, "number");
  assert.ok(list.nextRefreshAt >= list.lastAttemptAt + 60 * 60 * 1000 - 5);
  assert.ok(h.alarms.has(H.ALARM_NAME));

  // Invalid JSON is reported clearly and does not create users.
  h.setFetch(async () => makeResponse("{not json"));
  const second = await h.send({ type: "HNUT_ADD_LIST", url: LIST_URL });
  assert.equal(second.ok, true);
  assert.match(second.state.lists[1].lastError, /Invalid list JSON: The response is not valid JSON/);
  assert.deepEqual(second.state.lists[1].users, {});
});

test("ADD_LIST surfaces a malformed schema as a list error, not a crash", async () => {
  const h = await createHarness({
    permissions: [LIST_PERMISSION],
    fetch: async () => makeResponse({ users: { pg: "not-an-array", dang: [4] } }),
  });
  const response = await h.send({ type: "HNUT_ADD_LIST", url: LIST_URL });
  assert.equal(response.ok, true);
  assert.match(response.state.lists[0].lastError, /Invalid list JSON: User "dang": Tag #1 must be a string|Invalid list JSON: User "pg"/);
  assert.deepEqual(response.state.lists[0].users, {});
});

test("manual refresh sends conditional headers and 304 keeps existing tags", async () => {
  const state = listState();
  const oldUpdated = state.lists[0].lastUpdatedAt;
  const h = await createHarness({
    state,
    permissions: [LIST_PERMISSION],
    fetch: async (url, init) => {
      assert.equal(init.headers["If-None-Match"], '"v1"');
      assert.equal(init.headers["If-Modified-Since"], "Wed, 21 Oct 2026 07:28:00 GMT");
      return makeResponse("", { status: 304, headers: { ETag: '"v2"' } });
    },
  });

  const response = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(response.ok, true);
  assert.equal(response.removed, false);
  const list = response.state.lists[0];
  assert.deepEqual(list.users, { pg: ["Y Combinator"] });
  assert.equal(list.etag, '"v2"');
  assert.equal(list.lastModified, "Wed, 21 Oct 2026 07:28:00 GMT");
  assert.ok(list.lastUpdatedAt > oldUpdated);
  assert.equal(list.lastError, null);
  assert.ok(list.nextRefreshAt >= list.lastUpdatedAt + 24 * 60 * 60 * 1000 - 5);
  assert.equal(h.requests.length, 1);
});

test("manual refresh replaces users on 200 and updates ETag", async () => {
  const h = await createHarness({
    state: listState({ etag: null, lastModified: null }),
    permissions: [LIST_PERMISSION],
    fetch: async () =>
      makeResponse({ users: { pg: ["YC"], newuser: ["New"] } }, { headers: { ETag: '"fresh"' } }),
  });
  const response = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(response.ok, true);
  assert.deepEqual(response.state.lists[0].users, { pg: ["YC"], newuser: ["New"] });
  assert.equal(response.state.lists[0].etag, '"fresh"');
  assert.equal(response.state.lists[0].lastModified, null);
  assert.equal(h.requests[0].init.headers["If-None-Match"], undefined);
});

test("failed refresh preserves last good data and stores the error with a retry time", async () => {
  const state = listState();
  const oldUpdated = state.lists[0].lastUpdatedAt;
  const started = Date.now();
  const h = await createHarness({
    state,
    permissions: [LIST_PERMISSION],
    fetch: async () => makeResponse("down", { status: 503 }),
  });

  const response = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(response.ok, false);
  assert.match(response.error, /HTTP 503/);
  assert.ok(response.state, "errors should include the updated state");

  const list = h.getState().lists[0];
  assert.deepEqual(list.users, { pg: ["Y Combinator"] });
  assert.equal(list.lastUpdatedAt, oldUpdated);
  assert.match(list.lastError, /HTTP 503/);
  assert.ok(list.lastAttemptAt >= started);
  assert.ok(list.nextRefreshAt >= list.lastAttemptAt + 24 * 60 * 60 * 1000 - 5);
  assert.equal(h.alarms.get(H.ALARM_NAME).when, list.nextRefreshAt);

  // A later successful refresh clears the error and updates data.
  h.setFetch(async () => makeResponse({ users: { pg: ["Recovered"] } }));
  const recovered = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.state.lists[0].users, { pg: ["Recovered"] });
  assert.equal(recovered.state.lists[0].lastError, null);
});

test("network failures produce a helpful error", async () => {
  const h = await createHarness({
    state: listState(),
    permissions: [LIST_PERMISSION],
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const response = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(response.ok, false);
  assert.match(response.error, /Could not reach the list URL/);
  assert.match(h.getState().lists[0].lastError, /Could not reach the list URL/);
});

test("missing host access is reported without fetching and can be fixed later", async () => {
  const h = await createHarness({ state: listState() }); // no permission granted
  const denied = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /Access to lists\.example is not granted/);
  assert.equal(h.requests.length, 0);
  const list = h.getState().lists[0];
  assert.deepEqual(list.users, { pg: ["Y Combinator"] });
  assert.match(list.lastError, /Access to lists\.example is not granted/);

  h.grant(LIST_PERMISSION);
  h.setFetch(async () => makeResponse({ users: { pg: ["After grant"] } }));
  const allowed = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  assert.equal(allowed.ok, true);
  assert.deepEqual(allowed.state.lists[0].users, { pg: ["After grant"] });
  assert.equal(allowed.state.lists[0].lastError, null);
});

test("bootstrap refreshes lists that became due while the worker was asleep", async () => {
  const h = await createHarness({
    state: listState({ nextRefreshAt: Date.now() - 5000 }),
    permissions: [LIST_PERMISSION],
    fetch: async () => makeResponse({ users: { pg: ["Refreshed on wake"] } }),
  });
  await h.flush();
  await waitFor(() => h.requests.length === 1 && h.getState().lists[0].lastError === null);
  assert.deepEqual(h.getState().lists[0].users, { pg: ["Refreshed on wake"] });
  assert.ok(h.getState().lists[0].nextRefreshAt > Date.now());
  assert.ok(h.alarms.get(H.ALARM_NAME).when > Date.now());
});

test("alarm refreshes due lists, skips lists not yet due, and re-arms", async () => {
  const h = await createHarness({
    state: listState(),
    permissions: [LIST_PERMISSION],
    fetch: async () => makeResponse({ users: { pg: ["From alarm"] } }),
  });

  // Fire the alarm while the list is not due: no fetch, but the alarm stays armed.
  await h.fireAlarm(H.ALARM_NAME);
  await h.flush();
  assert.equal(h.requests.length, 0);
  assert.ok(h.alarms.get(H.ALARM_NAME));

  // Move the stored list into the past and fire the real alarm name.
  const raw = h.writes.get(H.STORAGE_KEY);
  raw.lists[0].nextRefreshAt = Date.now() - 1;
  h.writes.set(H.STORAGE_KEY, clone(raw));
  await h.fireAlarm(H.ALARM_NAME);
  await waitFor(() => h.getState().lists[0].users.pg[0] === "From alarm");

  const list = h.getState().lists[0];
  assert.equal(h.requests.length, 1);
  assert.ok(list.nextRefreshAt > Date.now());
  assert.equal(h.alarms.get(H.ALARM_NAME).when, list.nextRefreshAt);
});

test("concurrent refresh requests for one list share a single network call", async () => {
  const gate = deferred();
  const h = await createHarness({
    state: listState(),
    permissions: [LIST_PERMISSION],
    fetch: async () => {
      const body = await gate.promise;
      return makeResponse(body);
    },
  });

  const first = h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  const second = h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  await waitFor(() => h.requests.length === 1);
  gate.resolve({ users: { pg: ["Shared"] } });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.getState().lists[0].users, { pg: ["Shared"] });
});

test("removing a list while a refresh is in flight does not resurrect it", async () => {
  const gate = deferred();
  const h = await createHarness({
    state: listState(),
    permissions: [LIST_PERMISSION],
    fetch: async () => {
      await gate.promise;
      return makeResponse({ users: { pg: ["Too late"] } });
    },
  });

  const refresh = h.send({ type: "HNUT_REFRESH_LIST", id: "lst_seed" });
  await waitFor(() => h.requests.length === 1);
  const removed = await h.send({ type: "HNUT_REMOVE_LIST", id: "lst_seed" });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);
  assert.deepEqual(removed.state.lists, []);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);

  gate.resolve();
  const refreshed = await refresh;
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.removed, true);
  assert.deepEqual(h.getState().lists, []);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);
});

test("interval changes update next refresh and the alarm without fetching", async () => {
  const h = await createHarness({ state: listState(), permissions: [LIST_PERMISSION] });
  const before = Date.now();
  const response = await h.send({
    type: "HNUT_SET_LIST_INTERVAL",
    id: "lst_seed",
    intervalMinutes: 360,
  });
  assert.equal(response.ok, true);
  const list = response.state.lists[0];
  assert.equal(list.intervalMinutes, 360);
  assert.ok(list.nextRefreshAt >= before + 6 * 60 * 60 * 1000 - 5);
  assert.ok(list.nextRefreshAt <= Date.now() + 6 * 60 * 60 * 1000 + 5);
  assert.equal(h.requests.length, 0);
  assert.equal(h.alarms.get(H.ALARM_NAME).when, list.nextRefreshAt);

  const bad = await h.send({
    type: "HNUT_SET_LIST_INTERVAL",
    id: "lst_seed",
    intervalMinutes: 123,
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /valid refresh interval/);

  const missing = await h.send({
    type: "HNUT_SET_LIST_INTERVAL",
    id: "missing",
    intervalMinutes: 360,
  });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no longer exists/);
});

test("removing a list clears its tags and alarm, and removing an unknown id is harmless", async () => {
  const h = await createHarness({
    state: {
      version: 1,
      manual: { pg: { tags: ["Mine"], updatedAt: 1 } },
      lists: listState().lists,
    },
    permissions: [LIST_PERMISSION],
  });
  const missing = await h.send({ type: "HNUT_REMOVE_LIST", id: "nope" });
  assert.equal(missing.ok, true);
  assert.equal(missing.removed, false);
  assert.equal(missing.state.lists.length, 1);

  const removed = await h.send({ type: "HNUT_REMOVE_LIST", id: "lst_seed" });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);
  assert.deepEqual(removed.state.lists, []);
  assert.deepEqual(removed.state.manual.pg.tags, ["Mine"]);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);
});

test("unknown and unrelated messages are rejected or ignored", async () => {
  const h = await createHarness();
  const unknown = await h.send({ type: "HNUT_NOPE" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown request/);

  const unrelated = await new Promise((resolve) => {
    let result = "not-called";
    for (const listener of h.listeners.message) {
      result = listener({ type: "SOMETHING_ELSE" }, {}, () => resolve("responded"));
    }
    resolve(result);
  });
  assert.equal(unrelated, undefined);
});

test("install seeds default manual tags and the bundled URL lists without fetching", async () => {
  const h = await createHarness();
  assert.equal(h.writes.has(H.STORAGE_KEY), false, "ordinary worker startup must not seed");

  for (const listener of h.listeners.installed) listener({ reason: "install" });
  await waitFor(() => h.writes.get(H.INSTALL_SEED_KEY) === true);

  const state = h.getState();
  assert.deepEqual(state.manual.pg.tags, ["Y Combinator", "Founder"]);
  assert.deepEqual(state.manual.dang.tags, ["Moderator"]);
  assert.deepEqual(state.manual.michaelscrypt.tags, ["HN User Tags Creator", "Switzerland"]);
  assert.equal(typeof state.manual.pg.updatedAt, "number");

  assert.equal(state.lists.length, 2);
  const expectedLists = [
    {
      id: "lst_meethn",
      name: "MeetHN",
      file: "meethn.json",
    },
    {
      id: "lst_10k_karma",
      name: "10k Karma",
      file: "10k-karma.json",
    },
  ];
  expectedLists.forEach((expected, index) => {
    const list = state.lists[index];
    assert.equal(list.id, expected.id);
    assert.equal(list.name, expected.name);
    assert.equal(
      list.url,
      "https://raw.githubusercontent.com/MICHAELscrypt/hn-user-tags/refs/heads/main/lists/" +
        expected.file
    );
    assert.equal(list.intervalMinutes, H.NEVER_INTERVAL_MINUTES);
    assert.equal(list.intervalMinutes, 0);
    assert.equal(list.nextRefreshAt, null);
    assert.equal(list.lastError, null);
    assert.equal(typeof list.lastUpdatedAt, "number");
    const bundled = H.parseListJson(
      fs.readFileSync(path.join(ROOT, "lists", expected.file), "utf8")
    );
    assert.deepEqual(list.users, bundled);
    assert.ok(Object.keys(list.users).length > 0);
  });

  assert.equal(h.requests.length, 0, "bundled defaults must not make network requests");
  assert.equal(h.alarms.has(H.ALARM_NAME), false);
  assert.equal(h.writes.get(H.INSTALL_SEED_KEY), true);
});

test("defaults are install-only and stay gone after the user removes or edits them", async () => {
  const h = await createHarness();
  for (const listener of h.listeners.installed) listener({ reason: "install" });
  await waitFor(() => h.writes.get(H.INSTALL_SEED_KEY) === true);
  await h.flush();

  for (const id of ["lst_meethn", "lst_10k_karma"]) {
    const removed = await h.send({ type: "HNUT_REMOVE_LIST", id });
    assert.equal(removed.ok, true);
    assert.equal(removed.removed, true);
  }
  for (const username of ["pg", "dang", "michaelscrypt"]) {
    const cleared = await h.send({ type: "HNUT_SET_MANUAL_TAGS", username, tags: [] });
    assert.equal(cleared.ok, true);
  }
  assert.deepEqual(h.getState(), { version: 1, manual: {}, lists: [] });

  await h.fireInstalled("update");
  await h.fireStartup();
  await h.flush();
  assert.deepEqual(h.getState(), { version: 1, manual: {}, lists: [] });

  // Even a repeated install event must not resurrect defaults once seeded.
  await h.fireInstalled("install");
  await h.flush();
  assert.deepEqual(h.getState(), { version: 1, manual: {}, lists: [] });
});

test("updating an existing installation without stored state does not seed defaults", async () => {
  const h = await createHarness();
  await waitForInstall(h, "update");
  assert.deepEqual(h.getState(), { version: 1, manual: {}, lists: [] });
  assert.equal(h.writes.has(H.INSTALL_SEED_KEY), false);
});

test("Never interval lists refresh only manually and are never scheduled", async () => {
  const now = Date.now();
  const state = {
    version: 1,
    manual: {},
    lists: [
      {
        id: "lst_never",
        name: "MeetHN",
        url: LIST_URL,
        intervalMinutes: 0,
        users: { pg: ["Old"] },
        lastUpdatedAt: now - 50000,
        lastAttemptAt: now - 50000,
        nextRefreshAt: now - 1000,
        lastError: null,
        createdAt: now - 100000,
      },
    ],
  };
  const h = await createHarness({
    state,
    permissions: [LIST_PERMISSION],
    fetch: async () => makeResponse({ users: { pg: ["Fresh"] } }),
  });
  await h.flush();
  assert.equal(h.getState().lists[0].nextRefreshAt, null);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);
  assert.equal(h.requests.length, 0);

  await h.fireAlarm(H.ALARM_NAME);
  await h.fireStartup();
  await h.flush();
  assert.equal(h.requests.length, 0);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);

  const response = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_never" });
  assert.equal(response.ok, true);
  assert.deepEqual(response.state.lists[0].users, { pg: ["Fresh"] });
  assert.equal(response.state.lists[0].intervalMinutes, 0);
  assert.equal(response.state.lists[0].nextRefreshAt, null);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);

  h.setFetch(async () => makeResponse("no", { status: 500 }));
  const failed = await h.send({ type: "HNUT_REFRESH_LIST", id: "lst_never" });
  assert.equal(failed.ok, false);
  assert.equal(h.getState().lists[0].nextRefreshAt, null);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);

  const changed = await h.send({
    type: "HNUT_SET_LIST_INTERVAL",
    id: "lst_never",
    intervalMinutes: 60,
  });
  assert.equal(changed.ok, true);
  assert.ok(changed.state.lists[0].nextRefreshAt > Date.now());
  assert.equal(h.alarms.get(H.ALARM_NAME).when, changed.state.lists[0].nextRefreshAt);

  const off = await h.send({
    type: "HNUT_SET_LIST_INTERVAL",
    id: "lst_never",
    intervalMinutes: 0,
  });
  assert.equal(off.ok, true);
  assert.equal(off.state.lists[0].nextRefreshAt, null);
  assert.equal(h.alarms.has(H.ALARM_NAME), false);
});

async function waitForInstall(h, reason) {
  for (const listener of h.listeners.installed) listener({ reason });
  await h.flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test("toolbar click opens the settings page and install initializes storage", async () => {
  const h = await createHarness();
  for (const listener of h.listeners.clicked) listener();
  await h.flush();
  assert.equal(h.getOptionsPageOpened(), 1);

  for (const listener of h.listeners.installed) listener({ reason: "update" });
  await h.flush();
  assert.equal(h.getOptionsPageOpened(), 1);

  for (const listener of h.listeners.installed) listener({ reason: "install" });
  await h.flush();
  assert.equal(h.getOptionsPageOpened(), 2);
});
