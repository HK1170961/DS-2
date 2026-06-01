// popup.js — API Key 管理 & 触发翻译

const translateBtn = document.getElementById('translate-btn');
const apiKeyInput = document.getElementById('api-key-input');
const toggleKeyBtn = document.getElementById('toggle-key-btn');
const keyStatus = document.getElementById('key-status');

// ── 初始化：加载已保存的 API Key ─────────────────────────────────────────────
chrome.storage.sync.get('apiKey', ({ apiKey }) => {
  if (apiKey) {
    apiKeyInput.value = apiKey;
    updateKeyStatus(true);
  } else {
    updateKeyStatus(false);
  }
});

// ── API Key 保存（失焦时自动保存） ────────────────────────────────────────────
apiKeyInput.addEventListener('blur', () => {
  saveApiKey();
});

// 回车键也能触发保存
apiKeyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    apiKeyInput.blur();
  }
});

function saveApiKey() {
  const apiKey = apiKeyInput.value.trim();
  chrome.storage.sync.set({ apiKey });

  // 通知当前标签页的 content script 更新 API Key
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id) {
      chrome.tabs.sendMessage(
        tabs[0].id,
        { type: 'SET_API_KEY', apiKey },
        () => void chrome.runtime.lastError
      );
    }
  });

  updateKeyStatus(!!apiKey);
}

function updateKeyStatus(hasKey) {
  if (hasKey) {
    keyStatus.textContent = '✓ 已配置';
    keyStatus.className = 'key-status saved';
  } else {
    keyStatus.textContent = '⚠ 未配置 — 请填入你的 DeepSeek API Key';
    keyStatus.className = 'key-status';
  }
}

// ── 显示/隐藏 API Key ────────────────────────────────────────────────────────
toggleKeyBtn.addEventListener('click', () => {
  const isPassword = apiKeyInput.type === 'password';
  apiKeyInput.type = isPassword ? 'text' : 'password';
  if (isPassword) {
    toggleKeyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
      <line x1="1" y1="1" x2="23" y2="23"/>
    </svg>`;
    toggleKeyBtn.title = '隐藏 API Key';
  } else {
    toggleKeyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>`;
    toggleKeyBtn.title = '显示 API Key';
  }
});

// ── 点击"立即翻译"按钮 ──────────────────────────────────────────────────────
translateBtn.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id) {
      chrome.tabs.sendMessage(tabs[0].id, { type: 'TRANSLATE_NOW' }, () => {
        void chrome.runtime.lastError;
      });
    }
    window.close(); // 在回调内关闭，确保消息已发送
  });
});
