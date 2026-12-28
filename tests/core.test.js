"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../lib/core.js");

test("parseUserHref extracts only HN user links", () => {
  assert.equal(H.parseUserHref("user?id=pg"), "pg");
  assert.equal(H.parseUserHref("/user?id=dang"), "dang");
  assert.equal(H.parseUserHref("https://news.ycombinator.com/user?id=pg&foo=1"), "pg");
  assert.equal(H.parseUserHref("http://news.ycombinator.com/user?id=some_user-2"), "some_user-2");
  assert.equal(H.parseUserHref("user?id=pg#comments"), "pg");
  assert.equal(H.parseUserHref("item?id=pg"), null);
  assert.equal(H.parseUserHref("user?id="), null);
  assert.equal(H.parseUserHref("user?id=has%20space"), null);
  assert.equal(H.parseUserHref("javascript:alert(1)//user?id=pg"), null);
  assert.equal(H.parseUserHref("https://evil.example/user?id=pg"), null);
  assert.equal(H.parseUserHref("https://news.ycombinator.com/user"), null);
  assert.equal(H.parseUserHref(""), null);
  assert.equal(H.parseUserHref(null), null);
});

test("tag input helpers normalize whitespace and split commas", () => {
  assert.equal(H.normalizeTag("  Y   Combinator \n"), "Y Combinator");
  assert.equal(H.normalizeTag("a\u0000b\u001fc"), "a b c");
  assert.equal(H.normalizeTag("   "), "");
  assert.equal(H.normalizeTag(42), "");
  assert.deepEqual(H.splitTagInput(" Google, YC ,, works   on Linux "), [
    "Google",
    "YC",
    "works on Linux",
  ]);
  assert.deepEqual(H.splitTagInput(" , "), []);
});

test("cleanTagList validates, deduplicates, and enforces limits", () => {
  assert.deepEqual(H.cleanTagList(["Google", " google ", "YC", ""]), ["Google", "YC"]);
  assert.deepEqual(H.cleanTagList("Google"), ["Google"]);
  assert.deepEqual(H.normalizeManualTags([]), []);
  assert.throws(() => H.cleanTagList([1]), /must be a string/);
  assert.throws(() => H.cleanTagList("x".repeat(61)), /longer than 60/);
  assert.throws(() => H.cleanTagList(Array.from({ length: 31 }, (_, i) => "tag" + i)), /at most 30/);
  assert.throws(() => H.cleanTagList(null), /array of strings/);
  assert.throws(() => H.normalizeManualTags("Google"), /array of strings/);
  // Duplicates do not count toward the limit.
  const exactlyThirty = Array.from({ length: 30 }, (_, i) => "tag" + i);
  assert.equal(H.cleanTagList(exactlyThirty.concat("TAG0")).length, 30);
});

test("validateListUrl and hostPermissionPattern", () => {
  assert.equal(H.validateListUrl("https://example.com/list.json#frag"), "https://example.com/list.json");
  assert.equal(H.validateListUrl(" https://example.com "), "https://example.com/");
  assert.equal(H.validateListUrl("http://localhost:8000/tags.json"), "http://localhost:8000/tags.json");
  assert.throws(() => H.validateListUrl(""), /Enter a list URL/);
  assert.throws(() => H.validateListUrl("example.com/list.json"), /valid URL/);
  assert.throws(() => H.validateListUrl("ftp://example.com/list.json"), /Only http/);
  assert.throws(() => H.validateListUrl("file:///tmp/list.json"), /Only http/);
  assert.throws(() => H.validateListUrl("https://user:pass@example.com/list.json"), /username or password/);
  assert.equal(
    H.hostPermissionPattern("https://example.com:8443/path/list.json"),
    "https://example.com/*"
  );
  assert.equal(H.hostPermissionPattern("http://localhost:8000/x"), "http://localhost/*");
});

