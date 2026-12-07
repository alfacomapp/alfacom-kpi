'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/kpi-api/index.ts'), 'utf8');
const engineSource = source.slice(0, source.indexOf('\nconst PROJECT_URL'));
const createKpiEngine = new Function('crypto', engineSource + '\nreturn createKpiEngine;')(crypto);
const manager = { Id: 'MANAGER', Username: 'manager', Name: 'Manager', Role: 'manager', Location: 'all', Active: true };
const assignee = { Id: 'ADMIN', Username: 'admin', Name: 'Admin Kendari', Role: 'admin_kendari', Location: 'kendari', Active: true };
const owner = { Id: 'OWNER', Username: 'owner', Name: 'Owner', Role: 'owner', Location: 'all', Active: true };
const outsider = { Id: 'OTHER', Username: 'other', Name: 'Admin Lain', Role: 'admin_kendari', Location: 'kendari', Active: true };

function task(id, hours = 24, options = {}) {
  const startedAt = new Date(Date.now() - 12 * 86400000).toISOString();
  return { Id: id, TaskType: 'note_tugas', Title: id,
    AssigneeRole: assignee.Role, AssigneeLocation: assignee.Location, AssigneeName: assignee.Name,
    Status: 'berjalan', KpiStatus: 'meleset', TimeLimitHours: hours,
    StartedAt: startedAt, CreatedAt: startedAt, UpdatedAt: startedAt,
    PayloadJson: JSON.stringify({ assigneeUserId: assignee.Id }), AttachmentUrlsJson: '{}', ...options };
}

function fixture(tasks, people = [manager, assignee], current = manager) {
  const record = item => ({ id: item.Id, record: item, revision: 1, seq: 1 });
  const tables = { users: people.map(record), tasks: tasks.map(record), reports: [], notes: [], activityLogs: [] };
  const ctx = { jwt: 'test-jwt', expiresAt: Date.now() + 3600000, userRecord: current,
    tables, original: structuredClone(tables), absensi: [], uploads: [], maxSeq: 10, version: 0 };
  return { engine: createKpiEngine(ctx), ctx };
}

test('manager grants one day for an overdue one-day task and all viewers see its correction number', () => {
  const { engine, ctx } = fixture([task('LATE')]);
  const before = engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', 'LATE']);
  assert.equal(before.ok, true, before.message);
  assert.equal(before.remaining, 7);
  const previousDeadline = engine.timerForTest(ctx.tables.tasks[0].record, new Date(), {}).deadlineAt;
  const applied = engine.execute('apiApplyForgetCorrection', ['test-jwt', 'LATE', 'Lupa mengirim laporan']);
  assert.equal(applied.ok, true, applied.message);
  assert.equal(applied.used, 1);
  assert.equal(applied.remaining, 6);
  const savedTask = ctx.tables.tasks[0].record;
  const nextDeadline = engine.timerForTest(savedTask, new Date(), {}).deadlineAt;
  assert.equal(Date.parse(nextDeadline) - Date.parse(previousDeadline), 86400000);
  assert.equal(engine.enrichedTaskForTest(savedTask, new Date(), {}).forgetCorrection.number, 1);
  const history = engine.timeHistoryForTest(savedTask, new Date(), {});
  assert.equal(history.events.find(event => event.correctionKind === 'forget_correction').addedMs, 86400000);
  const assigneeView = fixture([savedTask], [manager, ctx.tables.users.find(row => row.id === assignee.Id).record], assignee)
    .engine.execute('apiGetReportMeta', ['test-jwt']);
  assert.equal(assigneeView.openTasks.find(item => item.id === 'LATE').forgetCorrection.number, 1);
});

test('seven monthly corrections are shared across one user tasks and the eighth is rejected', () => {
  const { engine, ctx } = fixture([task('FIRST'), task('SECOND')]);
  for (let index = 0; index < 7; index += 1) {
    const id = index < 4 ? 'FIRST' : 'SECOND';
    const saved = engine.execute('apiApplyForgetCorrection', ['test-jwt', id, 'Lupa ke-' + (index + 1)]);
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.used, index + 1);
  }
  assert.equal(engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', 'SECOND']).remaining, 0);
  const rejected = engine.execute('apiApplyForgetCorrection', ['test-jwt', 'SECOND', 'Lupa lagi']);
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /habis/);
  assert.equal(JSON.parse(ctx.tables.users.find(row => row.id === assignee.Id).record.ForgetCorrectionHistoryJson).length, 7);
  assert.equal(JSON.parse(ctx.tables.tasks.find(row => row.id === 'SECOND').record.PayloadJson).manualTimeExtensions.length, 3);
});

