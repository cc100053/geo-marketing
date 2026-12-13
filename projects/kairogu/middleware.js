// Markdown for agents: a request whose Accept header asks for text/markdown
// gets the Markdown copy of the page (html/md/, built by
// scripts/build_markdown.mjs). Browsers and crawlers that ask for HTML are
// passed through untouched.
import { markdownRoutes } from './markdown_routes.mjs';

export const config = {
  // Pages only: skip images, feeds, the IndexNow key and the Markdown files.
  matcher: ['/((?!md/|assets/).*)'],
};

export function wantsMarkdown(accept) {
  if (!accept) return false;
  let markdown = -1;
  let html = -1;
  for (const part of accept.toLowerCase().split(',')) {
    const [type, ...params] = part.trim().split(';');
    const q = Number(params.map((p) => p.trim()).find((p) => p.startsWith('q='))?.slice(2) ?? 1);
    const weight = Number.isFinite(q) ? q : 0;
    if (type.trim() === 'text/markdown') markdown = Math.max(markdown, weight);
    if (type.trim() === 'text/html') html = Math.max(html, weight);
  }
  return markdown > 0 && markdown >= html;
}

export function markdownPath(pathname) {
  return markdownRoutes[pathname] ?? null;
}

export default function middleware(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return undefined;
  if (!wantsMarkdown(request.headers.get('accept'))) return undefined;
  const target = markdownPath(new URL(request.url).pathname);
  if (!target) return undefined;
  // Same response as rewrite() from @vercel/functions, without adding a
  // dependency to this static site.
  return new Response(null, { headers: { 'x-middleware-rewrite': new URL(target, request.url).href } });
}
