#!/usr/bin/env node
/*
  Zero-dependency verification suite for Clear Path Ledger.
  Usage: node tests/run.js
*/
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const jsFiles = ['js/utils.js', 'js/db.js', 'js/budget.js', 'js/csv.js', 'js/app.js', 'sw.js'];

function makeClassList() {
  const set = new Set();
  return {
    add(...cls) { cls.forEach((c) => set.add(c)); },
    remove(...cls) { cls.forEach((c) => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) set.has(c) ? set.delete(c) : set.add(c);
      else if (force) set.add(c);
      else set.delete(c);
    },
    contains(c) { return set.has(c); }
  };
}

function createSandbox() {
  const elements = {};
  const docListeners = {};

  function makeEl(id) {
    if (!elements[id]) {
      elements[id] = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        checked: false,
        hidden: false,
        disabled: false,
        open: false,
        type: 'month',
        options: [],
        dataset: {},
        className: '',
        attrs: {},
        listeners: {},
        classList: makeClassList(),
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        contains() { return false; },
        focus() { this._focused = true; },
        click() { this._clicked = true; },
        showModal() { this.open = true; },
        close() { this.open = false; },
        querySelector() { return null; },
        querySelectorAll() { return []; }
      };
    }
    return elements[id];
  }

  const bodyEl = makeEl('__body');
  const mainWrap = makeEl('__mainWrap');

  const sandbox = {
    window: {},
    document: {
      body: bodyEl,
      getElementById: (id) => makeEl(id),
      querySelector: (sel) => (sel === '.main-wrap' ? mainWrap : null),
      querySelectorAll: () => [],
      activeElement: null,
      addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); }
    },
    navigator: {},
    localStorage: {
      _map: {},
      getItem(k) { return this._map[k] ?? null; },
      setItem(k, v) { this._map[k] = String(v); }
    },
    location: { protocol: 'file:' },
    Intl, Date, Math, Number, String, Array, Object, Map, Set, JSON, RegExp, Promise, Error, TypeError,
    setTimeout, clearTimeout, console,
    Blob: function () {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => '' }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  for (const f of ['js/utils.js', 'js/db.js', 'js/budget.js', 'js/csv.js', 'js/app.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
  }

  return { sandbox, elements, makeEl, bodyEl, mainWrap, docListeners };
}

