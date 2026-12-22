"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const H = require("../lib/core.js");

const ROOT = path.resolve(__dirname, "..");
const CORE = fs.readFileSync(path.join(ROOT, "lib", "core.js"), "utf8");
const CONTENT = fs.readFileSync(path.join(ROOT, "content.js"), "utf8");
const ENTRY_URL = "https://news.ycombinator.com/item?id=51006486";

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function tick(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms === undefined ? 25 : ms));
}

function commentRow(id, username, text) {
  if (id === "51008044" && username === "fassssst") {
    return `<tr class="athing comtr" id="51008044"><td><table border="0"><tbody><tr><td class="ind" indent="0"><img height="1" src="s.gif" width="0"></td><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead"><a href="user?id=fassssst">fassssst</a> <span class="age" title="2026-12-22T15:26:01"><a href="item?id=51008044">2 hours ago</a></span> <span id="unv_51008044"></span><span class="navs"> | <a href="#51006813" class="clicky" aria-hidden="true">root</a> | <a href="#51007959" class="clicky" aria-hidden="true">parent</a> | <a href="#51009798" class="clicky" aria-hidden="true">prev</a> | <a href="#51008405" class="clicky" aria-hidden="true">next</a> <a class="togg clicky" id="51008044" n="5" href="javascript:void(0)">[–]</a><span class="onstory"></span></span></span></div><br><div class="comment"><div class="commtext c00">${text}</div><div class="reply"></div></div></td></tr></tbody></table></td></tr>`;
  }
  return `<tr class="athing comtr" id="${id}"><td><table border="0"><tbody><tr><td class="ind" indent="0"><img height="1" src="s.gif" width="0"></td><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead"><a href="user?id=${username}">${username}</a> <span class="age" title="2026-12-22T15:26:01"><a href="item?id=${id}">2 hours ago</a></span><span id="unv_${id}"></span><span class="navs"> | <a href="#${id}" class="clicky" aria-hidden="true">root</a> <a class="togg clicky" id="${id}" n="1" href="javascript:void(0)">[–]</a></span></span></div><br><div class="comment"><div class="commtext c00">${text}</div><div class="reply"></div></div></td></tr></tbody></table></td></tr>`;
}

