/**
 * subset-fonts.mjs — build-time CJK font subsetting.
 *
 * The site used to rely on `@fontsource-variable/noto-sans-sc`, which ships the
 * Noto Sans SC variable font split into ~100 unicode-range slices. Every page
 * with new Chinese characters had to download several 50–75 KB slices (~300 KB
 * to 1.3 MB per page on a cold cache).
 *
 * Instead we keep a compact master subset (GB2312 + ASCII + common punctuation,
 * `assets/fonts/noto-sans-sc-vf-master.woff2`) in the repo and, on every build,
 * cut it down to exactly the characters the site's own sources use. The result
 * is a single small woff2 in `src/assets/fonts/` that Vite hashes and emits as
 * an immutable `/_astro/*` asset.
 *
 * Characters outside the master set (rare CJK, emoji, math symbols) are simply
 * not included and fall back to the system fonts already listed in tokens.css.
 */
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import subsetFont from 'subset-font';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MASTER = path.join(ROOT, 'assets/fonts/noto-sans-sc-vf-master.woff2');
const OUT = path.join(ROOT, 'src/assets/fonts/noto-sans-sc-subset.woff2');
const SCAN_DIR = path.join(ROOT, 'src');
const SCAN_EXTS = new Set([
  '.astro',
  '.svelte',
  '.ts',
  '.js',
  '.mjs',
  '.md',
  '.mdx',
  '.json',
  '.css',
  '.html',
]);

/**
 * Common typographic punctuation always kept in the subset: Markdown
 * smartypants rewrites ASCII quotes/dashes/dots into these at render time, so
 * they never show up literally when scanning the sources.
 */
const BASE_PUNCTUATION = '‘’‚‛“”„‟–—―…•·‹›«»©®™°±×÷≈≠≤≥←→↑↓∞§¶†‡€£¥';

async function collectFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'assets') continue; // generated binaries live here
      await collectFiles(full, out);
    } else if (SCAN_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

/** Parse the cmap of a font buffer via subset-font's harfbuzz? Cheaper: ask the
 *  master for glyph coverage is not exposed, so we read the master's cmap with
 *  fontkit-free parsing: woff2 is brotli-compressed, so instead we rely on
 *  subset-font: it silently drops unsupported characters. We only report counts. */
export async function generateSubset({ quiet = false } = {}) {
  if (!existsSync(MASTER)) {
    if (!quiet) console.warn('[subset-fonts] master font missing, skipping subset generation');
    return { skipped: true };
  }
  const files = await collectFiles(SCAN_DIR);
  const chars = new Set([...BASE_PUNCTUATION]);
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) continue;
      if (cp > 0xffff) continue; // master set is BMP-only; emoji fall back to system fonts
      chars.add(ch);
    }
  }
  const text = [...chars].sort().join('');
  const master = await readFile(MASTER);
  const subset = await subsetFont(master, text, { targetFormat: 'woff2' });
  await mkdir(path.dirname(OUT), { recursive: true });
  let prev = 0;
  try {
    prev = (await readFile(OUT)).length;
  } catch {
    /* first run */
  }
  await writeFile(OUT, subset);
  if (!quiet) {
    console.log(
      `[subset-fonts] ${chars.size} chars from ${files.length} source files -> ${(subset.length / 1024).toFixed(1)} KB` +
        (prev ? ` (was ${(prev / 1024).toFixed(1)} KB)` : ''),
    );
  }
  return { chars: chars.size, bytes: subset.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  generateSubset().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
