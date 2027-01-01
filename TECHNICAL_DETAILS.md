# Technical Details

This document explains what technologies were used to build **Auto Copy & Paste** and how the extension works internally. The extension itself has no frameworks, libraries, build step, or package dependencies.

## What Was Used

| Technology | Used for |
| --- | --- |
| **HTML5** | The standalone `test.html` page used to demonstrate and verify the extension. |
| **CSS** | Styling for `test.html`, plus the inline styles of the shadow-DOM floating toggle and toast in `content.js`. The extension has no popup or options page. |
| **Vanilla JavaScript** | All extension behaviour in `background.js` and `content.js`. |
| **JSON** | The Manifest V3 configuration in `manifest.json`. |
| **PNG icons** | Static toolbar and extension icons in the `icons` folder. |
| **Chrome/Edge Extension APIs** | Toolbar action, badge, storage, service worker lifecycle, content-script injection, and the floating in-page toggle. |
| **Web Clipboard API** | Reading and writing the clipboard on secure pages with `navigator.clipboard.readText()` and `navigator.clipboard.writeText()`. |
| **DOM Selection and Range APIs** | Reading page/contenteditable selections and restoring selection ranges for paste. |
| **Shadow DOM** | Rendering the floating toggle (`<button role="switch">`) and error toasts in closed-off styles that page CSS cannot break. |
| **Caret APIs** | `document.caretRangeFromPoint()` as a fallback for locating the right-click caret in contenteditable fields. |
| **Editing commands and input events** | Native `document.execCommand('insertText')` for browser-managed insertion, with `InputEvent` fallback for controlled fields. |
| **Node.js (development only)** | JavaScript and JSON syntax checks. It is not required to run the extension. |
| **Microsoft Edge with Playwright Core (development only)** | Automated browser verification during development. These tools are not part of the shipped extension. |

## Project Structure

| File | Responsibility |
| --- | --- |
| `manifest.json` | Manifest V3 settings, permissions, toolbar action, icons, service worker, and all-frame content script registration. |
| `background.js` | Service worker that owns the ON/OFF state, toolbar click handling, persistence, and badge updates (the floating in-page button flips the same stored flag). |
| `content.js` | Runs inside web pages and frames; handles automatic copy, right-click paste, clipboard fallback, previous-clipboard handling, and the floating ON/OFF toggle (top frame only). |
| `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` | Extension and toolbar icons. |
| `test.html` | Manual test page with normal text, inputs, a textarea, a contenteditable field, a password field, protected fields, and an iframe. |
| `README.md` | Short loading, unloading, and usage instructions. |

The icons were generated locally as static PNG files during development. No icon-generation code runs inside the browser extension.

## How It Works

### 1. Toggle, badge, and floating button

`background.js` runs as a Manifest V3 service worker.

- The ON/OFF state is stored as a single boolean in `chrome.storage.local` under the key `enabled`.
- On first install, the worker stores `false`, so the default state is OFF.
- Clicking the toolbar icon calls `chrome.action.onClicked`; there is no popup.
- Toggle operations are queued through a Promise chain so rapid clicks cannot race each other.
- The worker updates the badge with `chrome.action.setBadgeText()`, `setBadgeBackgroundColor()`, and `setTitle()`.
- Green **ON** means enabled; grey **OFF** means disabled.
- `chrome.runtime.onInstalled`, `chrome.runtime.onStartup`, worker wake-up initialisation, and `chrome.storage.onChanged` keep the badge synchronized.

Every content script also listens to `chrome.storage.onChanged`. When the state changes, all open tabs and frames receive it immediately without reloading.

In addition to the toolbar icon, the content script mounts a floating toggle **inside the page** (`data-auto-copy-paste-toggle`, top frame only):

