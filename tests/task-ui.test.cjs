const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.lastIndexOf('<script>') + '<script>'.length;
const inlineScript = html.slice(start, html.indexOf('</script>', start));

test('report task cards show nearest active deadline first and overdue tasks last', () => {
  const sort = ui().sortReportTaskCards;
  const tasks = [
    { id: 'late', kpiStatus: 'meleset', timer: { calendarRemainingMs: -1000 } },
    { id: 'far', kpiStatus: 'berjalan', timer: { calendarRemainingMs: 86400000 } },
    { id: 'soon', kpiStatus: 'berjalan', timer: { calendarRemainingMs: 3600000 } },
    { id: 'none', kpiStatus: 'berjalan', timer: { noDeadline: true } },
    { id: 'late2', kpiStatus: 'meleset', timer: { calendarRemainingMs: -3600000 } }
  ];
  assert.deepEqual(tasks.sort(sort).map(task => task.id), ['soon', 'far', 'none', 'late2', 'late']);
});

test('manager dashboard orders every selected user card by nearest running deadline', () => {
  const app = ui();
  app.state.user = { Role: 'manager' };
  const tasks = [
    { id: 'late', status: 'berjalan', kpiStatus: 'meleset', timer: { calendarRemainingMs: -1000 } },
    { id: 'far', status: 'berjalan', kpiStatus: 'berjalan', timer: { calendarRemainingMs: 86400000 } },
    { id: 'done', status: 'selesai', kpiStatus: 'tepat_waktu', timer: { calendarRemainingMs: 0 } },
    { id: 'soon', status: 'berjalan', kpiStatus: 'berjalan', timer: { calendarRemainingMs: 3600000 } },
    { id: 'none', status: 'berjalan', kpiStatus: 'berjalan', timer: { noDeadline: true } }
  ];
  for (const selectedCard of ['kendari', 'raha', 'sales_director']) {
    app.state.selectedCard = selectedCard;
    app.state.dashboard = { cardTasks: tasks };
    assert.deepEqual(Array.from(app.currentDetailTasks(), task => task.id),
      ['soon', 'far', 'none', 'late', 'done']);
  }
});

test('revision shortcuts cycle through the matching report cards and open their history', () => {
  const app = ui();
  const visits = [];
  const cards = ['A', 'B', 'C'].map(id => {
    const reportEntry = { dataset: { historyReport: 'REPORT-C' }, classList: { add() {} },
      scrollIntoView() { visits.push('REPORT-C'); } };
    const history = { open: false, querySelectorAll() { return id === 'C' ? [reportEntry] : []; } };
    return { dataset: { taskId: id }, history, classList: { add() {}, remove() {} },
      querySelector() { return history; }, scrollIntoView() { visits.push(id); } };
  });
  app.elements.openTasksList.items = cards;
  const base = { taskType: 'audit_harian', taskLabel: 'Audit Harian', title: 'Audit Harian',
    status: 'berjalan', kpiStatus: 'berjalan', kpiLabel: 'Berjalan',
    startedAt: '2026-10-21T02:00:00Z', timer: { noDeadline: true }, attachments: {}, payload: {} };
  app.state.page = 'laporan';
  app.state.reportMonth = 11;
  app.state.reportYear = 2026;
  app.state.reportTaskType = 'other';
  app.state.reportMeta = { reportTypes: [], openTasks: cards.map((card, index) => ({
    ...base, id: card.dataset.taskId, referenceNumber: index + 1
  })), revisionAlerts: [
    { id: 'A', kind: 'revision', referenceNumber: 1, title: 'A', revisionRound: 1, period: { month: 10, year: 2026 } },
    { id: 'B', kind: 'revision', referenceNumber: 2, title: 'B', revisionRound: 1, period: { month: 10, year: 2026 } },
    { id: 'C', kind: 'answer', reportId: 'REPORT-C', referenceNumber: 3, title: 'C', revisionRound: 1, period: { month: 10, year: 2026 } }
  ] };
  app.renderRevisionNavigation();
  assert.equal(app.elements.revisionJump.position.textContent, '1/2');
  assert.equal(app.elements.revisionAnswerJump.position.textContent, '1/1');
  app.jumpToNextRevision('revision');
  assert.equal(app.state.reportMonth, 10);
  assert.equal(app.state.reportTaskType, '');
  assert.equal(cards[0].history.open, true);
  app.jumpToNextRevision('revision');
  assert.equal(app.elements.revisionJump.position.textContent, '2/2');
  app.jumpToNextRevision('revision');
  app.jumpToNextRevision('answer');
  assert.deepEqual(visits, ['A', 'B', 'A', 'REPORT-C']);
});

test('dashboard timer row opens a safely rendered time history, including completed tasks', () => {
  const app = ui();
  const task = { id: 'T1', status: 'selesai', timer: { deadlineAt: '2026-11-07T15:59:59Z' } };
  assert.match(app.renderTimerCell(task, true), /Riwayat waktu/);
  assert.doesNotMatch(app.renderTimerCell(task), /Riwayat waktu/);
  const markup = app.renderTimerHistory({ totalAddedMs: 86400000, events: [
    { kind: 'pause', at: '2026-11-04T00:00:00Z', reason: '<sakit>' },
    { kind: 'resume', at: '2026-11-05T00:00:00Z', pausedMs: 86400000 },
    { kind: 'added', at: '2026-11-04T00:00:00Z', addedMs: 86400000,
      previousDeadlineAt: '2026-11-07T15:59:59Z', deadlineAt: '2026-11-08T15:59:59Z' }
  ] });
  assert.match(markup, /Pause: &lt;sakit&gt;/);
  assert.doesNotMatch(markup, /<sakit>/);
  assert.match(markup, /Berjalan kembali|Waktu bertambah/);
});

test('all users see correction for their overdue task; manager and owner also see add time', () => {
  const app = ui();
  app.state.user = { Role: 'manager' };
  const task = { id: 'LATE', status: 'berjalan', kpiStatus: 'meleset',
    timeLimitHours: 24, timer: { remainingMs: -1000, calendarRemainingMs: -1000 },
    forgetCorrection: { number: 2, month: '2026-12' }, canUseForgetCorrection: true };
  const managerMarkup = app.renderTimerCell(task, true);
  assert.ok(managerMarkup.indexOf('+ Tambah waktu') < managerMarkup.indexOf('>Koreksi lupa</button>'));
  assert.match(app.renderTimerCell(task), /\+ Tambah waktu[\s\S]*>Koreksi lupa<\/button>/);
  assert.match(managerMarkup, /Koreksi lupa ke-2\/7/);
  app.state.user = { Role: 'owner' };
  const ownerMarkup = app.renderTimerCell(task, true);
  assert.ok(ownerMarkup.indexOf('+ Tambah waktu') < ownerMarkup.indexOf('>Koreksi lupa</button>'));
  assert.match(app.renderTimerCell(task), /\+ Tambah waktu[\s\S]*>Koreksi lupa<\/button>/);
  assert.doesNotMatch(app.renderTimerCell({ ...task, timeLimitHours: 25 }, true), />Koreksi lupa<\/button>/);
  assert.doesNotMatch(app.renderTimerCell({ ...task, kpiStatus: 'berjalan' }, true), />Koreksi lupa<\/button>/);
  for (const role of ['admin_kendari', 'supervisor', 'auditor', 'sales_director', 'user']) {
    app.state.user = { Role: role };
    for (const showHistory of [true, false]) {
      const viewerMarkup = app.renderTimerCell(task, showHistory);
      assert.match(viewerMarkup, /Koreksi lupa ke-2\/7/);
      assert.match(viewerMarkup, />Koreksi lupa<\/button>/);
      assert.doesNotMatch(viewerMarkup, /\+ Tambah waktu/);
    }
  }
  assert.doesNotMatch(app.renderTimerCell({ ...task, canUseForgetCorrection: false }, true), />Koreksi lupa<\/button>/);
});

