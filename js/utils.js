/*
  ============================================================================
  CLEAR PATH LEDGER — Shared Utilities & Constants (js/utils.js)
  ============================================================================
  Loaded first via <script defer>. Creates a single namespace `window.CPL`
  so all modules share helpers cleanly without polluting the global scope,
  while staying 100% compatible with local file:// folders, PC, and Android.
  ============================================================================
*/
(() => {
  'use strict';

  const CPL = (window.CPL = window.CPL || {});

  // -------------------------------------------------------------------------
  // 1. Config & Defaults
  // -------------------------------------------------------------------------
  const APP_VERSION = '2.24.9';
  const SCHEMA_VERSION = 2; // Relational schema (8 flat ID-based tables + integer cents)
  const DB_NAME = 'clear_path_ledger_v2';
  const DB_VERSION = 2;
  const LS_FALLBACK_KEY = 'clear_path_ledger_v2_fallback';
  const PAGE_SIZE = 150; // Progressive rendering chunk size for large transaction lists

  const DEFAULT_ACCOUNTS = ['Checking', 'Savings', 'Cash'];

  // Starter 3-level hierarchy seeded on first visit or after a full data reset
  const DEFAULT_TREE = [
    {
      name: 'Food',
      subcategories: [
        { name: 'Groceries', items: ['Supermarket'] },
        { name: 'Dining', items: ['Restaurants'] },
        { name: 'Coffee', items: ['Cafes'] }
      ]
    },
    {
      name: 'Housing',
      subcategories: [
        { name: 'Rent & Mortgage', items: ['Rent'] },
        { name: 'Utilities', items: ['Electricity', 'Internet'] }
      ]
    },
    {
      name: 'Transport',
      subcategories: [
        { name: 'Vehicle', items: ['Fuel', 'Rego & Insurance'] },
        { name: 'Transit', items: ['Public Transit'] }
      ]
    },
    {
      name: 'Personal',
      subcategories: [
        { name: 'Living', items: ['Shopping', 'Health'] },
        { name: 'Leisure', items: ['Entertainment'] }
      ]
    },
    {
      name: 'Income',
      subcategories: [
        { name: 'Earnings', items: ['Salary', 'Other'] }
      ]
    }
  ];

  // Default circle icon styling for transactions (black border & letter on white background)
  const DEFAULT_VENDOR_STYLE = {
    border: '#000000',
    bg: '#ffffff',
    text: '#000000'
  };

  const DEFAULT_SETTINGS = {
    currency: '$',
    density: 'normal', // 'compact' | 'normal'
    showNotes: false,
    txShowFullCategory: false,
    useShortAccountNames: false,
    searchAmounts: true,
    budgetViewMode: 'standard', // 'minimal' | 'standard' | 'descriptions' | 'details'
    budgetChartCollapsed: false,
    budgetAccountsCollapsed: false,
    budgetSort: 'manual', // 'manual' | 'alpha' | 'amount'
    accountSort: 'manual', // 'manual' | 'alpha' | 'amount'
    defaultIncomeCents: 0,
    budgetsCustomized: false,
    vendorStyles: {} // { [lowercaseVendorName]: { name, border, bg, text } }
  };

  // Harmonious light-mode palette for the Budget Breakdown donut & bar chart
  const CHART_COLORS = [
    '#134e4a', '#2563eb', '#d97706', '#7c3aed',
    '#059669', '#dc2626', '#0891b2', '#db2777',
    '#4f46e5', '#65a30d'
  ];

  const CHECK_ICON_SVG =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  const NOTE_ICON_SVG =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';

  // -------------------------------------------------------------------------
  // 2. Cached Intl Formatters (created ONCE for fast list rendering)
  // -------------------------------------------------------------------------
  const moneyFmt = new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const dateFmt = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const dateWeekdayFmt = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  const monthShortFmt = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });

  // -------------------------------------------------------------------------
  // 3. Integer-Cents Money Math & Formatting
  // -------------------------------------------------------------------------
  /*
    WHY STORE AND CALCULATE MONEY IN INTEGER CENTS?
    JavaScript uses IEEE-754 floating-point numbers where 0.1 + 0.2 === 0.30000000000000004.
    Storing exact integer cents (e.g. $12.34 -> 1234) directly in IndexedDB means
    summing thousands of transactions never drifts by a cent or shows "-$0.00".
  */
  function toCents(dollars) {
    const n = Number(dollars);
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }

  function centsToFixed(cents) {
    const safe = Math.round(Number(cents) || 0);
    return (safe / 100).toFixed(2);
  }

  /*
    Safe Arithmetic Formula Parser (zero eval / zero Function):
    Supports +, -, *, /, ×, ÷, parentheses (...), unary +/-, decimals, and optional leading '='.
    Example: "=120 + 45.50" -> 165.5, "(1200 + 300) / 12" -> 125.
    Returns { ok, value, isFormula }. Rounds cleanly to cents via formulaToCents().
  */
  function evalMathFormula(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return { ok: true, value: 0, isFormula: false };
    const hadEq = s.startsWith('=');
    if (hadEq) s = s.slice(1).trim();
    // Normalize unicode operators and strip commas/spaces/currency symbols
    s = s.replace(/×/g, '*').replace(/÷/g, '/').replace(/[,$\s€£¥]/g, '');
    if (!s) return { ok: true, value: 0, isFormula: hadEq };

    const isFormula = hadEq || /[+*/()]/.test(s) || s.slice(1).includes('-');

    // Tokenize numbers & operators strictly (reject any unexpected characters)
    const tokens = [];
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if ((ch >= '0' && ch <= '9') || ch === '.') {
        let numStr = '';
        let dots = 0;
        while (i < s.length && ((s[i] >= '0' && s[i] <= '9') || s[i] === '.')) {
          if (s[i] === '.') dots++;
          if (dots > 1) return { ok: false, value: 0, isFormula };
          numStr += s[i++];
        }
        const n = Number(numStr);
        if (!Number.isFinite(n)) return { ok: false, value: 0, isFormula };
        tokens.push({ type: 'num', val: n });
      } else if ('+-*/()'.includes(ch)) {
        tokens.push({ type: ch });
        i++;
      } else {
        return { ok: false, value: 0, isFormula };
      }
    }

    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function parseExpr() {
      let left = parseTerm();
      while (peek() && (peek().type === '+' || peek().type === '-')) {
        const op = consume().type;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parseUnary();
      while (peek() && (peek().type === '*' || peek().type === '/')) {
        const op = consume().type;
        const right = parseUnary();
        if (op === '/') {
          if (right === 0) return NaN;
          left = left / right;
        } else {
          left = left * right;
        }
      }
      return left;
    }

    function parseUnary() {
      if (peek() && (peek().type === '+' || peek().type === '-')) {
        const op = consume().type;
        const val = parseUnary();
        return op === '-' ? -val : val;
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (!tok) return NaN;
      if (tok.type === 'num') {
        consume();
        return tok.val;
      }
      if (tok.type === '(') {
        consume();
        const val = parseExpr();
        if (!peek() || peek().type !== ')') return NaN;
        consume();
        return val;
      }
      return NaN;
    }

    const result = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(result)) {
      return { ok: false, value: 0, isFormula };
    }
    return { ok: true, value: result, isFormula };
  }

  function formulaToCents(raw) {
    const res = evalMathFormula(raw);
    return res.ok ? Math.round(res.value * 100) : 0;
  }

  // Converts a fixed amount in cents (per week, month, or year) into monthly integer cents.
  // Weekly uses 365.25 days/year (365.25 / 7 ≈ 52.1786 weeks/year) divided by 12 months (= ×365.25÷84).
  function fixedToMonthlyCents(amountCents, period = 'month') {
    const cents = Math.round(Number(amountCents) || 0);
    if (period === 'week') return Math.round((cents * 365.25) / 84);
    if (period === 'year') return Math.round(cents / 12);
    return cents;
  }

  function formatMoneyCents(cents, { showSign = false, type = null, currency = null } = {}) {
    const cur = currency ?? (CPL.state?.settings?.currency || '$');
    const intCents = Math.round(Number(cents) || 0);
    const absText = moneyFmt.format(Math.abs(intCents) / 100);
    if (type === 'expense') return `-${cur}${absText}`;
    if (type === 'income') return `+${cur}${absText}`;
    if (intCents < 0) return `-${cur}${absText}`;
    if (showSign && intCents > 0) return `+${cur}${absText}`;
    return `${cur}${absText}`;
  }

  function formatIncomePct(allocCents, manualIncomeCents) {
    if (!manualIncomeCents || manualIncomeCents <= 0 || !allocCents) return '';
    const pct = (allocCents / manualIncomeCents) * 100;
    if (pct > 0 && pct < 0.1) return '<0.1%';
    return `${Number(pct.toFixed(1))}%`;
  }

  // -------------------------------------------------------------------------
  // 4. Dates, IDs, XSS Escaping & DOM Utilities
  // -------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);

  function debounce(fn, ms) {
    let timer = null;
    const debounced = (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn(...args);
      }, ms);
    };
    debounced.cancel = () => {
      clearTimeout(timer);
      timer = null;
    };
    return debounced;
  }

  // Single-pass XSS escaping for safe innerHTML template strings
  const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
  }

  // Readable prefixed IDs (e.g. "tx_a1b2c3d4", "bud_...") make JSON backups & debugging easy to inspect
  function generateId(prefix = 'id') {
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
        : Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    return `${prefix}_${rand}`;
  }

  // Local 'YYYY-MM-DD' date string (alphabetical order === chronological order)
  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function currentMonthISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  // Validates strict calendar 'YYYY-MM' (months 01..12 only)
  function isValidYearMonth(ym) {
    return typeof ym === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym);
  }

  function compareAlpha(a, b) {
    return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
  }

  function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, (m - 1) + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function formatDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
    const [y, m, d] = iso.split('-').map(Number);
    return dateFmt.format(new Date(y, m - 1, d));
  }

  function formatDateWithWeekday(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || 'No date';
    const [y, m, d] = iso.split('-').map(Number);
    return dateWeekdayFmt.format(new Date(y, m - 1, d));
  }

  function formatDayMonth(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
    const [, mm, dd] = iso.split('-');
    return `${dd}/${mm}`;
  }

  function formatMonthLabel(ym, short = false) {
    const [y, m] = ym.split('-').map(Number);
    if (!y || !m) return ym;
    return (short ? monthShortFmt : monthLongFmt).format(new Date(y, m - 1, 1));
  }

  function monthDateBounds(ym) {
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return {
      from: `${ym}-01`,
      to: `${ym}-${String(lastDay).padStart(2, '0')}`
    };
  }

  function compareTransactionsDesc(a, b) {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (b.createdAt || 0) - (a.createdAt || 0);
  }

  // Accepts either plain strings or { value, label } objects for clean ID-backed <select> dropdowns
  function setSelectOptions(el, items, { emptyLabel = null, extraOptions = [], value = '' } = {}) {
    const parts = [];
    const validValues = new Set();

    for (const opt of extraOptions) {
      parts.push(`<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`);
      validValues.add(opt.value);
    }
    if (emptyLabel !== null) {
      parts.push(`<option value="">${escapeHtml(emptyLabel)}</option>`);
      validValues.add('');
    }
    for (const item of items) {
      const val = typeof item === 'string' ? item : item.value;
      const lbl = typeof item === 'string' ? item : item.label;
      parts.push(`<option value="${escapeHtml(val)}">${escapeHtml(lbl)}</option>`);
      validValues.add(val);
    }

    el.innerHTML = parts.join('');
    el.value = validValues.has(value) ? value : (el.options[0]?.value ?? '');
    return el.value;
  }

  let toastTimer = null;
  function showToast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  const openModalDialogs = new Set();
  let modalLockedScrollY = 0;
  let scrollRestoreRafId = null;

  function getPageScrollY() {
    if (openModalDialogs.size > 0) return modalLockedScrollY;
    if (typeof window.scrollY === 'number') return window.scrollY;
    return document.documentElement?.scrollTop || document.body?.scrollTop || 0;
  }

  // Stamps exact measured heights onto newly-rendered content-visibility:auto groups while visible,
  // preventing off-screen date/category groups above scrollY from collapsing to fallback size on Save/Tab switch
  function lockIntrinsicHeights(mainWrap) {
    if (!mainWrap || typeof mainWrap.querySelectorAll !== 'function') return;
    const groups = mainWrap.querySelectorAll('.tx-date-group, .budget-group');
    if (!groups.length) return;
    const heights = [];
    for (const el of groups) {
      const h = typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect().height
        : (el.offsetHeight || 0);
      heights.push(h);
    }
    for (let i = 0; i < groups.length; i++) {
      const h = Math.ceil(heights[i]);
      if (h > 0 && groups[i].style) {
        const val = `auto ${h}px`;
        if (typeof groups[i].style.setProperty === 'function') {
          groups[i].style.setProperty('contain-intrinsic-size', val);
        } else {
          groups[i].style.containIntrinsicSize = val;
        }
      }
    }
  }

  // Restores vertical scroll accurately even when newly-rendered content-visibility:auto groups sit above targetY
  function restoreScrollPosition(targetY) {
    if (scrollRestoreRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRestoreRafId);
      scrollRestoreRafId = null;
    }
    const y = Math.max(0, Number(targetY) || 0);
    const mainWrap = typeof document.querySelector === 'function' ? document.querySelector('.main-wrap') : null;
    if (mainWrap) mainWrap.classList.toggle('is-restoring-scroll', y > 0);
    if (mainWrap && y > 0) lockIntrinsicHeights(mainWrap);
    if (typeof window.scrollTo === 'function') window.scrollTo(0, y);
    if (mainWrap && y > 0) {
      if (typeof requestAnimationFrame === 'function') {
        scrollRestoreRafId = requestAnimationFrame(() => {
          scrollRestoreRafId = null;
          mainWrap.classList.remove('is-restoring-scroll');
          if (typeof window.scrollTo === 'function') window.scrollTo(0, y);
        });
      } else {
        mainWrap.classList.remove('is-restoring-scroll');
      }
    }
  }

  function lockBackgroundScroll() {
    modalLockedScrollY = typeof window.scrollY === 'number'
      ? window.scrollY
      : (document.documentElement?.scrollTop || document.body?.scrollTop || 0);
    const docEl = document.documentElement;
    const body = document.body;
    if (docEl?.classList) docEl.classList.add('modal-open');
    if (body?.classList) {
      const scrollbarW =
        typeof window.innerWidth === 'number' && typeof docEl?.clientWidth === 'number'
          ? Math.max(0, window.innerWidth - docEl.clientWidth)
          : 0;
      body.classList.add('modal-open');
      if (body.style) {
        body.style.top = `-${modalLockedScrollY}px`;
        if (scrollbarW > 0) body.style.paddingRight = `${scrollbarW}px`;
      }
    }
  }

  function unlockBackgroundScroll({ restoreScroll = true } = {}) {
    const docEl = document.documentElement;
    const body = document.body;
    const savedY = modalLockedScrollY;
    if (docEl?.classList) docEl.classList.remove('modal-open');
    if (body?.classList) body.classList.remove('modal-open');
    if (body?.style) {
      body.style.top = '';
      body.style.paddingRight = '';
    }
    if (restoreScroll) restoreScrollPosition(savedY);
  }

  function openDialog(dialogEl) {
    if (!dialogEl) return;
    if (openModalDialogs.size === 0) lockBackgroundScroll();
    openModalDialogs.add(dialogEl);
    const bodyEl = typeof dialogEl.querySelector === 'function' ? dialogEl.querySelector('.modal-body') : null;
    if (bodyEl && typeof bodyEl.scrollTop === 'number') bodyEl.scrollTop = 0;
    if (!dialogEl.open && typeof dialogEl.showModal === 'function') dialogEl.showModal();
  }

  function closeDialog(dialogEl, { restoreScroll = true } = {}) {
    if (!dialogEl) return;
    const wasTracked = openModalDialogs.delete(dialogEl);
    const active = document.activeElement;
    if (active && typeof active.blur === 'function' && typeof dialogEl.contains === 'function' && dialogEl.contains(active)) {
      active.blur();
    }
    if (dialogEl.open && typeof dialogEl.close === 'function') dialogEl.close();
    if (wasTracked && openModalDialogs.size === 0) {
      unlockBackgroundScroll({ restoreScroll });
    }
  }

  function bindDialog(dialogEl, closeBtnIds, onClose) {
    for (const id of closeBtnIds) {
      $(id).addEventListener('click', () => closeDialog(dialogEl));
    }
    dialogEl.addEventListener('click', (e) => {
      if (e.target === dialogEl) closeDialog(dialogEl);
    });
    dialogEl.addEventListener('close', () => {
      const wasTracked = openModalDialogs.delete(dialogEl);
      if (wasTracked && openModalDialogs.size === 0) {
        unlockBackgroundScroll({ restoreScroll: true });
      }
      if (onClose) onClose();
    });
  }

  function startInlineRename(container, currentName, { onSave, onCancel, btnSize = 'btn-sm' }) {
    container.innerHTML = `
      <input type="text" class="input inline-rename-input" value="${escapeHtml(currentName)}" maxlength="40" aria-label="New name" />
      <div class="manage-item-actions">
        <button type="button" class="btn btn-primary ${btnSize}" data-inline="save">Save</button>
        <button type="button" class="btn btn-ghost ${btnSize}" data-inline="cancel">Cancel</button>
      </div>
    `;
    const input = container.querySelector('input');
    input.focus();
    input.select();

    const commit = () => onSave(input.value.trim());
    container.querySelector('[data-inline="save"]').addEventListener('click', commit);
    container.querySelector('[data-inline="cancel"]').addEventListener('click', onCancel);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        commit();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        onCancel();
      }
    });
  }

  function normalizeVendorKey(name) {
    return String(name || '').trim().toLowerCase();
  }

  function getVendorInitial(name) {
    const clean = String(name || '').trim();
    if (!clean) return '';
    return Array.from(clean)[0].toUpperCase();
  }

  function normalizeHexInput(val, { allowShort = true } = {}) {
    const raw = String(val || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw.toLowerCase()}`;
    if (allowShort && /^[0-9a-f]{3}$/i.test(raw)) {
      const expanded = raw.split('').map((ch) => ch + ch).join('');
      return `#${expanded.toLowerCase()}`;
    }
    return null;
  }

  function sanitizeHexColor(val, fallback) {
    return normalizeHexInput(val, { allowShort: true }) || fallback;
  }

  function sanitizeCurrencySymbol(raw, fallback = DEFAULT_SETTINGS.currency) {
    const clean = String(raw ?? '').replace(/[<>&"']/g, '').trim().slice(0, 5);
    return clean || fallback;
  }

  // Memoized pastel tint + soft border cache (accounts reuse only a few distinct hex colors)
  const accountTintCache = new Map();

  function getAccountTint(hex) {
    const clean = normalizeHexInput(hex, { allowShort: true });
    if (!clean) return null;
    if (accountTintCache.has(clean)) return accountTintCache.get(clean);
    const r = parseInt(clean.slice(1, 3), 16);
    const g = parseInt(clean.slice(3, 5), 16);
    const b = parseInt(clean.slice(5, 7), 16);
    const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    const mix = (tr, tg, tb, weight) =>
      `#${toHex(r * weight + tr * (1 - weight))}${toHex(g * weight + tg * (1 - weight))}${toHex(b * weight + tb * (1 - weight))}`;
    // Keep normal/dark hues at a gentle 12% tint; nudge already-pale hues slightly so they remain visible
    const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const bgWeight = luma > 0.75 ? 0.12 + ((luma - 0.75) / 0.25) * 0.45 : 0.12;
    const tint = {
      bg: mix(255, 255, 255, bgWeight),
      border: mix(226, 232, 240, 0.3),
      text: '#1e293b',
      accent: clean
    };
    if (accountTintCache.size > 128) accountTintCache.clear();
    accountTintCache.set(clean, tint);
    return tint;
  }

  function accountTintStyleAttr(hex, { includeText = true, includeLeftAccent = false } = {}) {
    const tint = getAccountTint(hex);
    if (!tint) return '';
    const parts = [`background-color:${tint.bg}`, `border-color:${tint.border}`];
    if (includeText) parts.push(`color:${tint.text}`);
    if (includeLeftAccent) parts.push(`border-left-color:${tint.accent}`);
    return ` style="${parts.join(';')}"`;
  }

  // Export onto window.CPL
  CPL.config = {
    APP_VERSION,
    SCHEMA_VERSION,
    DB_NAME,
    DB_VERSION,
    LS_FALLBACK_KEY,
    PAGE_SIZE,
    DEFAULT_ACCOUNTS,
    DEFAULT_TREE,
    DEFAULT_VENDOR_STYLE,
    DEFAULT_SETTINGS,
    CHART_COLORS,
    CHECK_ICON_SVG,
    NOTE_ICON_SVG
  };

  CPL.utils = {
    $,
    toCents,
    centsToFixed,
    evalMathFormula,
    formulaToCents,
    fixedToMonthlyCents,
    formatMoneyCents,
    formatIncomePct,
    debounce,
    escapeHtml,
    compareAlpha,
    normalizeVendorKey,
    getVendorInitial,
    normalizeHexInput,
    sanitizeHexColor,
    sanitizeCurrencySymbol,
    getAccountTint,
    accountTintStyleAttr,
    generateId,
    todayISO,
    currentMonthISO,
    isValidYearMonth,
    shiftMonth,
    formatDate,
    formatDateWithWeekday,
    formatDayMonth,
    formatMonthLabel,
    monthDateBounds,
    compareTransactionsDesc,
    setSelectOptions,
    showToast,
    getPageScrollY,
    restoreScrollPosition,
    openDialog,
    closeDialog,
    bindDialog,
    startInlineRename
  };
})();
