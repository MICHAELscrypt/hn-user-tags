"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const H = require("../lib/core.js");

const ROOT = path.resolve(__dirname, "..");
const OPTIONS_HTML = fs.readFileSync(path.join(ROOT, "options.html"), "utf8");
const CORE = fs.readFileSync(path.join(ROOT, "lib", "core.js"), "utf8");
const OPTIONS = fs.readFileSync(path.join(ROOT, "options.js"), "utf8");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function tick(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms === undefined ? 15 : ms));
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

async function waitFor(predicate, message) {
  for (let i = 0; i < 200; i += 1) {
    if (await predicate()) return;
    await tick(5);
  }
  assert.fail(message || "Timed out waiting for condition");
}

function makeList(overrides) {
  const now = Date.now();
  return Object.assign(
    {
      id: "lst_vcs",
      name: "VCs",
      url: "https://lists.example/vcs.json",
      intervalMinutes: 1440,
      users: { pg: ["Y Combinator"] },
      etag: null,
      lastModified: null,
      lastUpdatedAt: now - 60000,
      lastAttemptAt: now - 60000,
      nextRefreshAt: now + 3600000,
      lastError: null,
      createdAt: now - 120000,
    },
    overrides || {}
  );
}

function defaultState() {
  return {
    version: 1,
    manual: {},
    lists: [],
  };
}

function defaultHandler(message, api) {
  switch (message.type) {
    case "HNUT_GET_STATE":
      return { ok: true, state: api.getState() };
    case "HNUT_ADD_LIST": {
      const next = api.getState();
      const now = Date.now();
      const listId = "lst_new_" + (api.addedCount() + 1);
      next.lists.push(
        makeList({
          id: listId,
          name: message.name,
          url: message.url,
          intervalMinutes: message.intervalMinutes,
          users: { pg: ["Y Combinator"] },
          createdAt: now,
          nextRefreshAt:
            message.intervalMinutes === H.NEVER_INTERVAL_MINUTES
              ? null
              : now + message.intervalMinutes * 60000,
        })
      );
      api.setState(next);
      return { ok: true, state: next, listId };
    }
    case "HNUT_REFRESH_LIST": {
      const next = api.getState();
      const list = next.lists.find((item) => item.id === message.id);
      if (list) {
        list.users = { dang: ["Moderator"] };
        list.lastUpdatedAt = Date.now();
        list.lastAttemptAt = Date.now();
        list.nextRefreshAt =
          list.intervalMinutes === H.NEVER_INTERVAL_MINUTES
            ? null
            : list.lastUpdatedAt + list.intervalMinutes * 60000;
        list.lastError = null;
      }
      api.setState(next);
      return { ok: true, state: next, removed: false };
    }
    case "HNUT_SET_LIST_INTERVAL": {
      const next = api.getState();
      const list = next.lists.find((item) => item.id === message.id);
      if (!list) return { ok: false, error: "That list no longer exists." };
      list.intervalMinutes = message.intervalMinutes;
      list.nextRefreshAt =
        message.intervalMinutes === H.NEVER_INTERVAL_MINUTES
          ? null
          : Date.now() + message.intervalMinutes * 60000;
      api.setState(next);
      return { ok: true, state: next };
    }
    case "HNUT_REMOVE_LIST": {
      const next = api.getState();
      const before = next.lists.length;
      next.lists = next.lists.filter((item) => item.id !== message.id);
      api.setState(next);
      return { ok: true, state: next, removed: next.lists.length !== before };
    }
    default:
      return { ok: false, error: "Unexpected message: " + message.type };
  }
}