test('report task filter and weekly bank date inputs are present', () => {
  const app = ui();
  assert.match(html, /id="reportTaskTypeFilter"/);
  app.elements.reportType.value = 'laporan_akun_bank';
  for (const field of ['reportStartDate', 'reportEndDate']) {
    const input = app.REPORT_FORMS.laporan_akun_bank.find(item => item.field === field);
    assert.equal(input.required, true);
    assert.match(app.renderField(input), new RegExp('data-bank-calendar-input="' + field + '" type="text"[^>]*readonly required'));
    assert.match(app.renderField(input), new RegExp('data-bank-calendar="' + field + '"'));
    assert.doesNotMatch(app.renderField(input), /data-default-date/);
  }
});

test('Manager Bank Jago audit uses the dark-date calendar for reported days', () => {
  const app = ui();
  app.elements.reportType.value = 'audit_bank_jago';
  const date = app.REPORT_FORMS.audit_bank_jago.find(field => field.field === 'reportDate');
  assert.equal(date.required, true);
  assert.match(app.renderField(date), /data-bank-calendar-input="reportDate" type="text"[^>]*readonly required/);
  assert.match(app.renderField(date), /data-bank-calendar="reportDate"/);
  const markup = app.bankCalendarMarkup('reportDate', 2026, 12,
    [{ start: '2026-12-01', end: '2026-12-01' }], '', '');
  assert.match(markup, /class="bank-calendar-day reported"[^>]*data-bank-calendar-day="2026-12-01"[^>]*disabled/);
  assert.match(markup, /Audit Bank Jago tanggal ini sudah dilaporkan/);
});

test('Task Manager filters running tasks by type and Makassar calendar month', () => {
  const app = ui();
  app.state.managerData = { tasks: [
    { id: 'nov', type: 'audit_harian', title: 'Audit November', referenceNumber: 1,
      startedAt: '2026-11-30T15:30:00Z' },
    { id: 'dec', type: 'audit_harian', title: 'Audit Desember', referenceNumber: 2,
      startedAt: '2026-11-30T16:30:00Z' },
    { id: 'other', type: 'audit_pekanan', title: 'Audit pekanan', referenceNumber: 3,
      startedAt: '2026-11-30T17:30:00Z' }
  ] };
  app.elements.managerTaskTypeFilter.value = 'audit_harian';
  app.elements.managerTaskMonthFilter.value = '12';
  app.elements.managerTaskYearFilter.value = '2026';
  assert.deepEqual(Array.from(app.filteredManagerTasks(), task => task.id), ['dec']);
  app.elements.managerTaskSearch.value = '1';
  assert.equal(app.filteredManagerTasks().length, 0);
  app.elements.managerTaskMonthFilter.value = '11';
  assert.deepEqual(Array.from(app.filteredManagerTasks(), task => task.id), ['nov']);
});

test('dragging KPI cards moves the selected card across its target', () => {
  const app = ui();
  const cards = ['owner', 'kendari', 'raha', 'manager'].map(key => ({ key }));
  assert.deepEqual(Array.from(app.movedKpiCards(cards, 'owner', 'raha'), card => card.key),
    ['kendari', 'raha', 'owner', 'manager']);
  assert.deepEqual(Array.from(app.movedKpiCards(cards, 'manager', 'kendari'), card => card.key),
    ['owner', 'manager', 'kendari', 'raha']);
  assert.equal(app.movedKpiCards(cards, 'owner', 'owner'), null);
  assert.deepEqual(cards.map(card => card.key), ['owner', 'kendari', 'raha', 'manager']);
});

test('bank calendar darkens reported dates and disables crossing them', () => {
  const app = ui();
  const ranges = [{ bankName: 'bri_kendari', start: '2026-11-01', end: '2026-11-10' }];
  const markup = app.bankCalendarMarkup('reportStartDate', 2026, 11, ranges, '', '');
  const button = day => markup.match(new RegExp('<button[^>]*data-bank-calendar-day="2026-11-' + day + '"[^>]*>'))[0];
  assert.match(button('01'), /class="bank-calendar-day reported"/);
  assert.match(button('01'), /disabled/);
  assert.match(button('10'), /disabled/);
  assert.doesNotMatch(button('11'), /disabled/);
  assert.match(markup, /November 2026|November 2026/i);
  assert.equal(app.bankCalendarDayState('2026-11-11', 'reportEndDate', ranges, '2026-10-31'), 'crosses-reported');
  assert.equal(app.bankCalendarDayState('2026-11-01', 'reportStartDate', [], ''), '');
  app.elements.reportType.value = 'laporan_akun_bank';
  app.state.reportMeta = { openTasks: [], bankReportedRanges: ranges };
  app.state.bankCalendarField = 'reportStartDate';
  const fields = {
    '[data-field="bankName"]': { value: 'bri_kendari' },
    '[data-field="relatedTaskId"]': { value: '' },
    '[data-field="reportStartDate"]': { value: '' },
    '[data-field="reportEndDate"]': { value: '', setAttribute() {} }
  };
  const originalQuery = app.document.querySelector;
  app.document.querySelector = selector => fields[selector] || originalQuery(selector);
  app.chooseBankCalendarDay('2026-11-05');
  assert.equal(fields['[data-field="reportStartDate"]'].value, '');
  app.chooseBankCalendarDay('2026-11-11');
  assert.equal(fields['[data-field="reportStartDate"]'].value, '2026-11-11');
  fields['[data-field="bankName"]'].value = 'mandiri';
  fields['[data-field="reportStartDate"]'].value = '';
  app.state.bankCalendarField = 'reportStartDate';
  app.chooseBankCalendarDay('2026-11-05');
  assert.equal(fields['[data-field="reportStartDate"]'].value, '2026-11-05');
  fields['[data-field="bankName"]'].value = 'bri_kendari';
  fields['[data-field="reportStartDate"]'].value = '2026-10-31';
  app.state.bankCalendarField = 'reportEndDate';
  app.chooseBankCalendarDay('2026-11-11');
  assert.equal(fields['[data-field="reportEndDate"]'].value, '');
});

test('report task dropdown filters cards by type and keeps paused tasks out of Berjalan', () => {
  const app = ui();
  const base = { referenceNumber: 1, taskLabel: 'Audit Harian', title: 'Audit Harian',
    kpiStatus: 'berjalan', kpiLabel: 'Berjalan', displayKpiStatus: 'berjalan',
    startedAt: '2026-10-21T02:00:00Z', timer: { noDeadline: true }, attachments: {}, payload: {} };
  app.state.reportMeta = { reportTypes: [], openTasks: [
    { ...base, id: 'daily', taskType: 'audit_harian' },
    { ...base, id: 'weekly', referenceNumber: 2, taskType: 'audit_pekanan', taskLabel: 'Audit Pekanan', title: 'Audit Pekanan' },
    { ...base, id: 'paused', referenceNumber: 3, taskType: 'audit_harian', title: 'Audit Pause', displayKpiStatus: 'pause' }
  ] };
  app.state.reportMonth = 10;
  app.state.reportYear = 2026;
  app.state.reportTaskType = 'audit_harian';
  app.state.reportTaskStatus = 'berjalan';
  app.renderReportPage();
  assert.match(app.elements.reportTaskTypeFilter.innerHTML, /Audit Pekanan/);
  assert.match(app.elements.openTasksList.innerHTML, /Audit Harian/);
  assert.doesNotMatch(app.elements.openTasksList.innerHTML, /Audit Pekanan|Audit Pause/);
});

