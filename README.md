# Auto Copy & Paste (Chrome & Edge — Manifest V3)

A small, zero-build browser extension written in plain HTML, CSS and JavaScript.

When the extension is **ON**:

1. **Copy on selection** — finishing a text selection with the mouse or keyboard copies it to the clipboard automatically.
2. **Paste on right-click** — right-clicking an editable field replaces the browser menu with a plain-text paste at the caret (or over the selected text).

When the extension is **OFF**, every handler returns immediately and the browser behaves completely normally.

---

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | Manifest V3 definition, three permissions, toolbar action, all-frame content script |
| `background.js` | Service worker: toolbar click toggle, `chrome.storage.local` persistence, ON/OFF badge |
| `content.js` | Selection copy, right-click paste, clipboard fallback, React/Vue-friendly insertion, undo |
| `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` | Toolbar, management and store icons |
| `test.html` | Manual test page with normal text and all required field types |
| `README.md` | This document |

No build step, no frameworks, no dependencies, and no network requests.

---

## Install (unpacked)

### Google Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder (the folder containing `manifest.json`).
4. Pin **Auto Copy & Paste** from the puzzle-piece Extensions menu so its icon and badge are visible in the toolbar.
5. The badge should show **OFF** (grey) by default.

### Microsoft Edge

1. Open `edge://extensions`.
2. Turn on **Developer mode** (left sidebar).
3. Click **Load unpacked** and select this folder.
4. Pin the extension from the Extensions menu.
5. The badge should show **OFF** (grey) by default.

After the first install (or after reloading the extension from the extensions page), **refresh any already-open tabs once** so the content script is injected into them. After that, clicking the toolbar icon applies ON/OFF to all open tabs and frames immediately, with no reload.

> If you open `test.html` directly as a `file://` URL, enable **Allow access to file URLs** in the extension's Details page. Serving it over `http://localhost` is easier and is the recommended test setup.

---

## Using the extension

### Toggle and badge

- Click the toolbar icon to switch ON/OFF. There is **no popup**.
- Badge text is **ON** (green) or **OFF** (grey).
- The state is stored in `chrome.storage.local` and defaults to **OFF**.
- Content scripts in every tab/frame listen to `chrome.storage.onChanged`, so toggling takes effect immediately in all open pages without reloading.
- Changing the state resets the in-page clipboard journal so data from while the extension was OFF is never reused.

### Copy

- Triggers when a selection is finished:
  - **mouseup** (left button only), or
  - **keyup** for keyboard selection keys (arrows, Home/End, PageUp/PageDown) and Ctrl/Cmd+A.
- `selectionchange` is **not** used, so text is not copied on every drag update.
- Works for normal page text, `<input>` and `<textarea>` text, and `contenteditable` text.
- Empty and whitespace-only selections are ignored (the clipboard is left unchanged). The selected text is copied as-is, including surrounding spaces.
- Password fields are never auto-copied.
- Uses `navigator.clipboard.writeText()` in secure contexts (HTTPS, localhost). On plain HTTP it falls back to `document.execCommand('copy')` with a hidden textarea.

### Paste

- Intercepts the **contextmenu** event on editable targets only: text-like `<input>`, `<textarea>`, and `contenteditable` elements.
- Cancels the native/site context menu and inserts the clipboard as **plain text**, replacing the selected text or inserting at the caret.
- Uses `document.execCommand('insertText')` after restoring the captured selection, which:
  - fires native `beforeinput` and `input` events, so React and Vue controlled inputs update;
  - stays in the browser's native editing history, so **Ctrl+Z / Cmd+Z** undoes the paste.
- If `insertText` is unavailable, a fallback uses the native value setter plus a bubbling `InputEvent('input')` for controls, or a Range insertion for `contenteditable`.
- **Shift+right-click** lets the normal browser menu open.
- Non-editable areas (including `<select>`, checkbox/radio/button/file inputs, etc.) keep the normal menu.
- Disabled, inert and read-only fields are skipped and keep the normal menu.
- Right-clicking a password field still pastes (the password restriction is only on copying). A password field cannot satisfy the "previously copied text" rule below because selecting in it never auto-copies.

#### Selecting text in a field to replace it

Selecting text in an editable field with auto-copy ON would normally overwrite the clipboard with that selected text. The extension handles this as follows:

1. Before overwriting the clipboard for a field selection, it reads and remembers the **previous clipboard** value.
2. Repeated Shift+Arrow selection growth in the same field keeps the value from before the selection started (not an intermediate partial selection).
3. If you right-click **on the current selection** in an editable field and that selection is what was auto-copied, the extension:
   - restores the previous clipboard value, then
   - pastes that previous value over the selection (Ctrl+Z still restores the original field text).
4. If you right-click outside the selection, the browser collapses to the new caret and normal clipboard content is pasted.

This works for mouse drags, keyboard selection, input, textarea, contenteditable, and in another frame/tab because the previous clipboard is read from the real clipboard before being replaced.

