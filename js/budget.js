/*
  ============================================================================
  CLEAR PATH LEDGER — 4-Level Budget Engine & UI (js/budget.js)
  ============================================================================
  HOW THE ENGINE WORKS:
    Hierarchy: Category -> Sub-category -> Budget Item -> Sub-budget Item (ID-linked).
    Each Budget Item belongs to a Bank Account (`accountId`) and uses one of
    3 allocation modes:
      1. 'fixed'         -> exact integer cents per Week (×365.25÷7÷12), Month, or Year (÷12)
      2. 'pct_income'    -> % of the month's manual monthly income
      3. 'pct_remainder' -> % of what is LEFT OVER after Pass 1

  PERFORMANCE OPTIMIZATION (MEMOIZATION):
    `computeBudgetSnapshot(ym)` caches its result keyed by `(ym, dataVersion)`.
    Toggling Minimal/Standard/Desc/Details, Hide $0, Collapse All, or switching the chart
    between Category / Sub-category / Account reuses the cached snapshot in <1ms!
  ============================================================================
*/
(() => {
  'use strict';

  const CPL = window.CPL;
  const { CHART_COLORS } = CPL.config;
  const {
    $,
    toCents,
    centsToFixed,
    evalMathFormula,
    formulaToCents,
    fixedToMonthlyCents,
    formatMoneyCents,
    formatIncomePct,
    escapeHtml,
    compareAlpha,
    accountTintStyleAttr,
    generateId,
    currentMonthISO,
    shiftMonth,
    formatMonthLabel,
    monthDateBounds,
    setSelectOptions,
    showToast,
    openDialog,
    closeDialog
  } = CPL.utils;

  // Snapshot memoization cache (invalidated automatically when state.dataVersion changes)
  let snapshotCache = { key: '', value: null };
  let rolloverConfirmTimer = null;
  let balanceAnchor = 'prev'; // 'prev' (End of Last Month) | 'start' (Start of Month)

  function getOrCreateMonthRecord(ym) {
    let m = CPL.idx.monthsByYm.get(ym);
    if (!m) {
      m = { ym, incomeCents: null, prevBalancesCents: {} };
      CPL.state.months.push(m);
      CPL.idx.monthsByYm.set(ym, m);
    }
    if (!m.prevBalancesCents || typeof m.prevBalancesCents !== 'object') {
      m.prevBalancesCents = {};
    }
    return m;
  }

  function getMonthIncomeCents(ym) {
    const m = CPL.idx.monthsByYm.get(ym);
    if (m && Number.isFinite(m.incomeCents)) return m.incomeCents;
    return Math.round(Number(CPL.state.settings.defaultIncomeCents) || 0);
  }

  function getPrevBalanceCents(ym, budgetRec) {
    const m = CPL.idx.monthsByYm.get(ym);
    if (m && m.prevBalancesCents && Number.isFinite(m.prevBalancesCents[budgetRec.id])) {
      return m.prevBalancesCents[budgetRec.id];
    }
    return Math.round(Number(budgetRec.defaultPrevCents) || 0);
  }

  // -------------------------------------------------------------------------
  // 1. Goal & Bill Planner Engine (Pure, Unit-Testable Math)
  // -------------------------------------------------------------------------
  /*
    Computes bill urgency, months of budget, spend-adjusted time to goal,
    projected $ and months difference by Goal Date, and ideal monthly budget.
    Compares `goalDate` against the START of the viewed budget month (`YYYY-MM-01`)
    rather than today's date, because budgets allocate once per month at the
    month boundary. Since `liveCents` for `ym` already includes `ym`'s allocation,
    additional future monthly cycles = `monthDiff = (goalYear - ymYear) * 12 + (goalMonth - ymMonth)`.
  */
  function fmtMonths(val) {
    if (!Number.isFinite(val)) return '∞';
    return `${Number(val.toFixed(1))} mo`;
  }

  function computeBudgetGoal({
    goalDate = '',
    goalAmountCents = 0,
    goalMonthlySpendCents = 0,
    monthlyAllocCents = 0,
    liveCents = 0,
    ym = currentMonthISO()
  }) {
    const cleanDate = typeof goalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(goalDate) ? goalDate : '';
    const targetCents = Math.max(0, Math.round(Number(goalAmountCents) || 0));
    const spendCents = Math.max(0, Math.round(Number(goalMonthlySpendCents) || 0));
    const hasDate = Boolean(cleanDate);
    const hasAmount = targetCents > 0;
    if (!hasDate && !hasAmount) return null;

    // 1. Compare start of viewed month (YYYY-MM-01) to start of goal month (goalYYYY-goalMM-01)
    let monthDiff = null;
    let isPast = false;
    let dateLabel = '';
    let goalYm = '';
    let goalMonthStart = '';
    if (hasDate) {
      const monthStart = `${ym}-01`;
      goalYm = cleanDate.slice(0, 7);
      goalMonthStart = `${goalYm}-01`;
      const [yy, ymNum] = ym.split('-').map(Number);
      const [gy, gm] = goalYm.split('-').map(Number);
      monthDiff = (gy - yy) * 12 + (gm - ymNum);
      isPast = goalMonthStart < monthStart;
      const goalMoLabel = formatMonthLabel(goalYm, true);
      if (isPast) dateLabel = `Overdue · ${goalMoLabel}`;
      else if (monthDiff === 0) dateLabel = `Due this mo · ${goalMoLabel}`;
      else if (monthDiff === 1) dateLabel = `Next mo · ${goalMoLabel}`;
      else if (monthDiff === 2) dateLabel = `In 2 mo · ${goalMoLabel}`;
      else dateLabel = `Due ${goalMoLabel}`;
    }

    // 2. Goal size in months of budget + actual months away after optional monthly spend
    const remainingCents = hasAmount ? Math.max(0, targetCents - liveCents) : 0;
    const isMet = hasAmount && remainingCents === 0;
    const goalMonthsOfBudget = hasAmount && monthlyAllocCents > 0
      ? targetCents / monthlyAllocCents
      : null;
    const netMonthlyCents = monthlyAllocCents - spendCents;

    let monthsAway = null;
    if (hasAmount) {
      if (isMet) monthsAway = 0;
      else if (netMonthlyCents > 0) monthsAway = remainingCents / netMonthlyCents;
      else monthsAway = Infinity;
    }

    // 3. Combined Goal Date + Goal Amount + Spend X projection
    let projectedCents = null;
    let diffCents = null;
    let monthsDiff = null;
    let idealMonthlyCents = null;
    if (hasDate && hasAmount) {
      const futureMonths = Math.max(0, monthDiff);
      projectedCents = liveCents + futureMonths * netMonthlyCents;
      diffCents = projectedCents - targetCents;
      if (isMet) {
        monthsDiff = futureMonths;
      } else if (Number.isFinite(monthsAway)) {
        monthsDiff = futureMonths - monthsAway;
      } else {
        monthsDiff = -Infinity;
      }
      if (futureMonths > 0 && remainingCents > 0) {
        idealMonthlyCents = Math.ceil(remainingCents / futureMonths) + spendCents;
      }
    }

    // 4. Visual urgency tier:
    //    - 'met'     : Goal amount already funded
    //    - 'urgent'  : Past due or due this month (strongest highlight)
    //    - 'next'    : Due next month (strong highlight)
    //    - 'soon'    : Under 3 months away (2 months — warm highlight)
    //    - 'neutral' : 3+ months away or amount-only goal
    let urgency = 'neutral';
    if (isMet) {
      urgency = 'met';
    } else if (hasDate) {
      if (isPast || monthDiff <= 0) urgency = 'urgent';
      else if (monthDiff === 1) urgency = 'next';
      else if (monthDiff === 2) urgency = 'soon';
    }

    return {
      hasDate,
      hasAmount,
      goalDate: cleanDate,
      goalYm,
      goalMonthStart,
      goalAmountCents: targetCents,
      goalMonthlySpendCents: spendCents,
      monthDiff,
      isPast,
      dateLabel,
      remainingCents,
      isMet,
      goalMonthsOfBudget,
      netMonthlyCents,
      monthsAway,
      projectedCents,
      diffCents,
      monthsDiff,
      idealMonthlyCents,
      urgency
    };
  }

  // -------------------------------------------------------------------------
  // 2. Two-Pass Relational Snapshot Computation (Memoized)
  // -------------------------------------------------------------------------
  function computeBudgetSnapshot(ym) {
    const accSort = CPL.db.getAccountSortMode();
    const cacheKey = `${ym}:${CPL.state.dataVersion}:${accSort}`;
    if (snapshotCache.key === cacheKey && snapshotCache.value) {
      return snapshotCache.value;
    }

    const { state, idx, db } = CPL;
    const manualIncomeCents = getMonthIncomeCents(ym);
    const defaultAccId = state.accounts[0]?.id || '';
    const m0 = ym;
    const m1 = shiftMonth(ym, -1);
    const m2 = shiftMonth(ym, -2);

    // Step A: Aggregate month transactions + 3-month net spend history (total, direct & per sub-budget, excl. transfer-only) in one O(T) pass
    const activityByBudgetId = new Map();
    const spendByBudgetM0 = new Map();
    const spendByBudgetM1 = new Map();
    const spendByBudgetM2 = new Map();
    const directSpendByBudgetM0 = new Map();
    const directSpendByBudgetM1 = new Map();
    const directSpendByBudgetM2 = new Map();
    const spendBySubBudgetM0 = new Map();
    const spendBySubBudgetM1 = new Map();
    const spendBySubBudgetM2 = new Map();
    let actualIncomeCents = 0;
    let uncategorizedActivityCents = 0;
    let uncategorizedTxCount = 0;

    for (const t of state.transactions) {
      if (!t.date || t.date.length < 7) continue;
      const txYm = t.date.slice(0, 7);
      if (txYm !== m0 && txYm !== m1 && txYm !== m2) continue;

      const cents = Math.round(Number(t.amountCents) || 0);
      let targetBudgetId = '';
      if (t.budgetId && idx.budgetsById.has(t.budgetId)) {
        targetBudgetId = t.budgetId;
      } else if (t.subcategoryId) {
        const subBudgets = db.getBudgetsForSub(t.subcategoryId);
        if (subBudgets.length === 1) targetBudgetId = subBudgets[0].id;
      }
      const validSubBudget = t.subBudgetId ? idx.subBudgetsById.get(t.subBudgetId) : null;
      const targetSubBudgetId = validSubBudget && validSubBudget.budgetId === targetBudgetId ? validSubBudget.id : '';

      // Live activity & income KPIs apply to the viewed month (m0)
      if (txYm === m0) {
        if (t.type === 'income') actualIncomeCents += cents;
        const delta = t.type === 'income' ? cents : -cents;
        if (targetBudgetId) {
          activityByBudgetId.set(targetBudgetId, (activityByBudgetId.get(targetBudgetId) || 0) + delta);
        } else if (t.type === 'expense') {
          uncategorizedActivityCents += delta;
          uncategorizedTxCount++;
        }
      }

      // 3-month spend stats: net spent (expenses minus income), excluding transfer-only transactions
      if (targetBudgetId && !t.transferOnly) {
        const spendDelta = t.type === 'income' ? -cents : cents;
        const totalMap = txYm === m0 ? spendByBudgetM0 : txYm === m1 ? spendByBudgetM1 : spendByBudgetM2;
        totalMap.set(targetBudgetId, (totalMap.get(targetBudgetId) || 0) + spendDelta);
        if (targetSubBudgetId) {
          const sbMap = txYm === m0 ? spendBySubBudgetM0 : txYm === m1 ? spendBySubBudgetM1 : spendBySubBudgetM2;
          sbMap.set(targetSubBudgetId, (sbMap.get(targetSubBudgetId) || 0) + spendDelta);
        } else {
          const dirMap = txYm === m0 ? directSpendByBudgetM0 : txYm === m1 ? directSpendByBudgetM1 : directSpendByBudgetM2;
          dirMap.set(targetBudgetId, (dirMap.get(targetBudgetId) || 0) + spendDelta);
        }
      }
    }

    // Step B: Collect all Level-3 budget buckets in sorted hierarchy order
    const buckets = [];
    const bucketsBySubId = new Map();

    for (const cat of state.categories) {
      for (const sub of db.getSubcategoriesForCat(cat.id)) {
        const subList = [];
        for (const bud of db.getBudgetsForSub(sub.id)) {
          const accountId = idx.accountsById.has(bud.accountId) ? bud.accountId : defaultAccId;
          const bucket = {
            id: bud.id,
            catId: cat.id,
            subId: sub.id,
            catName: cat.name,
            subName: sub.name,
            itemName: bud.name,
            description: bud.description || '',
            accountId,
            accountName: db.getAccountName(accountId) || 'Unassigned',
            accountColor: db.getAccountColor(accountId),
            allocType: bud.allocType || 'fixed',
            allocPeriod: bud.allocPeriod || 'month',
            allocCentsRaw: Math.round(Number(bud.allocCents) || 0),
            allocPct: Number(bud.allocPct) || 0,
            monthlyAllocCents: 0,
            prevCents: getPrevBalanceCents(ym, bud),
            activityCents: activityByBudgetId.get(bud.id) || 0,
            availableCents: 0,
            liveCents: 0,
            goalDate: bud.goalDate || '',
            goalAmountCents: Math.max(0, Math.round(Number(bud.goalAmountCents) || 0)),
            goalMonthlySpendCents: Math.max(0, Math.round(Number(bud.goalMonthlySpendCents) || 0)),
            highlighted: Boolean(bud.highlighted),
            goal: null,
            subBudgets: [],
            hasSubBudgets: false,
            hasHighlightedSubBudget: false
          };
          buckets.push(bucket);
          subList.push(bucket);
        }
        bucketsBySubId.set(sub.id, subList);
      }
    }

    // Pass 1: Fixed (Week/Month/Year -> Monthly cents) + % of Income
    let fixedAndPctIncomeCents = 0;
    let pctIncomeSum = 0;
    let pctRemainderSum = 0;

    for (const b of buckets) {
      if (b.allocType === 'fixed') {
        b.monthlyAllocCents = fixedToMonthlyCents(b.allocCentsRaw, b.allocPeriod);
        fixedAndPctIncomeCents += b.monthlyAllocCents;
      } else if (b.allocType === 'pct_income') {
        pctIncomeSum += b.allocPct;
        b.monthlyAllocCents = Math.round(manualIncomeCents * (b.allocPct / 100));
        fixedAndPctIncomeCents += b.monthlyAllocCents;
      } else if (b.allocType === 'pct_remainder') {
        pctRemainderSum += b.allocPct;
      }
    }

    // Pass 2: % of Remainder + Live Balance + Goal Analysis + Per-Account Totals + Level-4 Sub-budgets
    const remainderPoolCents = Math.max(0, manualIncomeCents - fixedAndPctIncomeCents);
    let pctRemainderCents = 0;
    let totalPrevCents = 0;
    let totalActivityCents = 0;
    let totalLiveCents = 0;

    const accountMap = new Map(
      state.accounts.map((acc) => [
        acc.id,
        {
          accountId: acc.id,
          accountName: acc.name,
          accountColor: db.getAccountColor(acc.id),
          itemCount: 0,
          allocCents: 0,
          prevCents: 0,
          activityCents: 0,
          liveCents: 0
        }
      ])
    );

    const m0Label = formatMonthLabel(m0, true);
    const m1Label = formatMonthLabel(m1, true);
    const m2Label = formatMonthLabel(m2, true);
    const subBudgetsById = new Map();

    const decorateSpend = (entries, allocCents) =>
      entries.map((entry) => ({
        ...entry,
        pct: allocCents > 0 ? Math.round((entry.spentCents / allocCents) * 100) : null,
        overBudget: allocCents > 0 && entry.spentCents > allocCents
      }));

    for (const b of buckets) {
      if (b.allocType === 'pct_remainder') {
        b.monthlyAllocCents = Math.round(remainderPoolCents * (b.allocPct / 100));
        pctRemainderCents += b.monthlyAllocCents;
      }
      b.availableCents = b.prevCents + b.monthlyAllocCents;
      b.liveCents = b.availableCents + b.activityCents;
      b.goal = computeBudgetGoal({
        goalDate: b.goalDate,
        goalAmountCents: b.goalAmountCents,
        goalMonthlySpendCents: b.goalMonthlySpendCents,
        monthlyAllocCents: b.monthlyAllocCents,
        liveCents: b.liveCents,
        ym
      });

      const totM2 = spendByBudgetM2.get(b.id) || 0;
      const totM1 = spendByBudgetM1.get(b.id) || 0;
      const totM0 = spendByBudgetM0.get(b.id) || 0;
      const dirM2 = directSpendByBudgetM2.get(b.id) || 0;
      const dirM1 = directSpendByBudgetM1.get(b.id) || 0;
      const dirM0 = directSpendByBudgetM0.get(b.id) || 0;

      // Oldest month on the left (m2), latest/selected month on the right (m0)
      b.spendHistory = decorateSpend([
        { ym: m2, label: m2Label, spentCents: totM2 },
        { ym: m1, label: m1Label, spentCents: totM1 },
        { ym: m0, label: m0Label, spentCents: totM0 }
      ], b.monthlyAllocCents);

      b.directSpendHistory = decorateSpend([
        { ym: m2, label: m2Label, spentCents: dirM2 },
        { ym: m1, label: m1Label, spentCents: dirM1 },
        { ym: m0, label: m0Label, spentCents: dirM0 }
      ], b.monthlyAllocCents);

      b.subBudgetsCombinedSpendHistory = [
        { ym: m2, label: m2Label, spentCents: totM2 - dirM2, pct: null, overBudget: false },
        { ym: m1, label: m1Label, spentCents: totM1 - dirM1, pct: null, overBudget: false },
        { ym: m0, label: m0Label, spentCents: totM0 - dirM0, pct: null, overBudget: false }
      ];

      // Level-4 sub-budgets under this Budget Item (date-only goal & net spent only)
      const rawSubs = db.getSubBudgetsForBudget(b.id);
      b.subBudgets = rawSubs.map((sb) => {
        const sbGoal = sb.goalDate ? computeBudgetGoal({ goalDate: sb.goalDate, ym }) : null;
        const sM2 = spendBySubBudgetM2.get(sb.id) || 0;
        const sM1 = spendBySubBudgetM1.get(sb.id) || 0;
        const sM0 = spendBySubBudgetM0.get(sb.id) || 0;
        const sbSnap = {
          id: sb.id,
          budgetId: b.id,
          catId: b.catId,
          subId: b.subId,
          name: sb.name,
          description: sb.description || '',
          goalDate: sb.goalDate || '',
          highlighted: Boolean(sb.highlighted),
          sortOrder: sb.sortOrder ?? 0,
          goal: sbGoal,
          currentMonthSpentCents: sM0,
          spendHistory: [
            { ym: m2, label: m2Label, spentCents: sM2, pct: null, overBudget: false },
            { ym: m1, label: m1Label, spentCents: sM1, pct: null, overBudget: false },
            { ym: m0, label: m0Label, spentCents: sM0, pct: null, overBudget: false }
          ]
        };
        subBudgetsById.set(sb.id, sbSnap);
        return sbSnap;
      });
      b.hasSubBudgets = b.subBudgets.length > 0;
      b.hasHighlightedSubBudget = b.subBudgets.some((sb) => sb.highlighted);

      totalPrevCents += b.prevCents;
      totalActivityCents += b.activityCents;
      totalLiveCents += b.liveCents;

      const accKey = b.accountId || '__unassigned__';
      let accAgg = accountMap.get(accKey);
      if (!accAgg) {
        accAgg = { accountId: b.accountId, accountName: b.accountName, accountColor: b.accountColor, itemCount: 0, allocCents: 0, prevCents: 0, activityCents: 0, liveCents: 0 };
        accountMap.set(accKey, accAgg);
      }
      accAgg.itemCount++;
      accAgg.allocCents += b.monthlyAllocCents;
      accAgg.prevCents += b.prevCents;
      accAgg.activityCents += b.activityCents;
      accAgg.liveCents += b.liveCents;
    }

    const totalAllocatedCents = fixedAndPctIncomeCents + pctRemainderCents;
    const unallocatedCents = manualIncomeCents - totalAllocatedCents;

    // Step C: Roll up Sub-category & Category subtotals in O(N)
    const groups = state.categories.map((cat) => {
      let catAlloc = 0, catPrev = 0, catAct = 0, catLive = 0;
      const subgroups = db.getSubcategoriesForCat(cat.id).map((sub) => {
        const items = bucketsBySubId.get(sub.id) || [];
        let subAlloc = 0, subPrev = 0, subAct = 0, subLive = 0;
        for (const b of items) {
          subAlloc += b.monthlyAllocCents;
          subPrev += b.prevCents;
          subAct += b.activityCents;
          subLive += b.liveCents;
        }
        catAlloc += subAlloc;
        catPrev += subPrev;
        catAct += subAct;
        catLive += subLive;
        return {
          sub,
          catId: cat.id,
          subId: sub.id,
          catName: cat.name,
          subName: sub.name,
          items,
          allocCents: subAlloc,
          prevCents: subPrev,
          activityCents: subAct,
          liveCents: subLive
        };
      });

      return {
        cat,
        catId: cat.id,
        subgroups,
        allocCents: catAlloc,
        prevCents: catPrev,
        activityCents: catAct,
        liveCents: catLive
      };
    });

    const accountTotals = Array.from(accountMap.values());
    if (accSort === 'alpha') {
      accountTotals.sort((a, b) => compareAlpha(a.accountName, b.accountName));
    } else if (accSort === 'amount') {
      accountTotals.sort(
        (a, b) => b.allocCents - a.allocCents || b.liveCents - a.liveCents || compareAlpha(a.accountName, b.accountName)
      );
    }

    const snap = {
      ym,
      manualIncomeCents,
      actualIncomeCents,
      fixedAndPctIncomeCents,
      remainderPoolCents,
      totalAllocatedCents,
      unallocatedCents,
      pctIncomeSum,
      pctRemainderSum,
      totalPrevCents,
      totalActivityCents,
      totalLiveCents,
      uncategorizedActivityCents,
      uncategorizedTxCount,
      buckets,
      bucketsById: new Map(buckets.map((b) => [b.id, b])),
      subBudgetsById,
      groups,
      accountTotals
    };

    snapshotCache = { key: cacheKey, value: snap };
    return snap;
  }

  // -------------------------------------------------------------------------
  // 3. Rollover Confirmation & Monthly Income Helpers
  // -------------------------------------------------------------------------
  function formatAllocBadge(allocType, allocCentsRaw, allocPct, allocPeriod, monthlyCents) {
    if (allocType === 'pct_income') return allocPct ? `${Number(allocPct.toFixed(2))}% income` : '';
    if (allocType === 'pct_remainder') return allocPct ? `${Number(allocPct.toFixed(2))}% remainder` : '';
    if (!allocCentsRaw) return '';
    if (allocPeriod === 'week') {
      return `${formatMoneyCents(allocCentsRaw)}/wk`;
    }
    if (allocPeriod === 'year') {
      return `${formatMoneyCents(allocCentsRaw)}/yr`;
    }
    return '';
  }

  function updateRolloverButtonUI() {
    const btn = $('budgetRolloverBtn');
    if (!btn) return;
    if (CPL.state.confirmingRollover) {
      btn.textContent = 'Are you sure?';
      btn.className = 'btn btn-danger-solid btn-sm';
    } else {
      btn.textContent = 'Roll over';
      btn.className = 'btn btn-sm';
    }
  }

  function resetRolloverConfirm() {
    clearTimeout(rolloverConfirmTimer);
    rolloverConfirmTimer = null;
    if (!CPL.state.confirmingRollover) return;
    CPL.state.confirmingRollover = false;
    updateRolloverButtonUI();
  }

  async function rolloverFromPrevMonth() {
    const ym = CPL.state.budgetMonth || currentMonthISO();
    const prevYm = shiftMonth(ym, -1);

    if (!CPL.state.confirmingRollover) {
      CPL.state.confirmingRollover = true;
      updateRolloverButtonUI();
      clearTimeout(rolloverConfirmTimer);
      rolloverConfirmTimer = setTimeout(resetRolloverConfirm, 6000);
      showToast(`Tap again to overwrite ${formatMonthLabel(ym, true)} starting balances`);
      return;
    }

    resetRolloverConfirm();
    const prevSnap = computeBudgetSnapshot(prevYm);
    const monthRec = getOrCreateMonthRecord(ym);
    for (const b of prevSnap.buckets) {
      monthRec.prevBalancesCents[b.id] = b.liveCents;
    }
    CPL.state.settings.budgetsCustomized = true;
    CPL.db.rebuildIndexes();
    const saved = await CPL.db.runAtomic(['months', 'settings'], (tx) => {
      tx.objectStore('months').put(monthRec);
      tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
    });
    renderBudgets();
    if (saved) showToast(`Rolled over ending balances from ${formatMonthLabel(prevYm, true)}`);
  }

  async function setMonthlyIncome(ym, rawInput) {
    const parsed = typeof rawInput === 'number' ? { ok: true, value: rawInput } : evalMathFormula(rawInput);
    if (!parsed.ok) return { cents: getMonthIncomeCents(ym), saved: false, ok: false };
    const cents = Math.max(0, toCents(parsed.value));
    const monthRec = getOrCreateMonthRecord(ym);
    monthRec.incomeCents = cents;
    CPL.state.settings.defaultIncomeCents = cents;
    CPL.state.settings.budgetsCustomized = true;
    CPL.db.rebuildIndexes();
    const saved = await CPL.db.runAtomic(['months', 'settings'], (tx) => {
      tx.objectStore('months').put(monthRec);
      const settingsStore = tx.objectStore('settings');
      settingsStore.put({ key: 'defaultIncomeCents', value: cents });
      settingsStore.put({ key: 'budgetsCustomized', value: true });
    });
    renderBudgets();
    return { cents, saved, ok: true };
  }

  function getBudgetSortMode() {
    const m = CPL.state.settings.budgetSort;
    return m === 'alpha' || m === 'amount' ? m : 'manual';
  }

  function getBudgetViewMode(settings = CPL.state.settings) {
    const m = settings?.budgetViewMode;
    if (m === 'minimal' || m === 'standard' || m === 'descriptions' || m === 'details') return m;
    if (m === 'compact') return 'minimal';
    return 'standard';
  }

  function sortBudgetByMode(list, sortMode, getLabel, getAmount) {
    if (sortMode === 'manual') return list;
    const copy = [...list];
    if (sortMode === 'alpha') {
      copy.sort((a, b) => compareAlpha(getLabel(a), getLabel(b)));
    } else if (sortMode === 'amount') {
      copy.sort((a, b) => getAmount(b) - getAmount(a) || compareAlpha(getLabel(a), getLabel(b)));
    }
    return copy;
  }

  // -------------------------------------------------------------------------
  // 4. Chart, Account Totals & 4-Level Budgets List Rendering
  // -------------------------------------------------------------------------
  function renderBudgetChart(snap = null) {
    const collapsed = Boolean(CPL.state.settings.budgetChartCollapsed);
    const card = $('budgetChartCard');
    const toggleBtn = $('toggleBudgetChartBtn');
    const modeCtrl = $('budgetChartModeControl');
    const body = $('budgetChartBody');
    if (card) card.classList.toggle('is-collapsed', collapsed);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    if (modeCtrl) modeCtrl.hidden = collapsed;
    if (body) body.hidden = collapsed;
    if (collapsed) return;

    const s = snap || computeBudgetSnapshot(CPL.state.budgetMonth || currentMonthISO());
    const mode = CPL.state.budgetChartMode || 'category';
    const sortMode = getBudgetSortMode();
    document.querySelectorAll('#budgetChartModeControl .seg-btn').forEach((btn) => {
      const active = btn.dataset.chartMode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    let rawSlices = [];
    if (mode === 'category') {
      rawSlices = s.groups.map((g) => ({ label: g.cat.name, cents: g.allocCents }));
    } else if (mode === 'subcategory') {
      for (const g of s.groups) {
        for (const sg of g.subgroups) {
          rawSlices.push({ label: `${g.cat.name} › ${sg.subName}`, cents: sg.allocCents });
        }
      }
    } else {
      rawSlices = s.accountTotals.map((a) => ({ label: a.accountName, cents: a.allocCents, color: a.accountColor }));
    }

    const nonZero = rawSlices.filter((sl) => sl.cents > 0);
    const slices = mode === 'account'
      ? nonZero
      : sortBudgetByMode(nonZero, sortMode, (sl) => sl.label, (sl) => sl.cents);
    if (!slices.length) {
      body.innerHTML = `<div class="grid-empty-cell hint-text">Allocate a monthly budget to any item below to see your ${escapeHtml(mode)} breakdown graph.</div>`;
      return;
    }

    const totalAlloc = slices.reduce((sum, sl) => sum + sl.cents, 0);
    const maxSlice = Math.max(...slices.map((sl) => sl.cents), 1);
    const radius = 56;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;

    const svgSegments = slices
      .map((sl, idx) => {
        const frac = sl.cents / totalAlloc;
        const dash = frac * circumference;
        const color = sl.color || CHART_COLORS[idx % CHART_COLORS.length];
        const seg = `<circle cx="76" cy="76" r="${radius}" fill="none" stroke="${color}" stroke-width="20" stroke-dasharray="${dash.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"></circle>`;
        offset += dash;
        return seg;
      })
      .join('');

    const totalIncPct = formatIncomePct(totalAlloc, s.manualIncomeCents);
    const legendRows = slices
      .map((sl, idx) => {
        const color = sl.color || CHART_COLORS[idx % CHART_COLORS.length];
        const barWidth = Math.max(2, (sl.cents / maxSlice) * 100);
        const shareLabel = `${Number(((sl.cents / totalAlloc) * 100).toFixed(1))}%`;
        const incPct = formatIncomePct(sl.cents, s.manualIncomeCents);
        return `
          <div class="chart-row">
            <div class="chart-row-top">
              <div class="chart-row-label" title="${escapeHtml(sl.label)}">
                <span class="chart-swatch" style="background:${color}"></span>
                <span>${escapeHtml(sl.label)}</span>
              </div>
              <div class="chart-row-vals tabular">
                <strong>${formatMoneyCents(sl.cents)}</strong>/mo · ${incPct ? `${incPct} inc` : shareLabel}
              </div>
            </div>
            <div class="chart-bar-track">
              <div class="chart-bar-fill" style="width:${barWidth.toFixed(1)}%;background:${color}"></div>
            </div>
          </div>
        `;
      })
      .join('');

    body.innerHTML = `
      <div class="donut-wrap">
        <svg class="donut-svg" viewBox="0 0 152 152" role="img" aria-label="Budget allocation donut chart">
          <circle cx="76" cy="76" r="${radius}" fill="none" stroke="#e5e7eb" stroke-width="20"></circle>
          ${svgSegments}
        </svg>
        <div class="donut-center">
          <div class="donut-total tabular">${formatMoneyCents(totalAlloc)}</div>
          <div class="donut-sub">${totalIncPct ? `${totalIncPct} of income` : 'per month'}</div>
        </div>
      </div>
      <div class="chart-legend">${legendRows}</div>
    `;
  }

  function renderBudgetAccounts(snap = null) {
    const collapsed = Boolean(CPL.state.settings.budgetAccountsCollapsed);
    const card = $('budgetAccountsCard');
    const toggleBtn = $('toggleBudgetAccountsBtn');
    const sortSel = $('budgetAccountSortSelect');
    const grid = $('budgetAccountsGrid');
    if (card) card.classList.toggle('is-collapsed', collapsed);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    if (sortSel) {
      sortSel.value = CPL.db.getAccountSortMode();
      sortSel.hidden = collapsed;
    }
    if (grid) grid.hidden = collapsed;
    if (collapsed) return;

    const s = snap || computeBudgetSnapshot(CPL.state.budgetMonth || currentMonthISO());
    if (!s.accountTotals.length) {
      grid.classList.remove('has-last-mo');
      grid.innerHTML = '<div class="grid-empty-cell hint-text">Add bank accounts in Settings to allocate budgets by account.</div>';
      return;
    }

    const viewMode = getBudgetViewMode();
    const isMinimal = viewMode === 'minimal';
    const showDetails = viewMode === 'details';
    grid.classList.toggle('has-last-mo', showDetails);

    const headerHtml = `
      <div class="budget-account-head" aria-hidden="true">
        <span>Account</span>
        <div class="budget-account-cols">
          ${showDetails ? '<span>Last mo</span>' : ''}
          <span>Monthly</span>
          <span>Live</span>
        </div>
      </div>
    `;
    const rowsHtml = s.accountTotals
      .map((a) => {
        const liveCls = a.liveCents < 0 ? 'expense-txt' : a.liveCents > 0 ? 'income-txt' : 'text-muted';
        const incPct = !isMinimal ? formatIncomePct(a.allocCents, s.manualIncomeCents) : '';
        const tintAttr = accountTintStyleAttr(a.accountColor, { includeText: false, includeLeftAccent: true });
        const hasColorCls = tintAttr ? ' has-color' : '';
        return `
          <div class="budget-account-tile${hasColorCls}"${tintAttr}>
            <div class="budget-account-main">
              <span class="budget-account-name" title="${escapeHtml(a.accountName)}">${escapeHtml(a.accountName)}</span>
              <span class="count-pill tabular" title="${a.itemCount} budget item${a.itemCount === 1 ? '' : 's'}">${a.itemCount}</span>
            </div>
            <div class="budget-account-cols tabular">
              ${showDetails ? `<span class="budget-account-prev" title="End of last month">${formatMoneyCents(a.prevCents)}</span>` : ''}
              <span class="budget-account-alloc" title="Monthly budget allocation">${formatMoneyCents(a.allocCents)}${incPct ? ` <span class="budget-account-pct">${escapeHtml(incPct)}</span>` : ''}</span>
              <span class="budget-account-live ${liveCls}" title="Target live balance (sum of budgets)">${formatMoneyCents(a.liveCents)}</span>
            </div>
          </div>
        `;
      })
      .join('');
    grid.innerHTML = headerHtml + rowsHtml;
  }

  function formatSpendHistoryHtml(history, label = '', { compactZero = false, showBar = true, extraClass = '' } = {}) {
    if (!history || !history.length) return '';
    if (compactZero && history.every((h) => !h.spentCents)) {
      const cur = CPL.state.settings.currency || '$';
      const prefix = label ? `${label} ` : '';
      return `<span class="spend-zero-pill tabular">${escapeHtml(`${prefix}${cur}0 last 2 months & this month`)}</span>`;
    }
    const anyOver = showBar && history.some((h) => h.overBudget);
    const labelHtml = label ? `<span class="budget-spend-history-label">${escapeHtml(label)}</span>` : '';
    const cols = history
      .map((h, i) => {
        const isCurrent = i === history.length - 1;
        const shortLabel = String(h.label || '').replace(/\s+\d{4}$/, '') || h.label;
        const pctTxt = showBar && h.pct !== null ? `${h.pct}%` : '';
        const barHtml = showBar
          ? (() => {
              const barPct = h.pct !== null
                ? Math.min(100, Math.max(0, h.pct))
                : (h.spentCents > 0 ? 100 : 0);
              const barStatus = (h.overBudget || (h.pct === null && h.spentCents > 0))
                ? 'over'
                : (h.pct !== null && h.pct >= 85 && h.spentCents > 0)
                  ? 'warn'
                  : 'ok';
              return `<div class="spend-month-bar" aria-hidden="true"><div class="spend-month-bar-fill ${barStatus}" style="width:${barPct}%"></div></div>`;
            })()
          : '';
        const colCls = `spend-month-col${isCurrent ? ' is-current-month' : ''}${showBar && h.overBudget ? ' is-over-budget' : ''}`;
        return `
          <div class="${colCls}" title="${escapeHtml(h.label)}">
            <div class="spend-month-line">
              <span class="spend-month-head">${escapeHtml(shortLabel)}</span>
              <span class="spend-month-val"><strong>${formatMoneyCents(h.spentCents)}</strong>${pctTxt ? `<span class="spend-month-pct">${escapeHtml(pctTxt)}</span>` : ''}</span>
            </div>
            ${barHtml}
          </div>
        `;
      })
      .join('');
    const cls = `budget-spend-history tabular${anyOver ? ' has-over-budget' : ''}${extraClass ? ` ${extraClass}` : ''}`;
    return `<div class="${cls}">${labelHtml}<div class="spend-month-grid">${cols}</div></div>`;
  }

  function formatBudgetSpendBlockHtml(b, { forModal = false, calcCents = null } = {}) {
    if (!b || !b.spendHistory || !b.spendHistory.length) return '';
    const redecorate = (hist) => (calcCents === null
      ? hist
      : hist.map((h) => ({
          ...h,
          pct: calcCents > 0 ? Math.round((h.spentCents / calcCents) * 100) : null,
          overBudget: calcCents > 0 && h.spentCents > calcCents
        })));
    const totalHist = redecorate(b.spendHistory);
    if (!b.hasSubBudgets) {
      return formatSpendHistoryHtml(totalHist, forModal ? 'Spent (net, excl. transfers):' : '', { compactZero: !forModal });
    }
    const directHist = b.directSpendHistory || [];
    const subCombHist = b.subBudgetsCombinedSpendHistory || [];
    const hasTotal = totalHist.some((h) => h.spentCents !== 0);
    const hasDirect = directHist.some((h) => h.spentCents !== 0);
    const hasSubComb = subCombHist.some((h) => h.spentCents !== 0);

    if (!forModal && !hasTotal && !hasDirect) {
      return formatSpendHistoryHtml(totalHist, '', { compactZero: true });
    }

    const blocks = [
      formatSpendHistoryHtml(
        totalHist,
        forModal ? 'Total spent (incl. sub-budgets, excl. transfers):' : (hasDirect ? 'Total (incl. sub-budgets)' : ''),
        { compactZero: false, showBar: true }
      )
    ];
    if (hasDirect) {
      blocks.push(
        formatSpendHistoryHtml(
          directHist,
          forModal ? 'Direct (budget item only):' : 'Direct (budget item only)',
          { compactZero: false, showBar: false, extraClass: 'is-direct-sub' }
        )
      );
    }
    if (forModal && hasDirect && hasSubComb) {
      blocks.push(
        formatSpendHistoryHtml(
          subCombHist,
          'Sub-budgets combined:',
          { compactZero: false, showBar: false, extraClass: 'is-direct-sub' }
        )
      );
    }
    return blocks.length > 1 ? `<div class="budget-spend-split">${blocks.join('')}</div>` : blocks[0];
  }

  function computeItemMonthlyCents({ snap, allocType, allocPeriod, allocCents, allocPct, excludeBudgetId = '' }) {
    if (allocType === 'fixed') {
      return { monthlyCents: fixedToMonthlyCents(allocCents, allocPeriod), remPool: 0 };
    }
    if (allocType === 'pct_income') {
      return { monthlyCents: Math.round(snap.manualIncomeCents * (allocPct / 100)), remPool: 0 };
    }
    let basePass1 = snap.fixedAndPctIncomeCents;
    if (excludeBudgetId) {
      const curBucket = snap.bucketsById?.get(excludeBudgetId);
      if (curBucket && curBucket.allocType !== 'pct_remainder') {
        basePass1 -= curBucket.monthlyAllocCents;
      }
    }
    const remPool = Math.max(0, snap.manualIncomeCents - basePass1);
    return { monthlyCents: Math.round(remPool * (allocPct / 100)), remPool };
  }

  const FALLBACK_MONTH_OPTIONS = Array.from({ length: 12 }, (_, i) => {
    const mm = String(i + 1).padStart(2, '0');
    const lbl = formatMonthLabel(`2026-${mm}`, true).replace(/\s*\d{4}$/, '');
    return { value: mm, label: lbl };
  });

  function syncBudgetMonthPickerUI(ym) {
    const picker = $('budgetMonthPicker');
    const fallback = $('budgetMonthFallback');
    if (!picker) return;
    picker.value = ym;

    // Firefox & Safari desktop degrade <input type="month"> to type="text"; show clean Month + Year selects there
    const supportsNativeMonth = picker.type === 'month';
    if (fallback) {
      picker.hidden = !supportsNativeMonth;
      fallback.hidden = supportsNativeMonth;
      if (!supportsNativeMonth) {
        const [yStr, mStr] = ym.split('-');
        const yNum = Number(yStr) || new Date().getFullYear();
        const minY = Math.min(yNum - 2, new Date().getFullYear() - 5);
        const maxY = Math.max(yNum + 2, new Date().getFullYear() + 5);
        const yearOpts = [];
        for (let y = minY; y <= maxY; y++) yearOpts.push({ value: String(y), label: String(y) });
        setSelectOptions($('budgetMonthSelect'), FALLBACK_MONTH_OPTIONS, { value: mStr || '01' });
        setSelectOptions($('budgetYearSelect'), yearOpts, { value: String(yNum) });
      }
    }
  }

  function renderBudgetSummary(snap) {
    const ym = snap.ym;
    const monthLbl = formatMonthLabel(ym, true);
    syncBudgetMonthPickerUI(ym);
    $('budgetThisMonthBtn').hidden = ym === currentMonthISO();
    const budgetExportMoBtn = $('budgetExportMonthCsvBtn');
    if (budgetExportMoBtn) budgetExportMoBtn.textContent = `Export Month CSV (${monthLbl})`;
    const settingsExportMoBtn = $('exportMonthCsvBtn');
    if (settingsExportMoBtn) settingsExportMoBtn.textContent = `Month Balances (${monthLbl})`;
    updateRolloverButtonUI();
    $('budgetIncomeCurrency').textContent = CPL.state.settings.currency || '$';

    const incInput = $('budgetMonthlyIncomeInput');
    if (document.activeElement !== incInput) {
      incInput.value = snap.manualIncomeCents ? centsToFixed(snap.manualIncomeCents) : '';
    }

    $('budgetActualIncomeText').textContent =
      `Actual income in ${monthLbl}: ${formatMoneyCents(snap.actualIncomeCents)}`;
    $('budgetUseActualBtn').hidden =
      snap.actualIncomeCents <= 0 || snap.actualIncomeCents === snap.manualIncomeCents;

    const allocPct = snap.manualIncomeCents > 0
      ? `${formatIncomePct(snap.totalAllocatedCents, snap.manualIncomeCents) || '0%'} of income`
      : 'Set monthly income';
    $('budgetSumAllocated').textContent = formatMoneyCents(snap.totalAllocatedCents);
    $('budgetSumAllocatedSub').textContent = allocPct;

    const unallocEl = $('budgetSumUnallocated');
    unallocEl.textContent = formatMoneyCents(snap.unallocatedCents, { showSign: snap.unallocatedCents !== 0 });
    unallocEl.className = 'budget-kpi-value tabular ' + (snap.unallocatedCents < 0 ? 'expense-txt' : snap.unallocatedCents > 0 ? 'income-txt' : '');
    $('budgetSumRemainderSub').textContent = snap.pctRemainderSum > 0
      ? `Remainder pool: ${formatMoneyCents(snap.remainderPoolCents)}`
      : (snap.unallocatedCents < 0 ? 'Over monthly income' : 'Left to allocate');

    const actEl = $('budgetSumActivity');
    actEl.textContent = formatMoneyCents(snap.totalActivityCents, { showSign: snap.totalActivityCents !== 0 });
    actEl.className = 'budget-kpi-value tabular ' + (snap.totalActivityCents < 0 ? 'expense-txt' : snap.totalActivityCents > 0 ? 'income-txt' : '');
    $('budgetSumPrevSub').textContent = `Last mo end: ${formatMoneyCents(snap.totalPrevCents)}`;

    const liveEl = $('budgetSumLive');
    liveEl.textContent = formatMoneyCents(snap.totalLiveCents);
    liveEl.className = 'budget-kpi-value tabular ' + (snap.totalLiveCents < 0 ? 'expense-txt' : snap.totalLiveCents > 0 ? 'income-txt' : '');
    $('budgetSumLiveSub').textContent = 'Last mo + budget + txns';

    const warnings = [];
    if (snap.pctRemainderSum > 100) {
      warnings.push(`"% of remainder" budgets add up to ${Number(snap.pctRemainderSum.toFixed(1))}% (exceeds 100%).`);
    }
    if (snap.manualIncomeCents > 0 && snap.unallocatedCents < 0) {
      warnings.push(`Allocated budgets exceed monthly income by ${formatMoneyCents(Math.abs(snap.unallocatedCents))}.`);
    }
    if (snap.uncategorizedTxCount > 0) {
      warnings.push(
        `${snap.uncategorizedTxCount} expense${snap.uncategorizedTxCount === 1 ? '' : 's'} in ${monthLbl} (${formatMoneyCents(snap.uncategorizedActivityCents)}) not assigned to any budget item.`
      );
    }

    const warnBox = $('budgetWarnings');
    warnBox.hidden = !warnings.length;
    warnBox.innerHTML = warnings.map((w) => `<div>${escapeHtml(w)}</div>`).join('');
  }

  function isActiveBudgetBucket(b) {
    if (b.monthlyAllocCents !== 0 || b.prevCents !== 0 || b.activityCents !== 0 || b.goal !== null || b.highlighted) {
      return true;
    }
    return (b.subBudgets || []).some(
      (sb) => sb.goal !== null || sb.highlighted || sb.spendHistory.some((h) => h.spentCents !== 0)
    );
  }

  function matchesBudgetBucketFilter(b) {
    const { budgetHideZero, budgetOnlyHighlighted } = CPL.state;
    return (!budgetOnlyHighlighted || b.highlighted || b.hasHighlightedSubBudget) && (!budgetHideZero || isActiveBudgetBucket(b));
  }

  function getVisibleBudgetGroupIds(snapArg = null) {
    const { state } = CPL;
    const snap = snapArg || computeBudgetSnapshot(state.budgetMonth || currentMonthISO());
    const hasFilter = Boolean(state.budgetHideZero) || Boolean(state.budgetOnlyHighlighted);
    const groups = hasFilter
      ? snap.groups.filter((g) => g.subgroups.some((sg) => sg.items.some(matchesBudgetBucketFilter)))
      : snap.groups;
    return groups.map((g) => g.catId);
  }

  function renderBudgetList(snapArg = null) {
    const { state } = CPL;
    const ym = state.budgetMonth || currentMonthISO();
    const snap = snapArg || computeBudgetSnapshot(ym);

    const viewMode = getBudgetViewMode();
    const isMinimal = viewMode === 'minimal';
    const showDesc = viewMode === 'descriptions' || viewMode === 'details';
    const showDetails = viewMode === 'details';
    const hideZero = Boolean(state.budgetHideZero);
    const onlyHighlighted = Boolean(state.budgetOnlyHighlighted);
    const sortMode = getBudgetSortMode();

    document.querySelectorAll('#budgetViewModeControl .seg-btn').forEach((btn) => {
      const active = btn.dataset.budgetView === viewMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    $('budgetHideZeroToggle').checked = hideZero;
    $('budgetOnlyHighlightedToggle').checked = onlyHighlighted;
    $('budgetSortSelect').value = sortMode;

    const container = $('budgetListContainer');
    container.classList.remove('view-minimal', 'view-standard', 'view-descriptions', 'view-details');
    container.classList.add(`view-${viewMode}`);

    if (!snap.groups.length) {
      $('budgetCollapseAllBtn').hidden = true;
      container.innerHTML = `
        <div class="data-card">
          <div class="empty-state">
            <h2>No categories yet</h2>
            <p>Add a category, sub-category, and budget items to start allocating monthly budgets.</p>
            <button type="button" data-budget-action="add-cat" class="btn btn-primary">+ Add Category</button>
          </div>
        </div>
      `;
      return;
    }

    const hasFilter = hideZero || onlyHighlighted;
    const filteredGroups = hasFilter
      ? snap.groups.filter((g) => g.subgroups.some((sg) => sg.items.some(matchesBudgetBucketFilter)))
      : snap.groups;
    const visibleGroups = sortBudgetByMode(filteredGroups, sortMode, (g) => g.cat.name, (g) => g.allocCents);

    if (!visibleGroups.length) {
      $('budgetCollapseAllBtn').hidden = true;
      const emptyTitle = onlyHighlighted
        ? 'No highlighted budgets'
        : `No active budgets for ${escapeHtml(formatMonthLabel(ym, true))}`;
      const emptySub = onlyHighlighted
        ? 'Uncheck "⚑ Highlighted" to view all budgets, or open any budget item to flag it for follow-up.'
        : `Uncheck "Hide $0" to view and allocate any of your ${snap.groups.length} categories.`;
      container.innerHTML = `
        <div class="data-card">
          <div class="empty-state">
            <h2>${emptyTitle}</h2>
            <p>${emptySub}</p>
          </div>
        </div>
      `;
      return;
    }

    const allCollapsed = visibleGroups.every((g) => state.budgetCollapsedCatIds.has(g.catId));
    const collapseBtn = $('budgetCollapseAllBtn');
    collapseBtn.hidden = false;
    collapseBtn.textContent = allCollapsed ? 'Expand all' : 'Collapse all';

    const formatGoalPill = (g) => {
      if (!g) return '';
      const pillCls = g.urgency !== 'neutral' ? ` goal-pill-${g.urgency}` : '';
      let text = '';
      if (isMinimal) {
        // In Minimal detail mode, keep rows clean by showing only urgent/status goal cues
        if (g.urgency === 'neutral') return '';
        text = g.isMet ? 'Funded' : (g.dateLabel || formatMoneyCents(g.goalAmountCents));
        return `<span class="budget-goal-pill is-mini tabular${pillCls}">${escapeHtml(text)}</span>`;
      }
      if (g.isMet) {
        text = g.hasDate ? `Funded · ${formatMonthLabel(g.goalYm, true)}` : 'Goal funded';
      } else if (g.hasDate && g.hasAmount) {
        const diffTxt = formatMoneyCents(g.diffCents, { showSign: true });
        const moTxt = Number.isFinite(g.monthsDiff)
          ? `${g.monthsDiff >= 0 ? '+' : ''}${Number(g.monthsDiff.toFixed(1))} mo`
          : '∞';
        text = `${g.dateLabel} · ${diffTxt} (${moTxt})`;
      } else if (g.hasDate) {
        text = g.dateLabel;
      } else if (g.hasAmount) {
        const awayTxt = Number.isFinite(g.monthsAway) ? `${fmtMonths(g.monthsAway)} away` : 'Spend ≥ budget';
        text = `Goal ${formatMoneyCents(g.goalAmountCents)} · ${awayTxt}`;
      }
      return `<span class="budget-goal-pill tabular${pillCls}">${escapeHtml(text)}</span>`;
    };

    const formatGoalDetails = (g) => {
      if (!g || !g.hasAmount) return '';
      const parts = [];
      const rawMo = g.goalMonthsOfBudget !== null ? ` (${fmtMonths(g.goalMonthsOfBudget)} of budget)` : '';
      if (g.isMet) {
        parts.push(`<span>Goal: <strong>${formatMoneyCents(g.goalAmountCents)}</strong>${escapeHtml(rawMo)}</span>`);
      } else if (g.hasDate) {
        parts.push(`<span>Goal: <strong>${formatMoneyCents(g.goalAmountCents)}</strong>${escapeHtml(rawMo)}</span>`);
        if (Number.isFinite(g.monthsAway)) {
          const spendNote = g.goalMonthlySpendCents > 0
            ? ` (after ${formatMoneyCents(g.goalMonthlySpendCents)}/mo spend)`
            : '';
          parts.push(`<span>ETA: <strong>${escapeHtml(fmtMonths(g.monthsAway))}</strong>${escapeHtml(spendNote)}</span>`);
        } else {
          parts.push('<span>ETA: <strong class="expense-txt">Spend ≥ budget</strong></span>');
        }
        if (g.idealMonthlyCents !== null && g.diffCents < 0) {
          parts.push(`<span>Ideal: <strong>${formatMoneyCents(g.idealMonthlyCents)}/mo</strong></span>`);
        }
      } else {
        if (g.goalMonthsOfBudget !== null) {
          parts.push(`<span>Target: <strong>${escapeHtml(fmtMonths(g.goalMonthsOfBudget))}</strong> of budget</span>`);
        }
        if (g.goalMonthlySpendCents > 0) {
          parts.push(`<span>Est. spend: <strong>${formatMoneyCents(g.goalMonthlySpendCents)}/mo</strong></span>`);
        }
      }
      return parts.length ? `<div class="budget-goal-summary tabular">${parts.join('')}</div>` : '';
    };

    const renderSubBudgetRow = (sb) => {
      const sbGoalCls = sb.goal && sb.goal.urgency !== 'neutral' ? ` goal-${sb.goal.urgency}` : '';
      const sbHlCls = sb.highlighted ? ' is-highlighted' : '';
      const sbFlagHtml = sb.highlighted ? '<span class="highlight-pill">⚑ Flagged</span>' : '';
      const sbGoalHtml = sb.goal ? formatGoalPill(sb.goal) : '';
      return `
        <div class="subbudget-row-wrap">
          <button type="button" class="subbudget-row${sbGoalCls}${sbHlCls}" data-budget-action="edit-subbudget" data-cat-id="${escapeHtml(sb.catId)}" data-sub-id="${escapeHtml(sb.subId)}" data-budget-id="${escapeHtml(sb.budgetId)}" data-subbudget-id="${escapeHtml(sb.id)}">
            <div class="subbudget-row-main">
              <div class="subbudget-row-title">
                <span class="subbudget-row-name">${escapeHtml(sb.name)}</span>
                ${sbFlagHtml}
                ${sbGoalHtml}
              </div>
              ${showDesc && sb.description ? `<div class="budget-row-desc">${escapeHtml(sb.description)}</div>` : ''}
              ${showDesc ? formatSpendHistoryHtml(sb.spendHistory, '', { compactZero: true, showBar: false }) : ''}
            </div>
          </button>
        </div>
      `;
    };

    const renderBudgetItemRow = (b) => {
      const badge = showDetails
        ? formatAllocBadge(b.allocType, b.allocCentsRaw, b.allocPct, b.allocPeriod, b.monthlyAllocCents)
        : '';
      const incPct = !isMinimal ? formatIncomePct(b.monthlyAllocCents, snap.manualIncomeCents) : '';
      const liveCls = b.liveCents < 0 ? 'expense-txt' : b.liveCents > 0 ? 'income-txt' : 'text-muted';
      const actLabel = b.activityCents === 0
        ? formatMoneyCents(0)
        : formatMoneyCents(b.activityCents, { showSign: true });
      const rowGoalCls = b.goal && b.goal.urgency !== 'neutral' ? ` goal-${b.goal.urgency}` : '';
      const rowHighlightCls = b.highlighted ? ' is-highlighted' : '';
      const flagHtml = b.highlighted
        ? (isMinimal
          ? '<span class="highlight-pill is-mini" title="Flagged">⚑</span>'
          : '<span class="highlight-pill">⚑ Flagged</span>')
        : '';
      const accPillLabel = b.accountId ? CPL.db.getAccountPillLabel(b.accountId) : b.accountName;
      const accTitleAttr = b.accountName && accPillLabel !== b.accountName ? ` title="${escapeHtml(b.accountName)}"` : '';
      const accountHtml = !isMinimal && accPillLabel
        ? `<span class="budget-account-pill"${accountTintStyleAttr(b.accountColor)}${accTitleAttr}>${escapeHtml(accPillLabel)}</span>`
        : '';

      const rawVisibleSubs = (onlyHighlighted && !b.highlighted)
        ? b.subBudgets.filter((sb) => sb.highlighted)
        : b.subBudgets;
      const visibleSubs = sortBudgetByMode(rawVisibleSubs, sortMode, (sb) => sb.name, (sb) => sb.currentMonthSpentCents);
      const isSubsCollapsed = state.budgetCollapsedSubBudgetIds.has(b.id);
      const showSubList = !isMinimal && !isSubsCollapsed && visibleSubs.length > 0;

      // Compact summary badge when sub-budgets are hidden (Minimal) or collapsed
      let subSummaryHtml = '';
      if (visibleSubs.length > 0 && (isMinimal || isSubsCollapsed)) {
        const cntLabel = `${visibleSubs.length} sub-budget${visibleSubs.length === 1 ? '' : 's'}`;
        subSummaryHtml = `<span class="subbudget-summary-pill tabular">${escapeHtml(cntLabel)}</span>`;
        let soonestGoal = null;
        for (const sb of visibleSubs) {
          if (sb.goal && (!soonestGoal || sb.goal.monthDiff < soonestGoal.monthDiff)) soonestGoal = sb.goal;
        }
        if (soonestGoal && soonestGoal.urgency !== 'neutral') {
          subSummaryHtml += `<span class="budget-goal-pill is-mini tabular goal-pill-${soonestGoal.urgency}" title="Soonest sub-budget due date">${escapeHtml(soonestGoal.dateLabel)}</span>`;
        }
      }

      const liveActionsHtml = !isMinimal
        ? `<div class="budget-row-live-actions">
            ${visibleSubs.length > 0
              ? `<button type="button" class="budget-row-mini-btn" data-budget-action="toggle-subbudgets" data-budget-id="${escapeHtml(b.id)}" aria-expanded="${String(!isSubsCollapsed)}" title="${isSubsCollapsed ? 'Show sub-budgets' : 'Hide sub-budgets'}" aria-label="${isSubsCollapsed ? 'Show sub-budgets' : 'Hide sub-budgets'}">${isSubsCollapsed ? '▸' : '▾'}</button>`
              : ''}
            <button type="button" class="budget-row-mini-btn" data-budget-action="add-subbudget" data-cat-id="${escapeHtml(b.catId)}" data-sub-id="${escapeHtml(b.subId)}" data-budget-id="${escapeHtml(b.id)}" title="Add sub-budget item" aria-label="Add sub-budget item">+</button>
          </div>`
        : '';

      return `
        <div class="budget-item-block">
          <div class="budget-row${rowGoalCls}${rowHighlightCls}">
            <div class="budget-row-top">
              <div class="budget-row-main">
                <div class="budget-row-title">
                  <button type="button" class="budget-row-name budget-row-name-btn" data-budget-action="edit-item" data-cat-id="${escapeHtml(b.catId)}" data-sub-id="${escapeHtml(b.subId)}" data-budget-id="${escapeHtml(b.id)}">${escapeHtml(b.itemName)}</button>
                  ${flagHtml}
                  ${accountHtml}
                  ${formatGoalPill(b.goal)}
                  ${subSummaryHtml}
                  ${badge ? `<span class="budget-alloc-pill">${escapeHtml(badge)}</span>` : ''}
                </div>
                ${showDesc && b.description ? `<div class="budget-row-desc">${escapeHtml(b.description)}</div>` : ''}
              </div>
              <div class="budget-row-figures tabular">
                <div class="budget-row-alloc-col" title="Monthly budget allocation">
                  <span class="budget-row-alloc-amt">${formatMoneyCents(b.monthlyAllocCents)}<span class="budget-mo-suffix">/mo</span></span>
                  ${incPct ? `<span class="budget-row-alloc-pct">${escapeHtml(incPct)}</span>` : ''}
                </div>
                <div class="budget-row-live-col">
                  <div class="budget-live ${liveCls}" title="Live balance">${formatMoneyCents(b.liveCents)}</div>
                  ${liveActionsHtml}
                </div>
              </div>
            </div>
            ${showDetails ? formatGoalDetails(b.goal) : ''}
            ${showDetails ? `
              <div class="budget-metrics tabular">
                <span>Last mo <strong>${formatMoneyCents(b.prevCents)}</strong></span>
                <span>Start <strong>${formatMoneyCents(b.availableCents)}</strong></span>
                <span>Txns <strong class="${b.activityCents < 0 ? 'expense-txt' : b.activityCents > 0 ? 'income-txt' : ''}">${actLabel}</strong></span>
              </div>
            ` : ''}
            ${showDesc ? formatBudgetSpendBlockHtml(b) : ''}
          </div>
          ${showSubList ? `<div class="subbudget-list">${visibleSubs.map(renderSubBudgetRow).join('')}</div>` : ''}
        </div>
      `;
    };

    const renderSubgroup = (sg) => {
      const filteredItems = hasFilter ? sg.items.filter(matchesBudgetBucketFilter) : sg.items;
      if (hasFilter && !filteredItems.length) return '';
      const visibleItems = sortBudgetByMode(filteredItems, sortMode, (b) => b.itemName, (b) => b.monthlyAllocCents);
      const subLiveCls = sg.liveCents < 0 ? 'expense-txt' : sg.liveCents > 0 ? 'income-txt' : 'text-muted';
      const subIncPct = !isMinimal ? formatIncomePct(sg.allocCents, snap.manualIncomeCents) : '';
      const rowsHtml = visibleItems.length
        ? `<div class="budget-rows">${visibleItems.map(renderBudgetItemRow).join('')}</div>`
        : `<div class="budget-sub-empty">
             <span>No budget items yet</span>
             <button type="button" class="btn btn-xs" data-budget-action="add-item" data-cat-id="${escapeHtml(sg.catId)}" data-sub-id="${escapeHtml(sg.subId)}">+ Add Budget</button>
           </div>`;

      return `
        <div class="budget-sub-group">
          <div class="budget-sub-header">
            <div class="budget-group-info">
              <div class="budget-sub-title-row">
                <h4>${escapeHtml(sg.subName)}</h4>
                ${showDesc && sg.sub.description ? `<span class="budget-group-desc">${escapeHtml(sg.sub.description)}</span>` : ''}
              </div>
              <div class="budget-group-stats tabular">
                <span>${formatMoneyCents(sg.allocCents)}/mo${subIncPct ? ` (${subIncPct})` : ''}</span>
                <span>· <strong class="${subLiveCls}">${formatMoneyCents(sg.liveCents)}</strong></span>
              </div>
            </div>
            <div class="manage-item-actions">
              <button type="button" class="btn btn-ghost btn-xs btn-icon" data-budget-action="add-item" data-cat-id="${escapeHtml(sg.catId)}" data-sub-id="${escapeHtml(sg.subId)}" title="Add budget item" aria-label="Add budget item">+</button>
              <button type="button" class="btn btn-ghost btn-xs btn-icon" data-budget-action="edit-sub" data-cat-id="${escapeHtml(sg.catId)}" data-sub-id="${escapeHtml(sg.subId)}" title="Edit sub-category" aria-label="Edit sub-category">✎</button>
            </div>
          </div>
          ${rowsHtml}
        </div>
      `;
    };

    const colHeaderHtml = `
      <div class="budget-col-head" aria-hidden="true">
        <span>Budget Item</span>
        <div class="budget-row-figures">
          <span>Monthly</span>
          <span>Live</span>
        </div>
      </div>
    `;

    const groupsHtml = visibleGroups
      .map((g) => {
        const isCollapsed = state.budgetCollapsedCatIds.has(g.catId);
        const headerLiveCls = g.liveCents < 0
          ? 'budget-header-live-neg'
          : g.liveCents > 0
            ? 'budget-header-live-pos'
            : 'budget-header-live-zero';
        const groupIncPct = !isMinimal ? formatIncomePct(g.allocCents, snap.manualIncomeCents) : '';
        const sortedSubgroups = sortBudgetByMode(g.subgroups, sortMode, (sg) => sg.subName, (sg) => sg.allocCents);
        const subsHtml = isCollapsed
          ? ''
          : (sortedSubgroups.length
            ? sortedSubgroups.map(renderSubgroup).join('')
            : `<div class="budget-sub-empty">
                 <span>No sub-categories yet</span>
                 <button type="button" class="btn btn-xs" data-budget-action="add-sub" data-cat-id="${escapeHtml(g.catId)}">+ Add Sub-category</button>
               </div>`);

        return `
          <section class="budget-group${isCollapsed ? ' is-collapsed' : ''}">
            <div class="budget-group-header">
              <button type="button" class="budget-group-toggle" data-budget-action="toggle-cat" data-cat-id="${escapeHtml(g.catId)}" aria-expanded="${String(!isCollapsed)}">
                <span class="budget-group-chevron" aria-hidden="true">▾</span>
                <div class="budget-group-info">
                  <div class="budget-group-title-row">
                    <h3>${escapeHtml(g.cat.name)}</h3>
                    ${showDesc && g.cat.description ? `<span class="budget-group-desc">${escapeHtml(g.cat.description)}</span>` : ''}
                  </div>
                  <div class="budget-group-stats tabular">
                    ${showDetails ? `<span>Last mo ${formatMoneyCents(g.prevCents)} ·</span>` : ''}
                    <span>${formatMoneyCents(g.allocCents)}/mo${groupIncPct ? ` (${groupIncPct})` : ''}</span>
                    <span>· <strong class="${headerLiveCls}">${formatMoneyCents(g.liveCents)}</strong></span>
                  </div>
                </div>
              </button>
              <div class="manage-item-actions">
                <button type="button" class="btn btn-on-dark btn-xs btn-icon" data-budget-action="add-sub" data-cat-id="${escapeHtml(g.catId)}" title="Add sub-category" aria-label="Add sub-category">+</button>
                <button type="button" class="btn btn-on-dark btn-xs btn-icon" data-budget-action="edit-cat" data-cat-id="${escapeHtml(g.catId)}" title="Edit category" aria-label="Edit category">✎</button>
              </div>
            </div>
            ${subsHtml}
          </section>
        `;
      })
      .join('');

    container.innerHTML = colHeaderHtml + groupsHtml;
  }

  function renderBudgets() {
    const ym = CPL.state.budgetMonth || currentMonthISO();
    const snap = computeBudgetSnapshot(ym);
    renderBudgetSummary(snap);
    renderBudgetChart(snap);
    renderBudgetAccounts(snap);
    renderBudgetList(snap);
  }

  // -------------------------------------------------------------------------
  // 5. Add / Edit / Delete Budget Modal (8 Modes, Relational IDs)
  // -------------------------------------------------------------------------
  function resetBudgetDeleteConfirm() {
    CPL.state.confirmingBudgetDelete = false;
    const btn = $('deleteBudgetItemBtn');
    btn.textContent = 'Delete';
    btn.className = 'btn btn-danger';
  }

  function updateBudgetAllocPreview(source = 'auto') {
    const ctx = CPL.state.budgetEdit;
    if (!ctx || (ctx.mode !== 'add-item' && ctx.mode !== 'edit-item')) return;

    if (source === 'prev' || source === 'start') balanceAnchor = source;

    const allocType = $('budgetAllocType').value;
    const allocPeriod = $('budgetAllocPeriod').value || 'month';
    const allocParsed = evalMathFormula($('budgetAllocValue').value);
    const rawVal = allocParsed.ok ? Math.max(0, allocParsed.value) : 0;
    const cur = CPL.state.settings.currency || '$';
    const isFixed = allocType === 'fixed';

    $('budgetAllocUnit').textContent = isFixed ? cur : '%';
    $('budgetPrevCurrency').textContent = cur;
    $('budgetStartCurrency').textContent = cur;
    $('budgetAllocPeriodWrap').hidden = !isFixed;
    $('budgetAllocValueLabel').textContent = isFixed
      ? (allocPeriod === 'week' ? 'Weekly Amount (formulas ok)' : allocPeriod === 'year' ? 'Yearly Amount (formulas ok)' : 'Monthly Amount (formulas ok)')
      : 'Percentage (%) (formulas ok)';

    const snap = CPL.state.budgetEditSnapshot || computeBudgetSnapshot(CPL.state.budgetMonth || currentMonthISO());
    let calcCents = 0;
    let note = '';

    if (!allocParsed.ok) {
      note = 'Invalid allocation formula';
    } else {
      const rawCents = isFixed ? toCents(rawVal) : 0;
      const cleanPct = isFixed ? 0 : Math.round(rawVal * 100) / 100;
      const { monthlyCents, remPool } = computeItemMonthlyCents({
        snap,
        allocType,
        allocPeriod,
        allocCents: rawCents,
        allocPct: cleanPct,
        excludeBudgetId: ctx.mode === 'edit-item' ? ctx.budgetId : ''
      });
      calcCents = monthlyCents;
      if (isFixed) {
        const formulaPrefix = allocParsed.isFormula ? `= ${formatMoneyCents(rawCents)} · ` : '';
        if (allocPeriod === 'week') {
          note = `${formulaPrefix}${formatMoneyCents(rawCents)}/wk × 365.25 ÷ 7 ÷ 12 = ${formatMoneyCents(calcCents)}/mo`;
        } else if (allocPeriod === 'year') {
          note = `${formulaPrefix}${formatMoneyCents(rawCents)}/yr ÷ 12 = ${formatMoneyCents(calcCents)}/mo`;
        } else {
          note = allocParsed.isFormula ? `Formula = ${formatMoneyCents(calcCents)}/mo` : 'Fixed monthly budget';
        }
      } else if (allocType === 'pct_income') {
        note = snap.manualIncomeCents > 0
          ? `${cleanPct}% of ${formatMoneyCents(snap.manualIncomeCents)} monthly income`
          : 'Set Monthly Income on the Budgets tab';
      } else {
        note = snap.manualIncomeCents > 0
          ? `${cleanPct}% of ${formatMoneyCents(remPool)} remainder pool`
          : 'Set Monthly Income on the Budgets tab';
      }
    }

    // Bidirectional sync between End of Last Month (prevCents) and Start of Month (prevCents + calcCents)
    let prevCents = 0;
    let startCents = 0;
    let balFormulaErr = '';
    if (balanceAnchor === 'start') {
      const startParsed = evalMathFormula($('budgetStartBalance').value);
      if (!startParsed.ok) {
        balFormulaErr = 'Invalid start-of-month formula';
        prevCents = formulaToCents($('budgetPrevBalance').value);
        startCents = prevCents + calcCents;
      } else {
        startCents = toCents(startParsed.value);
        prevCents = startCents - calcCents;
        if (document.activeElement !== $('budgetPrevBalance')) {
          $('budgetPrevBalance').value = centsToFixed(prevCents);
        }
      }
    } else {
      const prevParsed = evalMathFormula($('budgetPrevBalance').value);
      if (!prevParsed.ok) {
        balFormulaErr = 'Invalid last-month formula';
        prevCents = 0;
        startCents = calcCents;
      } else {
        prevCents = toCents(prevParsed.value);
        startCents = prevCents + calcCents;
        if (document.activeElement !== $('budgetStartBalance')) {
          $('budgetStartBalance').value = centsToFixed(startCents);
        }
      }
    }

    let activityCents = 0;
    let curBucket = null;
    if (ctx.mode === 'edit-item' && ctx.budgetId) {
      curBucket = snap.bucketsById?.get(ctx.budgetId) || null;
      if (curBucket) activityCents = curBucket.activityCents;
    }

    const incPct = formatIncomePct(calcCents, snap.manualIncomeCents);
    const liveCents = startCents + activityCents;
    const noteText = balFormulaErr || note;
    $('budgetAllocPreview').innerHTML = `
      <div><span>Monthly allocation</span><strong class="tabular">${formatMoneyCents(calcCents)}${incPct ? ` (${incPct} of income)` : ''}</strong></div>
      <div><span>Start of month (${escapeHtml(formatMonthLabel(snap.ym, true))})</span><strong class="tabular">${formatMoneyCents(startCents)}</strong></div>
      <div><span>Live balance</span><strong class="tabular ${liveCents < 0 ? 'expense-txt' : liveCents > 0 ? 'income-txt' : ''}">${formatMoneyCents(liveCents)}</strong></div>
      <div class="hint-text${balFormulaErr || !allocParsed.ok ? ' expense-txt' : ''}">${escapeHtml(noteText)}${activityCents !== 0 ? ` · Month txns: ${formatMoneyCents(activityCents, { showSign: true })}` : ''}</div>
    `;

    // Live 3-month spend history (total + direct breakdown when sub-budgets exist, excl. transfers)
    const spendBox = $('budgetSpendHistoryBox');
    if (curBucket && curBucket.spendHistory && curBucket.spendHistory.length) {
      spendBox.hidden = false;
      spendBox.innerHTML = formatBudgetSpendBlockHtml(curBucket, { forModal: true, calcCents });
    } else {
      spendBox.hidden = true;
      spendBox.innerHTML = '';
    }

    // Live Goal & Bill Planner preview (also formula-capable!)
    $('budgetGoalAmountCurrency').textContent = cur;
    $('budgetGoalSpendCurrency').textContent = cur;
    const goalDate = $('budgetGoalDate').value || '';
    const goalAmountCents = Math.max(0, formulaToCents($('budgetGoalAmount').value));
    const goalMonthlySpendCents = Math.max(0, formulaToCents($('budgetGoalSpend').value));
    $('budgetClearGoalBtn').hidden = !goalDate && !$('budgetGoalAmount').value.trim() && !$('budgetGoalSpend').value.trim();

    const goalBox = $('budgetGoalPreview');
    const goal = computeBudgetGoal({
      goalDate,
      goalAmountCents,
      goalMonthlySpendCents,
      monthlyAllocCents: calcCents,
      liveCents,
      ym: snap.ym
    });

    if (!goal) {
      goalBox.hidden = true;
      goalBox.innerHTML = '';
      return;
    }

    const rows = [];
    if (goal.hasDate) {
      const dueCls = goal.urgency === 'urgent' || goal.urgency === 'next' ? 'expense-txt' : goal.isMet ? 'income-txt' : '';
      const spanTxt = `${formatMonthLabel(snap.ym, true)} 1 → ${formatMonthLabel(goal.goalYm, true)} 1`;
      rows.push(`<div><span>Target month (${escapeHtml(spanTxt)})</span><strong class="${dueCls}">${escapeHtml(goal.dateLabel)}</strong></div>`);
    }
    if (goal.hasAmount) {
      const rawMonthsTxt = goal.goalMonthsOfBudget !== null
        ? `${fmtMonths(goal.goalMonthsOfBudget)} of budget`
        : 'Set a monthly budget';
      rows.push(`<div><span>Goal size (${formatMoneyCents(goal.goalAmountCents)})</span><strong>${escapeHtml(rawMonthsTxt)}</strong></div>`);

      if (goal.isMet) {
        rows.push('<div><span>Time to reach goal</span><strong class="income-txt">Already funded!</strong></div>');
      } else if (Number.isFinite(goal.monthsAway)) {
        const netNote = goal.goalMonthlySpendCents > 0
          ? ` (net ${formatMoneyCents(goal.netMonthlyCents)}/mo after spend)`
          : '';
        rows.push(`<div><span>Actual months away</span><strong>${escapeHtml(fmtMonths(goal.monthsAway))}${escapeHtml(netNote)}</strong></div>`);
      } else {
        rows.push('<div><span>Actual months away</span><strong class="expense-txt">Never (spend ≥ budget)</strong></div>');
      }
    }
    if (goal.hasDate && goal.hasAmount) {
      const diffCls = goal.diffCents < 0 ? 'expense-txt' : goal.diffCents > 0 ? 'income-txt' : '';
      const moDiffTxt = Number.isFinite(goal.monthsDiff)
        ? `${goal.monthsDiff >= 0 ? '+' : ''}${Number(goal.monthsDiff.toFixed(1))} mo`
        : 'never';
      rows.push(`<div><span>Diff at goal date</span><strong class="${diffCls}">${formatMoneyCents(goal.diffCents, { showSign: true })} (${escapeHtml(moDiffTxt)})</strong></div>`);
      if (goal.idealMonthlyCents !== null && goal.diffCents < 0) {
        const extra = goal.idealMonthlyCents - calcCents;
        rows.push(`<div class="hint-text">Ideal budget to hit goal on time: <strong>${formatMoneyCents(goal.idealMonthlyCents)}/mo</strong> (${formatMoneyCents(extra, { showSign: true })}/mo)</div>`);
      }
    }

    goalBox.hidden = false;
    goalBox.innerHTML = rows.join('');
  }

  function updateSubBudgetPreview() {
    const ctx = CPL.state.budgetEdit;
    if (!ctx || (ctx.mode !== 'add-subbudget' && ctx.mode !== 'edit-subbudget')) return;
    const snap = CPL.state.budgetEditSnapshot || computeBudgetSnapshot(CPL.state.budgetMonth || currentMonthISO());
    const curSb = ctx.mode === 'edit-subbudget' && ctx.subBudgetId
      ? snap.subBudgetsById?.get(ctx.subBudgetId) || null
      : null;

    const spendBox = $('subBudgetSpendHistoryBox');
    if (curSb && curSb.spendHistory && curSb.spendHistory.length) {
      spendBox.hidden = false;
      spendBox.innerHTML = formatSpendHistoryHtml(curSb.spendHistory, 'Sub-budget spent (net, excl. transfers):', { compactZero: false, showBar: false });
    } else {
      spendBox.hidden = true;
      spendBox.innerHTML = '';
    }

    const goalDate = $('subBudgetGoalDate').value || '';
    $('subBudgetClearGoalBtn').hidden = !goalDate;
    const goalBox = $('subBudgetGoalPreview');
    const goal = goalDate ? computeBudgetGoal({ goalDate, ym: snap.ym }) : null;
    if (!goal || !goal.hasDate) {
      goalBox.hidden = true;
      goalBox.innerHTML = '';
      return;
    }
    const dueCls = goal.urgency === 'urgent' || goal.urgency === 'next' ? 'expense-txt' : '';
    const spanTxt = `${formatMonthLabel(snap.ym, true)} 1 → ${formatMonthLabel(goal.goalYm, true)} 1`;
    goalBox.hidden = false;
    goalBox.innerHTML = `<div><span>Target month (${escapeHtml(spanTxt)})</span><strong class="${dueCls}">${escapeHtml(goal.dateLabel)}</strong></div>`;
  }

  function openBudgetItemModal({ mode, catId = '', subId = '', budgetId = '', subBudgetId = '' }) {
    const { state, idx } = CPL;
    const ym = state.budgetMonth || currentMonthISO();
    const snap = computeBudgetSnapshot(ym);
    state.budgetEdit = { mode, catId, subId, budgetId, subBudgetId };
    state.budgetEditSnapshot = snap;
    balanceAnchor = 'prev';
    resetBudgetDeleteConfirm();

    const isEdit = mode.startsWith('edit-');
    const isItem = mode === 'add-item' || mode === 'edit-item';
    const isSubBudget = mode === 'add-subbudget' || mode === 'edit-subbudget';
    const cat = idx.categoriesById.get(catId);
    const sub = idx.subcategoriesById.get(subId);
    const bud = idx.budgetsById.get(budgetId);
    const sbud = idx.subBudgetsById.get(subBudgetId);

    const titles = {
      'add-cat': 'Add Category',
      'edit-cat': 'Edit Category',
      'add-sub': 'Add Sub-category',
      'edit-sub': 'Edit Sub-category',
      'add-item': 'Add Budget Item',
      'edit-item': 'Edit Budget Item',
      'add-subbudget': 'Add Sub-budget Item',
      'edit-subbudget': 'Edit Sub-budget Item'
    };
    $('budgetModalTitle').textContent = titles[mode] || 'Budget';
    const parentHint = $('budgetParentHint');
    if (mode === 'add-sub' || mode === 'edit-sub') {
      parentHint.hidden = false;
      parentHint.textContent = cat ? `Under category: ${cat.name}` : '';
    } else if (isSubBudget) {
      const parentBud = idx.budgetsById.get(sbud?.budgetId || budgetId);
      parentHint.hidden = !parentBud;
      parentHint.textContent = parentBud
        ? `Sub-budget under "${parentBud.name}" (tags transactions, tracks net spent & date-only goal)`
        : '';
    } else {
      parentHint.hidden = true;
      parentHint.textContent = '';
    }

    $('budgetNameLabel').textContent =
      mode === 'add-cat' || mode === 'edit-cat'
        ? 'Category Name'
        : mode === 'add-sub' || mode === 'edit-sub'
          ? 'Sub-category Name'
          : isSubBudget
            ? 'Sub-budget Name'
            : 'Budget Item Name';

    $('budgetItemName').placeholder =
      mode === 'add-cat' || mode === 'edit-cat'
        ? 'e.g. Housing, Food, Savings'
        : mode === 'add-sub' || mode === 'edit-sub'
          ? 'e.g. Utilities, Groceries, Vehicle'
          : isSubBudget
            ? 'e.g. Registration, Tyres, Annual Fee'
            : 'e.g. Electricity, Car Insurance, Supermarket';

    const target = mode === 'edit-cat'
      ? cat
      : mode === 'edit-sub'
        ? sub
        : mode === 'edit-item'
          ? bud
          : mode === 'edit-subbudget'
            ? sbud
            : null;
    $('budgetItemName').value = target?.name || '';
    $('budgetItemDesc').value = target?.description || '';

    $('budgetAllocFields').hidden = !isItem;
    $('subBudgetFields').hidden = !isSubBudget;
    if (isItem) {
      // Populate Category › Sub-category dropdown grouped by Category so items can be moved cleanly
      const subSelect = $('budgetItemSubcategory');
      subSelect.innerHTML = '';
      const selectedSubId = bud?.subcategoryId || subId;
      for (const c of state.categories) {
        const subs = CPL.db.getSubcategoriesForCat(c.id);
        if (!subs.length) continue;
        const grp = document.createElement('optgroup');
        grp.label = c.name;
        for (const s of subs) {
          const opt = document.createElement('option');
          opt.value = s.id;
          opt.textContent = s.name;
          grp.appendChild(opt);
        }
        subSelect.appendChild(grp);
      }
      subSelect.value = selectedSubId;

      const accountOptions = CPL.db.getOrderedAccounts().map((a) => ({ value: a.id, label: a.name }));
      setSelectOptions($('budgetItemAccount'), accountOptions, {
        value: bud?.accountId || accountOptions[0]?.value || CPL.db.getDefaultAccountId()
      });
      const allocType = bud?.allocType || 'fixed';
      $('budgetAllocType').value = allocType;
      $('budgetAllocPeriod').value = bud?.allocPeriod || 'month';
      $('budgetAllocValue').value = allocType === 'fixed'
        ? (bud?.allocCents ? centsToFixed(bud.allocCents) : '')
        : (bud?.allocPct ? String(bud.allocPct) : '');
      const prevCents = bud ? getPrevBalanceCents(ym, bud) : 0;
      $('budgetPrevBalance').value = prevCents ? centsToFixed(prevCents) : '';
      $('budgetPrevLabel').textContent = 'End of Last Month';
      $('budgetStartLabel').textContent = `Start of ${formatMonthLabel(ym, true)}`;

      // Populate Goal & Bill Planner fields
      $('budgetGoalDate').value = bud?.goalDate || '';
      $('budgetGoalAmount').value = bud?.goalAmountCents ? centsToFixed(bud.goalAmountCents) : '';
      $('budgetGoalSpend').value = bud?.goalMonthlySpendCents ? centsToFixed(bud.goalMonthlySpendCents) : '';
      $('budgetItemHighlighted').checked = Boolean(bud?.highlighted);
      updateBudgetAllocPreview('prev');
    } else if (isSubBudget) {
      // Populate Parent Budget Item dropdown grouped by Category › Sub-category so sub-budgets can be moved cleanly
      const parentSelect = $('subBudgetParentBudget');
      parentSelect.innerHTML = '';
      const selectedBudgetId = sbud?.budgetId || budgetId;
      for (const c of state.categories) {
        for (const s of CPL.db.getSubcategoriesForCat(c.id)) {
          const items = CPL.db.getBudgetsForSub(s.id);
          if (!items.length) continue;
          const grp = document.createElement('optgroup');
          grp.label = `${c.name} › ${s.name}`;
          for (const b of items) {
            const opt = document.createElement('option');
            opt.value = b.id;
            opt.textContent = b.name;
            grp.appendChild(opt);
          }
          parentSelect.appendChild(grp);
        }
      }
      parentSelect.value = selectedBudgetId;
      $('subBudgetGoalDate').value = sbud?.goalDate || '';
      $('subBudgetHighlighted').checked = Boolean(sbud?.highlighted);
      updateSubBudgetPreview();
    }

    $('deleteBudgetItemBtn').hidden = !isEdit;
    $('budgetAddSubBudgetBtn').hidden = mode !== 'edit-item';
    $('budgetViewTxBtn').hidden = !isEdit;

    openDialog($('budgetDialog'));
    $('budgetItemName').focus({ preventScroll: true });
  }

  async function handleBudgetItemSave(e) {
    e.preventDefault();
    const { state, idx, db } = CPL;
    const ctx = state.budgetEdit;
    if (!ctx) return;

    const name = $('budgetItemName').value.trim();
    if (!name) return $('budgetItemName').focus();
    const description = $('budgetItemDesc').value.trim();
    const ym = state.budgetMonth || currentMonthISO();
    const isEdit = ctx.mode.startsWith('edit-');

    const hasDup = (list, excludeId = '') =>
      list.some((x) => x.id !== excludeId && x.name.toLowerCase() === name.toLowerCase());

    let toastMsg = `${isEdit ? 'Updated' : 'Added'} "${name}"`;
    let saved = true;

    if (ctx.mode === 'add-cat') {
      if (hasDup(state.categories)) return showToast('Category already exists');
      const rec = { id: generateId('cat'), name, description, sortOrder: state.categories.length };
      state.categories.push(rec);
      state.settings.budgetsCustomized = true;
      db.rebuildIndexes();
      saved = await db.runAtomic(['categories', 'settings'], (tx) => {
        tx.objectStore('categories').put(rec);
        tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
      });
    } else if (ctx.mode === 'edit-cat') {
      const cat = idx.categoriesById.get(ctx.catId);
      if (!cat) return;
      if (hasDup(state.categories, cat.id)) return showToast('Category already exists');
      cat.name = name;
      cat.description = description;
      state.settings.budgetsCustomized = true;
      db.rebuildIndexes();
      saved = await db.runAtomic(['categories', 'settings'], (tx) => {
        tx.objectStore('categories').put(cat);
        tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
      });
    } else if (ctx.mode === 'add-sub') {
      const siblings = db.getSubcategoriesForCat(ctx.catId);
      if (hasDup(siblings)) return showToast('Sub-category already exists');
      const rec = { id: generateId('sub'), categoryId: ctx.catId, name, description, sortOrder: siblings.length };
      state.subcategories.push(rec);
      state.settings.budgetsCustomized = true;
      db.rebuildIndexes();
      saved = await db.runAtomic(['subcategories', 'settings'], (tx) => {
        tx.objectStore('subcategories').put(rec);
        tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
      });
    } else if (ctx.mode === 'edit-sub') {
      const sub = idx.subcategoriesById.get(ctx.subId);
      if (!sub) return;
      if (hasDup(db.getSubcategoriesForCat(sub.categoryId), sub.id)) return showToast('Sub-category already exists');
      sub.name = name;
      sub.description = description;
      state.settings.budgetsCustomized = true;
      db.rebuildIndexes();
      saved = await db.runAtomic(['subcategories', 'settings'], (tx) => {
        tx.objectStore('subcategories').put(sub);
        tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
      });
    } else if (ctx.mode === 'add-item' || ctx.mode === 'edit-item') {
      const targetSubId = $('budgetItemSubcategory').value || ctx.subId;
      const targetSub = idx.subcategoriesById.get(targetSubId);
      if (!targetSub) return showToast('Select a valid sub-category');
      const siblings = db.getBudgetsForSub(targetSubId);
      const accountId = $('budgetItemAccount').value || db.getDefaultAccountId();
      const allocType = ['fixed', 'pct_income', 'pct_remainder'].includes($('budgetAllocType').value)
        ? $('budgetAllocType').value
        : 'fixed';
      const allocPeriod = ['week', 'month', 'year'].includes($('budgetAllocPeriod').value)
        ? $('budgetAllocPeriod').value
        : 'month';

      // Validate all formula inputs before saving so syntax errors never silently save as $0
      const allocParsed = evalMathFormula($('budgetAllocValue').value);
      if (!allocParsed.ok) {
        showToast('Check allocation formula syntax');
        return $('budgetAllocValue').focus();
      }
      const prevParsed = evalMathFormula($('budgetPrevBalance').value);
      const startParsed = evalMathFormula($('budgetStartBalance').value);
      if (balanceAnchor === 'start' && !startParsed.ok) {
        showToast('Check start-of-month formula syntax');
        return $('budgetStartBalance').focus();
      }
      if (balanceAnchor !== 'start' && !prevParsed.ok) {
        showToast('Check end-of-last-month formula syntax');
        return $('budgetPrevBalance').focus();
      }
      const goalAmtParsed = evalMathFormula($('budgetGoalAmount').value);
      if (!goalAmtParsed.ok) {
        showToast('Check goal amount formula syntax');
        return $('budgetGoalAmount').focus();
      }
      const goalSpendParsed = evalMathFormula($('budgetGoalSpend').value);
      if (!goalSpendParsed.ok) {
        showToast('Check monthly spend formula syntax');
        return $('budgetGoalSpend').focus();
      }

      const rawVal = Math.max(0, allocParsed.value);
      const allocCents = allocType === 'fixed' ? toCents(rawVal) : 0;
      const allocPct = allocType === 'fixed' ? 0 : Math.round(rawVal * 100) / 100;

      // Compute monthly allocation to derive prevCents cleanly if Start of Month was edited
      const snap = state.budgetEditSnapshot || computeBudgetSnapshot(ym);
      const { monthlyCents } = computeItemMonthlyCents({
        snap,
        allocType,
        allocPeriod,
        allocCents,
        allocPct,
        excludeBudgetId: ctx.mode === 'edit-item' ? ctx.budgetId : ''
      });

      const prevCents = balanceAnchor === 'start'
        ? toCents(startParsed.value) - monthlyCents
        : toCents(prevParsed.value);
      const goalDate = /^\d{4}-\d{2}-\d{2}$/.test($('budgetGoalDate').value) ? $('budgetGoalDate').value : '';
      const goalAmountCents = Math.max(0, toCents(goalAmtParsed.value));
      const goalMonthlySpendCents = Math.max(0, toCents(goalSpendParsed.value));
      const highlighted = Boolean($('budgetItemHighlighted').checked);

      let bud;
      const movedTxs = [];
      if (ctx.mode === 'add-item') {
        if (hasDup(state.budgets)) {
          showToast(`Budget item "${name}" already exists (names must be unique)`);
          return $('budgetItemName').focus();
        }
        bud = {
          id: generateId('bud'),
          subcategoryId: targetSubId,
          accountId,
          name,
          description,
          allocType,
          allocPeriod,
          allocCents,
          allocPct,
          defaultPrevCents: 0,
          goalDate,
          goalAmountCents,
          goalMonthlySpendCents,
          highlighted,
          sortOrder: siblings.length
        };
        state.budgets.push(bud);
      } else {
        bud = idx.budgetsById.get(ctx.budgetId);
        if (!bud) return;
        if (hasDup(state.budgets, bud.id)) {
          showToast(`Budget item "${name}" already exists (names must be unique)`);
          return $('budgetItemName').focus();
        }
        const movedSub = bud.subcategoryId !== targetSubId;
        Object.assign(bud, {
          name, description, accountId, allocType, allocPeriod, allocCents, allocPct,
          goalDate, goalAmountCents, goalMonthlySpendCents, highlighted
        });
        if (movedSub) {
          bud.subcategoryId = targetSubId;
          bud.sortOrder = siblings.length;
          // Keep existing transactions linked to this budget item consistent with its new Category & Sub-category
          for (const t of state.transactions) {
            if (t.budgetId === bud.id) {
              t.categoryId = targetSub.categoryId;
              t.subcategoryId = targetSubId;
              movedTxs.push(t);
            }
          }
          const destCat = idx.categoriesById.get(targetSub.categoryId);
          const destLabel = destCat ? `${destCat.name} › ${targetSub.name}` : targetSub.name;
          const txNote = movedTxs.length ? ` (${movedTxs.length} txn${movedTxs.length === 1 ? '' : 's'} updated)` : '';
          toastMsg = `Moved "${name}" to ${destLabel}${txNote}`;
        }
      }

      let monthRec = null;
      if (isEdit || prevCents !== 0) {
        monthRec = getOrCreateMonthRecord(ym);
        monthRec.prevBalancesCents[bud.id] = prevCents;
      }

      state.settings.budgetsCustomized = true;
      db.rebuildIndexes();
      const stores = movedTxs.length ? ['budgets', 'months', 'transactions', 'settings'] : ['budgets', 'months', 'settings'];
      saved = await db.runAtomic(stores, (tx) => {
        tx.objectStore('budgets').put(bud);
        if (monthRec) tx.objectStore('months').put(monthRec);
        for (const t of movedTxs) tx.objectStore('transactions').put(t);
        tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
      });
    } else if (ctx.mode === 'add-subbudget' || ctx.mode === 'edit-subbudget') {
      const targetBudgetId = $('subBudgetParentBudget').value || ctx.budgetId;
      const targetBud = idx.budgetsById.get(targetBudgetId);
      if (!targetBud) return showToast('Select a valid parent budget item');
      const targetSub = idx.subcategoriesById.get(targetBud.subcategoryId);
      const siblings = db.getSubBudgetsForBudget(targetBudgetId);
      const goalDate = /^\d{4}-\d{2}-\d{2}$/.test($('subBudgetGoalDate').value) ? $('subBudgetGoalDate').value : '';
      const highlighted = Boolean($('subBudgetHighlighted').checked);

      let sbud;
      const movedTxs = [];
      if (ctx.mode === 'add-subbudget') {
        if (hasDup(siblings)) {
          showToast(`Sub-budget "${name}" already exists under "${targetBud.name}"`);
          return $('budgetItemName').focus();
        }
        sbud = {
          id: generateId('sbud'),
          budgetId: targetBudgetId,
          name,
          description,
          goalDate,
          highlighted,
          sortOrder: siblings.length
        };
        state.subbudgets.push(sbud);
        state.budgetCollapsedSubBudgetIds.delete(targetBudgetId);
      } else {
        sbud = idx.subBudgetsById.get(ctx.subBudgetId);
        if (!sbud) return;
        if (hasDup(siblings, sbud.id)) {
          showToast(`Sub-budget "${name}" already exists under "${targetBud.name}"`);
          return $('budgetItemName').focus();
        }
        const movedBudget = sbud.budgetId !== targetBudgetId;
        Object.assign(sbud, { name, description, goalDate, highlighted });
        if (movedBudget) {
          sbud.budgetId = targetBudgetId;
          sbud.sortOrder = siblings.length;
          state.budgetCollapsedSubBudgetIds.delete(targetBudgetId);
          for (const t of state.transactions) {
            if (t.subBudgetId === sbud.id) {
              t.budgetId = targetBud.id;
              t.subcategoryId = targetBud.subcategoryId || '';
              t.categoryId = targetSub ? targetSub.categoryId : '';
              movedTxs.push(t);
            }
          }
          const txNote = movedTxs.length ? ` (${movedTxs.length} txn${movedTxs.length === 1 ? '' : 's'} updated)` : '';
          toastMsg = `Moved "${name}" to ${targetBud.name}${txNote}`;
        }
      }

      state.settings.budgetsCustomized = true;
      db.rebuildIndexes();
      const stores = movedTxs.length ? ['subbudgets', 'transactions', 'settings'] : ['subbudgets', 'settings'];
      saved = await db.runAtomic(stores, (tx) => {
        tx.objectStore('subbudgets').put(sbud);
        for (const t of movedTxs) tx.objectStore('transactions').put(t);
        tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
      });
    }

    CPL.app.renderFilterDropdowns();
    CPL.app.renderAll();
    closeDialog($('budgetDialog'));
    if (saved) showToast(toastMsg);
  }

  // Atomic referential delete: cleans up child records and detaches linked transactions cleanly
  async function handleBudgetItemDelete() {
    const { state, idx, db } = CPL;
    const ctx = state.budgetEdit;
    if (!ctx || !ctx.mode.startsWith('edit-')) return;

    if (!state.confirmingBudgetDelete) {
      state.confirmingBudgetDelete = true;
      const btn = $('deleteBudgetItemBtn');
      const linkedTxCount = state.transactions.filter((t) =>
        ctx.mode === 'edit-cat'
          ? t.categoryId === ctx.catId
          : ctx.mode === 'edit-sub'
            ? t.subcategoryId === ctx.subId
            : ctx.mode === 'edit-subbudget'
              ? t.subBudgetId === ctx.subBudgetId
              : t.budgetId === ctx.budgetId
      ).length;
      const suffix = linkedTxCount ? ` (${linkedTxCount} txns)` : '';
      btn.textContent = `Confirm delete${suffix}?`;
      btn.className = 'btn btn-danger-solid';
      return;
    }

    const removedSubIds = new Set();
    const removedBudgetIds = new Set();
    const removedSubBudgetIds = new Set();
    let removedName = '';

    if (ctx.mode === 'edit-cat') {
      const cat = idx.categoriesById.get(ctx.catId);
      if (!cat) return;
      removedName = cat.name;
      for (const s of db.getSubcategoriesForCat(cat.id)) {
        removedSubIds.add(s.id);
        for (const b of db.getBudgetsForSub(s.id)) {
          removedBudgetIds.add(b.id);
          for (const sb of db.getSubBudgetsForBudget(b.id)) removedSubBudgetIds.add(sb.id);
        }
      }
      state.categories = state.categories.filter((c) => c.id !== cat.id);
      state.subcategories = state.subcategories.filter((s) => !removedSubIds.has(s.id));
      state.budgets = state.budgets.filter((b) => !removedBudgetIds.has(b.id));
      state.subbudgets = state.subbudgets.filter((sb) => !removedSubBudgetIds.has(sb.id));
      state.budgetCollapsedCatIds.delete(cat.id);
    } else if (ctx.mode === 'edit-sub') {
      const sub = idx.subcategoriesById.get(ctx.subId);
      if (!sub) return;
      removedName = sub.name;
      removedSubIds.add(sub.id);
      for (const b of db.getBudgetsForSub(sub.id)) {
        removedBudgetIds.add(b.id);
        for (const sb of db.getSubBudgetsForBudget(b.id)) removedSubBudgetIds.add(sb.id);
      }
      state.subcategories = state.subcategories.filter((s) => s.id !== sub.id);
      state.budgets = state.budgets.filter((b) => !removedBudgetIds.has(b.id));
      state.subbudgets = state.subbudgets.filter((sb) => !removedSubBudgetIds.has(sb.id));
    } else if (ctx.mode === 'edit-subbudget') {
      const sbud = idx.subBudgetsById.get(ctx.subBudgetId);
      if (!sbud) return;
      removedName = sbud.name;
      removedSubBudgetIds.add(sbud.id);
      state.subbudgets = state.subbudgets.filter((sb) => sb.id !== sbud.id);
    } else {
      const bud = idx.budgetsById.get(ctx.budgetId);
      if (!bud) return;
      removedName = bud.name;
      removedBudgetIds.add(bud.id);
      for (const sb of db.getSubBudgetsForBudget(bud.id)) removedSubBudgetIds.add(sb.id);
      state.budgets = state.budgets.filter((b) => b.id !== bud.id);
      state.subbudgets = state.subbudgets.filter((sb) => !removedSubBudgetIds.has(sb.id));
      state.budgetCollapsedSubBudgetIds.delete(bud.id);
    }

    // Detach any transactions pointing to deleted records & scrub deleted budgetIds from months
    const modifiedTxs = [];
    for (const t of state.transactions) {
      let dirty = false;
      if (ctx.mode === 'edit-cat' && t.categoryId === ctx.catId) {
        t.categoryId = '';
        t.subcategoryId = '';
        t.budgetId = '';
        t.subBudgetId = '';
        dirty = true;
      } else if (removedSubIds.has(t.subcategoryId)) {
        t.subcategoryId = '';
        t.budgetId = '';
        t.subBudgetId = '';
        dirty = true;
      } else if (removedBudgetIds.has(t.budgetId)) {
        t.budgetId = '';
        t.subBudgetId = '';
        dirty = true;
      } else if (removedSubBudgetIds.has(t.subBudgetId)) {
        // Keep parent budgetId/subcategoryId/categoryId intact when deleting a sub-budget!
        t.subBudgetId = '';
        dirty = true;
      }
      if (dirty) modifiedTxs.push(t);
    }

    const modifiedMonths = [];
    for (const m of state.months) {
      let dirty = false;
      for (const bid of removedBudgetIds) {
        if (m.prevBalancesCents && bid in m.prevBalancesCents) {
          delete m.prevBalancesCents[bid];
          dirty = true;
        }
      }
      if (dirty) modifiedMonths.push(m);
    }

    state.settings.budgetsCustomized = true;
    db.rebuildIndexes();
    const saved = await db.runAtomic(['categories', 'subcategories', 'budgets', 'subbudgets', 'months', 'transactions', 'settings'], (tx) => {
      if (ctx.mode === 'edit-cat') tx.objectStore('categories').delete(ctx.catId);
      for (const sid of removedSubIds) tx.objectStore('subcategories').delete(sid);
      for (const bid of removedBudgetIds) tx.objectStore('budgets').delete(bid);
      for (const sbid of removedSubBudgetIds) tx.objectStore('subbudgets').delete(sbid);
      for (const m of modifiedMonths) tx.objectStore('months').put(m);
      for (const t of modifiedTxs) tx.objectStore('transactions').put(t);
      tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true });
    });

    CPL.app.renderFilterDropdowns();
    CPL.app.renderAll();
    closeDialog($('budgetDialog'));
    if (saved) showToast(`Removed "${removedName}"`);
  }

  function jumpToBucketTransactions() {
    const { state } = CPL;
    const ctx = state.budgetEdit;
    if (!ctx) return;
    const ym = state.budgetMonth || currentMonthISO();
    const { from, to } = monthDateBounds(ym);

    state.filters = {
      query: '',
      accountIds: [],
      includeCovered: true,
      categoryIds: ctx.mode === 'edit-cat' && ctx.catId ? [ctx.catId] : [],
      subcategoryIds: ctx.mode === 'edit-sub' && ctx.subId ? [ctx.subId] : [],
      budgetIds: ctx.mode === 'edit-item' && ctx.budgetId ? [ctx.budgetId] : [],
      subBudgetIds: ctx.mode === 'edit-subbudget' && ctx.subBudgetId ? [ctx.subBudgetId] : [],
      type: '',
      highlight: '',
      dateFrom: from,
      dateTo: to
    };
    state.txVisibleLimit = CPL.config.PAGE_SIZE;
    $('searchInput').value = '';
    $('filterBudgetItemSearch').value = '';
    $('filterType').value = '';
    $('filterHighlight').value = '';
    $('filterDateFrom').value = from;
    $('filterDateTo').value = to;
    CPL.app.renderFilterDropdowns();
    $('filtersPanel').hidden = false;
    $('toggleFiltersBtn').setAttribute('aria-expanded', 'true');
    closeDialog($('budgetDialog'));
    CPL.app.switchView('transactions', { resetScroll: true });
  }

  CPL.budget = {
    getBudgetViewMode,
    getVisibleBudgetGroupIds,
    computeBudgetGoal,
    computeBudgetSnapshot,
    formatAllocBadge,
    updateRolloverButtonUI,
    resetRolloverConfirm,
    rolloverFromPrevMonth,
    setMonthlyIncome,
    renderBudgets,
    renderBudgetList,
    renderBudgetChart,
    renderBudgetAccounts,
    resetBudgetDeleteConfirm,
    updateBudgetAllocPreview,
    updateSubBudgetPreview,
    openBudgetItemModal,
    handleBudgetItemSave,
    handleBudgetItemDelete,
    jumpToBucketTransactions
  };
})();
