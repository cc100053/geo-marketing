# カイログ GEOFlow Content Workflow

This workflow is app-specific for カイログ and overrides the shared default
multi-language rule. カイログ currently targets Japan only, so publish Japanese
content only unless the product strategy changes.

## Source Of Truth

- App facts: `/Users/fatboy/kurabe/README.md`, `memory-bank/*.md`, and current
  store listing metadata.
- Current content: `docs/articles/` Markdown, selected by manifest `sourcePath`.
- Product fact entrypoint: `/Users/fatboy/kurabe/seo/GEO/knowledge/product.md` (local only).
- Legacy optional CMS: `deployments/GEOFlow`; Docker is needed only for entries with an `id`.
- Publishing manifest: `scripts/geoflow_guides_manifest.json`.
- Static output: `html/guides/`. Do not hand-edit generated guide pages.

## Content Rule

```text
1 topic = 1 Japanese page = 1 reviewed guide URL
```

Default language:

- `ja`

## Per-Article Workflow

1. Define one search intent.
2. Choose one primary Japanese keyword.
3. Confirm the article uses only live カイログ features.
4. Draft in Japanese.
5. Review for unsupported claims.
6. Update the Markdown source and its explicit `updated` editorial date.
7. Confirm its `sourcePath` in `scripts/geoflow_guides_manifest.json`.
   Bind independent source review to the final draft SHA-256; obtain human approval before publishing.
8. Export static pages.
9. Deploy after checking generated HTML and sitemap.

## Required Article Metadata

For every article, capture:

- Group id, for example `price-recording-app`.
- Language: `ja`.
- Primary keyword.
- Slug.
- Meta description.
- Search intent.
- Claims to avoid.
- Related internal links.

## Preferred Structure

```markdown
# Title

導入: 買い物中の悩みを短く説明し、検索意図に答える。

## 要点

## なぜ価格を記録すると便利なのか

## 比較するときに見るポイント

## カイログでできること

## 注意したいこと

## よくある質問

## まとめ
```

## Review Checklist

- `カイログ` の説明が store listing と矛盾していない。
- `価格記録`, `買い物リスト`, `底値`, `価格タグ読み取り` などの語彙が自然に入っている。
- Pro 機能と無料機能を混同していない。
- 近くの価格情報の範囲や可用性を断定していない。
- AI 読み取り精度を保証していない。
- `バーコード価格比較` と書いていない。カイログの実装は価格タグ/OCR中心。
- FAQ は短く、AI answer engines が引用しやすい。

## Export

From `projects/kairogu`:

```sh
node scripts/export_geoflow_guides.mjs
```

Expected generated files:

- `html/guides/index.html`
- `html/guides/ja/index.html`
- `html/guides/ja/<slug>.html`
- `html/sitemap.xml`
- `html/robots.txt`

## Consolidating Existing Guides

Keep distinct support questions separate. Before retiring an article, move its useful
answers into the matching current guide and review the available per-URL evidence.
Missing traffic or link-report rows do not prove zero demand or backlinks.

For an approved local consolidation, remove the retired Markdown source and manifest
entry, update every internal link (including the homepage), and add an exact permanent
redirect in `vercel.json` directly to an active article. The exporter validates these
article redirects and removes their old generated HTML, including stale output from a
previous export. It rebuilds both guide lists and sitemaps from the active manifest.
Do not replace a server redirect with only sitemap removal or a redirect HTML page.

Run the exporter and tests, inspect desktop/mobile output, and bind independent review
to the final source hashes. Local preparation and commits do not authorize publication:
obtain human approval of the final articles and redirect table before push/deploy.
After approval, verify the deployed HTTP status and destination for every retired URL.

## Verify

```sh
node --check scripts/export_geoflow_guides.mjs
node --test scripts/export_geoflow_guides.test.mjs
git diff --check
rg -n "canonical|application/ld\\+json" html/guides/ja/<slug>.html
rg -n "guides/ja/" html/sitemap.xml
```

Run Flutter checks from the app repo when app facts or app-linked pages changed:

```sh
cd /Users/fatboy/kurabe
flutter analyze
flutter test
```

## Deploy

