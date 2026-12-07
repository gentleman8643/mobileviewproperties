// Payment helpers shared by the admin dashboard, the customer portal and PDFs.
import { formatMoney } from './schema.js';

export const PAYMENT_METHODS = [
  'Bank transfer', 'Wire transfer', 'Cash', 'Debit card', 'Credit card', 'Certified cheque',
  'Money order', 'Zelle', 'PayPal', 'Mobile money', 'Financing disbursement', 'Other',
];

const round2 = (n) => Math.round(n * 100) / 100;

// Valid (not voided) payments added up per currency: { USD: 1500, EUR: 200 }
export function paymentTotals(payments = []) {
  const totals = {};
  for (const p of payments) {
    if (p.voided_at) continue;
    totals[p.currency] = round2((totals[p.currency] || 0) + Number(p.amount));
  }
  return totals;
}

// Agreed price, amount paid and remaining balance in the agreed currency.
// Payments in other currencies are listed separately and never converted.
export function balanceInfo(app, payments = []) {
  const totals = paymentTotals(payments);
  if (app.agreed_price === null || app.agreed_price === undefined || !app.agreed_currency) {
    return { hasPrice: false, totals };
  }
  const currency = app.agreed_currency;
  const price = Number(app.agreed_price);
  const paid = totals[currency] || 0;
  return {
    hasPrice: true, totals, currency, price, paid,
    balance: round2(price - paid),
    otherCurrencies: Object.keys(totals).filter((c) => c !== currency),
  };
}

export const money = (amount, currency, opts) => formatMoney(amount, currency, opts);

export function formatPaidAt(iso, { zone = true } = {}) {
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    ...(zone ? { timeZoneName: 'short' } : {}),
  });
}

// "2026-11-12T14:30" (local, from <input type="datetime-local">) -> ISO string with time zone.
export function localInputToIso(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function nowLocalInput() {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