test("list names are suggested from URLs and validated", () => {
  assert.equal(H.suggestListName("https://example.com/lists/yc-founders.json"), "yc founders");
  assert.equal(H.suggestListName("https://raw.githubusercontent.com/u/r/main/list_2026.JSON"), "list 2026");
  assert.equal(H.suggestListName("https://www.example.com/"), "example.com");
  assert.equal(H.suggestListName("https://example.com/lists/"), "lists");
  assert.equal(H.normalizeListName("  My   List  ", "https://example.com/x.json"), "My List");
  assert.equal(H.normalizeListName("", "https://example.com/x.json"), "x");
  assert.throws(() => H.normalizeListName("x".repeat(81), "https://example.com/x.json"), /80 characters/);
  assert.equal(H.normalizeIntervalMinutes(1440), 1440);
  assert.equal(H.normalizeIntervalMinutes(0), 0);
  assert.throws(() => H.normalizeIntervalMinutes(5), /valid refresh interval/);
  assert.equal(H.intervalLabel(1440), "Every 24 hours");
  assert.equal(H.intervalLabel(0), "Never");
  assert.equal(H.INTERVAL_OPTIONS[H.INTERVAL_OPTIONS.length - 1].minutes, 0);
  assert.equal(H.INTERVAL_OPTIONS[H.INTERVAL_OPTIONS.length - 1].label, "Never");
  assert.equal(H.computeNextRefreshAt(0, 1000), null);
  assert.equal(H.computeNextRefreshAt(60, 1000), 1000 + 60 * 60 * 1000);
  assert.equal(H.isListDue({ nextRefreshAt: null }, 1000), false);
  assert.equal(H.isListDue({ nextRefreshAt: 999 }, 1000), true);
  assert.equal(H.isListDue({ nextRefreshAt: 1001 }, 1000), false);
  assert.equal(H.slugify("YC Founders / 2026!"), "yc-founders-2026");
  assert.equal(H.slugify("!!!"), "list");
});

test("parseListJson accepts the canonical format and common variants", () => {
  const canonical = H.parseListJson(
    '\uFEFF{"version":1,"users":{"pg":["Y Combinator","Founder"],"dang":["Moderator"]}}'
  );
  assert.deepEqual(canonical, { pg: ["Y Combinator", "Founder"], dang: ["Moderator"] });

  const usersArray = H.parseListJson({
    users: [
      { username: "pg", tags: ["YC", "yc", "Founder"] },
      { user: "dang", tags: "Moderator" },
    ],
  });
  assert.deepEqual(usersArray, { pg: ["YC", "Founder"], dang: ["Moderator"] });

  const topArray = H.parseListJson('[{"username":"pg","tags":["YC"]}]');
  assert.deepEqual(topArray, { pg: ["YC"] });

  const plain = H.parseListJson('{"version":1,"pg":["YC","Founder"],"dang":"Moderator"}');
  assert.deepEqual(plain, { pg: ["YC", "Founder"], dang: ["Moderator"] });

  const single = H.parseListJson({ username: "pg", tags: ["YC"] });
  assert.deepEqual(single, { pg: ["YC"] });

  const merged = H.parseListJson([
    { username: "pg", tags: ["YC"] },
    { username: "pg", tags: ["YC", "Founder"] },
  ]);
  assert.deepEqual(merged, { pg: ["YC", "Founder"] });

  assert.deepEqual(H.parseListJson({ users: {} }), {});
  assert.deepEqual(H.parseListJson({ users: { pg: ["", "  "] } }), {});
});

