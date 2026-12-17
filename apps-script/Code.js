/* eslint-disable no-unused-vars -- Apps Script calls these functions by name from its triggers */
/**
 * Levi's Ledger: Google Apps Script for levisledger@gmail.com (spec §14, §23, §24).
 *
 * What it does (all free, runs in Google's cloud, never on a home computer):
 *   - intake()        every 15 minutes: forwarded receipt emails -> the app's inbox. Also copies new receipt files to Drive.
 *   - watchdog()      every hour: checks the app and the database, emails ALERT_EMAIL only when something needs a person.
 *   - backupWeekly()  Sundays about 3 AM: full database backup to Drive, receipt copies, checksum manifest.
 *   - exportMonthly() 1st of the month: a dated export kept in Drive.
 *
 * Setup (Jeff, once): see docs/OPERATIONS.md "Set up the Google Apps Script". Script properties needed:
 *   LEDGER_FUNCTIONS_URL  https://gvtvitcckqupzvgztjua.supabase.co/functions/v1
 *   LEDGER_KEY            the connection key from the app (Setup > System health > Create connection key)
 *   ALERT_EMAIL           where problem emails go (Jeff's address)
 * Then run setup() once from the editor and accept Google's permission screen.
 *
 * Safety: email content is untrusted. Only PDF and picture attachments (or the email turned into a PDF when there is
 * no attachment) are sent, and the server re-checks the sender and the file type. Links are never opened. Nothing is
 * ever deleted: emails are only labelled; Drive files are only added.
 */

var VERSION = '2026-12-17';
var APP_URL = 'https://levis-ledger.vercel.app/';
var RESTORE_URL = 'https://supabase.com/dashboard/project/gvtvitcckqupzvgztjua';
var MAX_FILE_BYTES = 10 * 1024 * 1024;
var RECEIPT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
var LABELS = { received: 'Levis Ledger/Received', notFamily: 'Levis Ledger/Not from family', nothing: 'Levis Ledger/No receipt found',
               failed: 'Levis Ledger/Could not process' };

// ------------------------------------------------------------------ setup
function setup() {
  var c = cfg_();
  Object.keys(LABELS).forEach(function (k) { label_(LABELS[k]); });
  folder_('LevisLedger/backups'); folder_('LevisLedger/exports'); folder_('LevisLedger/receipt-archive');
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('intake').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('watchdog').timeBased().everyHours(1).create();
  setState_('weeklyTrigger', ScriptApp.newTrigger('backupWeekly').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).create().getUniqueId());
  ScriptApp.newTrigger('exportMonthly').timeBased().onMonthDay(1).atHour(4).create();
  call_('heartbeat', { source: 'apps_script_setup', detail: { version: VERSION } });
  MailApp.sendEmail(c.alert, "Levi's Ledger: Google jobs are set up",
    'Email receipts, hourly checks and weekly backups are now running from ' + Session.getEffectiveUser().getEmail() + '.\n' +
    'You will only hear from this address again if something needs attention.');
  return 'ok';
}

function cfg_() {
  var p = PropertiesService.getScriptProperties();
  var c = { url: p.getProperty('LEDGER_FUNCTIONS_URL'), key: p.getProperty('LEDGER_KEY'), alert: p.getProperty('ALERT_EMAIL') };
  if (!c.url || !c.key || !c.alert) throw new Error('Set LEDGER_FUNCTIONS_URL, LEDGER_KEY and ALERT_EMAIL in Project Settings > Script properties');
  c.url = c.url.replace(/\/+$/, '');
  return c;
}

