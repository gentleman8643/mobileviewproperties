// Printable PDFs (used by the customer form, the customer portal and the admin):
//  - buildApplicationPdf: the full signed application
//  - buildStatementPdf:   every recorded payment, totals and balance
import { summarySections, formatDate, statusLabel, STEPS } from './schema.js';
import { paymentTotals, balanceInfo, money, formatPaidAt } from './payments.js';

const JSPDF_URL = 'https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js';
const CONSENT_TEXT = STEPS.flatMap((s) => s.fields).find((f) => f.type === 'consent').text;
const GOLD = [217, 119, 6];
const M = 44; // page margin

function loadJsPdf() {
  if (window.jspdf) return Promise.resolve(window.jspdf.jsPDF);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = JSPDF_URL;
    s.crossOrigin = 'anonymous';
    s.onload = () => (window.jspdf ? resolve(window.jspdf.jsPDF) : reject(new Error('jsPDF failed to load')));
    s.onerror = () => reject(new Error('jsPDF failed to load'));
    document.head.appendChild(s);
  });
}

// Converts any image (webp, png, jpg, data URL) to a small JPEG that jsPDF can
// embed, painted onto `background` because JPEG has no transparency.
function imageToJpeg(url, maxW, background) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const scale = Math.min(1, maxW / img.naturalWidth);
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        const ctx = c.getContext('2d');
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve({ data: c.toDataURL('image/jpeg', 0.88), w: c.width, h: c.height });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

// The built-in PDF fonts only cover Western characters, so amounts are printed
// as "EUR 1,500" rather than with symbols such as the naira sign.
const clean = (s) => String(s ?? '')
  .replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
  .replace(/\u2026/g, '...').replace(/\u202F|\u00A0/g, ' ').replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF]/g, '?');
const amt = (n, cur) => money(n, cur, { code: true });