test("parseListJson rejects malformed lists with useful messages", () => {
  assert.throws(() => H.parseListJson("{not json"), /not valid JSON/);
  assert.throws(() => H.parseListJson("[]"), /No users found/);
  assert.throws(() => H.parseListJson("{}"), /No users found/);
  assert.throws(() => H.parseListJson("42"), /JSON object or array/);
  assert.throws(() => H.parseListJson({ users: null }), /"users" must be/);
  assert.throws(() => H.parseListJson({ users: "pg" }), /"users" must be/);
  assert.throws(() => H.parseListJson([null]), /entry #1 must be an object/);
  assert.throws(() => H.parseListJson([{ tags: ["x"] }]), /needs a valid "username"/);
  assert.throws(() => H.parseListJson([{ username: "bad name", tags: ["x"] }]), /needs a valid "username"/);
  assert.throws(() => H.parseListJson([{ username: "pg" }]), /missing "tags"/);
  assert.throws(() => H.parseListJson([{ username: "pg", tags: [42] }]), /User "pg": Tag #1 must be a string/);
  assert.throws(() => H.parseListJson([{ username: "pg", tags: ["x".repeat(61)] }]), /longer than 60/);
  assert.throws(
    () => H.parseListJson([{ username: "pg", tags: Array.from({ length: 31 }, (_, i) => "t" + i) }]),
    /at most 30/
  );
});

test("parseListJson treats __proto__ and constructor as ordinary usernames", () => {
  const users = H.parseListJson('{"users":{"__proto__":["Hacked"],"constructor":["Ctor"],"pg":["YC"]}}');
  assert.equal(Object.getPrototypeOf(users), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal(H.hasOwn(users, "__proto__"), true);
  assert.equal(H.hasOwn(users, "constructor"), true);
  assert.deepEqual(users.pg, ["YC"]);
  assert.deepEqual(Object.getOwnPropertyDescriptor(users, "__proto__").value, ["Hacked"]);
  assert.deepEqual(users.constructor, ["Ctor"]);
  // JSON serialization still includes the key as data.
  assert.match(JSON.stringify(H.buildExport(users)), /"__proto__":\["Hacked"\]/);
});

test("sanitizeState repairs shape, drops bad entries, and keeps valid data", () => {
  const now = Date.now();
  const raw = {
    manual: {
      pg: { tags: ["YC", "yc", "x".repeat(61), 9], updatedAt: 123 },
      "bad name": { tags: ["Nope"] },
      empty: { tags: [] },
      dang: ["Moderator"],
    },
    lists: [
      {
        id: "lst_ok",
        name: "  My   List ",
        url: "https://example.com/list.json#x",
        intervalMinutes: 60,
        users: { pg: ["YC", 4, "x".repeat(61)], "bad name": ["No"], dang: [] },
        lastUpdatedAt: 1000,
        lastAttemptAt: 2000,
        nextRefreshAt: 5000,
        lastError: "x".repeat(700),
        etag: "abc",
        lastModified: "Wed, 21 Oct 2026 07:28:00 GMT",
        createdAt: 500,
      },
      { id: "lst_ok", name: "Duplicate id", url: "https://example.com/other.json" },
      { id: "bad id", url: "https://example.com/x.json" },
      { id: "lst_bad_url", url: "ftp://example.com/x.json" },
      {
        id: "lst_fallback",
        url: "https://example.com/fallback",
        intervalMinutes: 7,
        users: [],
      },
      "nope",
    ],
  };
  const state = H.sanitizeState(raw);
  assert.equal(state.version, 1);
  assert.deepEqual(state.manual, {
    pg: { tags: ["YC"], updatedAt: 123 },
    dang: { tags: ["Moderator"], updatedAt: state.manual.dang.updatedAt },
  });
  assert.ok(state.manual.dang.updatedAt >= now);
  assert.equal(state.lists.length, 2);

  const [first, second] = state.lists;
  assert.equal(first.id, "lst_ok");
  assert.equal(first.name, "My List");
  assert.equal(first.url, "https://example.com/list.json");
  assert.equal(first.intervalMinutes, 60);
  assert.deepEqual(first.users, { pg: ["YC"] });
  assert.equal(first.lastError.length, 500);
  assert.equal(first.lastUpdatedAt, 1000);
  assert.equal(first.lastAttemptAt, 2000);
  assert.equal(first.nextRefreshAt, 5000);
  assert.equal(first.createdAt, 500);

  assert.equal(second.id, "lst_fallback");
  assert.equal(second.name, "fallback");
  assert.equal(second.intervalMinutes, H.DEFAULT_INTERVAL_MINUTES);
  assert.deepEqual(second.users, {});
  assert.ok(second.nextRefreshAt >= now + H.intervalMs(H.DEFAULT_INTERVAL_MINUTES));

  const never = H.sanitizeList({
    id: "lst_never",
    name: "Never",
    url: "https://example.com/never.json",
    intervalMinutes: 0,
    nextRefreshAt: now + 999999,
    lastAttemptAt: now,
  });
  assert.equal(never.intervalMinutes, 0);
  assert.equal(never.nextRefreshAt, null);

  assert.deepEqual(H.sanitizeState(null), H.emptyState());
  assert.deepEqual(H.sanitizeState({ manual: "no", lists: "no" }), H.emptyState());
  assert.deepEqual(H.sanitizeState({ manual: { pg: { tags: [] } } }), H.emptyState());
});

test("sanitizeState keeps manual tags under special usernames safely", () => {
  const raw = JSON.parse('{"manual":{"__proto__":{"tags":["Hacked"]}}}');
  const state = H.sanitizeState(raw);
  assert.equal(H.hasOwn(state.manual, "__proto__"), true);
  assert.equal(({}).tags, undefined);
  assert.deepEqual(H.getManualTags(state, "__proto__"), ["Hacked"]);
  assert.deepEqual(H.getUserTags(state, "__proto__"), [
    { text: "Hacked", manual: true, lists: [] },
  ]);
});

test("getUserTags merges sources in priority order and deduplicates by case", () => {
  const state = {
    manual: {
      pg: { tags: ["Google", "Y Combinator"], updatedAt: 1 },
    },
    lists: [
      {
        id: "a",
        name: "VCs",
        users: { pg: ["google", "Startup"], dang: ["Moderator"] },
      },
      {
        id: "b",
        name: "Founders",
        users: { pg: ["GOOGLE", "Linux"] },
      },
    ],
  };
  assert.deepEqual(H.getUserTags(state, "pg"), [
    { text: "Google", manual: true, lists: ["VCs", "Founders"] },
    { text: "Y Combinator", manual: true, lists: [] },
    { text: "Startup", manual: false, lists: ["VCs"] },
    { text: "Linux", manual: false, lists: ["Founders"] },
  ]);
  assert.deepEqual(H.getRemoteTags(state, "pg"), [
    { text: "Google", manual: true, lists: ["VCs", "Founders"] },
    { text: "Startup", manual: false, lists: ["VCs"] },
    { text: "Linux", manual: false, lists: ["Founders"] },
  ]);
  assert.deepEqual(H.getUserTags(state, "nobody"), []);
  assert.deepEqual(H.getManualTags(state, "dang"), []);
  assert.deepEqual(H.getRemoteTags(state, "dang"), [
    { text: "Moderator", manual: false, lists: ["VCs"] },
  ]);
});

test("buildExport sorts usernames and round-trips through parseListJson", () => {
  const users = {
    zed: ["Zed tag"],
    pg: ["Y Combinator", "Founder"],
    Dang: ["Moderator"],
    Empty: [],
    "bad name": ["nope"],
  };
  const exported = H.buildExport(users);
  assert.deepEqual(Object.keys(exported.users), ["Dang", "pg", "zed"]);
  assert.equal(exported.version, 1);
  assert.deepEqual(H.parseListJson(H.exportJson(users)), exported.users);

  const text = H.exportJson(H.manualUsers({ pg: { tags: ["YC"], updatedAt: 1 } }));
  assert.equal(text, '{\n  "version": 1,\n  "users": {\n    "pg": [\n      "YC"\n    ]\n  }\n}\n');
});

test("formatRelativeTime describes past and future timestamps", () => {
  const now = 1_800_000_000_000;
  assert.equal(H.formatRelativeTime(now - 1000, now), "just now");
  assert.equal(H.formatRelativeTime(now + 1000, now), "just now");
  assert.equal(H.formatRelativeTime(now - 60_000, now), "1 minute ago");
  assert.equal(H.formatRelativeTime(now + 5 * 60_000, now), "in 5 minutes");
  assert.equal(H.formatRelativeTime(now - 2 * 3600_000, now), "2 hours ago");
  assert.equal(H.formatRelativeTime(now + 23 * 3600_000, now), "in 23 hours");
  assert.equal(H.formatRelativeTime(now - 3 * 86400_000, now), "3 days ago");
  assert.equal(H.formatRelativeTime(now + 7 * 86400_000, now), "in 7 days");
});
