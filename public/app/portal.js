// Mobile View Properties - customer portal
// Customers log in with their application reference + the password they created
// on the application form (or a login code sent by the team). They can only
// ever see their own application; the database enforces this.
import { getSupabase, getBusinessSettings, escapeHtml as esc, digitsOnly, telegramLink } from './supabase.js';
import { statusLabel } from './schema.js';
import { balanceInfo, paymentTotals, money, formatPaidAt } from './payments.js';
import { checkFiles, uploadPhotos, newCustomerFolder, photoGridHtml, openLightbox } from './photos.js';

const TOKEN_KEY = 'mvp_portal_token_v1';
const LAST_REF_KEY = 'mvp_portal_last_ref_v1'; // the reference only, never the password
const root = document.getElementById('portal');
const headActions = document.getElementById('headActions');
let sb;
let settings = {};
let data = null;

// Simplified journey shown to the customer.
const STAGES = [
  ['Submitted', ['new']],
  ['Contacted', ['contacted']],
  ['Under review', ['under_review']],
  ['Quotation', ['quotation_prepared', 'quotation_sent', 'negotiating']],
  ['Approved', ['approved', 'in_progress']],
  ['Completed', ['completed']],
];

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2800);
}

// Remembered on this device only if the customer ticks "Keep me signed in".
const getToken = () => sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
function setToken(token, remember) {
  clearToken();
  (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
}
function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
}

const isMissingFeature = (err) => err && (err.code === 'PGRST202' || /Could not find the function/i.test(err.message || ''));
const notReadyHtml = '<div class="alert alert-warn">Online tracking is being set up. Please check back soon or contact us directly.</div>';

