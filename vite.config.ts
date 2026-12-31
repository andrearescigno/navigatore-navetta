import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Dopo la build scrive sw.js con l'elenco dei file: aperta una volta, l'app funziona anche senza internet. */
function offline(): Plugin {
  return {
    name: 'offline', apply: 'build',
    closeBundle() {
      const files = readdirSync('dist', { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.endsWith('.map') && f.name !== 'sw.js' && f.name !== '_headers').map((f) => join(f.parentPath, f.name)).sort();
      const hash = createHash('sha256'); for (const f of files) hash.update(f).update(readFileSync(f));
      const urls = files.map((f) => '/' + relative('dist', f).replaceAll('\\', '/')).map((u) => (u === '/index.html' ? '/' : u));
      writeFileSync('dist/sw.js', readFileSync('client/sw.js', 'utf8').replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12))).replace("['__FILES__']", JSON.stringify(urls)));
    },
  };
}

export default defineConfig({ build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000 }, plugins: [offline()], test: { include: ['test/**/*.test.ts'] } } as Parameters<typeof defineConfig>[0]);
