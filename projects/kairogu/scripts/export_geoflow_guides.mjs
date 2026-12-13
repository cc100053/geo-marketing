#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMarkdown } from './build_markdown.mjs';

const __filename = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(__filename), '..');
const geoflowDir = path.join(projectRoot, 'deployments', 'GEOFlow');
const outputDir = path.join(projectRoot, 'html', 'guides');
const defaultManifestPath = path.join(projectRoot, 'scripts', 'geoflow_guides_manifest.json');
const defaultBaseUrl = 'https://www.kairogu.men';
const appStoreUrl = 'https://apps.apple.com/jp/app/id6757463771?ct=kairogu_web';
const playStoreUrl = 'https://play.google.com/store/apps/details?id=com.cc100053.kurabe&amp;referrer=utm_source%3Dkairogu%26utm_medium%3Dweb%26utm_campaign%3Dguides';
const appleIcon = '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.8-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"/></svg>';
const playIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.18 23.76c.3.17.64.22.99.14l12.45-7.19-2.76-2.76-10.68 9.81zM.46 1.07C.17 1.4 0 1.89 0 2.53v18.94c0 .64.17 1.13.47 1.46l.08.07 10.61-10.61v-.25L.54 1zM20.12 10.3l-2.98-1.72-3.07 3.07 3.07 3.07 3-1.73c.86-.5.86-1.3-.02-2.69zM3.18.24L15.63 7.43l-2.76 2.76L2.19.38A1.16 1.16 0 0 1 3.18.24z"/></svg>';

const args = new Map(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, ...value] = arg.slice(2).split('=');
      return [key, value.join('=') || 'true'];
    }),
);

const baseUrl = (args.get('base-url') || defaultBaseUrl).replace(/\/+$/, '');
const contentSignal = 'search=yes, ai-input=yes, ai-train=yes';
const manifestPath = args.get('manifest')
  ? path.resolve(projectRoot, args.get('manifest'))
  : defaultManifestPath;
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const guideEntries = manifest.articles || [];

if (guideEntries.length === 0) {
  fail('No guide articles are configured.');
}

const articles = await loadArticles(guideEntries);
const config = JSON.parse(readFileSync(path.join(projectRoot, 'vercel.json'), 'utf8'));
const retiredGuides = (config.redirects || []).filter((rule) => /^\/guides\/ja\/[a-z0-9-]+\.html$/.test(rule.source));
const articlePaths = new Set(articles.map((article) => `/guides/${article.outputPath}`));
for (const rule of retiredGuides) {
  if (!rule.permanent || articlePaths.has(rule.source) || !articlePaths.has(rule.destination)) {
    fail(`Retired guide ${rule.source} needs a permanent redirect to an active guide.`);
  }
}


await mkdir(outputDir, { recursive: true });

for (const article of articles) {
  await writeGuideFile(article.outputPath, renderArticlePage(article));
}

// Remove only explicit retired routes, including leftovers from an earlier export.
for (const rule of retiredGuides) {
  await rm(path.join(projectRoot, 'html', rule.source.slice(1)), { force: true });
}

await writeFile(path.join(outputDir, 'index.html'), renderGuidesIndex(articles));
await writeGuideFile('ja/index.html', renderGuidesIndex(articles, 'ja'));
await writeFile(path.join(projectRoot, 'html', 'sitemap.xml'), renderSitemap(articles));
await writeFile(path.join(outputDir, 'sitemap.xml'), renderGuidesSitemap(articles));
await writeFile(path.join(projectRoot, 'html', 'robots.txt'), renderRobots());
// Markdown copies for agents that send `Accept: text/markdown` (see middleware.js).
buildMarkdown(projectRoot);

console.log(`Exported ${articles.length} Kairogu guide page(s) to ${outputDir}`);

async function loadArticles(entries) {
  const geoflowEntries = entries.filter((entry) => Number.isFinite(Number(entry.id)));
  const localEntries = entries.filter((entry) => !Number.isFinite(Number(entry.id)));
  const geoflowArticles = geoflowEntries.length > 0 ? fetchGeoflowArticles(geoflowEntries) : [];
  const localArticles = localEntries.map(loadLocalArticle);
  const byKey = new Map([...geoflowArticles, ...localArticles].map((article) => [article.manifestKey, article]));

  return entries.map((entry, index) => {
    const key = manifestKey(entry, index);
    const article = byKey.get(key);
    if (!article) {
      fail(`Missing article for manifest entry ${key}`);
    }
    return article;
  });
}

