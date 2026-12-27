/*
 * Auto Copy & Paste - MV3 service worker
 *
 * Responsibilities:
 *  - Own the ON/OFF toggle (toolbar icon click; there is no popup).
 *  - Persist the state in chrome.storage.local (default: OFF).
 *  - Show an ON or OFF badge on the toolbar icon.
 *
 * Content scripts listen to chrome.storage.onChanged directly, so a toggle is
 * applied to every open tab/frame immediately without reloading anything.
 */
'use strict';

const STORAGE_KEY = 'enabled';
const BADGE_ON = 'ON';
const BADGE_OFF = 'OFF';
const COLOR_ON = '#188038';
const COLOR_OFF = '#5f6368';
const BADGE_TEXT_COLOR = '#ffffff';

let toggleQueue = Promise.resolve();

async function readEnabled() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return stored[STORAGE_KEY] === true;
}

async function updateAction(enabled) {
  const isOn = enabled === true;
  const title = `Auto Copy & Paste: ${isOn ? BADGE_ON : BADGE_OFF} (click to toggle)`;

  await chrome.action.setBadgeText({ text: isOn ? BADGE_ON : BADGE_OFF });
  await chrome.action.setBadgeBackgroundColor({ color: isOn ? COLOR_ON : COLOR_OFF });
  await chrome.action.setTitle({ title });

  if (chrome.action.setBadgeTextColor) {
    try {
      await chrome.action.setBadgeTextColor({ color: BADGE_TEXT_COLOR });
    } catch (error) {
      // Older Chromium versions may not support badge text color.
    }
  }
}

async function ensureInitialized() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  if (typeof stored[STORAGE_KEY] !== 'boolean') {
    // Default state is OFF on first install.
    await chrome.storage.local.set({ [STORAGE_KEY]: false });
    await updateAction(false);
    return;
  }
  await updateAction(stored[STORAGE_KEY]);
}

async function toggleEnabled() {
  const enabled = await readEnabled();
  const next = !enabled;
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  await updateAction(next);
}

function queueToggle() {
  const run = toggleQueue.then(toggleEnabled, toggleEnabled);
  toggleQueue = run.then(() => undefined, () => undefined);
  return run;
}

// Keep the badge in sync even if storage is edited from chrome://extensions or
// another extension context.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !Object.prototype.hasOwnProperty.call(changes, STORAGE_KEY)) return;
  updateAction(changes[STORAGE_KEY].newValue === true).catch((error) => {
    console.warn('[Auto Copy & Paste] Could not update toolbar badge:', error);
  });
});

// No default_popup is declared, so clicking the toolbar icon fires this event.
chrome.action.onClicked.addListener(() => {
  queueToggle().catch((error) => {
    console.warn('[Auto Copy & Paste] Could not toggle state:', error);
  });
});

chrome.runtime.onInstalled.addListener(() => {
  ensureInitialized().catch((error) => {
    console.warn('[Auto Copy & Paste] Could not initialize state:', error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  ensureInitialized().catch((error) => {
    console.warn('[Auto Copy & Paste] Could not restore state:', error);
  });
});

// Service workers are ephemeral: run once whenever this worker wakes up.
ensureInitialized().catch((error) => {
  console.warn('[Auto Copy & Paste] Could not restore state:', error);
});
