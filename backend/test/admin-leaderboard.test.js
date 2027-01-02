const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAdminLeaderboard } = require('../admin-leaderboard');

test('admin leaderboard returns all 4 RSVG admins with zero claims when no transactions exist', async () => {
  const models = {
    Transaction: {
      find: () => ({
        select: () => ({
          lean: async () => []
        })
      })
    }
  };

  const fixedNow = new Date('2026-11-07T12:00:00Z');
  const service = createAdminLeaderboard(models, { now: () => fixedNow });
  const result = await service.getDailyLeaderboard('2026-11-07');

  assert.equal(result.success, true);
  assert.equal(result.date, '2026-11-07');
  assert.equal(result.startDate, '2026-11-07');
  assert.equal(result.totalDayClaims, 0);
  assert.equal(result.totalDayVolume, 0);
  assert.equal(result.overallAvgTicket, 0);
  assert.equal(result.leadingAdmin, null);
  assert.equal(result.leaderboard.length, 4);

  const tags = result.leaderboard.map(a => a.tag).sort();
  assert.deepEqual(tags, ['G', 'R', 'S', 'V']);
  for (const admin of result.leaderboard) {
    assert.equal(admin.claimedCount, 0);
    assert.equal(admin.totalVolume, 0);
    assert.equal(admin.score, 0);
    assert.equal(admin.basePoints, 0);
    assert.equal(admin.volumePoints, 0);
    assert.equal(admin.avgTicket, 0);
    assert.ok(admin.rank >= 1 && admin.rank <= 4);
  }
});

test('admin leaderboard clamps dates earlier than 2026-11-07 to 2026-11-07 and queries only completed deposits', async () => {
  let queriedFilter = null;
  const models = {
    Transaction: {
      find: (filter) => {
        queriedFilter = filter;
        return {
          select: () => ({
            lean: async () => []
          })
        };
      }
    }
  };

  const service = createAdminLeaderboard(models);
  const result = await service.getDailyLeaderboard('2026-10-15');

  assert.equal(result.date, '2026-11-07');
  assert.ok(queriedFilter);
  assert.equal(queriedFilter.type, 'deposit');
  assert.equal(queriedFilter.status, 'completed');
  assert.deepEqual(queriedFilter.admin_tag, { $in: ['R', 'S', 'V', 'G'] });
});

test('admin leaderboard calculates scores, volume, avg ticket and ranks admins correctly for daily deposits', async () => {
  const mockTransactions = [
    // Admin R: 2 deposits, 5,000 + 3,000 = 8,000 KES.
    { id: 101, type: 'deposit', status: 'completed', amount: 5000, admin_tag: 'R', admin_tagged_at: new Date('2026-11-07T08:30:00Z'), created_at: new Date('2026-11-07T08:00:00Z') },
    { id: 102, type: 'deposit', status: 'completed', amount: 3000, admin_tag: 'R', admin_tagged_at: new Date('2026-11-07T11:45:00Z'), created_at: new Date('2026-11-07T11:00:00Z') },

    // Admin S: 3 deposits, 2,000 + 1,000 + 1,000 = 4,000 KES.
    { id: 103, type: 'deposit', status: 'completed', amount: 2000, admin_tag: 'S', admin_tagged_at: new Date('2026-11-07T09:10:00Z'), created_at: new Date('2026-11-07T09:00:00Z') },
    { id: 104, type: 'deposit', status: 'completed', amount: 1000, admin_tag: 'S', admin_tagged_at: new Date('2026-11-07T10:20:00Z'), created_at: new Date('2026-11-07T10:00:00Z') },
    { id: 105, type: 'deposit', status: 'completed', amount: 1000, admin_tag: 'S', admin_tagged_at: new Date('2026-11-07T14:15:00Z'), created_at: new Date('2026-11-07T14:00:00Z') },

    // Admin V: 1 deposit, 20,000 KES.
    { id: 106, type: 'deposit', status: 'completed', amount: 20000, admin_tag: 'V', admin_tagged_at: null, created_at: new Date('2026-11-07T16:00:00Z') }
  ];

  const models = {
    Transaction: {
      find: () => ({
        select: () => ({
          lean: async () => mockTransactions
        })
      })
    }
  };

  const service = createAdminLeaderboard(models);
  const result = await service.getDailyLeaderboard('2026-11-07');

  assert.equal(result.totalDayClaims, 6);
  assert.equal(result.totalDayVolume, 32000);
  assert.equal(result.overallAvgTicket, Math.round(32000 / 6)); // 5333
  assert.equal(result.leadingAdmin, 'V');

  const [rank1, rank2, rank3, rank4] = result.leaderboard;

  assert.equal(rank1.tag, 'V');
  assert.equal(rank1.rank, 1);
  assert.equal(rank1.claimedCount, 1);
  assert.equal(rank1.totalVolume, 20000);

  assert.equal(rank2.tag, 'R');
  assert.equal(rank2.rank, 2);
  assert.equal(rank2.claimedCount, 2);
  assert.equal(rank2.totalVolume, 8000);

  assert.equal(rank3.tag, 'S');
  assert.equal(rank3.rank, 3);
  assert.equal(rank3.claimedCount, 3);
  assert.equal(rank3.totalVolume, 4000);

  assert.equal(rank4.tag, 'G');
  assert.equal(rank4.rank, 4);
  assert.equal(rank4.claimedCount, 0);
  assert.equal(rank4.totalVolume, 0);
});