async function createHarness(options) {
  const opts = options || {};
  const dom = new JSDOM(OPTIONS_HTML, {
    url: "chrome-extension://hnut-test/options.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const document = window.document;

  let stored = H.sanitizeState(opts.state ? clone(opts.state) : defaultState());
  let handler = opts.onMessage || defaultHandler;
  let permissionGranted = opts.permissionGranted !== false;
  let confirmResult = true;
  let addedCount = 0;
  let lastError = null;
  let downloadsEnabled = true;
  const sent = [];
  const permissionRequests = [];
  const storageListeners = [];
  const downloads = [];
  const blobs = [];

  const api = {
    getState() {
      return H.sanitizeState(clone(stored));
    },
    setState(next) {
      stored = H.sanitizeState(clone(next));
    },
    addedCount() {
      addedCount += 1;
      return addedCount;
    },
    emitStorage(next) {
      const oldValue = clone(stored);
      stored = H.sanitizeState(clone(next));
      for (const listener of storageListeners.slice()) {
        listener(
          { [H.STORAGE_KEY]: { oldValue, newValue: clone(stored) } },
          "local"
        );
      }
    },
  };

  class MockBlob {
    constructor(parts, blobOptions) {
      this.parts = parts;
      this.type = (blobOptions && blobOptions.type) || "";
    }
  }

  window.Blob = MockBlob;
  window.URL.createObjectURL = (blob) => {
    blobs.push(blob);
    return "blob:hnut/" + blobs.length;
  };
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () {
    downloads.push({
      filename: this.download,
      href: this.href,
      type: blobs.length ? blobs[blobs.length - 1].type : "",
    });
  };
  window.confirm = () => {
    if (typeof confirmResult === "function") return confirmResult();
    return confirmResult;
  };

  window.chrome = {
    runtime: {
      get lastError() {
        return lastError;
      },
      sendMessage(message, callback) {
        const payload = clone(message);
        sent.push(payload);
        Promise.resolve()
          .then(() => handler(payload, api))
          .then(
            (response) => {
              if (response === undefined) {
                lastError = {
                  message: "The message port closed before a response was received.",
                };
                try {
                  callback(undefined);
                } finally {
                  lastError = null;
                }
                return;
              }
              callback(clone(response));
            },
            (error) => {
              lastError = {
                message: error && error.message ? error.message : String(error),
              };
              try {
                callback(undefined);
              } finally {
                lastError = null;
              }
            }
          );
      },
    },
    permissions: {
      request(details) {
        permissionRequests.push(clone(details));
        return Promise.resolve(Boolean(permissionGranted));
      },
    },
    storage: {
      onChanged: {
        addListener(listener) {
          storageListeners.push(listener);
        },
      },
    },
  };

  window.eval(CORE);
  window.eval(OPTIONS);
  await tick(25);

  const el = (id) => document.getElementById(id);

  return {
    dom,
    window,
    document,
    el,
    sent,
    permissionRequests,
    downloads,
    blobs,
    api,
    getState: () => api.getState(),
    setHandler(next) {
      handler = next;
    },
    setPermission(granted) {
      permissionGranted = granted;
    },
    setConfirm(value) {
      confirmResult = value;
    },
    setDownloadsEnabled(enabled) {
      downloadsEnabled = enabled;
    },
    fillForm(values) {
      if (values.name !== undefined) el("list-name").value = values.name;
      if (values.url !== undefined) el("list-url").value = values.url;
      if (values.interval !== undefined) el("list-interval").value = String(values.interval);
    },
    submitForm() {
      el("add-list-form").dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
    },
    async addList(values) {
      this.fillForm(values);
      this.submitForm();
      await tick(25);
      await waitFor(() => !el("add-list-btn").disabled, "add button should re-enable");
    },
    click(node) {
      node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    },
    change(node, value) {
      node.value = String(value);
      node.dispatchEvent(new window.Event("change", { bubbles: true }));
    },
    cards() {
      return Array.from(document.querySelectorAll(".list-card"));
    },
    cardFor(id) {
      return document.querySelector('.list-card[data-list-id="' + id + '"]');
    },
    buttonFor(id, action) {
      const card = this.cardFor(id);
      return card ? card.querySelector('button[data-action="' + action + '"]') : null;
    },
    async close() {
      window.close();
    },
  };
}

test("settings page renders stored tags and lists, and exports canonical JSON", async () => {
  const state = {
    version: 1,
    manual: {
      pg: { tags: ["Y Combinator", "Founder"], updatedAt: 1 },
      dang: { tags: ["Moderator"], updatedAt: 1 },
    },
    lists: [
      makeList({ id: "lst_vcs", name: "VCs", users: { pg: ["Y Combinator", "Sequoia"] } }),
      makeList({
        id: "lst_broken",
        name: "Broken list",
        url: "https://lists.example/broken.json",
        users: { dang: ["Old but good"] },
        lastError: "Server returned HTTP 503 Service Unavailable.",
        intervalMinutes: 360,
      }),
    ],
  };
  const h = await createHarness({ state });
  try {
    const { document, el } = h;

    // Interval choices are populated with 24 hours selected by default.
    const intervalOptions = Array.from(el("list-interval").options).map((option) => [
      option.value,
      option.textContent,
    ]);
    assert.equal(intervalOptions.length, H.INTERVAL_OPTIONS.length);
    assert.equal(el("list-interval").value, "1440");
    assert.deepEqual(intervalOptions[0], ["15", "Every 15 minutes"]);
    assert.deepEqual(intervalOptions[2], ["360", "Every 6 hours"]);

    await waitFor(() => /2 users/.test(el("manual-summary").textContent));
    const summaryText = el("manual-summary").textContent;
    assert.match(summaryText, /2 users/);
    assert.match(summaryText, /3 tags/);
    assert.match(summaryText, /Preview your tags/);
    assert.match(summaryText, /pg/);
    assert.match(summaryText, /Y Combinator/);
    assert.match(summaryText, /Founder/);
    assert.match(summaryText, /dang/);
    assert.match(summaryText, /Moderator/);

    await waitFor(() => h.cards().length === 2);
    const vcs = h.cardFor("lst_vcs");
    assert.ok(vcs);
    assert.equal(vcs.querySelector(".list-title").textContent, "VCs");
    assert.equal(vcs.querySelector(".badge--readonly").textContent, "Read-only");
    const link = vcs.querySelector(".list-url a");
    assert.equal(link.textContent, "https://lists.example/vcs.json");
    assert.equal(link.href, "https://lists.example/vcs.json");
    assert.equal(vcs.querySelector("select[data-list-interval]").value, "1440");
    assert.match(vcs.querySelector(".list-meta").textContent, /1 user/);
    assert.match(vcs.querySelector(".list-meta").textContent, /Updated/);
    assert.match(vcs.querySelector(".list-meta").textContent, /Next refresh/);
    assert.match(vcs.textContent, /Y Combinator/);
    assert.match(vcs.textContent, /Sequoia/);
    assert.equal(vcs.querySelector(".list-status--error"), null);

    const broken = h.cardFor("lst_broken");
    assert.ok(broken);
    assert.equal(broken.querySelector("select[data-list-interval]").value, "360");
    const status = broken.querySelector(".list-status--error");
    assert.ok(status);
    assert.match(status.textContent, /Last refresh failed: Server returned HTTP 503/);
    assert.match(status.textContent, /Showing the last good data\./);
    assert.match(broken.textContent, /Old but good/);

    // Manual export.
    h.click(el("export-manual"));
    assert.equal(h.downloads.length, 1);
    assert.equal(h.downloads[0].filename, "hn-user-tags.json");
    assert.match(h.downloads[0].href, /^blob:hnut\//);
    assert.equal(h.downloads[0].type, "application/json");
    const manualJson = JSON.parse(h.blobs[0].parts.join(""));
    assert.deepEqual(manualJson, {
      version: 1,
      users: {
        dang: ["Moderator"],
        pg: ["Y Combinator", "Founder"],
      },
    });
    assert.equal(el("toast").hidden, false);
    assert.match(el("toast").textContent, /Exported your tags as JSON/);

    // Per-list export uses the list name in the filename and canonical format.
    h.click(h.buttonFor("lst_vcs", "export"));
    assert.equal(h.downloads.length, 2);
    assert.equal(h.downloads[1].filename, "hn-tags-vcs.json");
    assert.deepEqual(JSON.parse(h.blobs[1].parts.join("")), {
      version: 1,
      users: { pg: ["Y Combinator", "Sequoia"] },
    });
    assert.match(el("toast").textContent, /Exported "VCs" as JSON/);

    // An empty list still exports a valid, empty canonical document.
    h.api.emitStorage({
      version: 1,
      manual: state.manual,
      lists: [makeList({ id: "lst_vcs", name: "VCs / Empty!", users: {} })],
    });
    await waitFor(() => h.cards().length === 1);
    assert.match(h.cardFor("lst_vcs").querySelector(".list-empty").textContent, /No tagged users/);
    h.click(h.buttonFor("lst_vcs", "export"));
    assert.equal(h.downloads[2].filename, "hn-tags-vcs-empty.json");
    assert.deepEqual(JSON.parse(h.blobs[2].parts.join("")), { version: 1, users: {} });
  } finally {
    await h.close();
  }
});

test("add form validates input, requests host access, and handles success and failure", async () => {
  const h = await createHarness();
  try {
    const { el } = h;
    await waitFor(() => h.sent.some((message) => message.type === "HNUT_GET_STATE"));
    assert.equal(h.cards().length, 0);
    assert.match(el("lists").textContent, /No URL lists yet/);
    assert.match(el("manual-summary").textContent, /No tags yet/);

    // Empty URL.
    h.fillForm({ url: "", name: "", interval: 60 });
    h.submitForm();
    await tick();
    assert.equal(el("add-list-error").hidden, false);
    assert.equal(el("add-list-error").textContent, "Enter a list URL.");
    assert.equal(h.permissionRequests.length, 0);
    assert.equal(h.sent.filter((m) => m.type === "HNUT_ADD_LIST").length, 0);

    // Invalid scheme.
    h.fillForm({ url: "ftp://lists.example/tags.json" });
    h.submitForm();
    await tick();
    assert.match(el("add-list-error").textContent, /Only http/);
    assert.equal(h.permissionRequests.length, 0);

    // Over-long name.
    h.fillForm({ url: "https://lists.example/tags.json", name: "x".repeat(81) });
    h.submitForm();
    await tick();
    assert.match(el("add-list-error").textContent, /80 characters or fewer/);
    assert.equal(h.permissionRequests.length, 0);

    // Access denied: no ADD_LIST request is sent and the form keeps its values.
    h.setPermission(false);
    h.fillForm({
      url: "https://denied.example/list.json",
      name: "Denied list",
      interval: 60,
    });
    h.submitForm();
    await tick(25);
    assert.equal(h.permissionRequests.length, 1);
    assert.deepEqual(h.permissionRequests[0], { origins: ["https://denied.example/*"] });
    assert.equal(el("add-list-error").hidden, false);
    assert.match(el("add-list-error").textContent, /Access to denied\.example was not granted/);
    assert.equal(h.sent.filter((m) => m.type === "HNUT_ADD_LIST").length, 0);
    assert.equal(el("list-url").value, "https://denied.example/list.json");
    assert.equal(el("list-name").value, "Denied list");
    assert.equal(el("list-interval").value, "60");
    assert.equal(el("add-list-btn").disabled, false);

    // Success: permission requested for the origin, canonical URL sent, form reset.
    h.setPermission(true);
    h.fillForm({
      url: "  https://lists.example/yc.json#section  ",
      name: "",
      interval: 60,
    });
    h.submitForm();
    await waitFor(() => !el("add-list-btn").disabled && h.cards().length === 1);
    assert.equal(h.permissionRequests.length, 2);
    assert.deepEqual(h.permissionRequests[1], { origins: ["https://lists.example/*"] });
    const add = h.sent.find((m) => m.type === "HNUT_ADD_LIST");
    assert.deepEqual(add, {
      type: "HNUT_ADD_LIST",
      name: "yc",
      url: "https://lists.example/yc.json",
      intervalMinutes: 60,
    });
    assert.equal(el("list-name").value, "");
    assert.equal(el("list-url").value, "");
    assert.equal(el("list-interval").value, "1440");
    assert.equal(el("add-list-error").hidden, true);
    assert.match(el("toast").textContent, /Added "yc" with 1 tagged user\./);
    assert.equal(el("toast").classList.contains("toast--error"), false);

    const card = h.cards()[0];
    assert.equal(card.querySelector(".list-title").textContent, "yc");
    assert.equal(card.querySelector(".badge--readonly").textContent, "Read-only");
    assert.match(card.textContent, /Y Combinator/);
    assert.equal(h.getState().lists[0].intervalMinutes, 60);

    // First refresh failure: list is still added, with a warning toast and error card.
    h.setHandler(async (message, api) => {
      if (message.type === "HNUT_GET_STATE") return { ok: true, state: api.getState() };
      if (message.type === "HNUT_ADD_LIST") {
        const next = api.getState();
        const listId = "lst_broken_" + api.addedCount();
        next.lists.push(
          makeList({
            id: listId,
            name: message.name,
            url: message.url,
            users: {},
            lastError: "Server returned HTTP 500 Internal Server Error.",
            lastUpdatedAt: null,
            intervalMinutes: message.intervalMinutes,
          })
        );
        api.setState(next);
        return {
          ok: true,
          state: next,
          listId,
          warning: "Server returned HTTP 500 Internal Server Error.",
        };
      }
      return { ok: false, error: "Unexpected" };
    });
    await h.addList({
      url: "https://broken.example/list.json",
      name: "Broken",
      interval: 1440,
    });
    await waitFor(() => h.cards().length === 2);
    assert.equal(el("toast").classList.contains("toast--error"), true);
    assert.match(el("toast").textContent, /Added "Broken", but the first refresh failed/);
    const broken = h.cards()[1];
    assert.match(broken.querySelector(".list-status--error").textContent, /HTTP 500/);
    assert.equal(broken.querySelector(".list-empty"), null);
    assert.equal(el("list-url").value, "");
    assert.equal(el("add-list-btn").disabled, false);
  } finally {
    await h.close();
  }
});

test("list actions refresh, save intervals, remove, and recover from errors", async () => {
  const state = { version: 1, manual: {}, lists: [makeList()] };
  const h = await createHarness({ state });
  try {
    const { el } = h;
    await waitFor(() => h.cards().length === 1);

    // Refresh runs with a busy state and requests host access first.
    const gate = deferred();
    let refreshCalls = 0;
    h.setHandler(async (message, api) => {
      if (message.type === "HNUT_GET_STATE") return { ok: true, state: api.getState() };
      if (message.type === "HNUT_REFRESH_LIST") {
        refreshCalls += 1;
        const response = await gate.promise;
        if (response) return response;
        const next = api.getState();
        next.lists[0].users = { zed: ["Fresh"] };
        next.lists[0].lastError = null;
        next.lists[0].lastUpdatedAt = Date.now();
        api.setState(next);
        return { ok: true, state: next, removed: false };
      }
      return defaultHandler(message, api);
    });

    h.click(h.buttonFor("lst_vcs", "refresh"));
    await waitFor(() => refreshCalls === 1);
    assert.deepEqual(h.permissionRequests[0], { origins: ["https://lists.example/*"] });
    assert.equal(h.sent.filter((m) => m.type === "HNUT_REFRESH_LIST").length, 1);
    let card = h.cardFor("lst_vcs");
    assert.match(card.querySelector(".list-status--busy").textContent, /Refreshing/);
    assert.equal(h.buttonFor("lst_vcs", "refresh").disabled, true);
    assert.equal(h.buttonFor("lst_vcs", "remove").disabled, true);
    assert.equal(card.querySelector("select[data-list-interval]").disabled, true);
    assert.equal(h.buttonFor("lst_vcs", "export").disabled, false);

    gate.resolve();
    await waitFor(() => h.buttonFor("lst_vcs", "refresh") && !h.buttonFor("lst_vcs", "refresh").disabled);
    card = h.cardFor("lst_vcs");
    assert.match(card.textContent, /Fresh/);
    assert.equal(card.querySelector(".list-status--busy"), null);
    assert.match(el("toast").textContent, /Refreshed "VCs"\./);

    // Interval change sends HNUT_SET_LIST_INTERVAL and updates the card.
    const select = h.cardFor("lst_vcs").querySelector("select[data-list-interval]");
    h.change(select, 360);
    await waitFor(() => h.getState().lists[0].intervalMinutes === 360);
    await waitFor(() => !h.cardFor("lst_vcs").querySelector("select[data-list-interval]").disabled);
    assert.equal(h.sent.find((m) => m.type === "HNUT_SET_LIST_INTERVAL").intervalMinutes, 360);
    assert.equal(h.getState().lists[0].intervalMinutes, 360);
    assert.match(el("toast").textContent, /will refresh every 6 hours\./);

    // Refresh failure response carries the new state; the stale data stays visible.
    h.setHandler(async (message, api) => {
      if (message.type === "HNUT_GET_STATE") return { ok: true, state: api.getState() };
      if (message.type === "HNUT_REFRESH_LIST") {
        const next = api.getState();
        next.lists[0].lastError = "The request timed out after 15 seconds.";
        api.setState(next);
        return { ok: false, error: next.lists[0].lastError, state: next };
      }
      return defaultHandler(message, api);
    });
    h.click(h.buttonFor("lst_vcs", "refresh"));
    await waitFor(() => h.cardFor("lst_vcs").querySelector(".list-status--error"));
    card = h.cardFor("lst_vcs");
    assert.match(card.querySelector(".list-status--error").textContent, /timed out after 15 seconds/);
    assert.match(card.querySelector(".list-status--error").textContent, /Showing the last good data/);
    assert.match(card.textContent, /Fresh/);
    assert.equal(el("toast").classList.contains("toast--error"), true);
    assert.match(el("toast").textContent, /timed out after 15 seconds/);

    // An error without state triggers a GET_STATE recovery.
    const stateRequestsBefore = h.sent.filter((m) => m.type === "HNUT_GET_STATE").length;
    h.setHandler(async (message, api) => {
      if (message.type === "HNUT_GET_STATE") {
        api.setState({ version: 1, manual: { recovered: { tags: ["Yes"], updatedAt: 1 } }, lists: [makeList({ id: "lst_vcs", name: "VCs Restored" })] });
        return { ok: true, state: api.getState() };
      }
      if (message.type === "HNUT_REFRESH_LIST") return { ok: false, error: "That list no longer exists." };
      return defaultHandler(message, api);
    });
    h.click(h.buttonFor("lst_vcs", "refresh"));
    await waitFor(
      () => h.sent.filter((m) => m.type === "HNUT_GET_STATE").length > stateRequestsBefore
    );
    await waitFor(() => h.cardFor("lst_vcs").querySelector(".list-title").textContent === "VCs Restored");
    assert.match(h.el("manual-summary").textContent, /recovered/);

    // Removing asks for confirmation; cancelling keeps the list.
    h.setHandler(defaultHandler);
    h.setConfirm(false);
    h.click(h.buttonFor("lst_vcs", "remove"));
    await tick();
    assert.equal(h.sent.filter((m) => m.type === "HNUT_REMOVE_LIST").length, 0);
    assert.ok(h.cardFor("lst_vcs"));

    h.setConfirm(true);
    h.click(h.buttonFor("lst_vcs", "remove"));
    await waitFor(() => h.cards().length === 0);
    assert.equal(h.sent.filter((m) => m.type === "HNUT_REMOVE_LIST").length, 1);
    assert.match(h.el("lists").textContent, /No URL lists yet/);
    assert.match(h.el("toast").textContent, /Removed "VCs Restored"\./);

    // Storage changes from the background update the page live.
    h.api.emitStorage({
      version: 1,
      manual: { live: { tags: ["Updated elsewhere"], updatedAt: 1 } },
      lists: [makeList({ id: "lst_live", name: "Live list", users: { live: ["Tag"] } })],
    });
    await waitFor(() => h.cards().length === 1 && /live/.test(h.el("manual-summary").textContent));
    assert.equal(h.cardFor("lst_live").querySelector(".list-title").textContent, "Live list");
    assert.match(h.el("manual-summary").textContent, /Updated elsewhere/);
  } finally {
    await h.close();
  }
});

test("Never interval lists show auto-refresh off and can switch to Never", async () => {
  const state = {
    version: 1,
    manual: {},
    lists: [
      makeList({
        id: "lst_meethn",
        name: "MeetHN",
        url: "https://raw.githubusercontent.com/MICHAELscrypt/hn-user-tags/refs/heads/main/lists/meethn.json",
        intervalMinutes: 0,
        nextRefreshAt: null,
        users: { _thisdot: ["Bengaluru", "India", "MeetHN"] },
      }),
    ],
  };
  const h = await createHarness({ state });
  try {
    const { el } = h;
    await waitFor(() => h.cards().length === 1);
    const optionLabels = Array.from(el("list-interval").options).map((option) => option.textContent);
    assert.ok(optionLabels.includes("Never"));

    let card = h.cardFor("lst_meethn");
    assert.equal(card.querySelector("select[data-list-interval]").value, "0");
    assert.match(card.querySelector(".list-meta").textContent, /Auto-refresh off/);
    assert.doesNotMatch(card.querySelector(".list-meta").textContent, /Next refresh/);
    assert.match(card.textContent, /Bengaluru/);

    // Switching an existing list to Never sends interval 0 and clears the next-refresh line.
    const h2 = await createHarness({
      state: {
        version: 1,
        manual: {},
        lists: [makeList({ id: "lst_vcs", name: "VCs", intervalMinutes: 1440 })],
      },
    });
    try {
      await waitFor(() => h2.cards().length === 1);
      const select = h2.cardFor("lst_vcs").querySelector("select[data-list-interval]");
      h2.change(select, 0);
      await waitFor(() => h2.getState().lists[0].intervalMinutes === 0);
      await waitFor(() => !h2.cardFor("lst_vcs").querySelector("select[data-list-interval]").disabled);
      assert.equal(h2.getState().lists[0].nextRefreshAt, null);
      assert.match(h2.cardFor("lst_vcs").querySelector(".list-meta").textContent, /Auto-refresh off/);
      assert.match(h2.el("toast").textContent, /will not refresh automatically/);
    } finally {
      await h2.close();
    }
  } finally {
    await h.close();
  }
});

test("settings page shows a load error without crashing", async () => {
  const h = await createHarness({
    onMessage(message) {
      if (message.type === "HNUT_GET_STATE") return { ok: false, error: "Storage is unavailable." };
      return { ok: false, error: "Unexpected" };
    },
  });
  try {
    await waitFor(() => !h.el("page-error").hidden);
    assert.match(h.el("page-error").textContent, /Could not load your tags: Storage is unavailable\./);
    assert.match(h.el("manual-summary").textContent, /No tags yet/);
    assert.ok(h.el("add-list-form"));
    // Exporting still works on the fallback empty state.
    h.click(h.el("export-manual"));
    assert.equal(h.downloads[0].filename, "hn-user-tags.json");
    assert.deepEqual(JSON.parse(h.blobs[0].parts.join("")), { version: 1, users: {} });
  } finally {
    await h.close();
  }
});