test('task number search finds displayed task references in Dashboard and Reports', () => {
  const app = ui();
  app.state.dashboard = { cardTasks: [
    { id: 'A', referenceNumber: 659, title: 'Stok Opname' },
    { id: 'B', referenceNumber: 587, title: 'Audit Pekanan' }
  ] };
  app.state.taskSearch = '659';
  assert.deepEqual(Array.from(app.currentDetailTasks(), task => task.id), ['A']);

  const base = { taskType: 'audit_pekanan', taskLabel: 'Audit Pekanan', title: 'Audit Pekanan',
    status: 'berjalan', kpiStatus: 'berjalan', kpiLabel: 'Berjalan', displayKpiStatus: 'berjalan',
    startedAt: '2026-11-15T02:00:00Z', timer: { noDeadline: true }, attachments: {}, payload: {} };
  app.state.page = 'laporan';
  app.state.reportMonth = 11;
  app.state.reportYear = 2026;
  app.state.reportTaskNumber = '659';
  app.state.reportMeta = { reportTypes: [], openTasks: [
    { ...base, id: 'A', referenceNumber: 659 },
    { ...base, id: 'B', referenceNumber: 587 }
  ] };
  app.renderReportPage();
  assert.match(app.elements.openTasksList.innerHTML, /No\. 659/);
  assert.doesNotMatch(app.elements.openTasksList.innerHTML, /No\. 587/);
  assert.match(html, /class="revision-navigation hidden"/);
  assert.match(html, /\.revision-navigation \{[\s\S]*?position: fixed;/);
});

test('shipment form shows quantity, unit price and total while dashboard dates show Indonesian weekdays', () => {
  const app = ui();
  const shipment = app.renderField({ kind: 'shipmentItems', field: 'shipmentItems', label: 'Detail barang', full: true });
  assert.match(shipment, /Jumlah item \*/);
  assert.match(shipment, /Harga satuan barang \(Rp\) \*/);
  assert.match(shipment, /Total harga \(Rp\)/);
  const total = { value: '' };
  const rowFields = { itemQuantity: { value: '3' }, itemPrice: { value: '27000' } };
  app.updateShipmentItemTotal({ querySelector(selector) {
    if (selector === '[data-shipment-total]') return total;
    const name = /data-shipment-field="([^"]+)"/.exec(selector)?.[1];
    return rowFields[name] || null;
  } });
  assert.equal(total.value, 'Rp 81.000');
  app.state.dashboard = { canEditTaskStatus: false };
  const task = { id: 'MONDAY', title: 'Stok Opname 2026-11-16', referenceNumber: 1,
    taskType: 'stok_opname_raha', status: 'berjalan', kpiStatus: 'berjalan',
    kpiLabel: 'Berjalan', displayKpiStatus: 'berjalan', displayKpiLabel: 'Berjalan',
    createdAt: '2026-11-15T16:00:00Z', startedAt: '2026-11-15T16:00:00Z',
    timer: { deadlineAt: '2026-11-16T15:59:00Z' }, payload: {}, attachments: {} };
  const row = app.renderTaskRow(task, 0);
  assert.match(row, /Senin, 16 Nov 2026/);
  assert.match(row, /Deadline: Senin/);
  assert.match(row, /data-label="Dibuat">Senin/);
});

test('global number result ignores month, task type and status filters in both panels', () => {
  const app = ui();
  const found = { id: 'SEPTEMBER', referenceNumber: 91, taskType: 'pendapatan_harian',
    taskLabel: 'Pendapatan Harian', title: 'Tugas September', status: 'selesai',
    kpiStatus: 'tepat_waktu', kpiLabel: 'Tepat Waktu', displayKpiStatus: 'tepat_waktu',
    startedAt: '2026-09-14T02:00:00Z', timer: { noDeadline: true }, attachments: {}, payload: {} };
  app.state.dashboard = { cardTasks: [], tasks: [] };
  app.state.taskSearch = '91';
  app.state.taskType = 'audit_pekanan';
  app.state.kpiStatus = 'meleset';
  app.state.dashboardTaskSearchResult = found;
  app.state.dashboardTaskSearchStatus = 'ditemukan';
  assert.deepEqual(Array.from(app.currentDetailTasks(), task => task.id), ['SEPTEMBER']);

  app.state.page = 'laporan';
  app.state.reportMonth = 11;
  app.state.reportYear = 2026;
  app.state.reportTaskNumber = '91';
  app.state.reportTaskType = 'audit_pekanan';
  app.state.reportTaskStatus = 'meleset';
  app.state.reportTaskSearchResult = found;
  app.state.reportTaskSearchStatus = 'ditemukan';
  app.state.reportMeta = { reportTypes: [], openTasks: [] };
  app.renderReportPage();
  assert.match(app.elements.openTasksList.innerHTML, /No\. 91/);
  assert.match(app.elements.reportYearFilter.innerHTML, /2026/);
  assert.match(html, /height: calc\(100dvh - 48px\)/);
});

test('report cards and forms use the task period across month boundaries', () => {
  const app = ui();
  const cash = { id: 'cash', taskType: 'laporan_keadaan_kas_bank',
    startedAt: '2026-10-31T15:00:00.000Z',
    payload: { deadlineAt: '2026-11-01T14:00:00.000Z', ownerOnly: true } };
  const followUp = { id: 'follow', taskType: 'follow_up_nota_tagihan',
    startedAt: '2026-10-31T15:00:00.000Z', payload: { deadlineAt: '2026-11-01T14:00:00.000Z' } };
  app.state.reportMeta = { openTasks: [cash, followUp] };
  app.state.user = { Role: 'admin_kendari', Location: 'kendari', Name: 'Admin Kendari' };
  assert.deepEqual(Array.from(app.reportTasksForCurrentUser(), task => task.id), ['cash', 'follow']);
  app.state.reportMonth = app.state.reportFormMonth = 10;
  app.state.reportYear = app.state.reportFormYear = 2026;
  assert.equal(app.taskMatchesReportPeriod(cash), true);
  assert.equal(app.taskMatchesFormPeriod(cash), true);
  app.state.reportMonth = app.state.reportFormMonth = 11;
  assert.equal(app.taskMatchesReportPeriod(cash), false);
  assert.equal(app.taskMatchesFormPeriod(cash), false);
  assert.equal(app.taskMatchesReportPeriod(followUp), true);
  assert.equal(app.taskMatchesFormPeriod(followUp), true);
});

test('a user with no report form modules still sees assigned task cards', () => {
  const app = ui();
  app.state.user = { Id: 'owner', Name: 'Owner A', Role: 'owner', Location: 'all' };
  app.state.reportMonth = app.state.reportFormMonth = 10;
  app.state.reportYear = app.state.reportFormYear = 2026;
  app.state.reportMeta = { reportTypes: [], openTasks: [{
    id: 'owner-note', referenceNumber: 42, taskType: 'note_tugas', taskLabel: 'Tugas Notes',
    title: 'Periksa dokumen', assigneeRole: 'owner', assigneeName: 'Owner A', status: 'berjalan',
    kpiStatus: 'berjalan', kpiLabel: 'Berjalan', startedAt: '2026-10-21T02:00:00.000Z',
    timer: { noDeadline: true }, attachments: {}, payload: {}
  }] };
  app.renderReportPage();
  assert.match(app.elements.openTasksList.innerHTML, /Periksa dokumen/);
  assert.match(app.elements.dynamicReportFields.innerHTML, /Tidak ada modul laporan/);
  app.state.reportMeta.openTasks = Array.from({ length: 85 }, (_, index) => ({
    ...app.state.reportMeta.openTasks[0], id: 'owner-note-' + index,
    referenceNumber: index + 1, title: 'Tugas ke-' + (index + 1)
  }));
  app.renderReportPage();
  assert.match(app.elements.openTasksList.innerHTML, /Tugas ke-85/);
});

