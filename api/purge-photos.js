// GET /api/purge-photos  (run once a day by Vercel Cron, see vercel.json)
// Permanently removes photos that have been in "Recently deleted" for 7 days.
// Only photos past the 7 days are touched; the database itself refuses
// anything newer. The admin dashboard also does this when it is opened, so
// it still happens if this daily job is not configured.

const BUCKET = 'application-files';

function headers(key) {
  const h = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
  return h;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET || '';
  if (secret && req.headers.authorization !== `Bearer ${secret}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
  if (!url || !key) {
    res.status(200).json({ purged: 0, reason: 'Not configured; the admin dashboard purges instead.' });
    return;
  }
  try {
    const cutoff = new Date(Date.now() - 7 * 864e5).toISOString();
    const q = new URLSearchParams({ select: 'storage_path', deleted_at: `lte.${cutoff}`, limit: '500' });
    const r = await fetch(`${url}/rest/v1/application_photos?${q}`, { headers: headers(key) });
    if (!r.ok) throw new Error(`list ${r.status}`);
    const paths = (await r.json()).map((x) => x.storage_path);
    if (paths.length) {
      const d = await fetch(`${url}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE', headers: headers(key), body: JSON.stringify({ prefixes: paths }),
      });
      if (!d.ok) throw new Error(`remove ${d.status}`);
    }
    const f = await fetch(`${url}/rest/v1/rpc/finish_photo_purge`, { method: 'POST', headers: headers(key), body: '{}' });
    if (!f.ok) throw new Error(`finish ${f.status}`);
    res.status(200).json({ purged: await f.json() });
  } catch (e) {
    console.error('purge-photos failed:', e.message);
    res.status(502).json({ error: 'Purge failed' });
  }
}
