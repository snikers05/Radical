
// ==UserScript==
// @name         RADICAL 8.0 Glass Pro
// @namespace    https://github.com/snikers05/Radical
// @version      8.0.0
// @description  GitHub Edition: remote config, text replacement and Glass UI
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/snikers05/Radical/main/radical.user.js
// @downloadURL  https://raw.githubusercontent.com/snikers05/Radical/main/radical.user.js
// ==/UserScript==

(() => {
  'use strict';

  if (window.__RADICAL_80__) return;
  window.__RADICAL_80__ = true;

  const VERSION = '8.0.0';
  const CONFIG_URL =
    'https://raw.githubusercontent.com/snikers05/Radical/main/Config.json';

  const KEY = 'RADICAL_8_' + location.origin;
  const CONFIG_CACHE = 'RADICAL_8_CONFIG_CACHE';

  const defaults = {
    rules: [],
    history: [],
    hidden: false,
    theme: 'dark',
    panelX: 12,
    panelY: 70,
    remoteSettings: {
      panel: {
        width: 360,
        maxHeight: 620
      },
      appearance: {
        opacity: 0.91,
        blur: 24,
        borderRadius: 20
      },
      gestures: {
        twoFingerDoubleTap: true,
        selectionMode: true
      },
      behavior: {
        autoApply: true,
        saveHistory: true,
        historyLimit: 100
      }
    }
  };

  function loadLocal() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      return {
        ...defaults,
        ...saved,
        rules: Array.isArray(saved.rules) ? saved.rules : [],
        history: Array.isArray(saved.history) ? saved.history : [],
        remoteSettings: defaults.remoteSettings
      };
    } catch {
      return { ...defaults };
    }
  }

  const state = loadLocal();
  const originals = new WeakMap();
  const lastWritten = new WeakMap();

  let remoteConfig = null;
  let remoteRules = [];
  let panel, contentBox, statusBox;
  let activeTab = 'home';
  let selectedText = '';
  let observer = null;
  let lastTwoFingerTap = 0;
  let twoFingerStart = null;
  let twoFingerMoved = false;

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (error) {
      console.warn('RADICAL: local save failed', error);
    }
  }

  function getSetting(path, fallback) {
    let value = remoteConfig?.settings;
    for (const part of path.split('.')) {
      value = value?.[part];
    }
    return value === undefined || value === null ? fallback : value;
  }

  function applyRemoteConfig(config) {
    if (!config || typeof config !== 'object') {
      throw new Error('Неверный формат конфигурации');
    }

    if (config.app !== 'RADICAL') {
      throw new Error('Неверное имя приложения');
    }

    remoteConfig = config;
    remoteRules = Array.isArray(config.rules)
      ? config.rules.filter(r =>
          r && typeof r.from === 'string' && r.from.length > 0
        )
      : [];

    state.theme = getSetting('theme', 'dark') === 'light'
      ? 'light'
      : 'dark';

    state.remoteSettings = {
      panel: {
        width: getSetting('panel.width', 360),
        maxHeight: getSetting('panel.maxHeight', 620)
      },
      appearance: {
        opacity: getSetting('appearance.opacity', 0.91),
        blur: getSetting('appearance.blur', 24),
        borderRadius: getSetting('appearance.borderRadius', 20)
      },
      gestures: {
        twoFingerDoubleTap:
          getSetting('gestures.twoFingerDoubleTap', true),
        selectionMode:
          getSetting('gestures.selectionMode', true)
      },
      behavior: {
        autoApply: getSetting('behavior.autoApply', true),
        saveHistory: getSetting('behavior.saveHistory', true),
        historyLimit: getSetting('behavior.historyLimit', 100)
      }
    };

    save();
    applyTheme();
    renderAll(true);
    draw();

    showStatus('Конфигурация GitHub загружена');
  }

  async function loadRemoteConfig(force = false) {
    showStatus('Загрузка конфигурации GitHub...');

    try {
      const response = await fetch(
        CONFIG_URL + '?t=' + Date.now(),
        {
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        }
      );

      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }

      const config = await response.json();
      applyRemoteConfig(config);

      try {
        localStorage.setItem(CONFIG_CACHE, JSON.stringify({
          time: Date.now(),
          config
        }));
      } catch {}

      return true;
    } catch (error) {
      console.warn('RADICAL GitHub:', error);

      if (!force) {
        try {
          const cached = JSON.parse(
            localStorage.getItem(CONFIG_CACHE) || 'null'
          );

          if (cached?.config) {
            applyRemoteConfig(cached.config);
            showStatus('Используется сохранённая конфигурация');
            return true;
          }
        } catch {}
      }

      showStatus('GitHub недоступен. Используются локальные настройки.');
      return false;
    }
  }

  function safeTextNode(node) {
    if (!node || !node.parentElement) return false;

    const parent = node.parentElement;
    if (!parent.isConnected) return false;

    if (parent.closest(
      'script,style,noscript,textarea,input,select,option,' +
      'button,iframe,svg,canvas,code,pre,' +
      '[contenteditable="true"],[data-radical-ignore]'
    )) return false;

    const sensitive = [
      'password', 'passwd', 'payment', 'checkout', 'bank',
      'card-number', 'cvv', 'cvc', 'otp', 'verification',
      'security-code', 'transaction', 'receipt', 'invoice',
      'wallet', 'iban', 'account-number', 'kyc'
    ];

    let el = parent;

    while (el && el !== document.body) {
      const info = (
        (el.id || '') + ' ' +
        (typeof el.className === 'string' ? el.className : '') + ' ' +
        (el.getAttribute('name') || '') + ' ' +
        (el.getAttribute('autocomplete') || '') + ' ' +
        (el.getAttribute('type') || '')
      ).toLowerCase();

      if (sensitive.some(word => info.includes(word))) return false;
      el = el.parentElement;
    }

    return true;
  }

  function getOriginal(node) {
    if (!originals.has(node)) {
      originals.set(node, node.nodeValue);
    }

    const current = node.nodeValue;
    const last = lastWritten.get(node);

    if (last !== undefined && current !== last) {
      originals.set(node, current);
    }

    return originals.get(node);
  }

  function applyRules(text) {
    let result = text;
    const rules = [...remoteRules, ...state.rules];

    for (const rule of rules) {
      if (!rule || rule.enabled === false || !rule.from) continue;

      try {
        const escaped = rule.from.replace(
          /[.*+?^${}()|[\]\\]/g,
          '\\$&'
        );

        const flags = rule.caseSensitive ? 'g' : 'gi';
        result = result.replace(
          new RegExp(escaped, flags),
          rule.to ?? ''
        );
      } catch (error) {
        console.warn('RADICAL rule:', error);
      }
    }

    return result;
  }

  function renderNode(node, force = false) {
    if (!safeTextNode(node)) return;

    const original = getOriginal(node);
    if (typeof original !== 'string') return;

    const changed = applyRules(original);

    if (force || node.nodeValue !== changed) {
      node.nodeValue = changed;
      lastWritten.set(node, changed);
    }
  }

  function renderAll(force = false) {
    if (!document.body) return;

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    );

    const nodes = [];
    let node;

    while ((node = walker.nextNode())) {
      if (safeTextNode(node)) nodes.push(node);
    }

    nodes.forEach(n => renderNode(n, force));
  }

  function addHistory(from, to) {
    if (getSetting('behavior.saveHistory', true) === false) return;

    state.history.unshift({
      from,
      to,
      time: new Date().toLocaleString()
    });

    const limit = Math.max(
      1,
      Math.min(500, Number(getSetting('behavior.historyLimit', 100)) || 100)
    );

    state.history = state.history.slice(0, limit);
    save();
  }

  function showStatus(message) {
    if (!statusBox) return;
    statusBox.textContent = message;
    statusBox.style.display = 'block';
  }

  function addRule(from, to, caseSensitive = false) {
    from = String(from ?? '');
    to = String(to ?? '');

    if (!from.trim()) {
      showStatus('Введите текст для замены');
      return;
    }

    const existing = state.rules.find(
      r => r.from === from &&
      !!r.caseSensitive === !!caseSensitive
    );

    if (existing) {
      existing.to = to;
      existing.enabled = true;
    } else {
      state.rules.push({
        id: Date.now() + Math.random(),
        from,
        to,
        caseSensitive,
        enabled: true
      });
    }

    addHistory(from, to);
    save();
    renderAll(true);
    draw();
    showStatus('Локальное правило сохранено');
  }

  function makeButton(text, action, extra = '') {
    const button = document.createElement('button');
    button.className = 'rad-btn ' + extra;
    button.textContent = text;
    button.addEventListener('click', action);
    return button;
  }

  function makeInput(placeholder, value = '') {
    const input = document.createElement('input');
    input.className = 'rad-input';
    input.placeholder = placeholder;
    input.value = value;
    return input;
  }

  function setSelectionMode(enabled) {
    if (enabled &&
        getSetting('gestures.selectionMode', true) === false) {
      showStatus('Режим выбора отключён в GitHub');
      return;
    }

    state.selectionMode = !!enabled;
    save();
    draw();
    showStatus(enabled
      ? 'Нажми на текст страницы'
      : 'Режим выбора выключен');
  }

  function wordAtPoint(x, y) {
    let range = null;

    if (document.caretRangeFromPoint) {
      range = document.caretRangeFromPoint(x, y);
    } else if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(x, y);
      if (pos) {
        range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    }

    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) {
      return null;
    }

    const node = range.startContainer;
    if (!safeTextNode(node)) return null;

    const text = node.nodeValue || '';
    let offset = range.startOffset;

    if (!text.length) return null;
    if (offset >= text.length) offset = text.length - 1;

    const isWord = char => /[\p{L}\p{N}_.,:@%+\-/]/u.test(char);

    if (!isWord(text[offset]) && offset > 0 && isWord(text[offset - 1])) {
      offset--;
    }

    if (!isWord(text[offset])) return null;

    let start = offset;
    let end = offset + 1;

    while (start > 0 && isWord(text[start - 1])) start--;
    while (end < text.length && isWord(text[end])) end++;

    return text.slice(start, end).trim() || null;
  }

  function pickText(x, y) {
    if (!state.selectionMode || state.hidden) return;

    const value = wordAtPoint(x, y);

    if (!value) {
      showStatus('Не удалось выбрать текст. Нажми точнее.');
      return;
    }

    selectedText = value;
    state.selectionMode = false;
    save();
    activeTab = 'home';
    draw();

    const input = panel.querySelector('#rad-from');
    if (input) input.value = value;

    showStatus('Выбран текст: ' + value);
  }

  function hidePanel() {
    state.hidden = true;
    state.selectionMode = false;
    save();
    updateVisibility();
  }

  function showPanel() {
    state.hidden = false;
    save();
    updateVisibility();
    draw();
  }

  function togglePanel() {
    if (state.hidden) showPanel();
    else hidePanel();
  }

  function updateVisibility() {
    if (panel) panel.style.display = state.hidden ? 'none' : 'flex';
  }

  function drawHome() {
    const wrap = document.createElement('div');
    wrap.className = 'rad-section';

    const heading = document.createElement('div');
    heading.className = 'rad-heading';
    heading.textContent = 'Главная';

    const description = document.createElement('div');
    description.className = 'rad-muted';
    description.textContent = 'RADICAL 8.0 · GitHub Edition';

    const mode = makeButton(
      state.selectionMode ? 'Режим выбора: ВКЛ' : 'Режим выбора: ВЫКЛ',
      () => setSelectionMode(!state.selectionMode),
      state.selectionMode ? 'rad-active' : ''
    );

    const from = makeInput('Что заменить', selectedText);
    from.id = 'rad-from';

    const to = makeInput('На что заменить');
    to.id = 'rad-to';

    const caseLabel = document.createElement('label');
    caseLabel.className = 'rad-check';

    const caseCheck = document.createElement('input');
    caseCheck.type = 'checkbox';

    caseLabel.append(caseCheck, document.createTextNode('Учитывать регистр'));

    const add = makeButton('Добавить замену', () => {
      addRule(from.value, to.value, caseCheck.checked);
      selectedText = '';
    }, 'rad-primary');

    const stats = document.createElement('div');
    stats.className = 'rad-stats';
    stats.textContent =
      'Локальных правил: ' + state.rules.length +
      ' · GitHub правил: ' + remoteRules.length;

    wrap.append(heading, description, mode, from, to, caseLabel, add, stats);
    return wrap;
  }

  function drawRules() {
    const wrap = document.createElement('div');
    wrap.className = 'rad-section';

    const heading = document.createElement('div');
    heading.className = 'rad-heading';
    heading.textContent = 'Локальные замены';
    wrap.appendChild(heading);

    if (!state.rules.length) {
      const empty = document.createElement('div');
      empty.className = 'rad-muted';
      empty.textContent = 'Локальных правил пока нет.';
      wrap.appendChild(empty);
    }

    state.rules.forEach((rule, index) => {
      const item = document.createElement('div');
      item.className = 'rad-rule';

      const info = document.createElement('div');
      info.className = 'rad-rule-info';

      const oldText = document.createElement('div');
      oldText.className = 'rad-rule-old';
      oldText.textContent = rule.from;

      const newText = document.createElement('div');
      newText.className = 'rad-rule-new';
      newText.textContent = '→ ' + (rule.to || '(пусто)');

      const actions = document.createElement('div');
      actions.className = 'rad-rule-actions';

      const enabled = makeButton(
        rule.enabled === false ? 'ВЫКЛ' : 'ВКЛ',
        () => {
          rule.enabled = rule.enabled === false;
          save();
          renderAll(true);
          draw();
        },
        rule.enabled === false ? '' : 'rad-active'
      );

      const edit = makeButton('Изменить', () => {
        const newFrom = prompt('Что заменить?', rule.from);
        if (newFrom === null || !newFrom.trim()) return;

        const newTo = prompt('На что заменить?', rule.to);
        if (newTo === null) return;

        rule.from = newFrom;
        rule.to = newTo;
        save();
        renderAll(true);
        draw();
      });

      const remove = makeButton('Удалить', () => {
        if (!confirm('Удалить правило?')) return;
        state.rules.splice(index, 1);
        save();
        renderAll(true);
        draw();
      }, 'rad-danger');

      info.append(oldText, newText);
      actions.append(enabled, edit, remove);
      item.append(info, actions);
      wrap.appendChild(item);
    });

    const remoteInfo = document.createElement('div');
    remoteInfo.className = 'rad-hint';
    remoteInfo.textContent =
      'Правила из GitHub редактируются в Config.json.';
    wrap.appendChild(remoteInfo);

    return wrap;
  }

  function drawHistory() {
    const wrap = document.createElement('div');
    wrap.className = 'rad-section';

    const heading = document.createElement('div');
    heading.className = 'rad-heading';
    heading.textContent = 'История';
    wrap.appendChild(heading);

    if (!state.history.length) {
      const empty = document.createElement('div');
      empty.className = 'rad-muted';
      empty.textContent = 'История пока пустая.';
      wrap.appendChild(empty);
    }

    state.history.forEach(entry => {
      const item = document.createElement('div');
      item.className = 'rad-history-item';

      const change = document.createElement('div');
      change.textContent = entry.from + ' → ' + entry.to;

      const time = document.createElement('div');
      time.className = 'rad-muted';
      time.textContent = entry.time || '';

      item.append(change, time);
      wrap.appendChild(item);
    });

    wrap.appendChild(makeButton('Очистить историю', () => {
      if (!confirm('Очистить историю?')) return;
      state.history = [];
      save();
      draw();
    }, 'rad-danger'));

    return wrap;
  }

  function drawSettings() {
    const wrap = document.createElement('div');
    wrap.className = 'rad-section';

    const heading = document.createElement('div');
    heading.className = 'rad-heading';
    heading.textContent = 'Настройки';

    const theme = makeButton(
      state.theme === 'dark' ? 'Тема: тёмная' : 'Тема: светлая',
      () => {
        state.theme = state.theme === 'dark' ? 'light' : 'dark';
        save();
        applyTheme();
        draw();
      }
    );

    const refresh = makeButton('Загрузить настройки GitHub', async () => {
      await loadRemoteConfig(true);
    }, 'rad-primary');

    const apply = makeButton('Применить все правила', () => {
      renderAll(true);
      showStatus('Правила применены');
    });

    const version = document.createElement('div');
    version.className = 'rad-hint';
    version.textContent =
      'Версия: ' + VERSION +
      ' · Конфигурация: ' +
      (remoteConfig?.version || 'не загружена');

    const configLink = document.createElement('a');
    configLink.href =
      'https://github.com/snikers05/Radical/blob/main/Config.json';
    configLink.target = '_blank';
    configLink.rel = 'noopener noreferrer';
    configLink.textContent = 'Открыть Config.json на GitHub';
    configLink.className = 'rad-link';

    const codeLink = document.createElement('a');
    codeLink.href =
      'https://github.com/snikers05/Radical/blob/main/radical.user.js';
    codeLink.target = '_blank';
    codeLink.rel = 'noopener noreferrer';
    codeLink.textContent = 'Открыть основной код на GitHub';
    codeLink.className = 'rad-link';

    wrap.append(
      heading, theme, refresh, apply, version, configLink, codeLink
    );

    return wrap;
  }

  function draw() {
    if (!contentBox) return;

    contentBox.replaceChildren();

    let content;

    if (activeTab === 'home') content = drawHome();
    if (activeTab === 'rules') content = drawRules();
    if (activeTab === 'history') content = drawHistory();
    if (activeTab === 'settings') content = drawSettings();

    if (content) contentBox.appendChild(content);

    updateTabStyles();
    updateVisibility();
  }

  let tabsElement;

  function updateTabStyles() {
    if (!tabsElement) return;

    tabsElement.querySelectorAll('.rad-tab').forEach(button => {
      button.classList.toggle(
        'active',
        button.dataset.tab === activeTab
      );
    });
  }

  function applyTheme() {
    if (panel) panel.dataset.theme = state.theme;
  }

  function createPanel() {
    const style = document.createElement('style');

    style.textContent = `
      #radical-panel {
        position:fixed;
        z-index:2147483646;
        top:${Number.isFinite(state.panelY) ? state.panelY : 70}px;
        left:${Number.isFinite(state.panelX) ? state.panelX : 12}px;
        width:min(${Number(getSetting('panel.width',360))}px,calc(100vw - 24px));
        max-height:min(${Number(getSetting('panel.maxHeight',620))}px,calc(100dvh - 90px));
        display:flex;
        flex-direction:column;
        overflow:hidden;
        color:#f5f6fa;
        background:rgba(18,20,29,${Number(getSetting('appearance.opacity',.91))});
        border:1px solid rgba(255,255,255,.14);
        border-radius:${Number(getSetting('appearance.borderRadius',20))}px;
        box-shadow:0 18px 60px rgba(0,0,0,.42);
        backdrop-filter:blur(${Number(getSetting('appearance.blur',24))}px);
        -webkit-backdrop-filter:blur(${Number(getSetting('appearance.blur',24))}px);
        font:14px -apple-system,BlinkMacSystemFont,sans-serif;
        touch-action:pan-y;
      }
      #radical-panel[data-theme="light"] {
        color:#171923;
        background:rgba(248,249,252,.96);
      }
      #radical-header {
        display:flex;
        align-items:center;
        justify-content:space-between;
        padding:14px 15px;
        background:rgba(255,255,255,.055);
        cursor:grab;
        user-select:none;
        -webkit-user-select:none;
      }
      .rad-brand {font-size:17px;font-weight:800;letter-spacing:1.4px}
      .rad-version {margin-left:7px;font-size:10px;opacity:.55}
      .rad-close {
        width:30px;height:30px;border:0;border-radius:10px;
        color:inherit;background:rgba(255,255,255,.1);font-size:18px
      }
      #radical-tabs {
        display:grid;grid-template-columns:repeat(4,1fr);
        gap:5px;padding:9px 10px
      }
      .rad-tab {
        padding:9px 3px;border:0;border-radius:10px;color:inherit;
        background:rgba(255,255,255,.055);font-size:11px
      }
      .rad-tab.active {
        background:linear-gradient(135deg,#725cff,#a45dff);color:white
      }
      #radical-content {
        overflow:auto;padding:0 12px 12px;overscroll-behavior:contain
      }
      .rad-section {display:flex;flex-direction:column;gap:10px}
      .rad-heading {font-size:19px;font-weight:750;margin:4px 0}
      .rad-muted {opacity:.62;font-size:12px;line-height:1.4}
      .rad-hint {
        padding:10px;border-radius:11px;background:rgba(130,110,255,.12);
        font-size:12px;line-height:1.4
      }
      .rad-input {
        box-sizing:border-box;width:100%;min-height:43px;
        border:1px solid rgba(255,255,255,.13);border-radius:11px;
        padding:10px 12px;color:inherit;background:rgba(255,255,255,.075);
        outline:none;font:14px -apple-system,sans-serif
      }
      .rad-input:focus {border-color:#9877ff}
      .rad-btn {
        min-height:34px;padding:8px 11px;border:1px solid rgba(255,255,255,.1);
        border-radius:10px;color:inherit;background:rgba(255,255,255,.075);
        font:12px -apple-system,sans-serif
      }
      .rad-primary {
        min-height:43px;border:0;
        background:linear-gradient(135deg,#725cff,#a45dff);
        color:white;font-weight:700
      }
      .rad-active {
        background:rgba(56,190,135,.2);
        border-color:rgba(56,220,155,.35)
      }
      .rad-danger {color:#ff8585}
      .rad-check {display:flex;align-items:center;gap:8px;font-size:12px}
      .rad-stats {opacity:.65;font-size:12px;padding:6px 0}
      .rad-rule,.rad-history-item {
        padding:11px;border:1px solid rgba(255,255,255,.09);
        border-radius:12px;background:rgba(255,255,255,.035)
      }
      .rad-rule-info {overflow-wrap:anywhere;margin-bottom:9px}
      .rad-rule-old {font-weight:700}
      .rad-rule-new {margin-top:4px;color:#a995ff}
      .rad-rule-actions {display:flex;flex-wrap:wrap;gap:6px}
      .rad-history-item {overflow-wrap:anywhere}
      #radical-status {
        display:none;margin:0 12px 9px;padding:9px 11px;
        border-radius:10px;background:rgba(119,96,255,.17);
        font-size:12px;line-height:1.4
      }
      .rad-link {color:#a995ff;font-size:12px;text-decoration:none}
      #radical-footer {padding:8px 12px;text-align:center;opacity:.42;font-size:10px}
    `;

    document.documentElement.appendChild(style);

    panel = document.createElement('div');
    panel.id = 'radical-panel';
    panel.dataset.theme = state.theme;

    const header = document.createElement('div');
    header.id = 'radical-header';

    const brand = document.createElement('div');
    brand.textContent = 'RADICAL ';

    const version = document.createElement('span');
    version.className = 'rad-version';
    version.textContent = VERSION;
    brand.appendChild(version);

    const close = document.createElement('button');
    close.className = 'rad-close';
    close.textContent = '×';
    close.title = 'Закрыть';
    close.addEventListener('click', hidePanel);

    header.append(brand, close);

    tabsElement = document.createElement('div');
    tabsElement.id = 'radical-tabs';

    const tabData = [
      ['home', 'Главная'],
      ['rules', 'Замены'],
      ['history', 'История'],
      ['settings', 'Настройки']
    ];

    tabData.forEach(([id, title]) => {
      const button = document.createElement('button');
      button.className = 'rad-tab';
      button.textContent = title;
      button.dataset.tab = id;
      button.addEventListener('click', () => {
        activeTab = id;
        draw();
      });
      tabsElement.appendChild(button);
    });

    statusBox = document.createElement('div');
    statusBox.id = 'radical-status';

    contentBox = document.createElement('div');
    contentBox.id = 'radical-content';

    const footer = document.createElement('div');
    footer.id = 'radical-footer';
    footer.textContent = 'RADICAL · GitHub Edition';

    panel.append(header, tabsElement, statusBox, contentBox, footer);
    document.documentElement.appendChild(panel);

    let drag = null;

    header.addEventListener('touchstart', event => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];

      drag = {
        x: touch.clientX,
        y: touch.clientY,
        left: panel.offsetLeft,
        top: panel.offsetTop
      };
    }, { passive: true });

    header.addEventListener('touchmove', event => {
      if (!drag || event.touches.length !== 1) return;

      const touch = event.touches[0];

      panel.style.left = Math.max(
        0,
        Math.min(innerWidth - panel.offsetWidth,
          drag.left + touch.clientX - drag.x)
      ) + 'px';

      panel.style.top = Math.max(
        0,
        Math.min(innerHeight - 80,
          drag.top + touch.clientY - drag.y)
      ) + 'px';
    }, { passive: true });

    header.addEventListener('touchend', () => {
      if (!drag) return;

      state.panelX = panel.offsetLeft;
      state.panelY = panel.offsetTop;
      save();
      drag = null;
    }, { passive: true });

    draw();
  }

  document.addEventListener('touchend', event => {
    if (!state.selectionMode || state.hidden) return;
    if (event.changedTouches.length !== 1) return;

    const target = event.target;
    if (target?.closest?.('#radical-panel')) return;

    const touch = event.changedTouches[0];
    pickText(touch.clientX, touch.clientY);
  }, { passive: true });

  document.addEventListener('pointerup', event => {
    if (!state.selectionMode || state.hidden) return;
    if (event.pointerType === 'touch') return;

    if (event.target?.closest?.('#radical-panel')) return;
    pickText(event.clientX, event.clientY);
  }, true);

  document.addEventListener('touchstart', event => {
    if (!getSetting('gestures.twoFingerDoubleTap', true)) return;
    if (event.touches.length !== 2) return;
    if (event.target?.closest?.('#radical-panel')) return;

    const a = event.touches[0];
    const b = event.touches[1];

    twoFingerStart = {
      time: Date.now(),
      x1: a.clientX,
      y1: a.clientY,
      x2: b.clientX,
      y2: b.clientY
    };

    twoFingerMoved = false;
  }, { passive: true, capture: true });

  document.addEventListener('touchmove', event => {
    if (!twoFingerStart || event.touches.length !== 2) return;

    const a = event.touches[0];
    const b = event.touches[1];

    const distance = Math.max(
      Math.hypot(a.clientX - twoFingerStart.x1,
                 a.clientY - twoFingerStart.y1),
      Math.hypot(b.clientX - twoFingerStart.x2,
                 b.clientY - twoFingerStart.y2)
    );

    if (distance > 18) twoFingerMoved = true;
  }, { passive: true, capture: true });

  document.addEventListener('touchend', event => {
    if (!twoFingerStart || event.touches.length !== 0) return;

    const duration = Date.now() - twoFingerStart.time;
    const valid = !twoFingerMoved && duration < 350;

    twoFingerStart = null;
    twoFingerMoved = false;

    if (!valid) return;

    const now = Date.now();

    if (now - lastTwoFingerTap < 500) {
      lastTwoFingerTap = 0;
      togglePanel();
    } else {
      lastTwoFingerTap = now;
    }
  }, { passive: true, capture: true });

  function startObserver() {
    if (!document.body || observer) return;

    observer = new MutationObserver(records => {
      if (getSetting('behavior.autoApply', true) === false) return;

      for (const record of records) {
        if (record.type === 'characterData') {
          renderNode(record.target);
        }

        if (record.type === 'childList') {
          record.addedNodes.forEach(added => {
            if (added.nodeType === Node.TEXT_NODE) {
              renderNode(added);
            } else if (added.nodeType === Node.ELEMENT_NODE) {
              const walker = document.createTreeWalker(
                added,
                NodeFilter.SHOW_TEXT
              );

              const nodes = [];
              let node;

              while ((node = walker.nextNode())) nodes.push(node);
              nodes.forEach(n => renderNode(n));
            }
          });
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  async function init() {
    createPanel();
    applyTheme();
    renderAll(true);
    startObserver();

    await loadRemoteConfig();
    updateVisibility();
  }

  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }

})();
