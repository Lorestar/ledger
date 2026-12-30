/*
  ============================================================================
  CLEAR PATH LEDGER — Relational Database & State Layer (js/db.js)
  ============================================================================
  CLEAN-SLATE RELATIONAL SCHEMA (IndexedDB v2 + localStorage Fallback):

  Instead of nesting everything inside one blob and linking transactions by
  copied text names, all data lives in 7 flat, ID-indexed tables:
    1. accounts       -> { id, name, shortName, color, sortOrder }
    2. categories     -> { id, name, description, sortOrder }
    3. subcategories  -> { id, categoryId, name, description, sortOrder }
    4. budgets        -> { id, subcategoryId, accountId, name, description,
                           allocType, allocPeriod, allocCents, allocPct,
                           defaultPrevCents, goalDate, goalAmountCents,
                           goalMonthlySpendCents, highlighted, sortOrder }
    5. months         -> { ym, incomeCents, prevBalancesCents: { [budgetId]: cents } }
    6. transactions   -> { id, date, type, amountCents, description, vendor,
                           accountId, coveredByAccountId, coveredDate,
                           categoryId, subcategoryId, budgetId, notes,
                           highlighted, transferOnly, createdAt, updatedAt }
    7. settings       -> { key, value }

  WHY THIS DESIGN IS SO MUCH CLEANER & FASTER:
    - Renaming an Account, Category, Sub-category, or Budget Item updates ONE
      single record (`record.name = newName`) — zero transaction rewrites!
    - Every money field is stored in exact integer cents (no float drift).
    - IndexedDB indexes on `date`, `accountId`, and `budgetId` keep queries tidy.
    - In-memory `Map` indexes (`CPL.idx`) give O(1) instant lookups across the UI.
  ============================================================================
*/
(() => {
  'use strict';

  const CPL = window.CPL;
  const { DB_NAME, DB_VERSION, LS_FALLBACK_KEY, DEFAULT_ACCOUNTS, DEFAULT_TREE, DEFAULT_VENDOR_STYLE, DEFAULT_SETTINGS } = CPL.config;
  const {
    generateId,
    showToast,
    todayISO,
    isValidYearMonth,
    compareAlpha,
    normalizeVendorKey,
    normalizeHexInput,
    sanitizeHexColor
  } = CPL.utils;

  const STORES = ['accounts', 'categories', 'subcategories', 'budgets', 'subbudgets', 'months', 'transactions', 'settings'];

  // -------------------------------------------------------------------------
  // 1. Application State (Single Source of Truth)
  // -------------------------------------------------------------------------
  const state = {
    activeView: 'transactions', // 'welcome' | 'transactions' | 'budgets' | 'data'
    viewScrollY: {}, // Independent saved scrollY per tab
    usingFallback: false,
    dataVersion: 0, // Bumped whenever relational tables change (invalidates memoized caches)

    // 8 Relational tables mirrored in memory
    accounts: [],
    categories: [],
    subcategories: [],
    budgets: [],
    subbudgets: [],
    months: [],
    transactions: [],
    settings: { ...DEFAULT_SETTINGS, vendorStyles: {} },

    // Budgets tab UI state
    budgetMonth: '',
    budgetHideZero: false,
    budgetOnlyHighlighted: false,
    budgetChartMode: 'category', // 'category' | 'subcategory' | 'account'
    budgetCollapsedCatIds: new Set(),
    budgetCollapsedSubBudgetIds: new Set(),
    budgetEdit: null,
    budgetEditSnapshot: null,
    confirmingBudgetDelete: false,
    confirmingRollover: false,

    // Transactions tab UI state
    filters: {
      query: '',
      accountIds: [],
      includeCovered: true,
      categoryIds: [],
      subcategoryIds: [],
      budgetIds: [],
      subBudgetIds: [],
      type: '',
      highlight: '', // '' | 'yes' | 'no'
      dateFrom: '',
      dateTo: ''
    },
    txVisibleLimit: CPL.config.PAGE_SIZE,
    rawExpanded: new Set(),

    // Modals & multi-select state
    editingTxId: null,
    formType: 'expense',
    confirmingTxDelete: false,
    selectionMode: false,
    selectedIds: new Set(),
    confirmingBulkDelete: false,
    pendingImport: null
  };

  // -------------------------------------------------------------------------
  // 2. O(1) In-Memory Relational Indexes
  // -------------------------------------------------------------------------
  const idx = {
    accountsById: new Map(),
    categoriesById: new Map(),
    subcategoriesById: new Map(),
    budgetsById: new Map(),
    budgetsByNameLower: new Map(),
    subBudgetsById: new Map(),
    monthsByYm: new Map(),
    txById: new Map(),
    subsByCatId: new Map(),
    budgetsBySubId: new Map(),
    subBudgetsByBudgetId: new Map(),
    // Pre-lowercased lookup maps avoid repeated .toLowerCase() allocations during search
    accountNamesLower: new Map(),
    accountShortsLower: new Map(),
    categoryNamesLower: new Map(),
    subcategoryNamesLower: new Map(),
    budgetNamesLower: new Map(),
    subBudgetNamesLower: new Map()
  };

  const byOrder = (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.name || '').localeCompare(b.name || '');

  // Rebuilds all O(1) lookup Maps and increments dataVersion to invalidate cached snapshots
  function rebuildIndexes() {
    state.accounts.sort(byOrder);
    state.categories.sort(byOrder);
    state.subcategories.sort(byOrder);
    state.budgets.sort(byOrder);
    state.subbudgets.sort(byOrder);

    idx.accountsById = new Map(state.accounts.map((a) => [a.id, a]));
    idx.categoriesById = new Map(state.categories.map((c) => [c.id, c]));
    idx.subcategoriesById = new Map(state.subcategories.map((s) => [s.id, s]));
    idx.budgetsById = new Map(state.budgets.map((b) => [b.id, b]));
    idx.subBudgetsById = new Map(state.subbudgets.map((sb) => [sb.id, sb]));
    idx.budgetsByNameLower = new Map();
    idx.budgetNamesLower = new Map();
    for (const b of state.budgets) {
      const k = String(b.name || '').trim().toLowerCase();
      if (k && !idx.budgetsByNameLower.has(k)) idx.budgetsByNameLower.set(k, b);
      idx.budgetNamesLower.set(b.id, k);
    }
    idx.subBudgetNamesLower = new Map(state.subbudgets.map((sb) => [sb.id, String(sb.name || '').trim().toLowerCase()]));
    idx.accountNamesLower = new Map(state.accounts.map((a) => [a.id, String(a.name || '').toLowerCase()]));
    idx.accountShortsLower = new Map(state.accounts.map((a) => [a.id, String(a.shortName || '').trim().toLowerCase()]));
    idx.categoryNamesLower = new Map(state.categories.map((c) => [c.id, String(c.name || '').toLowerCase()]));
    idx.subcategoryNamesLower = new Map(state.subcategories.map((s) => [s.id, String(s.name || '').toLowerCase()]));

    idx.monthsByYm = new Map(state.months.map((m) => [m.ym, m]));
    idx.txById = new Map(state.transactions.map((t) => [t.id, t]));

    idx.subsByCatId = new Map();
    for (const s of state.subcategories) {
      let arr = idx.subsByCatId.get(s.categoryId);
      if (!arr) {
        arr = [];
        idx.subsByCatId.set(s.categoryId, arr);
      }
      arr.push(s);
    }

    idx.budgetsBySubId = new Map();
    for (const b of state.budgets) {
      let arr = idx.budgetsBySubId.get(b.subcategoryId);
      if (!arr) {
        arr = [];
        idx.budgetsBySubId.set(b.subcategoryId, arr);
      }
      arr.push(b);
    }

    idx.subBudgetsByBudgetId = new Map();
    for (const sb of state.subbudgets) {
      let arr = idx.subBudgetsByBudgetId.get(sb.budgetId);
      if (!arr) {
        arr = [];
        idx.subBudgetsByBudgetId.set(sb.budgetId, arr);
      }
      arr.push(sb);
    }

    state.dataVersion++;
  }

  // O(1) display-name & color resolvers used everywhere in UI, Search, Raw Data, and CSV Export
  const getAccountName = (id) => idx.accountsById.get(id)?.name || '';
  const getAccountShortName = (id) => String(idx.accountsById.get(id)?.shortName || '').trim();
  const getAccountPillLabel = (id) => {
    const acc = idx.accountsById.get(id);
    if (!acc) return '';
    if (state.settings?.useShortAccountNames) {
      const short = String(acc.shortName || '').trim();
      if (short) return short;
    }
    return acc.name || '';
  };
  const getAccountColor = (id) => normalizeHexInput(idx.accountsById.get(id)?.color, { allowShort: true }) || '';
  const getCategoryName = (id) => idx.categoriesById.get(id)?.name || '';
  const getSubcategoryName = (id) => idx.subcategoriesById.get(id)?.name || '';
  const getBudgetName = (id) => idx.budgetsById.get(id)?.name || '';
  const getBudgetByName = (name) => idx.budgetsByNameLower.get(String(name || '').trim().toLowerCase()) || null;
  const getSubBudgetName = (id) => idx.subBudgetsById.get(id)?.name || '';

  function getSubcategoriesForCat(categoryId) {
    return idx.subsByCatId.get(categoryId) || [];
  }

  function getBudgetsForSub(subcategoryId) {
    return idx.budgetsBySubId.get(subcategoryId) || [];
  }

  function getSubBudgetsForBudget(budgetId) {
    return idx.subBudgetsByBudgetId.get(budgetId) || [];
  }

  function getSubBudgetByName(budgetId, name) {
    const target = String(name || '').trim().toLowerCase();
    if (!budgetId || !target) return null;
    return getSubBudgetsForBudget(budgetId).find((sb) => String(sb.name || '').trim().toLowerCase() === target) || null;
  }

  function getDefaultAccountId() {
    return state.accounts[0]?.id || '';
  }

  // -------------------------------------------------------------------------
  // 3. IndexedDB Engine + Automatic localStorage Fallback
  // -------------------------------------------------------------------------
  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        const tx = e.target.transaction;
        if (!db.objectStoreNames.contains('accounts')) {
          db.createObjectStore('accounts', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('categories')) {
          db.createObjectStore('categories', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('subcategories')) {
          const s = db.createObjectStore('subcategories', { keyPath: 'id' });
          s.createIndex('by_category', 'categoryId', { unique: false });
        }
        if (!db.objectStoreNames.contains('budgets')) {
          const b = db.createObjectStore('budgets', { keyPath: 'id' });
          b.createIndex('by_subcategory', 'subcategoryId', { unique: false });
          b.createIndex('by_account', 'accountId', { unique: false });
        }
        if (!db.objectStoreNames.contains('subbudgets')) {
          const sb = db.createObjectStore('subbudgets', { keyPath: 'id' });
          sb.createIndex('by_budget', 'budgetId', { unique: false });
        }
        if (!db.objectStoreNames.contains('months')) {
          db.createObjectStore('months', { keyPath: 'ym' });
        }
        if (!db.objectStoreNames.contains('transactions')) {
          const t = db.createObjectStore('transactions', { keyPath: 'id' });
          t.createIndex('by_date', 'date', { unique: false });
          t.createIndex('by_account', 'accountId', { unique: false });
          t.createIndex('by_budget', 'budgetId', { unique: false });
          t.createIndex('by_subbudget', 'subBudgetId', { unique: false });
        } else if (tx) {
          const t = tx.objectStore('transactions');
          if (!t.indexNames.contains('by_subbudget')) {
            t.createIndex('by_subbudget', 'subBudgetId', { unique: false });
          }
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open IndexedDB'));
      };
      req.onblocked = () => {
        dbPromise = null;
        reject(new Error('Database upgrade blocked by another open tab'));
      };
    });
    return dbPromise;
  }

  function idbReq(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function withTx(storeNames, mode, fn) {
    const db = await openDB();
    const tx = db.transaction(storeNames, mode);
    const result = fn(tx);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Database transaction aborted'));
    });
    return result;
  }

  function persistFallback() {
    try {
      localStorage.setItem(
        LS_FALLBACK_KEY,
        JSON.stringify({
          initialized: true,
          accounts: state.accounts,
          categories: state.categories,
          subcategories: state.subcategories,
          budgets: state.budgets,
          subbudgets: state.subbudgets,
          months: state.months,
          transactions: state.transactions,
          settings: state.settings
        })
      );
    } catch (err) {
      console.warn('localStorage fallback write failed:', err);
      throw err;
    }
  }

  // Centralized error boundary so a storage failure (e.g. disk full / private mode) warns the user cleanly
  async function persist(actionFn, errorMsg = 'Could not save changes locally') {
    try {
      await actionFn();
      return true;
    } catch (err) {
      console.error(errorMsg, err);
      showToast(errorMsg);
      return false;
    }
  }

  async function loadAll() {
    try {
      const db = await openDB();
      const tx = db.transaction(STORES, 'readonly');
      const [accounts, categories, subcategories, budgets, subbudgets, months, transactions, settingsRows] = await Promise.all(
        STORES.map((name) => idbReq(tx.objectStore(name).getAll()))
      );
      const settingsMap = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));
      return {
        initialized: Boolean(settingsMap.initialized),
        accounts,
        categories,
        subcategories,
        budgets,
        subbudgets,
        months,
        transactions,
        settings: settingsMap
      };
    } catch {
      state.usingFallback = true;
      try {
        const raw = localStorage.getItem(LS_FALLBACK_KEY);
        return raw ? JSON.parse(raw) : { initialized: false };
      } catch {
        return { initialized: false };
      }
    }
  }

  async function putMany(storeName, records) {
    const list = Array.isArray(records) ? records : [records];
    if (!list.length) return true;
    return persist(async () => {
      if (state.usingFallback) return persistFallback();
      await withTx(storeName, 'readwrite', (tx) => {
        const store = tx.objectStore(storeName);
        for (const rec of list) store.put(rec);
      });
    });
  }

  async function deleteMany(storeName, keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    if (!list.length) return true;
    return persist(async () => {
      if (state.usingFallback) return persistFallback();
      await withTx(storeName, 'readwrite', (tx) => {
        const store = tx.objectStore(storeName);
        for (const key of list) store.delete(key);
      });
    });
  }

  async function saveSetting(key, value) {
    return persist(async () => {
      if (state.usingFallback) return persistFallback();
      await withTx('settings', 'readwrite', (tx) => tx.objectStore('settings').put({ key, value }));
    });
  }

  async function saveSettings(entries) {
    const pairs = Array.isArray(entries) ? entries : Object.entries(entries || {});
    if (!pairs.length) return true;
    return persist(async () => {
      if (state.usingFallback) return persistFallback();
      await withTx('settings', 'readwrite', (tx) => {
        const store = tx.objectStore('settings');
        for (const [key, value] of pairs) store.put({ key, value });
      });
    });
  }

  async function runAtomic(storeNames, fn) {
    return persist(async () => {
      if (state.usingFallback) return persistFallback();
      await withTx(storeNames, 'readwrite', fn);
    });
  }

  async function replaceAll() {
    return persist(async () => {
      if (state.usingFallback) return persistFallback();
      await withTx(STORES, 'readwrite', (tx) => {
        for (const name of STORES) tx.objectStore(name).clear();
        for (const a of state.accounts) tx.objectStore('accounts').put(a);
        for (const c of state.categories) tx.objectStore('categories').put(c);
        for (const s of state.subcategories) tx.objectStore('subcategories').put(s);
        for (const b of state.budgets) tx.objectStore('budgets').put(b);
        for (const sb of state.subbudgets) tx.objectStore('subbudgets').put(sb);
        for (const m of state.months) tx.objectStore('months').put(m);
        for (const t of state.transactions) tx.objectStore('transactions').put(t);

        const settingsStore = tx.objectStore('settings');
        settingsStore.put({ key: 'initialized', value: true });
        for (const [key, value] of Object.entries(state.settings)) {
          settingsStore.put({ key, value });
        }
      });
    }, 'Could not write database to local storage');
  }

  // -------------------------------------------------------------------------
  // 4. Clean Seed & Record Sanitizers (Schema v2)
  // -------------------------------------------------------------------------
  function seedDefaults() {
    const accounts = DEFAULT_ACCOUNTS.map((name, i) => ({
      id: generateId('acc'),
      name,
      shortName: '',
      color: '',
      sortOrder: i
    }));
    const defaultAccId = accounts[0].id;

    const categories = [];
    const subcategories = [];
    const budgets = [];

    DEFAULT_TREE.forEach((catDef, catIdx) => {
      const catId = generateId('cat');
      categories.push({ id: catId, name: catDef.name, description: '', sortOrder: catIdx });

      (catDef.subcategories || []).forEach((subDef, subIdx) => {
        const subId = generateId('sub');
        subcategories.push({ id: subId, categoryId: catId, name: subDef.name, description: '', sortOrder: subIdx });

        (subDef.items || []).forEach((itemName, itemIdx) => {
          budgets.push({
            id: generateId('bud'),
            subcategoryId: subId,
            accountId: defaultAccId,
            name: itemName,
            description: '',
            allocType: 'fixed',
            allocPeriod: 'month',
            allocCents: 0,
            allocPct: 0,
            defaultPrevCents: 0,
            goalDate: '',
            goalAmountCents: 0,
            goalMonthlySpendCents: 0,
            highlighted: false,
            sortOrder: itemIdx
          });
        });
      });
    });

    state.accounts = accounts;
    state.categories = categories;
    state.subcategories = subcategories;
    state.budgets = budgets;
    state.subbudgets = [];
    state.months = [];
    state.transactions = [];
    state.settings = { ...DEFAULT_SETTINGS, vendorStyles: {} };
    rebuildIndexes();
  }

  function sanitizeAccount(raw, fallbackOrder = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    if (!name) return null;
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId('acc'),
      name,
      shortName: String(raw.shortName || '').trim().slice(0, 16),
      color: normalizeHexInput(raw.color, { allowShort: true }) || '',
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : fallbackOrder
    };
  }

  function sanitizeCategory(raw, fallbackOrder = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    if (!name) return null;
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId('cat'),
      name,
      description: String(raw.description || '').trim(),
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : fallbackOrder
    };
  }

  function sanitizeSubcategory(raw, fallbackOrder = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    const categoryId = String(raw.categoryId || '').trim();
    if (!name || !categoryId) return null;
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId('sub'),
      categoryId,
      name,
      description: String(raw.description || '').trim(),
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : fallbackOrder
    };
  }

  function sanitizeBudget(raw, fallbackOrder = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    const subcategoryId = String(raw.subcategoryId || '').trim();
    if (!name || !subcategoryId) return null;
    const allocType = ['fixed', 'pct_income', 'pct_remainder'].includes(raw.allocType) ? raw.allocType : 'fixed';
    const allocPeriod = ['week', 'month', 'year'].includes(raw.allocPeriod) ? raw.allocPeriod : 'month';
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId('bud'),
      subcategoryId,
      accountId: String(raw.accountId || getDefaultAccountId()).trim(),
      name,
      description: String(raw.description || '').trim(),
      allocType,
      allocPeriod,
      allocCents: Math.max(0, Math.round(Number(raw.allocCents) || 0)),
      allocPct: Math.max(0, Math.round((Number(raw.allocPct) || 0) * 100) / 100),
      defaultPrevCents: Math.round(Number(raw.defaultPrevCents) || 0),
      goalDate: typeof raw.goalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.goalDate) ? raw.goalDate : '',
      goalAmountCents: Math.max(0, Math.round(Number(raw.goalAmountCents) || 0)),
      goalMonthlySpendCents: Math.max(0, Math.round(Number(raw.goalMonthlySpendCents) || 0)),
      highlighted: Boolean(raw.highlighted),
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : fallbackOrder
    };
  }

  function sanitizeSubBudget(raw, fallbackOrder = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    const budgetId = String(raw.budgetId || '').trim();
    if (!name || !budgetId) return null;
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId('sbud'),
      budgetId,
      name,
      description: String(raw.description || '').trim(),
      goalDate: typeof raw.goalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.goalDate) ? raw.goalDate : '',
      highlighted: Boolean(raw.highlighted),
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : fallbackOrder
    };
  }

  function isNumericValue(val) {
    return val !== null && val !== undefined && val !== '' && typeof val !== 'boolean' && Number.isFinite(Number(val));
  }

  function sanitizeMonth(raw) {
    if (!raw || typeof raw !== 'object' || !isValidYearMonth(raw.ym)) {
      return null;
    }
    const prevBalancesCents = {};
    if (raw.prevBalancesCents && typeof raw.prevBalancesCents === 'object') {
      for (const [bid, val] of Object.entries(raw.prevBalancesCents)) {
        if (bid && isNumericValue(val)) prevBalancesCents[bid] = Math.round(Number(val));
      }
    }
    return {
      ym: raw.ym,
      incomeCents: isNumericValue(raw.incomeCents)
        ? Math.max(0, Math.round(Number(raw.incomeCents)))
        : null,
      prevBalancesCents
    };
  }

  function sanitizeTransaction(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const amountCents = Math.max(0, Math.round(Number(raw.amountCents) || 0));
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId('tx'),
      date: typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : todayISO(),
      type: raw.type === 'income' ? 'income' : 'expense',
      amountCents,
      description: String(raw.description || '').trim(),
      vendor: String(raw.vendor || '').trim(),
      accountId: String(raw.accountId || getDefaultAccountId()).trim(),
      coveredByAccountId: String(raw.coveredByAccountId || '').trim(),
      coveredDate: typeof raw.coveredDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.coveredDate) ? raw.coveredDate : '',
      categoryId: String(raw.categoryId || '').trim(),
      subcategoryId: String(raw.subcategoryId || '').trim(),
      budgetId: String(raw.budgetId || '').trim(),
      subBudgetId: String(raw.subBudgetId || '').trim(),
      notes: String(raw.notes || '').trim(),
      highlighted: Boolean(raw.highlighted),
      transferOnly: Boolean(raw.transferOnly),
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now()
    };
  }

  function sanitizeVendorStyles(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [rawKey, entry] of Object.entries(raw)) {
      if (!entry || typeof entry !== 'object') continue;
      const displayName = String(entry.name || rawKey || '').trim();
      const key = normalizeVendorKey(displayName || rawKey);
      if (!key) continue;
      out[key] = {
        name: displayName || key,
        border: sanitizeHexColor(entry.border, DEFAULT_VENDOR_STYLE.border),
        bg: sanitizeHexColor(entry.bg, DEFAULT_VENDOR_STYLE.bg),
        text: sanitizeHexColor(entry.text, DEFAULT_VENDOR_STYLE.text)
      };
    }
    return out;
  }

  function sanitizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawCurrency = typeof src.currency === 'string' ? src.currency.trim().slice(0, 5) : '';
    const viewMode = ['minimal', 'standard', 'descriptions', 'details'].includes(src.budgetViewMode)
      ? src.budgetViewMode
      : src.budgetViewMode === 'compact'
        ? 'minimal'
        : DEFAULT_SETTINGS.budgetViewMode;
    const budgetSort = src.budgetSort === 'alpha' || src.budgetSort === 'amount' ? src.budgetSort : 'manual';
    const accountSort = src.accountSort === 'alpha' || src.accountSort === 'amount' ? src.accountSort : 'manual';
    return {
      currency: rawCurrency || DEFAULT_SETTINGS.currency,
      density: src.density === 'compact' ? 'compact' : 'normal',
      showNotes: src.showNotes !== undefined ? Boolean(src.showNotes) : DEFAULT_SETTINGS.showNotes,
      txShowFullCategory: src.txShowFullCategory !== undefined ? Boolean(src.txShowFullCategory) : DEFAULT_SETTINGS.txShowFullCategory,
      useShortAccountNames: src.useShortAccountNames !== undefined ? Boolean(src.useShortAccountNames) : DEFAULT_SETTINGS.useShortAccountNames,
      searchAmounts: src.searchAmounts !== undefined ? Boolean(src.searchAmounts) : DEFAULT_SETTINGS.searchAmounts,
      rawWrap: src.rawWrap !== undefined ? Boolean(src.rawWrap) : DEFAULT_SETTINGS.rawWrap,
      budgetViewMode: viewMode,
      budgetChartCollapsed: src.budgetChartCollapsed !== undefined ? Boolean(src.budgetChartCollapsed) : DEFAULT_SETTINGS.budgetChartCollapsed,
      budgetAccountsCollapsed: src.budgetAccountsCollapsed !== undefined ? Boolean(src.budgetAccountsCollapsed) : DEFAULT_SETTINGS.budgetAccountsCollapsed,
      budgetSort,
      accountSort,
      defaultIncomeCents: isNumericValue(src.defaultIncomeCents) ? Math.max(0, Math.round(Number(src.defaultIncomeCents))) : 0,
      budgetsCustomized: Boolean(src.budgetsCustomized),
      vendorStyles: sanitizeVendorStyles(src.vendorStyles)
    };
  }

  function getAccountSortMode() {
    const m = state.settings?.accountSort;
    return m === 'alpha' || m === 'amount' ? m : 'manual';
  }

  // Returns accounts in the user's selected order (manual | alpha | amount) for use across Budgets, dropdowns & Settings
  function getOrderedAccounts() {
    const mode = getAccountSortMode();
    if (mode === 'alpha') {
      return [...state.accounts].sort((a, b) => compareAlpha(a.name, b.name));
    }
    if (mode === 'amount') {
      const totalsById = new Map();
      if (CPL.budget && typeof CPL.budget.computeBudgetSnapshot === 'function') {
        const ym = state.budgetMonth || todayISO().slice(0, 7);
        const snap = CPL.budget.computeBudgetSnapshot(ym);
        for (const t of snap.accountTotals || []) {
          totalsById.set(t.accountId, { alloc: t.allocCents || 0, live: t.liveCents || 0 });
        }
      }
      return [...state.accounts].sort((a, b) => {
        const ta = totalsById.get(a.id) || { alloc: 0, live: 0 };
        const tb = totalsById.get(b.id) || { alloc: 0, live: 0 };
        return tb.alloc - ta.alloc || tb.live - ta.live || compareAlpha(a.name, b.name);
      });
    }
    return [...state.accounts];
  }

  function inferBudgetsCustomized() {
    return (
      (state.settings.defaultIncomeCents || 0) > 0 ||
      state.months.length > 0 ||
      state.subbudgets.length > 0 ||
      state.budgets.some(
        (b) =>
          b.allocCents > 0 ||
          b.allocPct > 0 ||
          b.defaultPrevCents !== 0 ||
          Boolean(b.goalDate) ||
          b.goalAmountCents > 0 ||
          Boolean(b.highlighted) ||
          Boolean(b.description)
      )
    );
  }

  function getVendorStyle(vendorName) {
    const key = normalizeVendorKey(vendorName);
    const saved = key && state.settings.vendorStyles ? state.settings.vendorStyles[key] : null;
    if (!saved) return DEFAULT_VENDOR_STYLE;
    return {
      border: sanitizeHexColor(saved.border, DEFAULT_VENDOR_STYLE.border),
      bg: sanitizeHexColor(saved.bg, DEFAULT_VENDOR_STYLE.bg),
      text: sanitizeHexColor(saved.text, DEFAULT_VENDOR_STYLE.text)
    };
  }

  // Export onto window.CPL
  CPL.state = state;
  CPL.idx = idx;
  CPL.db = {
    STORES,
    loadAll,
    putRecord: (storeName, record) => putMany(storeName, [record]),
    putMany,
    deleteRecord: (storeName, key) => deleteMany(storeName, [key]),
    deleteMany,
    saveSetting,
    saveSettings,
    runAtomic,
    replaceAll,
    rebuildIndexes,
    seedDefaults,
    sanitizeAccount,
    sanitizeCategory,
    sanitizeSubcategory,
    sanitizeBudget,
    sanitizeSubBudget,
    sanitizeMonth,
    sanitizeTransaction,
    sanitizeVendorStyles,
    sanitizeSettings,
    inferBudgetsCustomized,
    getAccountSortMode,
    getOrderedAccounts,
    getVendorStyle,
    getAccountName,
    getAccountShortName,
    getAccountPillLabel,
    getAccountColor,
    getCategoryName,
    getSubcategoryName,
    getBudgetName,
    getBudgetByName,
    getSubBudgetName,
    getSubcategoriesForCat,
    getBudgetsForSub,
    getSubBudgetsForBudget,
    getSubBudgetByName,
    getDefaultAccountId
  };
})();