test('auditor report task card displays the arrival details supplied by an admin', () => {
  const app = ui();
  app.state.user = { Id: 'aud', Name: 'Auditor', Role: 'auditor', Location: 'all' };
  app.state.reportMonth = app.state.reportFormMonth = 10;
  app.state.reportYear = app.state.reportFormYear = 2026;
  app.state.reportMeta = { reportTypes: [], openTasks: [{
    id: 'arrival-audit', referenceNumber: 52, linkedReferenceNumber: 1, taskType: 'audit_barang_tiba',
    taskLabel: 'Pemeriksaan Rincian Barang Tiba', title: 'Periksa rincian barang tiba Admin Raha',
    assigneeRole: 'auditor', assigneeName: 'Auditor', status: 'berjalan',
    kpiStatus: 'berjalan', kpiLabel: 'Berjalan', startedAt: '2026-10-21T02:00:00Z',
    detailText: 'Rincian barang tiba: 2 dus oli\n1 kotak filter',
    timer: { noDeadline: true }, attachments: {}, payload: {},
    sourceHistory: [{ reportId: 'R1', submittedAt: '2026-10-21T02:00:00Z', reporter: 'Admin Raha',
      fields: { arrivedSummary: '2 dus oli\n1 kotak filter' }, attachments: {} }]
  }] };
  app.renderReportPage();
  assert.match(app.elements.openTasksList.innerHTML, /Nomor terhubung pelapor: No\. 1/);
  assert.match(app.elements.openTasksList.innerHTML, /Riwayat laporan yang diperiksa/);
  assert.match(app.elements.openTasksList.innerHTML, /Rincian barang tiba: 2 dus oli/);
  assert.match(app.elements.openTasksList.innerHTML, /1 kotak filter/);
  assert.doesNotMatch(app.renderTaskDetail(app.state.reportMeta.openTasks[0], true), /2 dus oli|1 kotak filter/);
  assert.doesNotMatch(app.elements.openTasksList.innerHTML, /task-chip-attachments/);
  app.elements.openTasksList.querySelectorAll = () => [{ dataset: { reportHistoryTask: 'arrival-audit' }, open: true }];
  app.renderReportPage();
  assert.match(app.elements.openTasksList.innerHTML, /data-report-history-task="arrival-audit" open/);
});

test('arrival report form requires the IPOS note number immediately after arrival details', () => {
  const app = ui();
  const fields = app.REPORT_FORMS.rincian_barang_tiba;
  const detailsIndex = fields.findIndex(field => field.field === 'arrivedSummary');
  const number = fields[detailsIndex + 1];
  assert.equal(number.field, 'iposNotaNumber');
  assert.equal(number.label, 'Nomor nota IPOS');
  assert.equal(number.required, true);
  assert.match(app.renderField(number), /data-field="iposNotaNumber" type="text" required/);
});

test('stock opname and technician forms have repeatable photo sections with mandatory fields', () => {
  const app = ui();
  app.state.repeatPhotoSeq = 0;
  for (const type of ['stok_opname_raha', 'stok_opname_auditor']) {
    const fields = app.REPORT_FORMS[type];
    assert.equal(fields.find(field => field.field === 'totalNominal').required, true);
    assert.equal(fields.find(field => field.field === 'stockListPhoto').required, true);
    assert.equal(fields.find(field => field.field === 'iposStockProof').required, true);
    assert.match(app.renderField(fields.find(field => field.kind === 'repeatPhotos')), /Tambah barang/);
  }
  const technician = app.REPORT_FORMS.audit_alat_teknisi;
  assert.equal(technician.find(field => field.field === 'technicianTablePhoto').required, true);
  const item = app.renderField(technician.find(field => field.kind === 'repeatPhotos'));
  assert.match(item, /Foto fisik barang/);
  assert.match(item, /data-repeat-description required/);
});

test('task history shows initial and revised notes with their own files safely', () => {
  const app = ui();
  app.state.user = { Role: 'auditor', Location: 'all' };
  const history = app.renderTaskHistory({ taskType: 'audit_barang_tiba', sourceHistory: [
    { reportId: 'R1', submittedAt: '2026-10-01T04:00:00Z', reporter: 'Admin Raha',
      fields: { description: '<awal>' }, attachments: { proof: [{ id: 'F1', name: 'awal.jpg' }] } },
    { reportId: 'R2', submittedAt: '2026-10-02T04:00:00Z', reporter: 'Admin Raha',
      fields: { description: 'revisi' }, attachments: { proof: [{ id: 'F2', name: 'revisi.jpg' }] } }
  ] });
  assert.match(history, /Riwayat laporan yang diperiksa \(2\)/);
  assert.match(history, /&lt;awal&gt;/);
  assert.doesNotMatch(history, /<awal>/);
  assert.match(history, /awal\.jpg/);
  assert.match(history, /revisi\.jpg/);
});

test('bank history shows each ordinary report, range and files without calling it a revision', () => {
  const app = ui();
  const history = app.renderTaskHistory({ id: 'BANK', taskType: 'audit_pekanan', sourceHistory: [
    { reportId: 'R1', submittedAt: '2026-10-01T04:00:00Z', reporter: 'Admin Kendari',
      fields: { bankName: 'bri_kendari', reportStartDate: '2026-09-24', reportEndDate: '2026-09-30' },
      attachments: { proof: [{ id: 'F1', name: 'bri.jpg' }] } },
    { reportId: 'R2', submittedAt: '2026-10-02T04:00:00Z', reporter: 'Admin Kendari',
      fields: { bankName: 'mandiri', reportStartDate: '2026-09-24', reportEndDate: '2026-09-30' }, attachments: {} }
  ] });
  assert.match(history, /Laporan BRI Kendari/);
  assert.match(history, /Laporan Mandiri/);
  assert.match(history, /Rentang laporan: 24\/09\/2026 - 30\/09\/2026/);
  assert.match(history, /bri\.jpg/);
  assert.doesNotMatch(history, /Setoran \/ revisi|Revisi 2/);
  app.state.reportHistoryOpen.BANK = true;
  assert.match(app.renderTaskHistory({ id: 'BANK', sourceHistory: [
    { reportId: 'R3', submittedAt: '2026-10-03T04:00:00Z', reporter: 'Admin Kendari',
      revisionCount: 1, fields: { bankName: 'mandiri' }, attachments: {} }
  ] }), /data-report-history-task="BANK" open/);
});