// Shared page set-up: branded header on every page, footer, page numbers.
async function startDoc(app, footerText) {
  const JsPDF = await loadJsPdf();
  const s = app.settings || {};
  const doc = new JsPDF({ unit: 'pt', format: 'letter', compress: true });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const businessName = clean(s.business_name || 'Mobile View Properties');
  const logo = await imageToJpeg(s.logo_url || '/public/images/logo.webp', 420, '#0a0a0a');
  const ctx = { doc, W, H, y: 0, businessName };

  ctx.header = () => {
    doc.setFillColor(10, 10, 10);
    doc.rect(0, 0, W, 78, 'F');
    let x = M;
    if (logo) {
      const w = Math.min(140, (logo.w / logo.h) * 44);
      const lh = (w * logo.h) / logo.w;
      doc.addImage(logo.data, 'JPEG', M, 39 - lh / 2, w, lh, 'logo');
      x = M + w + 14;
    }
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(businessName.toUpperCase(), x, 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(200, 200, 200);
    const contact = [s.phone_main, s.email, s.website_url].filter(Boolean).map(clean).join('   |   ');
    if (contact) doc.text(contact, x, 52);
    doc.setTextColor(245, 158, 11);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(clean(app.reference), W - M, 36, { align: 'right' });
    ctx.y = 104;
  };
  ctx.ensure = (space) => {
    if (ctx.y + space > H - 56) {
      doc.addPage();
      ctx.header();
    }
  };
  ctx.sectionTitle = (title) => {
    ctx.ensure(46);
    doc.setFillColor(...GOLD);
    doc.rect(M, ctx.y - 10, 3, 14, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(17, 17, 17);
    doc.text(clean(title).toUpperCase(), M + 10, ctx.y + 1);
    ctx.y += 14;
  };
  ctx.meta = (rows) => {
    doc.setFontSize(9.5);
    for (const [k, v] of rows) {
      doc.setFont('helvetica', 'bold'); doc.setTextColor(90, 90, 90); doc.text(clean(k), M, ctx.y);
      doc.setFont('helvetica', 'normal'); doc.setTextColor(17, 17, 17); doc.text(clean(v), M + 130, ctx.y);
      ctx.y += 15;
    }
  };
  ctx.finish = (title) => {
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(130, 130, 130);
      doc.text(clean(footerText), M, H - 30, { maxWidth: W - 2 * M - 70 });
      doc.text(`Page ${i} of ${pages}`, W - M, H - 30, { align: 'right' });
    }
    doc.setProperties({ title: clean(title), author: businessName });
    return doc;
  };

  ctx.header();
  return ctx;
}

function docTitle(ctx, text) {
  const { doc, W } = ctx;
  doc.setTextColor(17, 17, 17);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(text, M, ctx.y, { maxWidth: W - 2 * M });
  ctx.y += 24;
}

// ---------------------------------------------------------------------
// Application
// ---------------------------------------------------------------------
export async function buildApplicationPdf(app) {
  const ctx = await startDoc(app, 'This application is not a purchase contract or financing approval. All prices, payment plans and financing are subject to review and a separate written agreement.');
  const { doc, W } = ctx;
  const labelW = 190;
  const signature = await imageToJpeg(app.signature_png, 900, '#ffffff');

  docTitle(ctx, 'MOBILE HOME PURCHASE & BUILDING PREFERENCE APPLICATION');
  const when = app.submitted_at ? new Date(app.submitted_at) : null;
  const meta = [
    ['Application reference', app.reference],
    ['Submitted', when ? when.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' }) : ''],
  ];
  if (app.status) meta.push(['Status', statusLabel(app.status)]);
  ctx.meta(meta);
  ctx.y += 8;

  for (const sec of summarySections(app.answers || {}, app.fileNames || {}, { code: true })) {
    ctx.sectionTitle(sec.title);
    doc.setFontSize(9.5);
    for (const [label, value] of sec.rows) {
      const lLines = doc.splitTextToSize(clean(label), labelW - 10);
      const vLines = doc.splitTextToSize(clean(value), W - 2 * M - labelW);
      const rowH = Math.max(lLines.length, vLines.length) * 12 + 8;
      ctx.ensure(rowH);
      doc.setDrawColor(230, 230, 230);
      doc.line(M, ctx.y, W - M, ctx.y);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 100, 100);
      doc.text(lLines, M, ctx.y + 13);
      doc.setTextColor(17, 17, 17);
      doc.text(vLines, M + labelW, ctx.y + 13);
      ctx.y += rowH;
    }
    ctx.y += 14;
  }

  // Declaration & signature
  ctx.ensure(230);
  ctx.sectionTitle('Declaration & signature');
  ctx.y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(60, 60, 60);
  const cLines = doc.splitTextToSize('[X] ' + clean(CONSENT_TEXT), W - 2 * M);
  doc.text(cLines, M, ctx.y);
  ctx.y += cLines.length * 11 + 12;
  const y = ctx.y;
  doc.setDrawColor(200, 200, 200);
  doc.rect(M, y, 260, 90);
  if (signature) {
    // Keep the signature's shape (phones and desktops produce different widths).
    const scale = Math.min(252 / signature.w, 82 / signature.h);
    const sw = signature.w * scale;
    const sh = signature.h * scale;
    doc.addImage(signature.data, 'JPEG', M + 4 + (252 - sw) / 2, y + 4 + (82 - sh) / 2, sw, sh, 'signature');
  }
  doc.setTextColor(17, 17, 17);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold'); doc.text('Signed by', M + 290, y + 20);
  doc.setFont('helvetica', 'normal'); doc.text(clean(app.signature_name), M + 290, y + 34);
  doc.setFont('helvetica', 'bold'); doc.text('Date of signature', M + 290, y + 58);
  doc.setFont('helvetica', 'normal'); doc.text(clean(formatDate(app.signature_date)), M + 290, y + 72);
  ctx.y += 110;

  return ctx.finish(`Application ${app.reference}`);
}

// ---------------------------------------------------------------------
// Payment statement
// ---------------------------------------------------------------------
export async function buildStatementPdf(app, payments = []) {
  const ctx = await startDoc(app, 'This statement lists the payments recorded by Mobile View Properties for this application. Voided entries are shown for the record and are not counted. Please contact us if anything is incorrect.');
  const { doc, W } = ctx;

  docTitle(ctx, 'PAYMENT STATEMENT');
  ctx.meta([
    ['Customer', app.full_name || ''],
    ['Application reference', app.reference],
    ['Statement date', new Date().toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })],
  ]);
  ctx.y += 10;

  // Summary
  const b = balanceInfo(app, payments);
  ctx.sectionTitle('Summary');
  ctx.y += 4;
  const summary = [];
  if (b.hasPrice) {
    summary.push(['Agreed price', amt(b.price, b.currency)]);
    summary.push(['Total paid', amt(b.paid, b.currency)]);
    summary.push([b.balance < 0 ? 'Paid in excess' : 'Balance remaining', amt(Math.abs(b.balance), b.currency)]);
    for (const c of b.otherCurrencies) summary.push([`Also paid in ${c}`, amt(b.totals[c], c)]);
  } else {
    const t = paymentTotals(payments);
    const keys = Object.keys(t);
    summary.push(['Agreed price', 'Not yet set']);
    if (!keys.length) summary.push(['Total paid', amt(0, app.preferred_currency || 'USD')]);
    for (const c of keys) summary.push([`Total paid (${c})`, amt(t[c], c)]);
  }
  ctx.meta(summary);
  ctx.y += 12;

  // Table of payments
  ctx.sectionTitle('Payments');
  const cols = [
    { title: 'Date & time', x: M, w: 128 },
    { title: 'Amount', x: M + 132, w: 92 },
    { title: 'Method', x: M + 228, w: 88 },
    { title: 'Reference', x: M + 320, w: 92 },
    { title: 'Note', x: M + 416, w: W - M - (M + 416) },
  ];
  const head = () => {
    doc.setFillColor(243, 244, 246);
    doc.rect(M, ctx.y, W - 2 * M, 18, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(60, 60, 60);
    for (const c of cols) doc.text(c.title, c.x + 3, ctx.y + 12);
    ctx.y += 22;
  };
  head();
  if (!payments.length) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 100, 100);
    doc.text('No payments have been recorded yet.', M + 3, ctx.y + 8);
    ctx.y += 24;
  }
  for (const p of payments) {
    const cells = [
      formatPaidAt(p.paid_at),
      amt(p.amount, p.currency),
      p.method || '',
      p.transaction_ref || '-',
      [p.note, p.voided_at ? `VOIDED: ${p.void_reason || ''}` : ''].filter(Boolean).join(' - ') || '-',
    ].map((v, i) => doc.splitTextToSize(clean(v), cols[i].w - 6));
    const rowH = Math.max(...cells.map((c) => c.length)) * 11 + 8;
    if (ctx.y + rowH > ctx.H - 56) { doc.addPage(); ctx.header(); head(); }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...(p.voided_at ? [150, 150, 150] : [17, 17, 17]));
    cells.forEach((lines, i) => doc.text(lines, cols[i].x + 3, ctx.y + 9));
    if (p.voided_at) {
      doc.setDrawColor(150, 150, 150);
      doc.line(cols[1].x + 3, ctx.y + 6, cols[1].x + 3 + doc.getTextWidth(cells[1][0]), ctx.y + 6);
    }
    ctx.y += rowH;
    doc.setDrawColor(230, 230, 230);
    doc.line(M, ctx.y - 3, W - M, ctx.y - 3);
  }

  return ctx.finish(`Payment statement ${app.reference}`);
}
