/**
 * Creates small, fast-loading preview images ("thumbnails") for every listing
 * photo in public/properties/<ID>/ and saves them in public/properties/<ID>/thumbs/.
 *
 * The showroom cards and gallery strip use these thumbnails (about 20-40 KB
 * each) instead of the full photos, so listings appear quickly even on slow
 * phones. The full-size photo is still used when a customer opens a picture.
 *
 * Runs automatically on every Vercel deploy (see vercel.json), so new photos
 * get thumbnails without any extra work. Your original photos are never changed.
 * If anything goes wrong it only logs a warning; the site then simply uses
 * the original photos, exactly as before.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "public", "properties");
const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp", ".avif"];
const WIDTH = 560;    // big enough for cards and retina gallery thumbs
const QUALITY = 68;

function thumbName(file) {
  return file.replace(/\.[^.]+$/, "") + ".webp";
}

async function main() {
  let sharp;
  try {
    sharp = require("sharp");
  } catch {
    console.warn("[thumbs] sharp is not installed - skipping thumbnails (site will use full photos).");
    return;
  }
  if (!fs.existsSync(ROOT)) return;
  sharp.concurrency(2);

  let made = 0, kept = 0, failed = 0;
  const ids = fs.readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  for (const id of ids) {
    const dir = path.join(ROOT, id);
    const outDir = path.join(dir, "thumbs");
    const files = fs.readdirSync(dir).filter((f) => !f.startsWith(".") && IMAGE_EXT.includes(path.extname(f).toLowerCase()));
    if (!files.length) continue;
    fs.mkdirSync(outDir, { recursive: true });
    const jobs = files.map(async (f) => {
      const src = path.join(dir, f);
      const out = path.join(outDir, thumbName(f));
      try {
        // Skip thumbnails that already exist. (A fresh checkout on Vercel gives all
        // files almost the same time stamp, hence the 2-minute allowance.)
        if (fs.existsSync(out) && fs.statSync(src).mtimeMs - fs.statSync(out).mtimeMs < 120000) { kept++; return; }
        await sharp(src, { failOn: "none" })
          .rotate() // respect phone camera orientation
          .resize({ width: WIDTH, withoutEnlargement: true })
          .webp({ quality: QUALITY, effort: 4 })
          .toFile(out);
        made++;
      } catch (e) {
        failed++;
        try { fs.rmSync(out, { force: true }); } catch { /* ignore */ }
        console.warn(`[thumbs] could not process ${id}/${f}: ${e.message}`);
      }
    });
    await Promise.all(jobs);
  }
  console.log(`[thumbs] created ${made}, up to date ${kept}, failed ${failed}`);
}

main().catch((e) => console.warn("[thumbs] skipped:", e.message));
