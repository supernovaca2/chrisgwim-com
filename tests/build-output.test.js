import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const distRoot = fileURLToPath(new URL('../dist', import.meta.url));
const dist = (file) => fileURLToPath(new URL(`../dist/${file}`, import.meta.url));
const releasesDir = fileURLToPath(new URL('../src/content/releases', import.meta.url));

function walk(dir) {
  if (!existsSync(dir)) {
    throw new Error(
      `${dir} not found. Run \`npm run build\` before the tests (or use \`npm test\`, which builds first).`
    );
  }
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = `${dir}/${entry.name}`;
    return entry.isDirectory() ? walk(full) : [full];
  });
}
const rel = (f) => f.replace(distRoot, 'dist');

// Every text asset the browser will actually receive.
const textFiles = () => walk(distRoot).filter((f) => /\.(html|css|js)$/.test(f));
const htmlPages = () => walk(distRoot).filter((f) => f.endsWith('.html'));

// All the CSS the site ships, whether Astro emits an external stylesheet or
// inlines it into a page (it inlines any sheet under ~4KB). Every page is read,
// not just the home page: Wave Invasion (/play/) shares no styles with the others.
const shippedStyles = () =>
  textFiles().filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf8')).join('\n') +
  htmlPages().map((f) => readFileSync(f, 'utf8')).join('\n');

const releaseFiles = () => readdirSync(releasesDir).filter((f) => f.endsWith('.json'));
const releases = () =>
  releaseFiles().map((f) => ({ slug: f.replace(/\.json$/, ''), ...JSON.parse(readFileSync(`${releasesDir}/${f}`, 'utf8')) }));
const newestFirst = () =>
  releases().sort((a, b) => b.datePublished.localeCompare(a.datePublished) || a.title.localeCompare(b.title));

const home = () => readFileSync(dist('index.html'), 'utf8');
// Wave Invasion, the game. It was the home page until 2026-11-15 and now lives at /play/.
const play = () => readFileSync(dist('play/index.html'), 'utf8');
// The catalog as the game receives it: one JSON block inlined in its page.
const gameData = () => {
  const block = play().match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(block, 'the game page should inline the catalog for the game');
  return JSON.parse(block[1]);
};
// The profiles the site links to, read from the one place they are written down.
const platforms = () =>
  [...readFileSync(fileURLToPath(new URL('../src/lib/releases.ts', import.meta.url)), 'utf8')
    .match(/export const PLATFORMS = \[([\s\S]*?)\] as const/)[1]
    .matchAll(/name: '([^']+)', url: '([^']+)'/g)].map(([, name, url]) => ({ name, url }));

test('the homepage is generated', () => {
  assert.ok(existsSync(dist('index.html')), 'dist/index.html should exist');
});

// Without this file in the published output, GitHub Pages drops the custom
// domain on every deploy and chrisgwim.com stops resolving to the site.
test('CNAME survives the build into dist', () => {
  assert.equal(readFileSync(dist('CNAME'), 'utf8').trim(), 'chrisgwim.com');
});

// --- Premiere (2026-10-04) --------------------------------------------------

// The accent is a literal hex in three places the CSS token cannot reach: the
// SoundCloud embeds on the release pages, the player the game docks, and this test.
const ACCENT = 'ff3d3d';
test('the current accent reaches the build, including both SoundCloud players', () => {
  assert.match(shippedStyles(), new RegExp(`#${ACCENT}`, 'i'), `expected --accent #${ACCENT} in shipped CSS`);
  const newest = newestFirst()[0];
  assert.match(readFileSync(dist(`music/${newest.slug}/index.html`), 'utf8'), new RegExp(`color=%23${ACCENT}`, 'i'),
    'the SoundCloud embed on a release page must use the current accent');
  assert.equal(gameData().accent, ACCENT, 'the game builds its docked player with the same accent');
});