// ------------------------------------------------------------------ server calls (bounded retries for transient trouble)
function call_(action, payload, attempts) {
  var c = cfg_();
  var body = JSON.stringify(Object.assign({ action: action }, payload || {}));
  var tries = attempts || 3, last = '';
  for (var i = 0; i < tries; i++) {
    if (i > 0) Utilities.sleep(2000 * Math.pow(2, i - 1));
    var res;
    try {
      res = UrlFetchApp.fetch(c.url + '/ops', { method: 'post', contentType: 'application/json', payload: body,
                                                headers: { 'x-ledger-token': c.key }, muteHttpExceptions: true });
    } catch (e) { last = 'network: ' + e; continue; }
    var code = res.getResponseCode(), text = res.getContentText();
    if (code >= 200 && code < 300) return text ? JSON.parse(text) : null;
    last = code + ' ' + text.slice(0, 300);
    if (code < 500 && code !== 429) break;     // our mistake or not allowed: retrying won't help
  }
  var err = new Error(action + ' failed: ' + last);
  err.permanent = /^4\d\d /.test(last) && !last.startsWith('429 ');
  throw err;
}

// ------------------------------------------------------------------ Gmail intake
function intake() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return 'busy';
  var started = Date.now(), stats = { messages: 0, receipts: 0, duplicates: 0, refused: 0, errors: 0 };
  try {
    var me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
    var seen = state_('seen');                            // Gmail message id -> day processed (kept 45 days)
    var tries = state_('tries');                          // Gmail message id -> failed attempts
    var threads = GmailApp.search('in:inbox newer_than:30d', 0, 50);
    for (var t = 0; t < threads.length && Date.now() - started < 240000; t++) {
      var msgs = threads[t].getMessages();
      for (var m = 0; m < msgs.length; m++) {
        var msg = msgs[m], id = msg.getId();
        if (seen[id]) continue;
        if (addr_(msg.getFrom()) === me) { seen[id] = today_(); continue; }
        stats.messages++;
        try {
          var outcome = ingestMessage_(msg, stats);
          seen[id] = today_();
          delete tries[id];
          msg.getThread().addLabel(label_(outcome === 'not_family' ? LABELS.notFamily : outcome === 'nothing' ? LABELS.nothing : LABELS.received));
        } catch (e) {
          stats.errors++;
          tries[id] = (tries[id] || 0) + 1;
          if (e.permanent || tries[id] >= 5) {        // give up on this one, keep the email, tell Jeff
            seen[id] = today_();
            delete tries[id];
            msg.getThread().addLabel(label_(LABELS.failed));
            safeJob_('gmail_message', false, { subject: String(msg.getSubject()).slice(0, 120) }, String(e.message || e));
          }
        }
      }
    }
    prune_(seen, 45);
    save_('seen', seen); save_('tries', tries);
    noteRun_('gmail_intake', stats.errors === 0 || stats.receipts + stats.duplicates > 0, stats);
    if (Date.now() - started < 150000) {                // a few receipt copies each run (incremental backup)
      try { copyFiles_(started + 270000, 10); } catch { /* the weekly backup retries and reports */ }
    }
    return stats;
  } catch (e) {
    noteRun_('gmail_intake', false, stats, String(e.message || e));
    throw e;
  } finally {
    lock.releaseLock();
  }
}

// Returns 'receipt', 'not_family' or 'nothing'. Throws on anything worth retrying.
function ingestMessage_(msg, stats) {
  var parts = [];
  var atts = msg.getAttachments({ includeInlineImages: false, includeAttachments: true });
  for (var i = 0; i < atts.length; i++) {
    var a = atts[i], type = String(a.getContentType()).toLowerCase().split(';')[0];
    if (RECEIPT_TYPES.indexOf(type) < 0 || a.getSize() > MAX_FILE_BYTES || a.getSize() < 100) continue;
    parts.push({ part: 'att-' + (i + 1), name: a.getName(), bytes: a.getBytes() });
  }
  if (!parts.length) {
    var text = String(msg.getPlainBody() || '').replace(/\s+/g, ' ').trim();
    if (text.length < 20) return 'nothing';
    parts.push({ part: 'body', name: 'email.pdf', bytes: emailToPdf_(msg).getBytes() });
  }
  var result = 'receipt';
  for (var p = 0; p < parts.length; p++) {
    var r = call_('email', { message_id: msg.getId(), part: parts[p].part, from: msg.getFrom(), subject: msg.getSubject(),
                             date: msg.getDate().toISOString(), file: { name: parts[p].name, base64: Utilities.base64Encode(parts[p].bytes) } });
    if (r.outcome === 'sender_not_allowed') { stats.refused++; return 'not_family'; }
    if (r.outcome === 'duplicate') stats.duplicates++;
    else if (r.outcome === 'receipt') stats.receipts++;
    else stats.refused++;
  }
  return result;
}

