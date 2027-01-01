import { describe, expect, it } from "vitest";
import { cloudflarePagesRedirects, pagesHeaders } from "./hosting";

describe("static-host response headers", () => {
  it("restricts browser connections to the configured API and Auth origins", () => {
    const headers = pagesHeaders({
      apiUrl: "https://api.example.test",
      supabaseUrl: "https://auth.example.test",
    });
    expect(headers).toContain("connect-src 'self' https://api.example.test https://auth.example.test https://cloudflareinsights.com;");
    expect(headers).not.toMatch(/connect-src 'self' https:(?:\s|;)/);
    expect(headers).toContain("script-src 'self' https://static.cloudflareinsights.com;");
    expect(headers).toContain("https://cloudflareinsights.com;");
    expect(headers).not.toContain("https://*.cloudflareinsights.com");
    expect(headers).not.toContain("localhost");
    expect(headers).toContain("Cache-Control: no-store");
    expect(headers).toContain("Strict-Transport-Security: max-age=31536000");
    expect(headers).toContain("X-Robots-Tag: noindex, nofollow, noarchive");
    expect(headers).toContain("style-src-attr 'unsafe-inline'");
    expect(headers).toContain("img-src 'self' data: https://auth.example.test;");
    expect(pagesHeaders({ apiUrl: "https://api.example.test/functions/v1/api", supabaseUrl: "https://auth.example.test" }))
      .toContain("connect-src 'self' https://api.example.test https://auth.example.test https://cloudflareinsights.com;");
  });
});

describe("Cloudflare Pages redirects", () => {
  it("uses canonical extensionless 200 rewrites ordered ahead of placeholder rules", () => {
    const redirects = cloudflarePagesRedirects();
    const lines = redirects.trim().split("\n").map(line => line.trim().split(/\s+/));
    expect(redirects).not.toContain("!");
    expect(redirects).not.toMatch(/^\/\*\s/m);
    expect(lines).toEqual([
      ["/account/callback", "/account", "200"],
      ["/privacy", "/learner-privacy", "200"],
      ["/privacy/", "/learner-privacy", "200"],
      ["/privacy.html", "/review-privacy", "200"],
      ["/about.html", "/review-about", "200"],
      ["/about", "/review-about", "200"],
      ["/delete-account/", "/delete-account", "200"],
      ["/p/:token", "/p", "200"],
    ]);
    for (const [, target, status] of lines) {
      expect(status).toBe("200");
      expect(target).not.toMatch(/\.html$/);
    }
    const firstDynamic = lines.findIndex(([source]) => source.includes(":") || source.includes("*"));
    expect(firstDynamic).toBe(lines.length - 1);
  });
});
