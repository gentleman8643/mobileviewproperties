// POST /api/portal-photos  { token }
// Customers have no Supabase account, so they cannot open private files
// themselves. This checks their portal login and returns 1-hour private
// viewing links for the photos of THEIR application only.
//
// Needs two Vercel environment variables (see SETUP-GUIDE.md, section Q):
//   SUPABASE_URL               e.g. https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY  the Supabase "secret" key (never sent to browsers)

const BUCKET = 'application-files';

function headers(key) {
  const h = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`; // older JWT-style keys
  return h;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
  if (!url || !key) {
    res.status(503).json({ configured: false, error: 'Photo viewing is not set up yet.' });
    return;
  }
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const token = String(body?.token || '');
  if (!/^[0-9a-f]{64}$/.test(token)) {
    res.status(401).json({ error: 'session_expired' });
    return;
  }
  try {
    const r = await fetch(`${url}/rest/v1/rpc/customer_photo_paths`, {
      method: 'POST', headers: headers(key), body: JSON.stringify({ p_token: token }),
    });
    if (!r.ok) throw new Error(`photo list ${r.status}`);
    const rows = await r.json();
    if (!rows.length) {
      res.status(200).json({ configured: true, urls: {} });
      return;
    }
    const s = await fetch(`${url}/storage/v1/object/sign/${BUCKET}`, {
      method: 'POST', headers: headers(key),
      body: JSON.stringify({ expiresIn: 3600, paths: rows.map((x) => x.storage_path) }),
    });
    if (!s.ok) throw new Error(`sign ${s.status}`);
    const signed = await s.json();
    const byPath = new Map(signed.filter((x) => x.signedURL).map((x) => [x.path, `${url}/storage/v1${x.signedURL}`]));
    const urls = {};
    for (const row of rows) if (byPath.has(row.storage_path)) urls[row.id] = byPath.get(row.storage_path);
    res.status(200).json({ configured: true, urls });
  } catch (e) {
    console.error('portal-photos failed:', e.message);
    res.status(502).json({ configured: true, error: 'Could not load photos right now.' });
  }
}