test('prior-month usage resets, and completed, future, long, or deadline-free tasks cannot use correction', () => {
  const previousMonth = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 7);
  const owner = { ...assignee, ForgetCorrectionHistoryJson: JSON.stringify([
    { month: previousMonth, at: new Date(Date.now() - 40 * 86400000).toISOString(), taskId: 'OLD' }
  ]) };
  const future = new Date(Date.now() + 2 * 86400000).toISOString();
  const tasks = [task('VALID', 2), task('LONG', 25), task('NONE', 0),
    task('DONE', 24, { Status: 'selesai' }), task('FUTURE', 24, { StartedAt: future, CreatedAt: future })];
  const { engine } = fixture(tasks, [manager, owner]);
  assert.equal(engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', 'VALID']).remaining, 7);
  for (const id of ['LONG', 'NONE', 'DONE', 'FUTURE'])
    assert.equal(engine.execute('apiApplyForgetCorrection', ['test-jwt', id, 'Lupa']).ok, false, id);
  assert.equal(engine.execute('apiApplyForgetCorrection', ['test-jwt', 'VALID', '  ']).ok, false);
  assert.equal(engine.execute('apiApplyForgetCorrection', ['test-jwt', 'VALID', 'Lupa']).ok, true);
});

test('assignee can use correction, owner can add time, and another user cannot spend the quota', () => {
  const startedAt = new Date(Date.now() - 4 * 86400000).toISOString();
  const { engine, ctx } = fixture([task('MINE', 24, { StartedAt: startedAt, CreatedAt: startedAt })],
    [manager, owner, assignee, outsider], assignee);
  const assigneeDashboard = engine.execute('apiGetDashboard', ['test-jwt', {}]);
  assert.equal(assigneeDashboard.canEditTaskTimer, false);
  assert.equal(assigneeDashboard.cardTasks.find(item => item.id === 'MINE').canUseForgetCorrection, true);
  assert.equal(engine.execute('apiGetReportMeta', ['test-jwt']).openTasks
    .find(item => item.id === 'MINE').canUseForgetCorrection, true);
  assert.equal(engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', 'MINE']).remaining, 7);
  assert.equal(engine.execute('apiApplyForgetCorrection', ['test-jwt', 'MINE', 'Lupa']).ok, true);
  assert.equal(engine.execute('apiExtendTaskDeadline', ['test-jwt', 'MINE', 60, '', []]).ok, false);
  ctx.userRecord = outsider;
  assert.equal(engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', 'MINE']).ok, false);
  assert.equal(engine.execute('apiApplyForgetCorrection', ['test-jwt', 'MINE', 'Lupa']).ok, false);
  const outsiderDashboard = engine.execute('apiGetDashboard', ['test-jwt', {}]);
  assert.equal(outsiderDashboard.cardTasks.find(item => item.id === 'MINE').canUseForgetCorrection, false);
  ctx.userRecord = owner;
  const ownerDashboard = engine.execute('apiGetDashboard', ['test-jwt', {}]);
  assert.equal(ownerDashboard.canEditTaskTimer, true);
  const assigneeCard = ownerDashboard.cards.find(card => card.key === 'kendari');
  assert.ok(assigneeCard);
  const ownerTaskView = engine.execute('apiGetDashboard', ['test-jwt', { cardKey: assigneeCard.key }]);
  assert.equal(ownerTaskView.cardTasks.find(item => item.id === 'MINE').canUseForgetCorrection, true);
  assert.equal(engine.execute('apiApplyForgetCorrection', ['test-jwt', 'MINE', 'Lupa kedua']).ok, true);
  assert.equal(engine.execute('apiExtendTaskDeadline', ['test-jwt', 'MINE', 60, 'Tambahan owner', []]).ok, true);
  assert.equal(engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', 'MINE']).remaining, 5);
});

test('supervisor, auditor, sales, and ordinary user can correct their own overdue task', () => {
  for (const role of ['supervisor', 'auditor', 'sales_director', 'user']) {
    const person = { Id: 'ASSIGNED', Username: role, Name: 'Petugas ' + role,
      Role: role, Location: 'all', Active: true };
    const item = task('ROLE-' + role, 24, {
      AssigneeRole: role, AssigneeLocation: 'all', AssigneeName: person.Name,
      PayloadJson: JSON.stringify({ assigneeUserId: person.Id })
    });
    const { engine } = fixture([item], [manager, person], person);
    const quota = engine.execute('apiGetForgetCorrectionQuota', ['test-jwt', item.Id]);
    assert.equal(quota.remaining, 7, role + ': ' + quota.message);
    const applied = engine.execute('apiApplyForgetCorrection', ['test-jwt', item.Id, 'Lupa']);
    assert.equal(applied.ok, true, role + ': ' + applied.message);
  }
});
