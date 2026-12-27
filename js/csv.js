/*
  ============================================================================
  CLEAR PATH LEDGER — CSV & JSON Export / Import (js/csv.js)
  ============================================================================
  - Zero-dependency RFC 4180 CSV parser & formula-safe CSV exporter.
  - Supports both Clear Path Ledger's own CSV exports AND bank statement CSVs
    (DD/MM/YYYY or YYYY-MM-DD, Amount / Signed Amount / Debit & Credit).
  - Smart relational matching: maps CSV account/category/sub-category/budget
    names (case-insensitive) directly to relational IDs, and auto-creates any
    new Bank Account names encountered in the CSV.
  - JSON Backup (Schema v2): full lossless snapshot of all 7 relational tables.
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
    escapeHtml,
    generateId,
    todayISO,
    currentMonthISO,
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

  // Prefixes risky spreadsheet formula prefixes (=, +, -, @) with a single quote
  function csvEscape(val, { safeText = false } = {}) {
    let s = String(val ?? '');
    if (safeText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportTransactionsCSV(rows) {
    const { db } = CPL;
    const headers = [
      'Date', 'Type', 'Amount', 'Signed Amount', 'Description', 'Vendor',
      'Bank Account', 'Covered By Account', 'Covered Date',
      'Category', 'Sub-category', 'Budget Item', 'Transfer Only', 'Highlighted', 'Notes'
    ];
    const lines = [headers.join(',')];
    for (const t of rows) {
      const signedCents = t.type === 'income' ? t.amountCents : -t.amountCents;
      lines.push(
        [
          csvEscape(t.date),
          csvEscape(t.type),
          csvEscape(centsToFixed(t.amountCents)),
          csvEscape(centsToFixed(signedCents)),
          csvEscape(t.description, { safeText: true }),
          csvEscape(t.vendor, { safeText: true }),
          csvEscape(db.getAccountName(t.accountId), { safeText: true }),
          csvEscape(db.getAccountName(t.coveredByAccountId), { safeText: true }),
          csvEscape(t.coveredDate || ''),
          csvEscape(db.getCategoryName(t.categoryId), { safeText: true }),
          csvEscape(db.getSubcategoryName(t.subcategoryId), { safeText: true }),
          csvEscape(db.getBudgetName(t.budgetId), { safeText: true }),
          csvEscape(t.transferOnly ? 'yes' : ''),
          csvEscape(t.highlighted ? 'yes' : ''),
          csvEscape(t.notes, { safeText: true })
        ].join(',')
      );
    }
    triggerDownload(`clear-path-transactions-${todayISO()}.csv`, lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(`Exported ${rows.length} transaction${rows.length === 1 ? '' : 's'} to CSV`);
  }

  function exportBudgetsCSV(ym) {
    const targetYm = ym || CPL.state.budgetMonth || currentMonthISO();
    const snap = CPL.budget.computeBudgetSnapshot(targetYm);
    const headers = [
      'Month', 'Category', 'Sub-category', 'Budget Item', 'Account',
      'Allocation Type', 'Frequency', 'Allocation Value', 'Allocated Monthly',
      '% of Income', 'End of Last Month', 'Month Activity', 'Live Balance',
      'Goal Date', 'Goal Amount', 'Goal Monthly Spend', 'Highlighted', 'Description'
    ];
    const lines = [headers.join(',')];
    for (const b of snap.buckets) {
      const pctStr = snap.manualIncomeCents > 0
        ? `${((b.monthlyAllocCents / snap.manualIncomeCents) * 100).toFixed(1)}%`
        : '';
      const rawValue = b.allocType === 'fixed' ? centsToFixed(b.allocCentsRaw) : String(b.allocPct);
      lines.push(
        [
          csvEscape(targetYm),
          csvEscape(b.catName, { safeText: true }),
          csvEscape(b.subName, { safeText: true }),
          csvEscape(b.itemName, { safeText: true }),
          csvEscape(b.accountName, { safeText: true }),
          csvEscape(b.allocType),
          csvEscape(b.allocType === 'fixed' ? b.allocPeriod : ''),
          csvEscape(rawValue),
          csvEscape(centsToFixed(b.monthlyAllocCents)),
          csvEscape(pctStr),
          csvEscape(centsToFixed(b.prevCents)),
          csvEscape(centsToFixed(b.activityCents)),
          csvEscape(centsToFixed(b.liveCents)),
          csvEscape(b.goalDate || ''),
          csvEscape(b.goalAmountCents ? centsToFixed(b.goalAmountCents) : ''),
          csvEscape(b.goalMonthlySpendCents ? centsToFixed(b.goalMonthlySpendCents) : ''),
          csvEscape(b.highlighted ? 'yes' : ''),
          csvEscape(b.description, { safeText: true })
        ].join(',')
      );
    }
    triggerDownload(`clear-path-budgets-${targetYm}.csv`, lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(`Exported ${targetYm} budgets to CSV`);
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

  function parseTransactionsCSV(text) {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error('CSV must include a header row and at least one transaction row');

    const normHeaders = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
    const findCol = (aliases) => normHeaders.findIndex((h) => aliases.includes(h));

    const col = {
      id: findCol(['id', 'transaction id', 'tx id']),
      date: findCol(['date', 'transaction date', 'trans date', 'posted date', 'value date']),
      type: findCol(['type', 'transaction type', 'dr/cr', 'debit/credit']),
      signedAmount: findCol(['signed amount', 'net amount', 'net']),
      amount: findCol(['amount', 'value', 'total']),
      debit: findCol(['debit', 'withdrawal', 'outflow', 'spent', 'money out']),
      credit: findCol(['credit', 'deposit', 'inflow', 'received', 'money in']),
      description: findCol(['description', 'details', 'narrative', 'memo', 'particulars', 'transaction', 'title']),
      vendor: findCol(['vendor', 'merchant', 'payee', 'store', 'counterparty']),
      account: findCol(['bank account', 'account', 'account name', 'card']),
      coveredByAccount: findCol(['covered by account', 'covered by', 'covered account', 'covered from']),
      coveredDate: findCol(['covered date', 'covered on', 'cover date']),
      category: findCol(['category', 'group']),
      subcategory: findCol(['sub-category', 'subcategory', 'sub category']),
      budgetItem: findCol(['budget item', 'budget', 'item']),
      transferOnly: findCol(['transfer only', 'transfer_only', 'transfer', 'is transfer']),
      highlighted: findCol(['highlighted', 'highlight', 'flagged', 'flag']),
      notes: findCol(['notes', 'note', 'comment', 'comments', 'reference'])
    };

    if (col.date === -1) throw new Error('Could not find a Date column in the CSV header');
    if (col.amount === -1 && col.signedAmount === -1 && col.debit === -1 && col.credit === -1) {
      throw new Error('Could not find an Amount, Signed Amount, or Debit/Credit column');
    }

    // Build case-insensitive name -> ID lookup tables for instant relational resolution
    const { state, db } = CPL;
    const accIdByLower = new Map(state.accounts.map((a) => [a.name.toLowerCase(), a.id]));
    const newAccounts = [];

    const catIdByLower = new Map(state.categories.map((c) => [c.name.toLowerCase(), c.id]));
    const subIdByKey = new Map(
      state.subcategories.map((s) => [`${s.categoryId}:${s.name.toLowerCase()}`, s.id])
    );
    const budIdByKey = new Map(
      state.budgets.map((b) => [`${b.subcategoryId}:${b.name.toLowerCase()}`, b.id])
    );

    const resolveOrCreateAccountId = (name, { allowEmpty = false } = {}) => {
      if (!name) return allowEmpty ? '' : db.getDefaultAccountId();
      const key = name.toLowerCase();
      if (accIdByLower.has(key)) return accIdByLower.get(key);
      const created = {
        id: generateId('acc'),
        name,
        color: '',
        sortOrder: state.accounts.length + newAccounts.length
      };
      newAccounts.push(created);
      accIdByLower.set(key, created.id);
      return created.id;
    };

    const transactions = [];
    let skipped = 0;
    let incomeCount = 0;
    let expenseCount = 0;
    let minDate = '';
    let maxDate = '';
    const now = Date.now();

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const get = (idx) => (idx >= 0 && idx < r.length ? r[idx] : '');
      const date = parseFlexibleDate(get(col.date));
      if (!date) {
        skipped++;
        continue;
      }

      let type = 'expense';
      let amount = NaN;
      const rawType = cleanCsvText(get(col.type)).toLowerCase();
      const hasExplicitType = col.type !== -1 && rawType !== '';

      if (col.debit !== -1 || col.credit !== -1) {
        const debitVal = parseMoneyCell(get(col.debit));
        const creditVal = parseMoneyCell(get(col.credit));
        if (Number.isFinite(creditVal) && Math.abs(creditVal) > 0) {
          type = 'income';
          amount = Math.abs(creditVal);
        } else if (Number.isFinite(debitVal) && Math.abs(debitVal) > 0) {
          type = 'expense';
          amount = Math.abs(debitVal);
        }
      }

      if (!Number.isFinite(amount)) {
        const signedVal = col.signedAmount !== -1 ? parseMoneyCell(get(col.signedAmount)) : NaN;
        const amtVal = col.amount !== -1 ? parseMoneyCell(get(col.amount)) : NaN;

        if (hasExplicitType && Number.isFinite(amtVal)) {
          type = ['income', 'credit', 'cr', 'deposit', 'in'].includes(rawType) ? 'income' : 'expense';
          amount = Math.abs(amtVal);
        } else if (Number.isFinite(signedVal)) {
          type = signedVal >= 0 ? 'income' : 'expense';
          amount = Math.abs(signedVal);
        } else if (Number.isFinite(amtVal)) {
          type = hasExplicitType
            ? (['income', 'credit', 'cr', 'deposit', 'in'].includes(rawType) ? 'income' : 'expense')
            : (amtVal >= 0 ? 'income' : 'expense');
          amount = Math.abs(amtVal);
        }
      }

      const amountCents = toCents(amount);
      if (!Number.isFinite(amount) || amountCents <= 0) {
        skipped++;
        continue;
      }

      const accountId = resolveOrCreateAccountId(cleanCsvText(get(col.account)));
      const coveredByAccountId = col.coveredByAccount !== -1
        ? resolveOrCreateAccountId(cleanCsvText(get(col.coveredByAccount)), { allowEmpty: true })
        : '';
      const coveredDate = col.coveredDate !== -1
        ? (parseFlexibleDate(get(col.coveredDate)) || '')
        : '';
      const catName = cleanCsvText(get(col.category));
      const subName = cleanCsvText(get(col.subcategory));
      const budName = cleanCsvText(get(col.budgetItem));

      const categoryId = catName ? (catIdByLower.get(catName.toLowerCase()) || '') : '';
      const subcategoryId = categoryId && subName ? (subIdByKey.get(`${categoryId}:${subName.toLowerCase()}`) || '') : '';
      const budgetId = subcategoryId && budName ? (budIdByKey.get(`${subcategoryId}:${budName.toLowerCase()}`) || '') : '';
      const rawFlag = cleanCsvText(get(col.highlighted)).toLowerCase();
      const highlighted = ['yes', 'true', '1', 'y', 'flagged'].includes(rawFlag);
      const rawTransfer = cleanCsvText(get(col.transferOnly)).toLowerCase();
      const transferOnly = ['yes', 'true', '1', 'y', 'transfer'].includes(rawTransfer);

      const rawId = col.id !== -1 ? cleanCsvText(get(col.id)) : '';
      const tx = db.sanitizeTransaction({
        id: rawId || generateId('tx'),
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
    return { transactions, newAccounts, skipped, incomeCount, expenseCount, minDate, maxDate };
  }

  /*
    Parses a Budgets CSV (either Clear Path Ledger's own Budgets CSV export or a
    hand-edited spreadsheet with Category, Sub-category, Budget Item, and values).
    Deduplicates identical (Category, Sub-category, Budget Item) rows (last row wins).
  */
  function parseBudgetsCSV(text) {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error('CSV must include a header row and at least one budget row');

    const normHeaders = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
    const findCol = (aliases) => normHeaders.findIndex((h) => aliases.includes(h));

    const col = {
      month: findCol(['month', 'ym']),
      category: findCol(['category', 'group']),
      subcategory: findCol(['sub-category', 'subcategory', 'sub category']),
      budgetItem: findCol(['budget item', 'budget', 'item', 'name']),
      account: findCol(['account', 'bank account', 'account name']),
      allocType: findCol(['allocation type', 'alloc type', 'mode', 'type']),
      allocPeriod: findCol(['frequency', 'period', 'alloc period']),
      allocValue: findCol(['allocation value', 'alloc value', 'value', 'amount', 'budget amount']),
      allocMonthlyFallback: findCol(['allocated monthly', 'monthly', 'monthly budget']),
      prevBalance: findCol(['end of last month', 'last mo end', 'last month', 'prev balance', 'carryover', 'starting balance']),
      goalDate: findCol(['goal date', 'due date', 'target date']),
      goalAmount: findCol(['goal amount', 'goal amt', 'goal', 'target amount']),
      goalSpend: findCol(['goal monthly spend', 'monthly spend', 'expected spend', 'spend']),
      highlighted: findCol(['highlighted', 'highlight', 'flagged', 'flag']),
      description: findCol(['description', 'desc', 'notes', 'note'])
    };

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
    let skipped = 0;
    let targetYm = '';

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const get = (idx) => (idx >= 0 && idx < r.length ? r[idx] : '');

      const catName = cleanCsvText(get(col.category));
      const subName = cleanCsvText(get(col.subcategory)) || 'General';
      const itemName = cleanCsvText(get(col.budgetItem));
      if (!catName || !itemName) {
        skipped++;
        continue;
      }

      const rawYm = cleanCsvText(get(col.month));
      if (!targetYm && /^\d{4}-\d{2}$/.test(rawYm)) targetYm = rawYm;

      const allocType = col.allocType !== -1 ? parseAllocType(get(col.allocType)) : 'fixed';
      const allocPeriod = col.allocPeriod !== -1 ? parseAllocPeriod(get(col.allocPeriod)) : 'month';

      const rawAllocCell = col.allocValue !== -1 && get(col.allocValue).trim() !== ''
        ? get(col.allocValue)
        : (col.allocMonthlyFallback !== -1 ? get(col.allocMonthlyFallback) : '0');
      const parsedAllocNum = parseMoneyCell(rawAllocCell);
      const safeAllocNum = Number.isFinite(parsedAllocNum) ? Math.max(0, parsedAllocNum) : 0;
      const allocCents = allocType === 'fixed' ? toCents(safeAllocNum) : 0;
      const allocPct = allocType === 'fixed' ? 0 : Math.round(safeAllocNum * 100) / 100;

      const hasPrevCol = col.prevBalance !== -1 && get(col.prevBalance).trim() !== '';
      const parsedPrev = hasPrevCol ? parseMoneyCell(get(col.prevBalance)) : NaN;
      const prevCents = Number.isFinite(parsedPrev) ? toCents(parsedPrev) : null;

      const goalDate = col.goalDate !== -1 ? (parseFlexibleDate(get(col.goalDate)) || '') : '';
      const parsedGoalAmt = col.goalAmount !== -1 ? parseMoneyCell(get(col.goalAmount)) : NaN;
      const goalAmountCents = Number.isFinite(parsedGoalAmt) ? Math.max(0, toCents(parsedGoalAmt)) : 0;
      const parsedGoalSpend = col.goalSpend !== -1 ? parseMoneyCell(get(col.goalSpend)) : NaN;
      const goalMonthlySpendCents = Number.isFinite(parsedGoalSpend) ? Math.max(0, toCents(parsedGoalSpend)) : 0;

      const rawFlag = cleanCsvText(get(col.highlighted)).toLowerCase();
      const highlighted = ['yes', 'true', '1', 'y', 'flagged'].includes(rawFlag);

      const key = `${catName.toLowerCase()}::${subName.toLowerCase()}::${itemName.toLowerCase()}`;
      byKey.set(key, {
        catName,
        subName,
        itemName,
        accountName: cleanCsvText(get(col.account)),
        allocType,
        allocPeriod,
        allocCents,
        allocPct,
        prevCents,
        goalDate,
        goalAmountCents,
        goalMonthlySpendCents,
        highlighted,
        description: cleanCsvText(get(col.description))
      });
    }

    const parsedRows = Array.from(byKey.values());
    if (!parsedRows.length) throw new Error('No valid budget rows found in CSV');

    // Compute preview stats (how many match existing items vs brand-new items)
    const { state } = CPL;
    const catByLower = new Map(state.categories.map((c) => [c.name.toLowerCase(), c]));
    const subByKey = new Map(state.subcategories.map((s) => [`${s.categoryId}:${s.name.toLowerCase()}`, s]));
    const budByKey = new Map(state.budgets.map((b) => [`${b.subcategoryId}:${b.name.toLowerCase()}`, b]));

    let updatedCount = 0;
    let addedCount = 0;
    for (const row of parsedRows) {
      const cat = catByLower.get(row.catName.toLowerCase());
      const sub = cat ? subByKey.get(`${cat.id}:${row.subName.toLowerCase()}`) : null;
      const bud = sub ? budByKey.get(`${sub.id}:${row.itemName.toLowerCase()}`) : null;
      if (bud) updatedCount++;
      else addedCount++;
    }

    const presentCols = {
      account: col.account !== -1,
      allocType: col.allocType !== -1,
      allocPeriod: col.allocPeriod !== -1,
      allocValue: col.allocValue !== -1 || col.allocMonthlyFallback !== -1,
      prevBalance: col.prevBalance !== -1,
      goalDate: col.goalDate !== -1,
      goalAmount: col.goalAmount !== -1,
      goalSpend: col.goalSpend !== -1,
      highlighted: col.highlighted !== -1,
      description: col.description !== -1
    };

    return {
      rows: parsedRows,
      presentCols,
      targetYm: targetYm || state.budgetMonth || currentMonthISO(),
      updatedCount,
      addedCount,
      skipped
    };
  }

  function applyBudgetCsvImport(parsed, mode) {
    const { state, db } = CPL;
    const { rows, targetYm } = parsed;
    const present = parsed.presentCols || {
      account: true, allocType: true, allocPeriod: true, allocValue: true,
      prevBalance: true, goalDate: true, goalAmount: true, goalSpend: true,
      highlighted: true, description: true
    };
    const isReplace = mode === 'replace';

    // Lookups of existing records by lowercase name so we PRESERVE relational IDs (keeping txns linked!)
    const accByLower = new Map(state.accounts.map((a) => [a.name.toLowerCase(), a]));
    const catByLower = new Map(state.categories.map((c) => [c.name.toLowerCase(), c]));
    const subByKey = new Map(state.subcategories.map((s) => [`${s.categoryId}:${s.name.toLowerCase()}`, s]));
    const budByKey = new Map(state.budgets.map((b) => [`${b.subcategoryId}:${b.name.toLowerCase()}`, b]));

    const nextCats = isReplace ? [] : [...state.categories];
    const nextSubs = isReplace ? [] : [...state.subcategories];
    const nextBuds = isReplace ? [] : [...state.budgets];

    const keptCatIds = new Set(nextCats.map((c) => c.id));
    const keptSubIds = new Set(nextSubs.map((s) => s.id));
    const keptBudIds = new Set(nextBuds.map((b) => b.id));

    let monthRec = state.months.find((m) => m.ym === targetYm);
    let monthTouched = false;
    const ensureMonth = () => {
      if (!monthRec) {
        monthRec = { ym: targetYm, incomeCents: null, prevBalancesCents: {} };
        state.months.push(monthRec);
      }
      if (!monthRec.prevBalancesCents) monthRec.prevBalancesCents = {};
      monthTouched = true;
      return monthRec;
    };

    const resolveOrCreateAccount = (name) => {
      if (!name) return db.getDefaultAccountId();
      const key = name.toLowerCase();
      if (accByLower.has(key)) return accByLower.get(key).id;
      const created = { id: generateId('acc'), name, color: '', sortOrder: state.accounts.length };
      state.accounts.push(created);
      accByLower.set(key, created);
      return created.id;
    };

    for (const row of rows) {
      // 1. Category
      const cKey = row.catName.toLowerCase();
      let cat = catByLower.get(cKey);
      if (!cat) {
        cat = { id: generateId('cat'), name: row.catName, description: '', sortOrder: nextCats.length };
        catByLower.set(cKey, cat);
      }
      if (!keptCatIds.has(cat.id)) {
        cat.sortOrder = nextCats.length;
        nextCats.push(cat);
        keptCatIds.add(cat.id);
      }

      // 2. Sub-category
      const sKey = `${cat.id}:${row.subName.toLowerCase()}`;
      let sub = subByKey.get(sKey);
      if (!sub) {
        sub = { id: generateId('sub'), categoryId: cat.id, name: row.subName, description: '', sortOrder: nextSubs.length };
        subByKey.set(sKey, sub);
      }
      if (!keptSubIds.has(sub.id)) {
        sub.sortOrder = nextSubs.length;
        nextSubs.push(sub);
        keptSubIds.add(sub.id);
      }

      // 3. Budget Item
      const bKey = `${sub.id}:${row.itemName.toLowerCase()}`;
      let bud = budByKey.get(bKey);
      const prevVal = row.prevCents !== null ? row.prevCents : (bud ? bud.defaultPrevCents : 0);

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
          defaultPrevCents: prevVal,
          goalDate: row.goalDate,
          goalAmountCents: row.goalAmountCents,
          goalMonthlySpendCents: row.goalMonthlySpendCents,
          highlighted: row.highlighted,
          sortOrder: nextBuds.length
        };
        budByKey.set(bKey, bud);
      } else {
        bud.name = row.itemName;
        if (isReplace || present.account) {
          bud.accountId = row.accountName ? resolveOrCreateAccount(row.accountName) : (isReplace ? db.getDefaultAccountId() : bud.accountId);
        }
        if (isReplace || present.allocType) bud.allocType = row.allocType;
        if (isReplace || present.allocPeriod) bud.allocPeriod = row.allocPeriod;
        if (isReplace || present.allocValue) {
          // If the CSV omitted Allocation Type on merge, respect the existing budget's allocType
          const effType = (isReplace || present.allocType) ? row.allocType : bud.allocType;
          bud.allocCents = effType === 'fixed' ? (row.allocType === 'fixed' ? row.allocCents : toCents(row.allocPct)) : 0;
          bud.allocPct = effType === 'fixed' ? 0 : (row.allocType === 'fixed' ? Math.round(row.allocCents) / 100 : row.allocPct);
        }
        if (isReplace || row.prevCents !== null) bud.defaultPrevCents = prevVal;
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

      if (row.prevCents !== null) {
        ensureMonth().prevBalancesCents[bud.id] = row.prevCents;
      }
    }

    state.categories = nextCats;
    state.subcategories = nextSubs;
    state.budgets = nextBuds;
    state.settings.budgetsCustomized = true;

    // On replace, cleanly detach any transactions & monthly carryovers referencing removed items
    if (mode === 'replace') {
      for (const t of state.transactions) {
        if (t.categoryId && !keptCatIds.has(t.categoryId)) {
          t.categoryId = '';
          t.subcategoryId = '';
          t.budgetId = '';
        } else if (t.subcategoryId && !keptSubIds.has(t.subcategoryId)) {
          t.subcategoryId = '';
          t.budgetId = '';
        } else if (t.budgetId && !keptBudIds.has(t.budgetId)) {
          t.budgetId = '';
        }
      }
      for (const m of state.months) {
        if (!m.prevBalancesCents) continue;
        for (const bid of Object.keys(m.prevBalancesCents)) {
          if (!keptBudIds.has(bid)) delete m.prevBalancesCents[bid];
        }
      }
    }

    return mode === 'replace'
      ? `Replaced budgets with ${rows.length} CSV item${rows.length === 1 ? '' : 's'}${monthTouched ? ` (${targetYm})` : ''}`
      : `Updated ${parsed.updatedCount} & added ${parsed.addedCount} budget item${rows.length === 1 ? '' : 's'}`;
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

  function handleJsonImportSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.transactions)) {
          throw new Error(`Expected Clear Path Ledger v2 JSON backup (schemaVersion: ${SCHEMA_VERSION})`);
        }
        resetImportDupUI();
        CPL.state.pendingImport = { kind: 'json', data: parsed };
        const accCount = Array.isArray(parsed.accounts) ? parsed.accounts.length : 0;
        const budCount = Array.isArray(parsed.budgets) ? parsed.budgets.length : 0;
        $('importPreviewText').textContent =
          `JSON ready: ${parsed.transactions.length} transactions, ${accCount} accounts, and ${budCount} budgets.`;
        $('importMergeBtn').textContent = 'Merge with existing';
        $('importReplaceBtn').textContent = 'Replace all data';
        $('importModeBox').hidden = false;
      } catch (err) {
        showToast(err?.message || 'Could not read JSON backup file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleCsvImportSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseTransactionsCSV(String(reader.result));
        const { unique, duplicates } = detectCsvDuplicates(parsed.transactions, CPL.state.transactions);
        parsed.unique = unique;
        parsed.duplicates = duplicates;
        CPL.state.pendingImport = { kind: 'csv', data: parsed };

        const range = parsed.minDate && parsed.maxDate ? ` (${parsed.minDate} to ${parsed.maxDate})` : '';
        const skippedNote = parsed.skipped > 0 ? ` ${parsed.skipped} blank/invalid row${parsed.skipped === 1 ? '' : 's'} skipped.` : '';
        $('importPreviewText').textContent =
          `Transactions CSV ready: ${parsed.transactions.length} transaction${parsed.transactions.length === 1 ? '' : 's'} (${parsed.incomeCount} income, ${parsed.expenseCount} expense${parsed.expenseCount === 1 ? '' : 's'})${range}.${skippedNote} Replace only swaps transactions and keeps your budgets, categories & settings.`;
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
              const amt = CPL.utils.formatMoneyCents(t.amountCents, { type: t.type });
              return `<li><span class="tabular">${escapeHtml(t.date)}</span> · <span>${escapeHtml(title)}</span> · <strong class="tabular">${escapeHtml(amt)}</strong></li>`;
            })
            .join('');
          const moreLi = extra > 0 ? `<li class="text-muted">…and ${extra} more</li>` : '';
          $('importDupList').innerHTML = itemsHtml + moreLi;
        } else {
          resetImportDupUI();
        }
        syncCsvImportActionUI();
        $('importModeBox').hidden = false;
      } catch (err) {
        showToast(err?.message || 'Could not read CSV file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleBudgetCsvImportSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseBudgetsCSV(String(reader.result));
        if (!$('manageDialog').open) {
          CPL.app.openManageModal('data');
        }
        resetImportDupUI();
        CPL.state.pendingImport = { kind: 'budget-csv', data: parsed };
        const skippedNote = parsed.skipped > 0 ? ` ${parsed.skipped} blank/invalid row${parsed.skipped === 1 ? '' : 's'} skipped.` : '';
        $('importPreviewText').textContent =
          `Budgets CSV ready (${parsed.targetYm}): ${parsed.rows.length} item${parsed.rows.length === 1 ? '' : 's'} (${parsed.updatedCount} matching existing to update, ${parsed.addedCount} new).${skippedNote} Your transactions, accounts & settings are preserved.`;
        $('importMergeBtn').textContent = 'Update & add budgets';
        $('importReplaceBtn').textContent = 'Replace all budgets';
        const box = $('importModeBox');
        box.hidden = false;
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (err) {
        showToast(err?.message || 'Could not read Budgets CSV file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function mergeById(baseList, incomingList, keyField = 'id') {
    const map = new Map(baseList.map((item) => [item[keyField], item]));
    for (const item of incomingList || []) {
      if (item && item[keyField]) map.set(item[keyField], item);
    }
    return Array.from(map.values());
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
    if (pending.kind === 'budget-csv') {
      toastMsg = applyBudgetCsvImport(pending.data, mode);
    } else if (pending.kind === 'csv') {
      const { transactions: importedTxs, newAccounts } = pending.data;
      if (mode === 'replace') {
        if (newAccounts.length) state.accounts.push(...newAccounts);
        state.transactions = importedTxs;
        toastMsg = `Replaced with ${importedTxs.length} CSV transaction${importedTxs.length === 1 ? '' : 's'}`;
      } else {
        const skipDups = Boolean($('importSkipDuplicatesToggle')?.checked);
        const { unique, duplicates } = detectCsvDuplicates(importedTxs, state.transactions);
        const toAdd = skipDups ? unique : importedTxs;
        const skippedDups = skipDups ? duplicates.length : 0;
        if (newAccounts.length && toAdd.length) {
          const usedAccIds = new Set();
          for (const t of toAdd) {
            if (t.accountId) usedAccIds.add(t.accountId);
            if (t.coveredByAccountId) usedAccIds.add(t.coveredByAccountId);
          }
          const neededAccounts = newAccounts.filter((a) => usedAccIds.has(a.id));
          if (neededAccounts.length) state.accounts.push(...neededAccounts);
        }
        state.transactions = [...state.transactions, ...toAdd];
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
      if (mode === 'replace') {
        state.accounts = importedAccounts.length ? importedAccounts : state.accounts;
      } else {
        state.accounts = mergeById(state.accounts, importedAccounts);
      }

      const importedBuds = (Array.isArray(d.budgets) ? d.budgets : []).map((b, i) => db.sanitizeBudget(b, i)).filter(Boolean);
      const importedTxs = (Array.isArray(d.transactions) ? d.transactions : []).map(db.sanitizeTransaction);

      if (mode === 'replace') {
        state.categories = importedCats;
        state.subcategories = importedSubs;
        state.budgets = importedBuds;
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
        state.categories = mergeById(state.categories, importedCats);
        state.subcategories = mergeById(state.subcategories, importedSubs);
        state.budgets = mergeById(state.budgets, importedBuds);
        state.months = mergeMonths(state.months, importedMonths);
        state.transactions = mergeById(state.transactions, importedTxs);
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
    const saved = await db.replaceAll();
    state.pendingImport = null;
    resetImportDupUI();
    $('importModeBox').hidden = true;
    CPL.app.afterBulkDataChange();
    if (saved) showToast(toastMsg);
  }

  CPL.csv = {
    exportTransactionsCSV,
    exportBudgetsCSV,
    exportJSON,
    parseCSVRows,
    parseFlexibleDate,
    parseMoneyCell,
    parseTransactionsCSV,
    parseBudgetsCSV,
    txDuplicateKey,
    detectCsvDuplicates,
    syncCsvImportActionUI,
    resetImportDupUI,
    applyBudgetCsvImport,
    handleJsonImportSelected,
    handleCsvImportSelected,
    handleBudgetCsvImportSelected,
    applyImport
  };
})();