// The email itself as a PDF (for receipts that are the email body, e.g. online orders). Scripts, styles that load
// files, pictures from the internet and links are removed first, so nothing is fetched or run.
function emailToPdf_(msg) {
  var html = sanitizeHtml_(String(msg.getBody() || ''));
  var head = '<p style="font:12px sans-serif;color:#555">From: ' + esc_(msg.getFrom()) + '<br>Date: ' + esc_(String(msg.getDate())) +
             '<br>Subject: ' + esc_(msg.getSubject()) + '</p><hr>';
  return Utilities.newBlob('<html><body>' + head + html + '</body></html>', 'text/html', 'email.html').getAs('application/pdf');
}

function sanitizeHtml_(h) {
  return h
    .replace(/<(script|style|iframe|object|embed|form|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|style|iframe|object|embed|form|link|meta|base|noscript|template|svg)\b[^>]*>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(href|src|background|action|srcset)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/url\s*\([^)]*\)/gi, 'none');
}

function esc_(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function addr_(from) { var m = String(from).match(/<([^<>\s]+@[^<>\s]+)>/) || String(from).match(/([^\s<>"']+@[^\s<>"']+)/); return m ? m[1].toLowerCase() : ''; }

// ------------------------------------------------------------------ receipt copies to Drive (incremental, verified)
function copyFiles_(deadline, maxBatches) {
  var copied = 0, problems = 0;
  for (var b = 0; b < (maxBatches || 1000) && Date.now() < deadline; b++) {
    var list = call_('files_to_copy', { limit: 25 });
    if (!list.length) break;
    var progress = 0;
    for (var i = 0; i < list.length && Date.now() < deadline; i++) {
      var f = list[i];
      try {
        var bytes = UrlFetchApp.fetch(f.url, { muteHttpExceptions: false }).getBlob().getBytes();
        if (hex_(bytes) !== f.sha256) bytes = UrlFetchApp.fetch(f.url).getBlob().getBytes();   // one retry
        var d = new Date(f.created_at);
        var dir = folder_('LevisLedger/receipt-archive/' + d.getFullYear() + '/' + ('0' + (d.getMonth() + 1)).slice(-2));
        var name = f.file_id + '.' + (f.storage_path.split('.').pop() || 'bin');
        var existing = dir.getFilesByName(name);
        var file = existing.hasNext() ? existing.next() : dir.createFile(Utilities.newBlob(bytes, f.mime, name));
        var back = file.getBlob().getBytes();       // read back what Drive actually holds
        var r = call_('file_copied', { file_id: f.file_id, drive_file_id: file.getId(), sha256: hex_(back), bytes: back.length });
        if (r.ok) { copied++; progress++; } else problems++;
      } catch { problems++; }
    }
    if (!progress) break;                            // nothing moved: stop and try again next run
  }
  return { copied: copied, problems: problems };
}

// ------------------------------------------------------------------ weekly backup and monthly export
function backupWeekly() {
  var started = Date.now();
  var weekly = getState_('weeklyTrigger');           // remove finished one-off retry triggers (the weekly one stays)
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupWeekly' && weekly && t.getUniqueId() !== weekly) ScriptApp.deleteTrigger(t);
  });
  try {
    var saved = saveSnapshot_('LevisLedger/backups', 'ledger-backup-' + stamp_());
    var files = copyFiles_(started + 300000);
    var manifest = { created_at: new Date().toISOString(), version: VERSION, backup: saved.info, files_copied_this_run: files.copied,
                     copy_problems: files.problems, row_counts: saved.snapshot.row_counts, table_md5: saved.snapshot.table_md5,
                     balances: saved.snapshot.balances, migrations: saved.snapshot.migrations };
    var mf = folder_('LevisLedger/backups').createFile(Utilities.newBlob(JSON.stringify(manifest, null, 1), 'application/json',
                                                                          'ledger-backup-' + stamp_() + '.manifest.json'));
    call_('job', { job: 'backup_weekly', ok: true, detail: { bytes: saved.info.bytes, sha256: saved.info.sha256, manifest: mf.getId(),
                                                             files_copied: files.copied, copy_problems: files.problems } });
    setState_('backupRetries', 0);
    return manifest;
  } catch (e) {
    var n = Number(getState_('backupRetries') || 0) + 1;
    setState_('backupRetries', n);
    safeJob_('backup_weekly', false, { attempt: n }, String(e.message || e));
    if (n < 3) ScriptApp.newTrigger('backupWeekly').timeBased().after(60 * 60 * 1000).create();   // try again in an hour
    throw e;
  }
}

function exportMonthly() {
  try {
    var saved = saveSnapshot_('LevisLedger/exports', 'ledger-export-' + stamp_().slice(0, 7));
    call_('job', { job: 'export_monthly', ok: true, detail: saved.info });
    return saved.info;
  } catch (e) {
    safeJob_('export_monthly', false, {}, String(e.message || e));
    throw e;
  }
}

// Fetch the full snapshot, save it, read it back and confirm the fingerprint (spec §24: verify completion).
function saveSnapshot_(path, base) {
  var snap = call_('backup_snapshot', {}, 4);
  if (!snap || snap.format !== 'levis-ledger-backup-1') throw new Error('backup snapshot has an unexpected format');
  var bytes = Utilities.newBlob(JSON.stringify(snap), 'application/json').getBytes();
  var sha = hex_(bytes);
  var file = folder_(path).createFile(Utilities.newBlob(bytes, 'application/json', base + '.json'));
  var back = file.getBlob().getBytes();
  if (hex_(back) !== sha) {
    safeJob_('backup_verify', false, { file: file.getId() }, 'The backup saved in Drive does not match what was downloaded');
    throw new Error('backup verification failed');
  }
  return { snapshot: snap, info: { file: file.getId(), name: base + '.json', bytes: bytes.length, sha256: sha } };
}

// ------------------------------------------------------------------ watchdog (hourly)
function watchdog() {
  var c = cfg_(), problems = [], status = null;
  try { status = call_('status', {}, 3); } catch (e) { problems.push(['db', 'The app\'s database is not answering',
    'Error: ' + String(e.message || e).slice(0, 300) + '\nIf the free Supabase project was paused, open ' + RESTORE_URL +
    ' and press Restore. No data is lost while paused.']); }
  try {
    var code = UrlFetchApp.fetch(APP_URL, { muteHttpExceptions: true, followRedirects: true }).getResponseCode();
    if (code >= 500 || code === 404) problems.push(['app', 'The app website is not loading', 'levis-ledger.vercel.app answered ' + code + '.']);
  } catch (e) { problems.push(['app', 'The app website is not loading', String(e.message || e).slice(0, 300)]); }

  if (status) {
    var s = status.status || {};
    var last = s.daily_checks_last ? new Date(s.daily_checks_last).getTime() : 0;
    if (last && Date.now() - last > 26 * 3600 * 1000) {
      problems.push(['cron', 'The database\'s daily checks stopped running', 'Last run: ' + s.daily_checks_last + '. Scheduled jobs inside Supabase may be off.']);
    }
    var alerts = status.alerts || [];
    if (alerts.length) {
      var body = alerts.map(function (a) {
        return (a.severity === 'critical' ? 'URGENT: ' : '') + a.title + (a.detail ? '\n  ' + a.detail : '') +
               '\n  First seen ' + a.first_seen + (a.occurrences > 1 ? ' (' + a.occurrences + ' times)' : '');
      }).join('\n\n');
      MailApp.sendEmail(c.alert, "Levi's Ledger: " + (alerts.some(function (a) { return a.severity === 'critical'; }) ? 'URGENT ' : '') +
                        alerts.length + ' item(s) need attention',
                        body + '\n\nOpen the app > Setup > System health for details. You get one email a day while a problem stays open.');
      call_('alerts_emailed', { ids: alerts.map(function (a) { return a.id; }) });
    }
  }

  // Local problems (things the database can't report about itself): email on the 2nd hour in a row, then daily.
  var counts = state_('watch');
  var keys = problems.map(function (p) { return p[0]; });
  var recovered = Object.keys(counts).filter(function (k) { return keys.indexOf(k) < 0 && counts[k] >= 2; });
  Object.keys(counts).forEach(function (k) { if (keys.indexOf(k) < 0) delete counts[k]; });
  var toSend = [];
  problems.forEach(function (p) {
    counts[p[0]] = (counts[p[0]] || 0) + 1;
    if (counts[p[0]] === 2 || counts[p[0]] % 24 === 2) toSend.push(p);
  });
  save_('watch', counts);
  if (toSend.length) {
    MailApp.sendEmail(c.alert, "Levi's Ledger: " + toSend[0][1], toSend.map(function (p) { return p[1] + '\n' + p[2]; }).join('\n\n'));
  }
  if (recovered.length) MailApp.sendEmail(c.alert, "Levi's Ledger: back to normal", 'Working again: ' + recovered.join(', ') + '.');
  if (status) { try { call_('heartbeat', { source: 'watchdog', detail: { version: VERSION, problems: keys } }); } catch { /* reported above */ } }
  return { problems: keys, emailed: toSend.length };
}

// ------------------------------------------------------------------ small helpers
function noteRun_(job, ok, detail, error) {
  // Heartbeat on every run; job history only on failures and the first success after them (keeps history small).
  var failures = Number(getState_('fail_' + job) || 0);
  setState_('fail_' + job, ok ? 0 : failures + 1);
  try {
    call_('heartbeat', { source: job, detail: Object.assign({ ok: ok }, detail) }, 2);
    if (!ok) call_('job', { job: job, ok: false, detail: detail, error: error || 'some messages failed' }, 2);
    else if (failures) call_('job', { job: job, ok: true, detail: detail }, 2);
  } catch { /* the watchdog reports an unreachable database */ }
}
function safeJob_(job, ok, detail, error) { try { call_('job', { job: job, ok: ok, detail: detail, error: error }, 2); } catch { /* watchdog */ } }
function hex_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}
function folder_(path) {
  var f = DriveApp.getRootFolder();
  path.split('/').forEach(function (name) {
    var it = f.getFoldersByName(name);
    f = it.hasNext() ? it.next() : f.createFolder(name);
  });
  return f;
}
function label_(name) { return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name); }
function today_() { return Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd'); }
function stamp_() { return Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd'); }
function state_(k) { try { return JSON.parse(getState_(k) || '{}'); } catch { return {}; } }
function save_(k, v) { setState_(k, JSON.stringify(v)); }
function getState_(k) { return PropertiesService.getScriptProperties().getProperty('state_' + k); }
function setState_(k, v) { PropertiesService.getScriptProperties().setProperty('state_' + k, String(v)); }
function prune_(map, days) {
  var cut = Utilities.formatDate(new Date(Date.now() - days * 86400000), 'America/New_York', 'yyyy-MM-dd');
  Object.keys(map).forEach(function (k) { if (map[k] < cut) delete map[k]; });
}