test('report upload fields and note composer offer clipboard image pasting', () => {
  const app = ui();
  assert.match(app.renderField(app.REPORT_FORMS.pendapatan_harian.find(field => field.field === 'physicalCash')),
    /data-paste-image="physicalCash"/);
  assert.doesNotMatch(app.renderField(app.REPORT_FORMS.laporan_akun_bank.find(field => field.field === 'bankStatement')),
    /data-paste-image/);
  assert.match(html, /id="notePasteImage"/);
  assert.match(html, /pasteAdditionalTaskImage/);
  assert.match(html, /\.field \{[\s\S]*?position: relative;/);
  assert.match(html, /\.task-file-add \{ position: relative; \}/);
  const pasted = app.imagesFromPasteEvent({ clipboardData: { items: [
    { kind: 'file', getAsFile: () => ({ type: 'image/png', size: 4 }) },
    { kind: 'file', getAsFile: () => ({ type: 'application/pdf', size: 4 }) }
  ] } });
  assert.equal(pasted.length, 1);
  assert.match(pasted[0].name, /^tempel-\d+-1\.png$/);
});

test('removing one selected report file also removes it from prepared uploads', async () => {
  const app = ui();
  app.elements.reportType.value = 'laporan_akun_bank';
  const first = { name: 'lama <1>.jpg', size: 1024, lastModified: 1 };
  const second = { name: 'dipakai.jpg', size: 2048, lastModified: 2 };
  const counter = { innerHTML: '', textContent: '' };
  const status = { textContent: '' };
  const input = { dataset: { fileField: 'bankAccountProof' }, files: [first, second], closest() { return field; } };
  const field = { hidden: false, querySelector(selector) {
    if (selector === '[data-file-field]') return input;
    if (selector === '[data-file-count]') return counter;
    return null;
  } };
  const originalQuery = app.document.querySelector;
  app.document.querySelector = selector => selector === '[data-bank-upload-status]' ? status : originalQuery(selector);
  app.document.querySelectorAll = selector => selector === '[data-file-field]' ? [input] : [];

  app.updateSelectedFileCount(input);
  assert.match(counter.innerHTML, /data-remove-report-file="0"/);
  assert.match(counter.innerHTML, /data-remove-report-file="1"/);
  assert.match(counter.innerHTML, /lama &lt;1&gt;\.jpg/);
  assert.doesNotMatch(counter.innerHTML, /lama <1>\.jpg/);
  await app.refreshBankUploadPreparation();
  assert.match(counter.innerHTML, /Lihat dipakai\.jpg/);

  app.removeSelectedReportFile({ dataset: { removeReportFile: '0' }, closest() { return field; } });
  await app.bankUploadPreparation.promise;
  assert.deepEqual(Array.from(input.files, file => file.name), ['dipakai.jpg']);
  assert.deepEqual(Array.from(app.bankUploadPreparation.result.entries, entry => entry.file.name), ['dipakai.jpg']);
  assert.doesNotMatch(counter.innerHTML, /lama &lt;1&gt;\.jpg/);
  assert.match(counter.innerHTML, /data-remove-report-file="0"/);

  app.removeSelectedReportFile({ dataset: { removeReportFile: '0' }, closest() { return field; } });
  await app.bankUploadPreparation.promise;
  assert.equal(input.files.length, 0);
  assert.equal(counter.textContent, 'Belum ada file dipilih.');
  assert.equal(app.bankUploadPreparation.result.entries.length, 0);
});

function ui() {
  const activePointers = new Set();
  const stageClasses = new Set();
  const mentionClasses = new Set(['hidden']);
  const jumpClasses = new Set(['hidden']);
  const fakeRevisionButton = () => {
    const classes = new Set(['hidden']);
    const position = { textContent: '' };
    return { position, classList: { toggle(name, enabled) {
      if (enabled) classes.add(name); else classes.delete(name);
    }, contains(name) { return classes.has(name); } },
    querySelector() { return position; }, setAttribute() {} };
  };
  const elements = {
    revisionNavigation: { classList: { add() {}, toggle() {} } },
    revisionJump: fakeRevisionButton(),
    revisionAnswerJump: fakeRevisionButton(),
    laporanPage: { classList: { toggle() {} }, querySelector() { return elements.reportTasksPanel; } },
    reportTasksPanel: { scrollIntoView() {} },
    notePasswordInput: { value: '', focus() {} },
    notePasswordDialog: {
      classList: {
        hidden: true,
        add() { this.hidden = true; },
        remove() { this.hidden = false; }
      }
    },
    imageViewerStage: {
      clientWidth: 400, clientHeight: 300,
      getBoundingClientRect() { return { left: 100, top: 50, width: 400, height: 300 }; },
      classList: {
        add(name) { stageClasses.add(name); },
        remove(name) { stageClasses.delete(name); },
        toggle(name, enabled) { if (enabled) stageClasses.add(name); else stageClasses.delete(name); },
        contains(name) { return stageClasses.has(name); }
      },
      setPointerCapture(id) { activePointers.add(id); },
      hasPointerCapture(id) { return activePointers.has(id); },
      releasePointerCapture(id) { activePointers.delete(id); }
    },
    imageViewerImage: {
      naturalWidth: 800, naturalHeight: 600,
      style: { values: {}, setProperty(name, value) { this.values[name] = value; } }
    },
    imageViewerZoomLabel: { textContent: '' },
    imageViewerZoomOut: { disabled: false },
    imageViewerZoomIn: { disabled: false },
    reportType: { value: 'audit_pekanan' },
    reportMonthFilter: { value: '', innerHTML: '' },
    reportYearFilter: { value: '', innerHTML: '' },
    reportTaskTypeFilter: { value: '', innerHTML: '' },
    reportTaskStatusFilter: { value: '' },
    reportTaskNumberFilter: { value: '' },
    managerTaskSearch: { value: '' },
    managerTaskTypeFilter: { value: '' },
    managerTaskMonthFilter: { value: '' },
    managerTaskYearFilter: { value: '' },
    reportFormMonthFilter: { value: '', innerHTML: '' },
    reportFormYearFilter: { value: '', innerHTML: '' },
    openTasksList: { innerHTML: '', items: [], querySelectorAll(selector) {
      return selector === '[data-task-id]' ? this.items : [];
    } },
    dynamicReportFields: { innerHTML: '' },
    relatedTaskSelect: { value: '' },
    bankSelect: { value: '', disabled: false, options: [
      '', 'bri_kendari', 'bri_raha', 'mandiri', 'bank_sultra', 'aladin_syariah'
    ].map(value => ({ value, textContent: '', disabled: false })) },
    noteInput: { id: 'noteInput', value: '', selectionStart: 0, selectionEnd: 0, dataset: {},
      getBoundingClientRect() { return { left: 20, top: 100, bottom: 140 }; },
      focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } },
    noteMentionPicker: { innerHTML: '', style: {}, classList: {
      add(name) { mentionClasses.add(name); }, remove(name) { mentionClasses.delete(name); },
      contains(name) { return mentionClasses.has(name); }
    } },
    noteMentionsJump: { classList: { toggle(name, enabled) { if (enabled) jumpClasses.add(name); else jumpClasses.delete(name); }, contains(name) { return jumpClasses.has(name); } } },
    noteMentionsCount: { textContent: '' }
  };
  elements.auditAddButton = { disabled: false };
  elements.auditRemoveButton = { disabled: false };
  elements.auditBankTitle = { textContent: '' };
  elements.auditRows = [{ querySelector(selector) {
    if (selector === '[data-audit-bank]') return elements.bankSelect;
    if (selector === '[data-remove-audit-bank]') return elements.auditRemoveButton;
    if (selector === '[data-audit-bank-title]') return elements.auditBankTitle;
    return null;
  } }];
  const context = {
    File: class { constructor(parts, name, options) { this.name = name; this.type = options.type; this.size = parts[0].size || 0; } },
    DataTransfer: class {
      constructor() { this.files = []; this.items = { add: file => this.files.push(file) }; }
    },
    URL: { createObjectURL(file) { return 'blob:' + file.name; }, revokeObjectURL() {} },
    KpiBankUpload: { async prepare(entries) {
      return { entries, bytes: entries.reduce((sum, entry) => sum + entry.file.size, 0) };
    } },
    document: { addEventListener() {}, getElementById(id) { return elements[id]; },
      querySelector(selector) {
        if (selector === '[data-field="relatedTaskId"]') return elements.relatedTaskSelect;
        if (selector === '[data-add-audit-bank]') return elements.auditAddButton;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === '[data-audit-bank-row]') return elements.auditRows;
        if (selector === '[data-timer]') return elements.timer ? [elements.timer] : [];
        return [];
      } },
    window: { innerWidth: 400, innerHeight: 800,
      setInterval() { return 1; }, clearInterval() {}, setTimeout() { return 1; }, clearTimeout() {} },
    localStorage: { getItem() { return null; } },
    sessionStorage: { getItem() { return null; } }
  };
  vm.runInNewContext(inlineScript + '\nglobalThis.__ui = { state, REPORT_FORMS, bankUploadPreparation, renderField, updateShipmentItemTotal, bankCalendarMarkup, bankCalendarDayState, chooseBankCalendarDay, revisionChecklistOptions, imagesFromPasteEvent, renderRepeatPhotoRow, renderTaskHistory, renderTaskRow, renderTaskDetail, renderTaskAttachmentCell, renderTaskFileCell, renderTimerCell, renderTimerHistory, taskDeadlineText, sortReportTaskCards, filteredManagerTasks, movedKpiCards, currentDetailTasks, toggleNote, closeNotePasswordDialog, resetImageViewerView, setImageViewerZoom, handleImageViewerWheel, handleImageViewerPointerDown, handleImageViewerPointerMove, endImageViewerPointer, imageViewerSelection, updateAuditBankOptions, handleNoteMentionInput, selectNoteMention, renderNoteMentionText, renderNoteMentionJump, renderNoteReactionControls, renderNoteReactionCounts, taskMatchesFormPeriod, taskMatchesReportPeriod, reportTasksForCurrentUser, renderReportPage, renderRevisionNavigation, jumpToNextRevision, updateTimers, updateSelectedFileCount, removeSelectedReportFile, refreshBankUploadPreparation };', context);
  return { ...context.__ui, elements, document: context.document };
}

