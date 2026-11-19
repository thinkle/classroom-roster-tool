const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

function harness() {
  const events = [];
  const triggers = [];
  const ctx = {
    console,
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: trigger => triggers.splice(triggers.indexOf(trigger), 1),
      newTrigger: handler => ({ timeBased: () => ({ everyMinutes: () => ({
        create() { events.push('schedule'); triggers.push({ getHandlerFunction: () => handler }); }
      }) }) })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('ClassroomsAccountSync.js', 'utf8'), ctx);
  let state = null;
  ctx.readClassroomsSyncState = () => state;
  ctx.writeClassroomsSyncState = next => { state = next; events.push('persist:' + next.phase); };
  ctx.newClassroomsSyncState = () => ({ account: 'service@example.invalid', phase: 'inventory_memberships' });
  ctx.resetClassroomsSyncSheet = next => { state = next; events.push('reset'); };
  ctx.classroomsSyncCourseRows = () => ({ rows: [] });
  return { ctx, events, triggers, setState: next => { state = next; } };
}

test('installs continuation before a new run can be interrupted', () => {
  const h = harness();
  h.ctx.runClassroomsAccountSyncChunk = () => {
    h.events.push('work');
    assert.equal(h.triggers.length, 1);
    throw new Error('execution interrupted');
  };
  assert.throws(() => h.ctx.startClassroomsAccountSync(), /execution interrupted/);
  assert.deepEqual(h.events, ['reset', 'schedule', 'work']);
  assert.equal(h.triggers.length, 1);
});

test('installs continuation before slow work in an existing run', () => {
  const h = harness();
  h.setState({ phase: 'remove_inactive' });
  h.ctx.removeInactiveClassroomsChunk = () => {
    h.events.push('work');
    assert.equal(h.triggers.length, 1);
    throw new Error('slow removal interrupted');
  };
  assert.throws(() => h.ctx.runClassroomsAccountSyncChunk(), /slow removal interrupted/);
  assert(h.events.indexOf('schedule') < h.events.indexOf('work'));
  assert.equal(h.triggers.length, 1);
});

test('durable pending rows reopen a stale complete state', () => {
  const h = harness();
  h.setState({ phase: 'complete', pageToken: 'stale-token' });
  h.ctx.classroomsSyncCourseRows = () => ({ rows: [{ values: ['', '', '', '', '', '', 'remove_pending'] }] });
  h.ctx.removeInactiveClassroomsChunk = state => {
    assert.equal(state.phase, 'remove_inactive');
    assert.equal(state.pageToken, '');
    h.events.push('remove-pending');
    state.phase = 'scan_active';
  };
  const result = h.ctx.runClassroomsAccountSyncChunk();
  assert.equal(result.phase, 'scan_active');
  assert(h.events.includes('remove-pending'));
  assert.equal(h.triggers.length, 1);
});

test('an explicitly stopped run is not restarted even with pending rows', () => {
  const h = harness();
  h.setState({ phase: 'stopped' });
  h.ctx.classroomsSyncCourseRows = () => ({ rows: [{ values: ['', '', '', '', '', '', 'remove_pending'] }] });
  h.ctx.removeInactiveClassroomsChunk = () => { throw new Error('must not resume'); };
  h.ctx.scheduleClassroomsSyncContinuation();
  assert.equal(h.ctx.runClassroomsAccountSyncChunk().phase, 'stopped');
  assert.equal(h.triggers.length, 0);
});

test('a completed queue removes its continuation trigger', () => {
  const h = harness();
  h.setState({ phase: 'complete' });
  h.ctx.scheduleClassroomsSyncContinuation();
  assert.equal(h.ctx.runClassroomsAccountSyncChunk().phase, 'complete');
  assert.equal(h.triggers.length, 0);
});

test('continuation installation is idempotent', () => {
  const h = harness();
  h.ctx.scheduleClassroomsSyncContinuation();
  const result = h.ctx.scheduleClassroomsSyncContinuation();
  assert.equal(result.alreadyInstalled, true);
  assert.equal(h.triggers.length, 1);
});
