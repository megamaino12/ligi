'use strict';

const RSVG_ADMINS_METADATA = [
  { tag: 'R', name: 'Admin R', role: 'Operations', badgeColor: '#ef4444' },
  { tag: 'S', name: 'Admin S', role: 'Settlements', badgeColor: '#0ea5e9' },
  { tag: 'V', name: 'Admin V', role: 'Verification', badgeColor: '#a855f7' },
  { tag: 'G', name: 'Admin G', role: 'Growth', badgeColor: '#10b981' }
];

const EXTRA_ADMIN_PALETTE = [
  { role: 'Treasury', badgeColor: '#f59e0b' },
  { role: 'Compliance', badgeColor: '#ec4899' },
  { role: 'Accounts', badgeColor: '#14b8a6' },
  { role: 'Payments', badgeColor: '#6366f1' },
  { role: 'Desk Lead', badgeColor: '#84cc16' },
  { role: 'Support', badgeColor: '#f97316' }
];

const KNOWN_ADMIN_METADATA = new Map([
  ...RSVG_ADMINS_METADATA.map(item => [item.tag, item]),
  ['D', { tag: 'D', name: 'Admin D', role: 'Settlements', badgeColor: '#10b981' }],
  ['K', { tag: 'K', name: 'Admin K', role: 'Verification', badgeColor: '#0ea5e9' }],
  ['B', { tag: 'B', name: 'Admin B', role: 'Treasury', badgeColor: '#f59e0b' }],
  ['L', { tag: 'L', name: 'Admin L', role: 'Payments', badgeColor: '#6366f1' }],
  ['Z', { tag: 'Z', name: 'Admin Z', role: 'Compliance', badgeColor: '#ec4899' }],
  ['A', { tag: 'A', name: 'Admin A', role: 'Accounts', badgeColor: '#14b8a6' }]
]);

function resolveAdminMetadata(rawTag) {
  const tag = String(rawTag || '').trim().toUpperCase();
  if (KNOWN_ADMIN_METADATA.has(tag)) {
    return { ...KNOWN_ADMIN_METADATA.get(tag) };
  }
  let hash = 0;
  for (let i = 0; i < tag.length; i += 1) {
    hash = (hash * 31 + tag.charCodeAt(i)) % EXTRA_ADMIN_PALETTE.length;
  }
  const palette = EXTRA_ADMIN_PALETTE[Math.abs(hash) % EXTRA_ADMIN_PALETTE.length];
  return { tag, name: `Admin ${tag}`, role: palette.role, badgeColor: palette.badgeColor };
}

function buildAdminsMetadata(tags) {
  if (!Array.isArray(tags) || tags.length === 0) {
    return [...RSVG_ADMINS_METADATA];
  }
  const normalized = [];
  const seen = new Set();
  for (const raw of tags) {
    const t = String(raw || '').trim().toUpperCase();
    if (/^[A-Z0-9]{1,3}$/.test(t) && !seen.has(t)) {
      seen.add(t);
      normalized.push(t);
    }
  }
  if (normalized.length === 0) return [...RSVG_ADMINS_METADATA];
  // Preserve default R, S, V, G ordering for the standard 4 tags while respecting additions/removals
  const defaultOrder = ['R', 'S', 'V', 'G'].filter(t => seen.has(t));
  const extraOrder = normalized.filter(t => !['R', 'S', 'V', 'G'].includes(t));
  const finalTags = [...defaultOrder, ...extraOrder];
  return finalTags.map((tag, idx) => {
    if (KNOWN_ADMIN_METADATA.has(tag)) return { ...KNOWN_ADMIN_METADATA.get(tag) };
    const palette = EXTRA_ADMIN_PALETTE[idx % EXTRA_ADMIN_PALETTE.length];
    return { tag, name: `Admin ${tag}`, role: palette.role, badgeColor: palette.badgeColor };
  });
}

const LEADERBOARD_START_DATE = '2026-11-07';
const WRAPPED_DEFAULT_YEAR = 2026;
const WRAPPED_CACHE_TTL_MS = 5 * 60 * 1000;

