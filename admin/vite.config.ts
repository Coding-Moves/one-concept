import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { readConfig } from "./src/config.ts";
import { cloudflarePagesRedirects, pagesHeaders } from "./src/hosting.ts";
export default defineConfig(({ command, mode }) => {
  // Fail before emitting a bundle if a privileged key or unsafe origin is supplied.
  // Browser-side validation alone would still leak that key into static assets.
  const config = command === "build"
    ? readConfig({ ...loadEnv(mode, process.cwd(), ""), ...process.env })
    : undefined;
  const isCloudflareTarget = process.env.DEPLOY_TARGET === "cloudflare";
  return {
    plugins: [
      react(),
      {
        name: "public-account-dev-route",
        configureServer(server) {
          server.middlewares.use((request, _response, next) => {
            if (request.url?.match(/^\/account(?:\/callback)?(?:\?|$)/)) {
              request.url = "/account.html";
            }
            next();
          });
        },
      },
      {
        name: "static-host-security-headers",
        closeBundle() {
          if (config) {
            writeFileSync(resolve("dist/_headers"), pagesHeaders(config));
            // Public browser pages use the same validated, publishable-only
            // configuration as the private reviewer bundle.
            writeFileSync(resolve("dist/public-config.js"),
              `window.ONE_CONCEPT_PUBLIC_CONFIG=Object.freeze(${JSON.stringify({
                apiUrl: config.apiUrl,
                supabaseUrl: config.supabaseUrl,
                key: config.key,
              })});\n`);
            if (isCloudflareTarget) {
              // Flatten directory-index pages and relocate colliding .html files
              // into flat dist/*.html assets so Cloudflare Pages serves exact
              // 200 responses without 308 trailing-slash or .html redirects.
              for (const [source, destination] of [
                ["dist/privacy.html", "dist/review-privacy.html"],
                ["dist/about.html", "dist/review-about.html"],
                ["dist/privacy/index.html", "dist/learner-privacy.html"],
                ["dist/delete-account/index.html", "dist/delete-account.html"],
                ["dist/confirmed/index.html", "dist/confirmed.html"],
                ["dist/reset-password/index.html", "dist/reset-password.html"],
                ["dist/p/index.html", "dist/p.html"],
              ]) {
                const srcPath = resolve(source);
                if (existsSync(srcPath)) {
                  renameSync(srcPath, resolve(destination));
                }
              }
              for (const emptyDir of [
                "dist/privacy",
                "dist/delete-account",
                "dist/confirmed",
                "dist/reset-password",
                "dist/p",
              ]) {
                const dirPath = resolve(emptyDir);
                if (existsSync(dirPath)) {
                  rmdirSync(dirPath);
                }
              }
              writeFileSync(resolve("dist/_redirects"), cloudflarePagesRedirects());
            }
          }
        },
      },
    ],
    build: {
      sourcemap: false,
      rollupOptions: { input: { review: resolve("index.html"), account: resolve("account.html") } },
    },
  };
});