### Clipboard fallback on HTTP

Chromium exposes `navigator.clipboard` only in secure contexts. On non-localhost `http://` pages the content script uses hidden off-screen textareas with `document.execCommand('copy')` and `document.execCommand('paste')`. The `clipboardRead` and `clipboardWrite` permissions allow these commands from the content script. Focus and the previous selection are saved and restored around the operation.

---

## Testing

### 1. Start a local server

From this folder, run one of:

```powershell
python -m http.server 8000
```

or

```powershell
npx serve .
```

Then open `http://localhost:8000/test.html`.

To exercise the **plain HTTP fallback**, the page must not be on `localhost`/127.0.0.1 (Chromium treats localhost as a secure context). Use the computer's LAN IP or a hosts alias, for example:

```powershell
# Find an IPv4 address, then open http://<that-ip>:8000/test.html in a second tab
ipconfig
```

or map a test hostname in `C:\Windows\System32\drivers\etc\hosts`:

```text
127.0.0.1 insecure.test
```

and open `http://insecure.test:8000/test.html` (some systems need `http://insecure.test:8000` in the address bar; Chromium may also treat `.test` specially depending on policy). Confirm in DevTools console that `window.isSecureContext` is `false` before testing the fallback.

### 2. Manual test checklist

Use `test.html` and follow these checks:

| # | Check | Expected |
| --- | --- | --- |
| 1 | Fresh install, look at the toolbar icon | Badge shows **OFF** (grey) |
| 2 | While OFF, select normal text and right-click fields | Clipboard does not change; normal browser menu opens; values do not change |
| 3 | Click the icon | Badge changes to **ON** (green) immediately, no tab reload |
| 4 | ON: drag-select "bright sample sentence" in normal text | Selection is copied on mouse release |
| 5 | ON: click in the input, press Shift+ArrowRight several times; press Ctrl+A in the textarea | Each finished selection is copied; Ctrl+A copies the whole value |
| 6 | ON: select only spaces in the textarea | Clipboard is unchanged |
| 7 | ON: select all in the password field (Ctrl+A), or drag-select inside it | Clipboard is unchanged; password text is never auto-copied |
| 8 | Copy some text, put the caret in an editable field, right-click | No browser menu; text is inserted at the caret as plain text |
| 9 | Press Ctrl+Z after each paste (input, textarea, contenteditable) | Each paste is undone |
| 10 | Copy "ALPHA", drag-select "Select" in the input, right-click the selected word | Input becomes "ALPHA a word here, then right-click it."; clipboard is restored to "ALPHA" |
| 11 | Repeat step 10 using Shift+ArrowRight to grow the selection, then right-click it | Same result: previous clipboard (not a partial selection) is pasted |
| 12 | Hold Shift and right-click in an editable field | Normal browser menu opens; field is unchanged |
| 13 | Right-click the read-only input, disabled textarea, checkbox-like non-text areas, or plain paragraph text | Normal browser menu opens, no paste |
| 14 | Right-click inside the iframe's input | Clipboard is pasted; copy also works for the iframe text |
| 15 | Copy text with newlines and paste into the textarea and contenteditable div | Line breaks are preserved as plain text; HTML-looking clipboard text is inserted literally |
| 16 | Toggle OFF while the page is open; select text and right-click an editable field | No auto-copy, normal browser menu, no paste — no reload needed |
| 17 | Toggle ON again without reloading; repeat a copy and a paste | Works again immediately |
| 18 | Open a second tab with `test.html`, toggle ON/OFF from the toolbar | Both tabs follow without reloading |

The **Input event log** card at the bottom of `test.html` shows the `input` events fired by the fields, which confirms paste triggers normal input events.

### 3. React / Vue controlled fields

`test.html` is dependency-free. To verify controlled components, test in any React or Vue app with a controlled text input/textarea, or use a local page that loads React/Vue. Right-click paste should update both the DOM value and component state, and Ctrl+Z should restore both. The implementation does not rely on page frameworks: the native editing command fires normal input events, and the fallback dispatches a bubbling `InputEvent` after using the native value setter.

### 4. Plain HTTP fallback check

On the `http://<non-localhost>` copy of `test.html`, confirm `window.isSecureContext === false` and `navigator.clipboard` is unavailable in the page, then repeat copy/paste and the previous-clipboard tests. Both operations should still work through the hidden-textarea fallback.

---

## Browser limits and things that cannot work

These are inherent to Chromium extensions/MV3, not bugs in the page logic:

