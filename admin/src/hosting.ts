import type { readConfig } from "./config.ts";

export function pagesHeaders(config: Pick<ReturnType<typeof readConfig>, "apiUrl" | "supabaseUrl">): string {
  const connectSrc = ["'self'", new URL(config.apiUrl).origin, config.supabaseUrl].join(" ");
  return `/*
  Cache-Control: no-store
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  X-Robots-Tag: noindex, nofollow, noarchive
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: ${config.supabaseUrl}; connect-src ${connectSrc} https://cloudflareinsights.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
`;
}

// Cloudflare Pages automatically serves extensionless paths from flat .html
// files (e.g. /account -> account.html) and falls back unknown paths to
// /index.html (when no 404.html exists). Rewrite (200) targets must use
// canonical extensionless paths rather than .html or /index.html; otherwise
// Cloudflare's asset normalizer issues a 308 redirect that drops /p/:token
// segments and redirects /account/callback away from its expected pathname.
// Static rules stay above placeholder rules (/p/:token) for optimal matching.
export function cloudflarePagesRedirects(): string {
  return `/account/callback  /account          200
/privacy           /learner-privacy  200
/privacy/          /learner-privacy  200
/privacy.html      /review-privacy   200
/about.html        /review-about     200
/about             /review-about     200
/delete-account/   /delete-account   200
/p/:token          /p                200
`;
}
