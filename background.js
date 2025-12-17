// background.js — forwards messages (with optional config) to active tab, injection fallback.
const STORAGE_KEY = "waLinks";

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get([STORAGE_KEY], (res) => {
    if (!res || !res[STORAGE_KEY]) {
      chrome.storage.local.set({ [STORAGE_KEY]: [] });
    }
  });
});

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function forwardToActiveTabWithFallback(forwardMsg, sendResponse) {
  chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
    if (chrome.runtime.lastError) {
      sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      return;
    }
    if (!tabs || !tabs.length) {
      sendResponse({ ok: false, error: "No active tab" });
      return;
    }

    const tabId = tabs[0].id;

    chrome.tabs.sendMessage(tabId, forwardMsg, async (resp) => {
      if (!chrome.runtime.lastError) {
        sendResponse({ ok: true, resp });
        return;
      }

      // try injection
      const injectResult = await injectContentScript(tabId);
      if (!injectResult.ok) {
        sendResponse({ ok: false, error: "Content script unavailable and injection failed: " + (injectResult.error || "unknown") });
        return;
      }

      setTimeout(() => {
        chrome.tabs.sendMessage(tabId, forwardMsg, (resp2) => {
          if (chrome.runtime.lastError) {
            sendResponse({ ok: false, error: chrome.runtime.lastError.message || "No response after injection" });
          } else {
            sendResponse({ ok: true, resp: resp2 });
          }
        });
      }, 300);
    });
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "GET_LINKS") {
    chrome.storage.local.get({ [STORAGE_KEY]: [] }, (res) => {
      if (chrome.runtime.lastError) sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      else sendResponse({ ok: true, links: res[STORAGE_KEY] || [] });
    });
    return true;
  }

  if (msg.type === "CLEAR_LINKS") {
    chrome.storage.local.set({ [STORAGE_KEY]: [] }, () => {
      if (chrome.runtime.lastError) sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      else sendResponse({ ok: true });
    });
    return true;
  }

  // For START_ACTIVE / STOP_ACTIVE / FORCE_SCAN - forward the whole message to content script
  if (["START_ACTIVE", "STOP_ACTIVE", "FORCE_SCAN"].includes(msg.type)) {
    forwardToActiveTabWithFallback(msg, sendResponse);
    return true;
  }

  if (msg.type === "CONTENT_READY") {
    sendResponse({ ok: true });
    return false;
  }
});