function pageShell(inner) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Story | Hacker News</title></head><body><center>${inner}</center></body></html>`;
}

function storyPageHtml() {
  return pageShell(`<table id="hnmain" border="0" cellpadding="0" cellspacing="0" width="85%" bgcolor="#f6f6ef"><tbody>
    <tr><td bgcolor="#ff6600"><span class="pagetop"><b class="hnname"><a href="news">Hacker News</a></b> <a href="newest">new</a> | <a href="user?id=tester" id="me">tester</a> (10) | <a href="logout">logout</a></span></td></tr>
    <tr id="bigbox"><td>
      <table border="0" cellpadding="0" cellspacing="0" class="fatitem"><tbody>
        <tr class="athing submission" id="51006486"><td class="title"><span class="titleline"><a href="https://example.com/story">Linux on Apple Silicon M1-M6</a></span></td></tr>
        <tr><td colspan="2"></td><td class="subtext"><span class="subline"><span class="score" id="score_51006486">504 points</span> by <a href="user?id=jgoyvaerts">jgoyvaerts</a> <span class="age" title="2026-12-22T13:38:26"><a href="item?id=51006486">4 hours ago</a></span> <span id="unv_51006486"></span> | <a class="hnpast" href="https://hn.algolia.com/">past</a> | <a href="item?id=51006486">387 comments</a></span></td></tr>
      </tbody></table><br>
      <table border="0" class="comment-tree"><tbody>
        ${commentRow("51008432", "jgoyvaerts", "OP top comment")}
        ${commentRow("51008044", "fassssst", "Comment by fassssst")}
        ${commentRow("51009077", "grogenaut", "No tags yet")}
        ${commentRow("51009078", "pg", "YC person")}
        ${commentRow("51009079", "jgoyvaerts", "OP reply")}
      </tbody></table>
    </td></tr>
  </tbody></table>`);
}

function fallbackPageHtml() {
  // A header whose author link is nested inside another span, so the supplied
  // selector's "span > a:nth-child(2)" does not match and the fallback runs.
  const html = storyPageHtml().replace(
    '<span class="subline"><span class="score" id="score_51006486">504 points</span> by <a href="user?id=jgoyvaerts">jgoyvaerts</a>',
    '<span class="subline"><span class="score" id="score_51006486">504 points</span><span class="byline"> by <a href="user?id=jgoyvaerts">jgoyvaerts</a></span>'
  );
  assert.notEqual(html, storyPageHtml());
  return html;
}

const LEGACY_SELECTOR =
  "#bigbox > td > table.fatitem > tbody > tr:nth-child(2) > td.subtext > span > a:nth-child(2)";

function legacyPageHtml() {
  return pageShell(`<table id="hnmain"><tbody><tr id="bigbox"><td>
    <table border="0" cellpadding="0" cellspacing="0" class="fatitem"><tbody>
      <tr class="athing submission" id="100"><td class="title"><span class="titleline"><a href="https://example.com/legacy">Legacy story</a></span></td></tr>
      <tr><td colspan="2"></td><td class="subtext"><span><span class="score">10 points</span> by <a href="user?id=legacyop">legacyop</a> <span class="age"><a href="item?id=100">1 hour ago</a></span></span></td></tr>
    </tbody></table>
    <table class="comment-tree"><tbody>
      ${commentRow("101", "legacyop", "Legacy OP")}
      ${commentRow("102", "other", "Other person")}
      ${commentRow("103", "legacyop", "Legacy OP again")}
    </tbody></table>
  </td></tr></tbody></table>`);
}

function permalinkPageHtml() {
  return pageShell(`<table id="hnmain"><tbody><tr id="bigbox"><td>
    <table border="0" cellpadding="0" cellspacing="0" class="fatitem"><tbody>
      <tr class="athing" id="200"><td class="ind"></td><td class="votelinks"></td><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead"><a href="user?id=jgoyvaerts">jgoyvaerts</a> <span class="age"><a href="item?id=200">2 hours ago</a></span></span></div><br><div class="comment"><div class="commtext c00">A permalinked comment</div></div></td></tr>
    </tbody></table>
    <table class="comment-tree"><tbody>
      ${commentRow("201", "jgoyvaerts", "Reply by same user")}
    </tbody></table>
  </td></tr></tbody></table>`);
}

function storyState() {
  const now = Date.now();
  return {
    version: 1,
    manual: {
      jgoyvaerts: { tags: ["OP Author Tag"], updatedAt: 1 },
      fassssst: { tags: ["Google", "Works on Linux"], updatedAt: 1 },
      tester: { tags: ["Me"], updatedAt: 1 },
    },
    lists: [
      {
        id: "lst_vcs",
        name: "VCs",
        url: "https://lists.example/vcs.json",
        intervalMinutes: 1440,
        users: { fassssst: ["Google", "Sequoia"], pg: ["Y Combinator"], jgoyvaerts: ["Y Combinator"] },
        lastUpdatedAt: now - 1000,
        lastAttemptAt: now - 1000,
        nextRefreshAt: now + 100000,
        lastError: null,
        createdAt: now - 2000,
      },
      {
        id: "lst_founders",
        name: "Founders",
        url: "https://lists.example/founders.json",
        intervalMinutes: 1440,
        users: { fassssst: ["google", "Stripe"] },
        lastUpdatedAt: now - 1000,
        lastAttemptAt: now - 1000,
        nextRefreshAt: now + 100000,
        lastError: null,
        createdAt: now - 2000,
      },
    ],
  };
}

function defaultRpc(message, api) {
  if (message.type === "HNUT_SET_MANUAL_TAGS") {
    const username = H.normalizeUsername(message.username);
    if (!username) return { ok: false, error: "Invalid username." };
    let tags;
    try {
      tags = H.normalizeManualTags(message.tags);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const next = api.getState();
    if (tags.length) H.setOwn(next.manual, username, { tags, updatedAt: Date.now() });
    else delete next.manual[username];
    api.setState(next);
    return { ok: true, state: next };
  }
  return { ok: false, error: "Unexpected message type: " + message.type };
}

async function createHarness(options) {
  const opts = options || {};
  const dom = new JSDOM(opts.html || storyPageHtml(), {
    url: opts.url || ENTRY_URL,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  let stored = H.sanitizeState(opts.state ? clone(opts.state) : undefined);
  const storageListeners = [];
  const sent = [];
  let lastError = null;
  let messageHandler = opts.onMessage || defaultRpc;

  const api = {
    getState() {
      return H.sanitizeState(clone(stored));
    },
    setState(next, notify) {
      const oldValue = clone(stored);
      stored = H.sanitizeState(clone(next));
      if (notify !== false) {
        for (const listener of storageListeners.slice()) {
          listener(
            { [H.STORAGE_KEY]: { oldValue, newValue: clone(stored) } },
            "local"
          );
        }
      }
    },
    async updateState(next) {
      api.setState(next, true);
      await tick();
    },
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
          .then(() => messageHandler(payload, api))
          .then(
            (response) => {
              if (response === undefined) {
                lastError = { message: "The message port closed before a response was received." };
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
              lastError = { message: error && error.message ? error.message : String(error) };
              try {
                callback(undefined);
              } finally {
                lastError = null;
              }
            }
          );
      },
    },
    storage: {
      local: {
        get(key, callback) {
          if (stored === undefined) {
            callback({});
            return;
          }
          callback({ [key]: clone(stored) });
        },
      },
      onChanged: {
        addListener(listener) {
          storageListeners.push(listener);
        },
      },
    },
  };

  window.eval(CORE);
  window.eval(CONTENT);
  await tick(35);

  const document = window.document;

  const harness = {
    dom,
    window,
    document,
    sent,
    api,
    getState: () => api.getState(),
    updateState: (next) => api.updateState(next),
    setMessageHandler(handler) {
      messageHandler = handler;
    },
    allAnchors() {
      return Array.from(document.querySelectorAll('a[href*="user?id="]'));
    },
    anchor(username, root) {
      return Array.from((root || document).querySelectorAll("a[href]")).find(
        (a) => a.getAttribute("href") === "user?id=" + username
      );
    },
    metaFor(anchor) {
      const meta = anchor.nextElementSibling;
      return meta && meta.classList.contains("hnut-meta") ? meta : null;
    },
    addButton(anchor) {
      const meta = harness.metaFor(anchor);
      return meta ? meta.querySelector(".hnut-add") : null;
    },
    click(node) {
      node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    },
    mousedown(node) {
      node.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    },
    input(node, value) {
      node.value = value;
      node.dispatchEvent(new window.Event("input", { bubbles: true }));
    },
    keydown(node, key) {
      node.dispatchEvent(
        new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      );
    },
    editorEl() {
      return document.querySelector(".hnut-editor");
    },
    async close() {
      dom.window.close();
    },
  };
  return harness;
}

function tagTexts(meta) {
  return Array.from(meta.querySelectorAll(".hnut-tag")).map((node) => node.textContent);
}

function chipList(editorEl) {
  return Array.from(editorEl.querySelectorAll("[data-hnut-manual-chips] .hnut-chip"));
}

function editorChipTexts(editorEl) {
  return Array.from(editorEl.querySelectorAll(".hnut-chip-text")).map((node) => node.textContent);
}

function remoteChipTexts(editorEl) {
  return Array.from(editorEl.querySelectorAll(".hnut-chip--remote")).map(
    (node) => node.textContent
  );
}

async function waitFor(predicate, message) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await tick(5);
  }
  assert.fail(message || "Timed out waiting for condition");
}

async function openEditorFor(h, anchor) {
  h.click(h.addButton(anchor));
  await tick(10);
  const editor = h.editorEl();
  assert.ok(editor, "editor should be open");
  return editor;
}

async function addDraftChip(h, editor, text) {
  const input = editor.querySelector(".hnut-editor-input");
  h.input(input, text);
  h.keydown(input, "Enter");
  await tick(5);
}

async function saveEditor(h, editor) {
  const save = editor.querySelector("[data-hnut-save]");
  h.click(save);
  await waitFor(() => !h.editorEl(), "editor should close after saving");
  await tick(15);
}

test("tags render next to usernames, sources are minimal, and OP is marked only in the thread", async () => {
  const h = await createHarness({ state: storyState() });
  try {
    const { document } = h;

    // Every username link, including the top navigation "me" link, gets a "+".
    const anchors = h.allAnchors();
    assert.equal(anchors.length, 7);
    for (const anchor of anchors) {
      const meta = h.metaFor(anchor);
      assert.ok(meta, "meta should be inserted directly after " + anchor.getAttribute("href"));
      assert.equal(meta.querySelectorAll(".hnut-add").length, 1);
    }
    assert.equal(document.querySelectorAll(".hnut-meta").length, anchors.length);

    const fassssst = document.querySelector('[id="51008044"] .comhead > a');
    assert.equal(fassssst.textContent, "fassssst");
    const fassMeta = h.metaFor(fassssst);
    // Manual tags come first, then list tags; "Google"/"google" is deduplicated.
    assert.deepEqual(tagTexts(fassMeta), ["Google", "Works on Linux", "Sequoia", "Stripe"]);
    assert.equal(fassMeta.querySelectorAll(".hnut-tag--manual").length, 2);
    assert.equal(fassMeta.querySelectorAll(".hnut-tag--list").length, 2);
    assert.equal(fassMeta.querySelector(".hnut-op"), null);
    assert.equal(fassMeta.querySelector(".hnut-add").textContent, "+");
    assert.equal(fassMeta.querySelector(".hnut-add").getAttribute("aria-expanded"), "false");
    assert.equal(fassMeta.querySelector(".hnut-add").getAttribute("aria-label"), "Add or edit tags for fassssst");

    const tagNodes = Array.from(fassMeta.querySelectorAll(".hnut-tag"));
    assert.equal(tagNodes[0].title, "Your tag (also in lists: VCs, Founders)");
    assert.equal(tagNodes[1].title, "Your tag");
    assert.equal(tagNodes[2].title, "Read-only tag from list: VCs");
    assert.equal(tagNodes[3].title, "Read-only tag from list: Founders");

    // The meta is inserted between the username and the original trailing space/age.
    assert.equal(fassMeta.nextSibling.nodeType, 3);
    assert.match(fassMeta.nextSibling.textContent, /^ /);
    assert.ok(fassMeta.nextElementSibling.classList.contains("age"));

    // OP is shown on the story author and on OP's comments, but nowhere else.
    const topAuthor = document.querySelector("#bigbox table.fatitem td.subtext a");
    assert.equal(topAuthor.textContent, "jgoyvaerts");
    const topMeta = h.metaFor(topAuthor);
    assert.equal(topMeta.firstElementChild.className, "hnut-op");
    assert.equal(topMeta.querySelector(".hnut-op").textContent, "OP");
    assert.deepEqual(tagTexts(topMeta), ["OP Author Tag", "Y Combinator"]);

    const opComment = document.querySelector('[id="51008432"] .comhead > a');
    assert.equal(h.metaFor(opComment).querySelectorAll(".hnut-op").length, 1);
    const opReply = document.querySelector('[id="51009079"] .comhead > a');
    assert.equal(h.metaFor(opReply).querySelectorAll(".hnut-op").length, 1);
    assert.equal(h.metaFor(document.querySelector('[id="51009077"] .comhead > a')).querySelector(".hnut-op"), null);
    assert.equal(h.metaFor(document.querySelector('[id="51009078"] .comhead > a')).querySelector(".hnut-op"), null);
    assert.equal(h.metaFor(h.anchor("pg", document.querySelector('[id="51009078"]'))).querySelector(".hnut-op"), null);
    assert.equal(document.querySelectorAll(".hnut-op").length, 3);

    // A non-OP user's tags.
    const pgMeta = h.metaFor(document.querySelector('[id="51009078"] .comhead > a'));
    assert.deepEqual(tagTexts(pgMeta), ["Y Combinator"]);

    // An untagged user still gets the button and no tag.
    const grogenautMeta = h.metaFor(document.querySelector('[id="51009077"] .comhead > a'));
    assert.deepEqual(tagTexts(grogenautMeta), []);
    assert.ok(grogenautMeta.querySelector(".hnut-add"));

    // Top nav "me" link is tagged, but non-user links are untouched.
    const me = document.querySelector("#me");
    assert.deepEqual(tagTexts(h.metaFor(me)), ["Me"]);
    const titleLink = document.querySelector("table.fatitem .titleline a");
    assert.equal(titleLink.nextElementSibling, null);
    assert.equal(document.querySelectorAll(".hnut-op").length, 3);

    // OP is derived at render time, not written into storage.
    assert.deepEqual(Object.keys(h.getState().manual), ["jgoyvaerts", "fassssst", "tester"]);
  } finally {
    await h.close();
  }
});

test("inline editor adds, removes, clears, cancels, and saves tags", async () => {
  const h = await createHarness();
  try {
    const fassssst = h.document.querySelector('[id="51008044"] .comhead > a');
    let editor = await openEditorFor(h, fassssst);
    assert.equal(editor.querySelector(".hnut-editor-username").textContent, "fassssst");
    assert.equal(editor.querySelector("[data-hnut-remote-section]").hidden, true);
    assert.deepEqual(
      Array.from(editor.querySelectorAll("[data-hnut-manual-chips] > *")).map((n) => n.textContent),
      ["No tags yet"]
    );
    assert.equal(h.addButton(fassssst).getAttribute("aria-expanded"), "true");
    const input = editor.querySelector(".hnut-editor-input");
    assert.equal(h.document.activeElement, input);

    // Enter adds a chip but does not save yet.
    h.input(input, "Google");
    h.keydown(input, "Enter");
    await tick(5);
    assert.deepEqual(editorChipTexts(editor), ["Google"]);
    assert.equal(input.value, "");
    assert.equal(h.sent.length, 0);
    assert.equal(h.editorEl(), editor, "editor should remain open");

    // Commas add completed tags; the final partial stays in the input.
    h.input(input, "YC, Stripe, Works on Linux");
    await tick(5);
    assert.deepEqual(editorChipTexts(editor), ["Google", "YC", "Stripe"]);
    assert.equal(input.value, "Works on Linux");

    // Saving consumes the pending input and writes to storage.
    await saveEditor(h, editor);
    assert.equal(h.getState().manual.fassssst.tags.join("|"), "Google|YC|Stripe|Works on Linux");
    assert.deepEqual(tagTexts(h.metaFor(fassssst)), ["Google", "YC", "Stripe", "Works on Linux"]);
    assert.equal(h.addButton(fassssst).getAttribute("aria-expanded"), "false");
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].type, "HNUT_SET_MANUAL_TAGS");

    // Reopening shows the saved tags and allows removing individual chips.
    editor = await openEditorFor(h, fassssst);
    assert.deepEqual(editorChipTexts(editor), ["Google", "YC", "Stripe", "Works on Linux"]);
    editor.querySelector('button[aria-label="Remove tag YC"]').click();
    await tick(5);
    assert.deepEqual(editorChipTexts(editor), ["Google", "Stripe", "Works on Linux"]);
    await saveEditor(h, editor);
    assert.deepEqual(h.getState().manual.fassssst.tags, ["Google", "Stripe", "Works on Linux"]);

    // Pending input is also consumed when clicking Save directly.
    editor = await openEditorFor(h, fassssst);
    h.input(editor.querySelector(".hnut-editor-input"), "New Tag");
    await saveEditor(h, editor);
    assert.deepEqual(h.getState().manual.fassssst.tags, ["Google", "Stripe", "Works on Linux", "New Tag"]);

    // Clear mine then Save removes all manual tags for the user.
    editor = await openEditorFor(h, fassssst);
    editor.querySelector("[data-hnut-clear]").click();
    await tick(5);
    assert.deepEqual(editorChipTexts(editor), []);
    assert.match(editor.querySelector("[data-hnut-manual-chips]").textContent, /No tags yet/);
    await saveEditor(h, editor);
    assert.equal(H.hasOwn(h.getState().manual, "fassssst"), false);
    assert.deepEqual(tagTexts(h.metaFor(fassssst)), []);

    // Cancel discards edits and restores focus to the + button.
    editor = await openEditorFor(h, fassssst);
    await addDraftChip(h, editor, "Temporary");
    editor.querySelector("[data-hnut-cancel]").click();
    await tick(10);
    assert.equal(h.editorEl(), null);
    assert.equal(H.hasOwn(h.getState().manual, "fassssst"), false);
    assert.deepEqual(tagTexts(h.metaFor(fassssst)), []);
    assert.equal(h.document.activeElement, h.addButton(fassssst));

    // Escape closes without saving.
    editor = await openEditorFor(h, fassssst);
    await addDraftChip(h, editor, "Escape me");
    editor.querySelector(".hnut-editor-input").dispatchEvent(
      new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    await tick(10);
    assert.equal(h.editorEl(), null);
    assert.equal(H.hasOwn(h.getState().manual, "fassssst"), false);

    // Clicking the same + button toggles the editor closed; clicking outside closes it.
    editor = await openEditorFor(h, fassssst);
    h.click(h.addButton(fassssst));
    await tick(10);
    assert.equal(h.editorEl(), null);
    editor = await openEditorFor(h, fassssst);
    h.mousedown(h.document.body);
    await tick(10);
    assert.equal(h.editorEl(), null);

    // Clicking another user's + switches editors.
    editor = await openEditorFor(h, fassssst);
    const pgAnchor = h.document.querySelector('[id="51009078"] .comhead > a');
    await openEditorFor(h, pgAnchor);
    assert.equal(h.document.querySelectorAll(".hnut-editor").length, 1);
    assert.equal(h.document.querySelector(".hnut-editor-username").textContent, "pg");
  } finally {
    await h.close();
  }
});

test("editor validates tags and shows save failures without closing", async () => {
  const h = await createHarness();
  try {
    const anchor = h.document.querySelector('[id="51008044"] .comhead > a');
    let editor = await openEditorFor(h, anchor);
    const input = editor.querySelector(".hnut-editor-input");

    await addDraftChip(h, editor, "x".repeat(61));
    assert.deepEqual(editorChipTexts(editor), []);
    assert.equal(editor.querySelector("[data-hnut-error]").hidden, false);
    assert.match(editor.querySelector("[data-hnut-error]").textContent, /at most 60 characters/);
    assert.equal(input.value, "x".repeat(61));

    h.input(input, "Valid");
    h.keydown(input, "Enter");
    await tick(5);
    assert.deepEqual(editorChipTexts(editor), ["Valid"]);
    assert.equal(editor.querySelector("[data-hnut-error]").hidden, true);

    // Whitespace-only and duplicate tags are ignored (case-insensitively).
    await addDraftChip(h, editor, "  valid  ");
    await addDraftChip(h, editor, "   ");
    assert.deepEqual(editorChipTexts(editor), ["Valid"]);

    // Simulate the service worker rejecting the save.
    h.setMessageHandler(async () => ({ ok: false, error: "Storage quota exceeded" }));
    const save = editor.querySelector("[data-hnut-save]");
    save.click();
    await tick(25);
    assert.equal(h.editorEl(), editor, "editor stays open on failure");
    assert.equal(editor.querySelector("[data-hnut-error]").textContent, "Storage quota exceeded");
    assert.equal(save.disabled, false);
    assert.equal(save.textContent, "Save");
    assert.equal(H.hasOwn(h.getState().manual, "fassssst"), false);

    // A subsequent successful save closes it.
    h.setMessageHandler(defaultRpc);
    await saveEditor(h, editor);
    assert.deepEqual(h.getState().manual.fassssst.tags, ["Valid"]);
  } finally {
    await h.close();
  }
});

test("URL-list tags are shown read-only in the editor and survive manual saves", async () => {
  const state = {
    version: 1,
    manual: {},
    lists: [
      {
        id: "lst_vcs",
        name: "VCs",
        url: "https://lists.example/vcs.json",
        intervalMinutes: 1440,
        users: { fassssst: ["Sequoia", "Google"] },
        lastUpdatedAt: 1000,
        lastAttemptAt: 1000,
        nextRefreshAt: Date.now() + 100000,
      },
    ],
  };
  const h = await createHarness({ state });
  try {
    const anchor = h.document.querySelector('[id="51008044"] .comhead > a');
    assert.deepEqual(tagTexts(h.metaFor(anchor)), ["Sequoia", "Google"]);

    let editor = await openEditorFor(h, anchor);
    const remoteSection = editor.querySelector("[data-hnut-remote-section]");
    assert.equal(remoteSection.hidden, false);
    assert.match(remoteSection.querySelector(".hnut-editor-label").textContent, /From lists/);
    assert.match(remoteSection.querySelector(".hnut-ro-badge").textContent, /read-only/i);
    assert.deepEqual(remoteChipTexts(editor), ["Sequoia", "Google"]);
    // Read-only chips have no remove buttons.
    assert.equal(remoteSection.querySelectorAll("button").length, 0);
    assert.deepEqual(
      Array.from(remoteSection.querySelectorAll(".hnut-chip--remote")).map((n) => n.title),
      ["Read-only tag from VCs", "Read-only tag from VCs"]
    );
    assert.deepEqual(chipList(editor), []);

    // A remote update while the editor is open refreshes the read-only section
    // without disturbing the user's draft.
    await addDraftChip(h, editor, "My draft");
    const next = clone(state);
    next.lists[0].users.fassssst = ["Sequoia", "OpenAI"];
    await h.updateState(next);
    assert.deepEqual(editorChipTexts(editor), ["My draft"]);
    assert.deepEqual(remoteChipTexts(editor), ["Sequoia", "OpenAI"]);
    assert.deepEqual(tagTexts(h.metaFor(anchor)), ["Sequoia", "OpenAI"]);

    // Adding a manual tag with the same text as a remote tag is allowed.
    await addDraftChip(h, editor, "OpenAI");
    await saveEditor(h, editor);
    const saved = h.getState();
    assert.deepEqual(saved.manual.fassssst.tags, ["My draft", "OpenAI"]);
    assert.deepEqual(saved.lists[0].users.fassssst, ["Sequoia", "OpenAI"]);
    // On the page the duplicate is shown once, with the manual tag first.
    assert.deepEqual(tagTexts(h.metaFor(anchor)), ["My draft", "OpenAI", "Sequoia"]);

    // The remote-only tag still has no remove control.
    editor = await openEditorFor(h, anchor);
    assert.deepEqual(editorChipTexts(editor), ["My draft", "OpenAI"]);
    assert.deepEqual(remoteChipTexts(editor), ["OpenAI", "Sequoia"]);
    assert.equal(
      editor.querySelector("[data-hnut-remote-section]").querySelectorAll("button").length,
      0
    );
    assert.equal(
      editor.querySelectorAll("[data-hnut-manual-chips] .hnut-chip-remove").length,
      2
    );
  } finally {
    await h.close();
  }
});

test("the supplied OP selector works, and a story-header fallback covers other markup", async () => {
  const legacy = await createHarness({ html: legacyPageHtml() });
  try {
    const { document } = legacy;
    const selected = document.querySelector(LEGACY_SELECTOR);
    assert.ok(selected, "fixture should match the supplied selector");
    assert.equal(selected.textContent, "legacyop");
    assert.equal(document.querySelectorAll(".hnut-op").length, 3);
    for (const anchor of legacy.allAnchors()) {
      const expected = anchor.textContent === "legacyop" ? 1 : 0;
      assert.equal(
        legacy.metaFor(anchor).querySelectorAll(".hnut-op").length,
        expected,
        "OP label for " + anchor.textContent
      );
    }
  } finally {
    await legacy.close();
  }

  // On a current-style story header the supplied selector matches the author.
  const current = await createHarness({ state: storyState() });
  try {
    const { document } = current;
    const topAuthor = document.querySelector("#bigbox table.fatitem td.subtext a");
    assert.equal(topAuthor.getAttribute("href"), "user?id=jgoyvaerts");
    assert.equal(current.metaFor(topAuthor).querySelector(".hnut-op").textContent, "OP");
  } finally {
    await current.close();
  }

  // When the supplied selector does not match, the story header fallback still
  // finds the OP and marks only that user's links.
  const fallback = await createHarness({ html: fallbackPageHtml(), state: storyState() });
  try {
    const { document } = fallback;
    assert.equal(document.querySelector(LEGACY_SELECTOR), null);
    const topAuthor = document.querySelector("#bigbox table.fatitem td.subtext a");
    assert.equal(fallback.metaFor(topAuthor).querySelector(".hnut-op").textContent, "OP");
    for (const anchor of fallback.allAnchors()) {
      const expected = anchor.textContent === "jgoyvaerts" ? 1 : 0;
      assert.equal(
        fallback.metaFor(anchor).querySelectorAll(".hnut-op").length,
        expected,
        "OP label for " + anchor.textContent
      );
    }
  } finally {
    await fallback.close();
  }
});

test("the OP badge stays out of the top navigation, even for the logged-in OP", async () => {
  const html = storyPageHtml().replace(
    '<a href="user?id=tester" id="me">tester</a>',
    '<a href="user?id=jgoyvaerts" id="me">jgoyvaerts</a>'
  );
  const h = await createHarness({ html, state: storyState() });
  try {
    const { document } = h;
    const me = document.querySelector("#me");
    assert.equal(me.textContent, "jgoyvaerts");
    const meMeta = h.metaFor(me);
    assert.ok(meMeta, "the nav link still gets tags and a + button");
    assert.deepEqual(tagTexts(meMeta), ["OP Author Tag", "Y Combinator"]);
    assert.equal(meMeta.querySelector(".hnut-op"), null);
    // Story header and OP comments still get the badge.
    assert.equal(
      h.metaFor(document.querySelector("#bigbox table.fatitem td.subtext a")).querySelector(".hnut-op").textContent,
      "OP"
    );
    assert.equal(document.querySelectorAll(".hnut-op").length, 3);
  } finally {
    await h.close();
  }
});

test("no OP label is added on a single comment permalink page", async () => {
  const h = await createHarness({ html: permalinkPageHtml() });
  try {
    const { document } = h;
    assert.equal(document.querySelectorAll(".hnut-op").length, 0);
    assert.equal(document.querySelectorAll(".hnut-meta").length, 2);
    for (const anchor of h.allAnchors()) {
      assert.ok(h.metaFor(anchor));
      assert.ok(h.metaFor(anchor).querySelector(".hnut-add"));
    }
  } finally {
    await h.close();
  }
});

test("new and replaced comments are decorated, and tags update live", async () => {
  const state = {
    version: 1,
    manual: { pg: { tags: ["Y Combinator"], updatedAt: 1 } },
    lists: [],
  };
  const h = await createHarness({ state });
  try {
    const { document } = h;

    // New comment inserted after load.
    document.querySelector(".comment-tree tbody").insertAdjacentHTML(
      "beforeend",
      commentRow("51009999", "late", "Late arrival") +
        commentRow("51010000", "pg", "Late pg")
    );
    await tick(25);
    const lateAnchor = document.querySelector('[id="51009999"] .comhead > a');
    const lateMeta = h.metaFor(lateAnchor);
    assert.ok(lateMeta);
    assert.deepEqual(tagTexts(lateMeta), []);
    assert.ok(lateMeta.querySelector(".hnut-add"));
    const latePgMeta = h.metaFor(document.querySelector('[id="51010000"] .comhead > a'));
    assert.deepEqual(tagTexts(latePgMeta), ["Y Combinator"]);

    // Storage changes update chips in place without duplicating decorations.
    await h.updateState({
      version: 1,
      manual: {
        pg: { tags: ["Founder"], updatedAt: 2 },
        late: { tags: ["Newcomer"], updatedAt: 2 },
      },
      lists: [],
    });
    assert.deepEqual(tagTexts(h.metaFor(document.querySelector('[id="51010000"] .comhead > a'))), ["Founder"]);
    assert.deepEqual(tagTexts(h.metaFor(lateAnchor)), ["Newcomer"]);
    assert.equal(document.querySelectorAll(".hnut-meta").length, h.allAnchors().length);

    // HN replaces the anchor node itself; the orphaned decoration is cleaned up.
    const comhead = document.querySelector('[id="51010000"] .comhead');
    const oldAnchor = comhead.querySelector("a");
    const replacement = document.createElement("a");
    replacement.setAttribute("href", "user?id=pg");
    replacement.textContent = "pg";
    oldAnchor.replaceWith(replacement);
    await tick(25);
    assert.equal(comhead.querySelectorAll(".hnut-meta").length, 1);
    const replacementMeta = h.metaFor(replacement);
    assert.deepEqual(tagTexts(replacementMeta), ["Founder"]);
    assert.equal(replacement.nextElementSibling, replacementMeta);

    // If a username link changes to a non-user link, its decoration is removed.
    replacement.setAttribute("href", "https://example.com/not-a-user");
    await tick(25);
    assert.equal(comhead.querySelectorAll(".hnut-meta").length, 0);
    assert.equal(document.querySelectorAll(".hnut-meta").length, h.allAnchors().length);
  } finally {
    await h.close();
  }
});

test("tags are inserted as text, never as HTML", async () => {
  const h = await createHarness({
    state: {
      version: 1,
      manual: {
        fassssst: {
          tags: ['<img src=x onerror="window.__pwned=1">', "<b>bold</b>"],
          updatedAt: 1,
        },
      },
      lists: [
        {
          id: "lst_x",
          name: "XSS list",
          url: "https://lists.example/x.json",
          intervalMinutes: 1440,
          users: { fassssst: ["<script>window.__pwned=2</script>"] },
          nextRefreshAt: Date.now() + 100000,
        },
      ],
    },
  });
  try {
    const anchor = h.document.querySelector('[id="51008044"] .comhead > a');
    const meta = h.metaFor(anchor);
    assert.deepEqual(tagTexts(meta), [
      '<img src=x onerror="window.__pwned=1">',
      "<b>bold</b>",
      "<script>window.__pwned=2</script>",
    ]);
    assert.equal(meta.querySelector("img"), null);
    assert.equal(meta.querySelector("b"), null);
    assert.equal(meta.querySelector("script"), null);
    assert.equal(h.window.__pwned, undefined);

    const editor = await openEditorFor(h, anchor);
    assert.deepEqual(chipList(editor).map((n) => n.querySelector(".hnut-chip-text").textContent), [
      '<img src=x onerror="window.__pwned=1">',
      "<b>bold</b>",
    ]);
    assert.equal(editor.querySelector("img"), null);
    assert.equal(editor.querySelector("script"), null);
    assert.deepEqual(remoteChipTexts(editor), ["<script>window.__pwned=2</script>"]);
    assert.equal(editor.querySelector("script"), null);
    assert.equal(h.window.__pwned, undefined);
  } finally {
    await h.close();
  }
});
