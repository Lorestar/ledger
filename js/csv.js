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
  const { APP_VERSION, SCHEMA_VERSION, DEFAULT_SETTINGS } = CPL.config;
  const {
    $,
    toCents,
    centsToFixed,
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
      'Bank Account', 'Category', 'Sub-category', 'Budget Item', 'Highlighted', 'Notes'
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
          csvEscape(db.getCategoryName(t.categoryId), { safeText: true }),
          csvEscape(db.getSubcategoryName(t.subcategoryId), { safeText: true }),
          csvEscape(db.getBudgetName(t.budgetId), { safeText: true }),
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

  // Supports ISO (YYYY-MM-DD) and AU/international bank dates (DD/MM/YYYY, DD-MM-YYYY)
  function parseFlexibleDate(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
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
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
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
      date: findCol(['date', 'transaction date', 'trans date', 'posted date', 'value date']),
      type: findCol(['type', 'transaction type', 'dr/cr', 'debit/credit']),
      signedAmount: findCol(['signed amount', 'net amount', 'net']),
      amount: findCol(['amount', 'value', 'total']),
      debit: findCol(['debit', 'withdrawal', 'outflow', 'spent', 'money out']),
      credit: findCol(['credit', 'deposit', 'inflow', 'received', 'money in']),
      description: findCol(['description', 'details', 'narrative', 'memo', 'particulars', 'transaction', 'title']),
      vendor: findCol(['vendor', 'merchant', 'payee', 'store', 'counterparty']),
      account: findCol(['bank account', 'account', 'account name', 'card']),
      category: findCol(['category', 'group']),
      subcategory: findCol(['sub-category', 'subcategory', 'sub category']),
      budgetItem: findCol(['budget item', 'budget', 'item']),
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

    const resolveOrCreateAccountId = (name) => {
      if (!name) return db.getDefaultAccountId();
      const key = name.toLowerCase();
      if (accIdByLower.has(key)) return accIdByLower.get(key);
      const created = {
        id: generateId('acc'),
        name,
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
      const catName = cleanCsvText(get(col.category));
      const subName = cleanCsvText(get(col.subcategory));
      const budName = cleanCsvText(get(col.budgetItem));

      const categoryId = catName ? (catIdByLower.get(catName.toLowerCase()) || '') : '';
      const subcategoryId = categoryId && subName ? (subIdByKey.get(`${categoryId}:${subName.toLowerCase()}`) || '') : '';
      const budgetId = subcategoryId && budName ? (budIdByKey.get(`${subcategoryId}:${budName.toLowerCase()}`) || '') : '';
      const rawFlag = cleanCsvText(get(col.highlighted)).toLowerCase();
      const highlighted = ['yes', 'true', '1', 'y', 'flagged'].includes(rawFlag);

      const tx = db.sanitizeTransaction({
        id: generateId('tx'),
        date,
        type,
        amountCents,
        description: cleanCsvText(get(col.description)),
        vendor: cleanCsvText(get(col.vendor)),
        accountId,
        categoryId,
        subcategoryId,
        budgetId,
        highlighted,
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

  // -------------------------------------------------------------------------
  // 3. File Handlers & Apply Import (JSON Schema v2 + CSV)
  // -------------------------------------------------------------------------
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
        CPL.state.pendingImport = { kind: 'csv', data: parsed };
        const range = parsed.minDate && parsed.maxDate ? ` (${parsed.minDate} to ${parsed.maxDate})` : '';
        const skippedNote = parsed.skipped > 0 ? ` ${parsed.skipped} blank/invalid row${parsed.skipped === 1 ? '' : 's'} skipped.` : '';
        $('importPreviewText').textContent =
          `CSV ready: ${parsed.transactions.length} transaction${parsed.transactions.length === 1 ? '' : 's'} (${parsed.incomeCount} income, ${parsed.expenseCount} expense${parsed.expenseCount === 1 ? '' : 's'})${range}.${skippedNote} Replace only swaps transactions and keeps your budgets, categories & settings.`;
        $('importMergeBtn').textContent = 'Add to existing';
        $('importReplaceBtn').textContent = 'Replace transactions';
        $('importModeBox').hidden = false;
      } catch (err) {
        showToast(err?.message || 'Could not read CSV file');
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

  async function applyImport(mode) {
    const { state, db } = CPL;
    const pending = state.pendingImport;
    if (!pending) return;

    let toastMsg = '';
    if (pending.kind === 'csv') {
      const { transactions: importedTxs, newAccounts } = pending.data;
      if (newAccounts.length) state.accounts.push(...newAccounts);
      if (mode === 'replace') {
        state.transactions = importedTxs;
        toastMsg = `Replaced with ${importedTxs.length} CSV transaction${importedTxs.length === 1 ? '' : 's'}`;
      } else {
        state.transactions = [...state.transactions, ...importedTxs];
        toastMsg = `Added ${importedTxs.length} CSV transaction${importedTxs.length === 1 ? '' : 's'}`;
      }
    } else {
      const d = pending.data;
      const importedTxs = (d.transactions || []).map(db.sanitizeTransaction);
      if (mode === 'replace') {
        state.accounts = Array.isArray(d.accounts) && d.accounts.length ? d.accounts : state.accounts;
        state.categories = Array.isArray(d.categories) ? d.categories : [];
        state.subcategories = Array.isArray(d.subcategories) ? d.subcategories : [];
        state.budgets = Array.isArray(d.budgets) ? d.budgets : [];
        state.months = Array.isArray(d.months) ? d.months : [];
        state.transactions = importedTxs;
        if (d.settings && typeof d.settings === 'object') {
          state.settings = { ...DEFAULT_SETTINGS, ...d.settings };
        }
        toastMsg = 'Backup restored';
      } else {
        state.accounts = mergeById(state.accounts, d.accounts);
        state.categories = mergeById(state.categories, d.categories);
        state.subcategories = mergeById(state.subcategories, d.subcategories);
        state.budgets = mergeById(state.budgets, d.budgets);
        state.months = mergeById(state.months, d.months, 'ym');
        state.transactions = mergeById(state.transactions, importedTxs);
        toastMsg = `Merged ${importedTxs.length} transactions`;
      }
    }

    db.rebuildIndexes();
    await db.replaceAll();
    state.pendingImport = null;
    $('importModeBox').hidden = true;
    CPL.app.afterBulkDataChange();
    showToast(toastMsg);
  }

  CPL.csv = {
    exportTransactionsCSV,
    exportBudgetsCSV,
    exportJSON,
    parseCSVRows,
    parseFlexibleDate,
    parseMoneyCell,
    parseTransactionsCSV,
    handleJsonImportSelected,
    handleCsvImportSelected,
    applyImport
  };
})();