async function run() {
  // 1. JS syntax checks
  for (const f of [...jsFiles, 'scripts/bundle.js']) {
    new vm.Script(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f });
  }
  console.log('✓ Syntax checks passed');

  // 2. HTML DOM-ID consistency & CSP check
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const appJsAll = jsFiles
    .filter((f) => f.startsWith('js/'))
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
    .join('\n');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missingIds = [];
  for (const m of appJsAll.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g)) {
    if (!htmlIds.has(m[1])) missingIds.push(m[1]);
  }
  assert.deepStrictEqual(missingIds, [], `Missing DOM IDs: ${missingIds.join(', ')}`);
  assert.ok(html.includes('Content-Security-Policy'), 'Expected CSP meta tag in index.html');
  console.log('✓ DOM-ID integrity & CSP checks passed');

  // 3. CSS performance & structure audit
  assert.ok(!/backdrop-filter\s*:/i.test(css), 'Unexpected backdrop-filter in styles.css');
  assert.ok(!/transition\s*:\s*all\b/i.test(css), 'Unexpected transition: all in styles.css');
  assert.ok(css.includes('prefers-reduced-motion'), 'Missing prefers-reduced-motion rule');
  assert.ok(css.includes('content-visibility: auto'), 'Missing content-visibility: auto rule');
  const mediaIdx = css.indexOf('@media (max-width: 600px)');
  const fallbackIdx = css.indexOf('.budget-month-fallback');
  assert.ok(mediaIdx > fallbackIdx, '@media (max-width: 600px) should appear at the bottom of styles.css');
  console.log('✓ CSS performance & cascade audit passed');

  // 4. Functional unit tests
  const { sandbox, elements, makeEl, bodyEl, mainWrap, docListeners } = createSandbox();
  await new Promise((r) => setTimeout(r, 20));
  const CPL = sandbox.CPL;

  // 4a. Utils: math, formulas, weekly 365.25-day rate, weekday date formatting, strict dates
  assert.strictEqual(CPL.config.DEFAULT_SETTINGS.density, 'normal');
  assert.ok(bodyEl.classList.contains('density-normal'), 'Default body density should be normal');
  assert.strictEqual(CPL.utils.toCents(19.99), 1999);
  assert.strictEqual(CPL.utils.formulaToCents('=120 + 45.50'), 16550);
  assert.strictEqual(CPL.utils.formulaToCents('(1200 + 300) / 12'), 12500);
  assert.strictEqual(CPL.utils.fixedToMonthlyCents(10000, 'week'), Math.round((10000 * 365.25) / 84));
  assert.strictEqual(CPL.utils.fixedToMonthlyCents(120000, 'year'), 10000);
  assert.ok(/Thursday/i.test(CPL.utils.formatDateWithWeekday('2026-12-24')));
  assert.strictEqual(CPL.csv.parseFlexibleDate('2026-02-30'), null);
  assert.strictEqual(CPL.csv.parseFlexibleDate('2024-02-29'), '2024-02-29');
  console.log('✓ Core math, formulas & strict date validation passed');

  // 4b. Budgets: snapshot O(1) bucketsById, 3-month spend excluding transferOnly, goal math & view modes
  const acc = CPL.state.accounts[0];
  const cat = CPL.state.categories[0];
  const sub = CPL.state.subcategories.find((s) => s.categoryId === cat.id);
  const bud = CPL.state.budgets.find((b) => b.subcategoryId === sub.id);
  cat.name = 'Home & Property Maintenance';
  sub.name = 'Outdoor & Garden Services';
  bud.name = 'Lawn Mowing & Landscaping Equipment';
  bud.allocCents = 10000;
  bud.goalDate = '2027-03-15';
  bud.goalAmountCents = 40000;

  CPL.state.budgetMonth = '2026-12';
  CPL.state.transactions = [
    { id: 'tx_1', date: '2026-12-24', type: 'expense', amountCents: 12000, description: 'Mower service', vendor: 'Garden Pro', accountId: acc.id, categoryId: cat.id, subcategoryId: sub.id, budgetId: bud.id, notes: '', highlighted: true, transferOnly: false, createdAt: 3 },
    { id: 'tx_2', date: '2026-12-24', type: 'expense', amountCents: 5000, description: 'Internal transfer', vendor: '', accountId: acc.id, categoryId: cat.id, subcategoryId: sub.id, budgetId: bud.id, notes: '', highlighted: false, transferOnly: true, createdAt: 2 },
    { id: 'tx_3', date: '2026-11-10', type: 'expense', amountCents: 4000, description: 'Blades', vendor: '', accountId: acc.id, categoryId: cat.id, subcategoryId: sub.id, budgetId: bud.id, notes: '', highlighted: false, transferOnly: false, createdAt: 1 }
  ];
  CPL.db.rebuildIndexes();

  const snap = CPL.budget.computeBudgetSnapshot('2026-12');
  assert.ok(snap.bucketsById instanceof sandbox.Map, 'Expected bucketsById Map on snapshot');
  const bSnap = snap.bucketsById.get(bud.id);
  assert.ok(bSnap, 'Expected O(1) lookup of budget bucket');
  // This month spend excludes tx_2 (transferOnly), so 12000 (120% > 100% => overBudget)
  assert.strictEqual(bSnap.spendHistory[0].spentCents, 12000);
  assert.strictEqual(bSnap.spendHistory[0].overBudget, true);
  assert.strictEqual(bSnap.spendHistory[1].spentCents, 4000);
  assert.strictEqual(bSnap.spendHistory[1].overBudget, false);
  // Goal months from 2026-12-01 to 2027-03-01 is 3 months
  assert.strictEqual(bSnap.goal.goalMonthStart, '2027-03-01');
  assert.strictEqual(bSnap.goal.monthDiff, 3);
  assert.strictEqual(CPL.budget.getBudgetViewMode({ budgetViewMode: 'compact' }), 'minimal');
  console.log('✓ Budget engine, O(1) bucketsById, spend history & goals passed');

  // 4c. Transactions UI: weekday headers, budget-only vs full-path toggle, vendor circle icons, filter chips & keyboard shortcuts
  CPL.state.filters.accountId = acc.id;
  CPL.app.switchView('transactions');
  const txHtml = elements.txListContainer.innerHTML;
  assert.strictEqual((txHtml.match(/class="tx-date-header"/g) || []).length, 2);
  assert.ok(/Thursday/i.test(txHtml));
  // Default is budget-item-only (txShowFullCategory: false)
  assert.strictEqual(CPL.state.settings.txShowFullCategory, false);
  assert.ok(txHtml.includes('Lawn Mowing &amp; Landscaping Equipment'));
  assert.ok(!txHtml.includes('class="tx-cat-parent"'), 'Budget-item-only mode should omit parent category breadcrumb');
  // Vendor circle icon: capital first letter with black border & letter on white bg; blank when no vendor
  assert.ok(txHtml.includes('class="tx-avatar" aria-hidden="true" style="border-color:#000000;background-color:#ffffff;color:#000000">G</span>'));
  assert.ok(txHtml.includes('class="tx-avatar" aria-hidden="true" style="border-color:#000000;background-color:#ffffff;color:#000000"></span>'));

  // Toggle full category path ON -> displays full Category › Sub-category › Budget Item breadcrumb
  CPL.state.settings.txShowFullCategory = true;
  CPL.app.renderAll();
  const txHtmlFull = elements.txListContainer.innerHTML;
  assert.ok(txHtmlFull.includes('class="tx-cat-parent"'), 'Full path mode should display parent categories');
  assert.ok(txHtmlFull.includes('Home &amp; Property Maintenance'));
  assert.ok(txHtmlFull.includes('Outdoor &amp; Garden Services'));
  CPL.state.settings.txShowFullCategory = false;

  // Custom vendor colors + hex normalization/sanitization + Vendors Settings tab rendering
  assert.strictEqual(CPL.utils.normalizeHexInput('#15803D'), '#15803d');
  assert.strictEqual(CPL.utils.normalizeHexInput('15803d'), '#15803d');
  assert.strictEqual(CPL.utils.normalizeHexInput('#09f'), '#0099ff');
  assert.strictEqual(CPL.utils.normalizeHexInput('f0a'), '#ff00aa');
  assert.strictEqual(CPL.utils.normalizeHexInput('#09f', { allowShort: false }), null);
  assert.strictEqual(CPL.utils.normalizeHexInput('not-a-color'), null);

  CPL.state.settings.vendorStyles = CPL.db.sanitizeVendorStyles({
    'garden pro': { name: 'Garden Pro', border: '#15803d', bg: '#f0fdf4', text: 'javascript:alert(1)' }
  });
  const gpStyle = CPL.db.getVendorStyle('  GARDEN PRO  ');
  assert.strictEqual(gpStyle.border, '#15803d');
  assert.strictEqual(gpStyle.bg, '#f0fdf4');
  assert.strictEqual(gpStyle.text, '#000000', 'Invalid color must fall back safely to default black');
  CPL.app.renderAll();
  assert.ok(elements.txListContainer.innerHTML.includes('style="border-color:#15803d;background-color:#f0fdf4;color:#000000">G</span>'));
  CPL.app.renderManageVendors();
  assert.ok(elements.vendorsList.innerHTML.includes('Garden Pro'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-color-field="border" value="#15803d"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-hex-field="border" value="#15803d"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-hex-field="bg" value="#f0fdf4"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-hex-field="text" value="#000000"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-vendor-action="reset"'));

  assert.strictEqual(elements.activeFilterChips.hidden, false);
  assert.ok(elements.activeFilterChips.innerHTML.includes(`Account: ${acc.name}`));
  CPL.state.filters.accountId = '';

  // Unified global keydown listener (Escape closes overflow menu, '/' focuses search, 'n' opens modal)
  assert.strictEqual(docListeners.keydown.length, 1, 'Expected a single unified global keydown listener');
  const kd = docListeners.keydown[0];
  const menu = makeEl('budgetMoreMenu');
  menu.open = true;
  kd({ key: 'Escape', target: { tagName: 'BODY' }, preventDefault() {} });
  assert.strictEqual(menu.open, false);
  elements.searchInput._focused = false;
  kd({ key: '/', target: { tagName: 'BODY' }, preventDefault() {} });
  assert.strictEqual(elements.searchInput._focused, true);
  console.log('✓ Transactions UI, category toggle, vendor icons, filter chips & keyboard handler passed');

  // 4d. Budgets UI: minimal header icon buttons & atomic saveSettings
  CPL.budget.renderBudgetList();
  const budHtml = elements.budgetListContainer.innerHTML;
  assert.ok(budHtml.includes('btn-icon') && budHtml.includes('>✎</button>') && budHtml.includes('>+</button>'));
  const okSettings = await CPL.db.saveSettings({ budgetViewMode: 'details', budgetShowDetails: true });
  assert.strictEqual(okSettings, true);
  console.log('✓ Budgets UI & atomic saveSettings passed');

  // 4e. Raw Data UI: wide view, default 10-row limit, wrap mode & JSON serialization of vendorStyles
  CPL.app.switchView('data');
  assert.ok(mainWrap.classList.contains('is-wide-view'));
  assert.ok(elements.viewData.classList.contains('raw-nowrap'));
  assert.strictEqual((elements.rawSettingsTableBody.innerHTML.match(/<tr>/g) || []).length, 10);
  CPL.state.rawLimits.settings = Infinity;
  CPL.app.renderAll();
  assert.ok(!elements.rawSettingsTableBody.innerHTML.includes('[object Object]'), 'Object settings should serialize as JSON');
  assert.ok(elements.rawSettingsTableBody.innerHTML.includes('Garden Pro'));
  CPL.app.switchView('transactions');
  assert.ok(!mainWrap.classList.contains('is-wide-view'));
  console.log('✓ Raw Data wide view, limits & wrap mode passed');

  // 4f. Partial Budgets CSV merge preserves omitted fields
  const partialCsv = 'Category,Sub-category,Budget Item,Allocation Value\nHome & Property Maintenance,Outdoor & Garden Services,Lawn Mowing & Landscaping Equipment,200';
  const parsedBud = CPL.csv.parseBudgetsCSV(partialCsv);
  assert.strictEqual(parsedBud.presentCols.goalDate, false);
  assert.strictEqual(parsedBud.presentCols.allocValue, true);
  CPL.csv.applyBudgetCsvImport(parsedBud, 'merge');
  const updatedBud = CPL.idx.budgetsById.get(bud.id);
  assert.strictEqual(updatedBud.allocCents, 20000);
  assert.strictEqual(updatedBud.goalDate, '2027-03-15', 'Omitted goalDate column must be preserved on merge');
  console.log('✓ Partial Budgets CSV merge preservation passed');

  // 4g. Transactions CSV multiset duplicate detection & merge/replace behavior
  const existingForDup = [
    { id: 'tx_1', date: '2026-12-24', type: 'expense', amountCents: 12000, description: 'Mower service', vendor: 'Garden Pro' },
    { id: 'tx_c1', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee', vendor: 'Corner Coffee' }
  ];
  // Case/whitespace normalization + multiset two-coffees test + ID-match slot consumption
  const dupRes1 = CPL.csv.detectCsvDuplicates([
    { id: 'tx_new1', date: '2026-12-24', type: 'expense', amountCents: 12000, description: '  MOWER   service ', vendor: '' },
    { id: 'tx_new2', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee', vendor: '' },
    { id: 'tx_new3', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee', vendor: '' },
    { id: 'tx_new4', date: '2026-12-26', type: 'income', amountCents: 100000, description: 'Paycheck', vendor: '' }
  ], existingForDup);
  assert.strictEqual(dupRes1.duplicates.length, 2, 'Should flag mower service + 1st coffee as duplicates');
  assert.strictEqual(dupRes1.unique.length, 2, 'Should keep 2nd coffee + paycheck as unique');

  // Fresh day with 0 existing coffees: 2 identical coffees in CSV must both be unique
  const dupResFresh = CPL.csv.detectCsvDuplicates([
    { id: 'tx_f1', date: '2026-12-27', type: 'expense', amountCents: 550, description: 'Corner Coffee' },
    { id: 'tx_f2', date: '2026-12-27', type: 'expense', amountCents: 550, description: 'Corner Coffee' }
  ], existingForDup);
  assert.strictEqual(dupResFresh.duplicates.length, 0);
  assert.strictEqual(dupResFresh.unique.length, 2);

  // Exact ID match consumes the existing row's multiset slot so a 2nd identical coffee is NOT falsely flagged
  const dupResId = CPL.csv.detectCsvDuplicates([
    { id: 'tx_c1', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee' },
    { id: 'tx_c2', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee' }
  ], existingForDup);
  assert.strictEqual(dupResId.duplicates.length, 1);
  assert.strictEqual(dupResId.unique.length, 1);

  // End-to-end applyImport('merge') with skip-duplicates checked vs unchecked, plus unused newAccount pruning
  const txCsv = [
    'Date,Description,Amount,Account',
    '2026-12-24,Mower service,-120.00,OnlyDupAccount',
    '2026-12-26,Fresh Groceries,-45.25,FreshAccount'
  ].join('\n');
  const parsedTxCsv = CPL.csv.parseTransactionsCSV(txCsv);
  const { unique: u1, duplicates: d1 } = CPL.csv.detectCsvDuplicates(parsedTxCsv.transactions, CPL.state.transactions);
  parsedTxCsv.unique = u1;
  parsedTxCsv.duplicates = d1;
  assert.strictEqual(d1.length, 1);
  assert.strictEqual(u1.length, 1);

  const countBefore = CPL.state.transactions.length;
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv };
  elements.importSkipDuplicatesToggle.checked = true;
  CPL.csv.syncCsvImportActionUI();
  assert.strictEqual(elements.importMergeBtn.textContent, 'Add 1 new');
  assert.strictEqual(elements.importMergeBtn.disabled, false);

  // When all rows are duplicates and skip is checked, merge button disables
  CPL.state.pendingImport = { kind: 'csv', data: { transactions: d1, unique: [], duplicates: d1, newAccounts: [] } };
  CPL.csv.syncCsvImportActionUI();
  assert.strictEqual(elements.importMergeBtn.disabled, true);
  assert.strictEqual(elements.importMergeBtn.textContent, 'No new transactions');
  elements.importSkipDuplicatesToggle.checked = false;
  CPL.csv.syncCsvImportActionUI();
  assert.strictEqual(elements.importMergeBtn.disabled, false);
  assert.strictEqual(elements.importMergeBtn.textContent, 'Add all 1');

  // Restore full pending import, enable skip duplicates, and merge
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv };
  elements.importSkipDuplicatesToggle.checked = true;
  await CPL.csv.applyImport('merge');
  assert.strictEqual(CPL.state.transactions.length, countBefore + 1, 'Merge with skip duplicates should add only 1 new tx');
  assert.ok(CPL.state.accounts.some((a) => a.name === 'FreshAccount'), 'Account used by new tx should be created');
  assert.ok(!CPL.state.accounts.some((a) => a.name === 'OnlyDupAccount'), 'Account referenced only by skipped duplicate should not be created');

  // Merging same CSV again with skip unchecked adds both rows
  const parsedTxCsv2 = CPL.csv.parseTransactionsCSV(txCsv);
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv2 };
  elements.importSkipDuplicatesToggle.checked = false;
  await CPL.csv.applyImport('merge');
  assert.strictEqual(CPL.state.transactions.length, countBefore + 3, 'Merge with skip unchecked should add all CSV rows');

  // Replace swaps all transactions regardless of duplicates
  const parsedTxCsv3 = CPL.csv.parseTransactionsCSV(txCsv);
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv3 };
  await CPL.csv.applyImport('replace');
  assert.strictEqual(CPL.state.transactions.length, 2, 'Replace mode should swap transactions with CSV rows');
  console.log('✓ Transactions CSV multiset duplicate detection & import modes passed');

  // 4h. Covered-by transfer fields (DD/MM X > Y), CSV parsing & category tagged-account badge in Edit Transaction
  assert.strictEqual(CPL.utils.formatDayMonth('2026-12-27'), '27/12');
  assert.strictEqual(CPL.utils.formatDayMonth(''), '');
  const expensesAcc = CPL.state.accounts[0]; // Checking
  const savingsAcc = CPL.state.accounts[1];  // Savings
  bud.accountId = savingsAcc.id;
  CPL.db.rebuildIndexes();

  const coveredCsv = [
    'Date,Description,Amount,Bank Account,Covered By Account,Covered Date',
    `2026-12-25,Car Service,-350.00,${expensesAcc.name},${savingsAcc.name},2026-12-27`,
    `2026-12-26,Gym,-40.00,${expensesAcc.name},${savingsAcc.name},`
  ].join('\n');
  const parsedCovered = CPL.csv.parseTransactionsCSV(coveredCsv);
  assert.strictEqual(parsedCovered.transactions[0].coveredByAccountId, savingsAcc.id);
  assert.strictEqual(parsedCovered.transactions[0].coveredDate, '2026-12-27');
  assert.strictEqual(parsedCovered.transactions[1].coveredByAccountId, savingsAcc.id);
  assert.strictEqual(parsedCovered.transactions[1].coveredDate, '');

  CPL.state.transactions = parsedCovered.transactions;
  CPL.state.transactions[0].categoryId = cat.id;
  CPL.state.transactions[0].subcategoryId = sub.id;
  CPL.state.transactions[0].budgetId = bud.id;
  CPL.db.rebuildIndexes();
  CPL.app.switchView('transactions');
  const coveredListHtml = elements.txListContainer.innerHTML;
  assert.ok(
    coveredListHtml.includes(`class="covered-pill tabular" title="Covered by transfer">27/12 ${savingsAcc.name} &gt; ${expensesAcc.name}</span>`),
    'Expected DD/MM X > Y covered pill on transaction list'
  );
  assert.ok(
    coveredListHtml.includes(`class="covered-pill tabular" title="Covered by transfer">${savingsAcc.name} &gt; ${expensesAcc.name}</span>`),
    'Expected X > Y covered pill when coveredDate is blank'
  );

  // Category tagged account badge in Edit Transaction modal
  CPL.app.openTxModal(CPL.state.transactions[0]);
  assert.strictEqual(elements.txCategoryAccountHint.hidden, false);
  assert.strictEqual(elements.txCategoryAccountHint.textContent, `Account: ${savingsAcc.name}`);
  assert.ok(
    elements.txCategoryAccountHint.classList.contains('is-mismatch'),
    'Should highlight badge when budget account differs from transaction account'
  );
  // Switching transaction account to match budget account clears mismatch state
  elements.txAccount.value = savingsAcc.id;
  CPL.app.updateTxCategoryAccountHint();
  assert.ok(!elements.txCategoryAccountHint.classList.contains('is-mismatch'));
  // Clearing category hides badge
  elements.txCategory.value = '';
  CPL.app.updateTxCategoryAccountHint();
  assert.strictEqual(elements.txCategoryAccountHint.hidden, true);
  console.log('✓ Covered-by (DD/MM X > Y) & category tagged-account badge passed');

  // 4i. Tab order (Welcome -> Budgets -> Transactions -> Raw Data) & smart startup default view
  const navOrder = [...html.matchAll(/class="nav-btn[^"]*"\s+data-view="([^"]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(navOrder, ['welcome', 'budgets', 'transactions', 'data']);
  // Transactions exist -> 'transactions'
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'transactions');
  // Fresh defaults (no txns, untouched budgets) -> 'welcome'
  CPL.db.seedDefaults();
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'welcome');
  // Budgets edited (no txns) -> 'budgets'
  CPL.state.budgets[0].allocCents = 50000;
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'budgets');
  // Reset budgets, change only monthly income -> 'budgets'
  CPL.db.seedDefaults();
  CPL.state.settings.defaultIncomeCents = 500000;
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'budgets');
  // Add a transaction -> 'transactions'
  CPL.state.transactions.push(CPL.db.sanitizeTransaction({ amountCents: 1000, description: 'Coffee' }));
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'transactions');
  console.log('✓ Tab order & smart default startup view passed');

  console.log('\nAll Clear Path Ledger tests passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