- It is a shadow-DOM `<button role="switch">` pinned to the right edge. Collapsed it shows only **ON**/**OFF** at reduced opacity; on `:hover` or `:focus-visible` it slides out to reveal the "Auto Copy & Paste" label.
- The button is rendered in **both** states — it must stay visible while OFF, otherwise there would be no way to turn the extension back on from the page.
- Clicking it reads `enabled`, writes the flipped value to `chrome.storage.local`, and lets the shared `storage.onChanged` listener update every tab/frame and re-render the button, so the page button and toolbar badge never disagree.
- Because the script runs at `document_start`, the host is mounted on `<body>` when available (or `<html>` first, then re-mounted into `<body>` once it exists).
- Events originating on the widget are isolated: host-level capture guards stop mousedown/mouseup/contextmenu/drag/select propagation, and the copy/paste handlers ignore toggle events via `isToggleEvent()` (composed-path check) so clicking the button never copies, pastes, or opens a menu.
- If the extension is reloaded while a tab stays open, the stale content script cannot reach storage; the button then shows a "reload this tab" toast instead of failing silently.

### 2. Automatic copy on selection

`content.js` is injected at `document_start` in the main page and all frames. Its copy logic is based on finished selection gestures rather than `selectionchange`:

- Left-button `mouseup` for mouse selection.
- `keyup` for keyboard selection keys such as arrow keys, Home, End, PageUp, and PageDown.
- `keyup` for Ctrl/Cmd+A.
- Modifier-only key releases are ignored so releasing Shift does not cause a duplicate copy.

After a trigger, the script captures the current selection from the appropriate source:

- For text inputs and textareas, it reads `selectionStart` and `selectionEnd`.
- For email and number inputs, which do not expose those properties in Chromium, it uses the mirrored window selection text.
- For normal page text and contenteditable content, it uses `window.getSelection()`.

Selections containing only whitespace are ignored. Password fields are never auto-copied, including drag selections that end outside the password field.

Clipboard writes are serialized through an internal Promise queue. This prevents a right-click paste from running before a just-finished automatic copy has completed.

### 3. Previous-clipboard handling

Auto-copying selected field text would otherwise overwrite the older clipboard value before the user can right-click to replace that selection.

To handle that case:

1. Before an automatic copy from an editable field overwrites the clipboard, the script reads and remembers the previous clipboard value.
2. While a keyboard selection grows in the same field, the remembered value from before the selection started is kept.
3. If the user right-clicks on the current field selection and that selection was the text auto-copied by the extension, the extension restores the previous clipboard value and pastes that previous value.
4. If the user right-clicks outside the selection, normal clipboard content is pasted at the new caret.
5. A trusted native copy/cut action, such as Ctrl+C or Ctrl+X, clears the internal journal so manually copied text is not mistaken for an auto-copied selection.

### 4. Right-click paste

Paste is handled in the capture phase of the `contextmenu` event.

The extension intercepts right-click only when all of these are true:

- The extension is ON.
- Shift is not held.
- The target is editable.

Supported editable targets are:

- Text-like inputs: `text`, `search`, `tel`, `url`, `email`, `password`, and `number`.
- `textarea`.
- `contenteditable` elements.

Disabled, read-only, and inert fields are skipped. Non-editable areas, non-text controls such as checkboxes, and Shift+right-click keep the normal browser context menu.

For an accepted editable target, the script:

1. Captures the current input selection, contenteditable ranges, or right-click caret position.
2. Calls `preventDefault()` and `stopImmediatePropagation()` to suppress the browser or site context menu.
3. Reads the clipboard through the serialized clipboard queue.
4. Restores focus and the captured selection.
5. Inserts plain text at the caret or replaces the selected text.

### 5. Framework-compatible insertion and undo

The primary insertion method is:

```js
document.execCommand('insertText', false, text);
```

This uses the browser's native editing pipeline, so it:

- Fires normal `beforeinput` and `input` events.
- Updates React and Vue controlled inputs and textareas.
- Participates in native undo history, allowing Ctrl+Z to undo the paste.

If `insertText` is unavailable, the fallback for inputs and textareas uses the native `value` setter from `HTMLInputElement.prototype` or `HTMLTextAreaElement.prototype`, restores the caret, and dispatches a bubbling `InputEvent` with `inputType: 'insertText'`. Using the native setter is important because React tracks direct `value` assignments and might otherwise miss the change.

For contenteditable fields, the fallback inserts a plain-text document fragment through a DOM Range. Clipboard markup is treated as literal text rather than parsed HTML.

### 6. Clipboard fallback for HTTP pages

On secure contexts, including HTTPS and localhost, the extension uses `navigator.clipboard.readText()` and `navigator.clipboard.writeText()`.

On insecure HTTP pages, where Chromium does not expose `navigator.clipboard`, it falls back to a temporary off-screen textarea with:

- `document.execCommand('copy')` for writing.
- `document.execCommand('paste')` for reading.

The fallback saves and restores the previously focused element and selection, removes the temporary textarea afterwards, and stops temporary textarea events from reaching page handlers. The `clipboardRead` and `clipboardWrite` permissions allow these operations from the content script.

### 7. Frames and permissions

The content script is registered with:

- `"matches": ["<all_urls>"]`
- `all_frames: true`
- `run_at: "document_start"`
- `match_about_blank: true`
- `match_origin_as_fallback: true`

This allows the same behaviour in ordinary cross-origin frames and `about:blank`/`srcdoc` frames whose origin can be matched by Chromium. The only exception is the floating toggle button, which is rendered in the **top frame only** (`window.top === window.self`); copy/paste still works inside sub-frames, which simply do not show a button.

Only three permissions are requested:

- `storage` for the ON/OFF state.
- `clipboardRead` for right-click paste and previous-clipboard capture.
- `clipboardWrite` for automatic copy.

No `tabs`, `scripting`, `offscreen`, analytics, remote code, or host-permission API is used.

## Development Process

The project was built in this order:

1. Create the Manifest V3 scaffold, service worker toggle, badge logic, and icons.
2. Implement selection detection, automatic copy, and clipboard serialization in `content.js`.
3. Implement editable-field detection, right-click interception, plain-text insertion, and undo-friendly editing.
4. Add previous-clipboard handling for selections made specifically to be replaced.
5. Add the secure Clipboard API path and the insecure-HTTP fallback.
6. Create `test.html` with the required field types and verify mouse, keyboard, iframe, React, Vue, and HTTP-fallback behaviour in Edge.
7. Add the floating in-page toggle: a shadow-DOM `role="switch"` button (top frame only) that reads and flips the same `chrome.storage.local` flag as the toolbar icon, expands on hover/focus, and isolates its events so widget clicks never trigger page copy/paste. Verify in Edge that the button, storage, and toolbar badge stay in sync.

## Important Browser Limits

- Content scripts cannot run on restricted browser pages such as `chrome://`, `edge://`, extension-store pages, or the built-in PDF viewer.
- Tabs open before first installation, or before the extension is reloaded from the extensions page, must be refreshed once to receive the content script.
- `file://` pages require enabling **Allow access to file URLs** for the unpacked extension.
- Clipboard operations require document focus and a user gesture. Blocked reads or writes are handled without modifying the target field.
- The HTTP fallback relies on deprecated `document.execCommand('copy')` and `document.execCommand('paste')`; future Chromium versions could restrict them further.
- Native Ctrl+Z works with the primary `insertText` path. The synthetic DOM fallback updates framework state but cannot add an edit to the browser's native undo stack.
- The floating toggle button appears only in the top frame of a page. It cannot appear on restricted pages where content scripts cannot run (`chrome://`, `edge://`, store pages), and a non-Shift right-click directly on the button is swallowed by design so it never pastes into a field behind it.
