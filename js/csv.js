/*
  ============================================================================
  CLEAR PATH LEDGER — CSV & JSON Export / Import (js/csv.js)
  ============================================================================
  - Zero-dependency RFC 4180 CSV parser & formula-safe CSV exporter.
  - Transactions CSV uses Signed Amount (+ income, - expense) and globally
    unique Budget Item names (Category & Sub-category are derived automatically
    from the Budgets hierarchy, avoiding redundant/mutually exclusive columns).
  - Budgets CSV stores month-independent 4-level definitions (including optional
    Sub-budget Item rows) without calculated or monthly columns.
  - Month Balances CSV imports/exports per-month carryover balances only.
  - Smart relational matching: maps CSV account and unique budget item names
    (case-insensitive) directly to relational IDs, and auto-creates any new
    Bank Account names encountered in the CSV.
  - JSON Backup (Schema v2): full lossless snapshot of all 8 relational tables.
  ============================================================================
*/
(() => {
  'use strict';

  const CPL = window.CPL;
  const { APP_VERSION, SCHEMA_VERSION } = CPL.config;
  const {
    $,
    toCents,
    centsToFixed,
    formatMoneyCents,
    escapeHtml,
    generateId,
    todayISO,
    currentMonthISO,
    isValidYearMonth,
    showToast
  } = CPL.utils;

  // -------------------------------------------------------------------------
  // 1. Download & Formula-Safe CSV Escaping
  // -------------------------------------------------------------------------
  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // UTF-8 Byte Order Mark so Microsoft Excel opens exported CSVs as UTF-8 (preserving emojis & Unicode)
  const UTF8_BOM = '\uFEFF';

  // Prefixes risky spreadsheet formula prefixes (=, +, -, @) with a single quote
  function csvEscape(val, { safeText = false } = {}) {
    let s = String(val ?? '');
    if (safeText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function buildTransactionsCSV(rows) {
    const { db } = CPL;
    const headers = [
      'Date', 'Signed Amount', 'Description', 'Vendor',
      'Bank Account', 'Covered By Account', 'Covered Date',
      'Budget Item', 'Sub-budget Item', 'Transfer Only', 'Highlighted', 'Notes'
    ];
    const lines = [headers.join(',')];
    for (const t of rows) {
      const signedCents = t.type === 'income' ? t.amountCents : -t.amountCents;
      lines.push(
        [
          csvEscape(t.date),
          csvEscape(centsToFixed(signedCents)),
          csvEscape(t.description, { safeText: true }),
          csvEscape(t.vendor, { safeText: true }),
          csvEscape(db.getAccountName(t.accountId), { safeText: true }),
          csvEscape(db.getAccountName(t.coveredByAccountId), { safeText: true }),
          csvEscape(t.coveredDate || ''),
          csvEscape(db.getBudgetName(t.budgetId), { safeText: true }),
          csvEscape(db.getSubBudgetName(t.subBudgetId), { safeText: true }),
          csvEscape(t.transferOnly ? 'yes' : ''),
          csvEscape(t.highlighted ? 'yes' : ''),
          csvEscape(t.notes, { safeText: true })
        ].join(',')
      );
    }
    return UTF8_BOM + lines.join('\r\n');
  }

  function exportTransactionsCSV(rows) {
    triggerDownload(`clear-path-transactions-${todayISO()}.csv`, buildTransactionsCSV(rows), 'text/csv;charset=utf-8');
    showToast(`Exported ${rows.length} transaction${rows.length === 1 ? '' : 's'} to CSV`);
  }

  function buildBudgetsCSV() {
    const { state, db } = CPL;
    const headers = [
      'Category', 'Sub-category', 'Budget Item', 'Sub-budget Item', 'Account',
      'Allocation Type', 'Frequency', 'Allocation Value',
      'Goal Date', 'Goal Amount', 'Goal Monthly Spend', 'Highlighted', 'Description'
    ];
    const lines = [headers.join(',')];
    for (const cat of state.categories) {
      for (const sub of db.getSubcategoriesForCat(cat.id)) {
        for (const bud of db.getBudgetsForSub(sub.id)) {
          const allocType = bud.allocType || 'fixed';
          const allocPeriod = bud.allocPeriod || 'month';
          const rawValue = allocType === 'fixed' ? centsToFixed(bud.allocCents || 0) : String(bud.allocPct || 0);
          lines.push(
            [
              csvEscape(cat.name, { safeText: true }),
              csvEscape(sub.name, { safeText: true }),
              csvEscape(bud.name, { safeText: true }),
              '',
              csvEscape(db.getAccountName(bud.accountId), { safeText: true }),
              csvEscape(allocType),
              csvEscape(allocType === 'fixed' ? allocPeriod : ''),
              csvEscape(rawValue),
              csvEscape(bud.goalDate || ''),
              csvEscape(bud.goalAmountCents ? centsToFixed(bud.goalAmountCents) : ''),
              csvEscape(bud.goalMonthlySpendCents ? centsToFixed(bud.goalMonthlySpendCents) : ''),
              csvEscape(bud.highlighted ? 'yes' : ''),
              csvEscape(bud.description, { safeText: true })
            ].join(',')
          );
          for (const sb of db.getSubBudgetsForBudget(bud.id)) {
            lines.push(
              [
                csvEscape(cat.name, { safeText: true }),
                csvEscape(sub.name, { safeText: true }),
                csvEscape(bud.name, { safeText: true }),
                csvEscape(sb.name, { safeText: true }),
                '',
                '',
                '',
                '',
                csvEscape(sb.goalDate || ''),
                '',
                '',
                csvEscape(sb.highlighted ? 'yes' : ''),
                csvEscape(sb.description, { safeText: true })
              ].join(',')
            );
          }
        }
      }
    }
    return UTF8_BOM + lines.join('\r\n');
  }

  function exportBudgetsCSV() {
    const count = CPL.state.budgets.length;
    const subCount = CPL.state.subbudgets.length;
    triggerDownload(`clear-path-budgets-${todayISO()}.csv`, buildBudgetsCSV(), 'text/csv;charset=utf-8');
    const subNote = subCount ? ` & ${subCount} sub-budget${subCount === 1 ? '' : 's'}` : '';
    showToast(`Exported ${count} budget item${count === 1 ? '' : 's'}${subNote} to CSV`);
  }

  function buildMonthBalancesCSV(ym) {
    const targetYm = ym || CPL.state.budgetMonth || currentMonthISO();
    const snap = CPL.budget.computeBudgetSnapshot(targetYm);
    const headers = [
      'Month',
      'Budget Item',
      'End of Last Month',
      'Start of This Month (if End of Last Month empty)'
    ];
    const lines = [headers.join(',')];
    for (const b of snap.buckets) {
      lines.push(
        [
          csvEscape(targetYm),
          csvEscape(b.itemName, { safeText: true }),
          csvEscape(centsToFixed(b.prevCents)),
          csvEscape(centsToFixed(b.availableCents))
        ].join(',')
      );
    }
    return UTF8_BOM + lines.join('\r\n');
  }

  function exportMonthBalancesCSV(ym) {
    const targetYm = ym || CPL.state.budgetMonth || currentMonthISO();
    triggerDownload(`clear-path-month-${targetYm}.csv`, buildMonthBalancesCSV(targetYm), 'text/csv;charset=utf-8');
    showToast(`Exported ${targetYm} month balances to CSV`);
  }

  function exportJSON() {
    const { state } = CPL;
    const payload = {
      app: 'Clear Path Ledger',
      appVersion: APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      accounts: state.accounts,
      categories: state.categories,
      subcategories: state.subcategories,
      budgets: state.budgets,
      subbudgets: state.subbudgets,
      months: state.months,
      transactions: state.transactions
    };
    triggerDownload(
      `clear-path-backup-${todayISO()}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('JSON backup downloaded');
  }

  // -------------------------------------------------------------------------
  // 2. RFC 4180 CSV Parser & Smart Relational Matcher
  // -------------------------------------------------------------------------
  function parseCSVRows(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\r') {
        if (clean[i + 1] === '\n') i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else if (ch === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
    if (cell.length > 0 || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }

  function cleanCsvText(val) {
    const s = String(val ?? '').trim();
    return /^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s;
  }

  function createAccountResolver(targetNewList = null) {
    const { state, db } = CPL;
    const accIdByLower = new Map(state.accounts.map((a) => [a.name.toLowerCase(), a.id]));
    const newAccounts = targetNewList || [];
    let nextOrder = state.accounts.reduce((m, a) => Math.max(m, Number(a.sortOrder) || 0), -1) + 1;
    const resolve = (name, { allowEmpty = false } = {}) => {
      if (!name) return allowEmpty ? '' : db.getDefaultAccountId();
      const key = name.toLowerCase();
      if (accIdByLower.has(key)) return accIdByLower.get(key);
      const created = {
        id: generateId('acc'),
        name,
        shortName: '',
        color: '',
        sortOrder: nextOrder++
      };
      if (targetNewList) targetNewList.push(created);
      else newAccounts.push(created);
      accIdByLower.set(key, created.id);
      return created.id;
    };
    return { resolve, newAccounts };
  }

  // Supports ISO (YYYY-MM-DD) and AU/international bank dates (DD/MM/YYYY, DD-MM-YYYY), rejecting impossible calendar dates
  function formatValidISO(y, mo, d) {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function parseFlexibleDate(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) {
      return formatValidISO(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) {
      let a = Number(m[1]), b = Number(m[2]), y = Number(m[3]);
      if (y < 100) y += y >= 70 ? 1900 : 2000;
      let day = a, month = b;
      if (b > 12 && a <= 12) {
        month = a;
        day = b;
      }
      return formatValidISO(y, month, day);
    }
    return null;
  }

  function parseMoneyCell(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return NaN;
    let neg = false;
    if (s.startsWith('(') && s.endsWith(')')) {
      neg = true;
      s = s.slice(1, -1);
    }
    s = s.replace(/[^0-9.\-+]/g, '');
    if (!s) return NaN;
    const n = Number(s);
    if (!Number.isFinite(n)) return NaN;
    return neg ? -Math.abs(n) : n;
  }

  function mapCsvHeaders(headerRow, schema) {
    const normHeaders = headerRow.map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
    const col = {};
    for (const [key, aliases] of Object.entries(schema)) {
      col[key] = normHeaders.findIndex((h) => aliases.includes(h));
    }
    return col;
  }

  function parseCsvBool(raw, extraToken = '') {
    const s = cleanCsvText(raw).toLowerCase();
    return s === 'yes' || s === 'true' || s === '1' || s === 'y' || (Boolean(extraToken) && s === extraToken);
  }

  function parseTransactionsCSV(text) {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error('CSV must include a header row and at least one transaction row');

    const col = mapCsvHeaders(rows[0], {
      id: ['id', 'transaction id', 'tx id'],
      date: ['date', 'transaction date', 'trans date', 'posted date', 'value date'],
      signedAmount: ['signed amount', 'net amount', 'net'],
      description: ['description', 'details', 'narrative', 'memo', 'particulars', 'transaction', 'title'],
      vendor: ['vendor', 'merchant', 'payee', 'store', 'counterparty'],
      account: ['bank account', 'account', 'account name', 'card'],
      coveredByAccount: ['covered by account', 'covered by', 'covered account', 'covered from'],
      coveredDate: ['covered date', 'covered on', 'cover date'],
      budgetItem: ['budget item', 'budget', 'item'],
      subBudgetItem: ['sub-budget item', 'sub-budget', 'subbudget item', 'subbudget', 'sub budget item', 'sub budget'],
      transferOnly: ['transfer only', 'transfer_only', 'transfer', 'is transfer'],
      highlighted: ['highlighted', 'highlight', 'flagged', 'flag'],
      notes: ['notes', 'note', 'comment', 'comments', 'reference']
    });

    if (col.date === -1) throw new Error('Could not find a Date column in the CSV header');
    if (col.signedAmount === -1) throw new Error('Could not find a Signed Amount column in the CSV header');

    // Build case-insensitive name -> record/ID lookup tables (Budget Item names are globally unique)
    const { state, idx, db } = CPL;
    const { resolve: resolveOrCreateAccountId, newAccounts } = createAccountResolver();
    const budByLower = new Map(state.budgets.map((b) => [b.name.trim().toLowerCase(), b]));

    const transactions = [];
    const seenIds = new Set();
    let skipped = 0;
    let incomeCount = 0;
    let expenseCount = 0;
    let unknownBudgetCount = 0;
    const unknownBudgetNames = [];
    let unknownSubBudgetCount = 0;
    const unknownSubBudgetNames = [];
    let minDate = '';
    let maxDate = '';
    const now = Date.now();

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const get = (cIdx) => (cIdx >= 0 && cIdx < r.length ? r[cIdx] : '');
      const date = parseFlexibleDate(get(col.date));
      if (!date) {
        skipped++;
        continue;
      }

      const signedVal = parseMoneyCell(get(col.signedAmount));
      const amountCents = Number.isFinite(signedVal) ? toCents(Math.abs(signedVal)) : 0;
      if (!Number.isFinite(signedVal) || amountCents <= 0) {
        skipped++;
        continue;
      }
      const type = signedVal >= 0 ? 'income' : 'expense';

      const accountId = resolveOrCreateAccountId(cleanCsvText(get(col.account)));
      const coveredByAccountId = col.coveredByAccount !== -1
        ? resolveOrCreateAccountId(cleanCsvText(get(col.coveredByAccount)), { allowEmpty: true })
        : '';
      const coveredDate = col.coveredDate !== -1
        ? (parseFlexibleDate(get(col.coveredDate)) || '')
        : '';

      const budName = col.budgetItem !== -1 ? cleanCsvText(get(col.budgetItem)) : '';
      const matchedBud = budName ? (budByLower.get(budName.toLowerCase()) || null) : null;
      if (budName && !matchedBud) {
        unknownBudgetCount++;
        if (unknownBudgetNames.length < 5 && !unknownBudgetNames.includes(budName)) unknownBudgetNames.push(budName);
      }
      const budgetId = matchedBud ? matchedBud.id : '';
      const matchedSub = matchedBud ? idx.subcategoriesById.get(matchedBud.subcategoryId) : null;
      const subcategoryId = matchedSub ? matchedSub.id : '';
      const categoryId = matchedSub ? matchedSub.categoryId : '';

      const subBudName = col.subBudgetItem !== -1 ? cleanCsvText(get(col.subBudgetItem)) : '';
      let subBudgetId = '';
      if (subBudName && matchedBud) {
        const matchedSb = db.getSubBudgetByName(matchedBud.id, subBudName);
        if (matchedSb) {
          subBudgetId = matchedSb.id;
        } else {
          unknownSubBudgetCount++;
          const label = `${matchedBud.name} › ${subBudName}`;
          if (unknownSubBudgetNames.length < 5 && !unknownSubBudgetNames.includes(label)) unknownSubBudgetNames.push(label);
        }
      }

      const highlighted = parseCsvBool(get(col.highlighted), 'flagged');
      const transferOnly = parseCsvBool(get(col.transferOnly), 'transfer');

      const rawId = col.id !== -1 ? cleanCsvText(get(col.id)) : '';
      const txId = rawId && !seenIds.has(rawId) ? rawId : generateId('tx');
      seenIds.add(txId);

      const tx = db.sanitizeTransaction({
        id: txId,
        date,
        type,
        amountCents,
        description: cleanCsvText(get(col.description)),
        vendor: cleanCsvText(get(col.vendor)),
        accountId,
        coveredByAccountId,
        coveredDate,
        categoryId,
        subcategoryId,
        budgetId,
        subBudgetId,
        highlighted,
        transferOnly,
        notes: cleanCsvText(get(col.notes)),
        createdAt: now + i,
        updatedAt: now + i
      });

      transactions.push(tx);
      if (tx.type === 'income') incomeCount++;
      else expenseCount++;
      if (!minDate || date < minDate) minDate = date;
      if (!maxDate || date > maxDate) maxDate = date;
    }

    if (!transactions.length) throw new Error('No valid transaction rows found in CSV');
    return {
      transactions, newAccounts, skipped,
      unknownBudgetCount, unknownBudgetNames,
      unknownSubBudgetCount, unknownSubBudgetNames,
      incomeCount, expenseCount, minDate, maxDate
    };
  }

  /*
    Parses a month-independent Budgets CSV (Category, Sub-category, unique Budget Item,
    optional Sub-budget Item, Account, Allocation Type, Frequency, Allocation Value,
    Goal fields, Highlighted, Description).
    - Blank Sub-budget Item -> Budget Item row (globally unique by Budget Item name; last row wins).
    - Non-blank Sub-budget Item -> Sub-budget row under that Budget Item (unique per Budget Item;
      uses Goal Date, Highlighted & Description only; ignores account/allocation columns).
  */
  function parseBudgetsCSV(text) {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error('CSV must include a header row and at least one budget row');

    const col = mapCsvHeaders(rows[0], {
      category: ['category', 'group'],
      subcategory: ['sub-category', 'subcategory', 'sub category'],
      budgetItem: ['budget item', 'budget', 'item', 'name'],
      subBudgetItem: ['sub-budget item', 'sub-budget', 'subbudget item', 'subbudget', 'sub budget item', 'sub budget'],
      account: ['account', 'bank account', 'account name'],
      allocType: ['allocation type', 'alloc type', 'mode', 'type'],
      allocPeriod: ['frequency', 'period', 'alloc period'],
      allocValue: ['allocation value', 'alloc value', 'value', 'amount', 'budget amount'],
      goalDate: ['goal date', 'due date', 'target date'],
      goalAmount: ['goal amount', 'goal amt', 'goal', 'target amount'],
      goalSpend: ['goal monthly spend', 'monthly spend', 'expected spend', 'spend'],
      highlighted: ['highlighted', 'highlight', 'flagged', 'flag'],
      description: ['description', 'desc', 'notes', 'note']
    });

    if (col.category === -1) throw new Error('Could not find a Category column in the Budgets CSV');
    if (col.budgetItem === -1) throw new Error('Could not find a Budget Item column in the Budgets CSV');

    const parseAllocType = (raw) => {
      const s = cleanCsvText(raw).toLowerCase().replace(/\s+/g, '_');
      if (s === 'pct_income' || s === '%_income' || s === '%_of_income' || s === 'percent_income') return 'pct_income';
      if (s === 'pct_remainder' || s === '%_remainder' || s === '%_of_remainder' || s === 'percent_remainder') return 'pct_remainder';
      return 'fixed';
    };

    const parseAllocPeriod = (raw) => {
      const s = cleanCsvText(raw).toLowerCase();
      if (s === 'week' || s === 'weekly' || s === 'wk') return 'week';
      if (s === 'year' || s === 'yearly' || s === 'annual' || s === 'yr') return 'year';
      return 'month';
    };

    const byKey = new Map();
    const subByKey = new Map();
    let skipped = 0;

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const get = (cIdx) => (cIdx >= 0 && cIdx < r.length ? r[cIdx] : '');

      const catName = cleanCsvText(get(col.category));
      const subName = cleanCsvText(get(col.subcategory)) || 'General';
      const itemName = cleanCsvText(get(col.budgetItem));
      const subBudgetName = col.subBudgetItem !== -1 ? cleanCsvText(get(col.subBudgetItem)) : '';
      if (!itemName || (!subBudgetName && !catName)) {
        skipped++;
        continue;
      }

      const goalDate = col.goalDate !== -1 ? (parseFlexibleDate(get(col.goalDate)) || '') : '';
      const highlighted = parseCsvBool(get(col.highlighted), 'flagged');
      const description = cleanCsvText(get(col.description));

      if (subBudgetName) {
        const sbKey = `${itemName.toLowerCase()}::${subBudgetName.toLowerCase()}`;
        subByKey.set(sbKey, {
          catName,
          subName,
          itemName,
          subBudgetName,
          goalDate,
          highlighted,
          description
        });
        continue;
      }

      const allocType = col.allocType !== -1 ? parseAllocType(get(col.allocType)) : 'fixed';
      const allocPeriod = col.allocPeriod !== -1 ? parseAllocPeriod(get(col.allocPeriod)) : 'month';

      const rawAllocCell = col.allocValue !== -1 ? get(col.allocValue) : '0';
      const parsedAllocNum = parseMoneyCell(rawAllocCell);
      const safeAllocNum = Number.isFinite(parsedAllocNum) ? Math.max(0, parsedAllocNum) : 0;
      const allocCents = allocType === 'fixed' ? toCents(safeAllocNum) : 0;
      const allocPct = allocType === 'fixed' ? 0 : Math.round(safeAllocNum * 100) / 100;

      const parsedGoalAmt = col.goalAmount !== -1 ? parseMoneyCell(get(col.goalAmount)) : NaN;
      const goalAmountCents = Number.isFinite(parsedGoalAmt) ? Math.max(0, toCents(parsedGoalAmt)) : 0;
      const parsedGoalSpend = col.goalSpend !== -1 ? parseMoneyCell(get(col.goalSpend)) : NaN;
      const goalMonthlySpendCents = Number.isFinite(parsedGoalSpend) ? Math.max(0, toCents(parsedGoalSpend)) : 0;

      // Budget Item names are globally unique across all categories/sub-categories (last row wins)
      const key = itemName.toLowerCase();
      byKey.set(key, {
        catName,
        subName,
        itemName,
        accountName: cleanCsvText(get(col.account)),
        allocType,
        allocPeriod,
        rawAllocNum: safeAllocNum,
        allocCents,
        allocPct,
        goalDate,
        goalAmountCents,
        goalMonthlySpendCents,
        highlighted,
        description
      });
    }

    const parsedRows = Array.from(byKey.values());
    const parsedSubRows = Array.from(subByKey.values());
    if (!parsedRows.length && !parsedSubRows.length) throw new Error('No valid budget rows found in CSV');

    // Compute preview stats by globally unique Budget Item name and per-budget Sub-budget name
    const { state, db } = CPL;
    const budByLower = new Map(state.budgets.map((b) => [b.name.trim().toLowerCase(), b]));

    let updatedCount = 0;
    let addedCount = 0;
    for (const row of parsedRows) {
      if (budByLower.has(row.itemName.toLowerCase())) updatedCount++;
      else addedCount++;
    }

    let subUpdatedCount = 0;
    let subAddedCount = 0;
    for (const sr of parsedSubRows) {
      const existingBud = budByLower.get(sr.itemName.toLowerCase());
      if (existingBud && db.getSubBudgetByName(existingBud.id, sr.subBudgetName)) subUpdatedCount++;
      else subAddedCount++;
    }

    const presentCols = {
      account: col.account !== -1,
      allocType: col.allocType !== -1,
      allocPeriod: col.allocPeriod !== -1,
      allocValue: col.allocValue !== -1,
      goalDate: col.goalDate !== -1,
      goalAmount: col.goalAmount !== -1,
      goalSpend: col.goalSpend !== -1,
      highlighted: col.highlighted !== -1,
      description: col.description !== -1
    };

    return {
      rows: parsedRows,
      subRows: parsedSubRows,
      presentCols,
      updatedCount,
      addedCount,
      subUpdatedCount,
      subAddedCount,
      skipped
    };
  }

  function applyBudgetCsvImport(parsed, mode) {
    const { state, db } = CPL;
    const rows = parsed.rows || [];
    const subRows = parsed.subRows || [];
    const present = parsed.presentCols || {
      account: true, allocType: true, allocPeriod: true, allocValue: true,
      goalDate: true, goalAmount: true, goalSpend: true,
      highlighted: true, description: true
    };
    const isReplace = mode === 'replace';

    // Lookups of existing records by lowercase name so we PRESERVE relational IDs (keeping txns linked!)
    const { resolve: resolveOrCreateAccount } = createAccountResolver(state.accounts);
    const catByLower = new Map(state.categories.map((c) => [c.name.toLowerCase(), c]));
    const subByKey = new Map(state.subcategories.map((s) => [`${s.categoryId}:${s.name.toLowerCase()}`, s]));
    const budByLower = new Map(state.budgets.map((b) => [b.name.trim().toLowerCase(), b]));
    const sbByKey = new Map(state.subbudgets.map((sb) => [`${sb.budgetId}:${sb.name.trim().toLowerCase()}`, sb]));

    const nextCats = isReplace ? [] : [...state.categories];
    const nextSubs = isReplace ? [] : [...state.subcategories];
    const nextBuds = isReplace ? [] : [...state.budgets];
    const nextSubBuds = isReplace ? [] : [...state.subbudgets];

    const keptCatIds = new Set(nextCats.map((c) => c.id));
    const keptSubIds = new Set(nextSubs.map((s) => s.id));
    const keptBudIds = new Set(nextBuds.map((b) => b.id));
    const keptSubBudIds = new Set(nextSubBuds.map((sb) => sb.id));

    const ensureCatSub = (catName, subName) => {
      const cKey = catName.toLowerCase();
      let cat = catByLower.get(cKey);
      if (!cat) {
        cat = { id: generateId('cat'), name: catName, description: '', sortOrder: nextCats.length };
        catByLower.set(cKey, cat);
      }
      if (!keptCatIds.has(cat.id)) {
        cat.sortOrder = nextCats.length;
        nextCats.push(cat);
        keptCatIds.add(cat.id);
      }
      const sKey = `${cat.id}:${subName.toLowerCase()}`;
      let sub = subByKey.get(sKey);
      if (!sub) {
        sub = { id: generateId('sub'), categoryId: cat.id, name: subName, description: '', sortOrder: nextSubs.length };
        subByKey.set(sKey, sub);
      }
      if (!keptSubIds.has(sub.id)) {
        sub.sortOrder = nextSubs.length;
        nextSubs.push(sub);
        keptSubIds.add(sub.id);
      }
      return { cat, sub };
    };

    for (const row of rows) {
      const { sub } = ensureCatSub(row.catName, row.subName);

      // 3. Budget Item (globally unique by name; updates its Category/Sub-category assignment if moved)
      const bKey = row.itemName.toLowerCase();
      let bud = budByLower.get(bKey);

      if (!bud) {
        const accountId = resolveOrCreateAccount(row.accountName);
        bud = {
          id: generateId('bud'),
          subcategoryId: sub.id,
          accountId,
          name: row.itemName,
          description: row.description,
          allocType: row.allocType,
          allocPeriod: row.allocPeriod,
          allocCents: row.allocCents,
          allocPct: row.allocPct,
          defaultPrevCents: 0,
          goalDate: row.goalDate,
          goalAmountCents: row.goalAmountCents,
          goalMonthlySpendCents: row.goalMonthlySpendCents,
          highlighted: row.highlighted,
          sortOrder: nextBuds.length
        };
        budByLower.set(bKey, bud);
      } else {
        bud.name = row.itemName;
        bud.subcategoryId = sub.id;
        if (isReplace || present.account) {
          bud.accountId = row.accountName ? resolveOrCreateAccount(row.accountName) : (isReplace ? db.getDefaultAccountId() : bud.accountId);
        }
        if (isReplace || present.allocType) bud.allocType = row.allocType;
        if (isReplace || present.allocPeriod) bud.allocPeriod = row.allocPeriod;
        if (isReplace || present.allocValue) {
          // If the CSV omitted Allocation Type on merge, respect the existing budget's allocType
          const effType = (isReplace || present.allocType) ? row.allocType : bud.allocType;
          const rawNum = Number.isFinite(row.rawAllocNum)
            ? row.rawAllocNum
            : (row.allocType === 'fixed' ? row.allocCents / 100 : row.allocPct);
          bud.allocCents = effType === 'fixed' ? toCents(rawNum) : 0;
          bud.allocPct = effType === 'fixed' ? 0 : Math.round(rawNum * 100) / 100;
        }
        if (isReplace || present.goalDate) bud.goalDate = row.goalDate;
        if (isReplace || present.goalAmount) bud.goalAmountCents = row.goalAmountCents;
        if (isReplace || present.goalSpend) bud.goalMonthlySpendCents = row.goalMonthlySpendCents;
        if (isReplace || present.highlighted) bud.highlighted = row.highlighted;
        if (isReplace || present.description) bud.description = row.description;
      }

      if (!keptBudIds.has(bud.id)) {
        bud.sortOrder = nextBuds.length;
        nextBuds.push(bud);
        keptBudIds.add(bud.id);
      }
    }

    // 4. Level-4 Sub-budget Items under their parent Budget Item
    const existingCatById = new Map(state.categories.map((c) => [c.id, c]));
    const existingSubById = new Map(state.subcategories.map((s) => [s.id, s]));
    const sbOrderByBud = new Map();
    for (const sb of nextSubBuds) {
      sbOrderByBud.set(sb.budgetId, Math.max(sbOrderByBud.get(sb.budgetId) || 0, (Number(sb.sortOrder) || 0) + 1));
    }
    for (const sr of subRows) {
      const bKey = sr.itemName.toLowerCase();
      let bud = budByLower.get(bKey);
      if (!bud) {
        if (!sr.catName) continue;
        const { sub } = ensureCatSub(sr.catName, sr.subName);
        bud = {
          id: generateId('bud'),
          subcategoryId: sub.id,
          accountId: db.getDefaultAccountId(),
          name: sr.itemName,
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
          sortOrder: nextBuds.length
        };
        budByLower.set(bKey, bud);
      } else if (isReplace && !keptSubIds.has(bud.subcategoryId)) {
        // Ensure the parent Category & Sub-category stay in nextCats/nextSubs so bud is never orphaned
        const origSub = existingSubById.get(bud.subcategoryId);
        const origCat = origSub ? existingCatById.get(origSub.categoryId) : null;
        if (origCat && origSub) {
          if (!keptCatIds.has(origCat.id)) {
            origCat.sortOrder = nextCats.length;
            nextCats.push(origCat);
            keptCatIds.add(origCat.id);
          }
          if (!keptSubIds.has(origSub.id)) {
            origSub.sortOrder = nextSubs.length;
            nextSubs.push(origSub);
            keptSubIds.add(origSub.id);
          }
        } else if (sr.catName) {
          const { sub } = ensureCatSub(sr.catName, sr.subName);
          bud.subcategoryId = sub.id;
        }
      }
      if (!keptBudIds.has(bud.id)) {
        bud.sortOrder = nextBuds.length;
        nextBuds.push(bud);
        keptBudIds.add(bud.id);
      }

      const sbKey = `${bud.id}:${sr.subBudgetName.toLowerCase()}`;
      let sbud = sbByKey.get(sbKey);
      if (!sbud) {
        sbud = {
          id: generateId('sbud'),
          budgetId: bud.id,
          name: sr.subBudgetName,
          description: sr.description,
          goalDate: sr.goalDate,
          highlighted: sr.highlighted,
          sortOrder: 0
        };
        sbByKey.set(sbKey, sbud);
      } else {
        sbud.name = sr.subBudgetName;
        sbud.budgetId = bud.id;
        if (isReplace || present.goalDate) sbud.goalDate = sr.goalDate;
        if (isReplace || present.highlighted) sbud.highlighted = sr.highlighted;
        if (isReplace || present.description) sbud.description = sr.description;
      }

      if (!keptSubBudIds.has(sbud.id)) {
        const order = sbOrderByBud.get(bud.id) || 0;
        sbud.sortOrder = order;
        sbOrderByBud.set(bud.id, order + 1);
        nextSubBuds.push(sbud);
        keptSubBudIds.add(sbud.id);
      }
    }

    state.categories = nextCats;
    state.subcategories = nextSubs;
    state.budgets = nextBuds;
    state.subbudgets = nextSubBuds;
    state.settings.budgetsCustomized = true;

    // Single pass over transactions: keep moved budget items' Category/Sub-category in sync & detach removed items on replace
    const nextBudById = new Map(nextBuds.map((b) => [b.id, b]));
    const nextSubById = new Map(nextSubs.map((s) => [s.id, s]));
    for (const t of state.transactions) {
      if (t.budgetId && nextBudById.has(t.budgetId)) {
        const linkedSub = nextSubById.get(nextBudById.get(t.budgetId).subcategoryId);
        if (linkedSub) {
          t.subcategoryId = linkedSub.id;
          t.categoryId = linkedSub.categoryId;
        }
        if (isReplace && t.subBudgetId && !keptSubBudIds.has(t.subBudgetId)) {
          t.subBudgetId = '';
        }
      } else if (isReplace) {
        if (t.categoryId && !keptCatIds.has(t.categoryId)) {
          t.categoryId = '';
          t.subcategoryId = '';
          t.budgetId = '';
          t.subBudgetId = '';
        } else if (t.subcategoryId && !keptSubIds.has(t.subcategoryId)) {
          t.subcategoryId = '';
          t.budgetId = '';
          t.subBudgetId = '';
        } else if (t.budgetId && !keptBudIds.has(t.budgetId)) {
          t.budgetId = '';
          t.subBudgetId = '';
        } else if (t.subBudgetId && !keptSubBudIds.has(t.subBudgetId)) {
          t.subBudgetId = '';
        }
      }
    }

    // On replace, scrub removed budgetIds from monthly carryovers
    if (isReplace) {
      for (const m of state.months) {
        if (!m.prevBalancesCents) continue;
        for (const bid of Object.keys(m.prevBalancesCents)) {
          if (!keptBudIds.has(bid)) delete m.prevBalancesCents[bid];
        }
      }
    }

    const subNote = subRows.length ? ` & ${subRows.length} sub-budget${subRows.length === 1 ? '' : 's'}` : '';
    return isReplace
      ? `Replaced budgets with ${rows.length} CSV item${rows.length === 1 ? '' : 's'}${subNote}`
      : `Updated ${parsed.updatedCount} & added ${parsed.addedCount} budget item${rows.length === 1 ? '' : 's'}${subNote}`;
  }

  /*
    Parses a Month Balances CSV:
      Month, Budget Item, End of Last Month, Start of This Month (if End of Last Month empty)
    - Uses End of Last Month whenever non-empty (including explicit 0 / 0.00).
    - If End of Last Month is blank and Start of This Month is filled, computes
      End of Last Month = Start of This Month - Allocated Monthly for that month
      (relying on budgets and that month's Monthly Income already being set in the app).
    - Supports single or multiple months in one file; skips unknown Budget Item names.
  */
  function parseMonthCell(raw) {
    const s = cleanCsvText(raw);
    if (!s) return null;
    if (isValidYearMonth(s)) return s;
    const iso = parseFlexibleDate(s);
    return iso ? iso.slice(0, 7) : null;
  }

  function parseMonthBalancesCSV(text) {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error('CSV must include a header row and at least one month balance row');

    const col = mapCsvHeaders(rows[0], {
      month: ['month', 'ym'],
      budgetItem: ['budget item', 'budget', 'item', 'name'],
      prevBalance: ['end of last month', 'last mo end', 'last month', 'prev balance', 'carryover'],
      startBalance: [
        'start of this month (if end of last month empty)',
        'start of this month',
        'start of month',
        'start balance',
        'starting balance'
      ]
    });

    if (col.month === -1) throw new Error('Could not find a Month column in the Month Balances CSV');
    if (col.budgetItem === -1) throw new Error('Could not find a Budget Item column in the Month Balances CSV');
    if (col.prevBalance === -1 && col.startBalance === -1) {
      throw new Error('Could not find an End of Last Month or Start of This Month column');
    }

    const { db } = CPL;
    const snapCache = new Map();
    const getSnap = (ym) => {
      if (!snapCache.has(ym)) snapCache.set(ym, CPL.budget.computeBudgetSnapshot(ym));
      return snapCache.get(ym);
    };

    const byKey = new Map();
    let skipped = 0;
    let unknownCount = 0;
    const unknownNames = [];

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const get = (cIdx) => (cIdx >= 0 && cIdx < r.length ? r[cIdx] : '');

      const ym = parseMonthCell(get(col.month));
      const itemName = cleanCsvText(get(col.budgetItem));
      if (!ym || !itemName) {
        skipped++;
        continue;
      }

      const bud = db.getBudgetByName(itemName);
      if (!bud) {
        unknownCount++;
        if (unknownNames.length < 5 && !unknownNames.includes(itemName)) unknownNames.push(itemName);
        continue;
      }

      const rawPrev = col.prevBalance !== -1 ? cleanCsvText(get(col.prevBalance)) : '';
      const rawStart = col.startBalance !== -1 ? cleanCsvText(get(col.startBalance)) : '';

      let prevCents = null;
      let derivedFromStart = false;
      if (rawPrev !== '') {
        const parsedPrev = parseMoneyCell(rawPrev);
        if (!Number.isFinite(parsedPrev)) {
          skipped++;
          continue;
        }
        prevCents = toCents(parsedPrev);
      } else if (rawStart !== '') {
        const parsedStart = parseMoneyCell(rawStart);
        if (!Number.isFinite(parsedStart)) {
          skipped++;
          continue;
        }
        const snap = getSnap(ym);
        const monthlyAllocCents = snap.bucketsById?.get(bud.id)?.monthlyAllocCents || 0;
        prevCents = toCents(parsedStart) - monthlyAllocCents;
        derivedFromStart = true;
      } else {
        skipped++;
        continue;
      }

      byKey.set(`${ym}::${bud.id}`, {
        ym,
        budgetId: bud.id,
        budgetName: bud.name,
        prevCents,
        derivedFromStart
      });
    }

    const entries = Array.from(byKey.values());
    if (!entries.length) {
      if (unknownCount > 0) {
        throw new Error(`No matching Budget Items found (${unknownCount} unknown — import Budgets CSV first)`);
      }
      throw new Error('No valid month balance rows found in CSV');
    }

    const months = Array.from(new Set(entries.map((e) => e.ym))).sort();
    const derivedFromStartCount = entries.filter((e) => e.derivedFromStart).length;

    return {
      entries,
      months,
      derivedFromStartCount,
      unknownCount,
      unknownNames,
      skipped
    };
  }

  // Updates ONLY months[ym].prevBalancesCents (never overwrites budget.defaultPrevCents or other months)
  function applyMonthBalancesCsvImport(parsed, mode) {
    const { state } = CPL;
    const { entries, months } = parsed;
    const monthByYm = new Map(state.months.map((m) => [m.ym, m]));

    const ensureMonthRec = (ym) => {
      let m = monthByYm.get(ym);
      if (!m) {
        m = { ym, incomeCents: null, prevBalancesCents: {} };
        state.months.push(m);
        monthByYm.set(ym, m);
      }
      if (!m.prevBalancesCents || typeof m.prevBalancesCents !== 'object') {
        m.prevBalancesCents = {};
      }
      return m;
    };

    if (mode === 'replace') {
      for (const ym of months) {
        ensureMonthRec(ym).prevBalancesCents = {};
      }
    }

    for (const entry of entries) {
      ensureMonthRec(entry.ym).prevBalancesCents[entry.budgetId] = entry.prevCents;
    }

    state.settings.budgetsCustomized = true;
    const monthLabel = months.length === 1 ? months[0] : `${months.length} months`;
    return mode === 'replace'
      ? `Replaced ${monthLabel} balances (${entries.length} item${entries.length === 1 ? '' : 's'})`
      : `Updated ${entries.length} balance${entries.length === 1 ? '' : 's'} for ${monthLabel}`;
  }

  // -------------------------------------------------------------------------
  // 3. File Handlers, Duplicate Detection & Apply Import (JSON + CSV)
  // -------------------------------------------------------------------------
  function normalizeDupText(str) {
    return String(str || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  // Fingerprint used to spot re-imported bank rows (date + type + exact cents + normalized description/vendor)
  function txDuplicateKey(t) {
    const label = normalizeDupText(t.description) || normalizeDupText(t.vendor);
    return `${t.date || ''}|${t.type || 'expense'}|${Math.round(Number(t.amountCents) || 0)}|${label}`;
  }

  /*
    Multiset (count-based) duplicate detection against existing transactions:
    - If you already have 1 coffee for $5.50 today and re-import a statement with 1 coffee,
      it is flagged as a likely duplicate (existing count 1 -> 0).
    - If you bought a SECOND $5.50 coffee today and re-import a statement with 2 coffees,
      the first is flagged as a duplicate (1 -> 0) and the second is kept as new!
    - Also catches exact ID matches when re-importing a Clear Path Ledger CSV export.
  */
  function detectCsvDuplicates(incomingTxs, existingTxs) {
    const existingById = new Map();
    const existingKeyCounts = new Map();
    for (const t of existingTxs || []) {
      const k = txDuplicateKey(t);
      if (t.id) existingById.set(t.id, k);
      existingKeyCounts.set(k, (existingKeyCounts.get(k) || 0) + 1);
    }

    const unique = [];
    const duplicates = [];
    for (const t of incomingTxs || []) {
      if (t.id && existingById.has(t.id)) {
        const matchedKey = existingById.get(t.id);
        const avail = existingKeyCounts.get(matchedKey) || 0;
        if (avail > 0) existingKeyCounts.set(matchedKey, avail - 1);
        existingById.delete(t.id);
        duplicates.push(t);
        continue;
      }
      const k = txDuplicateKey(t);
      const avail = existingKeyCounts.get(k) || 0;
      if (avail > 0) {
        existingKeyCounts.set(k, avail - 1);
        duplicates.push(t);
      } else {
        unique.push(t);
      }
    }
    return { unique, duplicates };
  }

  function resetImportDupUI() {
    const dupBox = $('importDupBox');
    if (dupBox) dupBox.hidden = true;
    const dupList = $('importDupList');
    if (dupList) dupList.innerHTML = '';
    const skipToggle = $('importSkipDuplicatesToggle');
    if (skipToggle) skipToggle.checked = true;
    const mergeBtn = $('importMergeBtn');
    if (mergeBtn) mergeBtn.disabled = false;
  }

  function syncCsvImportActionUI() {
    const pending = CPL.state.pendingImport;
    if (!pending || pending.kind !== 'csv') return;
    const { transactions, unique, duplicates } = pending.data;
    const skipDups = Boolean($('importSkipDuplicatesToggle')?.checked) && duplicates.length > 0;
    const addCount = skipDups ? unique.length : transactions.length;
    const mergeBtn = $('importMergeBtn');
    if (!mergeBtn) return;
    if (duplicates.length > 0) {
      mergeBtn.disabled = addCount === 0;
      mergeBtn.textContent = addCount === 0
        ? 'No new transactions'
        : skipDups
          ? `Add ${addCount} new`
          : `Add all ${addCount}`;
    } else {
      mergeBtn.disabled = false;
      mergeBtn.textContent = 'Add to existing';
    }
  }

  function utf8EncodingNote(rawText) {
    return rawText.includes('\uFFFD')
      ? ' Note: non-UTF-8 characters detected — re-save as "CSV UTF-8" in Excel to preserve emojis.'
      : '';
  }

  function showImportPreviewBox() {
    const box = $('importModeBox');
    box.hidden = false;
    box.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }

  function readTextFileInput(e, onText, fallbackErr) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        onText(String(reader.result));
      } catch (err) {
        showToast(err?.message || fallbackErr);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleJsonImportSelected(e) {
    readTextFileInput(e, (rawText) => {
      const parsed = JSON.parse(rawText);
      if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.transactions)) {
        throw new Error(`Expected Clear Path Ledger v2 JSON backup (schemaVersion: ${SCHEMA_VERSION})`);
      }
      resetImportDupUI();
      CPL.state.pendingImport = { kind: 'json', data: parsed };
      const accCount = Array.isArray(parsed.accounts) ? parsed.accounts.length : 0;
      const budCount = Array.isArray(parsed.budgets) ? parsed.budgets.length : 0;
      const subBudCount = Array.isArray(parsed.subbudgets) ? parsed.subbudgets.length : 0;
      const subNote = subBudCount ? ` (${subBudCount} sub-budget${subBudCount === 1 ? '' : 's'})` : '';
      $('importPreviewText').textContent =
        `JSON ready: ${parsed.transactions.length} transactions, ${accCount} accounts, and ${budCount} budgets${subNote}.`;
      $('importMergeBtn').textContent = 'Merge with existing';
      $('importReplaceBtn').textContent = 'Replace all data';
      showImportPreviewBox();
    }, 'Could not read JSON backup file');
  }

  function handleCsvImportSelected(e) {
    readTextFileInput(e, (rawText) => {
      const parsed = parseTransactionsCSV(rawText);
      const { unique, duplicates } = detectCsvDuplicates(parsed.transactions, CPL.state.transactions);
      parsed.unique = unique;
      parsed.duplicates = duplicates;
      CPL.state.pendingImport = { kind: 'csv', data: parsed };

      const range = parsed.minDate && parsed.maxDate ? ` (${parsed.minDate} to ${parsed.maxDate})` : '';
      const skippedNote = parsed.skipped > 0 ? ` ${parsed.skipped} blank/invalid row${parsed.skipped === 1 ? '' : 's'} skipped.` : '';
      const unknownBudNote = parsed.unknownBudgetCount > 0
        ? ` ${parsed.unknownBudgetCount} row${parsed.unknownBudgetCount === 1 ? '' : 's'} had unknown Budget Item${parsed.unknownBudgetNames.length ? ` (${parsed.unknownBudgetNames.join(', ')})` : ''} and will import uncategorized.`
        : '';
      const unknownSubBudNote = parsed.unknownSubBudgetCount > 0
        ? ` ${parsed.unknownSubBudgetCount} row${parsed.unknownSubBudgetCount === 1 ? '' : 's'} had unknown Sub-budget Item${parsed.unknownSubBudgetNames.length ? ` (${parsed.unknownSubBudgetNames.join(', ')})` : ''} and will tag to the parent Budget Item only.`
        : '';
      const encodingNote = utf8EncodingNote(rawText);
      $('importPreviewText').textContent =
        `Transactions CSV ready: ${parsed.transactions.length} transaction${parsed.transactions.length === 1 ? '' : 's'} (${parsed.incomeCount} income, ${parsed.expenseCount} expense${parsed.expenseCount === 1 ? '' : 's'})${range}.${skippedNote}${unknownBudNote}${unknownSubBudNote}${encodingNote} Replace only swaps transactions and keeps your budgets, categories & settings.`;
      $('importReplaceBtn').textContent = 'Replace transactions';

      const dupBox = $('importDupBox');
      const skipToggle = $('importSkipDuplicatesToggle');
      if (duplicates.length > 0 && dupBox) {
        dupBox.hidden = false;
        if (skipToggle) skipToggle.checked = true;
        $('importDupSummary').textContent =
          `Skip ${duplicates.length} likely duplicate${duplicates.length === 1 ? '' : 's'} (matching date, amount & description)`;
        const sample = duplicates.slice(0, 10);
        const extra = duplicates.length - sample.length;
        const itemsHtml = sample
          .map((t) => {
            const title = t.description || t.vendor || 'Untitled';
            const amt = formatMoneyCents(t.amountCents, { type: t.type });
            return `<li><span class="tabular">${escapeHtml(t.date)}</span> · <span>${escapeHtml(title)}</span> · <strong class="tabular">${escapeHtml(amt)}</strong></li>`;
          })
          .join('');
        const moreLi = extra > 0 ? `<li class="text-muted">…and ${extra} more</li>` : '';
        $('importDupList').innerHTML = itemsHtml + moreLi;
      } else {
        resetImportDupUI();
      }
      syncCsvImportActionUI();
      showImportPreviewBox();
    }, 'Could not read CSV file');
  }

  function handleBudgetCsvImportSelected(e) {
    readTextFileInput(e, (rawText) => {
      const parsed = parseBudgetsCSV(rawText);
      if (!$('manageDialog').open) CPL.app.openManageModal('data');
      resetImportDupUI();
      CPL.state.pendingImport = { kind: 'budget-csv', data: parsed };
      const skippedNote = parsed.skipped > 0 ? ` ${parsed.skipped} blank/invalid row${parsed.skipped === 1 ? '' : 's'} skipped.` : '';
      const subCount = (parsed.subRows || []).length;
      const subNote = subCount > 0
        ? ` plus ${subCount} sub-budget${subCount === 1 ? '' : 's'} (${parsed.subUpdatedCount || 0} update, ${parsed.subAddedCount || 0} new)`
        : '';
      const encodingNote = utf8EncodingNote(rawText);
      $('importPreviewText').textContent =
        `Budgets CSV ready: ${parsed.rows.length} item${parsed.rows.length === 1 ? '' : 's'} (${parsed.updatedCount} matching existing to update, ${parsed.addedCount} new)${subNote}.${skippedNote}${encodingNote} Your transactions, month balances, accounts & settings are preserved.`;
      $('importMergeBtn').textContent = 'Update & add budgets';
      $('importReplaceBtn').textContent = 'Replace all budgets';
      showImportPreviewBox();
    }, 'Could not read Budgets CSV file');
  }

  function handleMonthCsvImportSelected(e) {
    readTextFileInput(e, (rawText) => {
      const parsed = parseMonthBalancesCSV(rawText);
      if (!$('manageDialog').open) CPL.app.openManageModal('data');
      resetImportDupUI();
      CPL.state.pendingImport = { kind: 'month-csv', data: parsed };
      const monthList = parsed.months.join(', ');
      const startNote = parsed.derivedFromStartCount > 0
        ? ` ${parsed.derivedFromStartCount} calculated from Start of This Month.`
        : '';
      const unknownNote = parsed.unknownCount > 0
        ? ` ${parsed.unknownCount} skipped (unknown budget item${parsed.unknownNames.length ? `: ${parsed.unknownNames.join(', ')}` : ''}).`
        : '';
      const skippedNote = parsed.skipped > 0 ? ` ${parsed.skipped} blank/invalid row${parsed.skipped === 1 ? '' : 's'} skipped.` : '';
      const encodingNote = utf8EncodingNote(rawText);
      $('importPreviewText').textContent =
        `Month Balances CSV ready (${monthList}): ${parsed.entries.length} balance${parsed.entries.length === 1 ? '' : 's'}.${startNote}${unknownNote}${skippedNote}${encodingNote} Only updates End of Last Month carryovers for the listed month${parsed.months.length === 1 ? '' : 's'}.`;
      $('importMergeBtn').textContent = 'Update month balances';
      $('importReplaceBtn').textContent = parsed.months.length === 1 ? `Replace ${parsed.months[0]} balances` : 'Replace listed months';
      showImportPreviewBox();
    }, 'Could not read Month Balances CSV file');
  }

  function mergeById(baseList, incomingList, keyField = 'id') {
    const map = new Map(baseList.map((item) => [item[keyField], item]));
    for (const item of incomingList || []) {
      if (item && item[keyField]) map.set(item[keyField], item);
    }
    return Array.from(map.values());
  }

  // Enforces unique natural keys (e.g. lowercase name or parentId:name) during JSON merge, remapping colliding incoming IDs
  function mergeUniqueByKey(baseList, incomingList, getKey, onCollide = null) {
    const byId = new Map(baseList.map((r) => [r.id, r]));
    const idByKey = new Map();
    for (const r of baseList) {
      const k = getKey(r);
      if (k && !idByKey.has(k)) idByKey.set(k, r.id);
    }
    const idRemap = new Map();

    for (const inc of incomingList || []) {
      if (!inc || !inc.id) continue;
      const key = getKey(inc);
      const existingByKeyId = key ? idByKey.get(key) : null;
      if (existingByKeyId && existingByKeyId !== inc.id) {
        idRemap.set(inc.id, existingByKeyId);
        const existingRec = byId.get(existingByKeyId);
        const merged = onCollide ? onCollide(existingRec, inc) : { ...inc, id: existingByKeyId };
        byId.set(existingByKeyId, merged);
      } else {
        const prev = byId.get(inc.id);
        if (prev) {
          const prevKey = getKey(prev);
          if (prevKey && prevKey !== key && idByKey.get(prevKey) === inc.id) {
            idByKey.delete(prevKey);
          }
        }
        byId.set(inc.id, inc);
        if (key) idByKey.set(key, inc.id);
      }
    }
    return { list: Array.from(byId.values()), idRemap };
  }

  function mergeMonths(baseList, incomingList) {
    const map = new Map(
      baseList.map((m) => [m.ym, { ...m, prevBalancesCents: { ...(m.prevBalancesCents || {}) } }])
    );
    for (const inc of incomingList || []) {
      if (!inc || !inc.ym) continue;
      const cur = map.get(inc.ym);
      if (!cur) {
        map.set(inc.ym, { ...inc, prevBalancesCents: { ...(inc.prevBalancesCents || {}) } });
      } else {
        map.set(inc.ym, {
          ym: inc.ym,
          incomeCents: inc.incomeCents !== null ? inc.incomeCents : cur.incomeCents,
          prevBalancesCents: { ...cur.prevBalancesCents, ...(inc.prevBalancesCents || {}) }
        });
      }
    }
    return Array.from(map.values());
  }

  async function applyImport(mode) {
    const { state, db } = CPL;
    const pending = state.pendingImport;
    if (!pending) return;

    let toastMsg = '';
    let persistTask = null;

    if (pending.kind === 'budget-csv') {
      toastMsg = applyBudgetCsvImport(pending.data, mode);
    } else if (pending.kind === 'month-csv') {
      toastMsg = applyMonthBalancesCsvImport(pending.data, mode);
      const touchedYms = new Set(pending.data.months);
      persistTask = () => {
        const touchedMonths = state.months.filter((m) => touchedYms.has(m.ym));
        return db.runAtomic(['months', 'settings'], (tx) => {
          const mStore = tx.objectStore('months');
          for (const m of touchedMonths) mStore.put(m);
          tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
        });
      };
    } else if (pending.kind === 'csv') {
      const { transactions: importedTxs, newAccounts } = pending.data;
      if (mode === 'replace') {
        if (newAccounts.length) state.accounts.push(...newAccounts);
        state.transactions = importedTxs;
        toastMsg = `Replaced with ${importedTxs.length} CSV transaction${importedTxs.length === 1 ? '' : 's'}`;
        persistTask = () =>
          db.runAtomic(['transactions', 'accounts'], (tx) => {
            const txStore = tx.objectStore('transactions');
            txStore.clear();
            for (const t of state.transactions) txStore.put(t);
            const accStore = tx.objectStore('accounts');
            for (const a of newAccounts) accStore.put(a);
          });
      } else {
        const skipDups = Boolean($('importSkipDuplicatesToggle')?.checked);
        const { unique, duplicates } = detectCsvDuplicates(importedTxs, state.transactions);
        const rawToAdd = skipDups ? unique : importedTxs;
        const skippedDups = skipDups ? duplicates.length : 0;

        // Guarantee every appended transaction has a unique ID (prevents memory/IndexedDB desync when re-importing with IDs)
        const usedTxIds = new Set(state.transactions.map((t) => t.id));
        const toAdd = rawToAdd.map((t) => {
          if (!usedTxIds.has(t.id)) {
            usedTxIds.add(t.id);
            return t;
          }
          const freshId = generateId('tx');
          usedTxIds.add(freshId);
          return { ...t, id: freshId };
        });

        let neededAccounts = [];
        if (newAccounts.length && toAdd.length) {
          const usedAccIds = new Set();
          for (const t of toAdd) {
            if (t.accountId) usedAccIds.add(t.accountId);
            if (t.coveredByAccountId) usedAccIds.add(t.coveredByAccountId);
          }
          neededAccounts = newAccounts.filter((a) => usedAccIds.has(a.id));
          if (neededAccounts.length) state.accounts.push(...neededAccounts);
        }
        state.transactions = [...state.transactions, ...toAdd];
        persistTask = () => {
          if (!toAdd.length && !neededAccounts.length) return Promise.resolve(true);
          const stores = neededAccounts.length ? ['transactions', 'accounts'] : ['transactions'];
          return db.runAtomic(stores, (tx) => {
            const txStore = tx.objectStore('transactions');
            for (const t of toAdd) txStore.put(t);
            if (neededAccounts.length) {
              const accStore = tx.objectStore('accounts');
              for (const a of neededAccounts) accStore.put(a);
            }
          });
        };
        if (!toAdd.length && skippedDups > 0) {
          toastMsg = `No new transactions (${skippedDups} duplicate${skippedDups === 1 ? '' : 's'} skipped)`;
        } else if (skippedDups > 0) {
          toastMsg = `Added ${toAdd.length} new transaction${toAdd.length === 1 ? '' : 's'} (${skippedDups} duplicate${skippedDups === 1 ? '' : 's'} skipped)`;
        } else {
          toastMsg = `Added ${toAdd.length} CSV transaction${toAdd.length === 1 ? '' : 's'}`;
        }
      }
    } else {
      const d = pending.data;
      const importedAccounts = (Array.isArray(d.accounts) ? d.accounts : []).map((a, i) => db.sanitizeAccount(a, i)).filter(Boolean);
      const importedCats = (Array.isArray(d.categories) ? d.categories : []).map((c, i) => db.sanitizeCategory(c, i)).filter(Boolean);
      const importedSubs = (Array.isArray(d.subcategories) ? d.subcategories : []).map((s, i) => db.sanitizeSubcategory(s, i)).filter(Boolean);
      const importedMonths = (Array.isArray(d.months) ? d.months : []).map(db.sanitizeMonth).filter(Boolean);

      // Update accounts first so budgets & transactions with missing accountId resolve against the restored accounts
      let accIdRemap = new Map();
      if (mode === 'replace') {
        state.accounts = importedAccounts.length ? importedAccounts : state.accounts;
      } else {
        const resAcc = mergeUniqueByKey(
          state.accounts,
          importedAccounts,
          (a) => String(a.name || '').trim().toLowerCase(),
          (cur, inc) => ({
            ...cur,
            shortName: inc.shortName || cur.shortName || '',
            color: inc.color || cur.color || ''
          })
        );
        state.accounts = resAcc.list;
        accIdRemap = resAcc.idRemap;
      }

      const importedBuds = (Array.isArray(d.budgets) ? d.budgets : []).map((b, i) => db.sanitizeBudget(b, i)).filter(Boolean);
      const importedSubBuds = (Array.isArray(d.subbudgets) ? d.subbudgets : []).map((sb, i) => db.sanitizeSubBudget(sb, i)).filter(Boolean);
      const importedTxs = (Array.isArray(d.transactions) ? d.transactions : []).map(db.sanitizeTransaction).filter(Boolean);

      if (mode === 'replace') {
        state.categories = importedCats;
        state.subcategories = importedSubs;
        state.budgets = importedBuds;
        state.subbudgets = importedSubBuds;
        state.months = importedMonths;
        state.transactions = importedTxs;
        if (d.settings && typeof d.settings === 'object') {
          state.settings = db.sanitizeSettings(d.settings);
          if (d.settings.budgetsCustomized === undefined) {
            state.settings.budgetsCustomized = db.inferBudgetsCustomized();
          }
        }
        toastMsg = 'Backup restored';
      } else {
        const { list: mergedCats, idRemap: catIdRemap } = mergeUniqueByKey(
          state.categories,
          importedCats,
          (c) => String(c.name || '').trim().toLowerCase(),
          (cur, inc) => ({
            ...cur,
            description: inc.description || cur.description || ''
          })
        );
        state.categories = mergedCats;

        const remappedSubs = catIdRemap.size
          ? importedSubs.map((s) => (s.categoryId && catIdRemap.has(s.categoryId) ? { ...s, categoryId: catIdRemap.get(s.categoryId) } : s))
          : importedSubs;
        const { list: mergedSubs, idRemap: subIdRemap } = mergeUniqueByKey(
          state.subcategories,
          remappedSubs,
          (s) => (s.categoryId && String(s.name || '').trim() ? `${s.categoryId}:${String(s.name).trim().toLowerCase()}` : ''),
          (cur, inc) => ({
            ...cur,
            description: inc.description || cur.description || ''
          })
        );
        state.subcategories = mergedSubs;

        const remappedBuds = (accIdRemap.size || subIdRemap.size)
          ? importedBuds.map((b) => {
            let next = b;
            if (next.accountId && accIdRemap.has(next.accountId)) next = { ...next, accountId: accIdRemap.get(next.accountId) };
            if (next.subcategoryId && subIdRemap.has(next.subcategoryId)) next = { ...next, subcategoryId: subIdRemap.get(next.subcategoryId) };
            return next;
          })
          : importedBuds;
        const { list: mergedBuds, idRemap: budIdRemap } = mergeUniqueByKey(
          state.budgets,
          remappedBuds,
          (b) => String(b.name || '').trim().toLowerCase()
        );
        state.budgets = mergedBuds;

        const remappedSubBuds = budIdRemap.size
          ? importedSubBuds.map((sb) => (sb.budgetId && budIdRemap.has(sb.budgetId) ? { ...sb, budgetId: budIdRemap.get(sb.budgetId) } : sb))
          : importedSubBuds;
        const { list: mergedSubBuds, idRemap: sbIdRemap } = mergeUniqueByKey(
          state.subbudgets,
          remappedSubBuds,
          (sb) => (sb.budgetId && String(sb.name || '').trim() ? `${sb.budgetId}:${String(sb.name).trim().toLowerCase()}` : '')
        );
        state.subbudgets = mergedSubBuds;

        const remappedMonths = budIdRemap.size
          ? importedMonths.map((m) => {
            const nextPrev = {};
            for (const [bid, cents] of Object.entries(m.prevBalancesCents || {})) {
              nextPrev[budIdRemap.get(bid) || bid] = cents;
            }
            return { ...m, prevBalancesCents: nextPrev };
          })
          : importedMonths;
        const hasTxRemap = accIdRemap.size || catIdRemap.size || subIdRemap.size || budIdRemap.size || sbIdRemap.size;
        const remappedTxs = hasTxRemap
          ? importedTxs.map((t) => {
            let next = t;
            if (next.accountId && accIdRemap.has(next.accountId)) next = { ...next, accountId: accIdRemap.get(next.accountId) };
            if (next.coveredByAccountId && accIdRemap.has(next.coveredByAccountId)) next = { ...next, coveredByAccountId: accIdRemap.get(next.coveredByAccountId) };
            if (next.categoryId && catIdRemap.has(next.categoryId)) next = { ...next, categoryId: catIdRemap.get(next.categoryId) };
            if (next.subcategoryId && subIdRemap.has(next.subcategoryId)) next = { ...next, subcategoryId: subIdRemap.get(next.subcategoryId) };
            if (next.budgetId && budIdRemap.has(next.budgetId)) next = { ...next, budgetId: budIdRemap.get(next.budgetId) };
            if (next.subBudgetId && sbIdRemap.has(next.subBudgetId)) next = { ...next, subBudgetId: sbIdRemap.get(next.subBudgetId) };
            return next;
          })
          : importedTxs;

        state.months = mergeMonths(state.months, remappedMonths);
        state.transactions = mergeById(state.transactions, remappedTxs);

        // Keep every budget- or subcategory-linked transaction's hierarchy consistent with the merged tree
        const mergedBudById = new Map(state.budgets.map((b) => [b.id, b]));
        const mergedSubById = new Map(state.subcategories.map((s) => [s.id, s]));
        for (const t of state.transactions) {
          if (t.budgetId) {
            const b = mergedBudById.get(t.budgetId);
            const s = b ? mergedSubById.get(b.subcategoryId) : null;
            if (s) {
              t.subcategoryId = s.id;
              t.categoryId = s.categoryId;
            }
          } else if (t.subcategoryId) {
            const s = mergedSubById.get(t.subcategoryId);
            if (s) t.categoryId = s.categoryId;
          }
        }

        if (d.settings && d.settings.vendorStyles && typeof d.settings.vendorStyles === 'object') {
          state.settings.vendorStyles = {
            ...db.sanitizeVendorStyles(d.settings.vendorStyles),
            ...db.sanitizeVendorStyles(state.settings.vendorStyles)
          };
        }
        if (!state.settings.budgetsCustomized && db.inferBudgetsCustomized()) {
          state.settings.budgetsCustomized = true;
        }
        toastMsg = `Merged ${importedTxs.length} transactions`;
      }
    }

    db.rebuildIndexes();
    const saved = await (persistTask ? persistTask() : db.replaceAll());
    state.pendingImport = null;
    resetImportDupUI();
    $('importModeBox').hidden = true;
    CPL.app.afterBulkDataChange();
    if (saved) showToast(toastMsg);
  }

  CPL.csv = {
    buildTransactionsCSV,
    buildBudgetsCSV,
    buildMonthBalancesCSV,
    exportTransactionsCSV,
    exportBudgetsCSV,
    exportMonthBalancesCSV,
    exportJSON,
    parseCSVRows,
    parseFlexibleDate,
    parseMoneyCell,
    parseTransactionsCSV,
    parseBudgetsCSV,
    parseMonthBalancesCSV,
    txDuplicateKey,
    detectCsvDuplicates,
    syncCsvImportActionUI,
    resetImportDupUI,
    applyBudgetCsvImport,
    applyMonthBalancesCsvImport,
    handleJsonImportSelected,
    handleCsvImportSelected,
    handleBudgetCsvImportSelected,
    handleMonthCsvImportSelected,
    applyImport
  };
})();