// Earlier themes bypassed their tokens in several places, including the embed's
// own color param. Any survivor leaves the page visibly half-repainted.
test('no earlier theme survives anywhere in the build', () => {
  const legacy = [/e2a33f/i, /226,\s*163,\s*63/, /9ece6a/i, /158,\s*206,\s*106/, /#111213/i, /#1a1b1d/i, /Barlow Condensed/];
  const offenders = textFiles().filter((f) => {
    const body = readFileSync(f, 'utf8');
    return legacy.some((re) => re.test(body));
  });
  assert.deepEqual(offenders.map(rel), [], 'amber, green, graphite or Barlow found in the build');
});

test('every face is self-hosted and reaches the build', () => {
  const css = shippedStyles();
  assert.match(css, /Big Shoulders Display Variable/, 'expected the display @font-face');
  assert.match(css, /Instrument Sans Variable/, 'expected the body @font-face');
  // The home page's own faces: the game's marquee and its body text.
  for (const face of ['Bungee', 'Bungee Inline', 'Chakra Petch']) assert.match(css, new RegExp(`font-family:\\s*['"]?${face}['"]?[;}]`), `expected the ${face} @font-face`);
  assert.ok(walk(distRoot).some((f) => /big-shoulders-display.*\.woff2$/.test(f)), 'display woff2 missing from dist');
  assert.ok(walk(distRoot).some((f) => /instrument-sans.*\.woff2$/.test(f)), 'body woff2 missing from dist');
  for (const file of [/bungee-latin-400.*\.woff2$/, /bungee-inline-latin-400.*\.woff2$/, /chakra-petch-latin-[567]00-normal.*\.woff2$/]) {
    assert.ok(walk(distRoot).some((f) => file.test(f)), `${file} missing from dist`);
  }
  assert.doesNotMatch(css, /fonts\.googleapis\.com|fonts\.gstatic\.com/, 'fonts must not load from Google');
  // font-src and img-src are 'self' only: an asset Vite inlined as a data: URL is refused (2026-10-07).
  assert.doesNotMatch(css, /url\(\s*['"]?data:/, 'an asset was inlined as a data: URL, which the policy refuses');
});

test('the classical series lists every composer release and the home page can reach it', () => {
  const page = readFileSync(dist('music/index.html'), 'utf8');
  const composers = ['Bach', 'Beethoven', 'Mozart', 'Tchaikovsky', 'Vivaldi'];
  const inSeries = releases().filter((r) => composers.some((c) => r.title.startsWith(`${c} `)));
  assert.ok(inSeries.length >= 2, 'expected at least two composer releases');
  assert.match(page, /id="series"/, 'the series sits on the catalog page');
  assert.match(home(), /href="\/music\/#series"/, 'the home page links to it');
  for (const r of inSeries) assert.match(page, new RegExp(`href="/music/${r.slug}/"[^>]*>\\s*<img[^>]*${r.slug}`), `${r.slug} missing from the series`);
});

// The sibling brand sits on every page; the SoundCloud referral on the home page and in the game.
test('the Lunthra cross-link is on every page and links out cleanly', () => {
  for (const page of htmlPages()) {
    const html = readFileSync(page, 'utf8');
    assert.match(html, /<a[^>]*href="https:\/\/lunthra\.com"[^>]*rel="noopener"/, `${rel(page)}: Lunthra link`);
    assert.doesNotMatch(html, /lunthra\.com[^"]*utm_/, 'UTM parameters are not allowed on the Lunthra link');
  }
  assert.match(home(), /invite\.soundcloud\.com/, 'the referral sits on the home page');
  assert.match(play(), /invite\.soundcloud\.com/, 'and on the game\'s title screen');
});

// --- The home page is the hub (2026-11-15) --------------------------------------
// It follows the catalog by itself: the newest release is the premiere, the next
// four are under it, and every profile is one click away. The game is a link.

test('the home page premieres the newest release and links every place the music lives', () => {
  const html = home();
  const [newest, ...earlier] = newestFirst();
  assert.match(html, /<h1[^>]*>Chris Gwim, producer and composer<\/h1>/, 'the artist name is the page heading');
  assert.match(html, /"@type":"MusicGroup"/, 'expected MusicGroup JSON-LD');
  assert.doesNotMatch(html, /<canvas/, 'the game is not on the home page');
  const hero = html.match(/<section class="hero[\s\S]*?<\/section>/);
  assert.ok(hero, 'expected the premiere at the top of the page');
  assert.match(hero[0], new RegExp(`href="/music/${newest.slug}/"`), 'the premiere links to the newest release');
  assert.match(hero[0], /<img[^>]*src="\/covers\/(?:hd\/)?[^"]+\.jpg"/, 'the premiere shows cover art, at its largest size');
  for (const r of earlier.slice(0, 4)) assert.match(html, new RegExp(`href="/music/${r.slug}/"`), `${r.slug} should be under the premiere`);
  const listed = platforms();
  assert.ok(listed.length >= 5, 'expected the streaming profiles in src/lib/releases.ts');
  for (const p of listed) assert.ok(html.includes(`href="${p.url}"`), `${p.name} is not linked from the home page`);
  assert.match(html, /href="https:\/\/www\.youtube\.com\/@chrisgwim"/, 'the artist channel on YouTube');
  assert.match(html, /id="follow"/, 'the header\'s Follow link needs its target');
  assert.match(html, /href="\/play\/"/, 'the way to the game');
  assert.match(html, /href="\/music\/"/, 'the way to the catalog');
  assert.match(html, /href="\/story\/"/, 'and to the story');
  assert.match(html, /<img[^>]*src="\/artist-portrait\.jpg"[^>]*alt="Chris Gwim"/, 'the portrait');
});

test('every page with the site header can reach the home page, the game and the profiles', () => {
  for (const file of ['index.html', 'music/index.html', 'story/index.html', '404.html']) {
    const html = readFileSync(dist(file), 'utf8');
    const header = html.match(/<header class="header[\s\S]*?<\/header>/);
    assert.ok(header, `${file}: expected the site header`);
    for (const href of ['/', '/music/', '/story/', '/play/', '/#follow']) assert.ok(header[0].includes(`href="${href}"`), `${file}: header should link ${href}`);
  }
});

// --- Wave Invasion (/play/) -------------------------------------------------------
// The game was the home page (Overworld 2026-10-05, Wave Invasion 2026-10-07) and has
// been a page of its own since 2026-11-15. What must stay true of it is that it is
// still a page: the whole catalog is in its markup as plain links, and the game is
// handed exactly the catalog the rest of the site is built from.

test('Wave Invasion is at /play/, and still carries the whole catalog as plain links', () => {
  const html = play();
  assert.match(html, /<canvas id="scene"/, 'expected the game canvas');
  assert.match(html, /aria-label="Wave Invasion"/, 'expected the game named on its title screen');
  assert.match(html, /<h1[^>]*>Chris Gwim<\/h1>/, 'the artist name is the page heading, in the markup');
  assert.match(html, /"@type":"MusicGroup"/, 'expected MusicGroup JSON-LD');
  assert.match(html, /<noscript>/, 'visitors without JavaScript are told where the catalog is');
  for (const r of releases()) {
    assert.match(html, new RegExp(`<a class="tl-row" href="/music/${r.slug}/"`), `${r.slug} is not linked from the game page`);
  }
  assert.match(html, /href="\/music\/"/, 'the way to the catalog does not depend on the game');
  assert.match(html, /href="\/story\/"/, 'nor does the way to the story');
  assert.match(html.match(/<nav class="site-nav"[\s\S]*?<\/nav>/)[0], /href="\/"/, 'nor the way back to the home page');
  assert.match(html, /<link rel="canonical" href="https:\/\/chrisgwim\.com\/play\/"/, 'the game has its own address');
});

test('the game is handed the same catalog the pages are built from', () => {
  const data = gameData();
  const expected = newestFirst();
  assert.deepEqual(data.releases.map((r) => r.slug), expected.map((r) => r.slug), 'every release, newest first');
  for (const [i, r] of data.releases.entries()) {
    const source = expected[i];
    assert.equal(r.scId, source.soundcloudId, `${r.slug}: the docked player needs its SoundCloud id`);
    assert.equal(r.page, `/music/${r.slug}/`, `${r.slug}: release page link`);
    assert.match(r.card, /^\/covers\/posters\//, `${r.slug}: ships and panels use the 360px posters`);
    assert.match(r.thumb, /^\/covers\/thumbs\//, `${r.slug}: the Records list uses the 132px thumbs`);
    assert.ok(existsSync(dist(r.card.replace(/^\//, ''))), `${r.slug}: ${r.card} missing from dist`);
    assert.ok(existsSync(dist(r.thumb.replace(/^\//, ''))), `${r.slug}: ${r.thumb} missing from dist`);
    assert.ok(existsSync(dist(r.large.replace(/^\//, ''))), `${r.slug}: ${r.large} missing from dist`);
  }
  const used = new Set(data.releases.map((r) => r.lane));
  for (const lane of data.lanes.filter((l) => used.has(l.name))) {
    assert.match(lane.color, /^#[0-9a-f]{6}$/i, `${lane.name} needs a color: it lights a whole wave`);
  }
  assert.deepEqual([...used].filter((name) => !data.lanes.some((l) => l.name === name)), [], 'a release sits in a lane the game does not know');
  // The waves are written per lane (WAVES in src/game/06_waves.js, bus A is wave 1).
  assert.ok(data.lanes.length <= 8, 'a new lane needs a wave of its own in src/game/06_waves.js');
});

// --- Catalog integrity (v2, 2026-09-13) -----------------------------------
// SoundCloud is the source of truth for what is public. Every release JSON
// must produce a page, every page must carry its own embedded player, and
// nothing that was pulled from SoundCloud may linger as a stale page.

test('every release in the collection builds a page with its own player', () => {
  const all = releases();
  // A floor, not the catalog size: tracks taken off SoundCloud on purpose drop the
  // count, but a near-empty catalog still means the sync went wrong.
  // Lowered from 20 to 15 on 2026-12-13, when seven electronic tracks went private on SoundCloud.
  assert.ok(all.length >= 15, `expected at least 15 releases, found ${all.length}`);
  for (const r of all) {
    const page = dist(`music/${r.slug}/index.html`);
    assert.ok(existsSync(page), `missing page for ${r.slug}`);
    const html = readFileSync(page, 'utf8');
    assert.match(
      html,
      new RegExp(`api\\.soundcloud\\.com%2Ftracks%2F${r.soundcloudId}`),
      `${r.slug}: release page must embed SoundCloud track ${r.soundcloudId}`
    );
    assert.match(html, /"@type":"MusicRecording"/, `${r.slug}: expected MusicRecording JSON-LD`);
    assert.match(html, new RegExp(`src="/covers/wide/${r.slug}\\.jpg"`), `${r.slug}: expected its letterbox`);
    assert.ok(existsSync(dist(r.cover.replace(/^\//, ''))), `${r.slug}: cover ${r.cover} missing from dist`);
  }
});

// Checks the invariant, not a list of slugs: a hardcoded "removed" list failed the
// sync when Julian's Shadow was made public again on 2026-10-02.
test('every release page in dist has a release file (no lingering pages)', () => {
  const known = new Set(releases().map((r) => r.slug));
  const pages = readdirSync(dist('music'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.deepEqual(pages.filter((slug) => !known.has(slug)), [], 'release pages with no release file');
  assert.equal(pages.length, known.size, 'every release file should build a page');
});

test('unknown paths get the site 404, kept out of search and the sitemap', () => {
  const page = readFileSync(dist('404.html'), 'utf8');
  assert.match(page, /<meta name="robots" content="noindex"/);
  // It is served for every unknown path, so it has no address of its own to declare.
  assert.doesNotMatch(page, /rel="canonical"|property="og:url"/, 'the 404 must not claim a canonical address');
  assert.doesNotMatch(home(), /noindex/, 'real pages must stay indexable');
  assert.match(page, /href="\/music\/"/, '404 should link to the catalog');
  assert.doesNotMatch(readFileSync(dist('sitemap-0.xml'), 'utf8'), /404/);
});

test('every release has exactly one SoundCloud id, and ids are unique', () => {
  const ids = releases().map((r) => r.soundcloudId);
  assert.equal(new Set(ids).size, ids.length, 'duplicate soundcloudId across releases');
});

test('the catalog page lists every release and filters by lane', () => {
  const page = readFileSync(dist('music/index.html'), 'utf8');
  const tiles = [...page.matchAll(/<li class="poster"[^>]*data-lane="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(tiles.length, releases().length, 'one poster per release');
  for (const lane of new Set(tiles)) assert.match(page, new RegExp(`data-lane="${lane}" aria-pressed="false"`), `missing ${lane} chip`);
});

test('story page, catalog page, sitemap and robots are generated', () => {
  assert.ok(existsSync(dist('story/index.html')), 'missing /story/');
  assert.ok(existsSync(dist('music/index.html')), 'missing /music/');
  assert.ok(existsSync(dist('sitemap-index.xml')), 'missing sitemap');
  assert.match(readFileSync(dist('robots.txt'), 'utf8'), /sitemap-index\.xml/);
});

test('no audio file is shipped from this origin', () => {
  const audio = walk(distRoot).filter((f) => /\.(mp3|wav|flac|ogg|m4a|aac)$/i.test(f));
  assert.deepEqual(audio, [], 'audio must be streamed from a platform, never self-hosted');
});

// Spotify for Artists verifies a requester by finding their email publicly
// shown next to the artist. A mailto href behind a "CONTACT" label is invisible
// to a reviewer, so the address has to be readable text on every page.
test('the contact email is visible text on every page and in the JSON-LD', () => {
  const email = 'chrisgwim@chrisgwim.com';
  const pages = htmlPages();
  assert.ok(pages.length > 0, 'expected built pages');
  const hidden = pages.filter((f) => {
    const visible = readFileSync(f, 'utf8')
      .replace(/<script[\s\S]*?<\/script>/g, ' ')
      .replace(/<style[\s\S]*?<\/style>/g, ' ')
      .replace(/<[^>]+>/g, ' ');
    return !visible.includes(email);
  });
  assert.deepEqual(hidden, [], `email not visible as text in: ${hidden.join(', ')}`);

  assert.match(home(), /"email":"chrisgwim@chrisgwim\.com"/, 'MusicGroup JSON-LD should carry the email');
  // In the game the address must be on the title screen itself, in view before anyone presses Start.
  assert.match(play().match(/<section id="title"[\s\S]*?<\/section>/)[0], new RegExp(email), 'the title screen shows the address');
});

// Grid columns narrow on phones; without these the width/height attributes
// alone squashed the art (2026-10-03, 40x44 covers on every phone).
test('poster covers stay square at any column width', () => {
  const css = shippedStyles();
  assert.match(css, /\.poster-img[^{]*\{[^}]*aspect-ratio:\s*1[^}]*\}/, 'poster-img needs aspect-ratio: 1');
  assert.match(css, /\.poster-img[^{]*\{[^}]*width:\s*100%[^}]*\}/, 'poster-img should fill its column');
});

// Covers are 500x500 (~65 KB). The wall draws them at ~150px, the prev/next
// links at 64px, and the letterbox crops them to 2.39:1 at full width.
test('every cover gets its derived sizes, and the pages use them', async () => {
  const hd = fileURLToPath(new URL('../public/covers/hd', import.meta.url));
  for (const { slug, cover } of releases()) {
    const file = cover.replace(/^\/covers\//, '');
    for (const [size, px, maxBytes] of [['thumbs', 132, 20_000], ['posters', 360, 60_000]]) {
      const path = dist(`covers/${size}/${file}`);
      assert.ok(existsSync(path), `missing ${size} for ${slug}`);
      const { width, height } = await sharp(path).metadata();
      assert.deepEqual([width, height], [px, px], `${slug} ${size} size`);
      assert.ok(readFileSync(path).length < maxBytes, `${slug} ${size} too heavy`);
    }
    const wide = dist(`covers/wide/${file}`);
    assert.ok(existsSync(wide), `missing letterbox crop for ${slug}`);
    const { width, height } = await sharp(wide).metadata();
    assert.ok(Math.abs(width / height - 2.39) < 0.01, `${slug} letterbox ratio ${width}x${height}`);
    if (existsSync(`${hd}/${file}`)) assert.ok(width >= 1000 || width === 500, `${slug} letterbox only ${width}px wide`);
  }
  const wall = [...readFileSync(dist('music/index.html'), 'utf8').matchAll(/<img class="poster-img" src="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(wall.length, releases().length, 'one cover per poster');
  assert.deepEqual(wall.filter((src) => !src.startsWith('/covers/posters/')), [], 'the wall must use the 360px posters');
});

// --- Security (2026-10-05) ---------------------------------------------------
// GitHub Pages cannot send response headers, so the policy is a <meta> element
// on every page (astro.config.mjs). These tests hold the two halves together:
// the policy stays strict, and no page needs something the policy refuses.

const cspOf = (html) => {
  const meta = html.match(/<meta http-equiv="content-security-policy" content="([^"]*)"/i);
  return meta ? meta[1] : null;
};
const directive = (csp, name) => (csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? '').slice(name.length + 1);

test('every page ships a content security policy that admits no origin but the SoundCloud player', () => {
  for (const page of htmlPages()) {
    const csp = cspOf(readFileSync(page, 'utf8'));
    assert.ok(csp, `${rel(page)}: no content security policy`);
    assert.equal(directive(csp, 'default-src'), "'self'", `${rel(page)}: default-src`);
    assert.equal(directive(csp, 'frame-src'), 'https://w.soundcloud.com', `${rel(page)}: only SoundCloud may be framed`);
    assert.equal(directive(csp, 'object-src'), "'none'", `${rel(page)}: object-src`);
    assert.equal(directive(csp, 'base-uri'), "'self'", `${rel(page)}: base-uri`);
    assert.equal(directive(csp, 'form-action'), "'none'", `${rel(page)}: form-action`);
    assert.equal(directive(csp, 'connect-src'), "'self'", `${rel(page)}: connect-src`);
    for (const name of ['script-src', 'style-src']) {
      const value = directive(csp, name);
      assert.match(value, /'self'/, `${rel(page)}: ${name} should allow this origin`);
      assert.doesNotMatch(value, /unsafe-inline|unsafe-eval|https?:|\*/, `${rel(page)}: ${name} must not allow inline code, eval or another origin`);
    }
  }
});

test('no page needs anything the policy refuses', () => {
  for (const page of htmlPages()) {
    const html = readFileSync(page, 'utf8');
    const markup = html.replace(/<script[\s\S]*?<\/script>/g, '<script></script>');
    const name = rel(page);
    assert.doesNotMatch(markup, /<[^>]+\sstyle="/, `${name}: inline style attribute (set styles from script or a stylesheet)`);
    assert.doesNotMatch(markup, /<[^>]+\son[a-z]+="/, `${name}: inline event handler`);
    assert.doesNotMatch(markup, /(?:href|src)="\s*javascript:/i, `${name}: javascript: URL`);
    for (const [, src] of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) assert.match(src, /^\/(?!\/)/, `${name}: script from another origin: ${src}`);
    for (const [, href] of html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)) assert.match(href, /^\/(?!\/)/, `${name}: stylesheet from another origin: ${href}`);
    for (const [, src] of html.matchAll(/<iframe[^>]*\ssrc="([^"]+)"/g)) assert.match(src, /^https:\/\/w\.soundcloud\.com\//, `${name}: frame from an unexpected origin: ${src}`);
    for (const [tag] of markup.matchAll(/<a[^>]*target="_blank"[^>]*>/g)) assert.match(tag, /rel="[^"]*noopener/, `${name}: new-tab link without rel=noopener: ${tag}`);
  }
});

test('nothing is loaded from a CDN: three.js and the fonts are part of the build', () => {
  const hosts = /cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|fonts\.googleapis\.com|fonts\.gstatic\.com/;
  const offenders = textFiles().filter((f) => hosts.test(readFileSync(f, 'utf8')));
  assert.deepEqual(offenders.map(rel), [], 'a third-party host is referenced in the build');
  const js = walk(dist('_astro')).filter((f) => f.endsWith('.js'));
  assert.ok(js.some((f) => /WebGLRenderer/.test(readFileSync(f, 'utf8'))), 'three.js should be bundled into the site');
});

// Titles and descriptions arrive from SoundCloud on a timer with nobody
// reviewing them. Inside a data block a "</script>" would end the block early.
test('catalog text cannot break out of a data block, and release links are https', () => {
  for (const page of htmlPages()) {
    for (const [, body] of readFileSync(page, 'utf8').matchAll(/<script[^>]*type="application\/(?:ld\+)?json"[^>]*>([\s\S]*?)<\/script>/g)) {
      assert.doesNotMatch(body, /</, `${rel(page)}: a data block contains a raw "<"`);
      assert.doesNotThrow(() => JSON.parse(body), `${rel(page)}: a data block is not valid JSON`);
    }
  }
  for (const r of releases()) {
    for (const url of [r.primaryUrl, r.soundcloudUrl]) assert.match(url, /^https:\/\//, `${r.slug}: ${url} is not an https link`);
  }
});

// Astro writes small scripts into the page and lists a hash for each in the policy. A script
// in the markup without its hash is refused by the browser, silently, on the live site only.
test('every script written into a page is one the policy lists by hash', () => {
  for (const page of htmlPages()) {
    const html = readFileSync(page, 'utf8');
    const allowed = directive(cspOf(html), 'script-src');
    for (const [, attrs, body] of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/\ssrc=/.test(attrs) || /type="application\/(?:ld\+)?json"/.test(attrs) || !body.trim()) continue;
      const hash = `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
      assert.ok(allowed.includes(hash), `${rel(page)}: an inline script is not in the policy (${body.slice(0, 60)}...)`);
    }
  }
});

test('the production build carries no debug handle', () => {
  const offenders = walk(dist('_astro')).filter((f) => f.endsWith('.js') && /__game\b|__proj\b/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(offenders.map(rel), [], 'window.__game and window.__proj are for development builds only');
});

// --- Loading and controls (2026-10-05) -----------------------------------------
// The game takes a moment to build a world. Until it has, the visitor sees a
// cover, never the half-made page behind it (which read as "the old site" for a
// moment on every visit). And if the game cannot arrive at all, the page becomes
// its track list. Neither may depend on the game's own script having loaded.

// Everything that styles the game page: its linked stylesheet, and the small sheets Astro
// writes into the page (the display and body @font-face rules end up there).
const gameCss = () => {
  const sheets = [...play().matchAll(/<link[^>]*rel="stylesheet"[^>]*href="(\/_astro\/[^"]+\.css)"/g)].map((m) => readFileSync(dist(m[1].replace(/^\//, '')), 'utf8'));
  assert.ok(sheets.length >= 1, 'expected the game page to link its stylesheet');
  const inline = [...play().matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  return [...sheets, ...inline].join('\n');
};

test('the loading cover is up from the first paint and never needs script to come down', () => {
  const html = play();
  assert.match(html, /<body class="booting">\s*<div class="boot"/, 'the cover and the class that raises it must be in the markup, first thing in the body');
  const cover = html.match(/<div class="boot"[\s\S]*?<\/p>\s*<\/div>/);
  assert.ok(cover, 'expected the cover to carry its late help line');
  assert.match(cover[0], /href="\/music\/"/, 'a slow load must be offered the catalog from the cover itself');
  const css = gameCss();
  assert.match(css, /\.booting \.boot\{[^}]*animation:[^}]*boot-giveup/, 'the cover must lift by itself as a last resort');
  assert.match(css, /\.booting \.boot-late\{[^}]*animation:/, 'the help line must appear by CSS alone');
  assert.match(css, /@media \(scripting:\s*none\)\{[^}]*\.boot/, 'with scripting off there must be no cover');
  // The stylesheet has to be a blocking link in the head, or the first paint is the bare page.
  assert.match(html.slice(0, html.indexOf('</head>')), /<link[^>]*rel="stylesheet"/, 'the game stylesheet must be linked in the head');
});

// Measured 2026-10-05 in WebKit: a preloaded font is, more often than not, downloaded a second
// time when the stylesheet asks for it, because the two requests are not matched while the
// first is still in flight. The home page hides its title until the faces are in anyway.
test('no font is preloaded', () => {
  for (const page of htmlPages()) {
    assert.doesNotMatch(readFileSync(page, 'utf8'), /<link[^>]*rel="preload"[^>]*as="font"/, `${rel(page)}: a font preload (Safari fetches these twice)`);
  }
});

test('the page without the game is written into the page, ahead of the game', () => {
  const html = play();
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => ({ attrs: m[1], body: m[2], at: m.index }));
  const shell = scripts.find((s) => !/\ssrc=/.test(s.attrs) && /game:failed/.test(s.body));
  assert.ok(shell, 'src/game/shell.js should be inlined into the game page (it must import nothing and stay small)');
  assert.match(shell.attrs, /type="module"/);
  assert.doesNotMatch(shell.body, /\bimport\b/, 'the shell must not depend on another file');
  assert.match(shell.body, /DOMContentLoaded/, 'the shell must notice a game script that never arrived');
  const game = scripts.find((s) => /\ssrc="\/_astro\/[^"]+\.js"/.test(s.attrs));
  assert.ok(game, 'expected the game as an external module script');
  assert.ok(shell.at < game.at, 'the shell must come before the game: module scripts run in order');
  // Both ends of the contract between them.
  const chunk = readFileSync(dist(game.attrs.match(/src="\/([^"]+)"/)[1]), 'utf8');
  assert.match(chunk, /game:failed/, 'the game reports failure to the shell by this event');
  assert.match(chunk, /dataset\.game\s*=/, 'the game marks the page when it starts');
  assert.match(shell.body, /dataset/, 'and the shell looks for that mark');
});

// The HUD lets touches through (pointer-events: none), so anything in it or under it that
// takes a touch has to say so. Overworld shipped with Boost and Drift dead on every phone
// until 2026-10-05 for want of that one property.
test('the touch controls can be touched, and clear the notch', () => {
  const css = gameCss();
  assert.match(css, /#hud\{[^}]*pointer-events:\s*none/, 'expected the HUD to let touches through');
  for (const [sel, noScroll] of [['#touchpad', true], ['#b-pause', false]]) {
    const rule = css.match(new RegExp(`${sel}\\{[^}]*\\}`));
    assert.ok(rule, `expected a rule for ${sel}`);
    assert.match(rule[0], /pointer-events:\s*auto/, `${sel} must take pointer events back`);
    if (noScroll) assert.match(rule[0], /touch-action:\s*none/, `${sel} must not scroll or zoom the page`);
  }
  assert.match(play(), /<meta name="viewport" content="[^"]*viewport-fit=cover/, 'the game draws under the notch');
  for (const side of ['left', 'right', 'top', 'bottom']) assert.match(css, new RegExp(`env\\(safe-area-inset-${side}`), `the interface must respect the ${side} safe area`);
});

// --- GitHub Pages limits (2026-10-05) ------------------------------------------
// Published site: 1 GB. Source repository: 1 GB recommended. Bandwidth: 100 GB a
// month, soft. https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits
// The catalog grows by itself (the SoundCloud sync adds art), so the budgets are
// set far below the limits: these fail long before GitHub would.
const MB = 1024 * 1024;
const sizeOf = (files) => files.reduce((sum, f) => sum + statSync(f).size, 0);

test('the published site stays far inside the 1 GB GitHub Pages limit', () => {
  const files = walk(distRoot);
  const total = sizeOf(files);
  assert.ok(total < 250 * MB, `dist is ${(total / MB).toFixed(1)} MB; the budget is 250 MB, a quarter of the limit`);
  const [largest] = files.map((f) => [statSync(f).size, f]).sort((a, b) => b[0] - a[0]);
  assert.ok(largest[0] < 5 * MB, `${rel(largest[1])} is ${(largest[0] / MB).toFixed(1)} MB; no single file should pass 5 MB`);
});

test('what the repository keeps in public/ stays far inside the 1 GB source limit', () => {
  const pub = fileURLToPath(new URL('../public', import.meta.url));
  const total = sizeOf(walk(pub));
  assert.ok(total < 250 * MB, `public/ is ${(total / MB).toFixed(1)} MB; the budget is 250 MB`);
});

// Bandwidth is the limit a game could actually reach. What a visit costs is
// the page's own code plus the art it draws, so both are held down here.
// The code a page loads: its scripts and stylesheets, the chunks they import, and its own markup.
const codeBytes = (html) => {
  const assets = [...html.matchAll(/(?:src|href)="(\/_astro\/[^"]+\.(?:js|css))"/g)].map((m) => dist(m[1].replace(/^\//, '')));
  const seen = new Set(assets);
  for (const file of seen) {
    if (!file.endsWith('.js')) continue;
    for (const [, name] of readFileSync(file, 'utf8').matchAll(/from\s*"\.\/([^"]+\.js)"/g)) seen.add(dist(`_astro/${name}`));
  }
  return { assets, bytes: [...seen].reduce((sum, f) => sum + gzipSync(readFileSync(f)).length, 0) + gzipSync(Buffer.from(html)).length };
};

test('a visit to the game stays light', () => {
  const { assets, bytes } = codeBytes(play());
  assert.ok(assets.length >= 2, 'expected the game page to load its script and its stylesheet');
  assert.ok(bytes < 300_000, `the game's code is ${(bytes / 1000).toFixed(0)} KB gzipped; the budget is 300 KB`);
  const cards = sizeOf(gameData().releases.map((r) => dist(r.card.replace(/^\//, ''))));
  const perRelease = cards / gameData().releases.length;
  assert.ok(perRelease < 40_000, `cover art for the game averages ${(perRelease / 1000).toFixed(0)} KB a release; the budget is 40 KB`);
});

// The home page is where a first visit lands, usually on a phone. It must not carry the game.
test('a visit to the home page is far lighter than the game', () => {
  const { bytes } = codeBytes(home());
  assert.ok(bytes < 60_000, `home page code is ${(bytes / 1000).toFixed(0)} KB gzipped; the budget is 60 KB`);
  const chunks = [...home().matchAll(/src="(\/_astro\/[^"]+\.js)"/g)].map((m) => readFileSync(dist(m[1].replace(/^\//, '')), 'utf8'));
  assert.ok(!chunks.some((js) => /WebGLRenderer/.test(js)), 'three.js must not load on the home page');
  for (const file of ['artist-portrait.jpg', 'artist-portrait-2.jpg']) {
    assert.ok(statSync(dist(file)).size < 250_000, `${file} should stay under 250 KB`);
  }
});