test('admin leaderboard excludes bets, payouts, withdrawals, adjustments, and historical dates from daily claims', async () => {
  const mockTransactions = [
    // Non-deposit transactions on Nov 7th that have admin_tag (MUST BE EXCLUDED)
    { id: 90, type: 'bet_placed', status: 'completed', amount: 50000, admin_tag: 'R', created_at: new Date('2026-11-07T08:00:00Z') },
    { id: 91, type: 'bet_payout', status: 'completed', amount: 84852, admin_tag: 'R', created_at: new Date('2026-11-07T08:05:00Z') },
    { id: 92, type: 'admin_adjustment', status: 'completed', amount: 100000, admin_tag: 'R', created_at: new Date('2026-11-07T08:10:00Z') },
    { id: 93, type: 'withdrawal', status: 'completed', amount: 10000, admin_tag: 'R', created_at: new Date('2026-11-07T08:15:00Z') },
    // Historical deposit from earlier date (MUST BE EXCLUDED)
    { id: 99, type: 'deposit', status: 'completed', amount: 100000, admin_tag: 'R', admin_tagged_at: new Date('2026-11-07T08:00:00Z'), created_at: new Date('2026-11-01T10:00:00Z') },
    // Real completed deposits on Nov 7th
    { id: 100, type: 'deposit', status: 'completed', amount: 500, admin_tag: 'R', admin_tagged_at: new Date('2026-11-07T09:00:00Z'), created_at: new Date('2026-11-07T09:00:00Z') },
    { id: 101, type: 'deposit', status: 'completed', amount: 1000, admin_tag: 'S', admin_tagged_at: new Date('2026-11-07T10:00:00Z'), created_at: new Date('2026-11-07T10:00:00Z') }
  ];

  const models = {
    Transaction: {
      find: () => ({
        select: () => ({
          lean: async () => mockTransactions
        })
      })
    }
  };

  const service = createAdminLeaderboard(models);
  const result = await service.getDailyLeaderboard('2026-11-07');

  assert.equal(result.totalDayClaims, 2);
  assert.equal(result.totalDayVolume, 1500);

  const adminR = result.leaderboard.find(a => a.tag === 'R');
  assert.equal(adminR.claimedCount, 1);
  assert.equal(adminR.totalVolume, 500);

  const adminS = result.leaderboard.find(a => a.tag === 'S');
  assert.equal(adminS.claimedCount, 1);
  assert.equal(adminS.totalVolume, 1000);
  assert.equal(adminS.rank, 1);
  assert.equal(adminR.rank, 2);
});