// ---------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------
function renderLogin(message = '', kind = 'error') {
  headActions.innerHTML = '<a class="app-header-link" href="/">Back to website</a>';
  // Pre-fill the reference from the link, or from the last login on this device.
  const ref = new URLSearchParams(location.search).get('ref') || localStorage.getItem(LAST_REF_KEY) || '';
  root.innerHTML = `
    <section class="app-hero" style="margin-bottom:18px">
      <span class="app-eyebrow">Customer Portal</span>
      <h1 class="app-title">Track Your Application</h1>
      <p class="app-intro">Log in to see your application status and every payment recorded for you.</p>
    </section>
    <form class="card login-box" id="loginForm" novalidate>
      <div id="loginMsg">${message ? `<div class="alert alert-${kind}" role="alert">${esc(message)}</div>` : ''}</div>
      <div class="field">
        <label class="field-label" for="ref">Application reference</label>
        <input class="input" id="ref" name="reference" autocomplete="username" autocapitalize="characters" spellcheck="false"
          placeholder="MVP-261112-7A3F9D" value="${esc(ref)}" required>
      </div>
      <div class="field">
        <label class="field-label" for="pw">Password or login code</label>
        <div class="pw-wrap">
          <input class="input" id="pw" name="password" type="password" autocomplete="current-password" required>
          <button type="button" class="pw-toggle" id="pwToggle" aria-label="Show password">Show</button>
        </div>
      </div>
      <label class="check-row"><input type="checkbox" id="remember"> Keep me signed in on this device</label>
      <button type="submit" class="btn btn-primary" id="loginBtn" style="width:100%">Log in</button>
      <p class="help-text">Your reference is on your confirmation screen and PDF copy, for example <b>MVP-261112-7A3F9D</b>.
        Forgot your password? Contact us and we will send you a new login code.</p>
      <p class="help-text">Have not applied yet? <a href="/customer-application">Start your application</a>.</p>
    </form>`;
  document.getElementById(ref ? 'pw' : 'ref').focus();
  document.getElementById('pwToggle').addEventListener('click', (e) => {
    const pw = document.getElementById('pw');
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Hide' : 'Show';
    e.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  document.getElementById('loginForm').addEventListener('submit', onLogin);
}

async function onLogin(e) {
  e.preventDefault();
  const msg = document.getElementById('loginMsg');
  const btn = document.getElementById('loginBtn');
  const reference = document.getElementById('ref').value.trim().toUpperCase().replace(/\s+/g, '');
  const password = document.getElementById('pw').value;
  const fail = (t) => { msg.innerHTML = `<div class="alert alert-error" role="alert">${esc(t)}</div>`; };
  if (!reference || !password) return fail('Please enter your application reference and password.');
  if (!/^MVP-\d{6}-[0-9A-F]{6}$/.test(reference)) return fail('Please check your reference. It looks like MVP-261112-7A3F9D.');
  btn.disabled = true;
  btn.textContent = 'Logging in…';
  try {
    const { data: r, error } = await sb.rpc('customer_login', { p_reference: reference, p_password: password });
    if (error) throw error;
    if (!r.ok) return fail(r.error);
    setToken(r.token, document.getElementById('remember').checked);
    try { localStorage.setItem(LAST_REF_KEY, r.reference); } catch { /* private mode */ }
    history.replaceState(null, '', location.pathname);
    await loadPortal();
  } catch (err) {
    console.error(err);
    if (isMissingFeature(err)) { msg.innerHTML = notReadyHtml; return; }
    fail(navigator.onLine ? 'Something went wrong. Please try again in a moment.' : 'You are offline. Please check your internet connection.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Log in';
  }
}

// ---------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------
async function loadPortal({ quiet = false } = {}) {
  const token = getToken();
  if (!token) return renderLogin();
  if (!quiet) root.innerHTML = '<div class="card" style="text-align:center;color:var(--text2)">Loading your application…</div>';
  try {
    const { data: r, error } = await sb.rpc('customer_portal', { p_token: token });
    if (error) throw error;
    if (!r.ok) {
      clearToken();
      return renderLogin('Your session has ended. Please log in again.', 'warn');
    }
    data = r;
    settings = r.business || settings;
    renderDashboard();
  } catch (err) {
    console.error(err);
    if (quiet) return;
    root.innerHTML = `<div class="alert alert-error">We could not load your application. Please check your connection and
      <a href="#" id="retry">try again</a>.</div>`;
    document.getElementById('retry').addEventListener('click', (e) => { e.preventDefault(); loadPortal(); });
  }
}

function trackerHtml(status) {
  if (status === 'cancelled') {
    return '<div class="alert alert-error" style="margin:0">This application has been cancelled. Please contact us if you have any questions.</div>';
  }
  const current = Math.max(0, STAGES.findIndex(([, list]) => list.includes(status)));
  return `<ol class="tracker">${STAGES.map(([label], i) =>
    `<li class="${i < current || status === 'completed' ? 'done' : i === current ? 'current' : ''}">${esc(label)}</li>`).join('')}</ol>`;
}

function summaryHtml(app, payments) {
  const b = balanceInfo(app, payments);
  if (b.hasPrice) {
    const pct = b.price > 0 ? Math.min(100, Math.max(0, (b.paid / b.price) * 100)) : 0;
    const other = b.otherCurrencies.map((c) => `${money(b.totals[c], c)}`).join(', ');
    return `<div class="money-cards">
        <div class="money-card"><span>Agreed price</span><b>${esc(money(b.price, b.currency))}</b></div>
        <div class="money-card paid"><span>Total paid</span><b>${esc(money(b.paid, b.currency))}</b></div>
        <div class="money-card balance"><span>${b.balance < 0 ? 'Paid in excess' : 'Balance remaining'}</span><b>${esc(money(Math.abs(b.balance), b.currency))}</b></div>
      </div>
      <div class="progress-paid" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"
        aria-label="Amount paid"><div style="width:${pct.toFixed(1)}%"></div></div>
      <p class="muted-note">${Math.round(pct)}% paid.${other ? ` You also paid ${esc(other)} in another currency; please ask us how this is applied.` : ''}</p>`;
  }
  const totals = paymentTotals(payments);
  const keys = Object.keys(totals);
  const paid = keys.length ? keys.map((c) => money(totals[c], c)).join(' + ') : money(0, app.preferred_currency || 'USD');
  return `<div class="money-cards">
      <div class="money-card"><span>Agreed price</span><b style="font-size:1rem;color:var(--text2)">Not set yet</b></div>
      <div class="money-card paid"><span>Total paid</span><b>${esc(paid)}</b></div>
    </div>
    <p class="muted-note">Your agreed price and balance will appear here once your quotation is confirmed.</p>`;
}

function paymentsHtml(payments) {
  if (!payments.length) return '<p style="color:var(--text2);font-size:.9rem">No payments have been recorded yet.</p>';
  const rows = [...payments].reverse().map((p) => `<tr class="${p.voided_at ? 'voided' : ''}">
      <td data-label="Date & time"><span>${esc(formatPaidAt(p.paid_at))}</span></td>
      <td data-label="Amount" class="amt"><span>${esc(money(p.amount, p.currency))}</span></td>
      <td data-label="Method"><span>${esc(p.method)}</span></td>
      <td data-label="Reference"><span>${esc(p.transaction_ref || '—')}</span></td>
      <td data-label="Note"><span>${esc(p.note || '—')}${p.voided_at ? `<br><span class="void-tag">Voided: ${esc(p.void_reason || '')}</span>` : ''}</span></td>
    </tr>`).join('');
  return `<table class="pay-table"><thead><tr><th>Date &amp; time</th><th>Amount</th><th>Method</th><th>Reference</th><th>Note</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <p class="muted-note">Payments are recorded by our team when they are received. If something is missing or wrong, contact us with your reference.</p>`;
}

function contactHtml(s) {
  const btns = [];
  if (s.phone_main) btns.push(`<a class="btn btn-ghost btn-sm" href="tel:${esc(s.phone_main.replace(/[^\d+]/g, ''))}">Call ${esc(s.phone_main)}</a>`);
  if (s.whatsapp) {
    const text = encodeURIComponent(`Hello, I have a question about my application ${data.application.reference}.`);
    btns.push(`<a class="btn btn-ghost btn-sm" href="https://wa.me/${digitsOnly(s.whatsapp)}?text=${text}" target="_blank" rel="noopener noreferrer">WhatsApp</a>`);
  }
  const tg = telegramLink(s.telegram);
  if (tg) btns.push(`<a class="btn btn-ghost btn-sm" href="${esc(tg)}" target="_blank" rel="noopener noreferrer">Telegram</a>`);
  if (s.email) btns.push(`<a class="btn btn-ghost btn-sm" href="mailto:${esc(s.email)}?subject=${encodeURIComponent('Application ' + data.application.reference)}">Email us</a>`);
  return btns.length ? `<div class="actions">${btns.join('')}</div>` : '<p style="color:var(--text2);font-size:.9rem">Reply to any message from our team, quoting your reference.</p>';
}

function renderDashboard() {
  const { application: a, payments, history } = data;
  headActions.innerHTML = '<button type="button" class="btn btn-ghost btn-sm" data-act="logout">Log out</button>';
  root.innerHTML = `
    <div class="portal-top">
      <div>
        <div class="portal-ref">${esc(a.reference)}</div>
        <h1>Welcome, ${esc(a.full_name.split(' ')[0])}</h1>
        <div class="portal-sub">Submitted ${esc(new Date(a.submitted_at).toLocaleDateString('en-US', { dateStyle: 'long' }))}
          &middot; Status: <span class="badge s-${esc(a.status)}">${esc(statusLabel(a.status))}</span></div>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-act="refresh">Refresh</button>
    </div>
    <div class="portal-grid">
      <section class="panel"><h2>Application progress</h2>${trackerHtml(a.status)}</section>
      <section class="panel"><h2>Payment summary</h2>${summaryHtml(a, payments)}</section>
      <section class="panel"><h2>Payment history</h2>${paymentsHtml(payments)}
        <div class="actions" style="margin-top:14px">
          <button type="button" class="btn btn-primary btn-sm" data-act="statement">Download payment statement (PDF)</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="application">Download my application (PDF)</button>
        </div></section>
      <section class="panel" id="photosPanel"><h2>Home photos</h2>
        <p class="muted-note" style="margin:-6px 0 12px">Photos you and our team share about your home. Only Mobile View Properties can remove a photo.</p>
        <div id="photoArea">${photosHtml()}</div>
        <form class="photo-upload" id="photoForm" novalidate>
          <input class="input" id="photoCaption" maxlength="300" placeholder="Caption (optional), e.g. Front of my land">
          <label class="btn btn-primary btn-sm" for="photoFiles" style="cursor:pointer">Upload photos</label>
          <input type="file" id="photoFiles" class="sr-only" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple>
        </form>
        <div class="photo-msg" id="photoMsg"></div>
      </section>
      <section class="panel"><h2>Status updates</h2><ul class="timeline">${[...history].reverse().map((h) =>
        `<li><b>${esc(statusLabel(h.status))}</b><small>${esc(formatPaidAt(h.changed_at))}</small></li>`).join('')}</ul></section>
      <section class="panel"><h2>Contact us</h2>${contactHtml(settings)}</section>
      <section class="panel">
        <details class="pw-change"><summary>Change my password &rsaquo;</summary>
          <form class="pw-form" id="pwForm" novalidate>
            <div><label class="field-label" for="curPw">Current password or login code</label>
              <input class="input" id="curPw" type="password" autocomplete="current-password"></div>
            <div><label class="field-label" for="newPw">New password</label>
              <input class="input" id="newPw" type="password" autocomplete="new-password" minlength="8"></div>
            <div><label class="field-label" for="newPw2">Type the new password again</label>
              <input class="input" id="newPw2" type="password" autocomplete="new-password"></div>
            <div id="pwMsg"></div>
            <div><button type="submit" class="btn btn-primary btn-sm">Change password</button></div>
          </form>
        </details>
      </section>
    </div>`;
  document.getElementById('pwForm').addEventListener('submit', changePassword);
  document.getElementById('photoFiles').addEventListener('change', onPhotoFiles);
  footer();
  loadPhotoUrls();
}

// ---------------------------------------------------------------------
// Home photos
// ---------------------------------------------------------------------
let photoUrls = {};
let photoViewing = true; // false when the website server is not set up for viewing

function photosHtml() {
  const photos = data?.photos;
  if (!photos) return '<p class="photo-empty">Photos will be available here shortly.</p>';
  if (!photos.length) return '<p class="photo-empty">No photos yet. Upload photos of your land, your current home or designs you like.</p>';
  const note = photoViewing ? '' : '<p class="muted-note" style="margin-bottom:10px">Your photos are saved. Previews will appear here soon.</p>';
  return note + photoGridHtml(photos, photoUrls, { viewer: 'customer' });
}

async function loadPhotoUrls() {
  if (!data?.photos?.length) return;
  try {
    const r = await fetch('/api/portal-photos', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: getToken() }),
    });
    const j = await r.json().catch(() => ({}));
    photoViewing = j.configured !== false;
    photoUrls = j.urls || {};
  } catch {
    photoUrls = {};
  }
  const area = document.getElementById('photoArea');
  if (area) area.innerHTML = photosHtml();
}