test('weekly bank task and its audit show one detail button per reported bank', () => {
  const app = ui();
  const banks = ['bri_kendari', 'bri_raha', 'mandiri', 'bank_sultra', 'aladin_syariah'];
  const attachments = Object.fromEntries(banks.map((bank, index) => [
    'bankAccountProof_' + bank,
    [{ id: 'file-' + index, name: bank + '.jpg', mimeType: 'image/jpeg' }]
  ]));
  attachments.bankStatement_bri_kendari = [{ id: 'pdf-1', name: 'bri.pdf', mimeType: 'application/pdf' }];
  for (const task of [
    { taskType: 'laporan_akun_bank', title: 'Laporan akun bank pekanan Kendari', attachments },
    { taskType: 'audit_pekanan', title: 'Audit laporan akun bank pekanan Kendari', attachments }
  ]) {
    const markup = app.renderTaskAttachmentCell(task);
    assert.equal((markup.match(/>Detail<\/button>/g) || []).length, 5);
    for (const label of ['BRI Kendari', 'BRI Raha', 'Mandiri', 'Bank Sultra', 'Bank Aladin Syariah']) {
      assert.ok(markup.includes('<span class="bank-attachment-label">' + label + '</span>'));
    }
    assert.equal((markup.match(/bri\.pdf/g) || []).length, 4); // name in button attributes and text
  }
});

test('criticized task labels its Kendala evidence for the task owner', () => {
  const app = ui();
  const proof = [{ id: 'voice-1', name: 'kendala.webm', mimeType: 'audio/webm' }];
  const bank = app.renderTaskAttachmentCell({ taskType: 'laporan_akun_bank', title: 'Laporan akun bank',
    attachments: { bankAccountProof_mandiri: [{ id: 'photo-1', name: 'foto.jpg', mimeType: 'image/jpeg' }],
      kendalaProof_mandiri: proof } });
  assert.match(bank, /Bukti kendala Mandiri/);
  assert.match(bank, /kendala\.webm/);
  const daily = app.renderTaskAttachmentCell({ taskType: 'pendapatan_harian',
    attachments: { kendalaProof: proof } });
  assert.match(daily, /Bukti kendala/);
  assert.match(daily, /kendala\.webm/);
});

test('image popup keeps the clicked attachment number when earlier files include a PDF', () => {
  const app = ui();
  const scope = { querySelectorAll() { return buttons; } };
  const buttons = Array.from({ length: 17 }, (_, index) => ({
    dataset: { fileId: index === 16 ? 'same-as-16' : 'file-' + index,
      fileName: index === 0 ? 'statement.pdf' : (index + 1) + '.jpg',
      fileMime: index === 0 ? 'application/pdf' : 'image/jpeg' },
    closest() { return scope; }
  }));
  buttons[15].dataset.fileId = 'same-as-16';
  const selection = app.imageViewerSelection(buttons[16]);
  assert.equal(selection.files.length, 16);
  assert.equal(selection.index, 15);
  assert.equal(selection.files[selection.index].displayNumber, 17);
  assert.equal(selection.files[selection.index].displayTotal, 17);
  assert.equal(selection.files[selection.index].name, '17.jpg');
});

test('every task deadline has a visible value even when no deadline is configured', () => {
  const app = ui();
  assert.equal(app.taskDeadlineText({ timer: { noDeadline: true } }), 'Deadline: Tidak ada');
  assert.equal(app.taskDeadlineText({ timer: {} }), 'Deadline: Belum ditentukan');
  assert.match(app.taskDeadlineText({ timer: { deadlineAt: '2026-10-12T14:00:00Z' } }), /^Deadline: /);
});

test('Sales Director card title shows cumulative month files to Sales Director, auditor and owner', () => {
  const app = ui();
  app.state.user = { Role: 'sales_director', Name: 'Sales Director' };
  app.state.selectedCard = 'sales_director';
  app.state.dashboard = { canEditTaskStatus: false };
  const base = { id: 'sales-1', taskType: 'sales_upload_harian_1_10', title: 'Upload Harian Sales Director 1-10 File',
    status: 'selesai', kpiStatus: 'tepat_waktu', kpiLabel: 'Tepat Waktu',
    startedAt: '2026-10-22T01:00:00Z', completedAt: '2026-10-22T02:00:00Z',
    timer: { noDeadline: true }, payload: {}, attachments: {}, salesFileCumulative: 6 };
  assert.match(app.renderTaskRow(base, 0), /Akumulasi lampiran sejak awal bulan: 6 file/);
  assert.doesNotMatch(app.renderTaskRow({ ...base, kpiStatus: 'meleset' }, 0), /Akumulasi lampiran/);
  assert.doesNotMatch(app.renderTaskRow({ ...base, status: 'berjalan' }, 0), /Akumulasi lampiran/);
  assert.doesNotMatch(app.renderTaskRow({ ...base, taskType: 'sales_upload_harian_10' }, 0), /Akumulasi lampiran/);
  app.state.user.Role = 'auditor';
  assert.match(app.renderTaskRow(base, 0), /Akumulasi lampiran sejak awal bulan: 6 file/);
  app.state.user.Role = 'owner';
  assert.match(app.renderTaskRow(base, 0), /Akumulasi lampiran sejak awal bulan: 6 file/);
  app.state.selectedCard = 'owner';
  assert.doesNotMatch(app.renderTaskRow(base, 0), /Akumulasi lampiran/);
});

