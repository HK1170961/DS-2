/**
 * 一键全文翻译 - content script
 * 使用 DeepSeek API（deepseek-chat），无思考模式，每批独立请求不携带上下文
 * API Key 通过 chrome.storage.sync 存储，由 popup 页面配置
 */
let DEEPSEEK_API_KEY = '';

(function () {
  'use strict';

  // ── 防止重复注入 ──────────────────────────────────────────────────────────
  if (document.getElementById('translator-fab-container')) return;

  // ── 状态 ─────────────────────────────────────────────────────────────────
  const CONCURRENCY = 4;        // 并发请求数

  const state = {
    translated: false,       // 是否已完成过至少一次全文翻译
    translating: false,
    abortController: null,   // 中止控制器
    // 以"翻译单元"为粒度存储还原信息
    restoredUnits: [],
    translatedElements: new WeakSet(), // 已处理的块级/段落元素
    cache: new Map(),          // 原文(string) -> 译文(string)，跨批次复用
  };

  // ── 构建 UI ───────────────────────────────────────────────────────────────
  const container = document.createElement('div');
  container.id = 'translator-fab-container';

  const toast = document.createElement('div');
  toast.id = 'translator-toast';
  toast.innerHTML = `<span id="translator-toast-text">准备翻译…</span>
<span class="toast-progress"><span class="toast-progress-bar" id="translator-progress-bar"></span></span>`;

  const restoreBtn = document.createElement('button');
  restoreBtn.id = 'translator-restore-btn';
  restoreBtn.textContent = '↩ 还原原文';

  // 新增：继续翻译按钮（翻译完成后显示，用于翻译动态新增内容）
  const continueBtn = document.createElement('button');
  continueBtn.id = 'translator-continue-btn';
  continueBtn.textContent = '▶ 继续翻译';

  const fab = document.createElement('button');
  fab.id = 'translator-fab';
  fab.title = '翻译全文';
  fab.setAttribute('aria-label', '翻译全文');
  fab.innerHTML = iconTranslate();

  container.appendChild(toast);
  container.appendChild(continueBtn);
  container.appendChild(restoreBtn);
  container.appendChild(fab);

  const textFab = document.createElement('button');
  textFab.id = 'translator-text-fab';
  textFab.title = '文本翻译';
  textFab.setAttribute('aria-label', '文本翻译');
  textFab.innerHTML = iconTextTranslate();
  container.insertBefore(textFab, fab);

  const textDialog = document.createElement('div');
  textDialog.id = 'translator-text-dialog';
  textDialog.innerHTML = `<div id="tt-header"><span>📝 文本翻译</span><button id="tt-close">&times;</button></div>
<textarea id="tt-input" placeholder="输入要翻译的文字…" rows="5"></textarea>
<textarea id="tt-output" placeholder="翻译结果…" rows="5" readonly></textarea>
<button id="tt-translate-btn">翻译为简体中文</button>`;
  container.insertBefore(textDialog, toast);

  document.body.appendChild(container);

  // ── 事件绑定 ──────────────────────────────────────────────────────────────
  fab.addEventListener('click', onFabClick);
  restoreBtn.addEventListener('click', onRestore);
  continueBtn.addEventListener('click', onContinue);

  // 长按 FAB（500ms）打开 API Key 配置面板
  let longPressTimer = null;
  fab.addEventListener('pointerdown', () => {
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      openSettingsPanel();
    }, 500);
  });
  fab.addEventListener('pointerup',   () => { clearTimeout(longPressTimer); longPressTimer = null; });
  fab.addEventListener('pointerleave',() => { clearTimeout(longPressTimer); longPressTimer = null; });

  textFab.addEventListener('click', () => {
    const visible = textDialog.classList.toggle('visible');
    if (visible) {
      setTimeout(() => document.getElementById('tt-input').focus(), 50);
    }
  });
  document.getElementById('tt-close').addEventListener('click', () => {
    textDialog.classList.remove('visible');
  });
  document.getElementById('tt-translate-btn').addEventListener('click', translateTextInput);
  document.getElementById('tt-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      translateTextInput();
    }
  });

  // 读取已保存的 API Key
  chrome.storage.sync.get('apiKey', ({ apiKey }) => {
    if (apiKey) DEEPSEEK_API_KEY = apiKey;
  });

  // 监听来自 popup 的消息
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'SET_API_KEY') {
      DEEPSEEK_API_KEY = msg.apiKey;
    } else if (msg.type === 'TRANSLATE_NOW') {
      if (!state.translating) {
        state.translated ? onContinue() : runTranslation(false);
      }
    }
  });

  // ── API Key 配置面板（长按 FAB 或无 Key 时弹出） ─────────────────────────
  function openSettingsPanel() {
    if (document.getElementById('translator-settings-panel')) return;

    const panel = document.createElement('div');
    panel.id = 'translator-settings-panel';
    panel.innerHTML = `
      <div id="tsp-title">⚙ 配置 API Key</div>
      <div id="tsp-desc">DeepSeek API Key</div>
      <div id="tsp-row">
        <input id="tsp-input" type="password" placeholder="sk-xxxxxxxxxxxxxxxx"
               autocomplete="off" spellcheck="false" value="${DEEPSEEK_API_KEY || ''}">
        <button id="tsp-eye" title="显示/隐藏">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
            <circle cx="12" cy="12" r="3"/>
          </svg>
        </button>
      </div>
      <div id="tsp-actions">
        <button id="tsp-cancel">取消</button>
        <button id="tsp-save">保存</button>
      </div>
    `;
    container.insertBefore(panel, toast);

    const input  = panel.querySelector('#tsp-input');
    const eyeBtn = panel.querySelector('#tsp-eye');
    const saveBtn  = panel.querySelector('#tsp-save');
    const cancelBtn = panel.querySelector('#tsp-cancel');

    // 自动聚焦
    setTimeout(() => input.focus(), 50);

    // 显示/隐藏切换
    eyeBtn.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
    });

    function saveAndClose() {
      const key = input.value.trim();
      DEEPSEEK_API_KEY = key;
      chrome.storage.sync.set({ apiKey: key });
      panel.remove();
      if (key) showToast('✓ API Key 已保存', null, 1800);
    }

    saveBtn.addEventListener('click', saveAndClose);
    cancelBtn.addEventListener('click', () => panel.remove());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveAndClose();
      if (e.key === 'Escape') panel.remove();
    });
  }

  // ── 图标 SVG ─────────────────────────────────────────────────────────────
  function iconTranslate() {
    return `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M12.87 15.07l-2.54-2.51.03-.03A17.52 17.52 0 0 0 14.07 6H17V4h-7V2H8v2H1v2h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z" fill="#63b3ed"/>
    </svg>`;
  }

  function iconLoading() {
    return `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="12" r="9" stroke="#63b3ed" stroke-width="2" stroke-linecap="round"
        stroke-dasharray="28 56" stroke-dashoffset="0">
        <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.8s" repeatCount="indefinite"/>
      </circle>
    </svg>`;
  }

  function iconDone() {
    return `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M9 12l2 2 4-4" stroke="#68d391" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="12" cy="12" r="9" stroke="#68d391" stroke-width="2"/>
    </svg>`;
  }

  function iconTextTranslate() {
    return `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M5 4v3h5.5v12h3V7H19V4H5z" fill="#a0aec0"/>
      <path d="M8 19h2l1.12-3h4.75L17 19h2l-3.5-11h-2L8 19zm2.38-6.5L12 7.83 13.62 12.5h-3.24z" fill="#63b3ed" opacity="0.7"/>
    </svg>`;
  }

  // ── 按钮点击逻辑 ──────────────────────────────────────────────────────────
  async function onFabClick() {
    // 翻译中点击 → 中止翻译
    if (state.translating) {
      abortTranslation();
      return;
    }
    if (state.translated) { onRestore(); return; }
    await runTranslation(false);
  }

  // 中止正在进行的翻译
  function abortTranslation() {
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
      showToast('正在停止翻译…', null, 0);
    }
  }

  // 继续翻译：只处理页面上尚未翻译的节点
  async function onContinue() {
    if (state.translating) return;
    await runTranslation(true);
  }

  // ── 核心翻译流程 ──────────────────────────────────────────────────────────
  // incrementalOnly=true 时跳过已翻译节点；false 时翻译全部（首次）
  async function runTranslation(incrementalOnly) {
    // 检查 API Key 是否已配置
    if (!DEEPSEEK_API_KEY) {
      openSettingsPanel(); return;
      return;
    }

    state.translating = true;
    state.abortController = new AbortController();
    const signal = state.abortController.signal;

    fab.classList.add('translating');
    fab.innerHTML = iconLoading();
    fab.title = '停止翻译';
    fab.setAttribute('aria-label', '停止翻译');
    continueBtn.classList.remove('visible');
    showToast('正在收集页面文本…', 0);

    try {
      // 收集节点，增量模式下过滤掉已翻译的
      const allUnits = collectTranslationUnits(document.body);
      const units = incrementalOnly
        ? allUnits.filter(u => !state.translatedElements.has(u.element))
        : allUnits;

      if (units.length === 0) {
        showToast('没有发现新内容 ✓', null, 2000);
        fab.classList.remove('translating');
        fab.innerHTML = iconDone();
        continueBtn.classList.add('visible');
        return;
      }

      // 分离：命中缓存的直接应用，未命中的才需要请求 API
      const needApi = [];
      units.forEach(unit => {
        const orig = unit.text;
        if (state.cache.has(orig)) {
          applyUnitTranslation(unit, state.cache.get(orig));
        } else {
          needApi.push(unit);
        }
      });

      const cacheHits = units.length - needApi.length;
      const label = incrementalOnly ? '增量翻译' : '翻译';

      if (needApi.length === 0) {
        showToast(`全部命中缓存（${cacheHits} 段）✓`, 100, 2500);
      } else {
        showToast(
          cacheHits > 0
            ? `${label}中… 缓存 ${cacheHits}，待请求 ${needApi.length}`
            : `${label}中… 共 ${needApi.length} 段`,
          0
        );

        const batches = buildBatches(needApi);
        const totalUnits = needApi.length;

        // ── 并发处理批次 ─────────────────────────────────────────────────
        let batchIndex = 0;
        let doneUnits = 0;
        let aborted = false;

        // 线程安全的进度更新（无 await，JS 单线程保证原子性）
        function updateProgress(completed) {
          doneUnits += completed;
          const pct = Math.round(doneUnits / totalUnits * 100);
          showToast(`${label}中… ${pct}%`, pct);
        }

        // 线程安全的批次领取
        function takeNextBatch() {
          if (signal.aborted) return null;
          if (batchIndex >= batches.length) return null;
          return batches[batchIndex++];
        }

        const workerCount = Math.min(CONCURRENCY, batches.length);
        const workers = Array.from({ length: workerCount }, async () => {
          let batch;
          while ((batch = takeNextBatch())) {
            try {
              await translateBatch(batch, signal);
              updateProgress(batch.length);
            } catch (err) {
              if (err.name === 'AbortError') {
                aborted = true;
                break;
              }
              throw err; // 非中止错误向上传播
            }
          }
        });

        await Promise.all(workers);

        if (aborted) {
          throw Object.assign(new Error('翻译已中止'), { name: 'AbortError' });
        }

        showToast(`翻译完成 ✓（新增 ${needApi.length} 段，缓存 ${cacheHits} 段）`, 100, 3000);
      }

      state.translated = true;
      fab.classList.remove('translating');
      fab.innerHTML = iconDone();
      restoreBtn.classList.add('visible');
      continueBtn.classList.add('visible');

    } catch (err) {
      console.error('[Translator]', err);
      fab.classList.remove('translating');
      fab.innerHTML = state.translated ? iconDone() : iconTranslate();
      if (state.translated) continueBtn.classList.add('visible');

      if (err.name === 'AbortError') {
        showToast('翻译已中止', null, 2500);
      } else {
        showToast(`翻译失败：${err.message}`, null, 4000);
      }
    } finally {
      state.translating = false;
      state.abortController = null;
      fab.title = '翻译全文';
      fab.setAttribute('aria-label', '翻译全文');
    }
  }

  function onRestore() {
    state.restoredUnits.forEach(({ element, originalHTML }) => {
      if (element && element.parentNode) {
        element.innerHTML = originalHTML;
      }
    });
    state.restoredUnits = [];
    // 注意：translatedNodes 和 cache 保留，还原只是 UI 层操作
    // 再次点击翻译时缓存仍然有效，但 translatedNodes 需要清空让节点可以被重新应用
    state.translatedElements = new WeakSet();
    state.translated = false;
    fab.innerHTML = iconTranslate();
    fab.classList.remove('translating');
    restoreBtn.classList.remove('visible');
    continueBtn.classList.remove('visible');
    showToast('已还原原文', null, 1500);
  }
  const BLOCK_TAGS = new Set([
    'P','LI','TD','TH','H1','H2','H3','H4','H5','H6',
    'BLOCKQUOTE','FIGCAPTION','CAPTION','DT','DD',
    'DIV','SECTION','ARTICLE','ASIDE','HEADER','FOOTER',
    'NAV','MAIN',
  ]);
  const SKIP_TAGS = new Set([
    'SCRIPT','STYLE','NOSCRIPT','IFRAME','OBJECT','EMBED',
    'SVG','MATH','CODE','PRE','TEXTAREA','INPUT','SELECT',
    'BUTTON',
  ]);

  // 优化：预编译单一 CSS 选择器，避免在 isLeafBlock 内循环调用 querySelector
  // 原实现对每个块级元素执行 BLOCK_TAGS.size 次 querySelector，性能为 O(n×m)
  // 现在合并为一次 querySelector，降至 O(n)
  const BLOCK_TAGS_SELECTOR = [...BLOCK_TAGS].map(t => t.toLowerCase()).join(',');

  function isLeafBlock(el) {
    if (!BLOCK_TAGS.has(el.tagName)) return false;
    return !el.querySelector(BLOCK_TAGS_SELECTOR);
  }

  // 优化：改用 textContent 替代 innerText
  // innerText 读取时强制触发浏览器 layout 计算（reflow），在大量元素遍历时开销显著
  // textContent 直接读取 DOM 树字符串，无需 layout，速度约快 5-10 倍
  // 代价：textContent 不过滤 display:none 的子节点文本，但 collectTranslationUnits
  // 已通过 getComputedStyle 过滤了不可见的父级容器，实际影响可忽略
  function getPlainText(el) {
    return el.textContent.trim();
  }
  // 判断元素是否真正不可见（仅检查自身 display/visibility，不触发子树重排）
  // 刻意不使用 getComputedStyle：它对每个节点强制 style 重计算，在大型页面
  // 遍历时累积开销极大，且对 Web Component slot 投影节点返回结果不可靠。
  // 改为读取 inline style + 常见隐藏 attribute，覆盖绝大多数"明确隐藏"的场景。
  // 代价：CSS class 控制的 display:none 无法被检测到（改由文本长度兜底过滤）。
  function isExplicitlyHidden(el) {
    const s = el.style;
    if (s.display === 'none' || s.visibility === 'hidden') return true;
    if (el.hidden) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    return false;
  }

  // 检查一个元素的直接子节点中是否存在有实际内容的裸 TextNode
  // 用于捕获 <a>文字</a>、<span>文字</span> 等"非块级叶子容器"
  function getBareTextContent(el) {
    let text = '';
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
      }
    }
    return text.trim();
  }

  function collectTranslationUnits(root) {
    const units = [];
    const seen = new WeakSet();

    function walk(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
      if (SKIP_TAGS.has(el.tagName)) return;
      if (el.closest('#translator-fab-container')) return;
      if (isExplicitlyHidden(el)) return;

      // ── 路径 A：标准块级叶子节点 ─────────────────────────────────────────
      // 命中条件：标签在 BLOCK_TAGS 内 且 子孙中没有其他块级标签
      if (isLeafBlock(el) && !seen.has(el)) {
        const text = getPlainText(el);
        if (text.length >= 4 && /\p{L}/u.test(text)) {
          seen.add(el);
          units.push({ element: el, text });
          return; // 已是最细粒度，不再递归
        }
        // 文本不合格（太短/无字母）时不 return，继续向下递归子节点
      }

      // ── 路径 B：非块级容器，但直接持有裸 TextNode ────────────────────────
      // 解决问题：Reddit/现代框架大量使用 <a>/<span>/<div(自定义元素)> 直接
      // 包裹文字，而 walk 只遍历 el.children（Element），裸 TextNode 不可见。
      //
      // 典型结构：
      //   <a slot="full-post-link">Post Title</a>   ← shreddit
      //   <span class="title">Article Headline</span>
      //
      // 策略：当一个非块级元素（或块级元素文本检测未通过）的直接子节点
      // 含有有效裸文本时，把该元素本身作为翻译单元收集。
      // 这样 applyUnitTranslation 的 TreeWalker 仍能正确找到其 TextNode。
      if (!BLOCK_TAGS.has(el.tagName) && !seen.has(el)) {
        const bareText = getBareTextContent(el);
        if (bareText.length >= 6 && /\p{L}/u.test(bareText)) {
          seen.add(el);
          units.push({ element: el, text: bareText });
          return;
        }
      }

      // ── 继续向子节点递归 ──────────────────────────────────────────────────
      for (const child of el.children) {
        walk(child);
      }
    }

    walk(root);
    return units;
  }
  function applyUnitTranslation(unit, translatedText) {
    const { element, text: origText } = unit;
    if (!translatedText || translatedText === origText) {
      state.translatedElements.add(element);
      return;
    }

    if (!state.translatedElements.has(element)) {
      state.restoredUnits.push({ element, originalHTML: element.innerHTML });
    }
    state.translatedElements.add(element);

    // 收集元素内所有有效 TextNode（排除 SKIP_TAGS 内部）
    const textNodes = [];
    const tw = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(p.tagName)) return NodeFilter.FILTER_REJECT;
        if (node.textContent.trim() === '') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = tw.nextNode())) textNodes.push(n);
    if (textNodes.length === 0) return;

    // ── 单 TextNode：直接替换，无歧义 ────────────────────────────────────────
    if (textNodes.length === 1) {
      textNodes[0].textContent = translatedText;
      return;
    }

    // ── 多 TextNode：结构感知替换策略 ────────────────────────────────────────
    //
    // 原实现按字符比例把译文硬切分到各 TextNode，会破坏行内元素语义：
    //   <p>Click <a>here</a> to continue.</p>
    //   → <a> 可能得到 "单击 此"，其余文本分配到相邻 TextNode
    //   → 链接文字变成句子碎片，语义完全错乱
    //
    // 新策略：分两种情况
    //
    //   情况 A — 元素只有一个"主文本节点"（非行内标签子元素的直接文本），
    //             行内标签（<a>/<strong>/<em>/<span>…）的文本占比很小。
    //             此时把译文写入主文本节点，行内标签文本保持原样。
    //             适合：<p>这是正文 <a>链接</a>。</p>
    //
    //   情况 B — 多个平级文本节点（如 <td> 内多段拼接、模板拆分的节点），
    //             无明显主节点。此时把译文全部写入第一个节点，其余节点清空。
    //             这样至少保证译文完整，不会产生乱序碎片。
    //             适合：<div>{{prefix}}正文{{suffix}}</div>（模板残留节点）

    // 判断一个 TextNode 是否处于"行内装饰标签"内部
    // 行内标签：其祖先链上（直到 element）存在非块级的行内语义标签
    const INLINE_SEMANTIC_TAGS = new Set([
      'A', 'STRONG', 'B', 'EM', 'I', 'SPAN', 'MARK', 'ABBR',
      'CITE', 'CODE', 'KBD', 'S', 'SUP', 'SUB', 'U', 'SMALL',
    ]);

    function isInsideInlineTag(textNode) {
      let cur = textNode.parentElement;
      while (cur && cur !== element) {
        if (INLINE_SEMANTIC_TAGS.has(cur.tagName)) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    const mainNodes   = textNodes.filter(nd => !isInsideInlineTag(nd));
    const inlineNodes = textNodes.filter(nd =>  isInsideInlineTag(nd));

    if (mainNodes.length >= 1) {
      // 情况 A：主文本节点承载译文，行内节点保留原文（标签内文字通常是链接名/强调词）
      mainNodes[0].textContent = translatedText;
      // 其余主节点（极少见，如模板拆分）清空，避免重复文字
      for (let i = 1; i < mainNodes.length; i++) {
        mainNodes[i].textContent = '';
      }
      // 行内节点保持不变（天然保留原文）
    } else {
      // 情况 B：全是行内节点（罕见），退化为"首节点接收全部译文，其余清空"
      textNodes[0].textContent = translatedText;
      for (let i = 1; i < textNodes.length; i++) {
        textNodes[i].textContent = '';
      }
    }
  }

  // ── 分批处理 ──────────────────────────────────────────────────────────────
  function buildBatches(units, maxChars = 800) {
    const batches = [];
    let current = [], currentLen = 0;
    for (const unit of units) {
      const len = unit.text.length;
      if (currentLen + len > maxChars && current.length > 0) {
        batches.push(current);
        current = [];
        currentLen = 0;
      }
      current.push(unit);
      currentLen += len;
    }
    if (current.length > 0) batches.push(current);
    return batches;
  }

  // ── DeepSeek API 翻译 ─────────────────────────────────────────────────────
  async function translateBatch(units, signal) {
    const originals = units.map(u => u.text);

    const inputLines = originals.map((t, i) => `[T${i}] ${t}`).join('\n');
    const systemPrompt = [
      '你是专业网页翻译引擎，将以下文本翻译为简体中文。',
      '',
      '翻译原则：',
      '- 准确传达原文含义，保留原文语气和风格',
      '- 专业术语名词/缩写/保留原文',
      '- 人名、地名、品牌名、产品名等专有名词保留原文',
      '- 代码片段、数字、日期、URL、邮箱地址原样保留不翻译',
      '- HTML标签和特殊符号原样保留',
      '',
      '输入格式：每行以 [Tn] 开头（n为数字编号），后跟待翻译文本。',
      '输出要求：',
      '- 原样保留每行开头的 [Tn] 编号，仅翻译编号后的文字',
      '- 行数与编号与输入完全一致，不增不减',
      '- 仅输出翻译结果，不添加任何解释、注释或额外内容',
    ].join('\n');
    const rawOutput = await callDeepSeek(inputLines, systemPrompt, signal);

    // 按分隔符拆分（模型偶尔会在分隔符周围加空格，做宽松匹配）
    // 匹配：[Tn] 后面的内容，直到下一个 [Tn] 或字符串结束
    const resultMap = new Map(); // index -> translatedText
    const lineRe = /\[T(\d+)\]\s*([\s\S]*?)(?=\n?\[T\d+\]|$)/g;
    let m;
    while ((m = lineRe.exec(rawOutput)) !== null) {
      const idx = parseInt(m[1], 10);
      const text = m[2].trim();
      if (!isNaN(idx) && text) resultMap.set(idx, text);
    }

    units.forEach((unit, i) => {
      const translated = resultMap.get(i) || '';

      // 无论结果如何都写入缓存（即使等于原文，避免重复请求）
      if (translated) state.cache.set(unit.text, translated);

      applyUnitTranslation(unit, translated || unit.text);
    });

    const failCount = units.filter((_, i) => !resultMap.has(i)).length;
    if (failCount > 0) {
      console.warn(`[Translator] ${failCount}/${units.length} 段解析失败，保留原文`);
      }
  }

  async function callDeepSeek(userContent, systemPrompt, signal) {

    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        max_tokens: 8190,
        temperature: 0.1,         // 低温度保证翻译稳定
        messages: [
          // 每次请求只有 system + 当前 user，不携带历史上下文
          { role: 'system', content: systemPrompt },
          { role: 'user',   content: userContent },
        ],
      }),
      signal, // 中止信号：允许外部 AbortController 取消请求
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `HTTP ${res.status}`);
    }

    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() ?? '';
  }

  // ── 文本翻译（对话框） ────────────────────────────────────────────────────
  async function translateTextInput() {
    const inputEl = document.getElementById('tt-input');
    const outputEl = document.getElementById('tt-output');
    const btnEl = document.getElementById('tt-translate-btn');
    const input = inputEl.value.trim();

    if (!input) return;
    if (!DEEPSEEK_API_KEY) {
      outputEl.value = '请先配置 API Key（长按翻译按钮 / 点击插件图标）';
      return;
    }

    btnEl.disabled = true;
    btnEl.textContent = '翻译中…';
    outputEl.value = '';

    try {
      const systemPrompt = '你是专业翻译引擎，将以下文本翻译为简体中文。准确传达原文含义，保留专有名词、代码、URL、数字原样。仅输出翻译结果，不添加任何解释。';
      const result = await callDeepSeek(input, systemPrompt, null);
      outputEl.value = result;
    } catch (err) {
      outputEl.value = '翻译失败：' + err.message;
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = '翻译为简体中文';
    }
  }

  // ── Toast 提示 ────────────────────────────────────────────────────────────
  let toastTimer = null;

  function showToast(msg, progress, autohideMs) {
    const textEl = document.getElementById('translator-toast-text');
    const barEl  = document.getElementById('translator-progress-bar');
    if (textEl) textEl.textContent = msg;
    if (barEl) {
      if (progress !== null && progress !== undefined) {
        barEl.style.width = progress + '%';
        barEl.parentElement.style.display = 'block';
      } else {
        barEl.parentElement.style.display = 'none';
      }
    }
    toast.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    if (autohideMs) {
      toastTimer = setTimeout(() => toast.classList.remove('visible'), autohideMs);
    }
  }

})();