async function onPhotoFiles(e) {
  const input = e.target;
  const msg = document.getElementById('photoMsg');
  const { ok, problems } = checkFiles(input.files);
  input.value = '';
  if (!ok.length) {
    msg.innerHTML = problems.length ? `<div class="alert alert-error">${esc(problems.join(' '))}</div>` : '';
    return;
  }
  const label = document.querySelector('label[for="photoFiles"]');
  label.style.pointerEvents = 'none';
  const caption = document.getElementById('photoCaption').value.trim();
  try {
    const files = await uploadPhotos(sb, ok, newCustomerFolder(), caption,
      (i, n) => { msg.innerHTML = `<div class="alert alert-warn">Uploading photo ${i} of ${n}…</div>`; });
    const { data: r, error } = await sb.rpc('customer_add_photos', { p_token: getToken(), p_files: files });
    if (error) throw new Error(/function/i.test(error.message) ? 'Photo uploads are being set up. Please try again later.' : error.message);
    if (!r.ok) throw new Error(r.error);
    document.getElementById('photoCaption').value = '';
    await loadPortal({ quiet: true });
    toast(`${r.added} photo${r.added === 1 ? '' : 's'} uploaded`);
    const after = document.getElementById('photoMsg');
    if (after && problems.length) after.innerHTML = `<div class="alert alert-warn">${esc(problems.join(' '))}</div>`;
    document.getElementById('photosPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error(err);
    msg.innerHTML = `<div class="alert alert-error">${esc(err.message || 'Upload failed. Please try again.')}</div>`;
  } finally {
    label.style.pointerEvents = '';
  }
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-photo-open]');
  if (!b || !data?.photos) return;
  const items = data.photos.filter((p) => photoUrls[p.id]).map((p) => ({ id: p.id, url: photoUrls[p.id], caption: p.caption }));
  const i = items.findIndex((x) => x.id === b.dataset.photoOpen);
  if (i >= 0) openLightbox(items, i);
});