test('getAnnualWrapped(2026) accurately aggregates all claiming admins, daily leaders, and excludes staff and out-of-year records', async () => {
  const mockTransactions = [
    // Day 1 (2026-12-28 EAT): B leads with 15,000 (2 claims) vs L with 10,000 (3 claims) -> platform total 25,000 (5 claims)
    { id: 1, user_id: 10, type: 'deposit', status: 'completed', amount: 8000, admin_tag: 'B', created_at: new Date('2026-12-28T06:00:00.000+03:00') },
    { id: 2, user_id: 11, type: 'deposit', status: 'completed', amount: 7000, admin_tag: 'b', created_at: new Date('2026-12-28T14:00:00.000+03:00') },
    { id: 3, user_id: 12, type: 'deposit', status: 'completed', amount: 4000, admin_tag: 'L', created_at: new Date('2026-12-28T09:00:00.000+03:00') },
    { id: 4, user_id: 13, type: 'deposit', status: 'completed', amount: 3000, admin_tag: 'L', created_at: new Date('2026-12-28T11:00:00.000+03:00') },
    { id: 5, user_id: 14, type: 'deposit', status: 'completed', amount: 3000, admin_tag: 'L', created_at: new Date('2026-12-28T18:00:00.000+03:00') },

    // Day 2 (2026-12-29 EAT): S leads with 12,000 (2 claims) vs B with 5,000 (1 claim)
    { id: 6, user_id: 15, type: 'deposit', status: 'completed', amount: 6000, admin_tag: 'S', created_at: new Date('2026-12-29T08:00:00.000+03:00') },
    { id: 7, user_id: 16, type: 'deposit', status: 'completed', amount: 6000, admin_tag: 'S', created_at: new Date('2026-12-29T17:00:00.000+03:00') },
    { id: 8, user_id: 17, type: 'deposit', status: 'completed', amount: 5000, admin_tag: 'B', created_at: new Date('2026-12-29T20:00:00.000+03:00') },

    // Day 3 (2026-12-31 EAT late night — 23:30 EAT is 20:30 UTC, still 2026 in EAT): S leads with 9,000 (1 claim)
    { id: 9, user_id: 18, type: 'deposit', status: 'completed', amount: 9000, admin_tag: 'S', created_at: new Date('2026-12-31T23:30:00.000+03:00') },

    // Excluded records:
    // 2027-01-01 00:10 EAT (2026-12-31T21:10:00Z -> MUST BE EXCLUDED from 2026)
    { id: 10, user_id: 19, type: 'deposit', status: 'completed', amount: 99000, admin_tag: 'R', created_at: new Date('2027-01-01T00:10:00.000+03:00') },
    // Staff account deposit (user_id 1 -> MUST BE EXCLUDED)
    { id: 11, user_id: 1, type: 'deposit', status: 'completed', amount: 50000, admin_tag: 'S', created_at: new Date('2026-12-30T10:00:00.000+03:00') },
    // Failed deposit & withdrawal (MUST BE EXCLUDED)
    { id: 12, user_id: 20, type: 'deposit', status: 'failed', amount: 10000, admin_tag: 'S', created_at: new Date('2026-12-30T11:00:00.000+03:00') },
    { id: 13, user_id: 20, type: 'withdrawal', status: 'completed', amount: 10000, admin_tag: 'S', created_at: new Date('2026-12-30T12:00:00.000+03:00') },
    // Untyped / blank admin_tag (MUST BE EXCLUDED)
    { id: 14, user_id: 20, type: 'deposit', status: 'completed', amount: 10000, admin_tag: '', created_at: new Date('2026-12-30T12:00:00.000+03:00') }
  ];

  const models = {
    User: {
      find: () => ({
        select: () => ({
          lean: async () => [{ id: 1 }]
        })
      })
    },
    Transaction: {
      find: () => ({
        select: () => ({
          lean: async () => mockTransactions
        })
      })
    }
  };

  const service = createAdminLeaderboard(models, { now: () => new Date('2027-01-02T13:00:00.000+03:00') });
  const wrapped = await service.getAnnualWrapped(2026);

  assert.equal(wrapped.success, true);
  assert.equal(wrapped.year, 2026);
  assert.equal(wrapped.active, true);
  assert.equal(wrapped.totalClaims, 9);
  assert.equal(wrapped.totalVolume, 51000);
  assert.equal(wrapped.overallAvgTicket, Math.round(51000 / 9));
  assert.equal(wrapped.activeDays, 3);
  assert.equal(wrapped.participatingAdminsCount, 3);
  assert.equal(wrapped.firstClaimDate, '2026-12-28');
  assert.equal(wrapped.lastClaimDate, '2026-12-31');

  // Volume leader: S (21,000) > B (20,000) > L (10,000)
  assert.equal(wrapped.topByVolume.tag, 'S');
  assert.equal(wrapped.topByVolume.totalVolume, 21000);
  assert.equal(wrapped.topByVolume.claimedCount, 3);

  // Daily leader: S led 2 days (Dec 29 & Dec 31), B led 1 day (Dec 28), L led 0 days
  assert.equal(wrapped.topDailyLeader.tag, 'S');
  assert.equal(wrapped.topDailyLeader.daysLed, 2);

  // Claim count tie (S=3, B=3, L=3) -> broken by totalVolume desc -> S
  assert.equal(wrapped.topByClaims.tag, 'S');

  // Biggest single admin day: B on 2026-12-28 with 15,000 KES (2 claims)
  assert.equal(wrapped.bestSingleAdminDay.tag, 'B');
  assert.equal(wrapped.bestSingleAdminDay.date, '2026-12-28');
  assert.equal(wrapped.bestSingleAdminDay.totalVolume, 15000);
  assert.equal(wrapped.bestSingleAdminDay.claimedCount, 2);

  // Peak platform day: 2026-12-28 with 25,000 KES (5 claims), led by B
  assert.equal(wrapped.peakPlatformDay.date, '2026-12-28');
  assert.equal(wrapped.peakPlatformDay.totalVolume, 25000);
  assert.equal(wrapped.peakPlatformDay.totalClaims, 5);
  assert.equal(wrapped.peakPlatformDay.leadingTag, 'B');

  assert.equal(wrapped.topDailyPerformances.length, 3);
  assert.equal(wrapped.topDailyPerformances[0].date, '2026-12-28');
  assert.equal(wrapped.recentDailyLeaders[0].date, '2026-12-31');
});

