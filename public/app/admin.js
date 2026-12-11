// Mobile View Properties - admin dashboard
import { getSupabase, escapeHtml as esc, digitsOnly, telegramLink } from './supabase.js';
import { STATUS_OPTIONS, statusLabel, summarySections, findField, optValue, formatDate, CURRENCIES, DEFAULT_CURRENCY } from './schema.js';
import { checkFiles, uploadPhotos, photoGridHtml, openLightbox } from './photos.js';
import { PAYMENT_METHODS, balanceInfo, paymentTotals, money, formatPaidAt, localInputToIso, nowLocalInput } from './payments.js';

const LIST_COLUMNS = 'id,reference,status,full_name,email,phone,home_type,bedrooms,land_size,budget,purchase_method,purchase_readiness,needed_by,submitted_at';
const CATEGORY_LABELS = { land_photos: 'Land photo', land_documents: 'Property document', design_images: 'Inspiration image', extra_documents: 'Other document' };

const $ = (id) => document.getElementById(id);
let sb;
let admin;
let rows = [];
let statFilter = '';
let settings = {};
let current = null; // application open in the drawer

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

const fmtDateTime = (iso) => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const badge = (s) => `<span class="badge s-${esc(s)}">${esc(statusLabel(s))}</span>`;

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label} copied`);
  } catch {
    prompt(`Copy the ${label.toLowerCase()}:`, text);
  }
}

// ---------------------------------------------------------------------
// Login guard - nothing is shown or loaded until the admin is verified.
// The database itself also refuses to return data to non-admins (RLS).
// ---------------------------------------------------------------------
async function guard() {
  sb = await getSupabase();
  if (!sb) {
    $('authCheck').innerHTML = '<div class="card" style="max-width:520px">The admin system is not connected to Supabase yet. Add <b>SUPABASE_URL</b> and <b>SUPABASE_ANON_KEY</b> in Vercel, then redeploy. See SETUP-GUIDE.md.</div>';
    return false;
  }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    location.replace('/admin/login');
    return false;
  }
  const { data, error } = await sb.from('admin_users').select('username,role').eq('user_id', session.user.id).maybeSingle();
  if (error || !data) {
    await sb.auth.signOut();
    location.replace('/admin/login?denied=1');
    return false;
  }
  admin = data;
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') location.replace('/admin/login?signedout=1');
  });
  $('adminName').textContent = admin.username;
  document.body.classList.remove('auth-pending');
  return true;
}

// ---------------------------------------------------------------------
// Dashboard: stats + table
// ---------------------------------------------------------------------
const STAT_CARDS = [
  ['total', 'Total applications', () => true],
  ['new_7_days', 'New (last 7 days)', (r) => Date.now() - new Date(r.submitted_at) < 7 * 864e5],
  ['awaiting_contact', 'Awaiting contact', (r) => r.status === 'new'],
  ['under_review', 'Under review', (r) => r.status === 'under_review'],
  ['quotation_sent', 'Quotations prepared / sent', (r) => ['quotation_prepared', 'quotation_sent', 'negotiating'].includes(r.status)],
  ['approved', 'Approved / in progress', (r) => ['approved', 'in_progress'].includes(r.status)],
  ['completed', 'Completed projects', (r) => r.status === 'completed'],
  ['cancelled', 'Rejected / cancelled', (r) => r.status === 'cancelled'],
];

async function loadStats() {
  const { data, error } = await sb.rpc('application_stats');
  const stats = error ? {} : data;
  $('stats').innerHTML = STAT_CARDS.map(([k, label]) =>
    `<button type="button" class="stat${statFilter === k ? ' active' : ''}" data-stat="${k}"><b>${stats[k] ?? '–'}</b><span>${esc(label)}</span></button>`).join('');
}

async function loadApplications() {
  $('appRows').innerHTML = '<tr><td class="empty" colspan="13">Loading…</td></tr>';
  const { data, error } = await sb.from('applications').select(LIST_COLUMNS).order('submitted_at', { ascending: false }).limit(2000);
  if (error) {
    $('appRows').innerHTML = `<tr><td class="empty" colspan="13">Could not load applications: ${esc(error.message)}</td></tr>`;
    return;
  }
  rows = data;
  renderTable();
}

function filtered() {
  const q = $('search').value.trim().toLowerCase();
  const qDigits = digitsOnly(q);
  const st = $('fStatus').value;
  const pay = $('fPayment').value;
  const home = $('fHome').value;
  const from = $('fFrom').value;
  const to = $('fTo').value;
  const statFn = (STAT_CARDS.find(([k]) => k === statFilter) || [])[2];
  return rows.filter((r) => {
    if (statFn && !statFn(r)) return false;
    if (st && r.status !== st) return false;
    if (pay && r.purchase_method !== pay) return false;
    if (home && r.home_type !== home) return false;
    const day = r.submitted_at.slice(0, 10);
    if (from && day < from) return false;
    if (to && day > to) return false;
    if (!q) return true;
    return [r.reference, r.full_name, r.email].some((v) => (v || '').toLowerCase().includes(q)) ||
      (qDigits.length >= 3 && digitsOnly(r.phone).includes(qDigits));
  });
}

function renderTable() {
  const list = filtered();
  $('resultCount').textContent = `Showing ${list.length} of ${rows.length} application${rows.length === 1 ? '' : 's'}`;
  if (!list.length) {
    $('appRows').innerHTML = `<tr><td class="empty" colspan="13">${rows.length ? 'No applications match your filters.' : 'No applications yet. Share the customer form link to start receiving applications.'}</td></tr>`;
    return;
  }
  $('appRows').innerHTML = list.map((r) => `<tr tabindex="0" data-id="${r.id}" aria-label="Open application ${esc(r.reference)}">
    <td class="ref">${esc(r.reference)}</td><td>${esc(r.full_name)}</td><td style="white-space:nowrap">${esc(r.phone)}</td>
    <td>${esc(r.email)}</td><td>${esc(r.home_type)}</td><td>${esc(r.bedrooms)}</td><td>${esc(r.land_size || '—')}</td>
    <td>${esc(r.budget)}</td><td>${esc(r.purchase_method)}</td><td>${esc(r.purchase_readiness)}</td><td>${esc(r.needed_by)}</td>
    <td style="white-space:nowrap">${esc(fmtDateTime(r.submitted_at))}</td><td>${badge(r.status)}</td></tr>`).join('');
}

function setupFilters() {
  $('fStatus').insertAdjacentHTML('beforeend', STATUS_OPTIONS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join(''));
  $('fPayment').insertAdjacentHTML('beforeend', findField('purchase_method').options.map((o) => `<option>${esc(optValue(o))}</option>`).join(''));
  $('fHome').insertAdjacentHTML('beforeend', findField('home_type').options.map((o) => `<option>${esc(optValue(o))}</option>`).join(''));
  ['search', 'fStatus', 'fPayment', 'fHome', 'fFrom', 'fTo'].forEach((id) => $(id).addEventListener('input', renderTable));
  $('clearFilters').addEventListener('click', () => {
    ['search', 'fStatus', 'fPayment', 'fHome', 'fFrom', 'fTo'].forEach((id) => ($(id).value = ''));
    statFilter = '';
    loadStats();
    renderTable();
  });
  $('stats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-stat]');
    if (!b) return;
    statFilter = statFilter === b.dataset.stat || b.dataset.stat === 'total' ? '' : b.dataset.stat;
    document.querySelectorAll('.stat').forEach((s) => s.classList.toggle('active', s.dataset.stat === statFilter));
    renderTable();
  });
  $('appRows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) openApplication(tr.dataset.id);
  });
  $('appRows').addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openApplication(tr.dataset.id); }
  });
  $('refreshBtn').addEventListener('click', () => { loadStats(); loadApplications(); });
  $('copyLinkBtn').addEventListener('click', () => copy(`${location.origin}/customer-application`, 'Customer form link'));
}

// ---------------------------------------------------------------------
// Application detail
// ---------------------------------------------------------------------
function openDrawer(html) {
  $('drawerPanel').innerHTML = html;
  $('drawer').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeDrawer() {
  $('drawer').hidden = true;
  document.body.style.overflow = '';
  current = null;
}

async function openApplication(id) {
  openDrawer('<div class="drawer-body"><p style="color:var(--text2)">Loading application…</p></div>');
  const [appRes, docRes, histRes, noteRes, payRes, portalRes, photoRes] = await Promise.all([
    sb.from('applications').select('*').eq('id', id).single(),
    sb.from('application_documents').select('*').eq('application_id', id).order('uploaded_at'),
    sb.from('application_status_history').select('*').eq('application_id', id).order('changed_at', { ascending: false }),
    sb.from('application_notes').select('*').eq('application_id', id).order('created_at', { ascending: false }),
    sb.from('payments').select('*').eq('application_id', id).order('paid_at').order('recorded_at'),
    sb.rpc('admin_portal_info', { p_application_id: id }),
    sb.from('application_photos').select('*').eq('application_id', id).order('uploaded_at', { ascending: false }),
  ]);
  if (appRes.error) {
    openDrawer(`<div class="drawer-body"><div class="alert alert-error">Could not open this application: ${esc(appRes.error.message)}</div>
      <button class="btn btn-ghost" data-close>Close</button></div>`);
    return;
  }
  const docs = docRes.data || [];
  if (docs.length) {
    const { data: signed } = await sb.storage.from('application-files').createSignedUrls(docs.map((d) => d.storage_path), 3600);
    (signed || []).forEach((s, i) => { docs[i].url = s.signedUrl; });
  }
  const photos = photoRes.data || [];
  const photoUrls = {};
  if (photos.length) {
    const { data: signed } = await sb.storage.from('application-files').createSignedUrls(photos.map((p) => p.storage_path), 3600);
    (signed || []).forEach((s, i) => { if (s.signedUrl) photoUrls[photos[i].id] = s.signedUrl; });
  }
  current = {
    photos, photoUrls, photosReady: !photoRes.error,
    app: appRes.data, docs, history: histRes.data || [], notes: noteRes.data || [],
    payments: payRes.data || [], paymentsReady: !payRes.error,
    portal: portalRes.error ? null : portalRes.data, newCode: current?.app?.id === id ? current.newCode : null,
  };
  renderDetail();
}

function contactActions(a) {
  const ans = a.answers || {};
  const tel = a.phone.replace(/[^\d+]/g, '');
  const wa = digitsOnly(ans.whatsapp_number || a.phone);
  const tg = telegramLink(ans.telegram || a.telegram);
  const subject = encodeURIComponent(`Your Mobile View Properties application ${a.reference}`);
  const waText = encodeURIComponent(`Hello ${a.full_name.split(' ')[0]}, this is Mobile View Properties regarding your application ${a.reference}.`);
  return `<a class="btn btn-ghost btn-sm" href="tel:${esc(tel)}">Call customer</a>
    <button type="button" class="btn btn-ghost btn-sm" data-act="copy-phone">Copy phone number</button>
    <a class="btn btn-ghost btn-sm" href="https://wa.me/${wa}?text=${waText}" target="_blank" rel="noopener noreferrer">Open WhatsApp</a>
    ${tg ? `<a class="btn btn-ghost btn-sm" href="${esc(tg)}" target="_blank" rel="noopener noreferrer">Open Telegram</a>` : ''}
    <a class="btn btn-ghost btn-sm" href="mailto:${esc(a.email)}?subject=${subject}">Send email</a>`;
}

function docsHtml(docs) {
  if (!docs.length) return '<p style="color:var(--muted);font-size:.85rem">No files were uploaded.</p>';
  return `<div class="doc-grid">${docs.map((d) => {
    const isImg = (d.mime_type || '').startsWith('image/') && !/hei[cf]/.test(d.mime_type);
    const preview = isImg && d.url ? `<img src="${esc(d.url)}" alt="${esc(d.file_name)}" loading="lazy">`
      : `<div class="doc-icon">${esc((d.file_name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4))}</div>`;
    return `<a class="doc" href="${esc(d.url || '#')}" target="_blank" rel="noopener noreferrer">${preview}
      <div class="doc-meta"><span class="doc-cat">${esc(CATEGORY_LABELS[d.category] || d.category)}</span>${esc(d.file_name)}</div></a>`;
  }).join('')}</div><p style="color:var(--muted);font-size:.75rem;margin-top:8px">File links are private and expire after 1 hour. Reopen the application to refresh them.</p>`;
}

function fileNamesFromDocs(docs) {
  const out = {};
  for (const d of docs) (out[d.category] = out[d.category] || []).push(d.file_name);
  return out;
}

// ---------------------------------------------------------------------
// Payments & customer login panels
// ---------------------------------------------------------------------
const UPDATE2_MSG = '<div class="alert alert-warn" style="margin:0">Payments and customer logins need the database update. Run <b>supabase/migrations/20261113000000_customer_portal_payments.sql</b> in the Supabase SQL Editor (see SETUP-GUIDE.md, section M).</div>';

const currencyOptions = (selected) => CURRENCIES.map(([c, n]) =>
  `<option value="${c}"${c === selected ? ' selected' : ''}>${c} – ${esc(n)}</option>`).join('');

function appCurrency(a) {
  return a.agreed_currency || a.preferred_currency || a.answers?.currency || DEFAULT_CURRENCY;
}

function paymentsPanelHtml() {
  const { app: a, payments, paymentsReady } = current;
  if (!paymentsReady) return `<div class="panel no-print"><h3>Payments</h3>${UPDATE2_MSG}</div>`;
  const cur = appCurrency(a);
  const b = balanceInfo(a, payments);
  let summary;
  if (b.hasPrice) {
    const other = b.otherCurrencies.map((c) => money(b.totals[c], c)).join(', ');
    summary = `<div class="pay-summary">
        <div><span>Agreed price</span><b>${esc(money(b.price, b.currency))}</b></div>
        <div><span>Total paid</span><b class="ok">${esc(money(b.paid, b.currency))}</b></div>
        <div><span>${b.balance < 0 ? 'Paid in excess' : 'Balance'}</span><b class="gold">${esc(money(Math.abs(b.balance), b.currency))}</b></div>
      </div>${other ? `<p class="hint">Also received in other currencies (not converted): ${esc(other)}</p>` : ''}`;
  } else {
    const t = paymentTotals(payments);
    const paid = Object.keys(t).map((c) => money(t[c], c)).join(' + ') || money(0, cur);
    summary = `<div class="pay-summary"><div><span>Agreed price</span><b style="color:var(--muted)">Not set</b></div>
      <div><span>Total paid</span><b class="ok">${esc(paid)}</b></div></div>`;
  }
  const rows = [...payments].reverse().map((p) => `<tr class="${p.voided_at ? 'voided' : ''}">
      <td>${esc(formatPaidAt(p.paid_at))}</td><td class="amt">${esc(money(p.amount, p.currency))}</td><td>${esc(p.method)}</td>
      <td>${esc(p.transaction_ref || '—')}</td>
      <td>${esc(p.note || '')}${p.voided_at ? `<div class="void-tag">Voided ${esc(formatPaidAt(p.voided_at))}: ${esc(p.void_reason)}</div>` : ''}
        <div class="hint">Recorded by ${esc(p.recorded_by_name || 'admin')} on ${esc(formatPaidAt(p.recorded_at))}</div></td>
      <td class="no-print">${p.voided_at ? '' : `<button type="button" class="btn btn-danger btn-sm" data-act="void-payment" data-id="${p.id}">Void</button>`}</td>
    </tr>`).join('');
  return `<div class="panel"><h3>Payments</h3>${summary}
    <div class="no-print price-row">
      <label class="field-label" for="priceAmount" style="margin:0">Agreed price</label>
      <input class="input" id="priceAmount" type="number" min="0" step="0.01" inputmode="decimal" value="${a.agreed_price ?? ''}" placeholder="e.g. 85000">
      <select class="input" id="priceCurrency" aria-label="Agreed price currency">${currencyOptions(cur)}</select>
      <button type="button" class="btn btn-ghost btn-sm" data-act="save-price">Save price</button>
    </div>
    <div class="table-scroll"><table class="pay-table-admin"><thead><tr><th>Date &amp; time</th><th>Amount</th><th>Method</th><th>Reference</th><th>Note</th><th class="no-print"></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" style="color:var(--muted)">No payments recorded yet.</td></tr>'}</tbody></table></div>
    <form class="pay-form no-print" id="payForm" novalidate>
      <h4>Record a payment</h4>
      <div class="pay-grid">
        <div><label class="field-label" for="payAmount">Amount *</label>
          <input class="input" id="payAmount" type="number" min="0.01" step="0.01" inputmode="decimal" required></div>
        <div><label class="field-label" for="payCurrency">Currency *</label>
          <select class="input" id="payCurrency">${currencyOptions(cur)}</select></div>
        <div><label class="field-label" for="payDate">Date &amp; time received *</label>
          <input class="input" id="payDate" type="datetime-local" value="${nowLocalInput()}" required></div>
        <div><label class="field-label" for="payMethod">Method *</label>
          <select class="input" id="payMethod">${PAYMENT_METHODS.map((m) => `<option>${esc(m)}</option>`).join('')}</select></div>
        <div><label class="field-label" for="payRef">Transaction / receipt number</label>
          <input class="input" id="payRef" maxlength="120" placeholder="Optional"></div>
        <div><label class="field-label" for="payNote">Note (customer can see this)</label>
          <input class="input" id="payNote" maxlength="1000" placeholder="e.g. Deposit, 1st installment"></div>
      </div>
      <div id="payMsg"></div>
      <div class="actions"><button type="submit" class="btn btn-primary btn-sm">Record payment</button>
        <button type="button" class="btn btn-ghost btn-sm" data-act="statement-pdf">Download payment statement</button></div>
      <p class="hint">Recorded payments cannot be edited or deleted. If you make a mistake, void it (with a reason) and record it again.
        The customer sees every entry, including voided ones, in their portal.</p>
    </form></div>`;
}

function portalPanelHtml() {
  const { portal, newCode, app: a } = current;
  if (!portal) return `<div class="panel no-print"><h3>Customer login</h3>${UPDATE2_MSG}</div>`;
  const link = `${location.origin}/customer-portal?ref=${encodeURIComponent(a.reference)}`;
  const status = portal.has_password
    ? `The customer can log in. ${portal.last_login_at ? `Last login: ${esc(formatPaidAt(portal.last_login_at))}.` : 'They have not logged in yet.'}
       ${portal.locked_until ? `<b style="color:var(--err)">Locked until ${esc(formatPaidAt(portal.locked_until))} after wrong passwords.</b>` : ''}`
    : 'This customer has no login yet (they applied before online tracking existed). Create a login code below and send it to them.';
  const codeBox = newCode ? `<div class="code-box">
      <div><span>Reference</span><b>${esc(a.reference)}</b></div>
      <div><span>Password</span><b>${esc(newCode)}</b></div>
      <p class="hint">Shown only once. Send it to the customer now; they can change it after logging in.</p>
      <div class="actions"><button type="button" class="btn btn-ghost btn-sm" data-act="copy-login">Copy login details</button>
        <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer"
          href="https://wa.me/${digitsOnly(a.answers?.whatsapp_number || a.phone)}?text=${encodeURIComponent(loginMessage(a, newCode))}">Send by WhatsApp</a>
        <a class="btn btn-ghost btn-sm" href="mailto:${esc(a.email)}?subject=${encodeURIComponent('Your Mobile View Properties login')}&body=${encodeURIComponent(loginMessage(a, newCode))}">Send by email</a></div>
    </div>` : '';
  return `<div class="panel no-print"><h3>Customer login</h3>
    <p style="font-size:.88rem">${status}</p>
    <p class="hint">Login page: <a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a></p>
    ${codeBox}
    <div class="actions" style="margin-top:10px">
      <button type="button" class="btn btn-ghost btn-sm" data-act="copy-portal-link">Copy login page link</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="issue-code">${portal.has_password ? 'Reset with a random login code' : 'Create a random login code'}</button>
    </div>
    <div class="set-pw">
      <label class="field-label" for="setPw">${portal.has_password ? 'Or set a new password yourself' : 'Or set a password yourself'}</label>
      <div class="set-pw-row">
        <input class="input" id="setPw" type="text" autocomplete="off" spellcheck="false" minlength="8" maxlength="72"
          placeholder="At least 8 characters">
        <button type="button" class="btn btn-primary btn-sm" data-act="set-password">Set password</button>
      </div>
      <p class="hint">The customer's old password stops working and they are logged out. Send them the new password privately.</p>
    </div></div>`;
}

function loginMessage(a, code) {
  return `Hello ${a.full_name.split(' ')[0]}, you can track your Mobile View Properties application and payments here:\n` +
    `${location.origin}/customer-portal\n\nReference: ${a.reference}\nPassword: ${code}\n\n` +
    'You can change it to your own password after logging in.';
}

// ---------------------------------------------------------------------
// Home photos (shared with the customer)
// ---------------------------------------------------------------------
const PURGE_DAYS = 7;
function daysLeft(deletedAt) {
  const ms = new Date(deletedAt).getTime() + PURGE_DAYS * 864e5 - Date.now();
  if (ms <= 0) return 'removing soon';
  const d = Math.ceil(ms / 864e5);
  return d <= 1 ? `permanently deleted in ${Math.max(1, Math.ceil(ms / 36e5))} h` : `permanently deleted in ${d} days`;
}

function photosPanelHtml() {
  const { photos, photoUrls, photosReady } = current;
  if (!photosReady) {
    return `<div class="panel no-print"><h3>Home photos</h3><div class="alert alert-warn" style="margin:0">Home photos need database update 4. Run <b>supabase/migrations/20261115000000_home_photos.sql</b> in the Supabase SQL Editor (see SETUP-GUIDE.md, section Q).</div></div>`;
  }
  const live = photos.filter((p) => !p.deleted_at);
  const trash = photos.filter((p) => p.deleted_at);
  return `<div class="panel no-print"><h3>Home photos <span style="color:var(--muted);text-transform:none;letter-spacing:0">(${live.length}, shared with the customer)</span></h3>
    ${live.length ? photoGridHtml(live, photoUrls, { viewer: 'admin', admin: true }) : '<p class="photo-empty">No photos yet. You and the customer can both add photos here.</p>'}
    <div class="photo-upload">
      <input class="input" id="adminPhotoCaption" maxlength="300" placeholder="Caption (optional), e.g. Floor plan, Delivery day">
      <label class="btn btn-primary btn-sm" for="adminPhotoFiles" style="cursor:pointer">Upload photos</label>
      <input type="file" id="adminPhotoFiles" class="sr-only" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple>
    </div>
    <div class="photo-msg" id="adminPhotoMsg"></div>
    ${trash.length ? `<details class="trash" style="margin-top:14px"><summary style="cursor:pointer;font-size:.86rem;font-weight:600">Recently deleted (${trash.length})</summary>
      <p class="hint">Hidden from the customer. Each photo is removed for good 7 days after it was deleted. Restore it before then if it was a mistake.</p>
      <ul class="trash-list">${trash.map((p) => `<li>
        ${photoUrls[p.id] ? `<img src="${esc(photoUrls[p.id])}" alt="">` : ''}
        <span class="grow">${esc(p.caption || p.file_name)}<br><span class="hint" style="margin:0">Deleted ${esc(fmtDateTime(p.deleted_at))}</span></span>
        <span class="left">${esc(daysLeft(p.deleted_at))}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-act="restore-photo" data-id="${p.id}">Restore</button></li>`).join('')}</ul></details>` : ''}
    <p class="hint">Only admins can delete photos. Customers can upload and view them in their portal.</p></div>`;
}

async function uploadAdminPhotos(input) {
  const msg = $('adminPhotoMsg');
  const { ok, problems } = checkFiles(input.files);
  input.value = '';
  if (!ok.length) {
    msg.innerHTML = problems.length ? `<div class="alert alert-error">${esc(problems.join(' '))}</div>` : '';
    return;
  }
  const appId = current.app.id;
  try {
    const files = await uploadPhotos(sb, ok, `photos/${appId}`, $('adminPhotoCaption').value.trim(),
      (i, n) => { msg.innerHTML = `<div class="alert alert-warn">Uploading photo ${i} of ${n}…</div>`; });
    const { error } = await sb.rpc('admin_add_photos', { p_application_id: appId, p_files: files });
    if (error) throw new Error(error.message);
    toast(`${files.length} photo${files.length === 1 ? '' : 's'} uploaded`);
    await openApplication(appId);
    if (problems.length) $('adminPhotoMsg').innerHTML = `<div class="alert alert-warn">${esc(problems.join(' '))}</div>`;
  } catch (e) {
    console.error(e);
    msg.innerHTML = `<div class="alert alert-error">${esc(e.message || 'Upload failed')}</div>`;
  }
}

// Permanently remove photos whose 7 days are up (also done daily by /api/purge-photos).
async function purgeExpiredPhotos() {
  const cutoff = new Date(Date.now() - PURGE_DAYS * 864e5).toISOString();
  const { data, error } = await sb.from('application_photos').select('storage_path').lte('deleted_at', cutoff).limit(500);
  if (error || !data?.length) return;
  const { error: e2 } = await sb.storage.from('application-files').remove(data.map((p) => p.storage_path));
  if (e2) return console.warn('photo purge', e2.message);
  await sb.rpc('finish_photo_purge');
}

function renderDetail() {
  const { app: a, docs, history, notes } = current;
  const sections = summarySections(a.answers || {}, fileNamesFromDocs(docs));
  const answersHtml = sections.map((s) => `<div class="summary-section"><h4>${esc(s.title)}</h4><dl>${s.rows.map(([k, v]) =>
    `<div class="summary-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></div>`).join('');
  const statusOpts = STATUS_OPTIONS.map(([v, l]) => `<option value="${v}"${v === a.status ? ' selected' : ''}>${esc(l)}</option>`).join('');
  openDrawer(`
    <div class="drawer-head">
      <div class="drawer-head-top">
        <div><div class="ref">${esc(a.reference)}</div><h2 id="drawerTitle">${esc(a.full_name)}</h2>
          <div style="font-size:.82rem;color:var(--text2)">Submitted ${esc(fmtDateTime(a.submitted_at))} &middot; ${badge(a.status)}</div></div>
        <button type="button" class="drawer-close" data-close aria-label="Close">&times;</button>
      </div>
      <div class="actions no-print">
        <button type="button" class="btn btn-primary btn-sm" data-act="pdf">Download PDF</button>
        <button type="button" class="btn btn-ghost btn-sm" data-act="print">Print application</button>
        ${contactActions(a)}
      </div>
    </div>
    <div class="drawer-body">
      <div class="panel no-print"><h3>Status</h3>
        <div class="status-row"><select class="input" id="statusSelect" aria-label="Application status">${statusOpts}</select>
        <button type="button" class="btn btn-primary btn-sm" data-act="save-status">Update status</button></div></div>
      ${paymentsPanelHtml()}
      ${portalPanelHtml()}
      ${photosPanelHtml()}
      <div class="panel"><h3>Contact information</h3><dl>
        ${[['Phone', a.phone], ['Alternative phone', a.alt_phone], ['Email', a.email], ['Preferred contact', a.preferred_contact],
          ['WhatsApp', a.answers?.whatsapp_number], ['Telegram', a.answers?.telegram]].filter(([, v]) => v)
          .map(([k, v]) => `<div class="summary-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></div>
      <div class="panel"><h3>All submitted answers</h3>${answersHtml}</div>
      <div class="panel"><h3>Customer signature</h3>
        <div class="sig-view"><img src="${esc(a.signature_png)}" alt="Signature of ${esc(a.signature_name)}"></div>
        <p style="font-size:.85rem;margin-top:8px">Signed by <b>${esc(a.signature_name)}</b> on ${esc(formatDate(a.signature_date))}. Consent given: ${a.consent ? 'Yes' : 'No'}</p></div>
      <div class="panel"><h3>Uploaded documents & photos</h3>${docsHtml(docs)}</div>
      <div class="panel"><h3>Internal notes</h3>
        <div class="no-print"><label class="sr-only" for="noteText">New internal note</label>
          <textarea class="input" id="noteText" rows="3" maxlength="5000" placeholder="Add a private note (customers never see this)"></textarea>
          <div style="margin-top:8px"><button type="button" class="btn btn-ghost btn-sm" data-act="add-note">Add note</button></div></div>
        <div>${notes.length ? notes.map((n) => `<div class="note-item"><small>${esc(n.author_name || 'Admin')} &middot; ${esc(fmtDateTime(n.created_at))}</small>${esc(n.note)}</div>`).join('')
          : '<p style="color:var(--muted);font-size:.85rem;margin-top:8px">No notes yet.</p>'}</div></div>
      <div class="panel"><h3>Status history</h3><ul class="timeline">${history.map((h) => `<li>${h.old_status ? `${esc(statusLabel(h.old_status))} &rarr; ` : 'Submitted as '}<b>${esc(statusLabel(h.new_status))}</b><small>${esc(fmtDateTime(h.changed_at))}</small></li>`).join('')}</ul></div>
    </div>`);
}

async function drawerAction(act, btn) {
  if (!current) return;
  const a = current.app;
  if (act === 'copy-phone') return copy(a.phone, 'Phone number');
  if (act === 'print') {
    document.body.classList.add('printing');
    window.print();
    return;
  }
  if (act === 'pdf') {
    btn.disabled = true;
    try {
      const { buildApplicationPdf } = await import('./pdf.js');
      const doc = await buildApplicationPdf({ ...a, fileNames: fileNamesFromDocs(current.docs), settings });
      doc.save(`${a.reference}.pdf`);
    } catch (e) {
      console.error(e);
      toast('The PDF could not be created. Please try again.');
    } finally {
      btn.disabled = false;
    }
    return;
  }
  if (act === 'save-status') {
    const status = $('statusSelect').value;
    if (status === a.status) return toast('Status is unchanged');
    btn.disabled = true;
    const { error } = await sb.from('applications').update({ status }).eq('id', a.id);
    btn.disabled = false;
    if (error) return toast('Could not update status: ' + error.message);
    toast(`Status updated to ${statusLabel(status)}`);
    const row = rows.find((r) => r.id === a.id);
    if (row) row.status = status;
    renderTable();
    loadStats();
    return openApplication(a.id);
  }
  if (act === 'add-note') {
    const note = $('noteText').value.trim();
    if (!note) return toast('Type a note first');
    btn.disabled = true;
    const { error } = await sb.from('application_notes').insert({ application_id: a.id, note, author_name: admin.username });
    btn.disabled = false;
    if (error) return toast('Could not save note: ' + error.message);
    toast('Note added');
    return openApplication(a.id);
  }
  if (act === 'save-price') {
    const raw = $('priceAmount').value.trim();
    const agreed_price = raw === '' ? null : Number(raw);
    if (agreed_price !== null && (!Number.isFinite(agreed_price) || agreed_price < 0)) return toast('Enter a valid price');
    btn.disabled = true;
    const { error } = await sb.from('applications')
      .update({ agreed_price, agreed_currency: agreed_price === null ? null : $('priceCurrency').value }).eq('id', a.id);
    btn.disabled = false;
    if (error) return toast('Could not save price: ' + error.message);
    toast(agreed_price === null ? 'Agreed price removed' : 'Agreed price saved');
    return openApplication(a.id);
  }
  if (act === 'void-payment') {
    const p = current.payments.find((x) => x.id === btn.dataset.id);
    if (!p) return;
    const reason = prompt(`Void the payment of ${money(p.amount, p.currency)} on ${formatPaidAt(p.paid_at)}?\n\n` +
      'It stays visible (crossed out) to you and the customer, and no longer counts.\nType the reason:');
    if (reason === null) return;
    if (reason.trim().length < 3) return toast('Please type a reason (at least 3 characters)');
    btn.disabled = true;
    const { error } = await sb.from('payments').update({ void_reason: reason.trim() }).eq('id', p.id);
    btn.disabled = false;
    if (error) return toast('Could not void payment: ' + error.message);
    toast('Payment voided');
    return openApplication(a.id);
  }
  if (act === 'statement-pdf') {
    btn.disabled = true;
    try {
      const { buildStatementPdf } = await import('./pdf.js');
      (await buildStatementPdf({ ...a, settings }, current.payments)).save(`${a.reference}-payment-statement.pdf`);
    } catch (e) {
      console.error(e);
      toast('The statement could not be created. Please try again.');
    } finally {
      btn.disabled = false;
    }
    return;
  }
  if (act === 'issue-code') {
    const msg = current.portal?.has_password
      ? 'Create a new login code? The customer\'s current password stops working and they are logged out everywhere.'
      : 'Create a login code for this customer?';
    if (!confirm(msg)) return;
    btn.disabled = true;
    const { data, error } = await sb.rpc('admin_issue_portal_code', { p_application_id: a.id });
    btn.disabled = false;
    if (error) return toast('Could not create a code: ' + error.message);
    current.newCode = data;
    current.portal = { ...current.portal, has_password: true, locked_until: null };
    renderDetail();
    return toast('Login code created');
  }
  if (act === 'set-password') {
    const pw = $('setPw').value;
    if (pw.length < 8 || pw.length > 72) return toast('The password must be 8 to 72 characters');
    if (!confirm(`Set this password for ${a.full_name}?\n\nTheir current password stops working and they are logged out everywhere.`)) return;
    btn.disabled = true;
    const { error } = await sb.rpc('admin_set_portal_password', { p_application_id: a.id, p_password: pw });
    btn.disabled = false;
    if (error) {
      return toast(/function/i.test(error.message) ? 'Run database update 3 first (see SETUP-GUIDE.md, section P)' : 'Could not set password: ' + error.message);
    }
    current.newCode = pw; // show it once with the send buttons, like a login code
    current.portal = { ...current.portal, has_password: true, locked_until: null };
    renderDetail();
    return toast('Password set');
  }
  if (act === 'copy-login') return copy(loginMessage(a, current.newCode), 'Login details');
  if (act === 'restore-photo') {
    btn.disabled = true;
    const { error } = await sb.rpc('admin_restore_photo', { p_photo_id: btn.dataset.id });
    if (error) { btn.disabled = false; return toast('Could not restore: ' + error.message); }
    toast('Photo restored');
    return openApplication(a.id);
  }
  if (act === 'copy-portal-link') return copy(`${location.origin}/customer-portal?ref=${encodeURIComponent(a.reference)}`, 'Login page link');
}

async function recordPayment(e) {
  e.preventDefault();
  if (!current) return;
  const msg = $('payMsg');
  const fail = (t) => { msg.innerHTML = `<div class="alert alert-error">${esc(t)}</div>`; };
  const amount = Number($('payAmount').value);
  const paidAt = localInputToIso($('payDate').value);
  if (!Number.isFinite(amount) || amount <= 0) return fail('Enter the amount received.');
  if (Math.round(amount * 100) / 100 !== amount) return fail('Use at most 2 decimal places.');
  if (!paidAt) return fail('Enter the date and time the payment was received.');
  if (new Date(paidAt) > new Date(Date.now() + 864e5)) return fail('The payment date cannot be in the future.');
  const row = {
    application_id: current.app.id, amount, currency: $('payCurrency').value, paid_at: paidAt,
    method: $('payMethod').value, transaction_ref: $('payRef').value.trim() || null,
    note: $('payNote').value.trim() || null, recorded_by_name: admin.username,
  };
  const pretty = `${money(row.amount, row.currency)} by ${row.method} on ${formatPaidAt(row.paid_at)}`;
  if (!confirm(`Record this payment?\n\n${pretty}\n\nThe customer will see it in their portal. It cannot be edited later (only voided).`)) return;
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  const { error } = await sb.from('payments').insert(row);
  btn.disabled = false;
  if (error) return fail('Could not record payment: ' + error.message);
  toast('Payment recorded');
  openApplication(current.app.id);
}

window.addEventListener('afterprint', () => document.body.classList.remove('printing'));
$('drawer').addEventListener('submit', (e) => {
  if (e.target.id === 'payForm') recordPayment(e);
});
$('drawer').addEventListener('change', (e) => {
  if (e.target.id === 'adminPhotoFiles') uploadAdminPhotos(e.target);
});
$('drawer').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-photo-open]');
  if (open && current) {
    const items = current.photos.filter((p) => !p.deleted_at && current.photoUrls[p.id])
      .map((p) => ({ id: p.id, url: current.photoUrls[p.id], caption: p.caption }));
    const i = items.findIndex((x) => x.id === open.dataset.photoOpen);
    if (i >= 0) openLightbox(items, i);
    return;
  }
  const del = e.target.closest('[data-photo-delete]');
  if (del && current) {
    if (!confirm('Delete this photo?\n\nThe customer will no longer see it. It stays in "Recently deleted" for 7 days, where you can restore it, and is then removed permanently.')) return;
    del.disabled = true;
    const { error } = await sb.rpc('admin_delete_photo', { p_photo_id: del.dataset.photoDelete });
    if (error) { del.disabled = false; return toast('Could not delete photo: ' + error.message); }
    toast('Photo moved to Recently deleted (7 days)');
    return openApplication(current.app.id);
  }
  if (e.target.closest('[data-close]')) return closeDrawer();
  const b = e.target.closest('[data-act]');
  if (b) drawerAction(b.dataset.act, b);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
});

// ---------------------------------------------------------------------
// Business settings
// ---------------------------------------------------------------------
const SETTING_FIELDS = [
  ['business_name', 'Business name', 'text', ''],
  ['business_address', 'Business address', 'text', 'full'],
  ['phone_main', 'Main calling number', 'tel', ''],
  ['phone_alt', 'Alternative calling number', 'tel', ''],
  ['whatsapp', 'WhatsApp number (with country code, e.g. +1 213 555 0100)', 'tel', ''],
  ['telegram', 'Telegram username or link', 'text', ''],
  ['email', 'Business email', 'email', ''],
  ['website_url', 'Website URL', 'url', ''],
];

async function loadSettings() {
  const { data } = await sb.from('business_settings').select('*').eq('id', 1).maybeSingle();
  settings = data || {};
}

function renderSettings() {
  const s = settings;
  $('tab-settings').innerHTML = `<h1 class="admin-h1" style="margin-bottom:6px">Business contact settings</h1>
    <p class="step-intro">These details appear on the customer application page, the confirmation screen and PDFs. Leave a field empty to hide it.</p>
    <form class="card" id="settingsForm" novalidate><div class="settings-grid">
      ${SETTING_FIELDS.map(([k, label, type, cls]) => `<div class="field ${cls}"><label class="field-label" for="s_${k}">${esc(label)}</label>
        <input class="input" id="s_${k}" name="${k}" type="${type}" value="${esc(s[k] || '')}" maxlength="300"></div>`).join('')}
      <div class="field full"><span class="field-label">Business logo</span>
        <img class="logo-preview" id="logoPreview" src="${esc(s.logo_url || '/public/images/logo.webp')}" alt="Current logo">
        <p class="field-help">${s.logo_url ? 'Custom logo in use.' : 'Using the website logo.'} PNG, JPG or WebP, up to 2 MB.</p>
        <div class="actions"><label class="btn btn-ghost btn-sm" for="logoFile">Upload new logo</label>
          <input type="file" id="logoFile" class="sr-only" accept="image/png,image/jpeg,image/webp">
          ${s.logo_url ? '<button type="button" class="btn btn-ghost btn-sm" id="logoReset">Use website logo</button>' : ''}</div></div>
    </div>
    <div id="settingsMsg" style="margin-top:16px"></div>
    <div class="nav-buttons"><button type="submit" class="btn btn-primary">Save settings</button></div></form>`;

  $('settingsForm').addEventListener('submit', saveSettings);
  $('logoFile').addEventListener('change', uploadLogo);
  $('logoReset')?.addEventListener('click', async () => {
    const { error } = await sb.from('business_settings').update({ logo_url: null, updated_at: new Date().toISOString() }).eq('id', 1);
    if (error) return toast('Could not reset logo: ' + error.message);
    settings.logo_url = null;
    renderSettings();
    toast('Now using the website logo');
  });
}

async function saveSettings(e) {
  e.preventDefault();
  const msg = $('settingsMsg');
  const update = {};
  for (const [k] of SETTING_FIELDS) update[k] = $('s_' + k).value.trim() || null;
  if (!update.business_name) update.business_name = 'Mobile View Properties';
  if (update.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(update.email)) {
    msg.innerHTML = '<div class="alert alert-error">Please enter a valid business email.</div>';
    return;
  }
  if (update.website_url && !/^https?:\/\//i.test(update.website_url)) update.website_url = 'https://' + update.website_url;
  update.updated_at = new Date().toISOString();
  const { error } = await sb.from('business_settings').update(update).eq('id', 1);
  if (error) {
    msg.innerHTML = `<div class="alert alert-error">Could not save: ${esc(error.message)}</div>`;
    return;
  }
  Object.assign(settings, update);
  msg.innerHTML = '<div class="alert alert-ok">Settings saved. The customer form now shows these details.</div>';
}

async function uploadLogo(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return toast('Please choose a PNG, JPG or WebP image');
  if (file.size > 2 * 1024 * 1024) return toast('The logo must be 2 MB or smaller');
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[file.type];
  const path = `logo-${Date.now()}.${ext}`;
  toast('Uploading logo…');
  const { error } = await sb.storage.from('branding').upload(path, file, { contentType: file.type, upsert: false });
  if (error) return toast('Upload failed: ' + error.message);
  const { data } = sb.storage.from('branding').getPublicUrl(path);
  const { error: e2 } = await sb.from('business_settings').update({ logo_url: data.publicUrl, updated_at: new Date().toISOString() }).eq('id', 1);
  if (e2) return toast('Could not save logo: ' + e2.message);
  settings.logo_url = data.publicUrl;
  renderSettings();
  toast('Logo updated');
}

// ---------------------------------------------------------------------
// Account (change password)
// ---------------------------------------------------------------------
function renderAccount() {
  $('tab-account').innerHTML = `<h1 class="admin-h1" style="margin-bottom:6px">Account</h1>
    <p class="step-intro">Signed in as <b>${esc(admin.username)}</b>.</p>
    <form class="card" id="pwForm" style="max-width:480px" novalidate>
      <h2 class="step-title" style="font-size:1.05rem;margin-bottom:14px">Change password</h2>
      <div class="field" style="margin-bottom:14px"><label class="field-label" for="newPw">New password</label>
        <input class="input" id="newPw" type="password" autocomplete="new-password" minlength="12"></div>
      <div class="field" style="margin-bottom:8px"><label class="field-label" for="newPw2">Type the new password again</label>
        <input class="input" id="newPw2" type="password" autocomplete="new-password"></div>
      <p class="field-help" style="margin:6px 0 14px">At least 12 characters, with letters and numbers. Avoid passwords you use elsewhere.</p>
      <div id="pwMsg"></div>
      <button type="submit" class="btn btn-primary">Change password</button>
    </form>`;
  $('pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p1 = $('newPw').value;
    const p2 = $('newPw2').value;
    const msg = $('pwMsg');
    const fail = (t) => { msg.innerHTML = `<div class="alert alert-error">${esc(t)}</div>`; };
    if (p1.length < 12 || !/[A-Za-z]/.test(p1) || !/\d/.test(p1)) return fail('Use at least 12 characters, including letters and numbers.');
    if (p1 !== p2) return fail('The two passwords do not match.');
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) return fail(error.message);
    $('newPw').value = $('newPw2').value = '';
    msg.innerHTML = '<div class="alert alert-ok">Password changed. Use the new password next time you sign in.</div>';
  });
}

// ---------------------------------------------------------------------
// Website messages ("Send Us a Message" on the homepage)
// ---------------------------------------------------------------------
const MSG_STATUS = { new: 'New', read: 'Read', replied: 'Replied', archived: 'Archived' };
let messages = [];
let messagesReady = true;

async function loadMessages() {
  const { data, error } = await sb.from('contact_messages').select('*').order('created_at', { ascending: false }).limit(1000);
  messagesReady = !error;
  messages = data || [];
  const unread = messages.filter((m) => m.status === 'new').length;
  $('msgCount').textContent = unread;
  $('msgCount').hidden = unread === 0;
  if (!$('tab-messages').hidden) renderMessages();
}

function renderMessages() {
  const list = $('msgList');
  if (!messagesReady) {
    list.innerHTML = '<div class="alert alert-warn">Website messages need database update 3. Run <b>supabase/migrations/20261114000000_messages_and_admin_password.sql</b> in the Supabase SQL Editor (see SETUP-GUIDE.md, section P).</div>';
    $('msgResultCount').textContent = '';
    return;
  }
  const q = $('msgSearch').value.trim().toLowerCase();
  const qd = digitsOnly(q);
  const st = $('msgStatus').value;
  const shown = messages.filter((m) => {
    if (st === 'open' && m.status === 'archived') return false;
    if (st && st !== 'open' && m.status !== st) return false;
    if (!q) return true;
    return [m.full_name, m.email, m.message, m.address].some((v) => (v || '').toLowerCase().includes(q)) ||
      (qd.length >= 3 && digitsOnly(m.phone).includes(qd));
  });
  $('msgResultCount').textContent = `Showing ${shown.length} of ${messages.length} message${messages.length === 1 ? '' : 's'}`;
  if (!shown.length) {
    list.innerHTML = `<div class="panel" style="text-align:center;color:var(--muted)">${messages.length ? 'No messages match your filter.' : 'No messages yet.'}</div>`;
    return;
  }
  list.innerHTML = shown.map((m) => {
    const tel = m.phone.replace(/[^\d+]/g, '');
    const first = m.full_name.split(' ')[0];
    const wa = `https://wa.me/${digitsOnly(m.phone)}?text=${encodeURIComponent(`Hello ${first}, this is Mobile View Properties replying to your message on our website.`)}`;
    const mail = `mailto:${m.email}?subject=${encodeURIComponent('Your message to Mobile View Properties')}`;
    const statusBtns = Object.entries(MSG_STATUS).filter(([k]) => k !== m.status && k !== 'new')
      .map(([k, l]) => `<button type="button" class="btn btn-ghost btn-sm" data-msg-status="${k}" data-id="${m.id}">Mark ${l.toLowerCase()}</button>`).join('');
    return `<article class="msg-card${m.status === 'new' ? ' unread' : ''}">
      <header class="msg-head">
        <div><b>${esc(m.full_name)}</b> <span class="badge m-${esc(m.status)}">${esc(MSG_STATUS[m.status] || m.status)}</span>
          <div class="hint" style="margin-top:2px">${esc(fmtDateTime(m.created_at))}${m.handled_at && m.status !== 'new' ? ` &middot; ${esc(MSG_STATUS[m.status])} ${esc(fmtDateTime(m.handled_at))}` : ''}</div></div>
      </header>
      <dl class="msg-meta">
        <div><dt>Phone / WhatsApp</dt><dd>${esc(m.phone)}</dd></div>
        <div><dt>Email</dt><dd>${esc(m.email)}</dd></div>
        ${m.address ? `<div><dt>Delivery address</dt><dd>${esc(m.address)}</dd></div>` : ''}
      </dl>
      <p class="msg-body">${m.message ? esc(m.message) : '<span style="color:var(--muted)">No message text.</span>'}</p>
      <div class="actions">
        <a class="btn btn-ghost btn-sm" href="tel:${esc(tel)}" data-msg-open="${m.id}">Call</a>
        <a class="btn btn-ghost btn-sm" href="${esc(wa)}" target="_blank" rel="noopener noreferrer" data-msg-open="${m.id}">WhatsApp</a>
        <a class="btn btn-ghost btn-sm" href="${esc(mail)}" data-msg-open="${m.id}">Email</a>
        <button type="button" class="btn btn-ghost btn-sm" data-msg-copy="${m.id}">Copy phone</button>
        ${statusBtns}
      </div>
    </article>`;
  }).join('');
}