test('canceling a note checkbox prompt keeps the checkbox unchanged', () => {
  const app = ui();
  const checkbox = { checked: true };
  app.toggleNote('note-1', true, checkbox);
  assert.equal(checkbox.checked, false);
  assert.equal(app.elements.notePasswordDialog.classList.hidden, false);
  assert.equal(app.state.pendingNoteToggle.id, 'note-1');
  app.closeNotePasswordDialog();
  assert.equal(app.state.pendingNoteToggle, null);
  assert.equal(app.elements.notePasswordDialog.classList.hidden, true);
});

test('image opens fitted at 100% and zoom stays anchored under the pointer', () => {
  const app = ui();
  app.resetImageViewerView();
  assert.equal(app.state.imageViewerZoom, 1);
  assert.equal(app.elements.imageViewerZoomLabel.textContent, '100%');
  assert.equal(app.state.imageViewerPanX, 0);
  app.setImageViewerZoom(2, { x: 50, y: 250 });
  assert.equal(app.state.imageViewerZoom, 2);
  assert.equal(app.state.imageViewerPanX, 150);
  assert.equal(app.state.imageViewerPanY, -100);
  assert.equal(app.elements.imageViewerImage.style.values['--image-zoom'], '2');
  app.setImageViewerZoom(1);
  assert.equal(app.state.imageViewerPanX, 0);
  assert.equal(app.state.imageViewerPanY, 0);
});

test('wheel zoom focuses on the pointer and click drag stays within image bounds', () => {
  const app = ui();
  app.resetImageViewerView();
  let prevented = false;
  app.handleImageViewerWheel({ clientX: 150, clientY: 300, deltaY: -350, deltaMode: 0,
    preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(app.state.imageViewerZoom > 1);
  assert.ok(app.state.imageViewerPanX > 0);
  const oldPanX = app.state.imageViewerPanX;
  app.handleImageViewerPointerDown({ pointerId: 1, pointerType: 'mouse', button: 0,
    clientX: 200, clientY: 150, preventDefault() {} });
  app.handleImageViewerPointerMove({ pointerId: 1, clientX: 1000, clientY: 150,
    preventDefault() {} });
  assert.ok(app.state.imageViewerPanX >= oldPanX);
  assert.equal(app.state.imageViewerPanX,
    (400 * app.state.imageViewerZoom - 400) / 2);
  app.endImageViewerPointer({ pointerId: 1, type: 'pointerup' });
  assert.equal(app.state.imageViewerDrag, null);
});

test('two touch pointers can pinch to zoom', () => {
  const app = ui();
  app.resetImageViewerView();
  app.handleImageViewerPointerDown({ pointerId: 1, pointerType: 'touch', clientX: 200,
    clientY: 150, preventDefault() {} });
  app.handleImageViewerPointerDown({ pointerId: 2, pointerType: 'touch', clientX: 300,
    clientY: 150, preventDefault() {} });
  app.handleImageViewerPointerMove({ pointerId: 2, clientX: 400, clientY: 150,
    preventDefault() {} });
  assert.equal(app.state.imageViewerZoom, 2);
  app.endImageViewerPointer({ pointerId: 2, type: 'pointerup' });
  assert.equal(app.state.imageViewerPinch, null);
  assert.equal(app.state.imageViewerDrag.id, '1');
  const panBeforeDrag = app.state.imageViewerPanX;
  app.handleImageViewerPointerMove({ pointerId: 1, clientX: 170, clientY: 150,
    preventDefault() {} });
  assert.ok(app.state.imageViewerPanX < panBeforeDrag);
});

test('auditor bank rows require a task, align controls and disable completed banks', () => {
  const app = ui();
  const fields = app.REPORT_FORMS.audit_pekanan;
  assert.equal(fields.find(field => field.field === 'relatedTaskId').required, true);
  assert.equal(fields.find(field => field.field === 'relatedTaskId').full, true);
  assert.equal(fields.find(field => field.kind === 'auditBankReports').full, true);
  app.state.user = { Role: 'auditor', Location: 'all', Name: 'Auditor A' };
  app.state.reportMeta = { openTasks: [{ id: 'AUDIT-1', taskType: 'audit_pekanan',
    assigneeRole: 'auditor', assigneeLocation: 'all', assigneeName: 'Auditor A',
    payload: { auditBankReports: { mandiri: { reportId: 'RPT-1' } } } }] };
  app.updateAuditBankOptions();
  assert.equal(app.elements.bankSelect.disabled, true);
  assert.equal(app.elements.auditAddButton.disabled, true);
  app.elements.relatedTaskSelect.value = 'AUDIT-1';
  app.updateAuditBankOptions();
  assert.equal(app.elements.bankSelect.disabled, false);
  assert.equal(app.elements.auditAddButton.disabled, false);
  assert.equal(app.elements.bankSelect.options.find(item => item.value === 'mandiri').disabled, true);
  assert.equal(app.elements.bankSelect.options.find(item => item.value === 'bri_raha').disabled, false);
});

test('typing @ shows user suggestions and inserts a linked name', () => {
  const app = ui();
  app.state.dashboard = { mentionUsers: [{ id: 'U2', name: 'Admin Kendari' }], noteMentions: [] };
  app.elements.noteInput.value = 'Halo @Adm';
  app.elements.noteInput.selectionStart = app.elements.noteInput.value.length;
  app.elements.noteInput.selectionEnd = app.elements.noteInput.value.length;
  app.handleNoteMentionInput({ target: app.elements.noteInput });
  assert.equal(app.elements.noteMentionPicker.classList.contains('hidden'), false);
  assert.match(app.elements.noteMentionPicker.innerHTML, /@Admin Kendari/);
  app.selectNoteMention('U2');
  assert.equal(app.elements.noteInput.value, 'Halo @Admin Kendari ');
  assert.deepEqual(JSON.parse(app.elements.noteInput.dataset.mentionedUserIds), ['U2']);
  assert.match(app.renderNoteMentionText('Halo @Admin Kendari', ['U2']), /class="note-mention"/);
  app.state.dashboard.noteMentions = [{ noteId: 'N1', commentId: '' }];
  app.renderNoteMentionJump();
  assert.equal(app.elements.noteMentionsJump.classList.contains('hidden'), false);
  assert.equal(app.elements.noteMentionsCount.textContent, '1');
});

test('note reaction picker contains exactly the seven allowed emojis', () => {
  const app = ui();
  const note = { id: 'N1', myReaction: '🕋', reactions: { '🕋': 2, '😂': 1 } };
  const markup = app.renderNoteReactionControls(note);
  assert.equal((markup.match(/data-reaction-emoji=/g) || []).length, 7);
  for (const emoji of ['👍🏽', '🏳️', '⭐', '🔥', '❤️', '💎', '🕋']) assert.ok(markup.includes(emoji));
  assert.ok(!markup.includes('😂'));
  const counts = app.renderNoteReactionCounts(note);
  assert.match(counts, /🕋 2/);
  assert.ok(!counts.includes('😂'));
});


test('period report forms select a numbered task and Bank Jago audit selects its reported date', () => {
  const app = ui();
  const now = new Date();
  assert.equal(app.state.reportFormMonth, now.getMonth() + 1);
  assert.equal(app.state.reportFormYear, now.getFullYear());
  assert.match(html, /id="reportFormMonthFilter"/);
  assert.match(html, /id="reportFormYearFilter"/);
  const types = [
    'pendapatan_harian', 'laporan_akun_bank',
    'laporan_saldo_bank_jago', 'rekap_storan_setengah_bulan',
    'sales_upload_harian_10', 'sales_upload_harian_1_10', 'audit_bank_jago',
    'laporan_investor', 'laporan_raport_fee_freelance'
  ];
  for (const type of types) {
    const form = app.REPORT_FORMS[type];
    assert.equal(form.some(field => field.field === 'reportDate'), type === 'audit_bank_jago', type);
    assert.equal(form.find(field => field.field === 'relatedTaskId').required, true, type);
  }
  const task = { startedAt: new Date(now.getFullYear(), now.getMonth(), 8, 12).toISOString() };
  assert.equal(app.taskMatchesFormPeriod(task), true);
  app.state.reportFormMonth = now.getMonth() === 0 ? 12 : now.getMonth();
  app.state.reportFormYear = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  assert.equal(app.taskMatchesFormPeriod(task), false);
});


test('Admin Kendari cash-bank report keeps the report-date field', () => {
  const fields = ui().REPORT_FORMS.laporan_keadaan_kas_bank;
  assert.equal(fields.some(field => field.kind === 'date' && field.field === 'reportDate'), true);
  assert.equal(fields.some(field => field.field === 'relatedTaskId'), false);
});

test('barang-tiba proof is optional in the form and cash total renders only for Admin Kendari', () => {
  const app = ui();
  const proofField = app.REPORT_FORMS.audit_barang_tiba.find(field => field.field === 'auditProof');
  assert.equal(proofField.required, undefined);
  assert.doesNotMatch(app.renderField(proofField), /type="file"[^>]*required/);
  const calculator = app.REPORT_FORMS.laporan_keadaan_kas_bank.find(field => field.kind === 'bankCashCalculator');
  const calculatorHtml = app.renderField(calculator);
  assert.match(calculatorHtml, /BRI/);
  assert.match(calculatorHtml, /Mandiri/);
  assert.match(calculatorHtml, /Bank Sultra/);
  assert.match(calculatorHtml, /data-add-bank-cash/);
  const task = { taskType: 'laporan_keadaan_kas_bank', detailText: '',
    payload: { bankCashEntries: [{ bankName: 'BRI', amount: 5000000 }], bankCashTotal: 5000000 } };
  app.state.user = { Role: 'admin_kendari', Location: 'kendari' };
  assert.match(app.renderTaskDetail(task), /Total kas bank: Rp5\.000\.000/);
  app.state.user = { Role: 'owner', Location: 'all' };
  assert.doesNotMatch(app.renderTaskDetail(task), /Total kas bank/);
});

test('investor form explains five checks and allows optional proof per selected task', () => {
  const app = ui();
  const fields = app.REPORT_FORMS.laporan_investor;
  assert.equal(fields.some(field => field.field === 'reportProof'), false);
  const select = fields.find(field => field.field === 'relatedTaskId');
  assert.match(select.help, /Cek analisa laba jual/);
  assert.match(select.help, /Cek pegangan karyawan/);
  assert.match(select.help, /Validasi sales/);
  assert.match(select.help, /laporan Bank Jago/);
  assert.match(select.help, /5\. Pastikan bulan yang akan di laporkan sudah bersih dari penjualan kredit\./);
  app.state.user = { Id: 'AUD', Name: 'Auditor', Role: 'auditor', Location: 'all' };
  app.state.reportMeta = { openTasks: [] };
  assert.match(app.renderField(select), /class="investor-help"/);
  app.state.investorCheckSeq = 0;
  const html = app.renderField(fields.find(field => field.kind === 'investorTasks'));
  assert.match(html, /Tambahkan tugas/);
  assert.match(html, /setelah kelimanya disetor/);
  assert.match(html, /Bukti hasil pemeriksaan \(opsional\)/);
  assert.doesNotMatch(html, /type="file"[^>]*required/);
});

test('browser countdown follows the displayed calendar deadline across a day boundary', () => {
  const app = ui();
  const now = Date.now();
  const classes = new Set();
  app.elements.timer = {
    dataset: {
      paused: 'false', remaining: String(48 * 60 * 60 * 1000),
      start: String(now - 36 * 60 * 60 * 1000),
      serverNow: new Date(now - 36 * 60 * 60 * 1000).toISOString(),
      refreshAt: new Date(now - 12 * 60 * 60 * 1000).toISOString(),
      reason: ''
    },
    classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } },
    textContent: ''
  };
  app.updateTimers();
  assert.match(app.elements.timer.textContent, /^Sisa (11j 59m|12j 0m)/);
  app.elements.timer.dataset.paused = 'true';
  app.elements.timer.dataset.reason = 'izin';
  app.updateTimers();
  assert.equal(app.elements.timer.textContent, 'Pause: izin');
  assert.equal(classes.has('paused'), true);
});

