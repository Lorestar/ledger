/*
  ============================================================================
  CLEAR PATH LEDGER — UI Controller, Views & Events (js/app.js)
  ============================================================================
  Loaded last via <script defer>. Coordinates:
    1. Fast search & filtering (zero per-row Intl.NumberFormat allocations)
    2. Active-view rendering + progressive "Show more" pagination (150/chunk)
    3. Multi-select & bulk edit
    4. Add/Edit Transaction modal & Manage/Settings/Reset modal
    5. Clean, sectioned event delegation & app startup (init)
  ============================================================================
*/
(() => {
  'use strict';

  const CPL = window.CPL;
  const { APP_VERSION, DB_NAME, PAGE_SIZE, DEFAULT_VENDOR_STYLE, CHECK_ICON_SVG, NOTE_ICON_SVG } = CPL.config;
  const {
    $,
    toCents,
    centsToFixed,
    formatMoneyCents,
    formatIncomePct,
    debounce,
    escapeHtml,
    normalizeVendorKey,
    getVendorInitial,
    normalizeHexInput,
    sanitizeHexColor,
    getAccountTint,
    accountTintStyleAttr,
    generateId,
    todayISO,
    currentMonthISO,
    isValidYearMonth,
    shiftMonth,
    formatMonthLabel,
    formatDate,
    formatDateWithWeekday,
    formatDayMonth,
    compareTransactionsDesc,
    setSelectOptions,
    showToast,
    getPageScrollY,
    restoreScrollPosition,
    openDialog,
    closeDialog,
    bindDialog,
    startInlineRename
  } = CPL.utils;

  // -------------------------------------------------------------------------
  // 1. Fast Filtering & Search (Zero Per-Row Intl Calls or Temp Arrays)
  // -------------------------------------------------------------------------
  function matchesAmountQuery(tx, rawQ, cleanNumQ) {
    const fixed = centsToFixed(tx.amountCents);
    const plain = String(tx.amountCents / 100);
    const signed = (tx.type === 'income' ? '+' : '-') + fixed;
    if (fixed.includes(rawQ) || plain.includes(rawQ) || signed.includes(rawQ)) return true;
    return Boolean(cleanNumQ && (fixed.includes(cleanNumQ) || plain.includes(cleanNumQ) || signed.includes(cleanNumQ)));
  }

  let filteredTxCache = { key: '', value: null };

  function getFilteredTransactions() {
    const { state, idx } = CPL;
    const {
      query,
      accountIds = [],
      includeCovered = true,
      categoryIds = [],
      subcategoryIds = [],
      budgetIds = [],
      subBudgetIds = [],
      type,
      highlight,
      dateFrom,
      dateTo
    } = state.filters;
    const q = query.trim().toLowerCase();
    const searchAmounts = Boolean(state.settings.searchAmounts);
    const curSym = (state.settings.currency || '$').toLowerCase();
    const accKey = accountIds.length ? [...accountIds].sort().join(',') : '';
    const catKey = categoryIds.length ? [...categoryIds].sort().join(',') : '';
    const subKey = subcategoryIds.length ? [...subcategoryIds].sort().join(',') : '';
    const budKey = budgetIds.length ? [...budgetIds].sort().join(',') : '';
    const sbudKey = subBudgetIds.length ? [...subBudgetIds].sort().join(',') : '';
    const cacheKey = `${state.dataVersion}|${searchAmounts ? 1 : 0}|${curSym}|${q}|${accKey}|${includeCovered ? 1 : 0}|${catKey}|${subKey}|${budKey}|${sbudKey}|${type}|${highlight}|${dateFrom}|${dateTo}`;
    if (filteredTxCache.key === cacheKey && filteredTxCache.value) {
      return filteredTxCache.value;
    }

    const accSet = accountIds.length ? new Set(accountIds) : null;
    const catSet = categoryIds.length ? new Set(categoryIds) : null;
    const subSet = subcategoryIds.length ? new Set(subcategoryIds) : null;
    const budSet = budgetIds.length ? new Set(budgetIds) : null;
    const sbudSet = subBudgetIds.length ? new Set(subBudgetIds) : null;
    const hasHierarchyFilter = Boolean(catSet || subSet || budSet || sbudSet);
    let activeCats = null;
    let activeSubs = null;
    let activeBuds = null;
    if (hasHierarchyFilter) {
      const narrowedCats = new Set();
      const narrowedSubs = new Set();
      const narrowedBuds = new Set();
      if (subSet) {
        for (const sId of subSet) {
          const sub = idx.subcategoriesById.get(sId);
          if (sub && sub.categoryId) narrowedCats.add(sub.categoryId);
        }
      }
      if (budSet) {
        for (const bId of budSet) {
          const bud = idx.budgetsById.get(bId);
          if (!bud || !bud.subcategoryId) continue;
          narrowedSubs.add(bud.subcategoryId);
          const sub = idx.subcategoriesById.get(bud.subcategoryId);
          if (sub && sub.categoryId) narrowedCats.add(sub.categoryId);
        }
      }
      if (sbudSet) {
        for (const sbId of sbudSet) {
          const sb = idx.subBudgetsById.get(sbId);
          if (!sb || !sb.budgetId) continue;
          narrowedBuds.add(sb.budgetId);
          const bud = idx.budgetsById.get(sb.budgetId);
          if (bud && bud.subcategoryId) {
            narrowedSubs.add(bud.subcategoryId);
            const sub = idx.subcategoriesById.get(bud.subcategoryId);
            if (sub && sub.categoryId) narrowedCats.add(sub.categoryId);
          }
        }
      }
      if (catSet) {
        activeCats = new Set();
        for (const cId of catSet) {
          if (!narrowedCats.has(cId)) activeCats.add(cId);
        }
        if (!activeCats.size) activeCats = null;
      }
      if (subSet) {
        activeSubs = new Set();
        for (const sId of subSet) {
          if (!narrowedSubs.has(sId)) activeSubs.add(sId);
        }
        if (!activeSubs.size) activeSubs = null;
      }
      if (budSet) {
        activeBuds = new Set();
        for (const bId of budSet) {
          if (!narrowedBuds.has(bId)) activeBuds.add(bId);
        }
        if (!activeBuds.size) activeBuds = null;
      }
    }

    const includeAmounts = searchAmounts && /\d/.test(q);
    const cleanNumQ = includeAmounts
      ? q.replaceAll(curSym, '').replace(/[,$\s]/g, '')
      : '';

    const out = [];
    for (const t of state.transactions) {
      if (accSet) {
        const matchDirect = accSet.has(t.accountId);
        const matchCovered = includeCovered && Boolean(t.coveredByAccountId) && accSet.has(t.coveredByAccountId);
        if (!matchDirect && !matchCovered) continue;
      }
      if (hasHierarchyFilter) {
        const matchSubBud = Boolean(sbudSet && t.subBudgetId && sbudSet.has(t.subBudgetId));
        const matchBud = Boolean(activeBuds && t.budgetId && activeBuds.has(t.budgetId));
        const matchSub = Boolean(activeSubs && t.subcategoryId && activeSubs.has(t.subcategoryId));
        const matchCat = Boolean(activeCats && t.categoryId && activeCats.has(t.categoryId));
        if (!matchSubBud && !matchBud && !matchSub && !matchCat) continue;
      }
      if (type && t.type !== type) continue;
      if (highlight === 'yes' && !t.highlighted) continue;
      if (highlight === 'no' && t.highlighted) continue;
      if (dateFrom && t.date < dateFrom) continue;
      if (dateTo && t.date > dateTo) continue;

      if (q) {
        const hitText =
          (t.description && t.description.toLowerCase().includes(q)) ||
          (t.vendor && t.vendor.toLowerCase().includes(q)) ||
          (t.notes && t.notes.toLowerCase().includes(q)) ||
          (t.date && t.date.includes(q)) ||
          (t.coveredDate && (t.coveredDate.includes(q) || formatDayMonth(t.coveredDate).includes(q))) ||
          (idx.accountNamesLower.get(t.accountId) || '').includes(q) ||
          (idx.accountShortsLower.get(t.accountId) || '').includes(q) ||
          (idx.accountNamesLower.get(t.coveredByAccountId) || '').includes(q) ||
          (idx.accountShortsLower.get(t.coveredByAccountId) || '').includes(q) ||
          (idx.categoryNamesLower.get(t.categoryId) || '').includes(q) ||
          (idx.subcategoryNamesLower.get(t.subcategoryId) || '').includes(q) ||
          (idx.budgetNamesLower.get(t.budgetId) || '').includes(q) ||
          (idx.subBudgetNamesLower.get(t.subBudgetId) || '').includes(q);
        if (!hitText && !(includeAmounts && matchesAmountQuery(t, q, cleanNumQ))) continue;
      }
      out.push(t);
    }

    out.sort(compareTransactionsDesc);
    filteredTxCache = { key: cacheKey, value: out };
    return out;
  }

  function getActiveFilterCount() {
    const f = CPL.state.filters;
    const accCount = Array.isArray(f.accountIds) ? f.accountIds.length : 0;
    const catCount = Array.isArray(f.categoryIds) ? f.categoryIds.length : 0;
    const subCount = Array.isArray(f.subcategoryIds) ? f.subcategoryIds.length : 0;
    const budCount = Array.isArray(f.budgetIds) ? f.budgetIds.length : 0;
    const sbudCount = Array.isArray(f.subBudgetIds) ? f.subBudgetIds.length : 0;
    return accCount + catCount + subCount + budCount + sbudCount + [f.type, f.highlight, f.dateFrom, f.dateTo].filter(Boolean).length;
  }

  // -------------------------------------------------------------------------
  // 2. Multi-Select Filter Controls & Searchable Budget / Sub-budget Filter Combobox
  // -------------------------------------------------------------------------
  let filterBudgetComboOpen = false;
  let filterBudgetComboItems = [];
  let filterBudgetComboActiveIdx = -1;

  function renderFilterAccountPills() {
    const { state, idx, db } = CPL;
    const validIds = (state.filters.accountIds || []).filter((id) => idx.accountsById.has(id));
    state.filters.accountIds = validIds;
    const selectedSet = new Set(validIds);

    const incEl = $('filterIncludeCovered');
    if (incEl) incEl.checked = Boolean(state.filters.includeCovered);

    const container = $('filterAccountPills');
    if (!container) return;
    const allSelected = selectedSet.size === 0;
    const allBtn = `<button type="button" class="account-filter-pill${allSelected ? ' is-selected' : ''}" data-filter-account-id="" aria-pressed="${allSelected}">All</button>`;
    const accBtns = db
      .getOrderedAccounts()
      .map((a) => {
        const active = selectedSet.has(a.id);
        const tintAttr = accountTintStyleAttr(db.getAccountColor(a.id));
        const checkHtml = active ? '<span class="account-filter-check" aria-hidden="true">✓</span>' : '';
        return `<button type="button" class="account-filter-pill${active ? ' is-selected' : ''}"${tintAttr} data-filter-account-id="${escapeHtml(a.id)}" aria-pressed="${active}">${checkHtml}${escapeHtml(a.name)}</button>`;
      })
      .join('');
    container.innerHTML = allBtn + accBtns;
  }

  function renderFilterCategoryPills() {
    const { state, idx } = CPL;
    const validIds = (state.filters.categoryIds || []).filter((id) => idx.categoriesById.has(id));
    state.filters.categoryIds = validIds;
    const selectedSet = new Set(validIds);

    const container = $('filterCategoryPills');
    if (!container) return;
    const allSelected = selectedSet.size === 0;
    const allBtn = `<button type="button" class="account-filter-pill${allSelected ? ' is-selected' : ''}" data-filter-category-id="" aria-pressed="${allSelected}">All</button>`;
    const catBtns = state.categories
      .map((c) => {
        const active = selectedSet.has(c.id);
        const checkHtml = active ? '<span class="account-filter-check" aria-hidden="true">✓</span>' : '';
        return `<button type="button" class="account-filter-pill${active ? ' is-selected' : ''}" data-filter-category-id="${escapeHtml(c.id)}" aria-pressed="${active}">${checkHtml}${escapeHtml(c.name)}</button>`;
      })
      .join('');
    container.innerHTML = allBtn + catBtns;
  }

  function renderFilterSubcategoryPills() {
    const { state, idx, db } = CPL;
    const validIds = (state.filters.subcategoryIds || []).filter((id) => idx.subcategoriesById.has(id));
    state.filters.subcategoryIds = validIds;
    const selectedSet = new Set(validIds);
    const catIds = state.filters.categoryIds || [];
    const catSet = new Set(catIds);

    const container = $('filterSubcategoryPills');
    if (!container) return;

    const visibleSubs = catSet.size
      ? state.subcategories.filter((s) => catSet.has(s.categoryId) || selectedSet.has(s.id))
      : state.subcategories;

    const singleCatId = catIds.length === 1 ? catIds[0] : '';
    const allSelected = selectedSet.size === 0;
    const allBtn = `<button type="button" class="account-filter-pill${allSelected ? ' is-selected' : ''}" data-filter-subcategory-id="" aria-pressed="${allSelected}">All</button>`;
    const subBtns = visibleSubs
      .map((s) => {
        const active = selectedSet.has(s.id);
        const checkHtml = active ? '<span class="account-filter-check" aria-hidden="true">✓</span>' : '';
        const label = singleCatId && s.categoryId === singleCatId
          ? s.name
          : `${db.getCategoryName(s.categoryId)} › ${s.name}`;
        return `<button type="button" class="account-filter-pill${active ? ' is-selected' : ''}" data-filter-subcategory-id="${escapeHtml(s.id)}" aria-pressed="${active}">${checkHtml}${escapeHtml(label)}</button>`;
      })
      .join('');
    container.innerHTML = allBtn + subBtns;
  }

  function syncFilterBudgetClearBtn() {
    const clearBtn = $('filterBudgetItemClearBtn');
    if (!clearBtn) return;
    const hasQuery = Boolean(($('filterBudgetItemSearch')?.value || '').trim());
    const hasSelected = Boolean((CPL.state.filters.budgetIds || []).length || (CPL.state.filters.subBudgetIds || []).length);
    clearBtn.hidden = !hasQuery && !hasSelected;
  }

  function renderFilterBudgetSelectedPills() {
    const { state, idx, db } = CPL;
    const validBudIds = (state.filters.budgetIds || []).filter((id) => idx.budgetsById.has(id));
    state.filters.budgetIds = validBudIds;
    const validSubBudIds = (state.filters.subBudgetIds || []).filter((id) => idx.subBudgetsById.has(id));
    state.filters.subBudgetIds = validSubBudIds;
    const totalSel = validBudIds.length + validSubBudIds.length;

    const hasAnyBudgets = state.budgets.length > 0;
    const searchEl = $('filterBudgetItemSearch');
    if (searchEl) {
      searchEl.disabled = !hasAnyBudgets;
      searchEl.placeholder = hasAnyBudgets
        ? (totalSel ? 'Type to add another budget or sub-budget...' : 'Type to search budget or sub-budget items...')
        : 'No budget items yet';
    }
    const toggleBtn = $('filterBudgetItemToggleBtn');
    if (toggleBtn) toggleBtn.disabled = !hasAnyBudgets;
    syncFilterBudgetClearBtn();

    const container = $('filterBudgetSelectedPills');
    if (!container) return;
    if (!totalSel) {
      container.hidden = true;
      container.innerHTML = '';
      return;
    }
    container.hidden = false;
    const budSet = new Set(validBudIds);
    const sbudSet = new Set(validSubBudIds);
    const pills = [];
    for (const b of state.budgets) {
      if (budSet.has(b.id)) {
        const tintAttr = accountTintStyleAttr(b.accountId ? db.getAccountColor(b.accountId) : '');
        pills.push(`<button type="button" class="filter-chip"${tintAttr} data-remove-filter-budget-id="${escapeHtml(b.id)}" title="Remove budget item filter">${escapeHtml(b.name)} <span class="filter-chip-x" aria-hidden="true">×</span></button>`);
      }
      for (const sb of db.getSubBudgetsForBudget(b.id)) {
        if (!sbudSet.has(sb.id)) continue;
        const tintAttr = accountTintStyleAttr(b.accountId ? db.getAccountColor(b.accountId) : '');
        pills.push(`<button type="button" class="filter-chip"${tintAttr} data-remove-filter-subbudget-id="${escapeHtml(sb.id)}" title="Remove sub-budget filter">${escapeHtml(`${b.name} › ${sb.name}`)} <span class="filter-chip-x" aria-hidden="true">×</span></button>`);
      }
    }
    container.innerHTML = pills.join('');
  }

  function getFilteredFilterBudgetComboSections(rawQuery) {
    const { state } = CPL;
    const all = getAllTxBudgetComboEntries();
    const selCatSet = new Set(state.filters.categoryIds || []);
    const selSubSet = new Set(state.filters.subcategoryIds || []);
    const selBudSet = new Set(state.filters.budgetIds || []);
    const q = String(rawQuery || '').trim().toLowerCase();

    const inScope = (e) => {
      if (selBudSet.size && selBudSet.has(e.budgetId)) return true;
      if (selSubSet.size) return selSubSet.has(e.subId) || (selCatSet.size > 0 && selCatSet.has(e.catId));
      if (selCatSet.size) return selCatSet.has(e.catId);
      return false;
    };

    if (!q) {
      if (selSubSet.size || selCatSet.size) {
        const primary = all.filter(inScope);
        const rest = all.filter((e) => !inScope(e));
        if (primary.length && rest.length) {
          return [
            { label: selSubSet.size ? 'In selected sub-categories' : 'In selected categories', items: primary },
            { label: 'All other budget items', items: rest }
          ];
        }
      }
      return [{ label: '', items: all }];
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    const ranked = [];
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      const nameL = e.name.toLowerCase();
      const pathL = `${e.catName} ${e.subName} ${e.budgetName || ''} ${e.name}`.toLowerCase();
      if (!tokens.every((tok) => pathL.includes(tok))) continue;
      let rank = 5;
      if (nameL === q) rank = 0;
      else if (nameL.startsWith(q)) rank = 1;
      else if (nameL.split(/[\s\-/&]+/).some((w) => w.startsWith(q))) rank = 2;
      else if (nameL.includes(q)) rank = 3;
      else if (tokens.every((tok) => nameL.includes(tok))) rank = 4;
      const scopeBoost = inScope(e) ? 0 : 1;
      ranked.push({ entry: e, rank, scopeBoost, idx: i });
    }
    ranked.sort((a, b) => a.rank - b.rank || a.scopeBoost - b.scopeBoost || a.idx - b.idx);
    return [{ label: '', items: ranked.map((r) => r.entry) }];
  }

  function updateFilterBudgetComboActiveUI() {
    const menu = $('filterBudgetItemMenu');
    if (!menu) return;
    menu.querySelectorAll('button[data-combo-idx]').forEach((btn) => {
      const active = Number(btn.dataset.comboIdx) === filterBudgetComboActiveIdx;
      btn.classList.toggle('is-active', active);
      if (active && typeof btn.scrollIntoView === 'function') {
        btn.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function renderFilterBudgetComboMenu(rawQuery = '') {
    const menu = $('filterBudgetItemMenu');
    if (!menu) return;
    const sections = getFilteredFilterBudgetComboSections(rawQuery);
    const flat = [];
    for (const sec of sections) flat.push(...sec.items);
    filterBudgetComboItems = flat;

    const selectedBudSet = new Set(CPL.state.filters.budgetIds || []);
    const selectedSubBudSet = new Set(CPL.state.filters.subBudgetIds || []);
    if (!flat.length) {
      filterBudgetComboActiveIdx = -1;
      menu.innerHTML = '<div class="budget-combo-empty">No matching budget or sub-budget items</div>';
      return;
    }

    filterBudgetComboActiveIdx = String(rawQuery || '').trim() ? 0 : -1;

    let flatIdx = 0;
    const parts = [];
    for (const sec of sections) {
      if (!sec.items.length) continue;
      if (sec.label) {
        parts.push(`<div class="budget-combo-group-label">${escapeHtml(sec.label)}</div>`);
      }
      for (const e of sec.items) {
        const isSub = e.kind === 'subbudget';
        const isSelected = isSub ? selectedSubBudSet.has(e.subBudgetId) : selectedBudSet.has(e.budgetId);
        const isActive = flatIdx === filterBudgetComboActiveIdx;
        const checkHtml = isSelected ? '<span class="budget-combo-option-check" aria-hidden="true">✓</span>' : '';
        const subTagHtml = isSub ? '<span class="budget-combo-sub-tag">Sub</span>' : '';
        const accHtml = e.accountName
          ? `<span class="budget-combo-option-acc"${accountTintStyleAttr(e.accountColor)}>${escapeHtml(e.accountName)}</span>`
          : '';
        parts.push(`
          <button
            type="button"
            class="budget-combo-option${isSub ? ' is-subbudget' : ''}${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}"
            role="option"
            aria-selected="${isSelected}"
            data-item-kind="${e.kind}"
            data-budget-id="${escapeHtml(e.budgetId)}"
            data-subbudget-id="${escapeHtml(e.subBudgetId || '')}"
            data-combo-idx="${flatIdx}"
          >
            <span class="budget-combo-option-main">
              <span class="budget-combo-option-name">${checkHtml}${escapeHtml(e.name)}${subTagHtml}</span>
              <span class="budget-combo-option-path">${escapeHtml(e.parentPath)}</span>
            </span>
            ${accHtml}
          </button>
        `);
        flatIdx++;
      }
    }
    menu.innerHTML = parts.join('');
  }

  function openFilterBudgetCombo({ useInputValue = true } = {}) {
    if (!CPL.state.budgets.length) return;
    filterBudgetComboOpen = true;
    const searchEl = $('filterBudgetItemSearch');
    const menu = $('filterBudgetItemMenu');
    const q = useInputValue && searchEl ? searchEl.value : '';
    renderFilterBudgetComboMenu(q);
    if (menu) menu.hidden = false;
    if (searchEl) searchEl.setAttribute('aria-expanded', 'true');
  }

  function closeFilterBudgetCombo() {
    filterBudgetComboOpen = false;
    filterBudgetComboItems = [];
    filterBudgetComboActiveIdx = -1;
    const menu = $('filterBudgetItemMenu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
    const searchEl = $('filterBudgetItemSearch');
    if (searchEl) searchEl.setAttribute('aria-expanded', 'false');
  }

  function toggleFilterBudgetItem(budgetId, { keepOpen = true } = {}) {
    if (!budgetId || !CPL.idx.budgetsById.has(budgetId)) return;
    const curr = Array.isArray(CPL.state.filters.budgetIds) ? CPL.state.filters.budgetIds : [];
    if (curr.includes(budgetId)) {
      CPL.state.filters.budgetIds = curr.filter((id) => id !== budgetId);
    } else {
      CPL.state.filters.budgetIds = [...curr, budgetId];
    }
    const searchEl = $('filterBudgetItemSearch');
    if (searchEl) searchEl.value = '';
    renderFilterBudgetSelectedPills();
    if (keepOpen && filterBudgetComboOpen) {
      renderFilterBudgetComboMenu('');
    } else {
      closeFilterBudgetCombo();
    }
    CPL.state.txVisibleLimit = PAGE_SIZE;
    renderAll();
  }

  function toggleFilterSubBudgetItem(subBudgetId, { keepOpen = true } = {}) {
    if (!subBudgetId || !CPL.idx.subBudgetsById.has(subBudgetId)) return;
    const curr = Array.isArray(CPL.state.filters.subBudgetIds) ? CPL.state.filters.subBudgetIds : [];
    if (curr.includes(subBudgetId)) {
      CPL.state.filters.subBudgetIds = curr.filter((id) => id !== subBudgetId);
    } else {
      CPL.state.filters.subBudgetIds = [...curr, subBudgetId];
    }
    const searchEl = $('filterBudgetItemSearch');
    if (searchEl) searchEl.value = '';
    renderFilterBudgetSelectedPills();
    if (keepOpen && filterBudgetComboOpen) {
      renderFilterBudgetComboMenu('');
    } else {
      closeFilterBudgetCombo();
    }
    CPL.state.txVisibleLimit = PAGE_SIZE;
    renderAll();
  }

  function renderFilterDropdowns() {
    renderFilterAccountPills();
    renderFilterCategoryPills();
    renderFilterSubcategoryPills();
    renderFilterBudgetSelectedPills();
    if (filterBudgetComboOpen) {
      renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
    }
  }

  let sortedTxCache = { version: -1, value: null };
  function getSortedTransactions() {
    const v = CPL.state.dataVersion;
    if (sortedTxCache.version === v && sortedTxCache.value) return sortedTxCache.value;
    const sorted = [...CPL.state.transactions].sort(compareTransactionsDesc);
    sortedTxCache = { version: v, value: sorted };
    return sorted;
  }

  let vendorDatalistKey = '';
  function renderVendorDatalist() {
    const stylesSig = Object.entries(CPL.state.settings.vendorStyles || {})
      .map(([k, v]) => `${k}:${v?.name || ''}`)
      .sort()
      .join('|');
    const cacheKey = `${CPL.state.dataVersion}|${stylesSig}`;
    if (vendorDatalistKey === cacheKey) return;
    vendorDatalistKey = cacheKey;
    const byLower = new Map();
    for (const entry of Object.values(CPL.state.settings.vendorStyles || {})) {
      const name = String(entry?.name || '').trim();
      const k = normalizeVendorKey(name);
      if (k && !byLower.has(k)) byLower.set(k, name);
    }
    for (const t of CPL.state.transactions) {
      const name = (t.vendor || '').trim();
      const k = normalizeVendorKey(name);
      if (k && !byLower.has(k)) byLower.set(k, name);
    }
    const vendors = Array.from(byLower.values()).sort((a, b) => a.localeCompare(b));
    $('vendorSuggestions').innerHTML = vendors.map((val) => `<option value="${escapeHtml(val)}"></option>`).join('');
  }

  // -------------------------------------------------------------------------
  // 3. View Rendering (Active-View Optimization + Progressive Pagination)
  // -------------------------------------------------------------------------
  function applyDisplaySettingsUI() {
    const s = CPL.state.settings;
    const density = s.density === 'compact' ? 'compact' : 'normal';
    const showNotes = Boolean(s.showNotes);
    const showFullCat = Boolean(s.txShowFullCategory);
    const useShortAcc = Boolean(s.useShortAccountNames);
    const searchAmounts = Boolean(s.searchAmounts);

    const densityClasses = ['density-compact', 'density-normal'];
    if (document.body?.classList) {
      document.body.classList.remove(...densityClasses);
      document.body.classList.add(`density-${density}`);
    }
    const listEl = $('txListContainer');
    listEl.classList.remove(...densityClasses);
    listEl.classList.add(`density-${density}`);

    $('quickShowNotesToggle').checked = showNotes;
    $('settingsShowNotesToggle').checked = showNotes;
    $('quickFullCatToggle').checked = showFullCat;
    $('settingsFullCatToggle').checked = showFullCat;
    $('accountsUseShortToggle').checked = useShortAcc;
    $('settingsUseShortAccountsToggle').checked = useShortAcc;
    $('settingsSearchAmountsToggle').checked = searchAmounts;

    $('searchInput').placeholder = searchAmounts
      ? 'Search description, vendor, amount, notes... (/)'
      : 'Search description, vendor, category, notes... (/)';

    document.querySelectorAll('#densityControl .seg-btn').forEach((btn) => {
      const active = btn.dataset.density === density;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function renderActiveFilterChips() {
    const { state, db } = CPL;
    const f = state.filters;
    const chips = [];
    const selectedAccIds = Array.isArray(f.accountIds) ? f.accountIds : [];
    const selectedAccSet = new Set(selectedAccIds);
    for (const acc of db.getOrderedAccounts()) {
      if (!selectedAccSet.has(acc.id)) continue;
      chips.push({
        key: 'accountId',
        filterId: acc.id,
        label: `Account: ${acc.name}`,
        styleAttr: accountTintStyleAttr(db.getAccountColor(acc.id))
      });
    }
    if (selectedAccIds.length > 0 && !f.includeCovered) {
      chips.push({ key: 'includeCovered', label: 'Direct only (excl. covered)' });
    }
    if (f.type) chips.push({ key: 'type', label: f.type === 'income' ? 'Type: Income' : 'Type: Expenses' });
    if (f.highlight === 'yes') chips.push({ key: 'highlight', label: '⚑ Highlighted' });
    else if (f.highlight === 'no') chips.push({ key: 'highlight', label: 'Not highlighted' });

    const selectedCatSet = new Set(Array.isArray(f.categoryIds) ? f.categoryIds : []);
    for (const cat of state.categories) {
      if (!selectedCatSet.has(cat.id)) continue;
      chips.push({ key: 'categoryId', filterId: cat.id, label: `Category: ${cat.name}` });
    }
    const selectedSubSet = new Set(Array.isArray(f.subcategoryIds) ? f.subcategoryIds : []);
    for (const sub of state.subcategories) {
      if (!selectedSubSet.has(sub.id)) continue;
      chips.push({ key: 'subcategoryId', filterId: sub.id, label: `Sub: ${sub.name}` });
    }
    const selectedBudSet = new Set(Array.isArray(f.budgetIds) ? f.budgetIds : []);
    const selectedSubBudSet = new Set(Array.isArray(f.subBudgetIds) ? f.subBudgetIds : []);
    for (const bud of state.budgets) {
      if (selectedBudSet.has(bud.id)) {
        chips.push({
          key: 'budgetId',
          filterId: bud.id,
          label: `Budget: ${bud.name}`,
          styleAttr: accountTintStyleAttr(bud.accountId ? db.getAccountColor(bud.accountId) : '')
        });
      }
      for (const sb of db.getSubBudgetsForBudget(bud.id)) {
        if (!selectedSubBudSet.has(sb.id)) continue;
        chips.push({
          key: 'subBudgetId',
          filterId: sb.id,
          label: `Sub-budget: ${bud.name} › ${sb.name}`,
          styleAttr: accountTintStyleAttr(bud.accountId ? db.getAccountColor(bud.accountId) : '')
        });
      }
    }
    if (f.dateFrom) chips.push({ key: 'dateFrom', label: `From: ${formatDate(f.dateFrom)}` });
    if (f.dateTo) chips.push({ key: 'dateTo', label: `To: ${formatDate(f.dateTo)}` });

    const el = $('activeFilterChips');
    if (!el) return;
    if (!chips.length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    const clearAllHtml = chips.length > 1
      ? '<button type="button" class="filter-chip filter-chip-clear" data-clear-filter="all">Clear all</button>'
      : '';
    el.innerHTML = chips
      .map((c) => {
        const idAttr = c.filterId
          ? (c.key === 'accountId'
            ? ` data-account-id="${escapeHtml(c.filterId)}"`
            : ` data-filter-id="${escapeHtml(c.filterId)}"`)
          : '';
        return `<button type="button" class="filter-chip"${c.styleAttr || ''} data-clear-filter="${c.key}"${idAttr} title="Remove filter">${escapeHtml(c.label)} <span class="filter-chip-x" aria-hidden="true">×</span></button>`;
      })
      .join('') + clearAllHtml;
  }

  function resetBulkDeleteConfirm() {
    CPL.state.confirmingBulkDelete = false;
    const btn = $('bulkDeleteBtn');
    btn.textContent = 'Delete';
    btn.className = 'btn btn-danger btn-xs';
  }

  function renderBulkBar(filtered) {
    const { state } = CPL;
    const bar = $('bulkBar');
    const selectBtn = $('toggleSelectModeBtn');
    selectBtn.hidden = state.transactions.length === 0;
    selectBtn.classList.toggle('btn-toggle-active', state.selectionMode);
    selectBtn.textContent = state.selectionMode ? 'Selecting' : 'Select';

    if (!state.selectionMode) {
      bar.hidden = true;
      resetBulkDeleteConfirm();
      return;
    }

    const visibleIds = new Set(filtered.map((t) => t.id));
    for (const id of Array.from(state.selectedIds)) {
      if (!visibleIds.has(id)) state.selectedIds.delete(id);
    }

    bar.hidden = false;
    const count = state.selectedIds.size;
    $('bulkSelectedCount').textContent = `${count} selected`;

    const allVisibleSelected = filtered.length > 0 && count === filtered.length;
    $('bulkSelectAllBtn').textContent = allVisibleSelected ? 'Deselect all' : 'Select all';
    $('bulkSelectAllBtn').disabled = filtered.length === 0;
    $('bulkEditBtn').disabled = count === 0;
    $('bulkDeleteBtn').disabled = count === 0;
    if (count === 0) resetBulkDeleteConfirm();
  }

  function renderTransactions() {
    const { state, db } = CPL;
    const filtered = getFilteredTransactions();
    const showNotes = Boolean(state.settings.showNotes);
    const showFullCategory = Boolean(state.settings.txShowFullCategory);

    // Single pass: compute exact integer-cents KPI sums + per-date totals across ALL matching transactions
    let incomeCents = 0;
    let expenseCents = 0;
    const dayStats = new Map();
    for (const t of filtered) {
      if (t.type === 'income') incomeCents += t.amountCents;
      else expenseCents += t.amountCents;
      const key = t.date || '';
      let stat = dayStats.get(key);
      if (!stat) {
        stat = { count: 0, netCents: 0 };
        dayStats.set(key, stat);
      }
      stat.count += 1;
      stat.netCents += t.type === 'income' ? t.amountCents : -t.amountCents;
    }
    const netCents = incomeCents - expenseCents;

    $('sumIncome').textContent = formatMoneyCents(incomeCents);
    $('sumExpense').textContent = formatMoneyCents(expenseCents);
    const netEl = $('sumNet');
    netEl.textContent = formatMoneyCents(netCents, { showSign: true });
    netEl.className = 'summary-value tabular ' + (netCents > 0 ? 'net-pos' : netCents < 0 ? 'net-neg' : '');

    const activeCount = getActiveFilterCount();
    const badge = $('filterCountBadge');
    badge.hidden = activeCount === 0;
    badge.textContent = String(activeCount);
    const hasAccFilter = (state.filters.accountIds || []).length > 0;
    const coveredNote = hasAccFilter
      ? (state.filters.includeCovered ? ' · incl. covered by' : ' · direct account only')
      : '';
    $('filterActiveText').textContent = activeCount > 0
      ? `${activeCount} active filter${activeCount > 1 ? 's' : ''}${coveredNote}`
      : '';
    renderActiveFilterChips();

    const total = state.transactions.length;
    $('txCountLabel').textContent =
      filtered.length === total
        ? `${total} transaction${total === 1 ? '' : 's'}`
        : `Showing ${filtered.length} of ${total} transactions`;
    const hlBtn = $('quickHighlightFilterBtn');
    const isHlActive = state.filters.highlight === 'yes';
    hlBtn.classList.toggle('btn-highlight-active', isHlActive);
    hlBtn.setAttribute('aria-pressed', String(isHlActive));

    renderBulkBar(filtered);

    const container = $('txListContainer');
    if (filtered.length === 0) {
      container.innerHTML = total === 0
        ? `
          <div class="empty-state">
            <div class="empty-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="2"></rect>
                <line x1="7" y1="9" x2="17" y2="9"></line>
                <line x1="7" y1="13" x2="13" y2="13"></line>
              </svg>
            </div>
            <h2>No transactions yet</h2>
            <p>Record your first expense or income, or import a bank statement CSV. Everything stays privately on your device.</p>
            <button type="button" data-empty-action="add" class="btn btn-primary">+ Add Transaction</button>
          </div>
        `
        : `
          <div class="empty-state">
            <h2>No matching transactions</h2>
            <p>Try adjusting your search or clearing active filters.</p>
            <button type="button" data-empty-action="clear" class="btn">Clear filters</button>
          </div>
        `;
      return;
    }

    // Progressive rendering: paint up to `txVisibleLimit` rows so 5,000+ imports stay silky on mobile.
    // Transactions are already sorted newest-first, so consecutive rows share the same date header.
    const limit = Math.max(PAGE_SIZE, state.txVisibleLimit);
    const slice = filtered.slice(0, limit);
    const htmlParts = [];
    let currentDate = null;

    for (const t of slice) {
      const dateKey = t.date || '';
      if (dateKey !== currentDate) {
        if (currentDate !== null) htmlParts.push('</div>');
        currentDate = dateKey;
        const stat = dayStats.get(dateKey);
        const dateLabel = formatDateWithWeekday(dateKey);
        let dayMetaHtml = '';
        if (stat && stat.count > 1) {
          const dayNetCls = stat.netCents > 0 ? 'income-txt' : stat.netCents < 0 ? 'expense-txt' : '';
          dayMetaHtml = `<span class="tx-date-meta tabular">${stat.count} items · <strong class="${dayNetCls}">${formatMoneyCents(stat.netCents, { showSign: true })}</strong></span>`;
        }
        htmlParts.push(
          `<div class="tx-date-group"><div class="tx-date-header"><span class="tx-date-label">${escapeHtml(dateLabel)}</span>${dayMetaHtml}</div>`
        );
      }

      const isSelected = state.selectionMode && state.selectedIds.has(t.id);
      const primaryTitle = t.description || t.vendor || 'Untitled';
      const showVendorInline = Boolean(
        t.description &&
        t.vendor &&
        t.vendor.trim().toLowerCase() !== t.description.trim().toLowerCase()
      );
      const vendorHtml = showVendorInline
        ? `<span class="tx-vendor">· ${escapeHtml(t.vendor)}</span>`
        : '';

      const vInitial = getVendorInitial(t.vendor);
      const vStyle = db.getVendorStyle(t.vendor);
      const avatarHtml = `<span class="tx-avatar" aria-hidden="true" style="border-color:${vStyle.border};background-color:${vStyle.bg};color:${vStyle.text}">${escapeHtml(vInitial)}</span>`;

      const accFullName = db.getAccountName(t.accountId);
      const accPillName = db.getAccountPillLabel(t.accountId);
      const accTitleAttr = accFullName && accPillName !== accFullName ? ` title="${escapeHtml(accFullName)}"` : '';
      const accHtml = accPillName
        ? `<span class="tx-acc-tag"${accountTintStyleAttr(db.getAccountColor(t.accountId))}${accTitleAttr}>${escapeHtml(accPillName)}</span>`
        : '';

      const coveredFromFull = t.coveredByAccountId ? db.getAccountName(t.coveredByAccountId) : '';
      const coveredFrom = t.coveredByAccountId ? db.getAccountPillLabel(t.coveredByAccountId) : '';
      const coveredDm = formatDayMonth(t.coveredDate);
      let coveredText = '';
      if (coveredFrom && accPillName) {
        coveredText = coveredDm ? `${coveredDm} ${coveredFrom} > ${accPillName}` : `${coveredFrom} > ${accPillName}`;
      } else if (coveredFrom) {
        coveredText = coveredDm ? `${coveredDm} ${coveredFrom}` : coveredFrom;
      } else if (coveredDm) {
        coveredText = `Covered ${coveredDm}`;
      }
      const coveredTitle = coveredFromFull && accFullName && (coveredFrom !== coveredFromFull || accPillName !== accFullName)
        ? `Covered by transfer (${coveredFromFull} > ${accFullName})`
        : 'Covered by transfer';
      const coveredTintAttr = t.coveredByAccountId ? accountTintStyleAttr(db.getAccountColor(t.coveredByAccountId)) : '';
      const coveredHtml = coveredText
        ? `<span class="covered-pill tabular"${coveredTintAttr} title="${escapeHtml(coveredTitle)}">${escapeHtml(coveredText)}</span>`
        : '';

      const budName = db.getBudgetName(t.budgetId);
      const subBudName = db.getSubBudgetName(t.subBudgetId);
      const catParts = [
        db.getCategoryName(t.categoryId),
        db.getSubcategoryName(t.subcategoryId),
        budName,
        subBudName
      ].filter(Boolean);
      let catHtml = '';
      if (catParts.length === 1) {
        catHtml = `<span class="tx-cat-path"><span class="tx-cat-leaf">${escapeHtml(catParts[0])}</span></span>`;
      } else if (catParts.length > 1) {
        if (showFullCategory) {
          const parents = catParts.slice(0, -1).map((p) => escapeHtml(p)).join('<span class="tx-cat-sep" aria-hidden="true">›</span>');
          const leaf = escapeHtml(catParts[catParts.length - 1]);
          catHtml = `<span class="tx-cat-path"><span class="tx-cat-parent">${parents}<span class="tx-cat-sep" aria-hidden="true">›</span></span><span class="tx-cat-leaf">${leaf}</span></span>`;
        } else {
          const fullTitle = escapeHtml(catParts.join(' › '));
          if (budName && subBudName) {
            catHtml = `<span class="tx-cat-path" title="${fullTitle}"><span class="tx-cat-parent">${escapeHtml(budName)}<span class="tx-cat-sep" aria-hidden="true">›</span></span><span class="tx-cat-leaf">${escapeHtml(subBudName)}</span></span>`;
          } else {
            const leaf = escapeHtml(catParts[catParts.length - 1]);
            catHtml = `<span class="tx-cat-path" title="${fullTitle}"><span class="tx-cat-leaf">${leaf}</span></span>`;
          }
        }
      }

      const subLine = (accHtml || catHtml || coveredHtml)
        ? `<div class="tx-sub">${accHtml}${catHtml}${coveredHtml}</div>`
        : '';

      const flagPill = t.highlighted ? '<span class="highlight-pill">⚑ Flagged</span>' : '';
      const transferPill = t.transferOnly ? '<span class="transfer-pill">⇄ Transfer</span>' : '';
      const noteIcon = t.notes && !showNotes
        ? `<span class="tx-note-dot" title="Has notes" aria-label="Has notes">${NOTE_ICON_SVG}</span>`
        : '';
      const notesLine = t.notes && showNotes
        ? `<div class="tx-notes-preview">${escapeHtml(t.notes)}</div>`
        : '';
      const checkboxHtml = state.selectionMode
        ? `<span class="tx-check" aria-hidden="true">${isSelected ? CHECK_ICON_SVG : ''}</span>`
        : '';
      const ariaPressedAttr = state.selectionMode ? ` aria-pressed="${isSelected}"` : '';

      htmlParts.push(`
        <button type="button" class="tx-row${isSelected ? ' selected' : ''}${t.highlighted ? ' is-highlighted' : ''}" data-id="${escapeHtml(t.id)}"${ariaPressedAttr}>
          ${checkboxHtml}
          ${avatarHtml}
          <div class="tx-main">
            <div class="tx-title-line">
              <span class="tx-desc">${escapeHtml(primaryTitle)}</span>
              ${vendorHtml}
              ${transferPill}
              ${flagPill}
              ${noteIcon}
            </div>
            ${subLine}
            ${notesLine}
          </div>
          <div class="tx-amount tabular ${t.type === 'income' ? 'income' : 'expense'}">
            ${formatMoneyCents(t.amountCents, { type: t.type })}
          </div>
        </button>
      `);
    }
    if (currentDate !== null) htmlParts.push('</div>');

    const rowsHtml = htmlParts.join('');

    const remaining = filtered.length - slice.length;
    const moreBar = remaining > 0
      ? `
        <div class="list-more-bar">
          <span class="tabular">Showing ${slice.length} of ${filtered.length}</span>
          <button type="button" data-tx-page="more" class="btn btn-xs">Show ${Math.min(PAGE_SIZE, remaining)} more</button>
          <button type="button" data-tx-page="all" class="btn btn-ghost btn-xs">Show all</button>
        </div>
      `
      : '';

    container.innerHTML = rowsHtml + moreBar;
  }

  function renderWelcome() {
    const { state } = CPL;
    const storageName = state.usingFallback ? 'localStorage' : 'IndexedDB';
    $('welcomeMeta').textContent =
      `Clear Path Ledger v${APP_VERSION} · ${storageName} · ${state.transactions.length} transaction${state.transactions.length === 1 ? '' : 's'} · ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'} · ${state.budgets.length} budget${state.budgets.length === 1 ? '' : 's'}`;
  }

  function renderAbout() {
    const { state } = CPL;
    $('aboutVersion').textContent = `v${APP_VERSION}`;
    $('aboutStorage').textContent = state.usingFallback ? 'localStorage (fallback)' : `IndexedDB (${DB_NAME})`;
    $('aboutRecords').textContent =
      `${state.transactions.length} transactions · ${state.accounts.length} accounts · ${state.budgets.length} budgets${state.subbudgets.length ? ` · ${state.subbudgets.length} sub-budgets` : ''}`;
  }

  const RAW_ROW_CAP = 10;

  function renderRawSection({ section, items, renderRow, tbodyId, countId, moreBarId, emptyColspan, emptyText }) {
    const expanded = Boolean(CPL.state.rawExpanded?.has(section));
    const total = items.length;
    const slice = expanded ? items : items.slice(0, RAW_ROW_CAP);
    const shown = slice.length;
    const remaining = total - shown;

    const countEl = $(countId);
    if (countEl) {
      countEl.textContent = remaining > 0 ? `${shown} / ${total}` : String(total);
    }

    const tbody = $(tbodyId);
    tbody.innerHTML = total
      ? slice.map(renderRow).join('')
      : `<tr><td colspan="${emptyColspan}" class="table-empty-cell">${escapeHtml(emptyText)}</td></tr>`;

    const moreBar = $(moreBarId);
    if (moreBar) {
      if (total > RAW_ROW_CAP) {
        moreBar.hidden = false;
        moreBar.innerHTML = expanded
          ? `<span class="tabular">Showing all ${total}</span><button type="button" data-raw-toggle="${section}" class="btn btn-ghost btn-xs">Show first ${RAW_ROW_CAP}</button>`
          : `<span class="tabular">Showing first ${shown} of ${total}</span><button type="button" data-raw-toggle="${section}" class="btn btn-ghost btn-xs">Show all (${total})</button>`;
      } else {
        moreBar.hidden = true;
      }
    }
  }

  function syncRawWrapUI() {
    const wrap = Boolean(CPL.state.settings.rawWrap);
    const viewEl = $('viewData');
    viewEl.classList.toggle('raw-wrap', wrap);
    viewEl.classList.toggle('raw-nowrap', !wrap);
    document.querySelectorAll('#rawWrapControl .seg-btn').forEach((btn) => {
      const active = (btn.dataset.rawWrap === 'true') === wrap;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function renderRawSectionByKey(section) {
    const { state, db } = CPL;
    const formatRawAccount = (accId, fallbackName = '') => {
      const name = (accId ? db.getAccountName(accId) : '') || fallbackName;
      if (!name) return '—';
      const tintAttr = accId ? accountTintStyleAttr(db.getAccountColor(accId)) : '';
      return tintAttr ? `<span class="tx-acc-tag"${tintAttr}>${escapeHtml(name)}</span>` : escapeHtml(name);
    };

    if (section === 'transactions') {
      const sortedTxs = getSortedTransactions();
      renderRawSection({
        section: 'transactions',
        items: sortedTxs,
        tbodyId: 'rawTxTableBody',
        countId: 'rawTxCount',
        moreBarId: 'rawTxMoreBar',
        emptyColspan: 17,
        emptyText: 'No transactions saved yet.',
        renderRow: (t) => {
          const signedCents = t.type === 'income' ? t.amountCents : -t.amountCents;
          return `
            <tr>
              <td class="tabular nowrap">${escapeHtml(t.date)}</td>
              <td class="nowrap">${escapeHtml(t.type)}</td>
              <td class="tabular nowrap num">${escapeHtml(centsToFixed(t.amountCents))}</td>
              <td class="tabular nowrap num ${t.type === 'income' ? 'income-txt' : 'expense-txt'}">${escapeHtml(centsToFixed(signedCents))}</td>
              <td class="col-wide">${escapeHtml(t.description || '—')}</td>
              <td class="col-wide">${escapeHtml(t.vendor || '—')}</td>
              <td class="nowrap">${formatRawAccount(t.accountId)}</td>
              <td class="nowrap">${formatRawAccount(t.coveredByAccountId)}</td>
              <td class="tabular nowrap">${escapeHtml(t.coveredDate || '—')}</td>
              <td class="nowrap">${escapeHtml(db.getCategoryName(t.categoryId) || '—')}</td>
              <td class="nowrap">${escapeHtml(db.getSubcategoryName(t.subcategoryId) || '—')}</td>
              <td class="nowrap">${escapeHtml(db.getBudgetName(t.budgetId) || '—')}</td>
              <td class="nowrap">${escapeHtml(db.getSubBudgetName(t.subBudgetId) || '—')}</td>
              <td class="nowrap">${t.transferOnly ? 'Yes' : '—'}</td>
              <td class="nowrap">${t.highlighted ? 'Yes' : '—'}</td>
              <td class="col-wider">${escapeHtml(t.notes || '—')}</td>
              <td class="mono nowrap">${escapeHtml(t.id)}</td>
            </tr>
          `;
        }
      });
      return;
    }

    if (section === 'budgets') {
      const ym = state.budgetMonth || currentMonthISO();
      const snap = CPL.budget.computeBudgetSnapshot(ym);
      renderRawSection({
        section: 'budgets',
        items: snap.buckets,
        tbodyId: 'rawBudgetsTableBody',
        countId: 'rawBudgetCount',
        moreBarId: 'rawBudgetsMoreBar',
        emptyColspan: 14,
        emptyText: 'No budget items',
        renderRow: (b) => {
          const modeLabel = b.allocType === 'fixed' ? `fixed/${b.allocPeriod}` : b.allocType;
          const rawVal = b.allocType === 'fixed' ? centsToFixed(b.allocCentsRaw) : `${b.allocPct}%`;
          const incPct = formatIncomePct(b.monthlyAllocCents, snap.manualIncomeCents) || '—';
          return `
            <tr>
              <td class="mono nowrap">${escapeHtml(b.id)}</td>
              <td class="nowrap"><strong>${escapeHtml(b.catName)}</strong></td>
              <td class="nowrap">${escapeHtml(b.subName)}</td>
              <td class="col-wide">${escapeHtml(b.itemName)}</td>
              <td class="nowrap">${formatRawAccount(b.accountId, b.accountName)}</td>
              <td class="mono nowrap">${escapeHtml(modeLabel)}</td>
              <td class="tabular nowrap num">${escapeHtml(rawVal)}</td>
              <td class="tabular nowrap num">${escapeHtml(centsToFixed(b.monthlyAllocCents))}</td>
              <td class="tabular nowrap num">${escapeHtml(incPct)}</td>
              <td class="tabular nowrap num">${escapeHtml(centsToFixed(b.prevCents))}</td>
              <td class="tabular nowrap num ${b.liveCents < 0 ? 'expense-txt' : b.liveCents > 0 ? 'income-txt' : ''}">${escapeHtml(centsToFixed(b.liveCents))}</td>
              <td class="tabular nowrap">${escapeHtml(b.goalDate || '—')}</td>
              <td class="tabular nowrap num">${escapeHtml(b.goalAmountCents ? centsToFixed(b.goalAmountCents) : '—')}</td>
              <td class="col-wider">${escapeHtml(b.description || '—')}</td>
            </tr>
          `;
        }
      });
      return;
    }

    if (section === 'subbudgets') {
      renderRawSection({
        section: 'subbudgets',
        items: state.subbudgets,
        tbodyId: 'rawSubBudgetsTableBody',
        countId: 'rawSubBudgetCount',
        moreBarId: 'rawSubBudgetsMoreBar',
        emptyColspan: 6,
        emptyText: 'No sub-budget items yet',
        renderRow: (sb) => `
          <tr>
            <td class="mono nowrap">${escapeHtml(sb.id)}</td>
            <td class="nowrap"><strong>${escapeHtml(db.getBudgetName(sb.budgetId) || '—')}</strong></td>
            <td class="col-wide">${escapeHtml(sb.name)}</td>
            <td class="tabular nowrap">${escapeHtml(sb.goalDate || '—')}</td>
            <td class="nowrap">${sb.highlighted ? 'Yes' : '—'}</td>
            <td class="col-wider">${escapeHtml(sb.description || '—')}</td>
          </tr>
        `
      });
      return;
    }

    if (section === 'categories') {
      const catEntries = [];
      for (const c of state.categories) {
        catEntries.push({ isCat: true, id: c.id, parent: '—', name: c.name, description: c.description || '—' });
        for (const s of db.getSubcategoriesForCat(c.id)) {
          catEntries.push({ isCat: false, id: s.id, parent: c.name, name: s.name, description: s.description || '—' });
        }
      }
      renderRawSection({
        section: 'categories',
        items: catEntries,
        tbodyId: 'rawCategoriesTableBody',
        countId: 'rawCatCount',
        moreBarId: 'rawCategoriesMoreBar',
        emptyColspan: 5,
        emptyText: 'No categories',
        renderRow: (e) => e.isCat
          ? `
            <tr>
              <td class="nowrap"><strong>Category</strong></td>
              <td class="mono nowrap">${escapeHtml(e.id)}</td>
              <td class="text-muted">—</td>
              <td class="col-wide"><strong>${escapeHtml(e.name)}</strong></td>
              <td class="col-wider">${escapeHtml(e.description)}</td>
            </tr>
          `
          : `
            <tr>
              <td class="nowrap text-muted">Sub-category</td>
              <td class="mono nowrap">${escapeHtml(e.id)}</td>
              <td class="nowrap">${escapeHtml(e.parent)}</td>
              <td class="col-wide">${escapeHtml(e.name)}</td>
              <td class="col-wider">${escapeHtml(e.description)}</td>
            </tr>
          `
      });
      return;
    }

    if (section === 'accounts') {
      renderRawSection({
        section: 'accounts',
        items: db.getOrderedAccounts(),
        tbodyId: 'rawAccountsTableBody',
        countId: 'rawAccCount',
        moreBarId: 'rawAccountsMoreBar',
        emptyColspan: 4,
        emptyText: 'No accounts',
        renderRow: (a) => {
          const shortCell = a.shortName ? escapeHtml(a.shortName) : '—';
          const color = db.getAccountColor(a.id);
          const colorCell = color
            ? `<span class="raw-color-swatch" style="background-color:${color}" aria-hidden="true"></span>${escapeHtml(color)}`
            : '—';
          return `<tr><td class="mono nowrap">${escapeHtml(a.id)}</td><td class="col-wide">${formatRawAccount(a.id, a.name)}</td><td class="nowrap">${shortCell}</td><td class="mono nowrap">${colorCell}</td></tr>`;
        }
      });
      return;
    }

    if (section === 'months') {
      const sortedMonths = [...state.months].sort((a, b) => b.ym.localeCompare(a.ym));
      renderRawSection({
        section: 'months',
        items: sortedMonths,
        tbodyId: 'rawMonthsTableBody',
        countId: 'rawMonthsCount',
        moreBarId: 'rawMonthsMoreBar',
        emptyColspan: 3,
        emptyText: 'No monthly overrides yet',
        renderRow: (m) => {
          const incText = Number.isFinite(m.incomeCents) ? centsToFixed(m.incomeCents) : '(default)';
          const carryCount = m.prevBalancesCents ? Object.keys(m.prevBalancesCents).length : 0;
          return `
            <tr>
              <td class="mono nowrap">${escapeHtml(m.ym)}</td>
              <td class="tabular nowrap num">${escapeHtml(incText)}</td>
              <td class="tabular nowrap num">${carryCount}</td>
            </tr>
          `;
        }
      });
      return;
    }

    if (section === 'settings') {
      const settingRows = [
        ['appVersion', APP_VERSION],
        ['schemaVersion', String(CPL.config.SCHEMA_VERSION)],
        ['storage', state.usingFallback ? 'localStorage' : `IndexedDB (${DB_NAME})`],
        ...Object.entries(state.settings).map(([k, v]) => [k, typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)])
      ];
      renderRawSection({
        section: 'settings',
        items: settingRows,
        tbodyId: 'rawSettingsTableBody',
        countId: 'rawSettingsCount',
        moreBarId: 'rawSettingsMoreBar',
        emptyColspan: 2,
        emptyText: 'No settings',
        renderRow: ([k, v]) => `<tr><td class="mono nowrap">${escapeHtml(k)}</td><td class="mono col-wide">${escapeHtml(v)}</td></tr>`
      });
    }
  }

  function renderRawData() {
    syncRawWrapUI();
    $('rawStorageLabel').textContent = CPL.state.usingFallback ? 'localStorage' : `IndexedDB · ${DB_NAME}`;
    for (const sec of ['transactions', 'budgets', 'subbudgets', 'categories', 'accounts', 'months', 'settings']) {
      renderRawSectionByKey(sec);
    }
  }

  function renderAll() {
    applyDisplaySettingsUI();
    const v = CPL.state.activeView;
    if (v === 'transactions') renderTransactions();
    else if (v === 'welcome') renderWelcome();
    else if (v === 'budgets') CPL.budget.renderBudgets();
    else if (v === 'data') renderRawData();
    if ($('manageDialog').open) renderAbout();
  }

  function switchView(viewName, { resetScroll = false } = {}) {
    const prevView = CPL.state.activeView;
    const isChangingView = prevView !== viewName;
    if (isChangingView) {
      if (prevView) CPL.state.viewScrollY[prevView] = getPageScrollY();
      CPL.budget.resetRolloverConfirm();
    }
    if (resetScroll) CPL.state.viewScrollY[viewName] = 0;

    CPL.state.activeView = viewName;
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      const active = btn.dataset.view === viewName;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    const mainWrap = typeof document.querySelector === 'function' ? document.querySelector('.main-wrap') : null;
    const targetY = resetScroll ? 0 : (CPL.state.viewScrollY[viewName] || 0);
    const shouldRestoreScroll = isChangingView || resetScroll;

    if (mainWrap) {
      mainWrap.classList.toggle('is-wide-view', viewName === 'data');
      // Temporarily allow full layout of content-visibility:auto groups so deep scroll restoration never clamps
      if (shouldRestoreScroll && targetY > 0) mainWrap.classList.add('is-restoring-scroll');
    }

    $('viewWelcome').hidden = viewName !== 'welcome';
    $('viewTransactions').hidden = viewName !== 'transactions';
    $('viewBudgets').hidden = viewName !== 'budgets';
    $('viewData').hidden = viewName !== 'data';
    renderAll();

    if (shouldRestoreScroll) restoreScrollPosition(targetY);
  }

  // -------------------------------------------------------------------------
  // 4. Multi-Select & Bulk Edit
  // -------------------------------------------------------------------------
  function enterSelectionMode(enable, { render = true } = {}) {
    CPL.state.selectionMode = Boolean(enable);
    if (!CPL.state.selectionMode) {
      CPL.state.selectedIds.clear();
      resetBulkDeleteConfirm();
    }
    if (render) renderTransactions();
  }

  function toggleSelectRow(id, rowEl) {
    const { state } = CPL;
    if (state.selectedIds.has(id)) state.selectedIds.delete(id);
    else state.selectedIds.add(id);

    if (rowEl) {
      const selected = state.selectedIds.has(id);
      rowEl.classList.toggle('selected', selected);
      rowEl.setAttribute('aria-pressed', String(selected));
      const box = rowEl.querySelector('.tx-check');
      if (box) box.innerHTML = selected ? CHECK_ICON_SVG : '';
    }
    renderBulkBar(getFilteredTransactions());
  }

  function toggleSelectAllVisible() {
    const filtered = getFilteredTransactions();
    const allSelected = filtered.length > 0 && CPL.state.selectedIds.size === filtered.length;
    if (allSelected) CPL.state.selectedIds.clear();
    else filtered.forEach((t) => CPL.state.selectedIds.add(t.id));
    renderTransactions();
  }

  function populateBulkSubcategorySelect(catVal) {
    const subSelect = $('bulkSubcategory');
    if (catVal === '__keep__') {
      setSelectOptions(subSelect, [], { extraOptions: [{ value: '__keep__', label: 'Keep unchanged' }] });
      subSelect.disabled = true;
      populateBulkBudgetItemSelect('__keep__', '__keep__');
      return;
    }
    if (catVal === '__clear__') {
      setSelectOptions(subSelect, [], { extraOptions: [{ value: '__clear__', label: 'Clear sub-category' }] });
      subSelect.disabled = true;
      populateBulkBudgetItemSelect('__clear__', '__clear__');
      return;
    }
    const subs = CPL.db.getSubcategoriesForCat(catVal);
    if (!subs.length) {
      setSelectOptions(subSelect, [], { extraOptions: [{ value: '__clear__', label: 'No sub-categories' }] });
      subSelect.disabled = true;
      populateBulkBudgetItemSelect(catVal, '__clear__');
      return;
    }
    subSelect.disabled = false;
    setSelectOptions(subSelect, subs.map((s) => ({ value: s.id, label: s.name })), {
      extraOptions: [
        { value: '__keep__', label: 'Keep unchanged' },
        { value: '__clear__', label: 'Clear sub-category' }
      ],
      value: '__keep__'
    });
    populateBulkBudgetItemSelect(catVal, subSelect.value);
  }

  function populateBulkSubBudgetSelect(catVal, subVal, budgetVal) {
    const sbSelect = $('bulkSubBudgetItem');
    if (catVal === '__keep__' || subVal === '__keep__' || budgetVal === '__keep__') {
      setSelectOptions(sbSelect, [], {
        extraOptions: [
          { value: '__keep__', label: 'Keep unchanged' },
          { value: '__clear__', label: 'Clear sub-budget' }
        ],
        value: '__keep__'
      });
      sbSelect.disabled = false;
      return;
    }
    if (catVal === '__clear__' || subVal === '__clear__' || budgetVal === '__clear__') {
      setSelectOptions(sbSelect, [], { extraOptions: [{ value: '__clear__', label: 'Clear sub-budget' }] });
      sbSelect.disabled = true;
      return;
    }
    const items = CPL.db.getSubBudgetsForBudget(budgetVal);
    if (!items.length) {
      setSelectOptions(sbSelect, [], { extraOptions: [{ value: '__clear__', label: 'No sub-budgets' }] });
      sbSelect.disabled = true;
      return;
    }
    sbSelect.disabled = false;
    setSelectOptions(sbSelect, items.map((sb) => ({ value: sb.id, label: sb.name })), {
      extraOptions: [
        { value: '__keep__', label: 'Keep unchanged' },
        { value: '__clear__', label: 'Clear sub-budget' }
      ],
      value: '__keep__'
    });
  }

  function populateBulkBudgetItemSelect(catVal, subVal) {
    const itemSelect = $('bulkBudgetItem');
    if (catVal === '__keep__' || subVal === '__keep__') {
      setSelectOptions(itemSelect, [], { extraOptions: [{ value: '__keep__', label: 'Keep unchanged' }] });
      itemSelect.disabled = true;
      populateBulkSubBudgetSelect(catVal, subVal, '__keep__');
      return;
    }
    if (catVal === '__clear__' || subVal === '__clear__') {
      setSelectOptions(itemSelect, [], { extraOptions: [{ value: '__clear__', label: 'Clear budget item' }] });
      itemSelect.disabled = true;
      populateBulkSubBudgetSelect(catVal, subVal, '__clear__');
      return;
    }
    const items = CPL.db.getBudgetsForSub(subVal);
    if (!items.length) {
      setSelectOptions(itemSelect, [], { extraOptions: [{ value: '__clear__', label: 'No budget items' }] });
      itemSelect.disabled = true;
      populateBulkSubBudgetSelect(catVal, subVal, '__clear__');
      return;
    }
    itemSelect.disabled = false;
    setSelectOptions(itemSelect, items.map((b) => ({ value: b.id, label: b.name })), {
      extraOptions: [
        { value: '__keep__', label: 'Keep unchanged' },
        { value: '__clear__', label: 'Clear budget item' }
      ],
      value: '__keep__'
    });
    populateBulkSubBudgetSelect(catVal, subVal, itemSelect.value);
  }

  function openBulkModal() {
    const count = CPL.state.selectedIds.size;
    if (!count) return;
    renderVendorDatalist();
    $('bulkModalSubtitle').textContent =
      `Editing ${count} selected transaction${count === 1 ? '' : 's'}. Blank or "Keep unchanged" fields won't be altered.`;
    $('bulkType').value = '__keep__';
    const orderedAccOpts = CPL.db.getOrderedAccounts().map((a) => ({ value: a.id, label: a.name }));
    setSelectOptions(
      $('bulkAccount'),
      orderedAccOpts,
      { extraOptions: [{ value: '__keep__', label: 'Keep unchanged' }], value: '__keep__' }
    );
    setSelectOptions(
      $('bulkCategory'),
      CPL.state.categories.map((c) => ({ value: c.id, label: c.name })),
      {
        extraOptions: [
          { value: '__keep__', label: 'Keep unchanged' },
          { value: '__clear__', label: 'Clear category' }
        ],
        value: '__keep__'
      }
    );
    populateBulkSubcategorySelect('__keep__');
    $('bulkVendor').value = '';
    setSelectOptions(
      $('bulkCoveredByAccount'),
      orderedAccOpts,
      {
        extraOptions: [
          { value: '__keep__', label: 'Keep unchanged' },
          { value: '__clear__', label: 'Clear covered by' }
        ],
        value: '__keep__'
      }
    );
    $('bulkCoveredDate').value = '';
    $('bulkHighlight').value = '__keep__';
    $('bulkTransferOnly').value = '__keep__';
    openDialog($('bulkDialog'));
  }

  async function handleBulkEditSubmit(e) {
    e.preventDefault();
    const { state, idx, db } = CPL;
    if (!state.selectedIds.size) return;

    const newType = $('bulkType').value;
    const newAccount = $('bulkAccount').value;
    const newCategory = $('bulkCategory').value;
    const newSub = $('bulkSubcategory').value;
    const newBudget = $('bulkBudgetItem').value;
    const newSubBudget = $('bulkSubBudgetItem').value;
    const newVendor = $('bulkVendor').value.trim();
    const newCoveredBy = $('bulkCoveredByAccount').value;
    const newCoveredDate = $('bulkCoveredDate').value;
    const newHighlight = $('bulkHighlight').value;
    const newTransferOnly = $('bulkTransferOnly').value;

    if (
      newType === '__keep__' && newAccount === '__keep__' && newCategory === '__keep__' &&
      newSub === '__keep__' && newBudget === '__keep__' && newSubBudget === '__keep__' && !newVendor &&
      newCoveredBy === '__keep__' && !newCoveredDate &&
      newHighlight === '__keep__' && newTransferOnly === '__keep__'
    ) {
      closeDialog($('bulkDialog'));
      showToast('No changes selected');
      return;
    }

    const now = Date.now();
    const modified = [];
    for (const id of state.selectedIds) {
      const tx = idx.txById.get(id);
      if (!tx) continue;
      if (newType !== '__keep__') tx.type = newType;
      if (newAccount !== '__keep__') tx.accountId = newAccount;
      if (newCategory === '__clear__') {
        tx.categoryId = '';
        tx.subcategoryId = '';
        tx.budgetId = '';
        tx.subBudgetId = '';
      } else if (newCategory !== '__keep__') {
        if (tx.categoryId !== newCategory) {
          tx.subcategoryId = '';
          tx.budgetId = '';
          tx.subBudgetId = '';
        }
        tx.categoryId = newCategory;
        if (newSub === '__clear__') {
          tx.subcategoryId = '';
          tx.budgetId = '';
          tx.subBudgetId = '';
        } else if (newSub !== '__keep__') {
          if (tx.subcategoryId !== newSub) {
            tx.budgetId = '';
            tx.subBudgetId = '';
          }
          tx.subcategoryId = newSub;
          if (newBudget === '__clear__') {
            tx.budgetId = '';
            tx.subBudgetId = '';
          } else if (newBudget !== '__keep__') {
            if (tx.budgetId !== newBudget) tx.subBudgetId = '';
            tx.budgetId = newBudget;
            if (newSubBudget === '__clear__') tx.subBudgetId = '';
            else if (newSubBudget !== '__keep__') tx.subBudgetId = newSubBudget;
          }
        }
      } else if (newSubBudget === '__clear__') {
        tx.subBudgetId = '';
      }
      if (newVendor) tx.vendor = newVendor;
      if (newCoveredBy === '__clear__') {
        tx.coveredByAccountId = '';
        if (!newCoveredDate) tx.coveredDate = '';
      } else if (newCoveredBy !== '__keep__') {
        tx.coveredByAccountId = newCoveredBy;
      }
      if (newCoveredDate) tx.coveredDate = newCoveredDate;
      if (newHighlight === 'yes') tx.highlighted = true;
      else if (newHighlight === 'no') tx.highlighted = false;
      if (newTransferOnly === 'yes') tx.transferOnly = true;
      else if (newTransferOnly === 'no') tx.transferOnly = false;
      tx.updatedAt = now;
      modified.push(tx);
    }

    db.rebuildIndexes();
    const saved = await db.putMany('transactions', modified);
    enterSelectionMode(false, { render: false });
    renderAll();
    closeDialog($('bulkDialog'));
    if (saved) showToast(`Updated ${modified.length} transaction${modified.length === 1 ? '' : 's'}`);
  }

  async function handleBulkDelete() {
    const { state, db } = CPL;
    const count = state.selectedIds.size;
    if (!count) return;
    if (!state.confirmingBulkDelete) {
      state.confirmingBulkDelete = true;
      const btn = $('bulkDeleteBtn');
      btn.textContent = `Confirm delete (${count})?`;
      btn.className = 'btn btn-danger-solid btn-xs';
      return;
    }
    const ids = Array.from(state.selectedIds);
    const idSet = new Set(ids);
    state.transactions = state.transactions.filter((t) => !idSet.has(t.id));
    db.rebuildIndexes();
    const saved = await db.deleteMany('transactions', ids);
    enterSelectionMode(false, { render: false });
    renderAll();
    if (saved) showToast(`Deleted ${ids.length} transaction${ids.length === 1 ? '' : 's'}`);
  }

  // -------------------------------------------------------------------------
  // 5. Add / Edit Transaction Modal
  // -------------------------------------------------------------------------
  function setFormType(type) {
    CPL.state.formType = type;
    const isExpense = type === 'expense';
    const isIncome = type === 'income';
    const expBtn = $('typeExpenseBtn');
    const incBtn = $('typeIncomeBtn');
    expBtn.classList.toggle('active-expense', isExpense);
    expBtn.setAttribute('aria-pressed', String(isExpense));
    incBtn.classList.toggle('active-income', isIncome);
    incBtn.setAttribute('aria-pressed', String(isIncome));
  }

  function updateTxBudgetAccountHint() {
    const hintEl = $('txBudgetAccountHint');
    if (!hintEl) return;
    const { idx, db } = CPL;
    const budgetId = $('txBudgetItem').value || '';
    const bud = budgetId ? idx.budgetsById.get(budgetId) : null;
    const accName = bud?.accountId ? db.getAccountName(bud.accountId) : '';

    if (!accName) {
      hintEl.hidden = true;
      hintEl.textContent = '';
      hintEl.classList.remove('is-mismatch');
      if (hintEl.style) {
        hintEl.style.backgroundColor = '';
        hintEl.style.borderColor = '';
        hintEl.style.color = '';
      }
      return;
    }

    const txAccId = $('txAccount').value;
    const isMismatch = Boolean(txAccId && bud.accountId !== txAccId);
    hintEl.textContent = `Account: ${accName}`;
    hintEl.title = `Budget item allocated to ${accName}`;
    hintEl.classList.toggle('is-mismatch', isMismatch);
    if (hintEl.style) {
      const tint = !isMismatch ? getAccountTint(db.getAccountColor(bud.accountId)) : null;
      hintEl.style.backgroundColor = tint ? tint.bg : '';
      hintEl.style.borderColor = tint ? tint.border : '';
      hintEl.style.color = tint ? tint.text : '';
    }
    hintEl.hidden = false;
  }

  let txBudgetComboOpen = false;
  let txBudgetComboDirty = false;
  let txBudgetComboItems = [];
  let txBudgetComboActiveIdx = -1;

  function getAllTxBudgetComboEntries() {
    const { state, db } = CPL;
    const entries = [];
    for (const cat of state.categories) {
      for (const sub of db.getSubcategoriesForCat(cat.id)) {
        for (const bud of db.getBudgetsForSub(sub.id)) {
          const accName = bud.accountId ? db.getAccountName(bud.accountId) : '';
          const accColor = bud.accountId ? db.getAccountColor(bud.accountId) : '';
          entries.push({
            kind: 'budget',
            id: bud.id,
            budgetId: bud.id,
            subBudgetId: '',
            name: bud.name,
            budgetName: bud.name,
            parentPath: `${cat.name} › ${sub.name}`,
            catId: cat.id,
            catName: cat.name,
            subId: sub.id,
            subName: sub.name,
            accountId: bud.accountId || '',
            accountName: accName,
            accountColor: accColor
          });
          for (const sb of db.getSubBudgetsForBudget(bud.id)) {
            entries.push({
              kind: 'subbudget',
              id: sb.id,
              budgetId: bud.id,
              subBudgetId: sb.id,
              name: sb.name,
              budgetName: bud.name,
              parentPath: `${cat.name} › ${sub.name} › ${bud.name}`,
              catId: cat.id,
              catName: cat.name,
              subId: sub.id,
              subName: sub.name,
              accountId: bud.accountId || '',
              accountName: accName,
              accountColor: accColor
            });
          }
        }
      }
    }
    return entries;
  }

  function syncTxBudgetComboInput() {
    const budgetId = $('txBudgetItem').value || '';
    const bud = budgetId ? CPL.idx.budgetsById.get(budgetId) : null;
    const hasAnyBudgets = CPL.state.budgets.length > 0;
    const searchEl = $('txBudgetItemSearch');
    if (searchEl) {
      searchEl.disabled = !hasAnyBudgets;
      searchEl.placeholder = hasAnyBudgets ? 'Type to search budget or sub-budget item...' : 'No budget items yet';
      searchEl.value = bud ? bud.name : '';
    }
    const clearBtn = $('txBudgetItemClearBtn');
    if (clearBtn) clearBtn.hidden = !bud;
    const toggleBtn = $('txBudgetItemToggleBtn');
    if (toggleBtn) toggleBtn.disabled = !hasAnyBudgets;
    updateTxBudgetAccountHint();
  }

  function getFilteredTxBudgetComboSections(rawQuery) {
    const { db } = CPL;
    const all = getAllTxBudgetComboEntries();
    const curCatId = $('txCategory').value || '';
    const curSubId = $('txSubcategory').disabled ? '' : ($('txSubcategory').value || '');
    const q = String(rawQuery || '').trim().toLowerCase();

    if (!q) {
      if (curSubId) {
        const primary = all.filter((e) => e.subId === curSubId);
        const rest = all.filter((e) => e.subId !== curSubId);
        if (primary.length && rest.length) {
          return [
            { label: `In ${db.getSubcategoryName(curSubId) || 'Sub-category'}`, items: primary },
            { label: 'All other budget items', items: rest }
          ];
        }
      } else if (curCatId) {
        const primary = all.filter((e) => e.catId === curCatId);
        const rest = all.filter((e) => e.catId !== curCatId);
        if (primary.length && rest.length) {
          return [
            { label: `In ${db.getCategoryName(curCatId) || 'Category'}`, items: primary },
            { label: 'All other budget items', items: rest }
          ];
        }
      }
      return [{ label: '', items: all }];
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    const ranked = [];
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      const nameL = e.name.toLowerCase();
      const pathL = `${e.catName} ${e.subName} ${e.budgetName || ''} ${e.name}`.toLowerCase();
      if (!tokens.every((tok) => pathL.includes(tok))) continue;
      let rank = 5;
      if (nameL === q) rank = 0;
      else if (nameL.startsWith(q)) rank = 1;
      else if (nameL.split(/[\s\-/&]+/).some((w) => w.startsWith(q))) rank = 2;
      else if (nameL.includes(q)) rank = 3;
      else if (tokens.every((tok) => nameL.includes(tok))) rank = 4;
      const sameSub = curSubId && e.subId === curSubId ? 0 : 1;
      ranked.push({ entry: e, rank, sameSub, idx: i });
    }
    ranked.sort((a, b) => a.rank - b.rank || a.sameSub - b.sameSub || a.idx - b.idx);
    return [{ label: '', items: ranked.map((r) => r.entry) }];
  }

  function updateTxBudgetComboActiveUI() {
    const menu = $('txBudgetItemMenu');
    if (!menu) return;
    const opts = menu.querySelectorAll('button[data-combo-idx]');
    opts.forEach((btn) => {
      const active = Number(btn.dataset.comboIdx) === txBudgetComboActiveIdx;
      btn.classList.toggle('is-active', active);
      if (active && typeof btn.scrollIntoView === 'function') {
        btn.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function renderTxBudgetComboMenu(rawQuery = '') {
    const menu = $('txBudgetItemMenu');
    if (!menu) return;
    const sections = getFilteredTxBudgetComboSections(rawQuery);
    const flat = [];
    for (const sec of sections) flat.push(...sec.items);
    txBudgetComboItems = flat;

    const selectedBudId = $('txBudgetItem').value || '';
    const selectedSubBudId = $('txSubBudgetItem')?.value || '';
    if (!flat.length) {
      txBudgetComboActiveIdx = -1;
      menu.innerHTML = '<div class="budget-combo-empty">No matching budget or sub-budget items</div>';
      return;
    }

    if (String(rawQuery || '').trim()) {
      txBudgetComboActiveIdx = 0;
    } else {
      const selIdx = selectedSubBudId
        ? flat.findIndex((e) => e.kind === 'subbudget' && e.subBudgetId === selectedSubBudId)
        : (selectedBudId ? flat.findIndex((e) => e.kind === 'budget' && e.budgetId === selectedBudId) : -1);
      txBudgetComboActiveIdx = selIdx;
    }

    let flatIdx = 0;
    const parts = [];
    for (const sec of sections) {
      if (!sec.items.length) continue;
      if (sec.label) {
        parts.push(`<div class="budget-combo-group-label">${escapeHtml(sec.label)}</div>`);
      }
      for (const e of sec.items) {
        const isSub = e.kind === 'subbudget';
        const isSelected = isSub
          ? (Boolean(selectedSubBudId) && e.subBudgetId === selectedSubBudId)
          : (!selectedSubBudId && e.budgetId === selectedBudId);
        const isActive = flatIdx === txBudgetComboActiveIdx;
        const subTagHtml = isSub ? '<span class="budget-combo-sub-tag">Sub</span>' : '';
        const accHtml = e.accountName
          ? `<span class="budget-combo-option-acc"${accountTintStyleAttr(e.accountColor)}>${escapeHtml(e.accountName)}</span>`
          : '';
        parts.push(`
          <button
            type="button"
            class="budget-combo-option${isSub ? ' is-subbudget' : ''}${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}"
            role="option"
            aria-selected="${isSelected}"
            data-item-kind="${e.kind}"
            data-budget-id="${escapeHtml(e.budgetId)}"
            data-subbudget-id="${escapeHtml(e.subBudgetId || '')}"
            data-combo-idx="${flatIdx}"
          >
            <span class="budget-combo-option-main">
              <span class="budget-combo-option-name">${escapeHtml(e.name)}${subTagHtml}</span>
              <span class="budget-combo-option-path">${escapeHtml(e.parentPath)}</span>
            </span>
            ${accHtml}
          </button>
        `);
        flatIdx++;
      }
    }
    menu.innerHTML = parts.join('');
  }

  function openTxBudgetCombo({ useInputValue = false } = {}) {
    if (!CPL.state.budgets.length) return;
    txBudgetComboOpen = true;
    const searchEl = $('txBudgetItemSearch');
    const menu = $('txBudgetItemMenu');
    const q = useInputValue && searchEl ? searchEl.value : '';
    renderTxBudgetComboMenu(q);
    if (menu) menu.hidden = false;
    if (searchEl) searchEl.setAttribute('aria-expanded', 'true');
  }

  function populateFormSubBudgetSelect(budgetId, selectedSubBudgetId = '') {
    const field = $('txSubBudgetField');
    const el = $('txSubBudgetItem');
    if (!field || !el) return;
    const subs = budgetId ? CPL.db.getSubBudgetsForBudget(budgetId) : [];
    if (!budgetId || !subs.length) {
      setSelectOptions(el, [], { emptyLabel: 'None', value: '' });
      field.hidden = true;
      return;
    }
    field.hidden = false;
    const validId = selectedSubBudgetId && subs.some((sb) => sb.id === selectedSubBudgetId) ? selectedSubBudgetId : '';
    setSelectOptions(el, subs.map((sb) => ({ value: sb.id, label: sb.name })), {
      emptyLabel: 'None (Budget item directly)',
      value: validId
    });
  }

  function selectTxBudgetItem(budgetId, { subBudgetId = '', closeMenu = true } = {}) {
    const { idx } = CPL;
    const bud = budgetId ? idx.budgetsById.get(budgetId) : null;
    closeTxDescCombo();
    if (!bud) {
      $('txBudgetItem').value = '';
      txBudgetComboDirty = false;
      populateFormSubBudgetSelect('', '');
      syncTxBudgetComboInput();
      if (closeMenu) closeTxBudgetCombo({ commit: false });
      return;
    }
    const sub = idx.subcategoriesById.get(bud.subcategoryId);
    const catId = sub ? sub.categoryId : '';
    $('txCategory').value = catId;
    populateFormSubcategorySelect(catId, bud.subcategoryId, bud.id, subBudgetId);
    if (closeMenu) closeTxBudgetCombo({ commit: false });
  }

  function commitTxBudgetComboTypedMatch() {
    if (!txBudgetComboDirty) return;
    const searchEl = $('txBudgetItemSearch');
    const raw = String(searchEl?.value || '').trim();
    if (!raw) {
      $('txBudgetItem').value = '';
      txBudgetComboDirty = false;
      populateFormSubBudgetSelect('', '');
      syncTxBudgetComboInput();
      return;
    }
    const matched = CPL.db.getBudgetByName(raw);
    if (matched) {
      selectTxBudgetItem(matched.id, { closeMenu: false });
      return;
    }
    // Check if the typed name uniquely matches a sub-budget item
    const lower = raw.toLowerCase();
    const sbMatches = CPL.state.subbudgets.filter((sb) => String(sb.name || '').trim().toLowerCase() === lower);
    if (sbMatches.length === 1) {
      selectTxBudgetItem(sbMatches[0].budgetId, { subBudgetId: sbMatches[0].id, closeMenu: false });
      return;
    }
    txBudgetComboDirty = false;
    syncTxBudgetComboInput();
  }

  function closeTxBudgetCombo({ commit = false } = {}) {
    if (commit) commitTxBudgetComboTypedMatch();
    txBudgetComboOpen = false;
    txBudgetComboDirty = false;
    txBudgetComboItems = [];
    txBudgetComboActiveIdx = -1;
    const menu = $('txBudgetItemMenu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
    const searchEl = $('txBudgetItemSearch');
    if (searchEl) searchEl.setAttribute('aria-expanded', 'false');
    syncTxBudgetComboInput();
  }

  function populateFormBudgetItemSelect(subId, selectedBudgetId = '', selectedSubBudgetId = '') {
    const items = subId ? CPL.db.getBudgetsForSub(subId) : [];
    let resolvedId = '';
    if (selectedBudgetId && CPL.idx.budgetsById.has(selectedBudgetId)) {
      const bud = CPL.idx.budgetsById.get(selectedBudgetId);
      if (!subId || bud.subcategoryId === subId) resolvedId = bud.id;
    } else if (subId && items.length === 1) {
      resolvedId = items[0].id;
    }
    $('txBudgetItem').value = resolvedId;
    txBudgetComboDirty = false;
    populateFormSubBudgetSelect(resolvedId, selectedSubBudgetId);
    syncTxBudgetComboInput();
  }

  function populateFormSubcategorySelect(catId, selectedSubId = '', selectedBudgetId = '', selectedSubBudgetId = '') {
    const el = $('txSubcategory');
    const subs = catId ? CPL.db.getSubcategoriesForCat(catId) : [];
    if (!catId || !subs.length) {
      setSelectOptions(el, [], { emptyLabel: catId ? 'No sub-categories' : 'None' });
      el.disabled = true;
      populateFormBudgetItemSelect('', '', '');
      return;
    }
    el.disabled = false;
    const chosenSub = setSelectOptions(el, subs.map((s) => ({ value: s.id, label: s.name })), {
      emptyLabel: 'None',
      value: selectedSubId
    });
    populateFormBudgetItemSelect(chosenSub, selectedBudgetId, selectedSubBudgetId);
  }

  function populateFormSelects(accId = '', catId = '', subId = '', budgetId = '', coveredByAccId = '', subBudgetId = '') {
    const accOpts = CPL.db.getOrderedAccounts().map((a) => ({ value: a.id, label: a.name }));
    setSelectOptions($('txAccount'), accOpts, { value: accId || accOpts[0]?.value || CPL.db.getDefaultAccountId() });
    setSelectOptions($('txCoveredByAccount'), accOpts, { emptyLabel: 'None', value: coveredByAccId || '' });

    let resolvedBudgetId = budgetId;
    if (!resolvedBudgetId && subBudgetId) {
      const sb = CPL.idx.subBudgetsById.get(subBudgetId);
      if (sb) resolvedBudgetId = sb.budgetId;
    }
    let resolvedCatId = catId;
    let resolvedSubId = subId;
    if (resolvedBudgetId && (!resolvedCatId || !resolvedSubId)) {
      const bud = CPL.idx.budgetsById.get(resolvedBudgetId);
      const sub = bud ? CPL.idx.subcategoriesById.get(bud.subcategoryId) : null;
      if (sub) {
        resolvedSubId = resolvedSubId || sub.id;
        resolvedCatId = resolvedCatId || sub.categoryId;
      }
    }

    const chosenCat = setSelectOptions(
      $('txCategory'),
      CPL.state.categories.map((c) => ({ value: c.id, label: c.name })),
      { emptyLabel: 'Uncategorized', value: resolvedCatId }
    );
    populateFormSubcategorySelect(chosenCat, resolvedSubId, resolvedBudgetId, subBudgetId);
  }

  let txDescComboOpen = false;
  let txDescComboItems = [];
  let txDescComboActiveIdx = -1;
  let txDescIndexCache = { key: '', list: [] };

  function getCachedBudgetDescriptions(budgetId, subBudgetId = '') {
    const { state } = CPL;
    const editingId = state.editingTxId || '';
    const cacheKey = `${budgetId}|${subBudgetId}|${state.dataVersion}|${editingId}`;
    if (txDescIndexCache.key === cacheKey) return txDescIndexCache.list;

    const byLower = new Map();
    for (const t of state.transactions) {
      if (t.budgetId !== budgetId) continue;
      if (editingId && t.id === editingId) continue;
      const desc = String(t.description || '').trim();
      if (!desc) continue;
      const key = desc.toLowerCase();
      const dateStr = t.date || '';
      const created = Number(t.createdAt) || 0;
      const isSubMatch = Boolean(subBudgetId && t.subBudgetId === subBudgetId);
      const rec = byLower.get(key);
      if (!rec) {
        byLower.set(key, {
          key,
          text: desc,
          count: 1,
          subCount: isSubMatch ? 1 : 0,
          latestDate: dateStr,
          latestCreated: created
        });
      } else {
        rec.count++;
        if (isSubMatch) rec.subCount++;
        if (dateStr > rec.latestDate || (dateStr === rec.latestDate && created >= rec.latestCreated)) {
          rec.text = desc;
          rec.latestDate = dateStr;
          rec.latestCreated = created;
        }
      }
    }

    const list = Array.from(byLower.values()).sort(
      (a, b) =>
        (b.subCount > 0 ? 1 : 0) - (a.subCount > 0 ? 1 : 0) ||
        b.subCount - a.subCount ||
        b.count - a.count ||
        b.latestDate.localeCompare(a.latestDate) ||
        a.text.localeCompare(b.text)
    );
    txDescIndexCache = { key: cacheKey, list };
    return list;
  }

  function getTxDescSuggestions(budgetId, rawQuery = '', subBudgetId = '') {
    if (!budgetId) return [];
    const list = getCachedBudgetDescriptions(budgetId, subBudgetId);
    if (!list.length) return [];

    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return list.slice(0, 12);

    const tokens = q.split(/\s+/).filter(Boolean);
    const ranked = [];
    for (const item of list) {
      if (!tokens.every((tok) => item.key.includes(tok))) continue;
      let rank = 4;
      if (item.key === q) rank = 0;
      else if (item.key.startsWith(q)) rank = 1;
      else if (item.key.split(/[\s\-/&]+/).some((w) => w.startsWith(q))) rank = 2;
      else if (item.key.includes(q)) rank = 3;
      ranked.push({ item, rank });
    }
    ranked.sort(
      (a, b) =>
        a.rank - b.rank ||
        (b.item.subCount > 0 ? 1 : 0) - (a.item.subCount > 0 ? 1 : 0) ||
        b.item.subCount - a.item.subCount ||
        b.item.count - a.item.count ||
        b.item.latestDate.localeCompare(a.item.latestDate) ||
        a.item.text.localeCompare(b.item.text)
    );
    const matched = ranked.map((r) => r.item);
    // Hide dropdown once the user has already typed the sole exact match
    if (matched.length === 1 && matched[0].key === q) return [];

    return matched.slice(0, 12);
  }

  function updateTxDescComboActiveUI() {
    const menu = $('txDescMenu');
    if (!menu) return;
    menu.querySelectorAll('button[data-desc-idx]').forEach((btn) => {
      const active = Number(btn.dataset.descIdx) === txDescComboActiveIdx;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      if (active && typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'nearest' });
    });
  }

  function closeTxDescCombo() {
    txDescComboOpen = false;
    txDescComboItems = [];
    txDescComboActiveIdx = -1;
    const menu = $('txDescMenu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
    const inputEl = $('txDescription');
    if (inputEl) inputEl.setAttribute('aria-expanded', 'false');
  }

  function openTxDescCombo(rawQuery = undefined) {
    const budgetId = $('txBudgetItem').value || '';
    const subBudgetId = $('txSubBudgetItem')?.value || '';
    const inputEl = $('txDescription');
    const q = rawQuery !== undefined ? rawQuery : (inputEl?.value || '');
    const items = getTxDescSuggestions(budgetId, q, subBudgetId);
    if (!items.length) {
      closeTxDescCombo();
      return;
    }

    txDescComboOpen = true;
    txDescComboItems = items;
    txDescComboActiveIdx = -1;

    const budName = CPL.db.getBudgetName(budgetId);
    const subBudName = subBudgetId ? CPL.db.getSubBudgetName(subBudgetId) : '';
    const scopeLabel = budName && subBudName ? `${budName} › ${subBudName}` : budName;
    const headerHtml = scopeLabel
      ? `<div class="budget-combo-group-label">From ${escapeHtml(scopeLabel)}</div>`
      : '';
    const rowsHtml = items
      .map((item, idx) => {
        const countHtml = item.count > 1
          ? `<span class="budget-combo-option-acc tabular">${item.count}×</span>`
          : '';
        return `
          <button
            type="button"
            class="budget-combo-option"
            role="option"
            aria-selected="false"
            data-desc="${escapeHtml(item.text)}"
            data-desc-idx="${idx}"
          >
            <span class="budget-combo-option-main">
              <span class="budget-combo-option-name">${escapeHtml(item.text)}</span>
            </span>
            ${countHtml}
          </button>
        `;
      })
      .join('');

    const menu = $('txDescMenu');
    if (menu) {
      menu.innerHTML = headerHtml + rowsHtml;
      menu.hidden = false;
    }
    if (inputEl) inputEl.setAttribute('aria-expanded', 'true');
  }

  function resetDeleteConfirm() {
    CPL.state.confirmingTxDelete = false;
    const delBtn = $('deleteTxBtn');
    delBtn.textContent = 'Delete';
    delBtn.className = 'btn btn-danger';
  }

  function openTxModal(tx = null) {
    renderVendorDatalist();
    $('formCurrencyPrefix').textContent = CPL.state.settings.currency || '$';
    resetDeleteConfirm();
    closeTxBudgetCombo({ commit: false });
    closeTxDescCombo();

    if (tx) {
      CPL.state.editingTxId = tx.id;
      $('txModalTitle').textContent = 'Edit Transaction';
      setFormType(tx.type === 'income' ? 'income' : 'expense');
      $('txAmount').value = centsToFixed(tx.amountCents);
      $('txDate').value = tx.date || todayISO();
      $('txDescription').value = tx.description || '';
      $('txVendor').value = tx.vendor || '';
      $('txCoveredDate').value = tx.coveredDate || '';
      $('txNotes').value = tx.notes || '';
      $('txHighlighted').checked = Boolean(tx.highlighted);
      $('txTransferOnly').checked = Boolean(tx.transferOnly);
      populateFormSelects(tx.accountId, tx.categoryId, tx.subcategoryId, tx.budgetId, tx.coveredByAccountId, tx.subBudgetId || '');
      $('deleteTxBtn').hidden = false;
    } else {
      CPL.state.editingTxId = null;
      $('txModalTitle').textContent = 'Add Transaction';
      setFormType('expense');
      $('txAmount').value = '';
      $('txDate').value = todayISO();
      $('txDescription').value = '';
      $('txVendor').value = '';
      $('txCoveredDate').value = '';
      $('txNotes').value = '';
      $('txHighlighted').checked = false;
      $('txTransferOnly').checked = false;
      populateFormSelects('', '', '', '', '', '');
      $('deleteTxBtn').hidden = true;
    }

    openDialog($('txDialog'));
    $('txAmount').focus({ preventScroll: true });
  }

  async function handleSaveTx(e) {
    e.preventDefault();
    const { state, idx, db } = CPL;
    const amountCents = toCents($('txAmount').value);
    if (amountCents <= 0) {
      $('txAmount').focus();
      return;
    }

    closeTxBudgetCombo({ commit: true });
    closeTxDescCombo();

    const budgetId = $('txBudgetItem').value || '';
    const rawSubBudgetId = $('txSubBudgetField')?.hidden ? '' : ($('txSubBudgetItem')?.value || '');
    const sbObj = rawSubBudgetId ? idx.subBudgetsById.get(rawSubBudgetId) : null;
    const subBudgetId = sbObj && sbObj.budgetId === budgetId ? sbObj.id : '';

    const existing = state.editingTxId ? idx.txById.get(state.editingTxId) : null;
    const rec = {
      id: existing ? existing.id : generateId('tx'),
      type: state.formType,
      amountCents,
      date: $('txDate').value || todayISO(),
      description: $('txDescription').value.trim(),
      vendor: $('txVendor').value.trim(),
      accountId: $('txAccount').value || db.getDefaultAccountId(),
      coveredByAccountId: $('txCoveredByAccount').value || '',
      coveredDate: $('txCoveredDate').value || '',
      categoryId: $('txCategory').value,
      subcategoryId: $('txSubcategory').disabled ? '' : $('txSubcategory').value,
      budgetId,
      subBudgetId,
      notes: $('txNotes').value.trim(),
      highlighted: Boolean($('txHighlighted').checked),
      transferOnly: Boolean($('txTransferOnly').checked),
      createdAt: existing ? existing.createdAt : Date.now(),
      updatedAt: Date.now()
    };

    if (existing) {
      Object.assign(existing, rec);
    } else {
      state.transactions.push(rec);
    }
    db.rebuildIndexes();
    const saved = await db.putRecord('transactions', rec);

    renderAll();
    closeDialog($('txDialog'));
    if (saved) showToast(existing ? 'Transaction updated' : 'Transaction added');
  }

  async function handleDeleteTx() {
    const { state, db } = CPL;
    if (!state.editingTxId) return;
    if (!state.confirmingTxDelete) {
      state.confirmingTxDelete = true;
      const delBtn = $('deleteTxBtn');
      delBtn.textContent = 'Confirm delete?';
      delBtn.className = 'btn btn-danger-solid';
      return;
    }
    const id = state.editingTxId;
    state.transactions = state.transactions.filter((t) => t.id !== id);
    db.rebuildIndexes();
    const saved = await db.deleteRecord('transactions', id);
    renderAll();
    closeDialog($('txDialog'));
    if (saved) showToast('Transaction deleted');
  }

  // -------------------------------------------------------------------------
  // 6. Manage & Settings Dialog (Accounts, Vendors, Display, Currency, Reset)
  // -------------------------------------------------------------------------
  function openManageModal(tab = 'accounts') {
    CPL.state.pendingImport = null;
    CPL.csv.resetImportDupUI();
    $('importModeBox').hidden = true;
    $('vendorSearchInput').value = '';
    closeResetBox();
    switchManageTab(tab);
    renderManageAccounts();
    renderManageVendors();
    renderCurrencyUI();
    applyDisplaySettingsUI();
    renderAbout();
    const ym = CPL.state.budgetMonth || currentMonthISO();
    $('exportMonthCsvBtn').textContent = `Month Balances (${formatMonthLabel(ym, true)})`;
    openDialog($('manageDialog'));
  }

  function switchManageTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('tabAccounts').hidden = tabName !== 'accounts';
    $('tabVendors').hidden = tabName !== 'vendors';
    $('tabDisplay').hidden = tabName !== 'display';
    $('tabData').hidden = tabName !== 'data';
    if (tabName === 'accounts') renderManageAccounts();
    if (tabName === 'vendors') renderManageVendors();
  }

  async function setAccountSort(mode) {
    const clean = mode === 'alpha' || mode === 'amount' ? mode : 'manual';
    CPL.state.settings.accountSort = clean;
    const budgetSel = $('budgetAccountSortSelect');
    const manageSel = $('accountSortSelect');
    if (budgetSel) budgetSel.value = clean;
    if (manageSel) manageSel.value = clean;
    await CPL.db.saveSetting('accountSort', clean);
    CPL.db.rebuildIndexes();
    renderManageAccounts();
    renderFilterDropdowns();
    renderAll();
    const label = clean === 'alpha' ? 'A–Z' : clean === 'amount' ? 'Amount ↓' : 'Manual';
    showToast(`Accounts sorted: ${label}`);
  }

  let confirmingRemoveAccountId = null;
  let removeAccountTimer = null;

  function resetAccountRemoveConfirm() {
    clearTimeout(removeAccountTimer);
    removeAccountTimer = null;
    if (confirmingRemoveAccountId !== null) {
      confirmingRemoveAccountId = null;
      if ($('manageDialog')?.open) renderManageAccounts();
    }
  }

  function renderManageAccounts() {
    const sortMode = CPL.db.getAccountSortMode();
    const sortSel = $('accountSortSelect');
    if (sortSel) sortSel.value = sortMode;
    const ordered = CPL.db.getOrderedAccounts();
    const showManualReorder = sortMode === 'manual' && ordered.length > 1;
    $('accountsList').innerHTML = ordered
      .map((acc, index) => {
        const isConfirming = confirmingRemoveAccountId === acc.id;
        const color = CPL.db.getAccountColor(acc.id);
        const shortName = CPL.db.getAccountShortName(acc.id);
        const tintAttr = accountTintStyleAttr(color);
        const reorderHtml = showManualReorder
          ? `<div class="account-reorder-btns">
              <button type="button" class="account-reorder-btn" data-action="move-account-up" title="Move up" aria-label="Move ${escapeHtml(acc.name)} up"${index === 0 ? ' disabled' : ''}>↑</button>
              <button type="button" class="account-reorder-btn" data-action="move-account-down" title="Move down" aria-label="Move ${escapeHtml(acc.name)} down"${index === ordered.length - 1 ? ' disabled' : ''}>↓</button>
            </div>`
          : '';
        return `
          <div class="manage-item account-manage-item" data-id="${escapeHtml(acc.id)}">
            <div class="account-manage-top">
              <div class="account-manage-left">
                ${reorderHtml}
                <span class="manage-account-pill"${tintAttr}>${escapeHtml(acc.name)}</span>
              </div>
              <div class="manage-item-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-action="rename-account">Rename</button>
                <button type="button" class="btn ${isConfirming ? 'btn-danger-solid' : 'btn-ghost'} btn-sm" data-action="remove-account">${isConfirming ? 'Confirm remove?' : 'Remove'}</button>
              </div>
            </div>
            <div class="account-manage-bottom">
              <label class="account-short-control">
                <span>Short</span>
                <input type="text" class="account-short-input" data-acc-short maxlength="16" value="${escapeHtml(shortName)}" placeholder="e.g. CHK" autocomplete="off" aria-label="${escapeHtml(acc.name)} short form" />
              </label>
              <div class="account-color-group">
                <button type="button" class="btn btn-ghost btn-xs" data-action="clear-account-color" title="Clear account color"${color ? '' : ' hidden'}>Clear</button>
                <div class="account-color-control">
                  <input type="color" class="${color ? '' : 'is-unset'}" data-acc-color value="${color || '#2563eb'}" title="Pick account color" aria-label="${escapeHtml(acc.name)} color picker" />
                  <input type="text" class="vendor-hex-input account-hex-input mono" data-acc-hex value="${escapeHtml(color)}" maxlength="7" spellcheck="false" autocomplete="off" placeholder="None" aria-label="${escapeHtml(acc.name)} hex color" />
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  const pendingAccountColorIds = new Set();

  async function flushAccountColorWrites() {
    persistAccountColorDebounced.cancel();
    if (!pendingAccountColorIds.size) return true;
    const dirty = [];
    for (const id of pendingAccountColorIds) {
      const acc = CPL.idx.accountsById.get(id);
      if (acc) dirty.push(acc);
    }
    pendingAccountColorIds.clear();
    if (!dirty.length) return true;
    CPL.db.rebuildIndexes();
    const saved = await CPL.db.putMany('accounts', dirty);
    renderFilterAccountPills();
    renderAll();
    return saved;
  }

  const persistAccountColorDebounced = debounce(() => {
    flushAccountColorWrites();
  }, 180);

  function handleAccountShortUpdate(inputEl, { immediate = false } = {}) {
    const row = inputEl.closest('.account-manage-item');
    const accId = row?.dataset?.id;
    const acc = CPL.idx.accountsById.get(accId);
    if (!acc) return;
    const clean = String(inputEl.value || '').trim().slice(0, 16);
    if (immediate) inputEl.value = clean;
    if ((acc.shortName || '') === clean) return;
    acc.shortName = clean;
    pendingAccountColorIds.add(acc.id);
    if (immediate) flushAccountColorWrites();
    else persistAccountColorDebounced();
  }

  function applyAccountColor(row, hexColor, { immediate = false } = {}) {
    const accId = row?.dataset?.id;
    const acc = CPL.idx.accountsById.get(accId);
    if (!acc) return;
    const clean = normalizeHexInput(hexColor, { allowShort: true }) || '';
    acc.color = clean;

    const pill = row.querySelector('.manage-account-pill');
    if (pill && pill.style) {
      const tint = getAccountTint(clean);
      pill.style.backgroundColor = tint ? tint.bg : '';
      pill.style.borderColor = tint ? tint.border : '';
      pill.style.color = tint ? tint.text : '';
    }
    const picker = row.querySelector('input[type="color"][data-acc-color]');
    if (picker) {
      if (clean) picker.value = clean;
      picker.classList.toggle('is-unset', !clean);
    }
    const clearBtn = row.querySelector('button[data-action="clear-account-color"]');
    if (clearBtn) clearBtn.hidden = !clean;

    pendingAccountColorIds.add(acc.id);
    if (immediate) flushAccountColorWrites();
    else persistAccountColorDebounced();
  }

  function handleAccountColorUpdate(inputEl, { immediate = false } = {}) {
    const row = inputEl.closest('.account-manage-item');
    if (!row) return;
    const hex = normalizeHexInput(inputEl.value, { allowShort: true }) || '';
    const hexEl = row.querySelector('input[data-acc-hex]');
    if (hexEl) {
      hexEl.value = hex;
      hexEl.classList.remove('is-invalid');
    }
    applyAccountColor(row, hex, { immediate });
  }

  function handleAccountHexUpdate(hexEl, { commit = false } = {}) {
    const row = hexEl.closest('.account-manage-item');
    if (!row) return;
    const raw = String(hexEl.value || '').trim();

    if (!commit) {
      if (raw === '') {
        hexEl.classList.remove('is-invalid');
        applyAccountColor(row, '', { immediate: false });
        return;
      }
      const hasInvalidChars = !/^#?[0-9a-f]{0,6}$/i.test(raw);
      hexEl.classList.toggle('is-invalid', hasInvalidChars);
      const parsed6 = normalizeHexInput(raw, { allowShort: false });
      if (!parsed6) return;
      hexEl.classList.remove('is-invalid');
      applyAccountColor(row, parsed6, { immediate: false });
      return;
    }

    if (raw === '') {
      hexEl.value = '';
      hexEl.classList.remove('is-invalid');
      applyAccountColor(row, '', { immediate: true });
      return;
    }
    const parsed = normalizeHexInput(raw, { allowShort: true });
    if (parsed) {
      hexEl.value = parsed;
      hexEl.classList.remove('is-invalid');
      applyAccountColor(row, parsed, { immediate: true });
    } else {
      const current = CPL.db.getAccountColor(row.dataset.id);
      hexEl.value = current;
      hexEl.classList.remove('is-invalid');
      showToast('Enter a valid hex color (e.g. #2563eb)');
    }
  }

  async function handleAccountsListClick(e) {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const row = btn.closest('.manage-item');
    const accId = row?.dataset.id;
    const { state, idx, db } = CPL;
    const acc = idx.accountsById.get(accId);
    if (!acc) return;

    if (btn.dataset.action === 'move-account-up' || btn.dataset.action === 'move-account-down') {
      if (db.getAccountSortMode() !== 'manual') return;
      resetAccountRemoveConfirm();
      const list = state.accounts;
      const idxPos = list.findIndex((a) => a.id === accId);
      const targetPos = btn.dataset.action === 'move-account-up' ? idxPos - 1 : idxPos + 1;
      if (idxPos < 0 || targetPos < 0 || targetPos >= list.length) return;
      list.forEach((a, i) => {
        a.sortOrder = i;
      });
      list[idxPos].sortOrder = targetPos;
      list[targetPos].sortOrder = idxPos;
      db.rebuildIndexes();
      await db.putMany('accounts', list);
      renderManageAccounts();
      renderFilterDropdowns();
      renderAll();
      return;
    }

    if (btn.dataset.action === 'clear-account-color') {
      const hexEl = row.querySelector('input[data-acc-hex]');
      if (hexEl) {
        hexEl.value = '';
        hexEl.classList.remove('is-invalid');
      }
      applyAccountColor(row, '', { immediate: true });
      showToast(`Cleared color for "${acc.name}"`);
      return;
    }

    if (btn.dataset.action === 'remove-account') {
      if (state.accounts.length <= 1) {
        showToast('Keep at least one bank account');
        return;
      }
      if (confirmingRemoveAccountId !== accId) {
        confirmingRemoveAccountId = accId;
        clearTimeout(removeAccountTimer);
        removeAccountTimer = setTimeout(resetAccountRemoveConfirm, 6000);

        const fallbackAcc = state.accounts.find((a) => a.id !== accId);
        const linkedBudgets = state.budgets.filter((b) => b.accountId === accId).length;
        const linkedTxs = state.transactions.filter((t) => t.accountId === accId || t.coveredByAccountId === accId).length;
        const impact = [];
        if (linkedBudgets) impact.push(`${linkedBudgets} budget${linkedBudgets === 1 ? '' : 's'} → ${fallbackAcc?.name || 'default'}`);
        if (linkedTxs) impact.push(`${linkedTxs} txn${linkedTxs === 1 ? '' : 's'} unassigned`);
        const suffix = impact.length ? ` (${impact.join(', ')})` : '';

        renderManageAccounts();
        showToast(`Tap again to remove "${acc.name}"${suffix}`);
        return;
      }

      clearTimeout(removeAccountTimer);
      removeAccountTimer = null;
      confirmingRemoveAccountId = null;
      pendingAccountColorIds.delete(accId);

      state.accounts = state.accounts.filter((a) => a.id !== accId);
      const fallbackAccId = state.accounts[0].id;

      // Reassign budgets to the remaining default account & detach deleted account from transactions atomically
      const modifiedBudgets = [];
      for (const b of state.budgets) {
        if (b.accountId === accId) {
          b.accountId = fallbackAccId;
          modifiedBudgets.push(b);
        }
      }
      const modifiedTxs = [];
      for (const t of state.transactions) {
        let changed = false;
        if (t.accountId === accId) {
          t.accountId = '';
          changed = true;
        }
        if (t.coveredByAccountId === accId) {
          t.coveredByAccountId = '';
          changed = true;
        }
        if (changed) modifiedTxs.push(t);
      }

      db.rebuildIndexes();
      const saved = await db.runAtomic(['accounts', 'budgets', 'transactions'], (tx) => {
        tx.objectStore('accounts').delete(accId);
        for (const b of modifiedBudgets) tx.objectStore('budgets').put(b);
        for (const t of modifiedTxs) tx.objectStore('transactions').put(t);
      });

      renderManageAccounts();
      renderFilterDropdowns();
      renderAll();
      if (saved) showToast(`Removed "${acc.name}"`);
      return;
    }

    if (btn.dataset.action === 'rename-account') {
      resetAccountRemoveConfirm();
      startInlineRename(row, acc.name, {
        btnSize: 'btn-sm',
        onCancel: renderManageAccounts,
        onSave: async (newName) => {
          if (!newName) return;
          if (state.accounts.some((a) => a.id !== acc.id && a.name.toLowerCase() === newName.toLowerCase())) {
            showToast('Account already exists');
            return;
          }
          // Relational magic: ONE single record update — every linked transaction & budget updates automatically!
          acc.name = newName;
          db.rebuildIndexes();
          const saved = await db.putRecord('accounts', acc);
          renderManageAccounts();
          renderFilterDropdowns();
          renderAll();
          if (saved) showToast(`Renamed to "${newName}"`);
        }
      });
    }
  }

  function isDefaultVendorStyle(style) {
    return (
      style.border === DEFAULT_VENDOR_STYLE.border &&
      style.bg === DEFAULT_VENDOR_STYLE.bg &&
      style.text === DEFAULT_VENDOR_STYLE.text
    );
  }

  function getAllVendorsSummary() {
    const { state, db } = CPL;
    const byKey = new Map();
    const stylesMap = state.settings.vendorStyles || {};

    for (const t of state.transactions) {
      const name = String(t.vendor || '').trim();
      const key = normalizeVendorKey(name);
      if (!key) continue;
      let rec = byKey.get(key);
      if (!rec) {
        rec = { key, name, txCount: 0 };
        byKey.set(key, rec);
      }
      rec.txCount += 1;
    }

    for (const [key, entry] of Object.entries(stylesMap)) {
      if (!key || !entry) continue;
      const existing = byKey.get(key);
      if (existing) {
        if (entry.name) existing.name = entry.name;
      } else {
        byKey.set(key, { key, name: entry.name || key, txCount: 0 });
      }
    }

    return Array.from(byKey.values())
      .map((item) => {
        const style = db.getVendorStyle(item.name);
        return {
          ...item,
          style,
          isCustom: !isDefaultVendorStyle(style)
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function renderManageVendors() {
    const listEl = $('vendorsList');
    if (!listEl) return;
    const all = getAllVendorsSummary();
    const q = ($('vendorSearchInput')?.value || '').trim().toLowerCase();
    const items = q ? all.filter((v) => v.name.toLowerCase().includes(q)) : all;

    if (!items.length) {
      listEl.innerHTML = `<div class="vendor-empty-msg">${
        all.length
          ? 'No matching vendors.'
          : 'No vendors yet. Add a vendor above or save a transaction with a vendor name.'
      }</div>`;
      return;
    }

    listEl.innerHTML = items
      .map((v) => {
        const initial = getVendorInitial(v.name);
        const countLabel = v.txCount > 0
          ? `${v.txCount} transaction${v.txCount === 1 ? '' : 's'}`
          : 'No transactions yet';
        const resetBtn = v.isCustom
          ? '<button type="button" class="btn btn-ghost btn-xs" data-vendor-action="reset">Reset</button>'
          : '';
        const removeBtn = v.txCount === 0
          ? '<button type="button" class="btn btn-ghost btn-xs" data-vendor-action="remove">Remove</button>'
          : '';
        return `
          <div class="vendor-item" data-vendor-key="${escapeHtml(v.key)}" data-vendor-name="${escapeHtml(v.name)}" data-tx-count="${v.txCount}">
            <div class="vendor-item-top">
              <span class="tx-avatar" aria-hidden="true" style="border-color:${v.style.border};background-color:${v.style.bg};color:${v.style.text}">${escapeHtml(initial)}</span>
              <div class="vendor-item-meta">
                <span class="vendor-item-name">${escapeHtml(v.name)}</span>
                <span class="vendor-item-count tabular">${countLabel}</span>
              </div>
              <div class="manage-item-actions">${resetBtn}${removeBtn}</div>
            </div>
            <div class="vendor-item-colors">
              <div class="vendor-color-field">
                <span class="vendor-color-label">Border</span>
                <div class="vendor-color-control">
                  <input type="color" data-color-field="border" value="${v.style.border}" aria-label="${escapeHtml(v.name)} border color picker" />
                  <input type="text" class="vendor-hex-input mono" data-hex-field="border" value="${v.style.border}" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#000000" aria-label="${escapeHtml(v.name)} border hex color" />
                </div>
              </div>
              <div class="vendor-color-field">
                <span class="vendor-color-label">Background</span>
                <div class="vendor-color-control">
                  <input type="color" data-color-field="bg" value="${v.style.bg}" aria-label="${escapeHtml(v.name)} background color picker" />
                  <input type="text" class="vendor-hex-input mono" data-hex-field="bg" value="${v.style.bg}" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#ffffff" aria-label="${escapeHtml(v.name)} background hex color" />
                </div>
              </div>
              <div class="vendor-color-field">
                <span class="vendor-color-label">Letter</span>
                <div class="vendor-color-control">
                  <input type="color" data-color-field="text" value="${v.style.text}" aria-label="${escapeHtml(v.name)} letter color picker" />
                  <input type="text" class="vendor-hex-input mono" data-hex-field="text" value="${v.style.text}" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#000000" aria-label="${escapeHtml(v.name)} letter hex color" />
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  const persistVendorStylesDebounced = debounce(() => {
    persistVendorStyles();
  }, 180);

  async function persistVendorStyles() {
    persistVendorStylesDebounced.cancel();
    const saved = await CPL.db.saveSetting('vendorStyles', CPL.state.settings.vendorStyles);
    renderVendorDatalist();
    if (CPL.state.activeView === 'transactions') renderTransactions();
    else if (CPL.state.activeView === 'data') renderRawSectionByKey('settings');
    return saved;
  }

  function applyVendorFieldColor(row, field, hexValue, { immediate = false } = {}) {
    const key = row.dataset.vendorKey;
    const displayName = row.dataset.vendorName || key;
    const txCount = Number(row.dataset.txCount) || 0;
    if (!key) return;

    const currentStyles = { ...(CPL.state.settings.vendorStyles || {}) };
    const existing = currentStyles[key] || {
      name: displayName,
      ...DEFAULT_VENDOR_STYLE
    };
    const nextEntry = {
      name: existing.name || displayName,
      border: sanitizeHexColor(existing.border, DEFAULT_VENDOR_STYLE.border),
      bg: sanitizeHexColor(existing.bg, DEFAULT_VENDOR_STYLE.bg),
      text: sanitizeHexColor(existing.text, DEFAULT_VENDOR_STYLE.text)
    };
    nextEntry[field] = sanitizeHexColor(hexValue, DEFAULT_VENDOR_STYLE[field]);

    // If a transaction-backed vendor is changed back to defaults, keep the map tidy
    if (txCount > 0 && isDefaultVendorStyle(nextEntry)) {
      delete currentStyles[key];
    } else {
      currentStyles[key] = nextEntry;
    }
    CPL.state.settings.vendorStyles = currentStyles;

    // Update the live preview circle in place so dragging or typing never loses focus
    const avatar = row.querySelector('.tx-avatar');
    if (avatar) {
      avatar.style.borderColor = nextEntry.border;
      avatar.style.backgroundColor = nextEntry.bg;
      avatar.style.color = nextEntry.text;
    }

    if (immediate) {
      persistVendorStyles();
      const actions = row.querySelector('.manage-item-actions');
      if (actions) {
        const resetBtn = !isDefaultVendorStyle(nextEntry)
          ? '<button type="button" class="btn btn-ghost btn-xs" data-vendor-action="reset">Reset</button>'
          : '';
        const removeBtn = txCount === 0
          ? '<button type="button" class="btn btn-ghost btn-xs" data-vendor-action="remove">Remove</button>'
          : '';
        actions.innerHTML = resetBtn + removeBtn;
      }
    } else {
      persistVendorStylesDebounced();
    }
  }

  function handleVendorColorUpdate(inputEl, { immediate = false } = {}) {
    const field = inputEl.dataset.colorField;
    if (!['border', 'bg', 'text'].includes(field)) return;
    const row = inputEl.closest('.vendor-item');
    if (!row) return;
    const hex = sanitizeHexColor(inputEl.value, DEFAULT_VENDOR_STYLE[field]);
    const hexEl = row.querySelector(`input[data-hex-field="${field}"]`);
    if (hexEl) {
      hexEl.value = hex;
      hexEl.classList.remove('is-invalid');
    }
    applyVendorFieldColor(row, field, hex, { immediate });
  }

  function handleVendorHexUpdate(hexEl, { commit = false } = {}) {
    const field = hexEl.dataset.hexField;
    if (!['border', 'bg', 'text'].includes(field)) return;
    const row = hexEl.closest('.vendor-item');
    if (!row) return;

    const raw = String(hexEl.value || '').trim();
    if (!commit) {
      const hasInvalidChars = raw !== '' && !/^#?[0-9a-f]{0,6}$/i.test(raw);
      hexEl.classList.toggle('is-invalid', hasInvalidChars);
      const parsed6 = normalizeHexInput(raw, { allowShort: false });
      if (!parsed6) return;
      hexEl.classList.remove('is-invalid');
      const colorEl = row.querySelector(`input[type="color"][data-color-field="${field}"]`);
      if (colorEl) colorEl.value = parsed6;
      applyVendorFieldColor(row, field, parsed6, { immediate: false });
      return;
    }

    const parsed = normalizeHexInput(raw, { allowShort: true });
    if (parsed) {
      hexEl.value = parsed;
      hexEl.classList.remove('is-invalid');
      const colorEl = row.querySelector(`input[type="color"][data-color-field="${field}"]`);
      if (colorEl) colorEl.value = parsed;
      applyVendorFieldColor(row, field, parsed, { immediate: true });
    } else {
      const current = CPL.db.getVendorStyle(row.dataset.vendorName || row.dataset.vendorKey)[field];
      hexEl.value = current;
      hexEl.classList.remove('is-invalid');
      if (raw) showToast('Enter a valid hex color (e.g. #15803d)');
    }
  }

  async function handleVendorsListClick(e) {
    const btn = e.target.closest('button[data-vendor-action]');
    if (!btn) return;
    const row = btn.closest('.vendor-item');
    if (!row) return;
    const key = row.dataset.vendorKey;
    const displayName = row.dataset.vendorName || key;
    const txCount = Number(row.dataset.txCount) || 0;
    const action = btn.dataset.vendorAction;
    if (!key) return;

    const nextStyles = { ...(CPL.state.settings.vendorStyles || {}) };
    if (action === 'reset') {
      if (txCount > 0) {
        delete nextStyles[key];
      } else {
        nextStyles[key] = { name: displayName, ...DEFAULT_VENDOR_STYLE };
      }
      CPL.state.settings.vendorStyles = nextStyles;
      renderManageVendors();
      const saved = await persistVendorStyles();
      if (saved) showToast(`Reset colors for "${displayName}"`);
    } else if (action === 'remove') {
      delete nextStyles[key];
      CPL.state.settings.vendorStyles = nextStyles;
      renderManageVendors();
      const saved = await persistVendorStyles();
      if (saved) showToast(`Removed "${displayName}"`);
    }
  }

  function renderCurrencyUI() {
    const cur = CPL.state.settings.currency || '$';
    $('customCurrencyInput').value = cur;
    document.querySelectorAll('#currencyPresets .chip-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.currency === cur);
    });
  }

  async function updateSetting(key, value, toastMsg = null) {
    CPL.state.settings[key] = value;
    const saved = await CPL.db.saveSetting(key, value);
    if (key === 'currency') renderCurrencyUI();
    renderAll();
    if (saved && toastMsg) showToast(toastMsg);
  }

  function openResetBox() {
    const { state } = CPL;
    $('resetWarningSummary').textContent =
      `This will permanently delete ${state.transactions.length} transaction${state.transactions.length === 1 ? '' : 's'}, ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}, ${state.budgets.length} budget${state.budgets.length === 1 ? '' : 's'}, and ${state.months.length} month${state.months.length === 1 ? '' : 's'} of budget history on this device.`;
    $('resetConfirmInput').value = '';
    $('confirmResetBtn').disabled = true;
    $('resetConfirmBox').hidden = false;
    $('resetConfirmInput').focus();
  }

  function closeResetBox() {
    $('resetConfirmBox').hidden = true;
    $('resetConfirmInput').value = '';
    $('confirmResetBtn').disabled = true;
  }

  async function handleResetAllData() {
    if ($('resetConfirmInput').value.trim().toUpperCase() !== 'RESET') return;
    const { state, db } = CPL;
    persistAccountColorDebounced.cancel();
    pendingAccountColorIds.clear();
    db.seedDefaults();
    state.budgetMonth = currentMonthISO();
    state.budgetHideZero = false;
    state.budgetOnlyHighlighted = false;
    state.budgetCollapsedCatIds.clear();
    state.budgetCollapsedSubBudgetIds.clear();
    state.rawExpanded.clear();
    state.viewScrollY = {};
    state.pendingImport = null;
    CPL.csv.resetImportDupUI();
    $('importModeBox').hidden = true;
    closeResetBox();
    CPL.budget.resetRolloverConfirm();
    enterSelectionMode(false, { render: false });

    const saved = await db.replaceAll();
    clearFilters();
    renderManageAccounts();
    renderManageVendors();
    renderCurrencyUI();
    renderFilterDropdowns();
    renderAbout();
    closeDialog($('manageDialog'), { restoreScroll: false });
    switchView('welcome', { resetScroll: true });
    if (saved) showToast('All data reset to defaults');
  }

  function clearFilters() {
    CPL.state.filters = {
      query: '', accountIds: [], includeCovered: true, categoryIds: [], subcategoryIds: [], budgetIds: [], subBudgetIds: [],
      type: '', highlight: '', dateFrom: '', dateTo: ''
    };
    CPL.state.txVisibleLimit = PAGE_SIZE;
    $('searchInput').value = '';
    $('filterBudgetItemSearch').value = '';
    $('filterType').value = '';
    $('filterHighlight').value = '';
    $('filterDateFrom').value = '';
    $('filterDateTo').value = '';
    closeFilterBudgetCombo();
    renderFilterDropdowns();
    renderAll();
  }

  function afterBulkDataChange() {
    CPL.state.txVisibleLimit = PAGE_SIZE;
    CPL.state.rawExpanded.clear();
    CPL.state.viewScrollY = {};
    enterSelectionMode(false, { render: false });
    renderManageAccounts();
    renderManageVendors();
    renderCurrencyUI();
    renderFilterDropdowns();
    renderAll();
  }

  // -------------------------------------------------------------------------
  // 7. Sectioned Event Wiring (Clean, Readable, Event-Delegated)
  // -------------------------------------------------------------------------
  function bindNavigationEvents() {
    $('headerAddBtn').addEventListener('click', () => openTxModal());
    $('fabAddBtn').addEventListener('click', () => openTxModal());
    $('openManageBtn').addEventListener('click', () => openManageModal('accounts'));

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    $('welcomeGoBudgetsBtn').addEventListener('click', () => switchView('budgets'));
    $('welcomeGoDataBtn').addEventListener('click', () => switchView('data'));
    $('dataExportCsvBtn').addEventListener('click', () =>
      CPL.csv.exportTransactionsCSV(getSortedTransactions())
    );
    $('dataExportJsonBtn').addEventListener('click', CPL.csv.exportJSON);

    $('viewData').addEventListener('click', async (e) => {
      const wrapBtn = e.target.closest('#rawWrapControl .seg-btn[data-raw-wrap]');
      if (wrapBtn) {
        const nextWrap = wrapBtn.dataset.rawWrap === 'true';
        CPL.state.settings.rawWrap = nextWrap;
        syncRawWrapUI();
        renderRawSectionByKey('settings');
        await CPL.db.saveSetting('rawWrap', nextWrap);
        return;
      }
      const toggleBtn = e.target.closest('button[data-raw-toggle]');
      if (toggleBtn) {
        const sec = toggleBtn.dataset.rawToggle;
        if (CPL.state.rawExpanded.has(sec)) CPL.state.rawExpanded.delete(sec);
        else CPL.state.rawExpanded.add(sec);
        renderRawSectionByKey(sec);
      }
    });

    // Global keyboard handler: Escape closes overflow menus; '/' focuses search; 'n' adds a transaction
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const menu = $('budgetMoreMenu');
        if (menu?.open) menu.open = false;
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
      if ($('txDialog').open || $('bulkDialog').open || $('budgetDialog').open || $('manageDialog').open) return;

      if (e.key === '/' && CPL.state.activeView === 'transactions') {
        e.preventDefault();
        $('searchInput').focus();
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openTxModal();
      }
    });
  }

  function bindTransactionEvents() {
    bindDialog($('txDialog'), ['closeTxModalBtn', 'cancelTxBtn'], () => {
      closeTxBudgetCombo({ commit: false });
      closeTxDescCombo();
      resetDeleteConfirm();
    });
    bindDialog($('bulkDialog'), ['closeBulkModalBtn', 'cancelBulkBtn']);

    $('typeExpenseBtn').addEventListener('click', () => setFormType('expense'));
    $('typeIncomeBtn').addEventListener('click', () => setFormType('income'));
    $('txCategory').addEventListener('change', (e) => {
      closeTxBudgetCombo({ commit: false });
      closeTxDescCombo();
      populateFormSubcategorySelect(e.target.value, '', '', '');
    });
    $('txSubcategory').addEventListener('change', (e) => {
      closeTxBudgetCombo({ commit: false });
      closeTxDescCombo();
      populateFormBudgetItemSelect(e.target.value, '', '');
    });
    $('txSubBudgetItem').addEventListener('change', () => {
      closeTxDescCombo();
    });
    $('txAccount').addEventListener('change', updateTxBudgetAccountHint);

    const budgetSearch = $('txBudgetItemSearch');
    const budgetMenu = $('txBudgetItemMenu');
    const budgetCombo = $('txBudgetCombo');

    budgetSearch.addEventListener('focus', () => {
      if (!txBudgetComboOpen) {
        txBudgetComboDirty = false;
        if (budgetSearch.value && typeof budgetSearch.select === 'function') budgetSearch.select();
        openTxBudgetCombo({ useInputValue: false });
      }
    });
    budgetSearch.addEventListener('click', () => {
      if (!txBudgetComboOpen) {
        txBudgetComboDirty = false;
        openTxBudgetCombo({ useInputValue: false });
      }
    });
    budgetSearch.addEventListener('input', (e) => {
      txBudgetComboDirty = true;
      const val = e.target.value;
      if (!val.trim()) {
        $('txBudgetItem').value = '';
        populateFormSubBudgetSelect('', '');
        $('txBudgetItemClearBtn').hidden = true;
        updateTxBudgetAccountHint();
      } else {
        $('txBudgetItemClearBtn').hidden = false;
      }
      openTxBudgetCombo({ useInputValue: true });
    });
    budgetSearch.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!txBudgetComboOpen) {
          openTxBudgetCombo({ useInputValue: txBudgetComboDirty });
          return;
        }
        if (txBudgetComboItems.length) {
          txBudgetComboActiveIdx = (txBudgetComboActiveIdx + 1) % txBudgetComboItems.length;
          updateTxBudgetComboActiveUI();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!txBudgetComboOpen) {
          openTxBudgetCombo({ useInputValue: txBudgetComboDirty });
          return;
        }
        if (txBudgetComboItems.length) {
          txBudgetComboActiveIdx = txBudgetComboActiveIdx <= 0 ? txBudgetComboItems.length - 1 : txBudgetComboActiveIdx - 1;
          updateTxBudgetComboActiveUI();
        }
      } else if (e.key === 'Enter') {
        if (txBudgetComboOpen && txBudgetComboItems.length) {
          e.preventDefault();
          const chosen = txBudgetComboItems[txBudgetComboActiveIdx >= 0 ? txBudgetComboActiveIdx : 0];
          if (chosen) selectTxBudgetItem(chosen.budgetId, { subBudgetId: chosen.subBudgetId || '' });
        }
      } else if (e.key === 'Escape') {
        if (txBudgetComboOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeTxBudgetCombo({ commit: false });
        }
      } else if (e.key === 'Tab') {
        if (txBudgetComboOpen) closeTxBudgetCombo({ commit: true });
      }
    });
    budgetMenu.addEventListener('mousedown', (e) => {
      if (e.target.closest('.budget-combo-option')) e.preventDefault();
    });
    budgetMenu.addEventListener('click', (e) => {
      const opt = e.target.closest('button[data-budget-id]');
      if (!opt) return;
      selectTxBudgetItem(opt.dataset.budgetId, { subBudgetId: opt.dataset.subbudgetId || '' });
    });
    $('txBudgetItemClearBtn').addEventListener('mousedown', (e) => e.preventDefault());
    $('txBudgetItemClearBtn').addEventListener('click', () => {
      $('txBudgetItem').value = '';
      txBudgetComboDirty = false;
      closeTxDescCombo();
      populateFormSubBudgetSelect('', '');
      syncTxBudgetComboInput();
      budgetSearch.focus({ preventScroll: true });
      openTxBudgetCombo({ useInputValue: false });
    });
    $('txBudgetItemToggleBtn').addEventListener('mousedown', (e) => e.preventDefault());
    $('txBudgetItemToggleBtn').addEventListener('click', () => {
      if (txBudgetComboOpen) {
        closeTxBudgetCombo({ commit: true });
      } else {
        txBudgetComboDirty = false;
        budgetSearch.focus({ preventScroll: true });
        openTxBudgetCombo({ useInputValue: false });
      }
    });
    budgetCombo.addEventListener('focusout', (e) => {
      if (txBudgetComboOpen && e.relatedTarget && !budgetCombo.contains(e.relatedTarget)) {
        closeTxBudgetCombo({ commit: true });
      }
    });

    const descInput = $('txDescription');
    const descMenu = $('txDescMenu');
    const descCombo = $('txDescCombo');

    descInput.addEventListener('focus', () => {
      openTxDescCombo();
    });
    descInput.addEventListener('click', () => {
      if (!txDescComboOpen) openTxDescCombo();
    });
    descInput.addEventListener('input', (e) => {
      openTxDescCombo(e.target.value);
    });
    descInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        if (!txDescComboOpen) openTxDescCombo();
        if (txDescComboItems.length) {
          e.preventDefault();
          txDescComboActiveIdx = (txDescComboActiveIdx + 1) % txDescComboItems.length;
          updateTxDescComboActiveUI();
        }
      } else if (e.key === 'ArrowUp') {
        if (!txDescComboOpen) openTxDescCombo();
        if (txDescComboItems.length) {
          e.preventDefault();
          txDescComboActiveIdx = txDescComboActiveIdx <= 0 ? txDescComboItems.length - 1 : txDescComboActiveIdx - 1;
          updateTxDescComboActiveUI();
        }
      } else if (e.key === 'Enter') {
        if (txDescComboOpen && txDescComboActiveIdx >= 0 && txDescComboItems[txDescComboActiveIdx]) {
          e.preventDefault();
          descInput.value = txDescComboItems[txDescComboActiveIdx].text;
          closeTxDescCombo();
        }
      } else if (e.key === 'Escape') {
        if (txDescComboOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeTxDescCombo();
        }
      } else if (e.key === 'Tab') {
        if (txDescComboOpen) closeTxDescCombo();
      }
    });
    descMenu.addEventListener('mousedown', (e) => {
      if (e.target.closest('.budget-combo-option')) e.preventDefault();
    });
    descMenu.addEventListener('click', (e) => {
      const opt = e.target.closest('button[data-desc]');
      if (!opt) return;
      descInput.value = opt.dataset.desc;
      closeTxDescCombo();
    });
    descCombo.addEventListener('focusout', (e) => {
      if (txDescComboOpen && e.relatedTarget && !descCombo.contains(e.relatedTarget)) {
        closeTxDescCombo();
      }
    });

    $('txDialog').addEventListener('pointerdown', (e) => {
      if (txBudgetComboOpen && !budgetCombo.contains(e.target)) {
        closeTxBudgetCombo({ commit: true });
      }
      if (txDescComboOpen && !descCombo.contains(e.target)) {
        closeTxDescCombo();
      }
    });

    $('txForm').addEventListener('submit', handleSaveTx);
    $('deleteTxBtn').addEventListener('click', handleDeleteTx);

    $('txListContainer').addEventListener('click', (e) => {
      const pageBtn = e.target.closest('button[data-tx-page]');
      if (pageBtn) {
        const savedY = getPageScrollY();
        CPL.state.txVisibleLimit =
          pageBtn.dataset.txPage === 'all' ? CPL.state.transactions.length : CPL.state.txVisibleLimit + PAGE_SIZE;
        renderTransactions();
        if (savedY > 0) restoreScrollPosition(savedY);
        return;
      }
      const emptyBtn = e.target.closest('button[data-empty-action]');
      if (emptyBtn) {
        if (emptyBtn.dataset.emptyAction === 'add') openTxModal();
        else clearFilters();
        return;
      }
      const row = e.target.closest('.tx-row');
      if (!row) return;
      const id = row.dataset.id;
      if (CPL.state.selectionMode) return toggleSelectRow(id, row);
      const tx = CPL.idx.txById.get(id);
      if (tx) openTxModal(tx);
    });

    $('toggleSelectModeBtn').addEventListener('click', () => enterSelectionMode(!CPL.state.selectionMode));
    $('bulkDoneBtn').addEventListener('click', () => enterSelectionMode(false));
    $('bulkSelectAllBtn').addEventListener('click', toggleSelectAllVisible);
    $('bulkEditBtn').addEventListener('click', openBulkModal);
    $('bulkDeleteBtn').addEventListener('click', handleBulkDelete);
    $('bulkCategory').addEventListener('change', (e) => populateBulkSubcategorySelect(e.target.value));
    $('bulkSubcategory').addEventListener('change', (e) => populateBulkBudgetItemSelect($('bulkCategory').value, e.target.value));
    $('bulkBudgetItem').addEventListener('change', (e) => populateBulkSubBudgetSelect($('bulkCategory').value, $('bulkSubcategory').value, e.target.value));
    $('bulkEditForm').addEventListener('submit', handleBulkEditSubmit);

    const debouncedSearch = debounce(() => {
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    }, 90);
    $('searchInput').addEventListener('input', (e) => {
      CPL.state.filters.query = e.target.value;
      debouncedSearch();
    });

    $('activeFilterChips').addEventListener('click', (e) => {
      const chip = e.target.closest('button[data-clear-filter]');
      if (!chip) return;
      const key = chip.dataset.clearFilter;
      if (key === 'all') {
        clearFilters();
        return;
      }
      const f = CPL.state.filters;
      if (key === 'accountId') {
        const targetId = chip.dataset.accountId || chip.dataset.filterId || '';
        f.accountIds = targetId
          ? (f.accountIds || []).filter((id) => id !== targetId)
          : [];
        renderFilterAccountPills();
      } else if (key === 'includeCovered') {
        f.includeCovered = true;
        $('filterIncludeCovered').checked = true;
      } else if (key === 'categoryId') {
        const targetId = chip.dataset.filterId || '';
        f.categoryIds = targetId
          ? (f.categoryIds || []).filter((id) => id !== targetId)
          : [];
        renderFilterCategoryPills();
        renderFilterSubcategoryPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      } else if (key === 'subcategoryId') {
        const targetId = chip.dataset.filterId || '';
        f.subcategoryIds = targetId
          ? (f.subcategoryIds || []).filter((id) => id !== targetId)
          : [];
        renderFilterSubcategoryPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      } else if (key === 'budgetId') {
        const targetId = chip.dataset.filterId || '';
        f.budgetIds = targetId
          ? (f.budgetIds || []).filter((id) => id !== targetId)
          : [];
        renderFilterBudgetSelectedPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      } else if (key === 'subBudgetId') {
        const targetId = chip.dataset.filterId || '';
        f.subBudgetIds = targetId
          ? (f.subBudgetIds || []).filter((id) => id !== targetId)
          : [];
        renderFilterBudgetSelectedPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      } else {
        f[key] = '';
        const elMap = {
          type: 'filterType',
          highlight: 'filterHighlight',
          dateFrom: 'filterDateFrom',
          dateTo: 'filterDateTo'
        };
        if (elMap[key]) $(elMap[key]).value = '';
      }
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderTransactions();
    });

    $('toggleFiltersBtn').addEventListener('click', () => {
      const panel = $('filtersPanel');
      panel.hidden = !panel.hidden;
      $('toggleFiltersBtn').setAttribute('aria-expanded', String(!panel.hidden));
      if (panel.hidden) closeFilterBudgetCombo();
    });

    $('filterAccountPills').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter-account-id]');
      if (!btn) return;
      const accId = btn.dataset.filterAccountId || '';
      const curr = Array.isArray(CPL.state.filters.accountIds) ? CPL.state.filters.accountIds : [];
      if (!accId) {
        CPL.state.filters.accountIds = [];
      } else if (curr.includes(accId)) {
        CPL.state.filters.accountIds = curr.filter((id) => id !== accId);
      } else {
        CPL.state.filters.accountIds = [...curr, accId];
      }
      renderFilterAccountPills();
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    });
    $('filterIncludeCovered').addEventListener('change', (e) => {
      CPL.state.filters.includeCovered = Boolean(e.target.checked);
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    });

    $('filterCategoryPills').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter-category-id]');
      if (!btn) return;
      const catId = btn.dataset.filterCategoryId || '';
      const curr = Array.isArray(CPL.state.filters.categoryIds) ? CPL.state.filters.categoryIds : [];
      if (!catId) {
        CPL.state.filters.categoryIds = [];
      } else if (curr.includes(catId)) {
        CPL.state.filters.categoryIds = curr.filter((id) => id !== catId);
      } else {
        CPL.state.filters.categoryIds = [...curr, catId];
      }
      renderFilterCategoryPills();
      renderFilterSubcategoryPills();
      if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    });

    $('filterSubcategoryPills').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter-subcategory-id]');
      if (!btn) return;
      const subId = btn.dataset.filterSubcategoryId || '';
      const curr = Array.isArray(CPL.state.filters.subcategoryIds) ? CPL.state.filters.subcategoryIds : [];
      if (!subId) {
        CPL.state.filters.subcategoryIds = [];
      } else if (curr.includes(subId)) {
        CPL.state.filters.subcategoryIds = curr.filter((id) => id !== subId);
      } else {
        CPL.state.filters.subcategoryIds = [...curr, subId];
      }
      renderFilterSubcategoryPills();
      if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    });

    $('filterBudgetSelectedPills').addEventListener('click', (e) => {
      const budBtn = e.target.closest('button[data-remove-filter-budget-id]');
      const subBudBtn = !budBtn ? e.target.closest('button[data-remove-filter-subbudget-id]') : null;
      if (budBtn) {
        const budgetId = budBtn.dataset.removeFilterBudgetId || '';
        if (!budgetId) return;
        CPL.state.filters.budgetIds = (CPL.state.filters.budgetIds || []).filter((id) => id !== budgetId);
      } else if (subBudBtn) {
        const subBudgetId = subBudBtn.dataset.removeFilterSubbudgetId || '';
        if (!subBudgetId) return;
        CPL.state.filters.subBudgetIds = (CPL.state.filters.subBudgetIds || []).filter((id) => id !== subBudgetId);
      } else {
        return;
      }
      renderFilterBudgetSelectedPills();
      if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    });

    const filterBudgetSearch = $('filterBudgetItemSearch');
    const filterBudgetMenu = $('filterBudgetItemMenu');
    const filterBudgetCombo = $('filterBudgetCombo');

    filterBudgetSearch.addEventListener('focus', () => {
      if (!filterBudgetComboOpen) openFilterBudgetCombo({ useInputValue: true });
    });
    filterBudgetSearch.addEventListener('click', () => {
      if (!filterBudgetComboOpen) openFilterBudgetCombo({ useInputValue: true });
    });
    filterBudgetSearch.addEventListener('input', () => {
      syncFilterBudgetClearBtn();
      openFilterBudgetCombo({ useInputValue: true });
    });
    filterBudgetSearch.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!filterBudgetComboOpen) {
          openFilterBudgetCombo({ useInputValue: true });
          return;
        }
        if (filterBudgetComboItems.length) {
          filterBudgetComboActiveIdx = (filterBudgetComboActiveIdx + 1) % filterBudgetComboItems.length;
          updateFilterBudgetComboActiveUI();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!filterBudgetComboOpen) {
          openFilterBudgetCombo({ useInputValue: true });
          return;
        }
        if (filterBudgetComboItems.length) {
          filterBudgetComboActiveIdx = filterBudgetComboActiveIdx <= 0 ? filterBudgetComboItems.length - 1 : filterBudgetComboActiveIdx - 1;
          updateFilterBudgetComboActiveUI();
        }
      } else if (e.key === 'Enter') {
        if (filterBudgetComboOpen && filterBudgetComboItems.length) {
          e.preventDefault();
          const chosen = filterBudgetComboItems[filterBudgetComboActiveIdx >= 0 ? filterBudgetComboActiveIdx : 0];
          if (chosen) {
            if (chosen.kind === 'subbudget') toggleFilterSubBudgetItem(chosen.subBudgetId, { keepOpen: true });
            else toggleFilterBudgetItem(chosen.budgetId, { keepOpen: true });
          }
        }
      } else if (e.key === 'Escape') {
        if (filterBudgetComboOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeFilterBudgetCombo();
        }
      } else if (e.key === 'Tab') {
        if (filterBudgetComboOpen) closeFilterBudgetCombo();
      }
    });
    filterBudgetMenu.addEventListener('mousedown', (e) => {
      if (e.target.closest('.budget-combo-option')) e.preventDefault();
    });
    filterBudgetMenu.addEventListener('click', (e) => {
      const opt = e.target.closest('button[data-budget-id]');
      if (!opt) return;
      if (opt.dataset.itemKind === 'subbudget' && opt.dataset.subbudgetId) {
        toggleFilterSubBudgetItem(opt.dataset.subbudgetId, { keepOpen: true });
      } else {
        toggleFilterBudgetItem(opt.dataset.budgetId, { keepOpen: true });
      }
    });
    $('filterBudgetItemClearBtn').addEventListener('mousedown', (e) => e.preventDefault());
    $('filterBudgetItemClearBtn').addEventListener('click', () => {
      if (filterBudgetSearch.value.trim()) {
        filterBudgetSearch.value = '';
        syncFilterBudgetClearBtn();
        filterBudgetSearch.focus({ preventScroll: true });
        openFilterBudgetCombo({ useInputValue: false });
      } else if ((CPL.state.filters.budgetIds || []).length || (CPL.state.filters.subBudgetIds || []).length) {
        CPL.state.filters.budgetIds = [];
        CPL.state.filters.subBudgetIds = [];
        renderFilterBudgetSelectedPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu('');
        CPL.state.txVisibleLimit = PAGE_SIZE;
        renderAll();
      }
    });
    $('filterBudgetItemToggleBtn').addEventListener('mousedown', (e) => e.preventDefault());
    $('filterBudgetItemToggleBtn').addEventListener('click', () => {
      if (filterBudgetComboOpen) {
        closeFilterBudgetCombo();
      } else {
        filterBudgetSearch.focus({ preventScroll: true });
        openFilterBudgetCombo({ useInputValue: true });
      }
    });
    filterBudgetCombo.addEventListener('focusout', (e) => {
      if (filterBudgetComboOpen && e.relatedTarget && !filterBudgetCombo.contains(e.relatedTarget)) {
        closeFilterBudgetCombo();
      }
    });
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('pointerdown', (e) => {
        if (filterBudgetComboOpen && !filterBudgetCombo.contains(e.target)) {
          closeFilterBudgetCombo();
        }
      });
    }

    for (const [id, key] of [
      ['filterType', 'type'],
      ['filterHighlight', 'highlight'],
      ['filterDateFrom', 'dateFrom'],
      ['filterDateTo', 'dateTo']
    ]) {
      $(id).addEventListener('change', (e) => {
        CPL.state.filters[key] = e.target.value;
        CPL.state.txVisibleLimit = PAGE_SIZE;
        renderAll();
      });
    }
    $('quickHighlightFilterBtn').addEventListener('click', () => {
      const next = CPL.state.filters.highlight === 'yes' ? '' : 'yes';
      CPL.state.filters.highlight = next;
      $('filterHighlight').value = next;
      CPL.state.txVisibleLimit = PAGE_SIZE;
      renderAll();
    });
    $('clearFiltersBtn').addEventListener('click', clearFilters);
  }

  function bindBudgetEvents() {
    const B = CPL.budget;
    bindDialog($('budgetDialog'), ['closeBudgetModalBtn', 'cancelBudgetBtn'], () => {
      B.resetBudgetDeleteConfirm();
      CPL.state.budgetEditSnapshot = null;
    });

    $('budgetPrevMonthBtn').addEventListener('click', () => {
      CPL.state.budgetMonth = shiftMonth(CPL.state.budgetMonth, -1);
      B.resetRolloverConfirm();
      B.renderBudgets();
    });
    $('budgetMonthPicker').addEventListener('change', (e) => {
      if (!isValidYearMonth(e.target.value)) return;
      CPL.state.budgetMonth = e.target.value;
      B.resetRolloverConfirm();
      B.renderBudgets();
    });
    const onFallbackMonthChange = () => {
      const ym = `${$('budgetYearSelect').value}-${$('budgetMonthSelect').value}`;
      if (!isValidYearMonth(ym)) return;
      CPL.state.budgetMonth = ym;
      B.resetRolloverConfirm();
      B.renderBudgets();
    };
    $('budgetMonthSelect').addEventListener('change', onFallbackMonthChange);
    $('budgetYearSelect').addEventListener('change', onFallbackMonthChange);
    $('budgetNextMonthBtn').addEventListener('click', () => {
      CPL.state.budgetMonth = shiftMonth(CPL.state.budgetMonth, 1);
      B.resetRolloverConfirm();
      B.renderBudgets();
    });
    $('budgetThisMonthBtn').addEventListener('click', () => {
      CPL.state.budgetMonth = currentMonthISO();
      B.resetRolloverConfirm();
      B.renderBudgets();
    });

    $('budgetRolloverBtn').addEventListener('click', B.rolloverFromPrevMonth);
    $('budgetAddCatBtn').addEventListener('click', () => B.openBudgetItemModal({ mode: 'add-cat' }));
    $('budgetExportCsvBtn').addEventListener('click', () => {
      $('budgetMoreMenu').open = false;
      CPL.csv.exportBudgetsCSV();
    });
    $('budgetImportCsvBtn').addEventListener('click', () => {
      $('budgetMoreMenu').open = false;
      $('importBudgetCsvInput').click();
    });
    $('budgetExportMonthCsvBtn').addEventListener('click', () => {
      $('budgetMoreMenu').open = false;
      CPL.csv.exportMonthBalancesCSV();
    });
    $('budgetImportMonthCsvBtn').addEventListener('click', () => {
      $('budgetMoreMenu').open = false;
      $('importMonthCsvInput').click();
    });
    document.addEventListener('click', (e) => {
      const menu = $('budgetMoreMenu');
      if (menu?.open && !menu.contains?.(e.target)) menu.open = false;
    });
    $('budgetViewModeControl').addEventListener('click', async (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn || !btn.dataset.budgetView) return;
      const mode = btn.dataset.budgetView;
      CPL.state.settings.budgetViewMode = mode;
      await CPL.db.saveSetting('budgetViewMode', mode);
      B.renderBudgetList();
    });
    $('toggleBudgetChartBtn').addEventListener('click', async () => {
      const next = !CPL.state.settings.budgetChartCollapsed;
      CPL.state.settings.budgetChartCollapsed = next;
      await CPL.db.saveSetting('budgetChartCollapsed', next);
      B.renderBudgetChart();
    });
    $('toggleBudgetAccountsBtn').addEventListener('click', async () => {
      const next = !CPL.state.settings.budgetAccountsCollapsed;
      CPL.state.settings.budgetAccountsCollapsed = next;
      await CPL.db.saveSetting('budgetAccountsCollapsed', next);
      B.renderBudgetAccounts();
    });
    $('budgetAccountSortSelect').addEventListener('change', (e) => setAccountSort(e.target.value));
    $('budgetHideZeroToggle').addEventListener('change', (e) => {
      CPL.state.budgetHideZero = e.target.checked;
      B.renderBudgetList();
    });
    $('budgetOnlyHighlightedToggle').addEventListener('change', (e) => {
      CPL.state.budgetOnlyHighlighted = e.target.checked;
      B.renderBudgetList();
    });
    $('budgetSortSelect').addEventListener('change', async (e) => {
      CPL.state.settings.budgetSort = e.target.value;
      await CPL.db.saveSetting('budgetSort', e.target.value);
      B.renderBudgetChart();
      B.renderBudgetList();
    });

    $('budgetCollapseAllBtn').addEventListener('click', () => {
      const ids = B.getVisibleBudgetGroupIds();
      const allCollapsed = ids.length > 0 && ids.every((id) => CPL.state.budgetCollapsedCatIds.has(id));
      if (allCollapsed) {
        ids.forEach((id) => CPL.state.budgetCollapsedCatIds.delete(id));
      } else {
        ids.forEach((id) => CPL.state.budgetCollapsedCatIds.add(id));
      }
      B.renderBudgetList();
    });

    $('budgetChartModeControl').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn || !btn.dataset.chartMode) return;
      CPL.state.budgetChartMode = btn.dataset.chartMode;
      B.renderBudgetChart();
    });

    const saveIncomeDebounced = debounce((ym, rawVal) => {
      B.setMonthlyIncome(ym, rawVal);
    }, 160);
    $('budgetMonthlyIncomeInput').addEventListener('input', (e) => {
      saveIncomeDebounced(CPL.state.budgetMonth || currentMonthISO(), e.target.value);
    });
    $('budgetMonthlyIncomeInput').addEventListener('blur', async (e) => {
      saveIncomeDebounced.cancel();
      const { cents } = await B.setMonthlyIncome(CPL.state.budgetMonth || currentMonthISO(), e.target.value);
      e.target.value = cents ? centsToFixed(cents) : '';
    });
    $('budgetUseActualBtn').addEventListener('click', async () => {
      saveIncomeDebounced.cancel();
      const ym = CPL.state.budgetMonth || currentMonthISO();
      const snap = B.computeBudgetSnapshot(ym);
      const { cents, saved } = await B.setMonthlyIncome(ym, snap.actualIncomeCents / 100);
      $('budgetMonthlyIncomeInput').value = centsToFixed(cents);
      if (saved) showToast(`Monthly income set to ${formatMoneyCents(cents)}`);
    });

    $('budgetListContainer').addEventListener('click', (e) => {
      const el = e.target.closest('[data-budget-action]');
      if (!el) return;
      const action = el.dataset.budgetAction;
      const { catId = '', subId = '', budgetId = '', subbudgetId = '' } = el.dataset;
      if (action === 'toggle-cat') {
        if (CPL.state.budgetCollapsedCatIds.has(catId)) CPL.state.budgetCollapsedCatIds.delete(catId);
        else CPL.state.budgetCollapsedCatIds.add(catId);
        B.renderBudgetList();
      } else if (action === 'toggle-subbudgets') {
        if (CPL.state.budgetCollapsedSubBudgetIds.has(budgetId)) CPL.state.budgetCollapsedSubBudgetIds.delete(budgetId);
        else CPL.state.budgetCollapsedSubBudgetIds.add(budgetId);
        B.renderBudgetList();
      } else {
        B.openBudgetItemModal({ mode: action, catId, subId, budgetId, subBudgetId: subbudgetId });
      }
    });

    $('budgetAllocType').addEventListener('change', () => B.updateBudgetAllocPreview('alloc'));
    $('budgetAllocPeriod').addEventListener('change', () => B.updateBudgetAllocPreview('alloc'));
    $('budgetAllocValue').addEventListener('input', () => B.updateBudgetAllocPreview('alloc'));
    $('budgetPrevBalance').addEventListener('input', () => B.updateBudgetAllocPreview('prev'));
    $('budgetStartBalance').addEventListener('input', () => B.updateBudgetAllocPreview('start'));
    $('budgetGoalDate').addEventListener('change', () => B.updateBudgetAllocPreview('goal'));
    $('budgetGoalAmount').addEventListener('input', () => B.updateBudgetAllocPreview('goal'));
    $('budgetGoalSpend').addEventListener('input', () => B.updateBudgetAllocPreview('goal'));
    $('budgetClearGoalBtn').addEventListener('click', () => {
      $('budgetGoalDate').value = '';
      $('budgetGoalAmount').value = '';
      $('budgetGoalSpend').value = '';
      B.updateBudgetAllocPreview('goal');
    });
    $('subBudgetGoalDate').addEventListener('change', () => B.updateSubBudgetPreview());
    $('subBudgetClearGoalBtn').addEventListener('click', () => {
      $('subBudgetGoalDate').value = '';
      B.updateSubBudgetPreview();
    });
    $('budgetAddSubBudgetBtn').addEventListener('click', () => {
      const ctx = CPL.state.budgetEdit;
      if (!ctx || !ctx.budgetId) return;
      B.openBudgetItemModal({ mode: 'add-subbudget', catId: ctx.catId, subId: ctx.subId, budgetId: ctx.budgetId });
    });
    $('budgetItemForm').addEventListener('submit', B.handleBudgetItemSave);
    $('deleteBudgetItemBtn').addEventListener('click', B.handleBudgetItemDelete);
    $('budgetViewTxBtn').addEventListener('click', B.jumpToBucketTransactions);
  }

  function bindManageEvents() {
    bindDialog($('manageDialog'), ['closeManageModalBtn', 'doneManageBtn'], () => {
      flushAccountColorWrites();
      closeResetBox();
      resetAccountRemoveConfirm();
    });

    $('quickShowNotesToggle').addEventListener('change', (e) => updateSetting('showNotes', e.target.checked));
    $('settingsShowNotesToggle').addEventListener('change', (e) => updateSetting('showNotes', e.target.checked));
    $('quickFullCatToggle').addEventListener('change', (e) => updateSetting('txShowFullCategory', e.target.checked));
    $('settingsFullCatToggle').addEventListener('change', (e) => updateSetting('txShowFullCategory', e.target.checked));
    const onShortAccountToggle = (e) => {
      updateSetting(
        'useShortAccountNames',
        e.target.checked,
        e.target.checked ? 'Showing short account names on pills' : 'Showing full account names on pills'
      );
    };
    $('accountsUseShortToggle').addEventListener('change', onShortAccountToggle);
    $('settingsUseShortAccountsToggle').addEventListener('change', onShortAccountToggle);
    $('settingsSearchAmountsToggle').addEventListener('change', (e) => {
      updateSetting('searchAmounts', e.target.checked, e.target.checked ? 'Search includes amounts' : 'Search excludes amounts');
    });
    $('densityControl').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      const d = btn.dataset.density;
      updateSetting('density', d, `Spacing: ${d.charAt(0).toUpperCase() + d.slice(1)}`);
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchManageTab(btn.dataset.tab));
    });

    $('addAccountForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = $('newAccountInput').value.trim();
      const shortVal = $('newAccountShortInput').value.trim().slice(0, 16);
      if (!val) return;
      if (CPL.state.accounts.some((a) => a.name.toLowerCase() === val.toLowerCase())) {
        showToast('Account already exists');
        return;
      }
      const nextOrder = CPL.state.accounts.reduce((m, a) => Math.max(m, Number(a.sortOrder) || 0), -1) + 1;
      const rec = { id: generateId('acc'), name: val, shortName: shortVal, color: '', sortOrder: nextOrder };
      CPL.state.accounts.push(rec);
      CPL.db.rebuildIndexes();
      const saved = await CPL.db.putRecord('accounts', rec);
      $('newAccountInput').value = '';
      $('newAccountShortInput').value = '';
      renderManageAccounts();
      renderFilterDropdowns();
      renderAll();
      if (saved) showToast(`Added "${val}"`);
    });
    $('accountSortSelect').addEventListener('change', (e) => setAccountSort(e.target.value));
    $('accountsList').addEventListener('input', (e) => {
      const shortInp = e.target.closest('input[data-acc-short]');
      if (shortInp) {
        handleAccountShortUpdate(shortInp, { immediate: false });
        return;
      }
      const colorInp = e.target.closest('input[type="color"][data-acc-color]');
      if (colorInp) {
        handleAccountColorUpdate(colorInp, { immediate: false });
        return;
      }
      const hexInp = e.target.closest('input[data-acc-hex]');
      if (hexInp) handleAccountHexUpdate(hexInp, { commit: false });
    });
    $('accountsList').addEventListener('change', (e) => {
      const shortInp = e.target.closest('input[data-acc-short]');
      if (shortInp) {
        handleAccountShortUpdate(shortInp, { immediate: true });
        return;
      }
      const colorInp = e.target.closest('input[type="color"][data-acc-color]');
      if (colorInp) {
        handleAccountColorUpdate(colorInp, { immediate: true });
        return;
      }
      const hexInp = e.target.closest('input[data-acc-hex]');
      if (hexInp) handleAccountHexUpdate(hexInp, { commit: true });
    });
    $('accountsList').addEventListener('focusout', (e) => {
      const hexInp = e.target.closest('input[data-acc-hex]');
      if (hexInp && hexInp.classList.contains('is-invalid')) {
        handleAccountHexUpdate(hexInp, { commit: true });
      }
    });
    $('accountsList').addEventListener('click', handleAccountsListClick);

    $('addVendorForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = $('newVendorInput').value.trim();
      const key = normalizeVendorKey(val);
      if (!key) return;
      const existing = getAllVendorsSummary().find((v) => v.key === key);
      if (existing) {
        $('newVendorInput').value = '';
        $('vendorSearchInput').value = val;
        renderManageVendors();
        showToast(`"${existing.name}" is already in the list`);
        return;
      }
      CPL.state.settings.vendorStyles = {
        ...(CPL.state.settings.vendorStyles || {}),
        [key]: { name: val, ...DEFAULT_VENDOR_STYLE }
      };
      $('newVendorInput').value = '';
      $('vendorSearchInput').value = '';
      renderManageVendors();
      const saved = await persistVendorStyles();
      if (saved) showToast(`Added vendor "${val}"`);
    });
    $('vendorSearchInput').addEventListener('input', renderManageVendors);
    $('vendorsList').addEventListener('input', (e) => {
      const colorInp = e.target.closest('input[type="color"][data-color-field]');
      if (colorInp) {
        handleVendorColorUpdate(colorInp, { immediate: false });
        return;
      }
      const hexInp = e.target.closest('input[data-hex-field]');
      if (hexInp) handleVendorHexUpdate(hexInp, { commit: false });
    });
    $('vendorsList').addEventListener('change', (e) => {
      const colorInp = e.target.closest('input[type="color"][data-color-field]');
      if (colorInp) {
        handleVendorColorUpdate(colorInp, { immediate: true });
        return;
      }
      const hexInp = e.target.closest('input[data-hex-field]');
      if (hexInp) handleVendorHexUpdate(hexInp, { commit: true });
    });
    $('vendorsList').addEventListener('focusout', (e) => {
      const hexInp = e.target.closest('input[data-hex-field]');
      if (hexInp && hexInp.classList.contains('is-invalid')) {
        handleVendorHexUpdate(hexInp, { commit: true });
      }
    });
    $('vendorsList').addEventListener('click', handleVendorsListClick);

    $('currencyPresets').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      if (btn) updateSetting('currency', btn.dataset.currency, `Currency set to ${btn.dataset.currency}`);
    });
    $('saveCurrencyBtn').addEventListener('click', () => {
      const clean = $('customCurrencyInput').value.trim().slice(0, 5) || '$';
      updateSetting('currency', clean, `Currency set to ${clean}`);
    });

    $('exportCsvBtn').addEventListener('click', () => CPL.csv.exportTransactionsCSV(getSortedTransactions()));
    $('exportBudgetCsvBtn').addEventListener('click', () => CPL.csv.exportBudgetsCSV());
    $('exportMonthCsvBtn').addEventListener('click', () => CPL.csv.exportMonthBalancesCSV());
    $('exportJsonBtn').addEventListener('click', CPL.csv.exportJSON);
    $('chooseImportBtn').addEventListener('click', () => $('importJsonInput').click());
    $('importJsonInput').addEventListener('change', CPL.csv.handleJsonImportSelected);
    $('chooseCsvImportBtn').addEventListener('click', () => $('importCsvInput').click());
    $('importCsvInput').addEventListener('change', CPL.csv.handleCsvImportSelected);
    $('chooseBudgetCsvImportBtn').addEventListener('click', () => $('importBudgetCsvInput').click());
    $('importBudgetCsvInput').addEventListener('change', CPL.csv.handleBudgetCsvImportSelected);
    $('chooseMonthCsvImportBtn').addEventListener('click', () => $('importMonthCsvInput').click());
    $('importMonthCsvInput').addEventListener('change', CPL.csv.handleMonthCsvImportSelected);
    $('importSkipDuplicatesToggle').addEventListener('change', CPL.csv.syncCsvImportActionUI);
    $('importMergeBtn').addEventListener('click', () => CPL.csv.applyImport('merge'));
    $('importReplaceBtn').addEventListener('click', () => CPL.csv.applyImport('replace'));
    $('importCancelBtn').addEventListener('click', () => {
      CPL.state.pendingImport = null;
      CPL.csv.resetImportDupUI();
      $('importModeBox').hidden = true;
    });

    $('openResetBoxBtn').addEventListener('click', openResetBox);
    $('resetBackupFirstBtn').addEventListener('click', CPL.csv.exportJSON);
    $('resetConfirmInput').addEventListener('input', (e) => {
      $('confirmResetBtn').disabled = e.target.value.trim().toUpperCase() !== 'RESET';
    });
    $('confirmResetBtn').addEventListener('click', handleResetAllData);
    $('cancelResetBtn').addEventListener('click', closeResetBox);
  }

  // -------------------------------------------------------------------------
  // 8. Startup
  // -------------------------------------------------------------------------
  function getDefaultStartupView() {
    if (CPL.state.transactions.length > 0) return 'transactions';
    if (CPL.state.settings.budgetsCustomized) return 'budgets';
    return 'welcome';
  }

  async function init() {
    const { state, db } = CPL;
    state.budgetMonth = currentMonthISO();

    const loaded = await db.loadAll();
    if (!loaded.initialized) {
      db.seedDefaults();
      await db.replaceAll();
    } else {
      state.accounts = Array.isArray(loaded.accounts) && loaded.accounts.length ? loaded.accounts : [];
      state.categories = Array.isArray(loaded.categories) ? loaded.categories : [];
      state.subcategories = Array.isArray(loaded.subcategories) ? loaded.subcategories : [];
      state.budgets = Array.isArray(loaded.budgets) ? loaded.budgets : [];
      state.subbudgets = Array.isArray(loaded.subbudgets) ? loaded.subbudgets : [];
      state.months = Array.isArray(loaded.months) ? loaded.months : [];
      state.transactions = Array.isArray(loaded.transactions) ? loaded.transactions : [];
      const rawSettings = loaded.settings || {};
      state.settings = db.sanitizeSettings(rawSettings);
      if (rawSettings.budgetsCustomized === undefined) {
        state.settings.budgetsCustomized = db.inferBudgetsCustomized();
      }
      if (!state.accounts.length) {
        db.seedDefaults();
        await db.replaceAll();
      } else {
        db.rebuildIndexes();
      }
    }

    bindNavigationEvents();
    bindTransactionEvents();
    bindBudgetEvents();
    bindManageEvents();
    renderFilterDropdowns();
    switchView(getDefaultStartupView());

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  CPL.app = {
    getFilteredTransactions,
    getDefaultStartupView,
    setAccountSort,
    renderFilterDropdowns,
    renderManageAccounts,
    renderManageVendors,
    openTxModal,
    selectTxBudgetItem,
    getTxDescSuggestions,
    updateTxBudgetAccountHint,
    renderAll,
    switchView,
    openManageModal,
    afterBulkDataChange,
    init
  };

  init();
})();