function resolveWrappedExpiresAt(year, overrideIso = null) {
  const candidate = overrideIso || process.env.ADMIN_WRAPPED_EXPIRES_AT;
  if (candidate) {
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(`${year + 1}-01-15T23:59:59.999+03:00`);
}

function createAdminLeaderboard(models = {}, options = {}) {
  const { Transaction, User } = models;
  const nowFn = options.now || (() => new Date());
  const getAdminTagsFn = typeof options.getAdminTags === 'function' ? options.getAdminTags : null;
  const wrappedExpiresAtOverride = options.wrappedExpiresAt || null;
  const wrappedCache = new Map();

  function invalidateWrappedCache() {
    wrappedCache.clear();
  }

  /**
   * Formats a Date object to YYYY-MM-DD in East Africa Time (UTC+3)
   */
  function getEatDateKey(date = nowFn()) {
    const eatDate = new Date(date.getTime() + 3 * 60 * 60 * 1000);
    const y = eatDate.getUTCFullYear();
    const m = String(eatDate.getUTCMonth() + 1).padStart(2, '0');
    const d = String(eatDate.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * Parse date or default to today in EAT (clamping to >= 2026-11-07)
   */
  function resolveTargetDate(inputDate) {
    let dateStr = String(inputDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      dateStr = getEatDateKey(nowFn());
    }
    // Beginning with today 7th November: clamp to 2026-11-07 if before
    if (dateStr < LEADERBOARD_START_DATE) {
      dateStr = LEADERBOARD_START_DATE;
    }
    return dateStr;
  }

  /**
   * Calculates the daily leadership board for RSVG admins on the given date (24h window),
   * strictly for completed deposits (type === 'deposit', status === 'completed')
   * created within that 24-hour day, refreshing at 12:00 AM midnight EAT.
   */
  async function getDailyLeaderboard(targetDateStr, customTags = null) {
    const dateStr = resolveTargetDate(targetDateStr);
    const configuredTags = Array.isArray(customTags)
      ? customTags
      : (getAdminTagsFn ? await getAdminTagsFn() : null);
    const activeAdmins = buildAdminsMetadata(configuredTags);
    const activeTagList = activeAdmins.map(a => a.tag);

    // 24-hour day window in East Africa Time (UTC+3, no DST)
    // 12:00 AM (00:00:00.000) to 11:59:59 PM (23:59:59.999)
    const startOfDay = new Date(`${dateStr}T00:00:00.000+03:00`);
    const endOfDay = new Date(`${dateStr}T23:59:59.999+03:00`);

    let staffUserIds = new Set();
    if (User && typeof User.find === 'function') {
      try {
        const staffUsers = await User.find({ role: { $in: ['admin', 'superadmin'] } }).select('id').lean();
        if (Array.isArray(staffUsers)) {
          staffUserIds = new Set(staffUsers.map(u => Number(u.id)));
        }
      } catch (_e) {
        // Ignore if User mock is not provided in unit tests
      }
    }

    let queriedTxs = [];
    if (Transaction) {
      queriedTxs = await Transaction.find({
        type: 'deposit',
        status: 'completed',
        admin_tag: { $in: activeTagList },
        created_at: { $gte: startOfDay, $lte: endOfDay }
      }).select('id user_id type status amount admin_tag admin_tagged_at created_at').lean();
    }

    // Defensive filter: strictly completed deposits within the 24-hour window, excluding staff accounts
    const todayTxs = (queriedTxs || []).filter(t => {
      if (t.type && t.type !== 'deposit') return false;
      if (t.status && t.status !== 'completed') return false;
      if (t.user_id !== undefined && staffUserIds.has(Number(t.user_id))) return false;
      const cDate = t.created_at ? new Date(t.created_at) : null;
      return cDate && cDate >= startOfDay && cDate <= endOfDay;
    });

    const totalDayClaims = todayTxs.length;
    const totalDayVolume = todayTxs.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
    const overallAvgTicket = totalDayClaims > 0 ? Math.round(totalDayVolume / totalDayClaims) : 0;

    // Process each of the active admins for today's 24h claims
    const entries = activeAdmins.map(admin => {
      const adminTodayTxs = todayTxs.filter(t => t.admin_tag === admin.tag);
      const claimedCount = adminTodayTxs.length;
      const totalVolume = adminTodayTxs.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
      const avgTicket = claimedCount > 0 ? Math.round(totalVolume / claimedCount) : 0;
      const maxTicket = adminTodayTxs.length > 0 ? Math.max(...adminTodayTxs.map(t => Number(t.amount) || 0)) : 0;
      const minTicket = adminTodayTxs.length > 0 ? Math.min(...adminTodayTxs.map(t => Number(t.amount) || 0)) : 0;

      // Latest claim timestamp today
      const timestamps = adminTodayTxs
        .map(t => t.admin_tagged_at || t.created_at)
        .filter(Boolean)
        .map(ts => new Date(ts).getTime())
        .sort((a, b) => b - a);
      const lastClaimedAt = timestamps.length > 0 ? new Date(timestamps[0]).toISOString() : null;

      // Performance score per transaction claimed:
      // Base: 100 points per claimed completed deposit
      // Volume: 1 point for every 20 KES claimed (totalVolume * 0.05)
      const basePoints = claimedCount * 100;
      const volumePoints = Math.round(totalVolume * 0.05);
      const score = basePoints + volumePoints;

      const sharePercent = totalDayClaims > 0 ? Number(((claimedCount / totalDayClaims) * 100).toFixed(1)) : 0;
      const volumeSharePercent = totalDayVolume > 0 ? Number(((totalVolume / totalDayVolume) * 100).toFixed(1)) : 0;

      return {
        tag: admin.tag,
        name: admin.name,
        role: admin.role,
        badgeColor: admin.badgeColor,
        claimedCount,
        totalVolume,
        avgTicket,
        maxTicket,
        minTicket,
        sharePercent,
        volumeSharePercent,
        score,
        basePoints,
        volumePoints,
        lastClaimedAt
      };
    });

    // Sort entries strictly by daily claimed money (totalVolume descending), then claimedCount descending, then tag
    entries.sort((a, b) => {
      if (b.totalVolume !== a.totalVolume) return b.totalVolume - a.totalVolume;
      if (b.claimedCount !== a.claimedCount) return b.claimedCount - a.claimedCount;
      return a.tag.localeCompare(b.tag);
    });

    entries.forEach((item, index) => {
      item.rank = index + 1;
    });

    const leadingAdmin = entries[0]?.claimedCount > 0 ? entries[0].tag : null;

    return {
      success: true,
      date: dateStr,
      startDate: LEADERBOARD_START_DATE,
      serverTime: nowFn().toISOString(),
      adminTags: Array.isArray(configuredTags) && configuredTags.length > 0 ? configuredTags : activeTagList,
      totalDayClaims,
      totalDayVolume,
      overallAvgTicket,
      leadingAdmin,
      scoringFormula: 'Score = (Completed Deposit Claims × 100) + (Volume in KES × 0.05)',
      leaderboard: entries
    };
  }

  /**
   * Computes the full annual Admin Claims Wrapped summary (default: 2026) across
   * all completed deposits claimed by any admin initial in that EAT calendar year.
   * Automatically becomes inactive after the configured seasonal expiry timestamp.
   */
  async function getAnnualWrapped(yearInput = WRAPPED_DEFAULT_YEAR, customOptions = {}) {
    const parsedYear = Number.parseInt(String(yearInput || WRAPPED_DEFAULT_YEAR), 10);
    const year = Number.isInteger(parsedYear) && parsedYear >= 2024 && parsedYear <= 2100
      ? parsedYear
      : WRAPPED_DEFAULT_YEAR;

    const now = nowFn();
    const expiresAtDate = resolveWrappedExpiresAt(year, customOptions.expiresAt || wrappedExpiresAtOverride);
    const remainingMs = Math.max(0, expiresAtDate.getTime() - now.getTime());

    if (now.getTime() > expiresAtDate.getTime()) {
      return {
        success: true,
        year,
        active: false,
        expiresAt: expiresAtDate.toISOString(),
        serverTime: now.toISOString(),
        remainingMs: 0
      };
    }

    const cached = wrappedCache.get(year);
    if (!customOptions.bypassCache && cached && (now.getTime() - cached.fetchedAt) < WRAPPED_CACHE_TTL_MS) {
      return {
        ...cached.payload,
        serverTime: now.toISOString(),
        remainingMs
      };
    }

    const startOfYear = new Date(`${year}-01-01T00:00:00.000+03:00`);
    const endOfYear = new Date(`${year}-12-31T23:59:59.999+03:00`);

    let staffUserIds = new Set();
    if (User && typeof User.find === 'function') {
      try {
        const staffUsers = await User.find({ role: { $in: ['admin', 'superadmin'] } }).select('id').lean();
        if (Array.isArray(staffUsers)) {
          staffUserIds = new Set(staffUsers.map(u => Number(u.id)));
        }
      } catch (_e) {
        // Ignore if User mock is not provided in unit tests
      }
    }

    let queriedTxs = [];
    if (Transaction && typeof Transaction.find === 'function') {
      queriedTxs = await Transaction.find({
        type: 'deposit',
        status: 'completed',
        admin_tag: { $nin: [null, ''] },
        created_at: { $gte: startOfYear, $lte: endOfYear }
      }).select('id user_id type status amount admin_tag admin_tagged_at created_at').lean();
    }

    const validTxs = [];
    for (const t of (queriedTxs || [])) {
      if (t.type && t.type !== 'deposit') continue;
      if (t.status && t.status !== 'completed') continue;
      const tag = String(t.admin_tag || '').trim().toUpperCase();
      if (!tag) continue;
      if (t.user_id !== undefined && staffUserIds.has(Number(t.user_id))) continue;
      const cDate = t.created_at ? new Date(t.created_at) : null;
      if (!cDate || Number.isNaN(cDate.getTime()) || cDate < startOfYear || cDate > endOfYear) continue;
      validTxs.push({
        amount: Number(t.amount) || 0,
        tag,
        dayKey: getEatDateKey(cDate)
      });
    }

    const totalClaims = validTxs.length;
    const totalVolume = validTxs.reduce((sum, t) => sum + t.amount, 0);
    const overallAvgTicket = totalClaims > 0 ? Math.round(totalVolume / totalClaims) : 0;

    const adminStats = new Map();
    const dayStats = new Map();

    for (const tx of validTxs) {
      let a = adminStats.get(tx.tag);
      if (!a) {
        a = {
          tag: tx.tag,
          claimedCount: 0,
          totalVolume: 0,
          maxTicket: 0,
          daysActive: new Set(),
          daysLed: 0,
          bestDay: null
        };
        adminStats.set(tx.tag, a);
      }
      a.claimedCount += 1;
      a.totalVolume += tx.amount;
      if (tx.amount > a.maxTicket) a.maxTicket = tx.amount;
      a.daysActive.add(tx.dayKey);

      let d = dayStats.get(tx.dayKey);
      if (!d) {
        d = { date: tx.dayKey, totalClaims: 0, totalVolume: 0, byAdmin: new Map() };
        dayStats.set(tx.dayKey, d);
      }
      d.totalClaims += 1;
      d.totalVolume += tx.amount;
      const curDayAdmin = d.byAdmin.get(tx.tag) || { tag: tx.tag, claimedCount: 0, totalVolume: 0 };
      curDayAdmin.claimedCount += 1;
      curDayAdmin.totalVolume += tx.amount;
      d.byAdmin.set(tx.tag, curDayAdmin);
    }

    const sortedDayKeys = Array.from(dayStats.keys()).sort();
    const activeDays = sortedDayKeys.length;
    const firstClaimDate = activeDays > 0 ? sortedDayKeys[0] : null;
    const lastClaimDate = activeDays > 0 ? sortedDayKeys[activeDays - 1] : null;

    let bestSingleAdminDay = null;
    let peakPlatformDay = null;
    const dailyLeaders = [];

    for (const dateKey of sortedDayKeys) {
      const day = dayStats.get(dateKey);
      const dayEntries = Array.from(day.byAdmin.values()).sort((x, y) => {
        if (y.totalVolume !== x.totalVolume) return y.totalVolume - x.totalVolume;
        if (y.claimedCount !== x.claimedCount) return y.claimedCount - x.claimedCount;
        return x.tag.localeCompare(y.tag);
      });

      const leader = dayEntries[0];
      const runnerUp = dayEntries[1] || null;
      const leaderMeta = resolveAdminMetadata(leader.tag);

      const leaderAdmin = adminStats.get(leader.tag);
      if (leaderAdmin) {
        leaderAdmin.daysLed += 1;
      }

      for (const entry of dayEntries) {
        const entryAdmin = adminStats.get(entry.tag);
        if (entryAdmin) {
          const prevBest = entryAdmin.bestDay;
          const isBetter = !prevBest
            || entry.totalVolume > prevBest.totalVolume
            || (entry.totalVolume === prevBest.totalVolume && entry.claimedCount > prevBest.claimedCount)
            || (entry.totalVolume === prevBest.totalVolume && entry.claimedCount === prevBest.claimedCount && dateKey > prevBest.date);
          if (isBetter) {
            entryAdmin.bestDay = {
              date: dateKey,
              claimedCount: entry.claimedCount,
              totalVolume: entry.totalVolume
            };
          }
        }

        const isGlobalBest = !bestSingleAdminDay
          || entry.totalVolume > bestSingleAdminDay.totalVolume
          || (entry.totalVolume === bestSingleAdminDay.totalVolume && entry.claimedCount > bestSingleAdminDay.claimedCount)
          || (entry.totalVolume === bestSingleAdminDay.totalVolume && entry.claimedCount === bestSingleAdminDay.claimedCount && dateKey > bestSingleAdminDay.date);
        if (isGlobalBest) {
          const entryMeta = resolveAdminMetadata(entry.tag);
          bestSingleAdminDay = {
            tag: entry.tag,
            name: entryMeta.name,
            badgeColor: entryMeta.badgeColor,
            date: dateKey,
            claimedCount: entry.claimedCount,
            totalVolume: entry.totalVolume
          };
        }
      }

      const dayRecord = {
        date: dateKey,
        totalClaims: day.totalClaims,
        totalVolume: day.totalVolume,
        leadingTag: leader.tag,
        leadingName: leaderMeta.name,
        leadingBadgeColor: leaderMeta.badgeColor,
        leadingClaims: leader.claimedCount,
        leadingVolume: leader.totalVolume,
        runnerUpTag: runnerUp ? runnerUp.tag : null,
        runnerUpClaims: runnerUp ? runnerUp.claimedCount : 0,
        runnerUpVolume: runnerUp ? runnerUp.totalVolume : 0,
        activeAdminsCount: dayEntries.length
      };
      dailyLeaders.push(dayRecord);

      const isPeakPlatform = !peakPlatformDay
        || day.totalVolume > peakPlatformDay.totalVolume
        || (day.totalVolume === peakPlatformDay.totalVolume && day.totalClaims > peakPlatformDay.totalClaims)
        || (day.totalVolume === peakPlatformDay.totalVolume && day.totalClaims === peakPlatformDay.totalClaims && dateKey > peakPlatformDay.date);
      if (isPeakPlatform) {
        peakPlatformDay = dayRecord;
      }
    }

    const admins = Array.from(adminStats.values()).map(item => {
      const meta = resolveAdminMetadata(item.tag);
      const daysActiveCount = item.daysActive.size;
      const avgTicket = item.claimedCount > 0 ? Math.round(item.totalVolume / item.claimedCount) : 0;
      const volumeSharePercent = totalVolume > 0 ? Number(((item.totalVolume / totalVolume) * 100).toFixed(1)) : 0;
      const claimSharePercent = totalClaims > 0 ? Number(((item.claimedCount / totalClaims) * 100).toFixed(1)) : 0;
      const daysLedSharePercent = activeDays > 0 ? Number(((item.daysLed / activeDays) * 100).toFixed(1)) : 0;
      const avgDailyClaims = daysActiveCount > 0 ? Number((item.claimedCount / daysActiveCount).toFixed(1)) : 0;
      const avgDailyVolume = daysActiveCount > 0 ? Math.round(item.totalVolume / daysActiveCount) : 0;

      return {
        tag: item.tag,
        name: meta.name,
        role: meta.role,
        badgeColor: meta.badgeColor,
        claimedCount: item.claimedCount,
        totalVolume: item.totalVolume,
        avgTicket,
        maxTicket: item.maxTicket,
        volumeSharePercent,
        claimSharePercent,
        daysActive: daysActiveCount,
        daysLed: item.daysLed,
        daysLedSharePercent,
        avgDailyClaims,
        avgDailyVolume,
        bestDay: item.bestDay,
        rank: 0
      };
    });

    admins.sort((a, b) => {
      if (b.totalVolume !== a.totalVolume) return b.totalVolume - a.totalVolume;
      if (b.claimedCount !== a.claimedCount) return b.claimedCount - a.claimedCount;
      return a.tag.localeCompare(b.tag);
    });
    admins.forEach((item, index) => {
      item.rank = index + 1;
    });

    const topByVolume = admins.length > 0 ? admins[0] : null;
    const topByClaims = admins.length > 0
      ? [...admins].sort((a, b) => {
        if (b.claimedCount !== a.claimedCount) return b.claimedCount - a.claimedCount;
        if (b.totalVolume !== a.totalVolume) return b.totalVolume - a.totalVolume;
        return a.tag.localeCompare(b.tag);
      })[0]
      : null;
    const topDailyLeader = admins.length > 0
      ? [...admins].sort((a, b) => {
        if (b.daysLed !== a.daysLed) return b.daysLed - a.daysLed;
        if (b.totalVolume !== a.totalVolume) return b.totalVolume - a.totalVolume;
        if (b.claimedCount !== a.claimedCount) return b.claimedCount - a.claimedCount;
        return a.tag.localeCompare(b.tag);
      })[0]
      : null;

    const topDailyPerformances = [...dailyLeaders]
      .sort((a, b) => {
        if (b.leadingVolume !== a.leadingVolume) return b.leadingVolume - a.leadingVolume;
        if (b.leadingClaims !== a.leadingClaims) return b.leadingClaims - a.leadingClaims;
        return b.date.localeCompare(a.date);
      })
      .slice(0, 10);

    const recentDailyLeaders = [...dailyLeaders]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 14);

    const payload = {
      success: true,
      year,
      active: true,
      expiresAt: expiresAtDate.toISOString(),
      serverTime: now.toISOString(),
      remainingMs,
      totalClaims,
      totalVolume,
      overallAvgTicket,
      activeDays,
      participatingAdminsCount: admins.length,
      avgClaimsPerActiveDay: activeDays > 0 ? Number((totalClaims / activeDays).toFixed(1)) : 0,
      avgVolumePerActiveDay: activeDays > 0 ? Math.round(totalVolume / activeDays) : 0,
      firstClaimDate,
      lastClaimDate,
      topByVolume,
      topByClaims,
      topDailyLeader,
      bestSingleAdminDay,
      peakPlatformDay,
      admins,
      topDailyPerformances,
      recentDailyLeaders
    };

    wrappedCache.set(year, { fetchedAt: now.getTime(), payload });
    return payload;
  }

  return {
    getDailyLeaderboard,
    getAnnualWrapped,
    invalidateWrappedCache,
    resolveTargetDate,
    getEatDateKey,
    LEADERBOARD_START_DATE,
    WRAPPED_DEFAULT_YEAR,
    RSVG_ADMINS_METADATA
  };
}

module.exports = {
  createAdminLeaderboard,
  RSVG_ADMINS_METADATA,
  LEADERBOARD_START_DATE,
  WRAPPED_DEFAULT_YEAR
};
