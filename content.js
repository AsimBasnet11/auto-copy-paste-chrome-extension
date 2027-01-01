/*
 * Auto Copy & Paste - content script
 *
 * When the extension is ON:
 *   - A finished text selection (left mouseup, or keyboard selection keyup) is
 *     copied to the clipboard.
 *   - Right-clicking an editable field is replaced by "paste clipboard as plain
 *     text" at the caret / over the selection.
 *
 * When the extension is OFF every handler returns immediately, so the page
 * behaves normally.
 */
(() => {
  'use strict';

  const INSTANCE_KEY = '__autoCopyPasteContentScriptLoaded__';
  if (window[INSTANCE_KEY]) return;
  window[INSTANCE_KEY] = true;

  const STORAGE_KEY = 'enabled';

  // Inputs that are text-editable. Non-text controls (checkbox, radio, button,
  // file, range, date pickers, ...) keep their normal context menu.
  const TEXT_INPUT_TYPES = new Set([
    'text', 'search', 'tel', 'url', 'email', 'password', 'number'
  ]);

  const MODIFIER_KEYS = new Set([
    'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'Fn', 'FnLock', 'Symbol', 'SymbolLock'
  ]);

  // Keys that can finish a keyboard selection. Modifier-only keyups are ignored
  // so releasing Shift after Shift+ArrowRight does not copy a second time.
  const SELECTION_KEYS = new Set([
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
    'Home', 'End', 'PageUp', 'PageDown'
  ]);

  let enabled = false;

  // Per-frame clipboard journal. It lets a right-click on text that was just
  // selected (and auto-copied) in an editable field paste the clipboard value
  // that existed BEFORE that selection was copied.
  const state = {
    currentClipboard: null,   // last value we know we wrote / read
    previousClipboard: null,  // value before the latest automatic copy
    lastAutoCopy: null        // { text, source: 'page' | 'field', fieldEl }
  };

  // Keyboard selections grow one key at a time (Shift+ArrowRight repeated), and
  // each keyup auto-copies. Keep the clipboard value from before the selection
  // started for the whole selection session.
  let fieldSelectionSession = null; // { el, previous }
  let lastPrimaryMouseDownTarget = null;
  let selectAllKeyPending = false;

  let clipboardQueue = Promise.resolve();
  let toastHost = null;

  // ---------------------------------------------------------------------------
  // Floating ON/OFF toggle (inside the page, outside the toolbar)
  // ---------------------------------------------------------------------------
  // A small pill pinned to the right edge of the top frame. Collapsed it only
  // shows "ON"/"OFF"; on hover or keyboard focus it expands to reveal the
  // "Auto Copy & Paste" label and the switch. Clicking it flips the same
  // chrome.storage flag the toolbar icon flips, so the button, the toolbar
  // badge, and the copy/paste behaviour always stay in sync. It renders in
  // both states so it can always be reached when OFF (which is exactly when
  // the user needs it). At document_start the body may not exist yet, so the
  // host is attached when the document becomes interactive/complete.

  const TOGGLE_HOST_ATTR = 'data-auto-copy-paste-toggle';
  let toggleHost = null;
  let toggleButton = null;
  let toggleStateEl = null;
  let toggleStorageOk = false;

  function isTopFrame() {
    try {
      return window.top === window.self;
    } catch (error) {
      // Cross-origin top access can throw in some embedded contexts; treat
      // those frames as non-top so only the real top page gets the button.
      return false;
    }
  }

  function isToggleEvent(event) {
    if (!toggleHost) return false;
    try {
      if (typeof event.composedPath === 'function') {
        return event.composedPath().indexOf(toggleHost) !== -1;
      }
    } catch (error) { /* fall through to target checks */ }
    const target = event.target;
    return !!(target && toggleHost.contains(target));
  }

  function renderToggle() {
    if (!toggleButton || !toggleStateEl) return;
    toggleButton.dataset.state = enabled ? 'on' : 'off';
    toggleButton.setAttribute('aria-checked', enabled ? 'true' : 'false');
    toggleButton.setAttribute(
      'aria-label',
      enabled
        ? 'Auto Copy & Paste is ON. Activate to turn it OFF.'
        : 'Auto Copy & Paste is OFF. Activate to turn it ON.'
    );
    toggleStateEl.textContent = enabled ? 'ON' : 'OFF';
  }

  function onToggleButtonClick() {
    if (!toggleStorageOk) {
      showToast('Auto Copy & Paste: reload this tab to use the toggle button.');
      return;
    }
    try {
      chrome.storage.local.get(STORAGE_KEY, (result) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showToast('Auto Copy & Paste: could not change the setting.');
          return;
        }
        const next = !(result && result[STORAGE_KEY]);
        chrome.storage.local.set({ [STORAGE_KEY]: next }, () => {
          if (chrome.runtime && chrome.runtime.lastError) {
            showToast('Auto Copy & Paste: could not change the setting.');
          }
          // The storage.onChanged listener applies the new state (and
          // re-renders this button) in every tab/frame right away.
        });
      });
    } catch (error) {
      showToast('Auto Copy & Paste: could not change the setting.');
    }
  }

  function mountToggle(existingRoot) {
    if (toggleHost && toggleHost.isConnected) return;

    const root = existingRoot || document.documentElement;
    if (!root) return;

    const host = document.createElement('div');
    host.setAttribute(TOGGLE_HOST_ATTR, 'true');
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'top: 96px',
      'right: 0',
      'z-index: 2147483647',
      'font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
      'color-scheme: light dark'
    ].join(';');

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent =
      ':host{all:initial}' +
      '.acp-toggle{display:flex;align-items:center;gap:0;font:600 12px/1 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#fff;background:linear-gradient(135deg,#4f8ff7,#1d4ed8);border:1px solid rgba(255,255,255,.45);border-right:0;border-radius:999px 0 0 999px;padding:8px 11px;min-height:34px;cursor:pointer;box-shadow:0 6px 18px rgba(15,23,42,.35);opacity:.55;transform:translateX(calc(100% - 44px));transition:transform .18s ease,opacity .18s ease,background .18s ease;max-width:220px}' +
      '.acp-toggle:hover,.acp-toggle:focus-visible{opacity:1;transform:translateX(0)}' +
      '.acp-toggle:focus-visible{outline:2px solid #fff;outline-offset:2px}' +
      '.acp-toggle[data-state="off"]{background:linear-gradient(135deg,#9aa3b2,#5f6368)}' +
      '.acp-label{white-space:nowrap;overflow:hidden;max-width:0;opacity:0;transition:max-width .18s ease,opacity .18s ease,margin .18s ease;margin-right:0}' +
      '.acp-toggle:hover .acp-label,.acp-toggle:focus-visible .acp-label{max-width:150px;opacity:1;margin-right:9px}' +
      '.acp-state{background:rgba(255,255,255,.92);color:#1d4ed8;border-radius:999px;padding:4px 8px;font-size:11px;letter-spacing:.04em;min-width:34px;text-align:center}' +
      '.acp-toggle[data-state="off"] .acp-state{color:#3f4652}';
    shadow.appendChild(style);

    const button = document.createElement('button');
    button.className = 'acp-toggle';
    button.type = 'button';
    button.setAttribute('role', 'switch');

    const label = document.createElement('span');
    label.className = 'acp-label';
    label.textContent = 'Auto Copy & Paste';

    const stateText = document.createElement('span');
    stateText.className = 'acp-state';

    button.appendChild(label);
    button.appendChild(stateText);
    button.addEventListener('click', onToggleButtonClick);
    shadow.appendChild(button);

    toggleHost = host;
    toggleButton = button;
    toggleStateEl = stateText;

    // Root-level capture guards: clicks, context menus, drags, and text
    // selection starting on the widget must never reach the page or trigger
    // copy/paste. Button activation keys (Enter/Space) still work because
    // they target the button itself, not an editable field.
    host.addEventListener('mousedown', (event) => {
      event.stopPropagation();
      event.preventDefault();
    }, true);
    host.addEventListener('mouseup', (event) => {
      event.stopPropagation();
      event.preventDefault();
    }, true);
    host.addEventListener('contextmenu', (event) => {
      event.stopPropagation();
      event.preventDefault();
    }, true);
    host.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      event.preventDefault();
    }, true);
    host.addEventListener('selectstart', (event) => {
      event.stopPropagation();
      event.preventDefault();
    }, true);

    // The widget itself is not editable, so a keydown can only come from its
    // button (or focus inside it): stop it reaching page selection shortcuts.
    host.addEventListener('keydown', (event) => {
      event.stopPropagation();
    }, true);
    host.addEventListener('keyup', (event) => {
      event.stopPropagation();
    }, true);

    try {
      root.appendChild(host);
    } catch (error) {
      toggleHost = null;
      toggleButton = null;
      toggleStateEl = null;
      return;
    }

    renderToggle();
  }

  function ensureToggle() {
    if (!isTopFrame()) return;
    if (toggleHost && toggleHost.isConnected) return;
    if (document.body) {
      mountToggle(document.body);
    } else if (document.documentElement) {
      mountToggle(document.documentElement);
    }
  }

  function scheduleToggleMount() {
    ensureToggle();
    if (toggleHost && toggleHost.isConnected) return;
    if (document.readyState === 'loading') {
      document.addEventListener('readystatechange', ensureToggle, { once: true });
      window.addEventListener('DOMContentLoaded', ensureToggle, { once: true });
    }
  }


  // ---------------------------------------------------------------------------
  // Extension state
  // ---------------------------------------------------------------------------

  function setEnabled(next) {
    const value = next === true;
    if (value === enabled) return;
    enabled = value;

    // While OFF the clipboard may have been changed by normal browser use, so
    // start with a fresh journal whenever the state changes.
    fieldSelectionSession = null;
    lastPrimaryMouseDownTarget = null;
    selectAllKeyPending = false;
    state.currentClipboard = null;
    state.previousClipboard = null;
    state.lastAutoCopy = null;
    renderToggle();
  }

  try {
    toggleStorageOk = true;
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      if (chrome.runtime && chrome.runtime.lastError) return;
      setEnabled(result && result[STORAGE_KEY]);
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && Object.prototype.hasOwnProperty.call(changes, STORAGE_KEY)) {
        setEnabled(changes[STORAGE_KEY].newValue);
      }
    });
  } catch (error) {
    // Usually means the extension was reloaded and this old content script is
    // still alive in the page. Staying OFF is the safe behaviour.
    toggleStorageOk = false;
    console.warn('[Auto Copy & Paste] Could not read extension state:', error);
  }

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  function hasVisibleText(text) {
    return typeof text === 'string' && /\S/.test(text);
  }

  function isElement(value) {
    return value instanceof Element;
  }

  function elementFromNode(node) {
    if (!node) return null;
    if (node.nodeType === Node.ELEMENT_NODE) return node;
    return node.parentElement || null;
  }

  function eventTargetElement(event) {
    // composedPath()[0] reaches the real element inside an open shadow root.
    let first = null;
    if (typeof event.composedPath === 'function') {
      const path = event.composedPath();
      if (path && path.length) first = path[0];
    }
    if (isElement(first)) return first;
    if (first && first.nodeType === Node.TEXT_NODE) return first.parentElement;
    if (isElement(event.target)) return event.target;
    if (event.target && event.target.nodeType === Node.TEXT_NODE) return event.target.parentElement;
    return null;
  }

  function getDeepActiveElement() {
    let active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }

  function isInputElement(el) {
    return typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement;
  }

  function isTextareaElement(el) {
    return typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement;
  }

  function isTextControl(el) {
    return isInputElement(el) || isTextareaElement(el);
  }

  function isPasswordControl(el) {
    return isInputElement(el) && String(el.type || '').toLowerCase() === 'password';
  }

  function isSupportedInput(el) {
    return TEXT_INPUT_TYPES.has(String(el.type || 'text').toLowerCase());
  }

  function isDisabledOrInert(el) {
    if (!el || !el.isConnected) return true;
    if (el.matches(':disabled')) return true;
    if (typeof el.closest === 'function' && el.closest('[inert]')) return true;
    return false;
  }

  function isContentEditableWritable(el) {
    if (!el || !el.isConnected || !el.isContentEditable) return false;
    if (typeof el.closest === 'function' && el.closest('[inert]')) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (el.getAttribute('aria-readonly') === 'true') return false;
    return true;
  }

  function isEditableTarget(el) {
    if (!isElement(el) || !el.isConnected) return false;
    if (isInputElement(el)) {
      if (!isSupportedInput(el)) return false;
      if (el.disabled || el.readOnly || isDisabledOrInert(el)) return false;
      return true;
    }
    if (isTextareaElement(el)) {
      if (el.disabled || el.readOnly || isDisabledOrInert(el)) return false;
      return true;
    }
    return isContentEditableWritable(el);
  }

  function closestContentEditableHost(node) {
    const el = elementFromNode(node);
    if (!el || !el.isContentEditable) return null;
    const host = el.closest('[contenteditable]');
    if (host && host.isContentEditable) return host;
    // designMode documents have no contenteditable attribute.
    if (document.designMode === 'on') return document.body;
    return null;
  }

  function findEditableFromTarget(target) {
    if (!isElement(target)) return null;

    // A control nested inside contenteditable keeps its own behaviour. A
    // disabled/read-only control must not fall through to its editable parent.
    if (isInputElement(target) || isTextareaElement(target)) {
      return isEditableTarget(target) ? target : null;
    }

    if (target.isContentEditable) {
      const host = closestContentEditableHost(target);
      if (host && isContentEditableWritable(host)) return host;
    }
    return null;
  }

  function getNativeControlSelection(el) {
    try {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (typeof start === 'number' && typeof end === 'number') {
        return { start, end };
      }
    } catch (error) {
      // Some input types (email, number) throw when selectionStart is read.
    }
    return null;
  }

  function getWindowSelectionText() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return '';
    return selection.toString();
  }

  // ---------------------------------------------------------------------------
  // Selection -> copy (mouseup / keyup, never selectionchange)
  // ---------------------------------------------------------------------------

  function getSelectionSnapshotForCopy(trigger) {
    const deepActive = getDeepActiveElement();
    let control = isTextControl(deepActive) ? deepActive : null;

    // If a drag started in an input and ended just outside it, focus can be
    // lost while the input still holds the selection.
    if (!control && trigger === 'mouseup' && isTextControl(lastPrimaryMouseDownTarget) && lastPrimaryMouseDownTarget.isConnected) {
      control = lastPrimaryMouseDownTarget;
    }

    if (control) {
      // Never copy from password fields.
      if (isPasswordControl(control)) return null;

      const nativeSelection = getNativeControlSelection(control);
      if (nativeSelection) {
        const { start, end } = nativeSelection;
        if (end <= start) return null;
        const text = String(control.value || '').slice(start, end);
        if (!hasVisibleText(text)) return null;
        return { text, source: 'field', fieldEl: control };
      }

      // email/number inputs do not expose selectionStart/End. Chromium mirrors
      // their active selection through window.getSelection().toString().
      const mirrored = getWindowSelectionText();
      if (!hasVisibleText(mirrored)) return null;
      return { text: mirrored, source: 'field', fieldEl: control };
    }

    // Normal page text and contenteditable text.
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

    const anchorEl = elementFromNode(selection.anchorNode);
    const focusEl = elementFromNode(selection.focusNode);
    if ((anchorEl && isPasswordControl((anchorEl.closest && anchorEl.closest('input')) || anchorEl)) ||
        (focusEl && isPasswordControl((focusEl.closest && focusEl.closest('input')) || focusEl))) {
      return null;
    }

    const text = selection.toString();
    if (!hasVisibleText(text)) return null;

    const anchorHost = closestContentEditableHost(selection.anchorNode);
    const focusHost = closestContentEditableHost(selection.focusNode);
    const fieldEl = anchorHost && anchorHost === focusHost ? anchorHost : null;

    return {
      text,
      source: fieldEl ? 'field' : 'page',
      fieldEl
    };
  }

  function enqueueClipboardTask(task) {
    const run = clipboardQueue.then(task, task);
    clipboardQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  function scheduleSelectionCopy(trigger) {
    if (!enabled) return;

    const snapshot = getSelectionSnapshotForCopy(trigger);
    if (!snapshot || !hasVisibleText(snapshot.text)) return;

    enqueueClipboardTask(async () => {
      if (snapshot.source === 'field' && snapshot.fieldEl) {
        let previous;
        let session = fieldSelectionSession;

        if (session && session.el === snapshot.fieldEl) {
          // Continuation of the same keyboard selection: keep the clipboard
          // value from before the selection started, not a partial selection.
          previous = session.previous;
        } else {
          // Read the real current clipboard before replacing it. This also
          // captures text copied in another tab/frame/application.
          const actual = await readClipboardInternal();
          previous = actual !== null ? actual : state.currentClipboard;
          fieldSelectionSession = { el: snapshot.fieldEl, previous };
        }

        const ok = await writeClipboardInternal(snapshot.text);
        if (!ok) {
          console.warn('[Auto Copy & Paste] Could not copy the selection.');
          return;
        }

        state.previousClipboard = previous;
        state.currentClipboard = snapshot.text;
        state.lastAutoCopy = {
          text: snapshot.text,
          source: 'field',
          fieldEl: snapshot.fieldEl
        };
        return;
      }

      // Page text selection.
      fieldSelectionSession = null;
      const previous = state.currentClipboard;
      const ok = await writeClipboardInternal(snapshot.text);
      if (!ok) {
        console.warn('[Auto Copy & Paste] Could not copy the selection.');
        return;
      }

      state.previousClipboard = previous;
      state.currentClipboard = snapshot.text;
      state.lastAutoCopy = {
        text: snapshot.text,
        source: 'page',
        fieldEl: null
      };
    }).catch((error) => {
      console.warn('[Auto Copy & Paste] Copy failed:', error);
    });
  }

  function onMouseDown(event) {
    if (!enabled || isToggleEvent(event)) return;

    if (event.button === 0) {
      // A new primary-button gesture starts a new selection session.
      fieldSelectionSession = null;
      selectAllKeyPending = false;
      lastPrimaryMouseDownTarget = eventTargetElement(event);
    }
  }

  function onMouseUp(event) {
    if (!enabled || isToggleEvent(event)) return;
    if (event.button !== 0) return; // ignore right/middle mouseup
    scheduleSelectionCopy('mouseup');
    lastPrimaryMouseDownTarget = null;
  }

  function isSelectionExtendingKeydown(event) {
    const key = String(event.key || '');
    if (MODIFIER_KEYS.has(key)) return true; // modifiers themselves are neutral
    if (event.shiftKey) return true;         // Shift + navigation, Shift+Home/End...
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a') return true; // Select all
    return false;
  }

  function onKeyDown(event) {
    if (!enabled || isToggleEvent(event)) return;

    const key = String(event.key || '');
    const lower = key.toLowerCase();

    // Remember Ctrl/Cmd+A so the copy still happens if the user releases the
    // modifier before releasing the A key.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && lower === 'a') {
      selectAllKeyPending = true;
    } else if (!MODIFIER_KEYS.has(key)) {
      selectAllKeyPending = false;
    }

    if (!isSelectionExtendingKeydown(event)) {
      fieldSelectionSession = null;
    }
  }

  function onKeyUp(event) {
    if (!enabled || isToggleEvent(event)) return;

    const key = String(event.key || '');
    if (MODIFIER_KEYS.has(key)) return;

    const lower = key.toLowerCase();
    const isSelectAll = (event.ctrlKey || event.metaKey) && lower === 'a';
    const wasSelectAll = selectAllKeyPending && lower === 'a';
    if (lower === 'a') selectAllKeyPending = false;

    if (!SELECTION_KEYS.has(key) && !isSelectAll && !wasSelectAll) return;

    scheduleSelectionCopy('keyup');
  }

  // ---------------------------------------------------------------------------
  // Clipboard read/write with a legacy fallback for insecure HTTP pages
  // ---------------------------------------------------------------------------

  function createHiddenTextarea() {
    const textarea = document.createElement('textarea');
    textarea.setAttribute('aria-hidden', 'true');
    textarea.setAttribute('tabindex', '-1');
    textarea.setAttribute('autocomplete', 'off');
    textarea.setAttribute('data-auto-copy-paste-temp', 'true');
    textarea.style.cssText = [
      'position: fixed !important',
      'top: 0 !important',
      'left: 0 !important',
      'width: 1px !important',
      'height: 1px !important',
      'padding: 0 !important',
      'margin: 0 !important',
      'border: 0 !important',
      'opacity: 0 !important',
      'pointer-events: none !important',
      'z-index: -2147483647 !important',
      'font-size: 12px !important',
      'resize: none !important'
    ].join(';');

    // Do not let these temporary events reach page-level handlers.
    ['copy', 'cut', 'paste', 'beforeinput', 'input', 'select'].forEach((type) => {
      textarea.addEventListener(type, (event) => event.stopPropagation());
    });
    return textarea;
  }

  function captureFocusSnapshot() {
    const active = getDeepActiveElement();
    const snapshot = {
      active: active && active.isConnected ? active : null,
      fieldSelection: null,
      ranges: []
    };

    if (active && isTextControl(active)) {
      const nativeSelection = getNativeControlSelection(active);
      if (nativeSelection) {
        let direction = 'none';
        try { direction = active.selectionDirection || 'none'; } catch (error) { /* ignore */ }
        snapshot.fieldSelection = {
          start: nativeSelection.start,
          end: nativeSelection.end,
          direction
        };
      }
    } else {
      const selection = window.getSelection();
      if (selection && selection.rangeCount) {
        for (let i = 0; i < selection.rangeCount; i += 1) {
          snapshot.ranges.push(selection.getRangeAt(i).cloneRange());
        }
      }
    }
    return snapshot;
  }

  function restoreFocusSnapshot(snapshot) {
    if (!snapshot) return;
    const active = snapshot.active;

    try {
      if (active && active.isConnected && typeof active.focus === 'function') {
        active.focus({ preventScroll: true });
      }
    } catch (error) {
      // Ignore elements that cannot be focused again.
    }

    if (active && snapshot.fieldSelection) {
      try {
        active.setSelectionRange(
          snapshot.fieldSelection.start,
          snapshot.fieldSelection.end,
          snapshot.fieldSelection.direction
        );
      } catch (error) {
        // email/number inputs do not support setSelectionRange.
      }
    } else if (snapshot.ranges.length) {
      try {
        const selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
          snapshot.ranges.forEach((range) => {
            if (range.startContainer.isConnected && range.endContainer.isConnected) {
              selection.addRange(range);
            }
          });
        }
      } catch (error) {
        // Selection restoration is best effort.
      }
    }
  }

  function legacyReadClipboard() {
    const container = document.body || document.documentElement;
    if (!container) return null;

    const snapshot = captureFocusSnapshot();
    const textarea = createHiddenTextarea();
    let ok = false;
    let value = '';

    try {
      container.appendChild(textarea);
      textarea.value = '';
      textarea.focus({ preventScroll: true });
      ok = document.execCommand('paste');
      value = textarea.value;
    } catch (error) {
      ok = false;
    } finally {
      textarea.remove();
      restoreFocusSnapshot(snapshot);
    }

    return ok ? value : null;
  }

  function legacyWriteClipboard(text) {
    const container = document.body || document.documentElement;
    if (!container) return false;

    const snapshot = captureFocusSnapshot();
    const textarea = createHiddenTextarea();
    let ok = false;

    try {
      container.appendChild(textarea);
      textarea.value = text;
      textarea.focus({ preventScroll: true });
      textarea.select();
      try { textarea.setSelectionRange(0, textarea.value.length); } catch (error) { /* ignore */ }
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    } finally {
      textarea.remove();
      restoreFocusSnapshot(snapshot);
    }

    return !!ok;
  }

  async function readClipboardInternal() {
    if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        const value = await navigator.clipboard.readText();
        if (typeof value === 'string') return value;
      } catch (error) {
        // Permission/gesture/focus issue: try the execCommand fallback.
      }
    }
    return legacyReadClipboard();
  }

  async function writeClipboardInternal(text) {
    if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (error) {
        // Permission/gesture/focus issue: try the execCommand fallback.
      }
    }
    return legacyWriteClipboard(text);
  }

  // ---------------------------------------------------------------------------
  // Right-click -> paste (contextmenu capture)
  // ---------------------------------------------------------------------------

  function captureEditableState(target, event) {
    const el = findEditableFromTarget(target);
    if (!el) return null;

    if (isTextControl(el)) {
      const info = {
        el,
        kind: 'control',
        start: null,
        end: null,
        hasSelection: false,
        selectedText: '',
        point: { x: event.clientX || 0, y: event.clientY || 0 }
      };

      const nativeSelection = getNativeControlSelection(el);
      if (nativeSelection) {
        info.start = nativeSelection.start;
        info.end = nativeSelection.end;
        if (nativeSelection.end > nativeSelection.start) {
          info.selectedText = String(el.value || '').slice(nativeSelection.start, nativeSelection.end);
          info.hasSelection = info.selectedText.length > 0;
        }
      } else {
        // email/number: Chromium exposes the active selection as window text.
        const mirrored = isPasswordControl(el) ? '' : getWindowSelectionText();
        if (mirrored.length > 0) {
          info.selectedText = mirrored;
          info.hasSelection = true;
        }
      }
      return info;
    }

    // contenteditable
    const info = {
      el,
      kind: 'contenteditable',
      ranges: [],
      hasSelection: false,
      selectedText: '',
      point: { x: event.clientX || 0, y: event.clientY || 0 }
    };

    const selection = window.getSelection();
    if (selection && selection.rangeCount) {
      let allInside = true;
      let anyExpanded = false;
      for (let i = 0; i < selection.rangeCount; i += 1) {
        const range = selection.getRangeAt(i);
        if (el.contains(range.commonAncestorContainer)) {
          info.ranges.push(range.cloneRange());
          if (!range.collapsed) anyExpanded = true;
        } else {
          allInside = false;
        }
      }

      if (allInside && info.ranges.length) {
        const selectedText = selection.toString();
        if (anyExpanded && selectedText.length > 0) {
          info.selectedText = selectedText;
          info.hasSelection = true;
        }
      } else {
        info.ranges.length = 0;
      }
    }

    // Fallback: map the right-click point to a caret range. Normally Chromium
    // has already collapsed the selection to the click point before firing
    // contextmenu, so this is only a safety net.
    if (!info.ranges.length) {
      const range = caretRangeFromPoint(info.point.x, info.point.y);
      if (range && el.contains(range.startContainer)) {
        info.ranges.push(range.cloneRange());
      }
    }

    return info;
  }

  function caretRangeFromPoint(x, y) {
    if (typeof document.caretRangeFromPoint === 'function') {
      try { return document.caretRangeFromPoint(x, y); } catch (error) { /* ignore */ }
    }
    if (typeof document.caretPositionFromPoint === 'function') {
      try {
        const position = document.caretPositionFromPoint(x, y);
        if (position) {
          const range = document.createRange();
          range.setStart(position.offsetNode, position.offset);
          range.collapse(true);
          return range;
        }
      } catch (error) { /* ignore */ }
    }
    return null;
  }

  function onContextMenu(event) {
    if (isToggleEvent(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!enabled) return;
    if (event.shiftKey) return; // Shift+right-click always shows the normal menu

    const target = eventTargetElement(event);
    const info = captureEditableState(target, event);
    if (!info) return; // non-editable area: show the normal menu

    // Replace the browser/context-menu entirely on editable targets.
    event.preventDefault();
    event.stopImmediatePropagation();

    enqueueClipboardTask(() => performPaste(info)).catch((error) => {
      console.warn('[Auto Copy & Paste] Paste failed:', error);
      showToast('Auto Copy & Paste: paste failed.');
    });
  }

  function wasCurrentSelectionAutoCopied(info, clipboardText) {
    const auto = state.lastAutoCopy;
    return !!(
      info.hasSelection &&
      auto &&
      auto.source === 'field' &&
      auto.fieldEl === info.el &&
      auto.text === info.selectedText &&
      clipboardText === auto.text &&
      state.previousClipboard !== null
    );
  }

  async function performPaste(info) {
    // A right-click consumes the current field selection session.
    fieldSelectionSession = null;

    if (!info.el || !info.el.isConnected || !isEditableTarget(info.el)) return;

    const clipboardText = await readClipboardInternal();
    if (clipboardText === null) {
      showToast('Auto Copy & Paste: clipboard access was blocked.');
      return;
    }

    let textToInsert = clipboardText;
    let usedPreviousClipboard = false;

    if (wasCurrentSelectionAutoCopied(info, clipboardText)) {
      // The selected field text replaced the real clipboard when it was
      // selected. Paste (and restore) the clipboard text from before that.
      textToInsert = state.previousClipboard;
      usedPreviousClipboard = true;
    }

    if (usedPreviousClipboard) {
      // Put the previous clipboard back before pasting, so selecting text in a
      // field does not leave the clipboard overwritten.
      const restored = await writeClipboardInternal(textToInsert);
      if (restored) {
        state.currentClipboard = textToInsert;
      }
    }

    try {
      state.lastAutoCopy = null;
    } catch (error) { /* ignore */ }

    // Pasting an empty clipboard does nothing, just like the native menu.
    if (textToInsert === '') return;

    if (!info.el.isConnected || !isEditableTarget(info.el)) return;

    const inserted = insertPlainText(info, textToInsert);
    if (!inserted) {
      showToast('Auto Copy & Paste: this field does not accept pasted text.');
    }
  }

  function restoreSelectionForPaste(info) {
    const el = info.el;
    try {
      el.focus({ preventScroll: true });
    } catch (error) {
      try { el.focus(); } catch (focusError) { /* ignore */ }
    }

    if (info.kind === 'control') {
      if (info.start !== null && info.end !== null) {
        const max = String(el.value || '').length;
        const start = Math.max(0, Math.min(info.start, max));
        const end = Math.max(start, Math.min(info.end, max));
        try {
          el.setSelectionRange(start, end, 'none');
        } catch (error) {
          // email/number inputs do not support it; the browser keeps the caret.
        }
      }
      return;
    }

    const selection = window.getSelection();
    if (!selection) return;

    try {
      selection.removeAllRanges();
      const validRanges = info.ranges.filter((range) =>
        range.startContainer && range.startContainer.isConnected &&
        range.endContainer && range.endContainer.isConnected
      );
      if (validRanges.length) {
        validRanges.forEach((range) => selection.addRange(range));
        return;
      }

      let fallback = caretRangeFromPoint(info.point.x, info.point.y);
      if (!fallback || !el.contains(fallback.startContainer)) {
        fallback = document.createRange();
        fallback.selectNodeContents(el);
        fallback.collapse(false);
      }
      selection.addRange(fallback);
    } catch (error) {
      // Best effort; execCommand below will simply fail if there is no range.
    }
  }

  function insertPlainText(info, text) {
    const el = info.el;
    if (!isEditableTarget(el)) return false;

    restoreSelectionForPaste(info);

    // Native insertText goes through the browser editing pipeline:
    //  - it replaces the selected range / inserts at the caret,
    //  - it fires beforeinput + input (so React/Vue controlled fields update),
    //  - it participates in the page's native undo stack (Ctrl+Z works).
    let nativeInserted = false;
    try {
      nativeInserted = document.execCommand('insertText', false, text);
    } catch (error) {
      nativeInserted = false;
    }

    if (nativeInserted) return true;

    // Fallback for environments where execCommand('insertText') is unavailable.
    // The synthetic input uses the native value setter so React's value tracker
    // still notices the change. Native Ctrl+Z cannot record this DOM-only edit.
    if (isTextControl(el)) {
      const currentValue = String(el.value || '');
      let start = info.start;
      let end = info.end;
      if (typeof start !== 'number' || typeof end !== 'number') {
        start = currentValue.length;
        end = currentValue.length;
      }
      start = Math.max(0, Math.min(start, currentValue.length));
      end = Math.max(start, Math.min(end, currentValue.length));

      const nextValue = currentValue.slice(0, start) + text + currentValue.slice(end);
      setNativeControlValue(el, nextValue);
      try {
        el.setSelectionRange(start + text.length, start + text.length);
      } catch (error) { /* ignore */ }
      dispatchInputEvent(el, text);
      return true;
    }

    // contenteditable fallback
    restoreSelectionForPaste(info);
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;

    try {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const fragment = buildPlainTextFragment(text);
      const lastNode = fragment.lastChild;
      range.insertNode(fragment);

      const after = document.createRange();
      if (lastNode) {
        after.setStartAfter(lastNode);
      } else {
        after.setStart(range.startContainer, range.startOffset);
      }
      after.collapse(true);
      selection.removeAllRanges();
      selection.addRange(after);
      dispatchInputEvent(el, text);
      return true;
    } catch (error) {
      return false;
    }
  }

  function setNativeControlValue(el, value) {
    const prototype = isTextareaElement(el) ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  function dispatchInputEvent(el, text) {
    let event;
    try {
      event = new InputEvent('input', {
        bubbles: true,
        cancelable: false,
        composed: true,
        inputType: 'insertText',
        data: text
      });
    } catch (error) {
      event = new Event('input', { bubbles: true, composed: true });
    }
    el.dispatchEvent(event);
  }

  function buildPlainTextFragment(text) {
    const fragment = document.createDocumentFragment();
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    lines.forEach((line, index) => {
      if (index > 0) fragment.appendChild(document.createElement('br'));
      if (line.length) fragment.appendChild(document.createTextNode(line));
    });
    return fragment;
  }

  function showToast(message) {
    try {
      const root = document.documentElement;
      if (!root) return;
      if (toastHost && toastHost.isConnected) toastHost.remove();

      const host = document.createElement('div');
      host.style.cssText = [
        'all: initial',
        'position: fixed',
        'right: 16px',
        'bottom: 16px',
        'z-index: 2147483647',
        'pointer-events: none'
      ].join(';');

      const shadow = host.attachShadow({ mode: 'open' });
      const box = document.createElement('div');
      box.textContent = message;
      box.style.cssText = [
        'font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif',
        'color: #ffffff',
        'background: rgba(17, 24, 39, 0.94)',
        'border-radius: 8px',
        'padding: 10px 14px',
        'max-width: 320px',
        'box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28)'
      ].join(';');
      shadow.appendChild(box);
      root.appendChild(host);
      toastHost = host;

      setTimeout(() => {
        if (host.isConnected) host.remove();
        if (toastHost === host) toastHost = null;
      }, 2800);
    } catch (error) {
      console.warn('[Auto Copy & Paste]', message);
    }
  }

  // A user-initiated native copy/cut (Ctrl+C, Ctrl+X, native menu Copy)
  // changes the clipboard outside the auto-copy journal. Forget the journal so
  // the next right-click on selected field text pastes what the user just
  // copied instead of treating it as an auto-copied field selection.
  function onExternalClipboardMutation(event) {
    if (!enabled || !event.isTrusted || isToggleEvent(event)) return;
    const target = event.target;
    if (isElement(target) && target.getAttribute('data-auto-copy-paste-temp') === 'true') return;
    state.currentClipboard = null;
    state.lastAutoCopy = null;
    fieldSelectionSession = null;
  }

  // ---------------------------------------------------------------------------
  // Event wiring (capture phase, registered at document_start)
  // ---------------------------------------------------------------------------

  // Bubble phase on purpose: the temporary off-screen textarea used by the
  // legacy clipboard fallback stops propagation at the target.
  document.addEventListener('copy', onExternalClipboardMutation, false);
  document.addEventListener('cut', onExternalClipboardMutation, false);
  scheduleToggleMount();
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('contextmenu', onContextMenu, true);
})();
