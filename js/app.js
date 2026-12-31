/*
  ============================================================================
  CLEAR PATH LEDGER — UI Controller, Views & Events (js/app.js)
  ============================================================================
  Loaded last via <script defer>. Coordinates:
    1. Fast search & filtering (zero per-row Intl.NumberFormat allocations)
    2. Shared searchable combobox & filter-pill helpers
    3. Active-view rendering + progressive "Show more" pagination (150/chunk)
    4. Multi-select & bulk edit (shared Budget / Sub-budget combobox)
    5. Add/Edit Transaction modal & budget-scoped description autofill
    6. Settings dialog (Accounts, Vendors, Display, Currency, Backup & Reset)
    7. Sectioned event delegation & keyboard shortcuts
    8. Startup (init)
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
    sanitizeCurrencySymbol,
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
    // Hierarchical narrowing: selecting a child (e.g. Sub-category or Budget Item) narrows its
    // selected ancestor branch instead of widening matches, while keeping unrelated selected
    // branches additive (OR across distinct branches).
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
  // 2. Shared Search / Combobox / Filter-Pill Helpers & Filter Controls
  // -------------------------------------------------------------------------
  function rankTextMatch(nameLower, q, tokens, fallbackRank = 5) {
    if (nameLower === q) return 0;
    if (nameLower.startsWith(q)) return 1;
    if (nameLower.split(/[\s\-/&]+/).some((w) => w.startsWith(q))) return 2;
    if (nameLower.includes(q)) return 3;
    if (tokens.every((tok) => nameLower.includes(tok))) return 4;
    return fallbackRank;
  }

  let budgetComboEntriesCache = { version: -1, list: [] };

  function getAllTxBudgetComboEntries() {
    const { state, db } = CPL;
    if (budgetComboEntriesCache.version === state.dataVersion) return budgetComboEntriesCache.list;
    const entries = [];
    for (const cat of state.categories) {
      for (const sub of db.getSubcategoriesForCat(cat.id)) {
        for (const bud of db.getBudgetsForSub(sub.id)) {
          const accName = bud.accountId ? db.getAccountName(bud.accountId) : '';
          const accColor = bud.accountId ? db.getAccountColor(bud.accountId) : '';
          const basePath = `${cat.name} ${sub.name} ${bud.name}`;
          entries.push({
            kind: 'budget',
            id: bud.id,
            budgetId: bud.id,
            subBudgetId: '',
            name: bud.name,
            nameLower: bud.name.toLowerCase(),
            searchText: basePath.toLowerCase(),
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
              nameLower: sb.name.toLowerCase(),
              searchText: `${basePath} ${sb.name}`.toLowerCase(),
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
    budgetComboEntriesCache = { version: state.dataVersion, list: entries };
    return entries;
  }

  function rankBudgetComboEntries(all, rawQuery, scopeBoostFn = null) {
    const q = String(rawQuery || '').trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    const ranked = [];
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      if (!tokens.every((tok) => e.searchText.includes(tok))) continue;
      const rank = rankTextMatch(e.nameLower, q, tokens, 5);
      const boost = scopeBoostFn ? (scopeBoostFn(e) ? 0 : 1) : 0;
      ranked.push({ entry: e, rank, boost, idx: i });
    }
    ranked.sort((a, b) => a.rank - b.rank || a.boost - b.boost || a.idx - b.idx);
    return ranked.map((r) => r.entry);
  }

  function syncComboActiveDescendant(inputId, menuId, activeIdx) {
    const inputEl = $(inputId);
    if (!inputEl) return;
    if (activeIdx >= 0) inputEl.setAttribute('aria-activedescendant', `${menuId}-opt-${activeIdx}`);
    else if (typeof inputEl.removeAttribute === 'function') inputEl.removeAttribute('aria-activedescendant');
    else inputEl.setAttribute('aria-activedescendant', '');
  }

  function updateComboActiveUI(menuId, activeIdx, { inputId = null, attrName = 'comboIdx', dataSel = 'button[data-combo-idx]', syncAriaSelected = false } = {}) {
    const menu = $(menuId);
    if (!menu) return;
    menu.querySelectorAll(dataSel).forEach((btn) => {
      const active = Number(btn.dataset[attrName]) === activeIdx;
      btn.classList.toggle('is-active', active);
      if (syncAriaSelected) btn.setAttribute('aria-selected', String(active));
      if (active && typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'nearest' });
    });
    if (inputId) syncComboActiveDescendant(inputId, menuId, activeIdx);
  }

  function renderBudgetComboOptionHtml(e, { flatIdx, isSelected = false, isActive = false, showCheck = false, idPrefix = '' }) {
    const isSub = e.kind === 'subbudget';
    const checkHtml = showCheck && isSelected ? '<span class="budget-combo-option-check" aria-hidden="true">✓</span>' : '';
    const subTagHtml = isSub ? '<span class="budget-combo-sub-tag">Sub</span>' : '';
    const idAttr = idPrefix ? ` id="${escapeHtml(idPrefix)}-opt-${flatIdx}"` : '';
    const accHtml = e.accountName
      ? `<span class="budget-combo-option-acc"${accountTintStyleAttr(e.accountColor)}>${escapeHtml(e.accountName)}</span>`
      : '';
    return `
      <button${idAttr}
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
    `;
  }

  function bindComboKeyboard(inputEl, {
    isOpen,
    openOnArrow,
    closeOnEsc,
    closeOnTab,
    getItems,
    getActiveIdx,
    setActiveIdx,
    updateActiveUI,
    onSelect,
    requireActiveForEnter = false
  }) {
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const wasOpen = isOpen();
        if (!wasOpen) openOnArrow();
        const items = getItems();
        if (!wasOpen && !requireActiveForEnter) {
          e.preventDefault();
          return;
        }
        if (items.length) {
          e.preventDefault();
          const cur = getActiveIdx();
          const next = e.key === 'ArrowDown'
            ? (cur + 1) % items.length
            : (cur <= 0 ? items.length - 1 : cur - 1);
          setActiveIdx(next);
          updateActiveUI();
        }
      } else if (e.key === 'Enter') {
        const items = getItems();
        if (!isOpen() || !items.length) return;
        const idxVal = getActiveIdx();
        const chosen = requireActiveForEnter
          ? (idxVal >= 0 ? items[idxVal] : null)
          : items[idxVal >= 0 ? idxVal : 0];
        if (chosen) {
          e.preventDefault();
          onSelect(chosen);
        }
      } else if (e.key === 'Escape') {
        if (isOpen()) {
          e.preventDefault();
          e.stopPropagation();
          closeOnEsc();
        }
      } else if (e.key === 'Tab') {
        if (isOpen()) closeOnTab();
      }
    });
  }

  function renderFilterPillGroup({ containerId, filterKey, validMap, items, dataAttr, getLabel, getStyleAttr = null }) {
    const { state } = CPL;
    const validIds = (state.filters[filterKey] || []).filter((id) => validMap.has(id));
    state.filters[filterKey] = validIds;
    const selectedSet = new Set(validIds);
    const container = $(containerId);
    if (!container) return;

    const allSelected = selectedSet.size === 0;
    const allBtn = `<button type="button" class="account-filter-pill${allSelected ? ' is-selected' : ''}" ${dataAttr}="" aria-pressed="${allSelected}">All</button>`;
    const btns = items
      .map((item) => {
        const active = selectedSet.has(item.id);
        const styleAttr = getStyleAttr ? getStyleAttr(item) : '';
        const checkHtml = active ? '<span class="account-filter-check" aria-hidden="true">✓</span>' : '';
        return `<button type="button" class="account-filter-pill${active ? ' is-selected' : ''}"${styleAttr} ${dataAttr}="${escapeHtml(item.id)}" aria-pressed="${active}">${checkHtml}${escapeHtml(getLabel(item))}</button>`;
      })
      .join('');
    container.innerHTML = allBtn + btns;
  }

  function toggleFilterIdList(filterKey, id) {
    const curr = Array.isArray(CPL.state.filters[filterKey]) ? CPL.state.filters[filterKey] : [];
    if (!id) CPL.state.filters[filterKey] = [];
    else if (curr.includes(id)) CPL.state.filters[filterKey] = curr.filter((x) => x !== id);
    else CPL.state.filters[filterKey] = [...curr, id];
  }

  let filterBudgetComboOpen = false;
  let filterBudgetComboItems = [];
  let filterBudgetComboActiveIdx = -1;

  function renderFilterAccountPills() {
    const { state, idx, db } = CPL;
    const incEl = $('filterIncludeCovered');
    if (incEl) incEl.checked = Boolean(state.filters.includeCovered);
    renderFilterPillGroup({
      containerId: 'filterAccountPills',
      filterKey: 'accountIds',
      validMap: idx.accountsById,
      items: db.getOrderedAccounts(),
      dataAttr: 'data-filter-account-id',
      getLabel: (a) => a.name,
      getStyleAttr: (a) => accountTintStyleAttr(db.getAccountColor(a.id))
    });
  }

  function renderFilterCategoryPills() {
    renderFilterPillGroup({
      containerId: 'filterCategoryPills',
      filterKey: 'categoryIds',
      validMap: CPL.idx.categoriesById,
      items: CPL.state.categories,
      dataAttr: 'data-filter-category-id',
      getLabel: (c) => c.name
    });
  }

  function renderFilterSubcategoryPills() {
    const { state, idx, db } = CPL;
    const selectedSet = new Set((state.filters.subcategoryIds || []).filter((id) => idx.subcategoriesById.has(id)));
    const catIds = state.filters.categoryIds || [];
    const catSet = new Set(catIds);
    const visibleSubs = catSet.size
      ? state.subcategories.filter((s) => catSet.has(s.categoryId) || selectedSet.has(s.id))
      : state.subcategories;
    const singleCatId = catIds.length === 1 ? catIds[0] : '';
    renderFilterPillGroup({
      containerId: 'filterSubcategoryPills',
      filterKey: 'subcategoryIds',
      validMap: idx.subcategoriesById,
      items: visibleSubs,
      dataAttr: 'data-filter-subcategory-id',
      getLabel: (s) => (singleCatId && s.categoryId === singleCatId ? s.name : `${db.getCategoryName(s.categoryId)} › ${s.name}`)
    });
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
      const tintAttr = accountTintStyleAttr(b.accountId ? db.getAccountColor(b.accountId) : '');
      if (budSet.has(b.id)) {
        pills.push(`<button type="button" class="filter-chip"${tintAttr} data-remove-filter-budget-id="${escapeHtml(b.id)}" title="Remove budget item filter">${escapeHtml(b.name)} <span class="filter-chip-x" aria-hidden="true">×</span></button>`);
      }
      for (const sb of db.getSubBudgetsForBudget(b.id)) {
        if (!sbudSet.has(sb.id)) continue;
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
    const inScope = (e) => {
      if (selBudSet.size && selBudSet.has(e.budgetId)) return true;
      if (selSubSet.size) return selSubSet.has(e.subId) || (selCatSet.size > 0 && selCatSet.has(e.catId));
      if (selCatSet.size) return selCatSet.has(e.catId);
      return false;
    };

    if (!String(rawQuery || '').trim()) {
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

    return [{ label: '', items: rankBudgetComboEntries(all, rawQuery, inScope) }];
  }

  function renderFilterBudgetComboMenu(rawQuery = '') {
    const menu = $('filterBudgetItemMenu');
    if (!menu) return;
    const sections = getFilteredFilterBudgetComboSections(rawQuery);
    const flat = sections.flatMap((sec) => sec.items);
    filterBudgetComboItems = flat;

    const selectedBudSet = new Set(CPL.state.filters.budgetIds || []);
    const selectedSubBudSet = new Set(CPL.state.filters.subBudgetIds || []);
    if (!flat.length) {
      filterBudgetComboActiveIdx = -1;
      syncComboActiveDescendant('filterBudgetItemSearch', 'filterBudgetItemMenu', -1);
      menu.innerHTML = '<div class="budget-combo-empty">No matching budget or sub-budget items</div>';
      return;
    }

    filterBudgetComboActiveIdx = String(rawQuery || '').trim() ? 0 : -1;
    let flatIdx = 0;
    const parts = [];
    for (const sec of sections) {
      if (!sec.items.length) continue;
      if (sec.label) parts.push(`<div class="budget-combo-group-label">${escapeHtml(sec.label)}</div>`);
      for (const e of sec.items) {
        const isSelected = e.kind === 'subbudget' ? selectedSubBudSet.has(e.subBudgetId) : selectedBudSet.has(e.budgetId);
        parts.push(renderBudgetComboOptionHtml(e, {
          flatIdx,
          isSelected,
          isActive: flatIdx === filterBudgetComboActiveIdx,
          showCheck: true,
          idPrefix: 'filterBudgetItemMenu'
        }));
        flatIdx++;
      }
    }
    menu.innerHTML = parts.join('');
    syncComboActiveDescendant('filterBudgetItemSearch', 'filterBudgetItemMenu', filterBudgetComboActiveIdx);
  }

  function openFilterBudgetCombo({ useInputValue = true } = {}) {
    if (!CPL.state.budgets.length) return;
    filterBudgetComboOpen = true;
    const searchEl = $('filterBudgetItemSearch');
    const menu = $('filterBudgetItemMenu');
    renderFilterBudgetComboMenu(useInputValue && searchEl ? searchEl.value : '');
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
    syncComboActiveDescendant('filterBudgetItemSearch', 'filterBudgetItemMenu', -1);
  }

  function toggleFilterBudgetOrSub(filterKey, id, indexMap, { keepOpen = true } = {}) {
    if (!id || !indexMap.has(id)) return;
    toggleFilterIdList(filterKey, id);
    const searchEl = $('filterBudgetItemSearch');
    if (searchEl) searchEl.value = '';
    renderFilterBudgetSelectedPills();
    if (keepOpen && filterBudgetComboOpen) renderFilterBudgetComboMenu('');
    else closeFilterBudgetCombo();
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
    const sbPart = state.subbudgets.length
      ? ` · ${state.subbudgets.length} sub-budget${state.subbudgets.length === 1 ? '' : 's'}`
      : '';
    $('welcomeMeta').textContent =
      `Clear Path Ledger v${APP_VERSION} · ${storageName} · ${state.transactions.length} transaction${state.transactions.length === 1 ? '' : 's'} · ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'} · ${state.budgets.length} budget${state.budgets.length === 1 ? '' : 's'}${sbPart}`;
  }

  function renderAbout() {
    const { state } = CPL;
    $('aboutVersion').textContent = `v${APP_VERSION}`;
    $('aboutStorage').textContent = state.usingFallback ? 'localStorage (fallback)' : `IndexedDB (${DB_NAME})`;
    $('aboutRecords').textContent =
      `${state.transactions.length} transactions · ${state.accounts.length} accounts · ${state.budgets.length} budgets${state.subbudgets.length ? ` · ${state.subbudgets.length} sub-budgets` : ''}`;
  }

  function renderAll() {
    applyDisplaySettingsUI();
    const v = CPL.state.activeView;
    if (v === 'transactions') renderTransactions();
    else if (v === 'welcome') renderWelcome();
    else if (v === 'budgets') CPL.budget.renderBudgets();
    if ($('manageDialog').open) renderAbout();
  }

  function switchView(viewName, { resetScroll = false } = {}) {
    if (viewName !== 'welcome' && viewName !== 'budgets' && viewName !== 'transactions') {
      viewName = 'transactions';
    }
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

    if (mainWrap && shouldRestoreScroll && targetY > 0) {
      // Temporarily allow full layout of content-visibility:auto groups so deep scroll restoration never clamps
      mainWrap.classList.add('is-restoring-scroll');
    }

    $('viewWelcome').hidden = viewName !== 'welcome';
    $('viewTransactions').hidden = viewName !== 'transactions';
    $('viewBudgets').hidden = viewName !== 'budgets';
    renderAll();

    if (shouldRestoreScroll) restoreScrollPosition(targetY);
  }

  // -------------------------------------------------------------------------
  // 4. Multi-Select & Bulk Edit (Single Searchable Budget / Sub-budget Combobox)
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

  let bulkBudgetComboOpen = false;
  let bulkBudgetComboDirty = false;
  let bulkBudgetComboItems = [];
  let bulkBudgetComboActiveIdx = -1;

  const BULK_SPECIAL_ACTIONS = [
    { kind: 'action', action: '__clear__', name: 'Clear category & budget (Uncategorized)', parentPath: 'Removes category, sub-category, budget & sub-budget', searchText: 'clear category budget uncategorized none remove' },
    { kind: 'action', action: '__clear_sub__', name: 'Clear sub-budget only', parentPath: 'Keeps existing parent budget item', searchText: 'clear sub-budget subbudget only remove' }
  ];

  function syncBulkBudgetComboInput() {
    const action = $('bulkBudgetAction').value || '__keep__';
    const budgetId = $('bulkBudgetItem').value || '';
    const subBudgetId = $('bulkSubBudgetItem').value || '';
    const searchEl = $('bulkBudgetItemSearch');
    const clearBtn = $('bulkBudgetItemClearBtn');

    let displayVal = '';
    if (action === '__clear__') {
      displayVal = 'Clear category & budget (Uncategorized)';
    } else if (action === '__clear_sub__') {
      displayVal = 'Clear sub-budget only';
    } else if (action === '__set__' && budgetId) {
      const budName = CPL.db.getBudgetName(budgetId);
      const sbName = subBudgetId ? CPL.db.getSubBudgetName(subBudgetId) : '';
      displayVal = budName && sbName ? `${budName} › ${sbName}` : budName;
    }
    if (searchEl) searchEl.value = displayVal;
    if (clearBtn) clearBtn.hidden = action === '__keep__';
  }

  function selectBulkBudgetChoice({ action = '__keep__', budgetId = '', subBudgetId = '', closeMenu = true } = {}) {
    $('bulkBudgetAction').value = action;
    $('bulkBudgetItem').value = action === '__set__' ? budgetId : '';
    $('bulkSubBudgetItem').value = action === '__set__' ? subBudgetId : '';
    bulkBudgetComboDirty = false;
    syncBulkBudgetComboInput();
    if (closeMenu) closeBulkBudgetCombo({ commit: false });
  }

  function renderBulkBudgetComboMenu(rawQuery = '') {
    const menu = $('bulkBudgetItemMenu');
    if (!menu) return;
    const q = String(rawQuery || '').trim().toLowerCase();
    const curAction = $('bulkBudgetAction').value || '__keep__';
    const curBudId = $('bulkBudgetItem').value || '';
    const curSubBudId = $('bulkSubBudgetItem').value || '';
    const allBudgets = getAllTxBudgetComboEntries();

    const specialItems = [];
    if (!q) {
      if (curAction !== '__keep__') {
        specialItems.push({ kind: 'action', action: '__keep__', name: '— Keep existing —', parentPath: 'Leave selected transactions unchanged' });
      }
      specialItems.push(...BULK_SPECIAL_ACTIONS);
    } else {
      const tokens = q.split(/\s+/).filter(Boolean);
      for (const sp of BULK_SPECIAL_ACTIONS) {
        if (tokens.every((tok) => sp.searchText.includes(tok))) specialItems.push(sp);
      }
    }
    const matchedBudgets = q ? rankBudgetComboEntries(allBudgets, rawQuery) : allBudgets;
    const flat = [...specialItems, ...matchedBudgets];
    bulkBudgetComboItems = flat;

    if (!flat.length) {
      bulkBudgetComboActiveIdx = -1;
      syncComboActiveDescendant('bulkBudgetItemSearch', 'bulkBudgetItemMenu', -1);
      menu.innerHTML = '<div class="budget-combo-empty">No matching budget or sub-budget items</div>';
      return;
    }
    bulkBudgetComboActiveIdx = q ? 0 : -1;

    const parts = [];
    for (let i = 0; i < flat.length; i++) {
      const item = flat[i];
      const isActive = i === bulkBudgetComboActiveIdx;
      if (item.kind === 'action') {
        const isSelected = curAction === item.action;
        parts.push(`
          <button
            id="bulkBudgetItemMenu-opt-${i}"
            type="button"
            class="budget-combo-option${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}"
            role="option"
            aria-selected="${isSelected}"
            data-bulk-action="${escapeHtml(item.action)}"
            data-combo-idx="${i}"
          >
            <span class="budget-combo-option-main">
              <span class="budget-combo-option-name">${escapeHtml(item.name)}</span>
              <span class="budget-combo-option-path">${escapeHtml(item.parentPath)}</span>
            </span>
          </button>
        `);
      } else {
        const isSub = item.kind === 'subbudget';
        const isSelected = curAction === '__set__' && (isSub
          ? (Boolean(curSubBudId) && item.subBudgetId === curSubBudId)
          : (!curSubBudId && item.budgetId === curBudId));
        parts.push(renderBudgetComboOptionHtml(item, { flatIdx: i, isSelected, isActive, idPrefix: 'bulkBudgetItemMenu' }));
      }
    }
    menu.innerHTML = parts.join('');
    syncComboActiveDescendant('bulkBudgetItemSearch', 'bulkBudgetItemMenu', bulkBudgetComboActiveIdx);
  }

  function openBulkBudgetCombo({ useInputValue = false } = {}) {
    bulkBudgetComboOpen = true;
    const searchEl = $('bulkBudgetItemSearch');
    const menu = $('bulkBudgetItemMenu');
    renderBulkBudgetComboMenu(useInputValue && searchEl ? searchEl.value : '');
    if (menu) menu.hidden = false;
    if (searchEl) searchEl.setAttribute('aria-expanded', 'true');
  }

  function commitBulkBudgetComboTypedMatch() {
    if (!bulkBudgetComboDirty) return;
    const raw = String($('bulkBudgetItemSearch')?.value || '').trim();
    if (!raw) {
      selectBulkBudgetChoice({ action: '__keep__', closeMenu: false });
      return;
    }
    const matched = CPL.db.getBudgetByName(raw);
    if (matched) {
      selectBulkBudgetChoice({ action: '__set__', budgetId: matched.id, subBudgetId: '', closeMenu: false });
      return;
    }
    const lower = raw.toLowerCase();
    const sbMatches = CPL.state.subbudgets.filter((sb) => String(sb.name || '').trim().toLowerCase() === lower);
    if (sbMatches.length === 1) {
      selectBulkBudgetChoice({ action: '__set__', budgetId: sbMatches[0].budgetId, subBudgetId: sbMatches[0].id, closeMenu: false });
      return;
    }
    bulkBudgetComboDirty = false;
    syncBulkBudgetComboInput();
  }

  function closeBulkBudgetCombo({ commit = false } = {}) {
    if (commit) commitBulkBudgetComboTypedMatch();
    bulkBudgetComboOpen = false;
    bulkBudgetComboDirty = false;
    bulkBudgetComboItems = [];
    bulkBudgetComboActiveIdx = -1;
    const menu = $('bulkBudgetItemMenu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
    const searchEl = $('bulkBudgetItemSearch');
    if (searchEl) searchEl.setAttribute('aria-expanded', 'false');
    syncComboActiveDescendant('bulkBudgetItemSearch', 'bulkBudgetItemMenu', -1);
    syncBulkBudgetComboInput();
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
    selectBulkBudgetChoice({ action: '__keep__', closeMenu: true });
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

    closeBulkBudgetCombo({ commit: true });

    const newType = $('bulkType').value;
    const newAccount = $('bulkAccount').value;
    const budgetAction = $('bulkBudgetAction').value || '__keep__';
    const newBudget = $('bulkBudgetItem').value || '';
    const newSubBudget = $('bulkSubBudgetItem').value || '';
    const newVendor = $('bulkVendor').value.trim();
    const newCoveredBy = $('bulkCoveredByAccount').value;
    const newCoveredDate = $('bulkCoveredDate').value;
    const newHighlight = $('bulkHighlight').value;
    const newTransferOnly = $('bulkTransferOnly').value;

    const effectiveBudgetAction = budgetAction === '__set__' && !idx.budgetsById.has(newBudget) ? '__keep__' : budgetAction;
    if (
      newType === '__keep__' && newAccount === '__keep__' && effectiveBudgetAction === '__keep__' && !newVendor &&
      newCoveredBy === '__keep__' && !newCoveredDate &&
      newHighlight === '__keep__' && newTransferOnly === '__keep__'
    ) {
      closeDialog($('bulkDialog'));
      showToast('No changes selected');
      return;
    }

    const targetBud = effectiveBudgetAction === '__set__' ? idx.budgetsById.get(newBudget) : null;
    const targetSub = targetBud ? idx.subcategoriesById.get(targetBud.subcategoryId) : null;
    const targetSb = targetBud && newSubBudget ? idx.subBudgetsById.get(newSubBudget) : null;
    const cleanSubBudgetId = targetSb && targetSb.budgetId === targetBud.id ? targetSb.id : '';

    const now = Date.now();
    const modified = [];
    for (const id of state.selectedIds) {
      const tx = idx.txById.get(id);
      if (!tx) continue;
      if (newType !== '__keep__') tx.type = newType;
      if (newAccount !== '__keep__') tx.accountId = newAccount;
      if (effectiveBudgetAction === '__clear__') {
        tx.categoryId = '';
        tx.subcategoryId = '';
        tx.budgetId = '';
        tx.subBudgetId = '';
      } else if (effectiveBudgetAction === '__clear_sub__') {
        tx.subBudgetId = '';
      } else if (effectiveBudgetAction === '__set__' && targetBud) {
        tx.budgetId = targetBud.id;
        tx.subcategoryId = targetSub ? targetSub.id : '';
        tx.categoryId = targetSub ? targetSub.categoryId : '';
        tx.subBudgetId = cleanSubBudgetId;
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

    if (!String(rawQuery || '').trim()) {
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

    return [{ label: '', items: rankBudgetComboEntries(all, rawQuery, curSubId ? (e) => e.subId === curSubId : null) }];
  }

  function renderTxBudgetComboMenu(rawQuery = '') {
    const menu = $('txBudgetItemMenu');
    if (!menu) return;
    const sections = getFilteredTxBudgetComboSections(rawQuery);
    const flat = sections.flatMap((sec) => sec.items);
    txBudgetComboItems = flat;

    const selectedBudId = $('txBudgetItem').value || '';
    const selectedSubBudId = $('txSubBudgetItem')?.value || '';
    if (!flat.length) {
      txBudgetComboActiveIdx = -1;
      syncComboActiveDescendant('txBudgetItemSearch', 'txBudgetItemMenu', -1);
      menu.innerHTML = '<div class="budget-combo-empty">No matching budget or sub-budget items</div>';
      return;
    }

    if (String(rawQuery || '').trim()) {
      txBudgetComboActiveIdx = 0;
    } else {
      txBudgetComboActiveIdx = selectedSubBudId
        ? flat.findIndex((e) => e.kind === 'subbudget' && e.subBudgetId === selectedSubBudId)
        : (selectedBudId ? flat.findIndex((e) => e.kind === 'budget' && e.budgetId === selectedBudId) : -1);
    }

    let flatIdx = 0;
    const parts = [];
    for (const sec of sections) {
      if (!sec.items.length) continue;
      if (sec.label) parts.push(`<div class="budget-combo-group-label">${escapeHtml(sec.label)}</div>`);
      for (const e of sec.items) {
        const isSelected = e.kind === 'subbudget'
          ? (Boolean(selectedSubBudId) && e.subBudgetId === selectedSubBudId)
          : (!selectedSubBudId && e.budgetId === selectedBudId);
        parts.push(renderBudgetComboOptionHtml(e, {
          flatIdx,
          isSelected,
          isActive: flatIdx === txBudgetComboActiveIdx,
          idPrefix: 'txBudgetItemMenu'
        }));
        flatIdx++;
      }
    }
    menu.innerHTML = parts.join('');
    syncComboActiveDescendant('txBudgetItemSearch', 'txBudgetItemMenu', txBudgetComboActiveIdx);
  }

  function openTxBudgetCombo({ useInputValue = false } = {}) {
    if (!CPL.state.budgets.length) return;
    txBudgetComboOpen = true;
    const searchEl = $('txBudgetItemSearch');
    const menu = $('txBudgetItemMenu');
    renderTxBudgetComboMenu(useInputValue && searchEl ? searchEl.value : '');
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
    const raw = String($('txBudgetItemSearch')?.value || '').trim();
    if (!raw) {
      $('txBudgetItem').value = '';
      txBudgetComboDirty = false;
      populateFormSubBudgetSelect('', '');
      syncTxBudgetComboInput();
      return;
    }
    const matched = CPL.db.getBudgetByName(raw);
    if (matched) {
      // Preserve existing sub-budget selection if the parent Budget Item did not change
      const keepSubId = matched.id === $('txBudgetItem').value ? ($('txSubBudgetItem')?.value || '') : '';
      selectTxBudgetItem(matched.id, { subBudgetId: keepSubId, closeMenu: false });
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
    syncComboActiveDescendant('txBudgetItemSearch', 'txBudgetItemMenu', -1);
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
    if (resolvedBudgetId) {
      const bud = CPL.idx.budgetsById.get(resolvedBudgetId);
      const sub = bud ? CPL.idx.subcategoriesById.get(bud.subcategoryId) : null;
      if (sub) {
        resolvedSubId = sub.id;
        resolvedCatId = sub.categoryId;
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
      ranked.push({ item, rank: rankTextMatch(item.key, q, tokens, 4) });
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
    syncComboActiveDescendant('txDescription', 'txDescMenu', -1);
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
            id="txDescMenu-opt-${idx}"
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
    syncComboActiveDescendant('txDescription', 'txDescMenu', -1);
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
    const saved = await CPL.db.saveSetting('accountSort', clean);
    renderManageAccounts();
    renderFilterDropdowns();
    renderAll();
    const label = clean === 'alpha' ? 'A–Z' : clean === 'amount' ? 'Amount ↓' : 'Manual';
    if (saved) showToast(`Accounts sorted: ${label}`);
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

  const pendingAccountUpdateIds = new Set();

  async function flushAccountUpdates() {
    persistAccountUpdatesDebounced.cancel();
    if (!pendingAccountUpdateIds.size) return true;
    const dirty = [];
    for (const id of pendingAccountUpdateIds) {
      const acc = CPL.idx.accountsById.get(id);
      if (acc) dirty.push(acc);
    }
    pendingAccountUpdateIds.clear();
    if (!dirty.length) return true;
    CPL.db.rebuildIndexes();
    const saved = await CPL.db.putMany('accounts', dirty);
    renderFilterAccountPills();
    renderAll();
    return saved;
  }

  const persistAccountUpdatesDebounced = debounce(() => {
    flushAccountUpdates();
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
    pendingAccountUpdateIds.add(acc.id);
    if (immediate) flushAccountUpdates();
    else persistAccountUpdatesDebounced();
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

    pendingAccountUpdateIds.add(acc.id);
    if (immediate) flushAccountUpdates();
    else persistAccountUpdatesDebounced();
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

  function handleHexColorInput(hexEl, { commit = false, allowEmpty = false, getFallback, invalidMsg, onApply }) {
    const raw = String(hexEl.value || '').trim();
    if (!commit) {
      if (allowEmpty && raw === '') {
        hexEl.classList.remove('is-invalid');
        onApply('', false);
        return;
      }
      const hasInvalidChars = raw !== '' && !/^#?[0-9a-f]{0,6}$/i.test(raw);
      hexEl.classList.toggle('is-invalid', hasInvalidChars);
      const parsed6 = normalizeHexInput(raw, { allowShort: false });
      if (!parsed6) return;
      hexEl.classList.remove('is-invalid');
      onApply(parsed6, false);
      return;
    }

    if (allowEmpty && raw === '') {
      hexEl.value = '';
      hexEl.classList.remove('is-invalid');
      onApply('', true);
      return;
    }
    const parsed = normalizeHexInput(raw, { allowShort: true });
    if (parsed) {
      hexEl.value = parsed;
      hexEl.classList.remove('is-invalid');
      onApply(parsed, true);
    } else {
      hexEl.value = getFallback();
      hexEl.classList.remove('is-invalid');
      if (raw || allowEmpty) showToast(invalidMsg);
    }
  }

  function handleAccountHexUpdate(hexEl, { commit = false } = {}) {
    const row = hexEl.closest('.account-manage-item');
    if (!row) return;
    handleHexColorInput(hexEl, {
      commit,
      allowEmpty: true,
      getFallback: () => CPL.db.getAccountColor(row.dataset.id),
      invalidMsg: 'Enter a valid hex color (e.g. #2563eb)',
      onApply: (hex, immediate) => applyAccountColor(row, hex, { immediate })
    });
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
      pendingAccountUpdateIds.delete(accId);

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

  let vendorStylesDirty = false;
  const persistVendorStylesDebounced = debounce(() => {
    persistVendorStyles();
  }, 180);

  async function persistVendorStyles() {
    persistVendorStylesDebounced.cancel();
    vendorStylesDirty = false;
    const saved = await CPL.db.saveSetting('vendorStyles', CPL.state.settings.vendorStyles);
    renderVendorDatalist();
    if (CPL.state.activeView === 'transactions') renderTransactions();
    return saved;
  }

  function flushVendorStyleWrites() {
    persistVendorStylesDebounced.cancel();
    if (vendorStylesDirty) return persistVendorStyles();
    return Promise.resolve(true);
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
    vendorStylesDirty = true;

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
    handleHexColorInput(hexEl, {
      commit,
      allowEmpty: false,
      getFallback: () => CPL.db.getVendorStyle(row.dataset.vendorName || row.dataset.vendorKey)[field],
      invalidMsg: 'Enter a valid hex color (e.g. #15803d)',
      onApply: (hex, immediate) => {
        const colorEl = row.querySelector(`input[type="color"][data-color-field="${field}"]`);
        if (colorEl) colorEl.value = hex;
        applyVendorFieldColor(row, field, hex, { immediate });
      }
    });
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
      const active = btn.dataset.currency === cur;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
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
    const sbPart = state.subbudgets.length
      ? `, ${state.subbudgets.length} sub-budget${state.subbudgets.length === 1 ? '' : 's'}`
      : '';
    $('resetWarningSummary').textContent =
      `This will permanently delete ${state.transactions.length} transaction${state.transactions.length === 1 ? '' : 's'}, ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}, ${state.budgets.length} budget${state.budgets.length === 1 ? '' : 's'}${sbPart}, and ${state.months.length} month${state.months.length === 1 ? '' : 's'} of budget history on this device.`;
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
    persistAccountUpdatesDebounced.cancel();
    pendingAccountUpdateIds.clear();
    persistVendorStylesDebounced.cancel();
    vendorStylesDirty = false;
    db.seedDefaults();
    state.budgetMonth = currentMonthISO();
    state.budgetHideZero = false;
    state.budgetOnlyHighlighted = false;
    state.budgetCollapsedCatIds.clear();
    state.budgetCollapsedSubBudgetIds.clear();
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
    bindDialog($('bulkDialog'), ['closeBulkModalBtn', 'cancelBulkBtn'], () => {
      closeBulkBudgetCombo({ commit: false });
    });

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
    $('txSubBudgetItem').addEventListener('change', () => closeTxDescCombo());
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
    bindComboKeyboard(budgetSearch, {
      isOpen: () => txBudgetComboOpen,
      openOnArrow: () => openTxBudgetCombo({ useInputValue: txBudgetComboDirty }),
      closeOnEsc: () => closeTxBudgetCombo({ commit: false }),
      closeOnTab: () => closeTxBudgetCombo({ commit: true }),
      getItems: () => txBudgetComboItems,
      getActiveIdx: () => txBudgetComboActiveIdx,
      setActiveIdx: (v) => { txBudgetComboActiveIdx = v; },
      updateActiveUI: () => updateComboActiveUI('txBudgetItemMenu', txBudgetComboActiveIdx, { inputId: 'txBudgetItemSearch' }),
      onSelect: (chosen) => selectTxBudgetItem(chosen.budgetId, { subBudgetId: chosen.subBudgetId || '' })
    });
    budgetMenu.addEventListener('mousedown', (e) => {
      if (e.target.closest('.budget-combo-option')) e.preventDefault();
    });
    budgetMenu.addEventListener('click', (e) => {
      const opt = e.target.closest('button[data-budget-id]');
      if (opt) selectTxBudgetItem(opt.dataset.budgetId, { subBudgetId: opt.dataset.subbudgetId || '' });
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

    descInput.addEventListener('focus', () => openTxDescCombo());
    descInput.addEventListener('click', () => {
      if (!txDescComboOpen) openTxDescCombo();
    });
    descInput.addEventListener('input', (e) => openTxDescCombo(e.target.value));
    bindComboKeyboard(descInput, {
      isOpen: () => txDescComboOpen,
      openOnArrow: () => openTxDescCombo(),
      closeOnEsc: () => closeTxDescCombo(),
      closeOnTab: () => closeTxDescCombo(),
      getItems: () => txDescComboItems,
      getActiveIdx: () => txDescComboActiveIdx,
      setActiveIdx: (v) => { txDescComboActiveIdx = v; },
      updateActiveUI: () => updateComboActiveUI('txDescMenu', txDescComboActiveIdx, {
        inputId: 'txDescription', attrName: 'descIdx', dataSel: 'button[data-desc-idx]', syncAriaSelected: true
      }),
      onSelect: (chosen) => {
        descInput.value = chosen.text;
        closeTxDescCombo();
      },
      requireActiveForEnter: true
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
      if (txBudgetComboOpen && !budgetCombo.contains(e.target)) closeTxBudgetCombo({ commit: true });
      if (txDescComboOpen && !descCombo.contains(e.target)) closeTxDescCombo();
    });

    // Bulk Edit searchable Budget / Sub-budget combobox
    const bulkSearch = $('bulkBudgetItemSearch');
    const bulkMenu = $('bulkBudgetItemMenu');
    const bulkCombo = $('bulkBudgetCombo');
    const applyBulkComboChoice = (item) => {
      if (item.kind === 'action') selectBulkBudgetChoice({ action: item.action });
      else selectBulkBudgetChoice({ action: '__set__', budgetId: item.budgetId, subBudgetId: item.subBudgetId || '' });
    };
    bulkSearch.addEventListener('focus', () => {
      if (!bulkBudgetComboOpen) {
        bulkBudgetComboDirty = false;
        if (bulkSearch.value && typeof bulkSearch.select === 'function') bulkSearch.select();
        openBulkBudgetCombo({ useInputValue: false });
      }
    });
    bulkSearch.addEventListener('click', () => {
      if (!bulkBudgetComboOpen) {
        bulkBudgetComboDirty = false;
        openBulkBudgetCombo({ useInputValue: false });
      }
    });
    bulkSearch.addEventListener('input', (e) => {
      bulkBudgetComboDirty = true;
      if (!e.target.value.trim()) {
        $('bulkBudgetAction').value = '__keep__';
        $('bulkBudgetItem').value = '';
        $('bulkSubBudgetItem').value = '';
        $('bulkBudgetItemClearBtn').hidden = true;
      } else {
        $('bulkBudgetItemClearBtn').hidden = false;
      }
      openBulkBudgetCombo({ useInputValue: true });
    });
    bindComboKeyboard(bulkSearch, {
      isOpen: () => bulkBudgetComboOpen,
      openOnArrow: () => openBulkBudgetCombo({ useInputValue: bulkBudgetComboDirty }),
      closeOnEsc: () => closeBulkBudgetCombo({ commit: false }),
      closeOnTab: () => closeBulkBudgetCombo({ commit: true }),
      getItems: () => bulkBudgetComboItems,
      getActiveIdx: () => bulkBudgetComboActiveIdx,
      setActiveIdx: (v) => { bulkBudgetComboActiveIdx = v; },
      updateActiveUI: () => updateComboActiveUI('bulkBudgetItemMenu', bulkBudgetComboActiveIdx, { inputId: 'bulkBudgetItemSearch' }),
      onSelect: applyBulkComboChoice
    });
    bulkMenu.addEventListener('mousedown', (e) => {
      if (e.target.closest('.budget-combo-option')) e.preventDefault();
    });
    bulkMenu.addEventListener('click', (e) => {
      const actionBtn = e.target.closest('button[data-bulk-action]');
      if (actionBtn) {
        selectBulkBudgetChoice({ action: actionBtn.dataset.bulkAction });
        return;
      }
      const opt = e.target.closest('button[data-budget-id]');
      if (opt) {
        selectBulkBudgetChoice({ action: '__set__', budgetId: opt.dataset.budgetId, subBudgetId: opt.dataset.subbudgetId || '' });
      }
    });
    $('bulkBudgetItemClearBtn').addEventListener('mousedown', (e) => e.preventDefault());
    $('bulkBudgetItemClearBtn').addEventListener('click', () => {
      selectBulkBudgetChoice({ action: '__keep__', closeMenu: false });
      bulkSearch.focus({ preventScroll: true });
      openBulkBudgetCombo({ useInputValue: false });
    });
    $('bulkBudgetItemToggleBtn').addEventListener('mousedown', (e) => e.preventDefault());
    $('bulkBudgetItemToggleBtn').addEventListener('click', () => {
      if (bulkBudgetComboOpen) closeBulkBudgetCombo({ commit: true });
      else {
        bulkBudgetComboDirty = false;
        bulkSearch.focus({ preventScroll: true });
        openBulkBudgetCombo({ useInputValue: false });
      }
    });
    bulkCombo.addEventListener('focusout', (e) => {
      if (bulkBudgetComboOpen && e.relatedTarget && !bulkCombo.contains(e.relatedTarget)) {
        closeBulkBudgetCombo({ commit: true });
      }
    });
    $('bulkDialog').addEventListener('pointerdown', (e) => {
      if (bulkBudgetComboOpen && !bulkCombo.contains(e.target)) closeBulkBudgetCombo({ commit: true });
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
        f.accountIds = targetId ? (f.accountIds || []).filter((id) => id !== targetId) : [];
        renderFilterAccountPills();
      } else if (key === 'includeCovered') {
        f.includeCovered = true;
        $('filterIncludeCovered').checked = true;
      } else if (key === 'categoryId') {
        const targetId = chip.dataset.filterId || '';
        f.categoryIds = targetId ? (f.categoryIds || []).filter((id) => id !== targetId) : [];
        renderFilterCategoryPills();
        renderFilterSubcategoryPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      } else if (key === 'subcategoryId') {
        const targetId = chip.dataset.filterId || '';
        f.subcategoryIds = targetId ? (f.subcategoryIds || []).filter((id) => id !== targetId) : [];
        renderFilterSubcategoryPills();
        if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || '');
      } else if (key === 'budgetId' || key === 'subBudgetId') {
        const targetId = chip.dataset.filterId || '';
        const listKey = key === 'budgetId' ? 'budgetIds' : 'subBudgetIds';
        f[listKey] = targetId ? (f[listKey] || []).filter((id) => id !== targetId) : [];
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

    for (const cfg of [
      { id: 'filterAccountPills', sel: 'button[data-filter-account-id]', ds: 'filterAccountId', key: 'accountIds', onUpdate: renderFilterAccountPills },
      { id: 'filterCategoryPills', sel: 'button[data-filter-category-id]', ds: 'filterCategoryId', key: 'categoryIds', onUpdate: () => { renderFilterCategoryPills(); renderFilterSubcategoryPills(); if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || ''); } },
      { id: 'filterSubcategoryPills', sel: 'button[data-filter-subcategory-id]', ds: 'filterSubcategoryId', key: 'subcategoryIds', onUpdate: () => { renderFilterSubcategoryPills(); if (filterBudgetComboOpen) renderFilterBudgetComboMenu($('filterBudgetItemSearch')?.value || ''); } }
    ]) {
      $(cfg.id).addEventListener('click', (e) => {
        const btn = e.target.closest(cfg.sel);
        if (!btn) return;
        toggleFilterIdList(cfg.key, btn.dataset[cfg.ds] || '');
        cfg.onUpdate();
        CPL.state.txVisibleLimit = PAGE_SIZE;
        renderAll();
      });
    }
    $('filterIncludeCovered').addEventListener('change', (e) => {
      CPL.state.filters.includeCovered = Boolean(e.target.checked);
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
    bindComboKeyboard(filterBudgetSearch, {
      isOpen: () => filterBudgetComboOpen,
      openOnArrow: () => openFilterBudgetCombo({ useInputValue: true }),
      closeOnEsc: () => closeFilterBudgetCombo(),
      closeOnTab: () => closeFilterBudgetCombo(),
      getItems: () => filterBudgetComboItems,
      getActiveIdx: () => filterBudgetComboActiveIdx,
      setActiveIdx: (v) => { filterBudgetComboActiveIdx = v; },
      updateActiveUI: () => updateComboActiveUI('filterBudgetItemMenu', filterBudgetComboActiveIdx, { inputId: 'filterBudgetItemSearch' }),
      onSelect: (chosen) => {
        if (chosen.kind === 'subbudget') toggleFilterBudgetOrSub('subBudgetIds', chosen.subBudgetId, CPL.idx.subBudgetsById);
        else toggleFilterBudgetOrSub('budgetIds', chosen.budgetId, CPL.idx.budgetsById);
      }
    });
    filterBudgetMenu.addEventListener('mousedown', (e) => {
      if (e.target.closest('.budget-combo-option')) e.preventDefault();
    });
    filterBudgetMenu.addEventListener('click', (e) => {
      const opt = e.target.closest('button[data-budget-id]');
      if (!opt) return;
      if (opt.dataset.itemKind === 'subbudget' && opt.dataset.subbudgetId) {
        toggleFilterBudgetOrSub('subBudgetIds', opt.dataset.subbudgetId, CPL.idx.subBudgetsById);
      } else {
        toggleFilterBudgetOrSub('budgetIds', opt.dataset.budgetId, CPL.idx.budgetsById);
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
      if (filterBudgetComboOpen) closeFilterBudgetCombo();
      else {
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
        if (filterBudgetComboOpen && !filterBudgetCombo.contains(e.target)) closeFilterBudgetCombo();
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
      B.renderBudgetAccounts();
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

    let incomeInputDirty = false;
    const saveIncomeDebounced = debounce((ym, rawVal) => {
      B.setMonthlyIncome(ym, rawVal);
    }, 160);
    $('budgetMonthlyIncomeInput').addEventListener('input', (e) => {
      incomeInputDirty = true;
      saveIncomeDebounced(CPL.state.budgetMonth || currentMonthISO(), e.target.value);
    });
    $('budgetMonthlyIncomeInput').addEventListener('blur', async (e) => {
      saveIncomeDebounced.cancel();
      if (!incomeInputDirty) return;
      incomeInputDirty = false;
      const { cents, ok } = await B.setMonthlyIncome(CPL.state.budgetMonth || currentMonthISO(), e.target.value);
      e.target.value = cents ? centsToFixed(cents) : '';
      if (!ok) showToast('Check monthly income formula syntax');
    });
    $('budgetUseActualBtn').addEventListener('click', async () => {
      saveIncomeDebounced.cancel();
      incomeInputDirty = false;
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
      flushAccountUpdates();
      flushVendorStyleWrites();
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
      const clean = sanitizeCurrencySymbol($('customCurrencyInput').value);
      $('customCurrencyInput').value = clean;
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
