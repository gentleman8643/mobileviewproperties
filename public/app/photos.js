// Home photos shared by the customer portal and the admin dashboard.
import { escapeHtml as esc } from './supabase.js';

export const PHOTO_BUCKET = 'application-files';
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SIDE = 2200;
export const MAX_PER_BATCH = 10;

const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
    return (c === 'x' ? r : (r & 3) | 8).toString(16);
  }));

function typeOf(file) {
  if (file.type) return file.type.toLowerCase();
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' }[ext] || '';
}

// Big phone photos are resized to at most 2200 px and saved as JPEG
// (looks the same on screen, loads much faster). Anything the browser
// cannot decode (e.g. HEIC on some phones) is uploaded unchanged.
async function shrink(file, type) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type) || file.size < 600 * 1024) return { blob: file, type };
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    return blob && blob.size < file.size ? { blob, type: 'image/jpeg' } : { blob: file, type };
  } catch {
    return { blob: file, type };
  }
}

const extFor = (type) => ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' }[type]);

// Checks the chosen files. Returns { ok: [...files], problems: [...messages] }.
export function checkFiles(fileList) {
  const ok = [];
  const problems = [];
  for (const f of Array.from(fileList || [])) {
    const t = typeOf(f);
    if (ok.length >= MAX_PER_BATCH) { problems.push(`You can upload up to ${MAX_PER_BATCH} photos at a time.`); break; }
    if (!PHOTO_TYPES.includes(t)) { problems.push(`"${f.name}" is not a photo (JPG, PNG, WebP or HEIC).`); continue; }
    if (f.size > MAX_BYTES * 3) { problems.push(`"${f.name}" is too large.`); continue; }
    ok.push(f);
  }
  return { ok, problems };
}

// Uploads the files into `folder` and returns the details to register.
export async function uploadPhotos(sb, files, folder, caption, onProgress) {
  const out = [];
  let i = 0;
  for (const f of files) {
    onProgress?.(++i, files.length);
    const { blob, type } = await shrink(f, typeOf(f));
    if (blob.size > MAX_BYTES) throw new Error(`"${f.name}" is larger than 10 MB, even after resizing.`);
    const path = `${folder}/${uuid()}.${extFor(type)}`;
    const { error } = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: type, upsert: false });
    if (error) throw new Error(`"${f.name}" could not be uploaded. Please try again.`);
    const base = f.name.replace(/\.[^.]+$/, '').slice(0, 180) || 'photo';
    out.push({ path, file_name: `${base}.${extFor(type)}`, mime_type: type, size: blob.size, caption: caption || null });
  }
  return out;
}

export const newCustomerFolder = () => `incoming/${uuid()}`;

const fmt = (iso) => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

// Grid of photo tiles. `urls` maps photo id -> viewing link.
export function photoGridHtml(photos, urls, { viewer, admin = false } = {}) {
  return `<div class="photo-grid">${photos.map((p) => {
    const url = urls[p.id];
    const who = p.uploaded_by_role === 'customer'
      ? (viewer === 'customer' ? 'Uploaded by you' : 'Uploaded by customer')
      : (viewer === 'customer' ? 'Uploaded by Mobile View Properties' : `Uploaded by ${esc(p.uploaded_by_name || 'admin')}`);
    const img = url
      ? `<img src="${esc(url)}" alt="${esc(p.caption || p.file_name)}" loading="lazy" decoding="async">`
      : `<span class="photo-missing">${/hei[cf]/.test(p.mime_type || '') ? 'HEIC photo' : 'Preview unavailable'}</span>`;
    return `<figure class="photo-tile">
      <button type="button" class="photo-open" data-photo-open="${p.id}" ${url ? '' : 'disabled'} aria-label="Open photo">${img}</button>
      <figcaption>${p.caption ? `<span class="photo-cap">${esc(p.caption)}</span>` : ''}
        <span class="photo-meta">${who} &middot; ${esc(fmt(p.uploaded_at))}</span>
        ${admin ? `<span class="photo-actions">
          ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" download>Download</a>` : ''}
          <button type="button" class="photo-del" data-photo-delete="${p.id}">Delete</button></span>` : ''}
      </figcaption></figure>`;
  }).join('')}</div>`;
}

// Simple full-screen viewer with previous / next.
export function openLightbox(items, startIndex) {
  let i = startIndex;
  const ov = document.createElement('div');
  ov.className = 'lightbox';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  const draw = () => {
    const it = items[i];
    ov.innerHTML = `<button type="button" class="lb-close" aria-label="Close">&times;</button>
      ${items.length > 1 ? '<button type="button" class="lb-prev" aria-label="Previous">&lsaquo;</button><button type="button" class="lb-next" aria-label="Next">&rsaquo;</button>' : ''}
      <figure><img src="${esc(it.url)}" alt="${esc(it.caption || '')}">
      ${it.caption ? `<figcaption>${esc(it.caption)}</figcaption>` : ''}</figure>
      <div class="lb-count">${i + 1} / ${items.length}</div>`;
  };
  const close = () => { ov.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', onKey); };
  const step = (d) => { i = (i + d + items.length) % items.length; draw(); };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  };
  ov.addEventListener('click', (e) => {
    if (e.target.closest('.lb-prev')) return step(-1);
    if (e.target.closest('.lb-next')) return step(1);
    if (e.target.closest('.lb-close') || e.target === ov) close();
  });
  document.addEventListener('keydown', onKey);
  draw();
  document.body.appendChild(ov);
  document.body.style.overflow = 'hidden';
}
