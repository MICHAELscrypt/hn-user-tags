/*
 * HN User Tags settings page: export manual tags, add/refresh/remove URL
 * lists, change refresh intervals, and export any list as JSON.
 */
(function () {
  "use strict";

  const H = globalThis.HNUT;
  if (!H) return;

  const byId = (id) => document.getElementById(id);
  const els = {
    pageError: byId("page-error"),
    exportManual: byId("export-manual"),
    manualSummary: byId("manual-summary"),
    form: byId("add-list-form"),
    name: byId("list-name"),
    url: byId("list-url"),
    interval: byId("list-interval"),
    addButton: byId("add-list-btn"),
    addError: byId("add-list-error"),
    lists: byId("lists"),
    toast: byId("toast"),
  };

  let state = H.emptyState();
  const busy = new Map();
  let addBusy = false;
  let toastTimer = null;

  // ---------------------------------------------------------------------------
  // Small DOM and messaging helpers

  function el(tagName, className, text) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function plural(count, singular, pluralForm) {
    return count === 1 ? singular : pluralForm || singular + "s";
  }

  function sendRaw(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            reject(new Error(lastError.message || "Could not reach the extension service worker."));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async function rpc(message) {
    const response = await sendRaw(message);
    if (!response || !response.ok) {
      const error = new Error(
        response && response.error ? response.error : "The extension did not respond."
      );
      if (response && response.state) error.state = response.state;
      throw error;
    }
    return response;
  }

  function friendlyError(error) {
    const message = H.errorMessage(error);
    if (/context invalidated|message port closed|receiving end does not exist/i.test(message)) {
      return "The extension was reloaded. Reload this page and try again.";
    }
    return message;
  }

  async function recoverState(error) {
    if (error && error.state) {
      state = H.sanitizeState(error.state);
      return;
    }
    try {
      const response = await sendRaw({ type: "HNUT_GET_STATE" });
      if (response && response.ok) state = H.sanitizeState(response.state);
    } catch (_error) {
      // Keep the last known state when even a state refresh fails.
    }
  }

  function showToast(message, isError, duration) {
    if (toastTimer !== null) clearTimeout(toastTimer);
    els.toast.textContent = message;
    els.toast.classList.toggle("toast--error", Boolean(isError));
    els.toast.setAttribute("role", isError ? "alert" : "status");
    els.toast.hidden = false;
    toastTimer = setTimeout(
      () => {
        els.toast.hidden = true;
        toastTimer = null;
      },
      duration || (isError ? 6000 : 4200)
    );
  }

  function downloadJson(filename, jsonText) {
    const blob = new Blob([jsonText], { type: "application/json" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  // ---------------------------------------------------------------------------
  // Rendering

  function summaryItem(count, singular, pluralForm) {
    const span = el("span");
    span.append(el("strong", "", String(count)), document.createTextNode(" " + plural(count, singular, pluralForm)));
    return span;
  }

  function preview(users, limit, readOnly) {
    const list = el("div", "preview-list");
    const names = Object.keys(users);
    for (const username of names.slice(0, limit)) {
      const row = el("div", "preview-row");
      row.append(el("span", "preview-user", username));
      const tags = el("span", "preview-tags");
      for (const tag of users[username]) {
        const chip = el("span", "tag-chip" + (readOnly ? " tag-chip--readonly" : ""), tag);
        if (readOnly) chip.title = "Read-only tag";
        tags.append(chip);
      }
      row.append(tags);
      list.append(row);
    }
    if (names.length > limit) {
      list.append(
        el(
          "p",
          "preview-more",
          "…and " + (names.length - limit) + " more " + plural(names.length - limit, "user") + ". Export JSON for the full list."
        )
      );
    }
    return list;
  }

  function renderManualSummary() {
    const users = H.buildExport(H.manualUsers(state.manual)).users;
    const names = Object.keys(users);
    const tagCount = names.reduce((total, username) => total + users[username].length, 0);
    els.manualSummary.replaceChildren();

    if (!names.length) {
      els.manualSummary.append(
        el(
          "p",
          "empty",
          "No tags yet. Open Hacker News and click the + button next to any username to add your first tag."
        )
      );
      return;
    }

    const line = el("p", "summary-line");
    line.append(
      summaryItem(names.length, "user"),
      el("span", "summary-sep", "·"),
      summaryItem(tagCount, "tag")
    );

    const details = el("details", "preview");
    details.append(el("summary", "", "Preview your tags"));
    details.append(preview(users, 30, false));
    els.manualSummary.append(line, details);
  }

  function relativeText(prefix, timestamp, kind) {
    const relative = H.formatRelativeTime(timestamp);
    if (kind === "next") {
      return relative === "just now" ? "Next refresh due now" : "Next refresh " + relative;
    }
    return prefix + relative;
  }

  function timeNode(prefix, timestamp, kind) {
    const node = el("time", "meta-item");
    node.dateTime = new Date(timestamp).toISOString();
    node.dataset.relativeTs = String(timestamp);
    node.dataset.relativePrefix = prefix;
    node.dataset.relativeKind = kind;
    node.textContent = relativeText(prefix, timestamp, kind);
    return node;
  }

  function buildListCard(list) {
    const busyAction = busy.get(list.id) || null;
    const isBusy = Boolean(busyAction);
    const users = H.buildExport(list.users).users;
    const userCount = Object.keys(users).length;

    const card = el("article", "list-card");
    card.dataset.listId = list.id;

    const head = el("div", "list-head");
    const titleWrap = el("div", "list-title-wrap");
    titleWrap.append(el("h3", "list-title", list.name));
    const readOnly = el("span", "badge badge--readonly", "Read-only");
    readOnly.title = "Tags from this list are managed by its URL and cannot be edited here.";
    titleWrap.append(readOnly);

    const actions = el("div", "list-actions");
    const refreshButton = el(
      "button",
      "btn btn--primary btn--small",
      busyAction === "refresh" ? "Refreshing…" : "Refresh now"
    );
    refreshButton.type = "button";
    refreshButton.dataset.action = "refresh";
    refreshButton.disabled = isBusy;
    refreshButton.title = "Fetch this list now";

    const exportButton = el("button", "btn btn--secondary btn--small", "Export JSON");
    exportButton.type = "button";
    exportButton.dataset.action = "export";
    exportButton.title = "Download this list's tags as JSON";

    const removeButton = el("button", "btn btn--ghost btn--small", "Remove");
    removeButton.type = "button";
    removeButton.dataset.action = "remove";
    removeButton.disabled = isBusy;
    removeButton.title = "Remove this list from the extension";

    actions.append(refreshButton, exportButton, removeButton);
    head.append(titleWrap, actions);

    const urlLine = el("p", "list-url");
    const link = el("a", "", list.url);
    link.href = list.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = list.url;
    urlLine.append(link);

    const meta = el("div", "list-meta");
    const intervalField = el("label", "inline-field");
    intervalField.append(el("span", "inline-label", "Refresh"));
    const select = el("select", "select");
    select.dataset.listInterval = "";
    select.disabled = isBusy;
    select.setAttribute("aria-label", "Refresh interval for " + list.name);
    for (const option of H.INTERVAL_OPTIONS) {
      const node = document.createElement("option");
      node.value = String(option.minutes);
      node.textContent = option.label;
      node.selected = option.minutes === list.intervalMinutes;
      select.append(node);
    }
    intervalField.append(select);
    meta.append(intervalField, el("span", "dot", "·"));
    meta.append(summaryItem(userCount, "user"));
    meta.append(el("span", "dot", "·"));
    if (list.lastUpdatedAt) {
      meta.append(timeNode("Updated ", list.lastUpdatedAt, "updated"));
    } else {
      meta.append(el("span", "meta-item", "Never updated"));
    }
    if (Number.isFinite(list.nextRefreshAt)) {
      meta.append(el("span", "dot", "·"), timeNode("Next refresh ", list.nextRefreshAt, "next"));
    } else {
      meta.append(el("span", "dot", "·"), el("span", "meta-item", "Auto-refresh off"));
    }

    card.append(head, urlLine, meta);

    if (isBusy) {
      const labels = {
        refresh: "Refreshing…",
        interval: "Saving interval…",
        remove: "Removing list…",
      };
      const status = el("p", "list-status list-status--busy", labels[busyAction] || "Working…");
      status.setAttribute("role", "status");
      card.append(status);
    } else if (list.lastError) {
      const status = el("p", "list-status list-status--error");
      status.setAttribute("role", "status");
      status.append(el("strong", "", "Last refresh failed: "), document.createTextNode(list.lastError));
      if (userCount > 0) {
        status.append(el("span", "stale-note", " Showing the last good data."));
      }
      card.append(status);
    } else if (userCount === 0) {
      card.append(el("p", "list-empty", "No tagged users in this list yet."));
    }

    if (userCount > 0) {
      const details = el("details", "preview");
      details.append(el("summary", "", "Preview " + userCount + " " + plural(userCount, "user")));
      details.append(preview(users, 50, true));
      card.append(details);
    }

    return card;
  }

  function renderLists() {
    els.lists.replaceChildren();
    if (!state.lists.length) {
      els.lists.append(
        el(
          "p",
          "empty",
          "No URL lists yet. Add one above to merge read-only tags into Hacker News."
        )
      );
      return;
    }
    for (const list of state.lists) els.lists.append(buildListCard(list));
  }

  function renderAll() {
    renderManualSummary();
    renderLists();
  }

  function refreshRelativeTimes() {
    if (document.hidden) return;
    for (const node of els.lists.querySelectorAll("time[data-relative-ts]")) {
      const timestamp = Number(node.dataset.relativeTs);
      if (!Number.isFinite(timestamp)) continue;
      node.textContent = relativeText(
        node.dataset.relativePrefix || "",
        timestamp,
        node.dataset.relativeKind || ""
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Form state helpers

  function setAddBusy(isBusy) {
    addBusy = isBusy;
    els.addButton.disabled = isBusy;
    els.addButton.textContent = isBusy ? "Adding…" : "Add list";
    els.name.disabled = isBusy;
    els.url.disabled = isBusy;
    els.interval.disabled = isBusy;
  }

  function setAddError(message) {
    els.addError.textContent = message || "";
    els.addError.hidden = !message;
  }

  function clearAddError() {
    setAddError("");
  }

  function setBusy(id, action) {
    busy.set(id, action);
  }

  function clearBusy(id) {
    busy.delete(id);
  }

  // Requesting host access must happen during the user's click/submit gesture.
  // This is an async function, but chrome.permissions.request is invoked before
  // its first await, so callers should call it without awaiting anything first.
  async function requestHostAccess(url) {
    if (!chrome.permissions || typeof chrome.permissions.request !== "function") return;
    const pattern = H.hostPermissionPattern(url);
    let granted = false;
    try {
      granted = await chrome.permissions.request({ origins: [pattern] });
    } catch (error) {
      throw new Error("Chrome could not request access to this host: " + H.errorMessage(error));
    }
    if (!granted) {
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch (_error) {
        // Keep the URL as the label.
      }
      throw new Error("Access to " + host + " was not granted, so the request was cancelled.");
    }
  }

  // ---------------------------------------------------------------------------
  // Actions

  function handleExportManual() {
    try {
      downloadJson("hn-user-tags.json", H.exportJson(H.manualUsers(state.manual)));
      showToast("Exported your tags as JSON.");
    } catch (error) {
      showToast("Could not export: " + friendlyError(error), true);
    }
  }

  async function handleAddSubmit(event) {
    event.preventDefault();
    clearAddError();
    if (addBusy) return;

    let url;
    let name;
    let intervalMinutes;
    try {
      url = H.validateListUrl(els.url.value);
      name = H.normalizeListName(els.name.value, url);
      intervalMinutes = H.normalizeIntervalMinutes(Number(els.interval.value));
    } catch (error) {
      setAddError(H.errorMessage(error));
      if (!els.url.value.trim()) els.url.focus();
      return;
    }

    // Start the permission request immediately, before touching the DOM or
    // awaiting anything else, so it counts as part of the submit gesture.
    const accessPromise = requestHostAccess(url);
    addBusy = true;
    setAddBusy(true);
    let addedSuccessfully = false;

    try {
      await accessPromise;
      const response = await rpc({
        type: "HNUT_ADD_LIST",
        name,
        url,
        intervalMinutes,
      });
      state = H.sanitizeState(response.state);
      const added = state.lists.find((item) => item.id === response.listId);

      els.name.value = "";
      els.url.value = "";
      els.interval.value = String(H.DEFAULT_INTERVAL_MINUTES);
      renderAll();
      addedSuccessfully = true;

      if (added && added.lastError) {
        showToast(
          'Added "' + name + '", but the first refresh failed: ' + added.lastError,
          true,
          8000
        );
      } else {
        const count = added ? Object.keys(added.users).length : 0;
        showToast(
          'Added "' +
            name +
            '"' +
            (count ? " with " + count + " " + plural(count, "tagged user") : "") +
            "."
        );
      }
    } catch (error) {
      if (error && error.state) {
        state = H.sanitizeState(error.state);
        renderAll();
      }
      setAddError(friendlyError(error));
    } finally {
      setAddBusy(false);
      if (addedSuccessfully) els.url.focus();
    }
  }

  async function handleRefresh(id) {
    const list = state.lists.find((item) => item.id === id);
    if (!list || busy.has(id)) return;

    // Called synchronously inside the click handler, before any await.
    const accessPromise = requestHostAccess(list.url);
    setBusy(id, "refresh");
    renderLists();

    try {
      await accessPromise;
      const response = await rpc({ type: "HNUT_REFRESH_LIST", id });
      state = H.sanitizeState(response.state);
      clearBusy(id);
      renderLists();
      if (response.removed) {
        showToast('"' + list.name + '" is no longer in your lists.');
      } else {
        showToast('Refreshed "' + list.name + '".');
      }
    } catch (error) {
      clearBusy(id);
      await recoverState(error);
      renderAll();
      showToast(friendlyError(error), true, 7000);
    }
  }

  async function handleRemove(id) {
    const list = state.lists.find((item) => item.id === id);
    if (!list || busy.has(id)) return;
    const confirmed = window.confirm(
      'Remove "' +
        list.name +
        '"? This only removes it from this extension; the URL and its tags elsewhere are unchanged.'
    );
    if (!confirmed) return;

    setBusy(id, "remove");
    renderLists();
    try {
      const response = await rpc({ type: "HNUT_REMOVE_LIST", id });
      state = H.sanitizeState(response.state);
      clearBusy(id);
      renderLists();
      showToast('Removed "' + list.name + '".');
    } catch (error) {
      clearBusy(id);
      await recoverState(error);
      renderAll();
      showToast(friendlyError(error), true, 7000);
    }
  }

  async function handleIntervalChange(id, select) {
    const list = state.lists.find((item) => item.id === id);
    if (!list || busy.has(id)) return;
    const intervalMinutes = Number(select.value);
    if (!H.ALLOWED_INTERVALS.has(intervalMinutes) || intervalMinutes === list.intervalMinutes) {
      select.value = String(list.intervalMinutes);
      return;
    }

    setBusy(id, "interval");
    renderLists();
    try {
      const response = await rpc({
        type: "HNUT_SET_LIST_INTERVAL",
        id,
        intervalMinutes,
      });
      state = H.sanitizeState(response.state);
      clearBusy(id);
      renderLists();
      if (intervalMinutes === H.NEVER_INTERVAL_MINUTES) {
        showToast('"' + list.name + '" will not refresh automatically.');
      } else {
        const every = H.intervalLabel(intervalMinutes).replace(/^Every /, "every ");
        showToast('"' + list.name + '" will refresh ' + every + ".");
      }
    } catch (error) {
      clearBusy(id);
      await recoverState(error);
      renderAll();
      showToast(friendlyError(error), true, 7000);
    }
  }

  function handleExportList(id) {
    const list = state.lists.find((item) => item.id === id);
    if (!list) return;
    try {
      downloadJson(
        "hn-tags-" + H.slugify(list.name, "list") + ".json",
        H.exportJson(list.users)
      );
      showToast('Exported "' + list.name + '" as JSON.');
    } catch (error) {
      showToast("Could not export: " + friendlyError(error), true);
    }
  }

  // ---------------------------------------------------------------------------
  // Wiring

  for (const option of H.INTERVAL_OPTIONS) {
    const node = document.createElement("option");
    node.value = String(option.minutes);
    node.textContent = option.label;
    if (option.minutes === H.DEFAULT_INTERVAL_MINUTES) node.selected = true;
    els.interval.append(node);
  }
  els.interval.value = String(H.DEFAULT_INTERVAL_MINUTES);

  els.form.addEventListener("submit", handleAddSubmit);
  els.url.addEventListener("input", clearAddError);
  els.name.addEventListener("input", clearAddError);
  els.exportManual.addEventListener("click", handleExportManual);

  els.lists.addEventListener("click", (event) => {
    const button = event.target.closest ? event.target.closest("button[data-action]") : null;
    if (!button || button.disabled) return;
    const card = button.closest(".list-card");
    const id = card && card.dataset.listId;
    if (!id) return;
    switch (button.dataset.action) {
      case "refresh":
        handleRefresh(id);
        break;
      case "export":
        handleExportList(id);
        break;
      case "remove":
        handleRemove(id);
        break;
      default:
        break;
    }
  });

  els.lists.addEventListener("change", (event) => {
    const select = event.target;
    if (!select || !select.matches || !select.matches("select[data-list-interval]")) return;
    const card = select.closest(".list-card");
    const id = card && card.dataset.listId;
    if (id) handleIntervalChange(id, select);
  });

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !H.hasOwn(changes, H.STORAGE_KEY)) return;
      state = H.sanitizeState(changes[H.STORAGE_KEY].newValue);
      renderAll();
    });
  } catch (_error) {
    // The initial GET_STATE request and action responses still keep the page current.
  }

  renderAll();

  sendRaw({ type: "HNUT_GET_STATE" })
    .then((response) => {
      if (!response || !response.ok) {
        throw new Error(response && response.error ? response.error : "Could not load settings.");
      }
      state = H.sanitizeState(response.state);
      els.pageError.hidden = true;
      renderAll();
    })
    .catch((error) => {
      els.pageError.textContent = "Could not load your tags: " + friendlyError(error);
      els.pageError.hidden = false;
    });

  const relativeTimer = setInterval(refreshRelativeTimes, 30000);
  window.addEventListener(
    "pagehide",
    () => {
      clearInterval(relativeTimer);
    },
    { once: true }
  );
})();