test('getAnnualWrapped(2026) automatically expires and stops querying after seasonal end date', async () => {
  let queried = false;
  const models = {
    Transaction: {
      find: () => {
        queried = true;
        return { select: () => ({ lean: async () => [] }) };
      }
    }
  };

  const service = createAdminLeaderboard(models, { now: () => new Date('2027-01-16T00:00:01.000+03:00') });
  const wrapped = await service.getAnnualWrapped(2026);

  assert.equal(wrapped.success, true);
  assert.equal(wrapped.year, 2026);
  assert.equal(wrapped.active, false);
  assert.equal(wrapped.remainingMs, 0);
  assert.equal(queried, false);
});

test('getAnnualWrapped(2026) recovers deleted, archived, owner-inherited, and pre-reset claims since initials were introduced', async () => {
  const mockUsers = [
    { id: 1, username: 'admin', role: 'superadmin' },
    { id: 10, phone_number: '0711111111', role: 'user' },
    { id: 11, phone_number: '0722222222', role: 'user' }
  ];
  const mockTransactions = [
    // Active deposit for removed admin G
    { id: 500, user_id: 10, type: 'deposit', status: 'completed', amount: 2000, admin_tag: 'G', created_at: new Date('2026-11-10T10:00:00.000+03:00') },
    // Soft-deleted completed deposit for V (must be INCLUDED with full KES amount)
    { id: 501, user_id: 10, type: 'deposit', status: 'completed', amount: 1500, admin_tag: 'V', admin_deleted_at: new Date('2026-11-15T10:00:00.000+03:00'), created_at: new Date('2026-11-11T10:00:00.000+03:00') },
    // Untagged completed deposit whose client is owned by R via AdminPhoneOwner (must be INHERITED by R)
    { id: 502, user_id: 11, type: 'deposit', status: 'completed', amount: 3000, admin_tag: null, created_at: new Date('2026-11-12T10:00:00.000+03:00') },
    // Deposit by deleted admin user 100 (must be EXCLUDED)
    { id: 503, user_id: 100, type: 'deposit', status: 'completed', amount: 9000, admin_tag: 'R', created_at: new Date('2026-11-12T12:00:00.000+03:00') }
  ];
  const mockArchive = [
    // Archived deleted deposit for R with exact amount
    { transaction_id: 400, original: { id: 400, user_id: 11, type: 'deposit', status: 'completed', amount: 1000, admin_tag: 'R', created_at: new Date('2026-10-23T09:00:00.000+03:00') } }
  ];
  const mockAdminLogs = [
    { action: 'DELETE_USER', details: 'Deleted user ID 100 (role: admin)', created_at: new Date('2026-12-01T10:00:00.000+03:00') },
    // Pre-reset Oct 6 format B: "#id ... [TAG]"
    { action: 'CLAIM_TRANSACTION', details: 'Admin +254700569396 claimed transaction #101 with tag [R]', target_user_id: 11, created_at: new Date('2026-10-06T13:43:00.000+03:00') },
    // Pre-reset Oct 12 format A: "[TAG] ... #id"
    { action: 'CLAIM_TRANSACTION', details: 'Admin [G] claimed completed deposit #102', target_user_id: 10, created_at: new Date('2026-10-12T18:32:00.000+03:00') },
    // Duplicate of existing tx #500 (must NOT double count)
    { action: 'CLAIM_TRANSACTION', details: 'Admin [G] claimed completed deposit #500', target_user_id: 10, created_at: new Date('2026-11-10T10:05:00.000+03:00') }
  ];
  const mockPhoneOwners = [
    { _id: '254722222222', client_phone: '254722222222', user_id: 11, owner_tag: 'R', claimed_transaction_id: 101, claimed_at: new Date('2026-10-06T13:43:00.000+03:00') },
    // Additional pre-reset owner record not in AdminLog
    { _id: '254733333333', client_phone: '254733333333', user_id: 12, owner_tag: 'R', claimed_transaction_id: 103, claimed_at: new Date('2026-10-07T11:00:00.000+03:00') }
  ];

  const models = {
    User: {
      find: (filter) => ({
        select: () => ({
          lean: async () => (filter && filter.role ? mockUsers.filter(u => u.role === 'admin' || u.role === 'superadmin') : mockUsers)
        })
      })
    },
    Transaction: { find: () => ({ select: () => ({ lean: async () => mockTransactions }) }) },
    AdminPhoneOwner: { find: () => ({ lean: async () => mockPhoneOwners }) },
    AdminClientOwner: { find: () => ({ lean: async () => [] }) },
    AdminLog: {
      find: (filter) => ({
        select: () => ({
          lean: async () => mockAdminLogs.filter(l => l.action === filter.action)
        })
      })
    }
  };

  const service = createAdminLeaderboard(models, { now: () => new Date('2027-01-02T14:00:00.000+03:00') });
  const wrapped = await service.getAnnualWrapped(2026, {
    archiveCollection: { find: () => ({ toArray: async () => mockArchive }) }
  });

  // 3 from Transaction (500, 501, 502) + 1 archived (400) + 2 pre-reset logs (101, 102) + 1 pre-reset owner (103) = 7 claims
  assert.equal(wrapped.totalClaims, 7);
  // Recorded volume: 2000 (G) + 1500 (V soft-deleted) + 3000 (R inherited) + 1000 (R archived) = 7500 KES
  assert.equal(wrapped.totalVolume, 7500);
  assert.equal(wrapped.recordedVolumeClaims, 4);
  assert.equal(wrapped.recoveredPreResetClaims, 3);
  assert.equal(wrapped.deletedOrArchivedClaims, 2); // #501 soft-deleted + #400 archived
  assert.equal(wrapped.deletedOrArchivedVolume, 2500);
  assert.equal(wrapped.overallAvgTicket, Math.round(7500 / 4));
  assert.equal(wrapped.firstClaimDate, '2026-10-06');
  assert.equal(wrapped.lastClaimDate, '2026-11-12');

  const adminR = wrapped.admins.find(a => a.tag === 'R');
  const adminG = wrapped.admins.find(a => a.tag === 'G');
  const adminV = wrapped.admins.find(a => a.tag === 'V');
  assert.equal(adminR.claimedCount, 4); // #502 + #400 + #101 + #103
  assert.equal(adminR.totalVolume, 4000);
  assert.equal(adminR.preResetClaims, 2);
  assert.equal(adminG.claimedCount, 2); // #500 + #102
  assert.equal(adminG.totalVolume, 2000);
  assert.equal(adminV.claimedCount, 1); // #501 soft-deleted
  assert.equal(adminV.totalVolume, 1500);
});
