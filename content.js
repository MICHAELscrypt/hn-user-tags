/*
 * HN User Tags content script. Decorates every HN username link with its tags
 * and a small "+" button, opens an inline editor, and marks the original poster
 * inside story threads.
 */
(function () {
  "use strict";

  const H = globalThis.HNUT;
  if (!H || !document.documentElement) return;

  const OP_SELECTOR =
    "#bigbox > td > table.fatitem > tbody > tr:nth-child(2) > td.subtext > span > a:nth-child(2)";
  const USER_LINK_SELECTOR = 'a[href*="user?id="]';

  const state = {
    current: H.emptyState(),
    ready: false,
    opUsername: null,
  };

  const metaByAnchor = new WeakMap();
  let editor = null;
  let renderTimer = null;
  let observer = null;

  // ---------------------------------------------------------------------------
  // Rendering tags next to usernames

  function scheduleRender() {
    if (renderTimer !== null) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      render();
    }, 0);
  }

  function sourceTitle(tag) {
    if (tag.manual && tag.lists.length) {
      return "Your tag (also in lists: " + tag.lists.join(", ") + ")";
    }
    if (tag.manual) return "Your tag";
    const names = tag.lists.join(", ");
    return "Read-only tag from " + (tag.lists.length === 1 ? "list: " : "lists: ") + names;
  }

  function buildMeta(username, tags, isOp, isOpen, signature) {
    const meta = document.createElement("span");
    meta.className = "hnut-meta";
    meta.dataset.hnutUser = username;
    meta.dataset.hnutSignature = signature;

    if (isOp) {
      const op = document.createElement("span");
      op.className = "hnut-op";
      op.textContent = "OP";
      op.title = "Original poster in this thread (shown only in threads)";
      meta.append(op);
    }

    for (const tag of tags) {
      const chip = document.createElement("span");
      chip.className = "hnut-tag " + (tag.manual ? "hnut-tag--manual" : "hnut-tag--list");
      chip.textContent = tag.text;
      chip.title = sourceTitle(tag);
      meta.append(chip);
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "hnut-add";
    button.textContent = "+";
    button.title = "Add or edit tags for " + username;
    button.setAttribute("aria-label", "Add or edit tags for " + username);
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", isOpen ? "true" : "false");
    button.dataset.hnutUser = username;
    meta.append(button);

    return meta;
  }

  function findOpUsername() {
    // The selector supplied for OP links. Current HN wraps the subtext in a
    // .subline span, so if it does not match, fall back to the story header.
    const explicit = document.querySelector(OP_SELECTOR);
    if (explicit) {
      const username = H.parseUserHref(explicit.getAttribute("href"));
      if (username) return username;
    }

    // A submission row is what distinguishes a story thread from a single
    // comment permalink. Only story threads have an OP to mark.
    const submission = document.querySelector("#bigbox table.fatitem tr.athing.submission");
    if (!submission) return null;
    const header = document.querySelector("#bigbox table.fatitem td.subtext");
    if (!header) return null;
    for (const link of header.querySelectorAll(USER_LINK_SELECTOR)) {
      const username = H.parseUserHref(link.getAttribute("href"));
      if (username) return username;
    }
    return null;
  }

  function render() {
    if (!state.ready || !document.body) return;
    const opUsername = findOpUsername();
    state.opUsername = opUsername;
    const liveMetas = new Set();

    for (const anchor of document.querySelectorAll(USER_LINK_SELECTOR)) {
      const username = H.parseUserHref(anchor.getAttribute("href"));
      if (!username) continue;
      const tags = H.getUserTags(state.current, username);
      // Tags appear on every username link (including the logged-in user link
      // in the top navigation), but the OP badge belongs to thread content only.
      const inNav = Boolean(anchor.closest && anchor.closest(".pagetop"));
      const isOp = Boolean(opUsername && username === opUsername && !inNav);
      const isOpen = Boolean(editor && editor.username === username);
      const signature = JSON.stringify([
        username,
        tags.map((tag) => [tag.text, tag.manual, tag.lists]),
        isOp,
        isOpen,
      ]);

      let meta = metaByAnchor.get(anchor);
      if (meta && !(meta.isConnected && meta.previousElementSibling === anchor)) {
        meta = null;
      }

      if (!meta) {
        meta = buildMeta(username, tags, isOp, isOpen, signature);
        anchor.after(meta);
        metaByAnchor.set(anchor, meta);
      } else if (meta.dataset.hnutSignature !== signature) {
        const replacement = buildMeta(username, tags, isOp, isOpen, signature);
        meta.replaceWith(replacement);
        metaByAnchor.set(anchor, replacement);
        meta = replacement;
      }
      liveMetas.add(meta);
    }

    // Remove decorations whose anchor disappeared, changed href, or was
    // replaced by HN (for example after a post is deleted or collapsed away).
    for (const meta of document.querySelectorAll(".hnut-meta")) {
      if (!liveMetas.has(meta)) meta.remove();
    }
  }

  // ---------------------------------------------------------------------------
  // Inline editor

  function sendMessage(message) {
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

  function friendlyMessage(message) {
    const text = H.errorMessage(message);
    if (/context invalidated|message port closed|receiving end does not exist/i.test(text)) {
      return "The extension was reloaded. Reload this page and try again.";
    }
    return text;
  }

  function addButtonsFor(username) {
    return Array.from(document.querySelectorAll("button.hnut-add")).filter(
      (button) => button.dataset.hnutUser === username
    );
  }

  function findAddButton(username) {
    return addButtonsFor(username)[0] || null;
  }

  function setExpandedFor(username, expanded) {
    for (const button of addButtonsFor(username)) {
      button.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
  }

  function element(tagName, className, text) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function buildEditorElement(username) {
    const root = element("div", "hnut-editor");
    root.dataset.hnutEditor = "";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "false");
    root.setAttribute("aria-label", "Edit tags for " + username);

    const form = document.createElement("form");
    form.className = "hnut-editor-form";
    form.noValidate = true;

    const head = element("div", "hnut-editor-head");
    const title = element("span", "hnut-editor-title", "Tags for ");
    title.append(element("strong", "hnut-editor-username", username));
    const closeButton = element("button", "hnut-icon-btn", "×");
    closeButton.type = "button";
    closeButton.dataset.hnutClose = "";
    closeButton.title = "Close";
    closeButton.setAttribute("aria-label", "Close tag editor");
    head.append(title, closeButton);

    const manualField = element("div", "hnut-editor-field");
    const manualLabel = element("label", "hnut-editor-label", "Your tags");
    manualLabel.htmlFor = "hnut-editor-input";
    const chips = element("div", "hnut-editor-chips");
    chips.dataset.hnutManualChips = "";
    const input = document.createElement("input");
    input.id = "hnut-editor-input";
    input.className = "hnut-editor-input";
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.maxLength = 200;
    input.placeholder = "Add a tag…";
    input.setAttribute("aria-describedby", "hnut-editor-hint");
    const hint = element(
      "p",
      "hnut-editor-hint",
      "Press Enter or comma to add a tag, then click Save."
    );
    hint.id = "hnut-editor-hint";
    manualField.append(manualLabel, chips, input, hint);

    const remoteSection = element("div", "hnut-editor-field hnut-editor-remote");
    remoteSection.dataset.hnutRemoteSection = "";
    remoteSection.hidden = true;
    const remoteLabel = element("div", "hnut-editor-label", "From lists ");
    remoteLabel.append(element("span", "hnut-ro-badge", "read-only"));
    const remoteChips = element("div", "hnut-editor-chips");
    remoteChips.dataset.hnutRemoteChips = "";
    remoteSection.append(remoteLabel, remoteChips);

    const error = element("p", "hnut-editor-error");
    error.dataset.hnutError = "";
    error.setAttribute("role", "alert");
    error.hidden = true;

    const actions = element("div", "hnut-editor-actions");
    const clearButton = element("button", "hnut-text-btn", "Clear mine");
    clearButton.type = "button";
    clearButton.dataset.hnutClear = "";
    const spacer = element("span", "hnut-editor-spacer");
    const cancelButton = element("button", "hnut-btn hnut-btn--secondary", "Cancel");
    cancelButton.type = "button";
    cancelButton.dataset.hnutCancel = "";
    const saveButton = element("button", "hnut-btn hnut-btn--primary", "Save");
    saveButton.type = "submit";
    saveButton.dataset.hnutSave = "";
    actions.append(clearButton, spacer, cancelButton, saveButton);

    form.append(head, manualField, remoteSection, error, actions);
    root.append(form);
    return root;
  }

  function setEditorError(message) {
    if (!editor) return;
    editor.errorEl.textContent = message || "";
    editor.errorEl.hidden = !message;
  }

  function setEditorSaving(saving) {
    if (!editor) return;
    editor.saving = saving;
    editor.input.disabled = saving;
    editor.saveButton.disabled = saving;
    editor.saveButton.textContent = saving ? "Saving…" : "Save";
    editor.clearButton.disabled = saving || editor.draftTags.length === 0;
    editor.closeButton.disabled = saving;
    editor.cancelButton.disabled = saving;
  }

  function renderEditorDraft() {
    if (!editor) return;
    const chips = editor.chips;
    chips.replaceChildren();

    if (!editor.draftTags.length) {
      chips.append(element("span", "hnut-editor-empty", "No tags yet"));
    } else {
      editor.draftTags.forEach((tag, index) => {
        const chip = element("span", "hnut-chip hnut-chip--manual");
        chip.append(element("span", "hnut-chip-text", tag));
        const remove = element("button", "hnut-chip-remove", "×");
        remove.type = "button";
        remove.dataset.hnutRemove = String(index);
        remove.title = "Remove tag";
        remove.setAttribute("aria-label", "Remove tag " + tag);
        chip.append(remove);
        chips.append(chip);
      });
    }
    editor.clearButton.disabled = editor.saving || editor.draftTags.length === 0;
  }

  function renderEditorRemote() {
    if (!editor) return;
    const remoteTags = H.getRemoteTags(state.current, editor.username);
    editor.remoteChips.replaceChildren();
    if (!remoteTags.length) {
      editor.remoteSection.hidden = true;
      return;
    }
    editor.remoteSection.hidden = false;
    for (const tag of remoteTags) {
      const chip = element("span", "hnut-chip hnut-chip--remote", tag.text);
      chip.title = "Read-only tag from " + tag.lists.join(", ");
      editor.remoteChips.append(chip);
    }
  }

  function mergeDraftTags(base, tokens) {
    const tags = base.slice();
    const seen = new Set(tags.map((tag) => tag.toLowerCase()));
    for (const raw of tokens) {
      const tag = H.normalizeTag(raw);
      if (!tag) continue;
      if (tag.length > H.MAX_TAG_LENGTH) {
        return {
          ok: false,
          error: "Tags can be at most " + H.MAX_TAG_LENGTH + " characters long.",
        };
      }
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      if (tags.length >= H.MAX_TAGS_PER_USER) {
        return {
          ok: false,
          error: "A user can have at most " + H.MAX_TAGS_PER_USER + " tags.",
        };
      }
      seen.add(key);
      tags.push(tag);
    }
    return { ok: true, tags };
  }

  function consumeEditorInput() {
    if (!editor) return false;
    const merged = mergeDraftTags(editor.draftTags, H.splitTagInput(editor.input.value));
    if (!merged.ok) {
      setEditorError(merged.error);
      return false;
    }
    editor.draftTags = merged.tags;
    editor.input.value = "";
    setEditorError("");
    renderEditorDraft();
    return true;
  }

  function positionEditor() {
    if (!editor) return;
    let anchor = editor.opener && editor.opener.isConnected ? editor.opener : null;
    if (!anchor) anchor = findAddButton(editor.username);
    if (!anchor) {
      closeEditor(false);
      return;
    }
    editor.opener = anchor;

    const viewportWidth =
      window.innerWidth || document.documentElement.clientWidth || 1024;
    const viewportHeight =
      window.innerHeight || document.documentElement.clientHeight || 768;
    const margin = 8;
    const gap = 6;
    const rect = anchor.getBoundingClientRect();
    const panel = editor.el.getBoundingClientRect();
    const panelWidth = panel.width || 320;
    const panelHeight = panel.height || 240;

    let left = rect.left;
    if (left + panelWidth > viewportWidth - margin) {
      left = viewportWidth - margin - panelWidth;
    }
    left = Math.max(margin, Math.min(left, viewportWidth - margin - panelWidth));

    let top = rect.bottom + gap;
    if (top + panelHeight > viewportHeight - margin) {
      const above = rect.top - gap - panelHeight;
      top =
        above >= margin
          ? above
          : Math.max(margin, Math.min(top, viewportHeight - margin - panelHeight));
    }

    editor.el.style.left = Math.round(left) + "px";
    editor.el.style.top = Math.round(top) + "px";
  }

  function openEditor(username, opener) {
    if (editor) closeEditor(false);

    const draftTags = H.getManualTags(state.current, username);
    const el = buildEditorElement(username);
    editor = {
      username,
      opener,
      el,
      draftTags,
      saving: false,
      input: el.querySelector(".hnut-editor-input"),
      chips: el.querySelector("[data-hnut-manual-chips]"),
      remoteSection: el.querySelector("[data-hnut-remote-section]"),
      remoteChips: el.querySelector("[data-hnut-remote-chips]"),
      errorEl: el.querySelector("[data-hnut-error]"),
      clearButton: el.querySelector("[data-hnut-clear]"),
      saveButton: el.querySelector("[data-hnut-save]"),
      closeButton: el.querySelector("[data-hnut-close]"),
      cancelButton: el.querySelector("[data-hnut-cancel]"),
    };

    const form = el.querySelector("form");
    const input = editor.input;

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      saveEditor();
    });

    input.addEventListener("input", () => {
      if (!editor) return;
      const value = input.value;
      if (!value.includes(",")) {
        setEditorError("");
        return;
      }
      const parts = value.split(",");
      const remainder = parts.pop();
      const merged = mergeDraftTags(editor.draftTags, parts);
      if (!merged.ok) {
        setEditorError(merged.error);
        return;
      }
      editor.draftTags = merged.tags;
      input.value = remainder.replace(/^\s+/, "");
      setEditorError("");
      renderEditorDraft();
    });

    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && input.value.trim() !== "") {
        event.preventDefault();
        if (consumeEditorInput()) input.focus();
      }
    });

    editor.chips.addEventListener("click", (event) => {
      if (!editor) return;
      const button = event.target.closest ? event.target.closest("button[data-hnut-remove]") : null;
      if (!button) return;
      const index = Number(button.dataset.hnutRemove);
      if (!Number.isInteger(index) || index < 0 || index >= editor.draftTags.length) return;
      editor.draftTags.splice(index, 1);
      setEditorError("");
      renderEditorDraft();
      editor.input.focus();
    });

    editor.clearButton.addEventListener("click", () => {
      if (!editor || editor.saving) return;
      editor.draftTags = [];
      setEditorError("");
      renderEditorDraft();
      editor.input.focus();
    });

    editor.cancelButton.addEventListener("click", () => {
      if (editor && !editor.saving) closeEditor(true);
    });

    editor.closeButton.addEventListener("click", () => {
      if (editor && !editor.saving) closeEditor(true);
    });

    document.body.append(el);
    renderEditorDraft();
    renderEditorRemote();
    setExpandedFor(username, true);
    positionEditor();

    if (!editor.saving) input.focus();
  }

  async function saveEditor() {
    if (!editor || editor.saving) return;
    if (!consumeEditorInput()) {
      editor.input.focus();
      return;
    }

    const active = editor;
    const tags = active.draftTags.slice();
    setEditorSaving(true);
    try {
      const response = await sendMessage({
        type: "HNUT_SET_MANUAL_TAGS",
        username: active.username,
        tags,
      });
      if (!response || !response.ok) {
        throw new Error(response && response.error ? response.error : "Could not save tags.");
      }
      if (response.state) applyState(response.state);
      if (editor === active) closeEditor(true);
    } catch (error) {
      if (editor === active) {
        setEditorSaving(false);
        setEditorError(friendlyMessage(error));
      }
    }
  }

  function closeEditor(restoreFocus) {
    if (!editor) return;
    const closing = editor;
    editor = null;
    if (closing.el.parentNode) closing.el.parentNode.removeChild(closing.el);
    setExpandedFor(closing.username, false);
    // Rebuild decorations synchronously so the "expanded" state is cleared
    // before focus is restored (a later async render would replace the button).
    render();
    if (restoreFocus) {
      let target = closing.opener && closing.opener.isConnected ? closing.opener : null;
      if (!target || !target.isConnected) target = findAddButton(closing.username);
      if (target) target.focus({ preventScroll: true });
    }
  }

  function handleViewportChange() {
    if (!editor || editor.saving) return;
    const anchor = findAddButton(editor.username) || editor.opener;
    if (!anchor || !anchor.isConnected) {
      closeEditor(false);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;
    if (rect.bottom < 0 || rect.top > viewportHeight) {
      closeEditor(false);
      return;
    }
    positionEditor();
  }

  // ---------------------------------------------------------------------------
  // State and page lifecycle

  function applyState(raw) {
    state.current = H.sanitizeState(raw);
    scheduleRender();
    if (editor) renderEditorRemote();
  }

  function loadStoredState() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(H.STORAGE_KEY, (stored) => {
          void chrome.runtime.lastError;
          resolve(stored ? stored[H.STORAGE_KEY] : undefined);
        });
      } catch (_error) {
        resolve(undefined);
      }
    });
  }

  document.addEventListener("click", (event) => {
    const target = event.target && event.target.closest ? event.target.closest("button.hnut-add") : null;
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    if (editor && editor.saving) return;
    const username = target.dataset.hnutUser;
    if (!username) return;
    if (editor && editor.username === username) {
      closeEditor(true);
    } else {
      openEditor(username, target);
    }
  });

  document.addEventListener(
    "mousedown",
    (event) => {
      if (!editor) return;
      if (editor.el.contains(event.target)) return;
      if (event.target && event.target.closest && event.target.closest("button.hnut-add")) return;
      if (editor.saving) return;
      closeEditor(false);
    },
    true
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (!editor || event.key !== "Escape") return;
      if (editor.saving) return;
      event.preventDefault();
      event.stopPropagation();
      closeEditor(true);
    },
    true
  );

  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("scroll", handleViewportChange, true);

  function start() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      if (!state.ready) return;
      for (const mutation of mutations) {
        const target =
          mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
        if (target && target.closest && target.closest(".hnut-editor")) continue;
        scheduleRender();
        break;
      }
    });

    loadStoredState().then((stored) => {
      state.current = H.sanitizeState(stored);
      state.ready = true;
      render();
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["href"],
      });
    });
  }

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !H.hasOwn(changes, H.STORAGE_KEY)) return;
      applyState(changes[H.STORAGE_KEY].newValue);
    });
  } catch (_error) {
    // Storage events are optional for rendering; the initial load still works.
  }

  if (document.body) {
    start();
  } else {
    window.addEventListener("DOMContentLoaded", start, { once: true });
  }
})();
