const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createEngineHarness() {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const engineSlice = source.slice(
    source.indexOf('let currentRound = {'),
    source.indexOf('// ---------- SOCKET.IO CLIENT HANDLERS ----------')
  );
  const overrideSlice = source.slice(
    source.indexOf('const resolveRoomRound = (value) => {'),
    source.indexOf("socket.on('admin_toggle_timed_crash_timeout'")
  );

  const dbUpdates = [];
  const dbCreates = [];
  const adminLogs = [];
  const emitted = [];
  const socketHandlers = {};

  const ctx = {
    Map, Set, Array, Number, Date, Math, Object, parseFloat, isNaN, console,
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    BETTING_DURATION_MS: 5000,
    TICK_MS: 100,
    onlinePlayers: { summary: () => ({ onlineUsers: 0, connectedPlayers: 0 }) },
    generateProvablyFairRound: () => ({ serverSeed: 'seed', crashPoint: 1.42, hash: 'hash' }),
    GameRound: {
      find: ({ room_number }) => ({
        sort: () => ({
          limit: () => ({
            lean: async () => room_number === 1
              ? [{ id: 102, crash_point: 12.5, status: 'crashed' }, { id: 101, crash_point: 1.85, status: 'crashed' }]
              : [{ id: 202, crash_point: 7.77, status: 'crashed' }, { id: 201, crash_point: 1.25, status: 'crashed' }]
          })
        })
      }),
      findOne: () => ({ sort: () => ({ lean: async () => null }) }),
      create: async (doc) => {
        const created = { id: 500 + dbCreates.length, ...doc };
        dbCreates.push(created);
        return created;
      },
      updateOne: async (filter, update) => {
        dbUpdates.push({ filter, update });
      }
    },
    Bet: {
      find: () => ({ lean: async () => [] }),
      updateOne: async () => ({})
    },
    User: { find: () => ({ lean: async () => [] }) },
    AdminLog: {
      create: async (entry) => {
        adminLogs.push(entry);
        return entry;
      }
    },
    io: {
      to: (room) => ({
        emit: (event, payload) => emitted.push({ target: room, event, payload })
      })
    },
    adminNamespace: {
      emit: (event, payload) => emitted.push({ target: 'admin', event, payload })
    },
    socket: {
      user: { id: 1, username: 'admin' },
      on: (event, fn) => { socketHandlers[event] = fn; },
      emit: (event, payload) => emitted.push({ target: 'socket', event, payload })
    }
  };

  vm.runInNewContext(
    `${engineSlice}\n${overrideSlice}\nthis.__api = { loadRoundHistory, loadSecondaryRoomHistories, startBettingPhase, handleCrash, startSecondaryBettingPhase, handleSecondaryCrash, getAdminNextRoundPayload, getState: () => ({ roundHistory, adminRoundHistory, currentRound, gamePhase, secondaryRoomEngines, pendingCrashOverrides }), setPhase: (p) => { gamePhase = p; } };`,
    ctx
  );

  return {
    api: ctx.__api,
    socketHandlers,
    dbUpdates,
    dbCreates,
    adminLogs,
    emitted
  };
}

test('loaded and newly crashed set signals appear first in history and persist crash_point to DB', async () => {
  const h = createEngineHarness();
  await h.api.loadRoundHistory();
  await h.api.loadSecondaryRoomHistories();

  // Loaded DB history keeps newest first (index 0)
  assert.deepEqual(h.api.getState().roundHistory, [12.5, 1.85]);
  assert.deepEqual(h.api.getState().secondaryRoomEngines.get(2).history, [7.77, 1.25]);

  // Start Room 1 round, set a signal to 25.50x, then crash
  await h.api.startBettingPhase();
  h.socketHandlers.admin_override_crash_point({ room: 1, crashPoint: 25.5 });
  await h.api.handleCrash();

  const state = h.api.getState();
  assert.equal(state.roundHistory[0], 25.5);
  assert.equal(state.adminRoundHistory[0].nextCrashPoint, 25.5);
  assert.equal(state.adminRoundHistory[0].isManualSignal, true);
  assert.ok(h.dbUpdates.some(u => u.update.$set.status === 'crashed' && u.update.$set.crash_point === 25.5));
  assert.ok(h.adminLogs.some(l => l.action === 'SET_CRASH_SIGNAL' && l.details.includes('25.50x')));

  // Room 2 set signal also appears at index 0 of Room 2 history
  h.api.startSecondaryBettingPhase(2, 0);
  await new Promise(r => setImmediate(r));
  h.socketHandlers.admin_override_crash_point({ room: 2, crashPoint: 18.25 });
  await h.api.handleSecondaryCrash(2);
  assert.equal(h.api.getState().secondaryRoomEngines.get(2).history[0], 18.25);
  assert.ok(h.dbUpdates.some(u => u.update.$set.status === 'crashed' && u.update.$set.crash_point === 18.25));
});

test('a signal set during the crashed cooldown is queued and applied to the next round', async () => {
  const h = createEngineHarness();
  await h.api.startBettingPhase();
  await h.api.handleCrash();
  assert.equal(h.api.getState().gamePhase, 'crashed');

  h.socketHandlers.admin_override_crash_point({ room: 1, crashPoint: 9.75 });
  assert.equal(h.api.getAdminNextRoundPayload().nextCrashPoint, 9.75);

  await h.api.startBettingPhase();
  assert.equal(h.api.getState().currentRound.crashPoint, 9.75);
  assert.equal(h.api.getState().currentRound.isSignalOverride, true);
  await h.api.handleCrash();
  assert.equal(h.api.getState().roundHistory[0], 9.75);
});