Live hosting is Vercel. `vercel.json` sets `buildCommand: null` — Vercel serves
the committed `html/` folder directly. The export is run locally and its output committed before deployment. Current
sourcePath entries do not require Docker/GEOFlow.

`html/` is the only deployable static-site source for カイログ in this workspace.
The old `web-landing/` migration copy has been removed. Do not recreate it, sync
generated output into it, or deploy from a second static-site folder.

Deployment is Git-triggered, not direct CLI-triggered:

- GitHub repo: `cc100053/geo-marketing`
- Vercel production project: `kurabe`
- Vercel root directory: `projects/kairogu`
- Custom domain: `www.kairogu.men`

Do not run `vercel deploy --prod` for routine publishing. From inside
`projects/kairogu`, Vercel can append the configured root directory again and
look for `projects/kairogu/projects/kairogu`. From the repo root, the CLI can
attach to the incidental `geo-marketing` Vercel project. Commit and push instead.

```sh
node scripts/export_geoflow_guides.mjs
git diff --check
git add docs/articles/ scripts/geoflow_guides_manifest.json html/
git commit -m "update Kairogu guides"
git push
```

In Codex automation, do not try the sandboxed `git push` first. Run routine
Kairogu publishing pushes directly with `sandbox_permissions: require_escalated`
and use a `git push` prefix rule when available. The default sandbox frequently
fails DNS resolution for GitHub; the required fix is to get the existing commit
to GitHub so Vercel can deploy the `kurabe` project. Do not use direct `vercel
deploy --prod` as a workaround.

After the escalated push:

```sh
git status --short --branch
curl -I https://www.kairogu.men/guides/
curl -I https://www.kairogu.men/sitemap.xml
curl -I https://www.kairogu.men/guides/ja/<new-slug>.html
```

If the new article still returns 404 immediately after a successful push, wait
for the Vercel Git deployment to finish and rerun the live checks.

After deployment:

```sh
curl -I https://www.kairogu.men/guides/
curl -I https://www.kairogu.men/sitemap.xml
curl -I https://www.kairogu.men/guides/ja/price-recording-app.html
```

## IndexNow (Bing / ChatGPT search)

`html/11045be981670a2d43635213f4e41bc4.txt` is the IndexNow key file; keep it
deployed and keep its content equal to its name. Once the deployment above is
live, tell IndexNow engines (Bing, which ChatGPT search uses, plus Yandex,
Naver, Seznam) what changed:

```sh
node scripts/indexnow_ping.mjs --dry-run                                   # check the payload
node scripts/indexnow_ping.mjs https://www.kairogu.men/guides/ja/<slug>.html  # changed pages only
node scripts/indexnow_ping.mjs                                             # every sitemap URL
```

HTTP 200 or 202 means accepted, not crawled or indexed. Submit only URLs that
actually changed; resubmitting unchanged pages has no benefit. Run it from a
machine that can reach `api.indexnow.org`.

`robots.txt` names the AI search and retrieval crawlers (`OAI-SearchBot`,
`ChatGPT-User`, `Claude-SearchBot`, `Claude-User`, `PerplexityBot`,
`Perplexity-User`) with `Allow: /`, and every group carries
`Content-Signal: search=yes, ai-input=yes, ai-train=yes` (contentsignals.org).
Keep `ai-input=yes`: `no` asks AI answers not to quote or cite the site. Edit
the list and `contentSignal` in the export script, not the generated file.

## Markdown for agents

Requests with `Accept: text/markdown` get a Markdown copy of the page; browsers
still get HTML. `middleware.js` (Vercel Routing Middleware) rewrites the request
to `html/md/<page>.md` using the table in `markdown_routes.mjs`. The export
script regenerates both; after editing a hand-written page (`index.html`,
`privacy.html`, `terms.html`, `account-deletion.html`) run
`node scripts/build_markdown.mjs`. The test fails while any copy is stale.
`/md/` is disallowed in robots.txt so the raw copies aren't crawled as
duplicates. Check after a deploy:

```sh
curl -sI -H 'Accept: text/markdown' https://www.kairogu.men/ | grep -i content-type
curl -sI https://www.kairogu.men/ | grep -i content-type
```
