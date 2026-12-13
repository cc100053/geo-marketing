#!/usr/bin/env node
// Tell IndexNow engines (Bing, which feeds ChatGPT search, plus Yandex, Naver,
// Seznam and others) that Kairogu URLs changed. Run it after a push has
// deployed, never before: engines fetch the URLs right away.
//
//   node scripts/indexnow_ping.mjs --dry-run          # print the payload only
//   node scripts/indexnow_ping.mjs                    # every URL in both sitemaps
//   node scripts/indexnow_ping.mjs <url> [<url> ...]  # only these URLs
//
// The key is the hex name of the `html/<key>.txt` file, whose content must be
// the same key. Vercel serves it at https://www.kairogu.men/<key>.txt.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlRoot = path.join(projectRoot, 'html');
const host = 'www.kairogu.men';
const endpoint = 'https://api.indexnow.org/indexnow';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const explicitUrls = argv.filter((arg) => !arg.startsWith('--'));

function findKey() {
  const keys = readdirSync(htmlRoot).filter((file) => /^[0-9a-f]{8,128}\.txt$/.test(file));
  if (keys.length !== 1) throw new Error(`expected exactly one IndexNow key file in html/, found ${keys.length}`);
  const key = keys[0].slice(0, -4);
  const content = readFileSync(path.join(htmlRoot, keys[0]), 'utf8').trim();
  if (content !== key) throw new Error(`html/${keys[0]} must contain exactly its own key`);
  return key;
}

function sitemapUrls() {
  const urls = new Set();
  for (const file of ['sitemap.xml', 'guides/sitemap.xml']) {
    const xml = readFileSync(path.join(htmlRoot, file), 'utf8');
    for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) urls.add(loc.replace(/&amp;/g, '&'));
  }
  return [...urls];
}

const key = findKey();
const urlList = explicitUrls.length ? explicitUrls : sitemapUrls();
for (const url of urlList) {
  if (new URL(url).host !== host) throw new Error(`not a ${host} URL: ${url}`);
}
if (urlList.length === 0) throw new Error('no URLs to submit');

const payload = { host, key, keyLocation: `https://${host}/${key}.txt`, urlList };

if (dryRun) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const response = await fetch(endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(payload),
});
const body = await response.text();
// 200 = accepted, 202 = accepted while the key is still being verified.
console.log(`IndexNow ${response.status} for ${urlList.length} URL(s)${body ? `: ${body}` : ''}`);
if (response.status !== 200 && response.status !== 202) process.exit(1);
