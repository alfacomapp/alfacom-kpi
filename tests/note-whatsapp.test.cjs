const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { test } = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/kpi-api/index.ts'), 'utf8');

function fixture(options = {}) {
  const users = [
    { Id: 'U1', Name: 'Admin Raha', Role: 'admin_raha', Location: 'raha', Active: true, Phone: '08111111111' },
    { Id: 'U2', Name: 'Auditor', Role: 'auditor', Location: 'all', Active: true, Phone: options.noPhone ? '' : '08122222222' },
    { Id: 'U3', Name: 'Sales Director', Role: 'sales_director', Location: 'sales', Active: true, Phone: '08133333333' }
  ];
  const tables = { kpi_users: users.map((record, i) => ({ id: record.Id, record, seq: i + 1, revision: 1 })),
    kpi_notes: [], kpi_tasks: [], kpi_reports: [], kpi_activity_logs: [], kpi_reference: [] };
  const b64 = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const jwt = [b64({ alg: 'HS256' }), b64({ sub: 'auth-1', exp: Math.floor(Date.now() / 1000) + 3600 }), 'signature'].join('.');
  const queue = new Map(), targets = [], calls = [];
  async function fetchMock(url, request = {}) {
    const parsed = new URL(url); calls.push(parsed.pathname);
    if (parsed.hostname === 'api.fonnte.com') {
      assert.ok(calls.includes('/rest/v1/rpc/kpi_apply_changes'));
      const form = new URLSearchParams(request.body);
      targets.push({ phone: form.get('target'), message: form.get('message') });
      assert.equal(request.headers.Authorization, 'private_test_token');
      return Response.json({ status: !options.providerFailure, id: ['provider-1'] });
    }
    if (parsed.pathname === '/auth/v1/user') return Response.json({ id: 'auth-1', email: 'adminraha@alfacom.local' });
    if (parsed.pathname === '/rest/v1/users')
      return Response.json([{ username_login: 'adminraha', username: 'Admin Raha', role: 'admin_raha', hak_akses_cabang: 'Raha', no_wa: '08999999999' }]);
    if (parsed.pathname === '/rest/v1/absensi' || parsed.pathname === '/rest/v1/pengajuan_cuti') return Response.json([]);
    if (parsed.pathname === '/rest/v1/rpc/kpi_apply_changes') {
      if (options.saveFailure) return Response.json({ message: 'failed' }, { status: 500 });
      const changes = JSON.parse(request.body).changes;
      for (const change of changes) {
        const rows = tables[change.table];
        if (change.operation === 'insert') rows.push({ id: change.id, record: change.record, revision: 1, seq: 10 });
        if (change.operation === 'update') {
          const row = rows.find(item => item.id === change.id);
          assert.ok(row);
          row.record = change.record; row.revision++;
        }
        if (['kpi_notes', 'kpi_reports'].includes(change.table))
          for (const event of change.record.NotificationEvents || [])
            if (!queue.has(event.eventId)) queue.set(event.eventId, { ...event, state: 'pending', lease_token: 'lease-1' });
      }
      return Response.json({ applied: changes.length });
    }
    if (parsed.pathname === '/rest/v1/rpc/kpi_claim_event_notification') {
      const id = JSON.parse(request.body).p_event_id;
      const job = [...queue.values()].find(item => (!id || item.eventId === id) && item.state === 'pending');
      if (job) job.state = 'processing';
      return Response.json(job ? [{ event_id: job.eventId, recipient_id: job.recipientId,
        task_id: job.taskId, message: job.message, lease_token: job.lease_token }] : []);
    }
    if (parsed.pathname === '/rest/v1/rpc/kpi_finish_event_notification') {
      const body = JSON.parse(request.body);
      queue.get(body.p_event_id).state = body.p_accepted ? 'accepted' : 'pending';
      return Response.json(true);
    }
    const table = parsed.pathname.split('/').pop();
    if (Object.hasOwn(tables, table)) {
      const id = parsed.searchParams.get('id');
      return Response.json(id ? tables[table].filter(row => row.id === id.slice(3)) : tables[table]);
    }
    throw new Error('Unexpected request: ' + parsed.pathname);
  }
  const sandbox = { crypto: webcrypto, URL, URLSearchParams, Response, Request, Headers, AbortSignal,
    structuredClone, atob, btoa, TextEncoder, TextDecoder, console, fetch: fetchMock,
    Deno: { env: { get: key => ({ SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}',
      SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_test"}',
      FONNTE_TOKEN: 'private_test_token' })[key] }, serve: callback => sandbox.handler = callback } };
  vm.createContext(sandbox); vm.runInContext(source, sandbox);
  return { sandbox, tables, targets, queue, calls, async run(action, ...args) {
    const response = await sandbox.handler(new Request('https://example.supabase.co/functions/v1/kpi-api', {
      method: 'POST', headers: { Origin: 'https://alfacomapp.github.io', Authorization: 'Bearer ' + jwt },
      body: JSON.stringify({ action, args: [jwt, ...args] })
    }));
    return { status: response.status, body: await response.json() };
  }, create(assigneeId, text = 'Periksa barang', mentionedUserIds = []) {
    return this.run('apiCreateNote', { text, assigneeId, mentionedUserIds, files: {} });
  } };
}