async function changePassword(e) {
  e.preventDefault();
  const msg = document.getElementById('pwMsg');
  const cur = document.getElementById('curPw').value;
  const p1 = document.getElementById('newPw').value;
  const p2 = document.getElementById('newPw2').value;
  const fail = (t) => { msg.innerHTML = `<div class="alert alert-error">${esc(t)}</div>`; };
  if (!cur) return fail('Please enter your current password.');
  if (p1.length < 8) return fail('Your new password must be at least 8 characters.');
  if (p1 !== p2) return fail('The two new passwords do not match.');
  const { data: r, error } = await sb.rpc('customer_change_password', { p_token: getToken(), p_current: cur, p_new: p1 });
  if (error) return fail('Something went wrong. Please try again.');
  if (!r.ok) return fail(r.error);
  e.target.reset();
  msg.innerHTML = '<div class="alert alert-ok">Password changed. Use your new password next time you log in.</div>';
}

async function download(kind, btn) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Preparing PDF…';
  try {
    const pdf = await import('./pdf.js');
    const a = { ...data.application, settings };
    if (kind === 'statement') {
      (await pdf.buildStatementPdf(a, data.payments)).save(`${a.reference}-payment-statement.pdf`);
    } else {
      const fileNames = {};
      for (const d of data.documents) (fileNames[d.category] = fileNames[d.category] || []).push(d.file_name);
      (await pdf.buildApplicationPdf({ ...a, fileNames })).save(`${a.reference}.pdf`);
    }
  } catch (err) {
    console.error(err);
    toast('Sorry, the PDF could not be created. Please try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function logout() {
  const token = getToken();
  clearToken();
  data = null;
  try { await sb.rpc('customer_logout', { p_token: token }); } catch { /* signed out locally anyway */ }
  renderLogin('You have been logged out.', 'ok');
}

function footer() {
  const s = settings || {};
  if (s.logo_url) document.getElementById('brandLogo').src = s.logo_url;
  const bits = [s.business_address, s.phone_main, s.email].filter(Boolean).map(esc);
  document.getElementById('footerContact').innerHTML = bits.length ? `<p style="margin-bottom:6px">${bits.join(' &middot; ')}</p>` : '';
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'logout') logout();
  else if (act === 'refresh') loadPortal().then(() => toast('Up to date'));
  else if (act === 'statement' || act === 'application') download(act, b);
});

// Refresh quietly when the customer comes back to the tab.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && data) loadPortal({ quiet: true });
});

async function init() {
  sb = await getSupabase();
  if (!sb) {
    root.innerHTML = notReadyHtml;
    return;
  }
  getBusinessSettings().then((s) => { settings = { ...s, ...settings }; footer(); }).catch(() => {});
  if (getToken()) await loadPortal();
  else renderLogin();
}

init();
