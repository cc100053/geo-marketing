#!/usr/bin/env node
// Writes a Markdown copy of every served HTML page to html/md/ and the route
// table that middleware.mjs uses to answer `Accept: text/markdown` requests.
// The export script runs this after it writes the guides; run it by hand after
// editing a hand-written page such as index.html or privacy.html:
//
//   node scripts/build_markdown.mjs

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const siteUrl = 'https://www.kairogu.men';

// Served HTML paths that only exist as redirects in vercel.json.
const skippedPages = new Set(['guides/ja/index.html']);

const blockTags = new Set([
  'article', 'aside', 'details', 'div', 'fieldset', 'figure', 'footer', 'header',
  'main', 'p', 'section', 'table', 'tr',
]);
// Content of these is never useful to an agent reading the page.
const droppedTags = new Set([
  'script', 'style', 'svg', 'noscript', 'nav', 'form', 'input', 'label', 'output',
  'legend', 'button', 'select', 'textarea', 'template', 'iframe',
]);
// Interactive widget parts that are empty without JavaScript.
const droppedClasses = /\b(unit-calc-out|unit-calc-result)\b/;
const voidTags = new Set(['br', 'img', 'input', 'meta', 'link', 'hr', 'source', 'wbr']);

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, name) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return entities[name.toLowerCase()] ?? match;
  });
}

function attr(tag, name) {
  const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return match ? decodeEntities(match[2] ?? match[3]) : null;
}

function absolute(href, pageUrl) {
  try {
    return new URL(href, pageUrl).href;
  } catch {
    return href;
  }
}

