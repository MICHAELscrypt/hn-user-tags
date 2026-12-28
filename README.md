# HN User Tags

A Chrome Manifest V3 extension that adds small, private, editable tags next to
every Hacker News username, marks the original poster in a thread, and merges
in read-only tag lists fetched from URLs on a schedule.

No build step is required: load the folder directly as an unpacked extension.

## Acknowledgement

Thanks to [sirobg](https://news.ycombinator.com/user?id=sirobg) for building [MeetHN](https://meet.hn). The `meethn.json` list with city and country tags is created from their data.

Thanks to this blog post by Jessime I added well-known users with more than 10k karma [jessimekirk.com/blog/hn_users_links](https://jessimekirk.com/blog/hn_users_links/). They are [LifeIsBio](https://news.ycombinator.com/user?id=LifeIsBio) on HN.

Thanks to DeepSeek for creating DeepSeek V4.1 Flash 1214 as a open weight model and for publishing [DeepInfer](https://github.com/deepseek-ai/deepinfer).

## Features

- **Inline tags on every HN username link.** A small `+` button appears after
  each username. Click it to add or edit tags for that user (for example
  `Google`). Tags and the `+` button are inserted directly next to the name in
  a compact, minimal style.
- **Private manual tags.** Your tags are saved in `chrome.storage.local` and
  never leave the browser unless you export them.
- **Starter tags on first install.** The tags in `lists/default.json` are added
  as ordinary manual tags the first time the extension is installed, so you can
  edit or delete them like any tags you added yourself.
- **Read-only tags from URLs.** Add one or more JSON list URLs in settings. The
  tags they contain appear next to usernames, marked read-only in the editor,
  and are merged with your own tags (your tags come first). A tag that appears
  in both places is shown once. Bundled copies of `lists/meethn.json` and
  `lists/10k-karma.json` are added on first install as the **MeetHN** and
  **10k Karma** lists, pointing at their GitHub URLs, with refresh set to
  **Never**.
- **Automatic refresh.** Lists refresh on the interval you choose (24 hours by
  default: 15 minutes, 1 hour, 6 hours, 12 hours, 24 hours, 3 days, 7 days, or
  **Never**). A **Refresh now** button fetches a list immediately.
- **Resilient fetching.** Conditional requests (`ETag` / `If-None-Match` and
  `Last-Modified` / `If-Modified-Since`) avoid re-downloading unchanged lists.
  Requests time out after 15 seconds. If a refresh fails, the last good tags
  stay visible and the error is shown on the list's card; the next attempt is
  scheduled for the normal interval.
- **Temporary OP label.** Within a story thread, links to the story author get
  an `OP` badge. It is computed from the page each time it renders and is
  never written to storage. Single-comment permalink pages do not get an OP
  badge.
- **JSON export in settings.** Export all of your manual tags, or any single
  URL list, as canonical JSON from the settings page. An exported file can be
  hosted directly and used as a URL list.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this folder (the one containing
   `manifest.json`).
4. On first install, the settings page opens automatically. Click the
   extension's toolbar button at any time to reopen it.

The starter manual tags (from `lists/default.json`) and the bundled **MeetHN**
and **10k Karma** URL lists (from `lists/meethn.json` and
`lists/10k-karma.json`, set to refresh **Never**) are written once on install.
They behave like anything else you created: edit or clear the manual tags on
Hacker News, or refresh, change the interval of, or remove a list in settings.
Extension updates do not restore them after you remove them.

Open <https://news.ycombinator.com/> and reload any HN page that was already
open.

## Using it

### Tag a username

1. Click the small `+` next to a username on Hacker News. (A username that
   already has tags still has a `+` button after its tags.)
2. Type a tag and press **Enter** or type a comma to turn it into a chip.
   Commas split several tags at once. Click `×` on a chip to remove it.
3. Click **Save**. **Cancel**, `×`, `Escape`, or clicking outside discards
   unsaved edits. **Clear mine** empties your draft; click **Save** to remove
   your manual tags for that user (URL-list tags for the user are unaffected).
4. Tags supplied by URL lists are listed in a separate read-only section of the
   editor and cannot be edited or removed from a page.

Tag rules: up to 30 tags per user, at most 60 characters per tag. Tags are
trimmed, whitespace is collapsed, and duplicates are ignored
case-insensitively. Tags are always inserted as plain text, never HTML.

### URL lists in settings

Each list has an optional name, a URL, and a refresh interval. Without a name,
a name is suggested from the URL's last path segment. The card for each list
shows its URL, current interval, user count, last update time, next refresh
time, a preview of its tags, and any refresh error.

- **Refresh now** requests host access if needed, then fetches the list
  immediately.
- **Export JSON** downloads that list's tags (only the list's own tags, in
  canonical format).
- **Remove** deletes the list and its tags from the extension after a
  confirmation prompt.
- Changing the interval select saves the new interval and schedules the next
  refresh from now, without fetching immediately. Choosing **Never** turns off
  automatic refreshes (no alarm is scheduled); **Refresh now** still works.

**My tags** has an **Export JSON** button that downloads your manual tags as
`hn-user-tags.json`.

## List JSON format

The canonical format (also what every export produces) is:

```json
{
  "version": 1,
  "users": {
    "pg": ["Y Combinator", "Founder"],
    "dang": ["Moderator"]
  }
}
```

- `users` maps an HN username to an array of tag strings.
- The same limits apply as for manual tags: at most 30 tags per user, at most
  60 characters per tag. Duplicate tags (ignoring case) are merged. Blank tags
  are ignored.
- `version` is optional in hand-written files; exports always include
  `"version": 1`.
- Empty arrays are allowed and simply contribute no tags.
- A file may instead use `"users"` as an array of
  `{ "username": "pg", "tags": ["Y Combinator"] }` objects (`"user"` is
  accepted in place of `"username"`), or be a top-level array of those
  objects, or a plain `{ "pg": ["Y Combinator"] }` mapping.
- Invalid JSON, a missing `users` collection, a malformed username, or a tag
  that is not a string causes the refresh to fail with a clear message on the
  list card.

See [`examples/sample-list.json`](examples/sample-list.json).

### Serving a list

The URL must be `http://` or `https://` (URLs with embedded credentials are
rejected, and only the origin's hostname is requested for permission). It can
be static hosting, a gist/raw file, or any endpoint that returns JSON. Because
the fetch runs from the extension with host permission, the server does not
need to send CORS headers. The request is a `GET` with `credentials: "omit"`
and no cache (`no-store`), plus conditional headers when the list was fetched
before.

## OP detection

The requested selector is tried first:

```
#bigbox > td > table.fatitem > tbody > tr:nth-child(2) > td.subtext > span > a:nth-child(2)
```

If it does not match (HN's markup has changed over time), the fallback is only
used on story threads, identified by a submission row inside
`#bigbox table.fatitem` (`tr.athing.submission`). It takes the first HN user
link inside that table's `td.subtext` header. In both cases, every link to that
username on the page (the story header link and that user's comments) gets the
`OP` badge. Links in the top navigation bar are not marked as OP, and a
permalink page for a single comment has no submission row and therefore no OP
badge.

## Permissions and privacy

- `storage` — save your tags and list settings in `chrome.storage.local`.
- `alarms` — schedule the next list refresh.
- Optional host permissions `https://*/*` and `http://*/*` — no website access
  is granted at install. When you add or refresh a list, Chrome asks for access
  to that list's origin only (`https://host/*` or `http://host/*`). If you deny
  access, nothing is fetched and the list card explains how to grant it by
  pressing **Refresh now**.
- The content script runs only on `news.ycombinator.com` pages. It communicates
  with the extension's background service worker through internal messages.

State is stored under the single key `hnutState`:

```json
{
  "version": 1,
  "manual": {
    "pg": { "tags": ["Y Combinator", "Founder"], "updatedAt": 1797960000000 }
  },
  "lists": [
    {
      "id": "lst_…",
      "name": "VCs",
      "url": "https://example.com/vcs.json",
      "intervalMinutes": 1440,
      "users": { "pg": ["Y Combinator"] },
      "etag": "\"abc\"",
      "lastModified": null,
      "lastUpdatedAt": 1797960000000,
      "lastAttemptAt": 1797960000000,
      "nextRefreshAt": 1798046400000,
      "lastError": null,
      "createdAt": 1797950000000
    }
  ]
}
```

The background service worker is the only writer of this state; all changes
are serialized through one queue. OP labels are never included.

## Refresh behaviour

- Adding a list fetches it immediately; if that first fetch fails, the list is
  still added and its card shows the error.
- The service worker keeps a single one-shot `chrome.alarms` alarm set for the
  earliest `nextRefreshAt` across lists. When it fires, every due list is
  refreshed (with in-flight requests deduplicated) and the alarm is re-armed.
- Because MV3 service workers can stop, the worker also checks for due lists
  whenever it starts: on browser startup, extension install/update, and when
  woken to handle messages/alarms. If Chrome was closed when a refresh was due,
  it happens on the next worker start.
- A `304 Not Modified` response counts as a successful refresh: existing tags
  are kept, `lastUpdatedAt` advances, and any previous error is cleared.
- A failed refresh keeps the previous `users` and `lastUpdatedAt`, stores a
  trimmed `lastError`, and schedules the next attempt one interval later.
- Lists with the **Never** interval have `intervalMinutes: 0` and
  `nextRefreshAt: null`. They are skipped by alarms, startup checks, and
  `dueOnly` refreshes; only **Refresh now** fetches them.
- The one-time install seeding is recorded under the separate storage key
  `hnutInstallSeeded`. If it is present, install defaults are never applied
  again, so updating the extension cannot bring back tags or lists the user
  removed.

## Development and tests

Runtime files have no dependencies. Tests use Node's built-in test runner and
`jsdom`.

```sh
npm install
npm test
```

The test suite covers:

- `tests/core.test.js` — JSON parsing/validation, tag merging, URL and state
  sanitization, prototype-pollution safety, export round-trips.
- `tests/background.test.js` — service worker messaging, state persistence,
  conditional fetches, timeouts/errors, alarms, in-flight deduplication, and
  removal during a fetch.
- `tests/content.test.js` — inline decoration on HN-like markup, OP marking,
  the supplied selector and header fallback, the tag editor, read-only remote
  tags, dynamic comments, and text-only tag rendering.
- `tests/options.test.js` — settings rendering, exports, add/validation flow,
  host permission requests, refresh/interval/remove actions, and error states.

File overview:

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest (storage, alarms, optional host permissions, service worker, content script, options page). |
| `lib/core.js` | Shared constants and pure helpers (validation, JSON list parser, merge, export, state sanitization). |
| `background.js` | Service worker: message API, state queue, list fetching, alarms. |
| `content.js`, `content.css` | Page decoration, OP badge, inline editor and its styles. |
| `options.html`, `options.css`, `options.js` | Settings page. |
| `tests/`, `package.json`, `package-lock.json` | Automated tests and dev tooling. |
| `lists/default.json` | Starter manual tags seeded once on install. |
| `lists/meethn.json` | Bundled copy of the MeetHN URL list, seeded once on install. |
| `lists/10k-karma.json` | Bundled copy of the 10k Karma URL list, seeded once on install. |
| `examples/sample-list.json` | Example canonical list file. |
| `icons/` | Extension icons (16, 32, 48, and 128 px) and source artwork. |

## Limitations

- Hacker News can change its page markup; OP detection and username link
  matching rely on the current link format (`user?id=…`) and a fallback header
  lookup.
- Alarms are best-effort: Chrome may delay them (for example while the browser
  is closed or throttled), and refreshes happen when the service worker runs.
- List URLs must be directly fetchable by the browser; redirects are followed,
  but logins, client certificates, or custom headers are not supported.
- Data lives in this browser profile only. Use **Export JSON** to move or back
  up tags; there is no cloud sync.
