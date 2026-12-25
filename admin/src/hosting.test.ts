import { describe, expect, it } from "vitest";
import { cloudflarePagesRedirects, pagesHeaders } from "./hosting";

describe("static-host response headers", () => {
  it("restricts browser connections to the configured API and Auth origins", () => {
    const headers = pagesHeaders({
      apiUrl: "https://api.example.test",
      supabaseUrl: "https://auth.example.test",
    });
    expect(headers).toContain("connect-src 'self' https://api.example.test https://auth.example.test;");
    expect(headers).not.toMatch(/connect-src 'self' https:(?:\s|;)/);
    expect(headers).not.toContain("localhost");
    expect(headers).toContain("Cache-Control: no-store");
    expect(headers).toContain("Strict-Transport-Security: max-age=31536000");
    expect(headers).toContain("X-Robots-Tag: noindex, nofollow, noarchive");
    expect(headers).toContain("style-src-attr 'unsafe-inline'");
    expect(headers).toContain("img-src 'self' data: https://auth.example.test;");
    expect(pagesHeaders({ apiUrl: "https://api.example.test/functions/v1/api", supabaseUrl: "https://auth.example.test" }))
      .toContain("connect-src 'self' https://api.example.test https://auth.example.test;");
  });
});

describe("Cloudflare Pages redirects", () => {
  it("uses valid Cloudflare Pages 200 rewrites without Netlify force flags or SPA loops", () => {
    const redirects = cloudflarePagesRedirects();
    expect(redirects).not.toContain("!");
    expect(redirects).not.toMatch(/^\/\*\s/m);
    expect(redirects).toContain("/account/callback  /account.html              200");
    expect(redirects).toContain("/p/:token          /p/index.html              200");
    expect(redirects).toContain("/privacy.html      /review-privacy/index.html 200");
    expect(redirects).toContain("/about.html        /review-about/index.html   200");
    expect(redirects).toContain("/about             /review-about/index.html   200");
  });
});