test('timer display uses calendar time and completed task file row offers an additional upload', () => {
  const app = ui();
  const task = { id: 'TASK-1', status: 'berjalan', timer: {
    remainingMs: 18 * 60 * 60 * 1000,
    calendarRemainingMs: 2 * 24 * 60 * 60 * 1000,
    deadlineAt: '2026-10-19T03:25:00.000Z', serverNow: '2026-10-17T03:25:00.000Z'
  } };
  assert.match(app.renderTimerCell(task), /data-remaining="172800000"/);
  assert.match(app.taskDeadlineText(task), /^Deadline: Senin, 19 Okt 2026/);
  const completed = { id: 'TASK-1', status: 'selesai', canAddAttachments: true, attachments: {} };
  assert.match(app.renderTaskFileCell(completed), /Tambah file/);
  assert.match(app.renderTaskFileCell(completed), /data-task-id="TASK-1"/);
  assert.doesNotMatch(app.renderTaskFileCell({ ...completed, canAddAttachments: false }), /Tambah file/);
  assert.doesNotMatch(app.renderTaskFileCell({ ...completed, status: 'berjalan' }), /Tambah file/);
});

test('historical weekly follow-up remains visible in both its start and deadline months', () => {
  const app = ui();
  const task = { taskType: 'follow_up_nota_tagihan', startedAt: '2026-09-27T16:00:00.000Z',
    payload: { deadlineAt: '2026-10-03T15:59:59.999Z' } };
  app.state.reportFormMonth = 9;
  app.state.reportFormYear = 2026;
  assert.equal(app.taskMatchesFormPeriod(task), true);
  app.state.reportFormMonth = 10;
  assert.equal(app.taskMatchesFormPeriod(task), true);
  app.state.reportFormMonth = 11;
  assert.equal(app.taskMatchesFormPeriod(task), false);
});

test('auditor Kendala choices follow source form fields and report panels have a draggable divider', () => {
  const app = ui();
  for (const type of ['audit_harian', 'audit_kasbon', 'audit_barang_tiba']) {
    const checklist = app.REPORT_FORMS[type].find(field => field.kind === 'revisionChecklist');
    assert.ok(checklist, type);
    assert.match(app.renderField(checklist), /data-revision-choice=/);
  }
  assert.match(app.revisionChecklistOptions('pendapatan_harian', 'kendari'), /Total setoran harian/);
  assert.doesNotMatch(app.revisionChecklistOptions('pendapatan_harian', 'kendari'), /Bukti storan bank/);
  assert.match(app.revisionChecklistOptions('pendapatan_harian', 'raha'), /Bukti storan bank/);
  assert.match(app.renderField(app.REPORT_FORMS.audit_pekanan.find(field => field.kind === 'auditBankReports')),
    /data-revision-checklist/);
  assert.match(html, /id="reportResizer"[^>]*role="separator"/);
  assert.match(html, /reportResizer\.addEventListener\('pointermove'/);
});
