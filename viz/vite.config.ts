import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Social previews need absolute URLs. Set SITE_URL (e.g. `SITE_URL=https://example.org npm run build`, or in
 * .env.local) and every %SITE_URL% in index.html becomes that origin. Without it, image URLs stay
 * root-relative and the canonical/og:url tags (marked data-site-url) are dropped rather than left wrong.
 */
function siteUrl(url: string): Plugin {
  const base = url.replace(/\/+$/, '');
  return {
    name: 'site-url',
    transformIndexHtml(html) {
      let out = html.replaceAll('%SITE_URL%', base);
      out = base
        ? out.replaceAll(' data-site-url', '')
        : out.replace(/^.*data-site-url.*\n/gm, '');
      return out;
    },
  };
}

// The app is static: Vite serves src/ in development and bundles it into dist/ for `npm run build`.
// public/data.json comes from `npm run data` (viz/prepare.py); public images from `npm run images`.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, new URL('.', import.meta.url).pathname, '');
  return {
    plugins: [siteUrl(env.SITE_URL ?? '')],
    server: { host: '127.0.0.1', port: 5173 },
    preview: { host: '127.0.0.1', port: 4173 },
    build: { target: 'es2023' },
    test: { include: ['src/**/*.test.ts'] },
  };
});