1. **Restricted pages.** Content scripts cannot run on `chrome://`, `edge://`, the Chrome Web Store, the Edge Add-ons site, built-in PDF viewer pages, other extensions' pages, or the browser's own UI. Copy/paste behaviour is therefore normal (not extended) there.
2. **File URLs.** `file://` pages require the user to enable **Allow access to file URLs** in the extension details. Without it, the content script is not injected.
3. **Injection time for already-open tabs.** Browsers do not retroactively inject content scripts into tabs that were open before the extension was installed or reloaded. Reload those tabs once. This is separate from the ON/OFF toggle, which does apply immediately to all tabs/frames via storage events.
4. **Extension reloads while tabs stay open.** Reloading the extension from `chrome://extensions` / `edge://extensions` invalidates the old content scripts. Open tabs must be refreshed after an extension reload. (Normal toolbar ON/OFF toggling does not have this problem.)
5. **Clipboard access needs focus and permission.** The Clipboard API and `execCommand` clipboard commands require the document to be focused and the action to originate from a user gesture. If the window is unfocused, DevTools has focus, or a page script blocks/blurs focus at the wrong moment, a copy or paste can fail. Failures show a small toast (paste/read failure) or log a warning (copy failure); the page is not modified.
6. **Plain HTTP fallback uses a deprecated API.** `document.execCommand('copy'/'paste')` is deprecated. It works today in Chrome/Edge with `clipboardRead`/`clipboardWrite` (verified in Edge 159 on a truly insecure origin), but a future Chromium version could remove or further restrict it. If that happens, clipboard operations on non-secure HTTP pages cannot work without extra permissions/offscreen documents, which this project intentionally does not request.
7. **Native context menu replacement is all-or-nothing.** A non-Shift right-click on an editable field calls `preventDefault()` and stops the event, so neither the browser menu nor a site's custom context menu appears there. Shift+right-click is the escape hatch.
8. **Undo fallback caveat.** Ctrl+Z works because native `execCommand('insertText')` edits the browser's undo stack. In a hypothetical environment where `insertText` is unavailable and the DOM/value-setter fallback is used, the field and React/Vue state still update, but the browser cannot add that synthetic edit to its native undo stack.
9. **Input-type limits.** Only text-entry input types are treated as editable: `text`, `search`, `tel`, `url`, `email`, `password`, and `number`. Checkboxes, radios, buttons, file inputs, ranges, color pickers, date/time pickers, etc. keep the normal menu. For `email` and `number`, Chromium does not expose `selectionStart`/`selectionEnd`, so caret placement and previous-clipboard restoration for those types rely on the browser's own selection state and the mirrored window selection; standard text inputs, textareas and contenteditable are fully controlled by the extension.
10. **Framework/widget limits.** React and Vue controlled inputs/textareas were verified. Components that render their own custom editor, use a closed shadow root, mask input internally, or rely on proprietary events rather than native `input` events may need their own events; content scripts cannot reach closed shadow roots or cross-origin/sandboxed frames where the browser refuses injection.
11. **Cross-origin frames.** `all_frames: true`, `match_about_blank: true` and `match_origin_as_fallback: true` cover ordinary cross-origin HTTP(S), `about:blank`/`srcdoc`, `blob:` and `data:` frames whose origin matches. Frames on restricted URL schemes or with origins the browser does not match cannot be injected.
12. **Frames, rich text and password managers.** Copy/paste is plain text only; rich formatting and images on the clipboard are ignored. Pasting into a password field is allowed as a text edit, but the extension never auto-copies from password fields. Browser password managers/autofill and native Ctrl+C/Ctrl+V shortcuts are not intercepted or disabled.
13. **Async clipboard ordering.** Clipboard reads/writes are serialized in the page. Right-click paste starts after any pending auto-copy finishes, which is why clicking immediately after selecting works, but clipboard operations cannot be instantaneous if the browser/OS takes time to service them.
14. **Keyboard-opened context menu on an editable field.** Because contextmenu is intercepted on editable targets, the non-Shift Context Menu key / Menu key is treated like right-click paste. Hold Shift (or right-click elsewhere) for the native menu.

---

## Permissions

`manifest.json` requests only:

- `storage` — remember the single ON/OFF boolean in `chrome.storage.local`.
- `clipboardRead` — read the clipboard for right-click paste and to remember the previous clipboard.
- `clipboardWrite` — copy finished selections.

`content_scripts` declares `matches: ["<all_urls>"]` with `all_frames: true` so the script can run in top-level pages and frames. No `tabs`, `scripting`, `offscreen`, `host_permissions`, analytics, or remote code is used.

---

## Quick troubleshooting

- **Badge does not appear:** Pin the extension from the puzzle-piece menu. Also check that you loaded the folder containing `manifest.json`.
- **Nothing works on a tab that was already open during install/reload:** Refresh that tab once.
- **Copy/paste does nothing on an `http://` page:** Check `window.isSecureContext` and try a non-localhost HTTP host. If the browser blocks legacy clipboard commands, only an HTTPS page can use `navigator.clipboard`.
- **Right-click menu still appears in a field:** You may be holding Shift, or the field may be disabled/read-only/non-text. Plain paragraphs and non-editable areas always show the normal menu.
- **A right-click on selected input text pasted the selection itself instead of older clipboard text:** The previous clipboard was not readable at selection time (e.g., no focus) and no earlier copy had been observed in that frame. Make sure the page is focused, then copy some text first.
