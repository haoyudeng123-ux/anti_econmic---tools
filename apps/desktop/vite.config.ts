import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

function resolvePdfJsDistDir(): string {
  const pkgPath = require.resolve('pdfjs-dist/package.json');
  return path.dirname(pkgPath);
}

function copyDirRecursiveSync(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyPdfJsAssetsPlugin(): Plugin {
  const copyToTarget = (targetBaseDir: string) => {
    const pdfJsDir = resolvePdfJsDistDir();
    const outPdfJsDir = path.join(targetBaseDir, 'pdfjs');
    fs.mkdirSync(outPdfJsDir, { recursive: true });

    const workerSrc = path.join(pdfJsDir, 'build', 'pdf.worker.min.mjs');
    if (fs.existsSync(workerSrc)) {
      fs.copyFileSync(workerSrc, path.join(outPdfJsDir, 'pdf.worker.min.mjs'));
    }

    copyDirRecursiveSync(path.join(pdfJsDir, 'cmaps'), path.join(outPdfJsDir, 'cmaps'));
    copyDirRecursiveSync(
      path.join(pdfJsDir, 'standard_fonts'),
      path.join(outPdfJsDir, 'standard_fonts')
    );
  };

  return {
    name: 'copy-pdfjs-offline-assets',
    configureServer() {
      copyToTarget(path.join(__dirname, 'public'));
    },
    writeBundle(options) {
      const outDir = options.dir ? path.resolve(options.dir) : path.join(__dirname, 'dist');
      copyToTarget(outDir);
    },
  };
}

export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [react(), copyPdfJsAssetsPlugin()],
  resolve: {
    alias: {
      '@anti-economic/core': path.join(repoRoot, 'packages', 'core', 'src', 'index.ts'),
      '@anti-economic/storage-node': path.join(repoRoot, 'packages', 'storage-node', 'src', 'index.ts'),
    },
  },
  build: {
    outDir: path.join(__dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: true,
  },
});
