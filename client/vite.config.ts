import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function collectPublicAssetUrls(dir: string, rootDir: string, urls: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectPublicAssetUrls(full, rootDir, urls);
    } else if (entry.name !== 'sw.js' && !entry.name.endsWith('.map')) {
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      urls.push(`/${rel}`);
    }
  }
  return urls;
}

/**
 * Generates client/dist/sw.js with a deterministic content-hashed cache version
 * and the exact list of Vite-built static assets (app shell only, never API/WS).
 */
function pwaServiceWorkerPlugin(): Plugin {
  return {
    name: 'krikbuzz-pwa-sw',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const templatePath = path.resolve(__dirname, 'sw.template.js');
      if (!fs.existsSync(distDir) || !fs.existsSync(templatePath)) return;

      const discovered = collectPublicAssetUrls(distDir, distDir).sort();
      const precacheUrls = Array.from(new Set(['/', ...discovered]));

      const hasher = crypto.createHash('sha256');
      for (const relUrl of discovered) {
        const filePath = path.join(distDir, relUrl.slice(1));
        hasher.update(relUrl);
        hasher.update(fs.readFileSync(filePath));
      }
      const cacheVersion = hasher.digest('hex').slice(0, 12);

      const template = fs.readFileSync(templatePath, 'utf8');
      const output = template
        .replace('__CACHE_VERSION__', cacheVersion)
        .replace('__PRECACHE_URLS__', JSON.stringify(precacheUrls, null, 2));

      fs.writeFileSync(path.join(distDir, 'sw.js'), output, 'utf8');
    }
  };
}

export default defineConfig({
  plugins: [react(), pwaServiceWorkerPlugin()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true
      },
      '/ws': {
        target: 'ws://localhost:5000',
        ws: true
      }
    }
  }
});