async function setMessageStatus(id, status, { silent = false } = {}) {
  const m = messages.find((x) => x.id === id);
  if (!m || m.status === status) return;
  const { error } = await sb.from('contact_messages').update({ status }).eq('id', id);
  if (error) return toast('Could not update message: ' + error.message);
  m.status = status;
  m.handled_at = new Date().toISOString();
  const unread = messages.filter((x) => x.status === 'new').length;
  $('msgCount').textContent = unread;
  $('msgCount').hidden = unread === 0;
  renderMessages();
  if (!silent) toast(`Marked as ${MSG_STATUS[status].toLowerCase()}`);
}

function setupMessages() {
  $('msgSearch').addEventListener('input', renderMessages);
  $('msgStatus').addEventListener('change', renderMessages);
  $('msgRefresh').addEventListener('click', () => loadMessages().then(() => toast('Messages up to date')));
  $('msgList').addEventListener('click', (e) => {
    const s = e.target.closest('[data-msg-status]');
    if (s) return setMessageStatus(s.dataset.id, s.dataset.msgStatus);
    const c = e.target.closest('[data-msg-copy]');
    if (c) return copy(messages.find((m) => m.id === c.dataset.msgCopy).phone, 'Phone number');
    // Contacting someone about a new message marks it as read.
    const o = e.target.closest('[data-msg-open]');
    if (o) {
      const m = messages.find((x) => x.id === o.dataset.msgOpen);
      if (m && m.status === 'new') setMessageStatus(m.id, 'read', { silent: true });
    }
  });
}

// ---------------------------------------------------------------------
// Tabs, sign out, start
// ---------------------------------------------------------------------
function showTab(name) {
  document.querySelectorAll('.admin-tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  ['applications', 'messages', 'settings', 'account'].forEach((n) => { $('tab-' + n).hidden = n !== name; });
  if (name === 'messages') renderMessages();
  if (name === 'settings') renderSettings();
  if (name === 'account') renderAccount();
}

async function start() {
  if (!(await guard())) return;
  document.querySelector('.admin-tabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) showTab(t.dataset.tab);
  });
  $('signOutBtn').addEventListener('click', async () => {
    await sb.auth.signOut();
    location.replace('/admin/login?signedout=1');
  });
  setupFilters();
  setupMessages();
  await Promise.all([loadSettings(), loadStats(), loadApplications(), loadMessages()]);
  purgeExpiredPhotos().catch(() => {});
  // Check for new website messages every 2 minutes while the dashboard is open.
  setInterval(() => { if (document.visibilityState === 'visible') loadMessages(); }, 120000);
}

start();