test('assigned Note sends once to the recipient KPI profile phone', async () => {
  const f = fixture(), result = await f.create('U2');
  assert.equal(result.body.ok, true);
  assert.equal(result.body.notification.status, 'accepted');
  assert.equal(f.targets[0].phone, '628122222222');
  assert.match(f.targets[0].message, /Periksa barang/);
  await f.sandbox.sendKpiEventNotification(result.body.notificationEventIds[0]);
  assert.equal(f.targets.length, 1);
});
test('tagged Note without assignee sends WhatsApp', async () => {
  const f = fixture(), result = await f.create('', 'Halo @Auditor', ['U2']);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.notification.status, 'accepted');
  assert.equal(f.targets[0].phone, '628122222222');
  assert.match(f.targets[0].message, /ditandai/);
});
test('assignment and tag of the same user sends one WhatsApp', async () => {
  const f = fixture(), result = await f.create('U2', 'Periksa barang @Auditor', ['U2']);
  assert.equal(result.body.notification.total, 1);
  assert.equal(f.targets.length, 1);
});
test('editing a Note sends only to newly tagged users', async () => {
  const f = fixture(), note = await f.create('', 'Halo @Auditor', ['U2']);
  const result = await f.run('apiUpdateNote', note.body.noteId,
    { text: 'Halo @Auditor dan @Sales Director', mentionedUserIds: ['U2', 'U3'] });
  assert.equal(result.body.ok, true, result.body.message);
  assert.equal(result.body.notification.total, 1);
  assert.deepEqual(f.targets.map(item => item.phone), ['628122222222', '628133333333']);
});
test('tagged Note comment sends WhatsApp', async () => {
  const f = fixture(), note = await f.create('');
  const result = await f.run('apiAddNoteComment', note.body.noteId, 'Mohon cek @Auditor', ['U2']);
  assert.equal(result.body.ok, true, result.body.message);
  assert.equal(f.targets[0].phone, '628122222222');
});
test('unassigned Note without tags sends no WhatsApp', async () => {
  const f = fixture(), result = await f.create('');
  assert.equal(result.body.ok, true);
  assert.equal(f.targets.length, 0);
});
test('failed save sends no WhatsApp', async () => {
  const f = fixture({ saveFailure: true }), result = await f.create('U2');
  assert.equal(result.body.ok, false);
  assert.equal(f.targets.length, 0);
});
test('provider failure keeps saved Note and queued notification', async () => {
  const f = fixture({ providerFailure: true }), result = await f.create('U2');
  assert.equal(result.body.ok, true);
  assert.equal(result.body.notification.status, 'pending');
  assert.equal(f.tables.kpi_notes.length, 1);
  assert.equal([...f.queue.values()][0].state, 'pending');
});
test('missing KPI profile phone keeps notification pending', async () => {
  const f = fixture({ noPhone: true }), result = await f.create('U2');
  assert.equal(result.body.ok, true);
  assert.equal(result.body.notification.status, 'pending');
  assert.equal(f.targets.length, 0);
});
test('Sales Director assignment uses its KPI profile phone', async () => {
  const f = fixture(), result = await f.create('__sales_director_penawaran__');
  assert.equal(result.body.ok, true);
  assert.equal(f.targets[0].phone, '628133333333');
  assert.equal(f.tables.kpi_tasks[0].record.TaskType, 'sales_penawaran');
});
