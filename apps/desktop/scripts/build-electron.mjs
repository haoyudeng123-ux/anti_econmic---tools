import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..', '..');
const outDir = path.join(desktopRoot, 'dist-electron');

const aliasPlugin = {
  name: 'workspace-source-alias',
  setup(build) {
    build.onResolve({ filter: /^@anti-economic\/core$/ }, () => ({
      path: path.join(repoRoot, 'packages', 'core', 'src', 'index.ts'),
    }));
    build.onResolve({ filter: /^@anti-economic\/storage-node$/ }, () => ({
      path: path.join(repoRoot, 'packages', 'storage-node', 'src', 'index.ts'),
    }));
  },
};

await esbuild.build({
  entryPoints: [path.join(desktopRoot, 'electron', 'main.ts')],
  outfile: path.join(outDir, 'main.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'pdfjs-dist', 'pdfjs-dist/*'],
  plugins: [aliasPlugin],
  banner: {
    js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
  },
  define: {
    'import.meta.url': '__importMetaUrl',
  },
});

await esbuild.build({
  entryPoints: [path.join(desktopRoot, 'electron', 'preload.ts')],
  outfile: path.join(outDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['electron'],
  plugins: [aliasPlugin],
});

console.log('Built dist-electron/main.cjs and dist-electron/preload.cjs');
