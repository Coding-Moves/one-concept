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
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: ${config.supabaseUrl}; connect-src ${connectSrc}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
`;
}

// Cloudflare Pages automatically serves /account -> account.html, directory
// indexes (/confirmed, /reset-password, /privacy), and SPA fallback -> /index.html
// (when no 404.html exists). It strips .html extensions on physical files, so
// privacy.html and about.html are relocated under review-privacy/ and
// review-about/ during Cloudflare builds and rewritten here with 200 to prevent
// /privacy.html from redirecting onto the learner /privacy policy.
export function cloudflarePagesRedirects(): string {
  return `/account/callback  /account.html              200
/p/:token          /p/index.html              200
/privacy.html      /review-privacy/index.html 200
/about.html        /review-about/index.html   200
/about             /review-about/index.html   200
`;
}