// Converts the page's <main> to Markdown. The site's HTML is our own and simple,
// so a small tag walker is enough; unknown inline tags keep only their text.
export function htmlToMarkdown(html, pageUrl) {
  const main = /<main\b[\s\S]*<\/main>/i.exec(html)?.[0] ?? html;
  const tokens = main.match(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g) || [];
  let out = '';
  const lists = [];
  const links = [];
  let skipDepth = 0;
  let skipTag = null;
  let pre = 0;

  const breakBlock = () => { out = out.replace(/[ \t]+$/, ''); if (!out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n'; };

  for (const token of tokens) {
    if (token.startsWith('<!--')) continue;
    if (token[0] !== '<') {
      if (skipDepth) continue;
      const text = decodeEntities(token);
      out += pre ? text : text.replace(/\s+/g, ' ');
      continue;
    }
    const closing = token[1] === '/';
    const name = /^<\/?([a-zA-Z0-9]+)/.exec(token)[1].toLowerCase();

    if (skipDepth) {
      if (name === skipTag && !voidTags.has(name)) skipDepth += closing ? -1 : (token.endsWith('/>') ? 0 : 1);
      continue;
    }
    if (!closing && (droppedTags.has(name) || attr(token, 'aria-hidden') === 'true' || droppedClasses.test(attr(token, 'class') || ''))) {
      if (!voidTags.has(name) && !token.endsWith('/>')) { skipDepth = 1; skipTag = name; }
      continue;
    }

    if (/^h[1-6]$/.test(name)) {
      breakBlock();
      if (!closing) out += `${'#'.repeat(Number(name[1]))} `;
    } else if (name === 'br') {
      out += pre ? '\n' : ' ';
    } else if (name === 'ul' || name === 'ol') {
      if (closing) lists.pop(); else lists.push({ ordered: name === 'ol', n: 0 });
      breakBlock();
    } else if (name === 'li') {
      if (closing) { out = out.replace(/[ \t]+$/, ''); out += '\n'; continue; }
      const list = lists.at(-1) || { ordered: false, n: 0 };
      list.n += 1;
      out = out.replace(/[ \t]+$/, '');
      if (!out.endsWith('\n')) out += '\n';
      out += `${'  '.repeat(Math.max(0, lists.length - 1))}${list.ordered ? `${list.n}.` : '-'} `;
    } else if (name === 'strong' || name === 'b') {
      out += '**';
    } else if (name === 'em' || name === 'i') {
      out += '*';
    } else if (name === 'summary') {
      if (closing) { out += '**'; breakBlock(); } else { breakBlock(); out += '**'; }
    } else if (name === 'a') {
      if (!closing) {
        links.push(attr(token, 'href'));
        out += '[';
      } else {
        const href = links.pop();
        if (href && !href.startsWith('#')) out += `](${absolute(href, pageUrl)})`;
        else out += ']';
      }
    } else if (name === 'img') {
      const alt = attr(token, 'alt');
      if (alt) out += `![${alt}](${absolute(attr(token, 'src') || '', pageUrl)})`;
    } else if (name === 'pre') {
      // The legal pages keep their plain-text layout in <pre>; keep the line
      // breaks but not a code fence, since it is prose.
      breakBlock();
      pre += closing ? -1 : 1;
    } else if (name === 'td' || name === 'th') {
      if (!closing) out += ' ';
    } else if (blockTags.has(name)) {
      breakBlock();
    }
  }

  return out
    .replace(/\*\*\s*\*\*/g, '')
    .replace(/\[\s*\]\([^)]*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/\[ +/g, '[')
    .replace(/ +(\*\*)?\]/g, '$1]')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+(?![-\d])/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

export function pageMarkdown(html, fallbackUrl) {
  const canonical = attr(/<link\b[^>]*rel="canonical"[^>]*>/i.exec(html)?.[0] || '', 'href') || fallbackUrl;
  const title = decodeEntities(/<title>([^<]*)<\/title>/i.exec(html)?.[1] || '').trim();
  const description = attr(/<meta\b[^>]*name="description"[^>]*>/i.exec(html)?.[0] || '', 'content') || '';
  const yaml = (value) => JSON.stringify(value);
  return `---\ntitle: ${yaml(title)}\ndescription: ${yaml(description)}\nurl: ${yaml(canonical)}\n---\n\n${htmlToMarkdown(html, canonical)}`;
}

// Maps a served HTML file to the request paths that return it, including the
// extensionless rewrites in vercel.json.
export function requestPaths(file, rewrites = []) {
  const url = `/${file}`;
  const paths = [url];
  if (file === 'index.html') paths.push('/');
  else if (file.endsWith('/index.html')) paths.push(url.slice(0, -'index.html'.length), url.slice(0, -'/index.html'.length));
  for (const rule of rewrites) if (rule.destination === url && !rule.has) paths.push(rule.source);
  return paths;
}

export function buildMarkdown(projectRoot) {
  const htmlRoot = path.join(projectRoot, 'html');
  const mdRoot = path.join(htmlRoot, 'md');
  const config = JSON.parse(readFileSync(path.join(projectRoot, 'vercel.json'), 'utf8'));
  rmSync(mdRoot, { recursive: true, force: true });
  const routes = {};
  const files = readdirSync(htmlRoot, { recursive: true })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => file.endsWith('.html') && !file.startsWith('md/') && !skippedPages.has(file))
    .sort();
  for (const file of files) {
    const html = readFileSync(path.join(htmlRoot, file), 'utf8');
    const mdFile = `md/${file.replace(/\.html$/, '.md')}`;
    mkdirSync(path.dirname(path.join(htmlRoot, mdFile)), { recursive: true });
    writeFileSync(path.join(htmlRoot, mdFile), pageMarkdown(html, `${siteUrl}/${file}`));
    for (const requestPath of requestPaths(file, config.rewrites)) routes[requestPath] = `/${mdFile}`;
  }
  const sorted = Object.fromEntries(Object.entries(routes).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(
    path.join(projectRoot, 'markdown_routes.mjs'),
    `// Generated by scripts/build_markdown.mjs. Do not edit.\nexport const markdownRoutes = ${JSON.stringify(sorted, null, 2)};\n`,
  );
  return { files: files.length, routes: Object.keys(sorted).length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = buildMarkdown(projectRoot);
  console.log(`Wrote ${result.files} Markdown pages and ${result.routes} routes.`);
}