function fetchGeoflowArticles(entries) {
  const ids = entries.map((entry) => Number(entry.id));
  const phpIds = ids.join(',');
  const php = [
    '$articles = App\\Models\\Article::query()',
    `  ->whereIn("id", [${phpIds}])`,
    '  ->orderBy("id")',
    '  ->get(["id", "title", "slug", "content", "excerpt", "keywords", "meta_description", "created_at", "updated_at", "published_at"]);',
    'echo $articles->toJson(JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);',
  ].join('\n');

  const result = spawnSync(
    'docker',
    ['compose', 'exec', '-T', 'app', 'php', 'artisan', 'tinker', '--execute', php],
    { cwd: geoflowDir, encoding: 'utf8' },
  );

  if (result.error) {
    fail(`Failed to run Docker Compose: ${result.error.message}`);
  }

  if (result.status !== 0) {
    fail(
      [
        'Failed to read GEOFlow articles.',
        'Make sure Docker is running and start GEOFlow with:',
        '  cd deployments/GEOFlow',
        '  docker compose up -d --no-build',
        result.stderr.trim(),
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  let payload;
  try {
    payload = JSON.parse(result.stdout.trim());
  } catch (error) {
    fail(`GEOFlow returned invalid JSON: ${error.message}\n${result.stdout.trim()}`);
  }

  const entryById = new Map(entries.map((entry, index) => [Number(entry.id), { entry, index }]));
  return payload.map((record) => {
    const match = entryById.get(Number(record.id));
    return normalizeArticle({
      manifestKey: manifestKey(match.entry, match.index),
      title: record.title,
      description: record.meta_description || record.excerpt,
      keyword: record.keywords,
      content: record.content,
      slug: match.entry.slug || record.slug,
      group: match.entry.group,
      lang: match.entry.lang || 'ja',
      updatedAt: record.updated_at || record.published_at || record.created_at,
    });
  });
}

function loadLocalArticle(entry, index) {
  if (!entry.sourcePath) {
    fail(`Manifest entry ${manifestKey(entry, index)} needs either id or sourcePath.`);
  }
  const sourcePath = path.resolve(projectRoot, entry.sourcePath);
  const raw = readFileSync(sourcePath, 'utf8');
  const parsed = parseFrontMatter(raw);
  return normalizeArticle({
    manifestKey: manifestKey(entry, index),
    title: entry.title || parsed.data.title,
    description: entry.description || parsed.data.description,
    keyword: entry.keyword || parsed.data.keyword,
    content: parsed.body,
    slug: entry.slug || parsed.data.slug,
    group: entry.group || parsed.data.group,
    lang: entry.lang || parsed.data.lang || 'ja',
    updatedAt: parsed.data.updated,
    widget: parsed.data.widget,
  });
}

function normalizeArticle(article) {
  if (!article.updatedAt || Number.isNaN(Date.parse(article.updatedAt))) {
    fail(`Article ${article.slug} needs a valid editorial updated date.`);
  }
  const lang = article.lang || 'ja';
  const slug = article.slug || slugify(article.title);
  const outputPath = `${lang}/${slug}.html`;
  const description =
    article.description || truncateSentence(markdownToPlainText(article.content), 155);
  const keyword = article.keyword || '価格記録 アプリ, カイログ, 買い物リスト, 底値チェック';

  return {
    ...article,
    lang,
    slug,
    outputPath,
    description: truncateSentence(String(description).replace(/\s+/g, ' ').trim(), 155),
    keyword,
    canonicalUrl: `${baseUrl}/guides/${outputPath}`,
    updatedAt: article.updatedAt,
  };
}

function parseFrontMatter(raw) {
  const normalized = String(raw || '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {}, body: normalized.trim() };
  }
  const closing = normalized.indexOf('\n---\n', 4);
  if (closing === -1) {
    return { data: {}, body: normalized.trim() };
  }

  const frontMatter = normalized.slice(4, closing);
  const body = normalized.slice(closing + 5).trim();
  const data = {};

  for (const line of frontMatter.split('\n')) {
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    data[key] = value;
  }

  return { data, body };
}

async function writeGuideFile(relativePath, html) {
  const target = path.join(outputDir, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, html);
}

function renderArticlePage(article) {
  const articleHtml = renderMarkdown(article.content);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: article.title,
    description: article.description,
    inLanguage: 'ja',
    author: {
      '@type': 'Organization',
      name: 'カイログ編集部',
      url: `${baseUrl}/guides/`,
    },
    publisher: {
      '@type': 'Organization',
      name: 'カイログ',
      url: `${baseUrl}/`,
      logo: {
        '@type': 'ImageObject',
        url: `${baseUrl}/icon.png`,
      },
    },
    mainEntityOfPage: article.canonicalUrl,
    dateModified: article.updatedAt,
  };

  return pageShell({
    title: `${article.title} | カイログ ガイド`,
    description: article.description,
    keywords: article.keyword,
    canonicalUrl: article.canonicalUrl,
    bodyClass: 'article-page',
    main: `
      <main class="article-shell">
        <header class="article-hero">
          <div class="wrap narrow">
            <nav class="crumbs" aria-label="パンくずリスト"><a href="/">ホーム</a><span aria-hidden="true">›</span><a href="/guides/">ガイド</a></nav>
            <span class="chip">${escapeHtml(guideCategory(article.slug))}</span>
            <h1>${escapeHtml(article.title)}</h1>
            <p class="article-summary">${escapeHtml(article.description)}</p>
            <div class="article-meta"><img src="/icon.png" alt="" width="28" height="28"><span>カイログ編集部</span><span>更新日 <time datetime="${escapeHtml(article.updatedAt)}">${formatDate(article.updatedAt)}</time></span></div>
          </div>
        </header>
        <div class="wrap narrow">
          <article class="article">
            <div class="article-content">
              ${renderWidget(article)}${articleHtml}
            </div>
          </article>
          ${renderAppCta()}
          <nav class="article-nav" aria-label="ガイドナビゲーション">
            <a href="/guides/">← すべてのガイド</a>
            <a href="/">カイログ ホーム</a>
          </nav>
        </div>
      </main>
      <script type="application/ld+json">${escapeScriptJson(jsonLd)}</script>
      <script type="application/ld+json">${escapeScriptJson(breadcrumbJsonLd([['ホーム', `${baseUrl}/`], ['ガイド', `${baseUrl}/guides/`], [article.title, article.canonicalUrl]]))}</script>
    `,
  });
}

// Markdown is escaped, so interactive blocks come from the template, opted in by front matter `widget`.
function renderWidget(article) {
  if (!article.widget) return '';
  if (article.widget !== 'unit-price-calculator') {
    fail(`Article ${article.slug} names an unknown widget: ${article.widget}`);
  }
  const row = (id, name, hint) => `
        <fieldset>
          <legend>${name}</legend>
          <label for="unit-calc-${id}-price">税込価格（円）</label>
          <input id="unit-calc-${id}-price" type="number" inputmode="decimal" min="0" step="any" placeholder="${hint[0]}">
          <label for="unit-calc-${id}-amount">内容量（g または ml）</label>
          <input id="unit-calc-${id}-amount" type="number" inputmode="decimal" min="0" step="any" placeholder="${hint[1]}">
          <p class="unit-calc-out">100あたり <output id="unit-calc-${id}-out" for="unit-calc-${id}-price unit-calc-${id}-amount">—</output></p>
        </fieldset>`;
  return `<section class="unit-calc" aria-labelledby="unit-calc-title">
      <style>
        .unit-calc { margin: 0 0 34px; padding: 24px; border: 2px solid var(--primary); border-radius: 22px; background: var(--soft); }
        .article-content .unit-calc h2 { margin-top: 0; }
        .unit-calc-rows { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
        .unit-calc fieldset { min-width: 0; margin: 0; padding: 16px; border: 1px solid var(--line); border-radius: 16px; background: var(--panel); }
        .unit-calc legend { padding: 0 6px; font-weight: 800; }
        .unit-calc label { display: block; margin-top: 8px; font-size: 0.9rem; color: var(--muted); }
        .unit-calc input { width: 100%; box-sizing: border-box; margin-top: 4px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--cream); font: inherit; font-size: 16px; }
        .unit-calc-out { margin: 12px 0 0; }
        .unit-calc output { font-size: 1.3rem; font-weight: 700; color: var(--primary); }
        .unit-calc-result { min-height: 1.6em; font-weight: 700; }
        .unit-calc-note { margin-bottom: 0; font-size: 0.9rem; }
        @media (max-width: 560px) { .unit-calc-rows { grid-template-columns: 1fr; } }
      </style>
      <h2 id="unit-calc-title">100gあたりの価格を計算する</h2>
      <p>税込価格と内容量を入力すると、100gあたりの価格を計算します。mlで入力すると100mlあたりになります。2商品を比べるときは、同じ単位と税込条件にそろえてください。</p>
      <div class="unit-calc-rows">${row('a', '商品A', ['例：300', '例：300'])}${row('b', '商品B（比べるとき）', ['例：400', '例：500'])}
      </div>
      <p class="unit-calc-result" role="status"></p>
      <p class="unit-calc-note">入力した数値はこのページ内で計算するだけで、送信・保存されません。計算機が動かない場合は「税込価格 ÷ 内容量 × 100」で計算できます。</p>
      <noscript><p class="unit-calc-note">この計算機はJavaScriptが有効なときに動きます。</p></noscript>
      <script>
        (function () {
          function per100(price, amount) {
            var unit = price >= 0 && amount > 0 ? price / amount * 100 : NaN;
            // The cap keeps one-decimal rounding exact and rules out NaN and Infinity in one test.
            return unit <= 1e12 ? unit : null;
          }
          function round1(value) { return Math.round(value * 10) / 10; }
          function fmt(value) { return round1(value).toLocaleString('ja-JP'); }
          var root = document.currentScript.parentNode;
          function read(id) {
            var value = root.querySelector('#unit-calc-' + id).value.trim();
            return value === '' ? NaN : Number(value);
          }
          function show(id) {
            var unit = per100(read(id + '-price'), read(id + '-amount'));
            root.querySelector('#unit-calc-' + id + '-out').textContent = unit === null ? '—' : fmt(unit) + '円';
            return unit;
          }
          // Works from the displayed (one-decimal) unit prices, so the sentence never contradicts the numbers above it.
          function compareText(a, b) {
            if (a === null || b === null) return '';
            var low = Math.min(round1(a), round1(b));
            var high = Math.max(round1(a), round1(b));
            if (low === high) return 'AとBはほぼ同じ単価です。';
            var percent = round1((high - low) / high * 100);
            return (a < b ? 'A' : 'B') + 'のほうが100あたり' + fmt(high - low) + '円' + (percent > 0 ? '（' + fmt(percent) + '%）' : '') + '低い計算です。';
          }
          root.addEventListener('input', function () {
            root.querySelector('.unit-calc-result').textContent = compareText(show('a'), show('b'));
          });
        })();
      </script>
    </section>
            `;
}

function renderGuidesIndex(articles, language = null) {
  const visibleArticles = language ? articles.filter((article) => article.lang === language) : articles;
  // Manifest order puts the introductory guides first; they lead the page as "start here".
  const card = (article, featured) => [
    `          <a class="guide-card${featured ? ' featured' : ''}" href="/guides/${article.outputPath}">`,
    `            <span class="chip">${escapeHtml(guideCategory(article.slug))}</span>`,
    `            <h3>${escapeHtml(article.title)}</h3>`,
    `            <p>${escapeHtml(article.description)}</p>`,
    `            <span class="more">読む →</span>`,
    `          </a>`,
  ].join('\n');
  const featuredCards = visibleArticles.slice(0, 3).map((article) => card(article, true)).join('\n');
  const cards = visibleArticles.slice(3).map((article) => card(article, false)).join('\n');
  const title = language ? 'カイログ 日本語ガイド' : 'カイログ ガイド';
  const description =
    'カイログ公式ガイド。値札・レシートの読み取り、自分の価格履歴、無料の単価比較と買い物リスト、Proの近くの価格情報の使い方を、スーパーやドラッグストアでの買い物の場面別に、日本語で分かりやすく説明します。';

  return pageShell({
    title: `${title} | 価格記録と買い物リスト`,
    description,
    keywords: 'カイログ, 価格記録 アプリ, 底値 管理 アプリ, 買い物リスト アプリ, 価格タグ 読み取り',
    canonicalUrl: `${baseUrl}/guides/`,
    bodyClass: 'guides-page',
    main: `
      <main class="guides-shell">
        <section class="guides-hero">
          <div class="wrap">
            <div>
              <nav class="crumbs" aria-label="パンくずリスト"><a href="/">ホーム</a><span aria-hidden="true">›</span><span>ガイド</span></nav>
              <span class="pill">カイログ公式ガイド</span>
              <h1>カイログの<span class="mark">価格記録</span>・<br>買い物リストガイド</h1>
              <p>${escapeHtml(description)}</p>
            </div>
            <img src="/icon.png" alt="カイログのアイコン" width="132" height="132">
          </div>
        </section>
        <div class="wrap">
          <section class="guide-section" aria-labelledby="start-title">
            <div class="section-head"><span class="en">START HERE</span><h2 id="start-title">はじめての方へ</h2></div>
            <div class="guide-grid featured-grid">
${featuredCards}
            </div>
          </section>
          <section class="guide-section" aria-labelledby="all-title">
            <div class="section-head"><span class="en">ALL GUIDES</span><h2 id="all-title">場面別のガイド</h2></div>
            <div class="guide-grid">
${cards}
            </div>
          </section>
          ${renderAppCta()}
        </div>
      </main>
      <script type="application/ld+json">${escapeScriptJson(breadcrumbJsonLd([['ホーム', `${baseUrl}/`], ['ガイド', `${baseUrl}/guides/`]]))}</script>
    `,
  });
}

function renderSitemap(articles) {
  const staticPages = [
    ['', 'monthly'],
    ['privacy.html', 'yearly'],
    ['terms.html', 'yearly'],
    ['account-deletion.html', 'yearly'],
    ['guides/', 'weekly'],
    ...articles.map((article) => [`guides/${article.outputPath}`, 'weekly']),
  ];

  const urls = staticPages
    .map(([location, changefreq]) => {
      const loc = `${baseUrl}/${location}`;
      return `  <url>
    <loc>${escapeXml(loc)}</loc>
    <changefreq>${changefreq}</changefreq>
  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

function renderGuidesSitemap(articles) {
  const guidePages = [
    ['guides/', 'weekly'],
    ...articles.map((article) => [`guides/${article.outputPath}`, 'weekly']),
  ];

  return renderUrlset(guidePages);
}

function renderRobots() {
  // AI search and answer-retrieval crawlers are named explicitly so a future
  // restrictive `*` rule cannot silently drop Kairogu from ChatGPT, Claude or
  // Perplexity answers. A named group replaces `*` for that bot, so it repeats
  // every rule. Content-Signal (contentsignals.org) states the site's AI use
  // preferences; ai-input=yes is what lets AI answers quote and cite pages.
  // /md/ holds the Markdown copies served through content negotiation, so the
  // raw files are kept out of crawls as duplicates.
  const aiSearchUserAgents = [
    'OAI-SearchBot',
    'ChatGPT-User',
    'Claude-SearchBot',
    'Claude-User',
    'PerplexityBot',
    'Perplexity-User',
  ];
  const rules = `Content-Signal: ${contentSignal}
Allow: /
Disallow: /md/`;
  return `User-agent: *
${rules}

${aiSearchUserAgents.map((agent) => `User-agent: ${agent}`).join('\n')}
${rules}

Sitemap: ${baseUrl}/sitemap.xml
Sitemap: ${baseUrl}/guides/sitemap.xml
`;
}

function renderUrlset(pages) {
  const urls = pages
    .map(([location, changefreq]) => {
      const loc = `${baseUrl}/${location}`;
      return `  <url>
    <loc>${escapeXml(loc)}</loc>
    <changefreq>${changefreq}</changefreq>
  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

// Chip label for a guide card, derived from its slug so the manifest stays unchanged.
function guideCategory(slug) {
  const rules = [
    [/nearby/, '近くの価格'],
    [/receipt/, 'レシート'],
    [/unit-price|100g/, 'くらべる'],
    [/history|troubleshooting/, '見返す'],
    [/shopping-list/, '買い物リスト'],
    [/tag|ocr|first-price/, '値札を記録'],
  ];
  return rules.find(([pattern]) => pattern.test(slug))?.[1] || 'はじめに';
}

function breadcrumbJsonLd(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, item], index) => ({ '@type': 'ListItem', position: index + 1, name, item })),
  };
}


function renderAppCta() {
  return `<aside class="app-cta" aria-label="カイログをダウンロード">
            <img src="/icon.png" alt="" width="64" height="64">
            <div class="app-cta-text">
              <p class="app-cta-title">カイログで価格を記録してみる</p>
              <p>値札・レシートを撮って、確認・修正して保存。ダウンロード無料（広告・アプリ内購入あり）。</p>
            </div>
            <div class="stores">
              <a class="store" href="${appStoreUrl}" target="_blank" rel="noopener">${appleIcon}<span><small>App Storeで</small><b>ダウンロード</b></span></a>
              <a class="store" href="${playStoreUrl}" target="_blank" rel="noopener">${playIcon}<span><small>Google Playで</small><b>手に入れよう</b></span></a>
            </div>
          </aside>`;
}

function pageShell({ title, description, keywords, canonicalUrl, bodyClass, main }) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="keywords" content="${escapeHtml(keywords)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="icon" type="image/png" href="/icon.png">
  <meta name="theme-color" content="#fff8ee">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:type" content="${bodyClass === 'article-page' ? 'article' : 'website'}">
  <meta property="og:locale" content="ja_JP">
  <meta property="og:site_name" content="カイログ">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:image" content="${baseUrl}/icon.png">
  <style>
    /* Tokens shared with html/index.html; --primary, --soft, --panel, --line and --muted are also used by widgets. */
    :root {
      --cream: #fff8ee;
      --cream-2: #fdf0dc;
      --panel: #ffffff;
      --ink: #1d2b28;
      --text: #1d2b28;
      --body: #34413d;
      --muted: #5f6b67;
      --line: #ecdfcb;
      --primary: #0d8a73;
      --teal-dark: #08594b;
      --soft: #e3f3ee;
      --coral: #ff5b4a;
      --sun: #ffd23f;
    }

    * { box-sizing: border-box; }

    html { scroll-padding-top: 84px; }

    body {
      margin: 0;
      background: var(--cream);
      color: var(--text);
      font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", "YuGothic", Meiryo, sans-serif;
      line-height: 1.85;
      font-feature-settings: "palt";
      -webkit-font-smoothing: antialiased;
    }

    a { color: inherit; }
    img { max-width: 100%; }

    .wrap { width: min(1160px, calc(100% - 40px)); margin: 0 auto; }
    .wrap.narrow { width: min(800px, calc(100% - 40px)); }
    .mark { background: linear-gradient(transparent 62%, var(--sun) 62%, var(--sun) 92%, transparent 92%); }

    .pill,
    .chip {
      display: inline-flex;
      align-items: center;
      font-weight: 800;
      line-height: 1.4;
    }

    .pill { padding: 6px 16px; border-radius: 999px; background: var(--coral); color: #fff; font-size: 14px; }
    .chip { align-self: flex-start; padding: 2px 10px; border-radius: 6px; background: var(--soft); color: var(--teal-dark); font-size: 12px; }

    /* Header */
    .site-header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(255, 248, 238, 0.88);
      backdrop-filter: saturate(160%) blur(12px);
      -webkit-backdrop-filter: saturate(160%) blur(12px);
      border-bottom: 1px solid rgba(236, 223, 203, 0.7);
    }

    .site-header .wrap { display: flex; align-items: center; justify-content: space-between; gap: 20px; min-height: 68px; }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--teal-dark);
      font-size: 20px;
      font-weight: 900;
      text-decoration: none;
    }

    .brand img { width: 36px; height: 36px; border-radius: 10px; }

    .site-nav { display: flex; align-items: center; gap: 4px; }
    .site-nav a { padding: 8px 12px; border-radius: 999px; font-size: 14px; font-weight: 700; text-decoration: none; }
    .site-nav a:hover { background: var(--cream-2); }
    .site-nav a[aria-current] { color: var(--primary); }
    .site-nav .cta { margin-left: 8px; padding: 9px 18px; background: var(--primary); color: #fff; }
    .site-nav .cta:hover { background: var(--teal-dark); }

    .crumbs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 18px; color: var(--muted); font-size: 13px; font-weight: 700; }
    .crumbs a { text-decoration: none; }
    .crumbs a:hover { color: var(--primary); }

    /* Store buttons and app CTA */
    .stores { display: flex; flex-wrap: wrap; gap: 10px; }

    .store {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-height: 52px;
      padding: 0 18px;
      border-radius: 14px;
      background: #fff;
      color: var(--ink);
      text-decoration: none;
      line-height: 1.2;
    }

    .store small { display: block; font-size: 10px; opacity: 0.7; }
    .store b { display: block; font-size: 15px; }
    .store svg { flex-shrink: 0; }

    .app-cta {
      display: grid;
      grid-template-columns: auto 1fr auto;
      align-items: center;
      gap: 22px;
      margin: 48px 0 0;
      padding: 32px;
      border-radius: 28px;
      background: var(--primary);
      color: #fff;
    }

    .app-cta img { width: 64px; height: 64px; border-radius: 16px; box-shadow: 0 10px 24px rgba(0, 0, 0, 0.18); }
    .app-cta p { margin: 0; color: rgba(255, 255, 255, 0.82); font-size: 14px; line-height: 1.6; }
    .app-cta .app-cta-title { margin-bottom: 4px; color: #fff; font-size: 20px; font-weight: 900; }

    /* Guides index */
    .guides-hero { position: relative; overflow: hidden; padding: 56px 0 64px; }

    .guides-hero::before {
      content: "";
      position: absolute;
      right: -140px;
      top: -160px;
      width: 560px;
      height: 560px;
      border-radius: 50%;
      background: var(--cream-2);
      z-index: -1;
    }

    .guides-hero .wrap { display: grid; grid-template-columns: minmax(0, 1fr) 160px; gap: 40px; align-items: center; }

    .guides-hero img { width: 132px; height: 132px; border-radius: 30px; box-shadow: 0 20px 44px rgba(29, 43, 40, 0.16); transform: rotate(6deg); }

    h1 { margin: 0; font-weight: 900; letter-spacing: -0.01em; }

    .guides-hero h1 { margin: 20px 0 18px; font-size: clamp(32px, 5vw, 56px); line-height: 1.25; }
    .guides-hero p { max-width: 720px; margin: 0; color: var(--muted); font-size: 16px; }

    .guide-section { padding: 28px 0 24px; }

    .section-head { margin-bottom: 22px; }
    .section-head .en { display: block; color: var(--primary); font-size: 12px; font-weight: 900; letter-spacing: 0.24em; }
    .section-head h2 { margin: 2px 0 0; font-size: clamp(24px, 3vw, 32px); font-weight: 900; line-height: 1.35; }

    .guide-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }

    .guide-card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 24px;
      border-radius: 22px;
      background: var(--panel);
      border: 1px solid var(--line);
      text-decoration: none;
      transition: transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease;
    }

    .guide-card:hover { transform: translateY(-3px); border-color: var(--primary); box-shadow: 0 16px 36px rgba(29, 43, 40, 0.09); }
    .guide-card h3 { margin: 0; font-size: 17px; font-weight: 800; line-height: 1.5; }
    .guide-card p { margin: 0; color: var(--muted); font-size: 14px; line-height: 1.7; }
    .guide-card .more { margin-top: auto; padding-top: 6px; color: var(--primary); font-size: 13px; font-weight: 800; }
    .guide-card.featured { border: 2px solid var(--primary); box-shadow: 0 10px 0 var(--soft); }
    .guide-card.featured h3 { font-size: 19px; }

    /* Article */
    .article-hero { padding: 48px 0 40px; }
    .article-hero .chip { margin-bottom: 14px; }
    .article-hero h1 { font-size: clamp(28px, 4.2vw, 42px); line-height: 1.35; }
    .article-summary { margin: 18px 0 0; color: var(--muted); font-size: 16px; }

    .article-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin-top: 20px; color: var(--muted); font-size: 13px; font-weight: 700; }
    .article-meta img { width: 28px; height: 28px; border-radius: 8px; }

    .article { padding: 44px 48px; border-radius: 32px; background: var(--panel); }

    .article-content { color: var(--body); font-size: 16.5px; }
    .article-content > :first-child { margin-top: 0; }
    .article-content p { margin: 0 0 1.2em; }

    .article-content h2 {
      position: relative;
      margin: 2.4em 0 0.9em;
      padding: 0 0 0 18px;
      color: var(--ink);
      font-size: 24px;
      font-weight: 900;
      line-height: 1.4;
    }

    .article-content h2::before {
      content: "";
      position: absolute;
      left: 0;
      top: 0.15em;
      bottom: 0.15em;
      width: 6px;
      border-radius: 3px;
      background: var(--primary);
    }

    .article-content h3 { margin: 1.8em 0 0.6em; color: var(--ink); font-size: 18.5px; font-weight: 800; line-height: 1.5; }

    .article-content ul,
    .article-content ol { margin: 0 0 1.4em; padding: 18px 22px 18px 44px; border-radius: 18px; background: var(--cream); }
    .article-content li { margin: 0.3em 0; }
    .article-content ul li::marker { color: var(--primary); }
    .article-content ol li::marker { color: var(--primary); font-weight: 900; }

    .article-content a { color: var(--teal-dark); font-weight: 700; text-decoration-thickness: 2px; text-underline-offset: 3px; }

    .article-nav { display: flex; flex-wrap: wrap; gap: 12px; margin: 28px 0 0; }

    .article-nav a {
      padding: 12px 22px;
      border-radius: 999px;
      border: 2px solid var(--ink);
      background: #fff;
      font-size: 14px;
      font-weight: 800;
      text-decoration: none;
    }

    .article-nav a:hover { background: var(--ink); color: #fff; }

    main { padding-bottom: 88px; }

    /* Footer */
    .site-footer { padding: 56px 0 36px; background: var(--ink); color: rgba(255, 255, 255, 0.7); font-size: 14px; }
    .footer-grid { display: grid; grid-template-columns: 1.5fr repeat(3, minmax(0, 1fr)); gap: 36px; }
    .site-footer .brand { margin-bottom: 12px; color: #fff; }
    .site-footer p { margin: 0; }
    .site-footer strong { display: block; margin-bottom: 10px; color: #fff; font-size: 13px; letter-spacing: 0.08em; }
    .site-footer a:not(.brand) { display: block; margin-bottom: 6px; text-decoration: none; }
    .site-footer a:hover { color: #fff; }
    .site-footer .copy { margin-top: 40px; padding-top: 22px; border-top: 1px solid rgba(255, 255, 255, 0.12); font-size: 12px; }

    @media (max-width: 960px) {
      .site-nav a:not(.cta):not([aria-current]) { display: none; }
      .guide-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .app-cta { grid-template-columns: auto 1fr; }
      .app-cta .stores { grid-column: 1 / -1; }
      .footer-grid { grid-template-columns: 1fr 1fr; }
      .footer-grid > div:first-child { grid-column: 1 / -1; }
    }

    @media (max-width: 640px) {
      .wrap, .wrap.narrow { width: calc(100% - 28px); }
      .guides-hero { padding: 36px 0 40px; }
      .guides-hero .wrap { grid-template-columns: 1fr; }
      .guides-hero img { display: none; }
      .guide-grid { grid-template-columns: 1fr; }
      .article-hero { padding: 32px 0 28px; }
      .article { margin: 0 -14px; padding: 30px 20px; border-radius: 24px; }
      .article-content { font-size: 16px; }
      .article-content h2 { font-size: 21px; }
      .article-content ul,
      .article-content ol { padding: 14px 16px 14px 36px; }
      .app-cta { grid-template-columns: 1fr; padding: 28px 22px; text-align: center; justify-items: center; }
      .app-cta .stores { justify-content: center; }
    }

    @media (prefers-reduced-motion: reduce) {
      .guide-card { transition: none; }
    }
  </style>
</head>
<body class="${escapeHtml(bodyClass)}">
  <header class="site-header">
    <div class="wrap">
      <a class="brand" href="/">
        <img src="/icon.png" alt="" width="36" height="36">
        <span>カイログ</span>
      </a>
      <nav class="site-nav" aria-label="サイトナビゲーション">
        <a href="/#features">できること</a>
        <a href="/#plans">無料とPro</a>
        <a href="/guides/" aria-current="${bodyClass === 'guides-page' ? 'page' : 'true'}">ガイド</a>
        <a href="/#faq">よくある質問</a>
        <a class="cta" href="/#download">ダウンロード</a>
      </nav>
    </div>
  </header>
${String(main).trim()}
  <footer class="site-footer">
    <div class="wrap">
      <div class="footer-grid">
        <div>
          <a class="brand" href="/"><img src="/icon.png" alt="" width="36" height="36"><span>カイログ</span></a>
          <p>値札・レシートの写真から、商品の価格を確認・修正して保存する価格記録アプリ。</p>
        </div>
        <div>
          <strong>サイト</strong>
          <a href="/">ホーム</a>
          <a href="/#features">できること</a>
          <a href="/#plans">無料とPro</a>
        </div>
        <div>
          <strong>ガイド</strong>
          <a href="/guides/">ガイド一覧</a>
          <a href="/guides/ja/first-price-record-guide.html">初めての記録</a>
          <a href="/guides/ja/unit-price-comparison.html">100gあたり価格</a>
        </div>
        <div>
          <strong>サポート</strong>
          <a href="mailto:hangyodev@gmail.com">お問い合わせ</a>
          <a href="/privacy.html">プライバシーポリシー</a>
          <a href="/terms.html">利用規約</a>
          <a href="/account-deletion.html">アカウント削除</a>
        </div>
      </div>
      <p class="copy">&copy; 2026 hangyodev. All rights reserved.</p>
    </div>
  </footer>
</body>
</html>
`;
}

function renderMarkdown(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let paragraph = [];
  let listType = null;
  let skipFirstTitle = true;

  function flushParagraph() {
    if (paragraph.length > 0) {
      html.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
      paragraph = [];
    }
  }

  function closeList() {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      closeList();
      if (skipFirstTitle && heading[1] === '#') {
        skipFirstTitle = false;
        continue;
      }
      skipFirstTitle = false;
      const level = Math.min(heading[1].length, 3);
      html.push(`<h${level}>${escapeHtml(heading[2])}</h${level}>`);
      continue;
    }

    skipFirstTitle = false;

    const unordered = /^[-*]\s+(.+)$/.exec(trimmed);
    if (unordered) {
      flushParagraph();
      if (listType !== 'ul') {
        closeList();
        html.push('<ul>');
        listType = 'ul';
      }
      html.push(`<li>${renderInline(unordered[1])}</li>`);
      continue;
    }

    const ordered = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (ordered) {
      flushParagraph();
      if (listType !== 'ol') {
        closeList();
        html.push('<ol>');
        listType = 'ol';
      }
      html.push(`<li>${renderInline(ordered[1])}</li>`);
      continue;
    }

    closeList();
    paragraph.push(trimmed);
  }

  flushParagraph();
  closeList();
  return html.join('\n');
}

function renderInline(value) {
  // Only local guide links are supported; escape source HTML before adding anchors.
  return escapeHtml(value).replace(
    /\[([^\]]+)\]\((\/guides\/(?:ja\/[a-z0-9-]+\.html)?)\)/g,
    '<a href="$2">$1</a>',
  );
}

function markdownToPlainText(markdown) {
  return String(markdown || '')
    .replace(/^---[\s\S]*?---/m, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugify(value) {
  return String(value || 'guide')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function truncateSentence(value, maxLength) {
  const text = String(value || '').trim();
  if (text.length <= maxLength) return text;
  const clipped = text.slice(0, maxLength + 1);
  const boundary = Math.max(
    clipped.lastIndexOf('。'),
    clipped.lastIndexOf('！'),
    clipped.lastIndexOf('？'),
    clipped.lastIndexOf('.'),
  );
  if (boundary > 40) return clipped.slice(0, boundary + 1);
  return `${text.slice(0, maxLength - 1).trim()}…`;
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function manifestKey(entry, index = 0) {
  return entry.id ? `id:${entry.id}` : `source:${entry.sourcePath || index}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(value) {
  return escapeHtml(value);
}

function escapeScriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
