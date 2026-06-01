# 一键全文翻译

Chrome 浏览器扩展（Manifest V3），在页面右下角添加悬浮按钮，一键调用 DeepSeek API 将整页外文翻译为简体中文。无需构建工具，纯 JS/CSS/HTML，直接加载为 Chrome 解压扩展。

## 功能

- **整页翻译** — 点击右下角悬浮按钮，自动收集页面可见文本并发翻译
- **增量翻译** — 翻译完成后可「继续翻译」页面动态新增的内容（如无限滚动加载的部分）
- **还原原文** — 一键恢复翻译前的页面 HTML，不影响页面原始结构
- **文本翻译** — 悬浮按钮上方的小号图标，弹出对话框支持手动输入文字即时翻译
- **缓存复用** — 相同原文命中缓存，避免重复请求 API
- **支持中止** — 翻译过程中再次点击按钮可中止当前任务

## 安装

1. 打开 Chrome，访问 `chrome://extensions`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本项目根目录
4. 扩展图标即出现在浏览器工具栏

## 使用方式

### 配置 API Key

首次使用需先配置 DeepSeek API Key：

- **方式一**：点击浏览器工具栏的扩展图标，在弹窗中填入 API Key
- **方式二**：在任意页面长按右下角悬浮按钮（约 0.5 秒），弹出配置面板

API Key 通过 `chrome.storage.sync` 存储，会同步到同一 Google 账号的其他 Chrome 实例。

### 翻译页面

1. 打开任意包含外文内容的网页
2. 点击右下角 🌐 悬浮按钮，开始翻译
3. 翻译完成后按钮变为 ✓ 状态，同时显示「还原原文」和「继续翻译」按钮
4. 再次点击可还原为原文

### 文本翻译

1. 点击悬浮按钮上方的 📝 小图标
2. 弹出对话框，在上方文本框输入外文
3. 点击「翻译为简体中文」按钮（或按 Ctrl+Enter）
4. 翻译结果显示在下方文本框

## 项目结构

```
├── manifest.json    # 扩展清单（MV3，content_script 覆盖所有 URL）
├── popup.html       # 扩展弹窗（API Key 配置 + 触发翻译）
├── popup.js         # 弹窗逻辑（读写 chrome.storage，消息 content script）
├── content.js       # 内容脚本（悬浮按钮、文本收集、翻译调度、DOM 替换）
├── content.css      # 内容脚本样式（按钮、Toast、对话框、配置面板）
└── icons/
    └── icon.png     # 扩展图标
```

## 技术说明

- **API**：`https://api.deepseek.com/chat/completions`，模型 `deepseek-v4-flash`
- **并发**：4 个 worker 并行处理翻译批次，每个批次约 800 字符
- **权限**：仅需 `activeTab`、`scripting`、`storage`，网络请求仅限 `api.deepseek.com`
- **隔离**：所有注入 DOM 元素使用 `translator-` 前缀，避免与页面冲突；content script 通过 IIFE 防止全局污染
- **无构建**：无 `package.json`、无 `node_modules`，直接加载运行
