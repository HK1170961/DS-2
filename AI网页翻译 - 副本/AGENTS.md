# AGENTS.md

## Project overview

Chrome extension (Manifest V3) -- one-click full-page translation via DeepSeek API. No build system, no bundler, no package.json. Files are loaded directly by Chrome as an unpacked extension.

## Commands

- **No build step**. Load the repo root as an unpacked extension in `chrome://extensions`.
- **No test/lint/typecheck commands** exist in this repo.

## Architecture

| File | Role |
|---|---|
| `manifest.json` | Extension manifest (MV3), content script on `<all_urls>` |
| `popup.html` + `popup.js` | Extension popup: API Key config + "Translate Now" button |
| `content.js` + `content.css` | Content script: floating FAB, text collection, API calls, DOM replacement |

**Communication flow**: `popup.js` saves API key to `chrome.storage.sync` and messages it to `content.js` via `chrome.tabs.sendMessage({ type: 'SET_API_KEY' | 'TRANSLATE_NOW' })`. Content script reads key on init from `chrome.storage.sync.get('apiKey')`.

## Key conventions

- All injected DOM elements use `translator-` prefix (e.g. `translator-fab-container`, `translator-toast`) to avoid page conflicts.
- Content script uses an IIFE to avoid global scope pollution.
- UI strings and comments are in Chinese. English comments exist only at the file header.
- Do NOT add comments to code (per file convention).
- API key is stored in `chrome.storage.sync` (synced across user's Chrome instances).

## Gotchas

- `content.js:198-199` has a dead `return` (double return after `openSettingsPanel()`). Do not remove unless fixing intentionally.
- `popup.js` calls `window.close()` inside the tab query callback to ensure the message sends before the popup closes.
- Translation uses `deepseek-v4-flash` model with `temperature: 0.1` and `max_tokens: 8190`.
- `host_permissions` only includes `https://api.deepseek.com/*` -- the extension only calls DeepSeek.
- Concurrent requests: `CONCURRENCY = 4` workers process translation batches in parallel.
