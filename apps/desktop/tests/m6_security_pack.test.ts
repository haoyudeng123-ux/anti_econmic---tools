import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..', '..');

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-electron',
  'release',
  '.git',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.plist',
  '.html',
  '.css',
  '.svg',
]);

function collectRepoFiles(dir: string, out: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRepoFiles(fullPath, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (TEXT_EXTENSIONS.has(ext) && entry.name !== 'package-lock.json') {
        out.push(fullPath);
      }
    }
  }
  return out;
}

describe('M6: Security, Permission Audit, Docs & Windows Packaging Verification', () => {
  it('contains zero hardcoded developer machine paths or private directory strings across the repository', () => {
    const devUser = ['deng', 'haoyu'].join('');
    const forbiddenDevPaths = [
      devUser,
      ['xwechat', 'files'].join('_'),
      ['Users', devUser].join('\\'),
      ['wxid', '0f676birm7k322'].join('_'),
    ];

    const files = collectRepoFiles(REPO_ROOT);
    expect(files.length).toBeGreaterThan(20);

    const hits: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenDevPaths) {
        if (content.toLowerCase().includes(pattern.toLowerCase())) {
          hits.push(`${path.relative(REPO_ROOT, file)} matched "${pattern}"`);
        }
      }
    }

    expect(hits).toEqual([]);
  });

  it('contains zero invasive privacy API calls or macOS privacy usage keys in source/config', () => {
    const forbiddenPrivacyTokens = [
      ['navigator', 'geolocation'].join('.'),
      ['mediaDevices', 'getUserMedia'].join('.'),
      ['mediaDevices', 'getDisplayMedia'].join('.'),
      ['mediaDevices', 'enumerateDevices'].join('.'),
      ['NS', 'LocationUsageDescription'].join(''),
      ['NS', 'LocationWhenInUseUsageDescription'].join(''),
      ['NS', 'CameraUsageDescription'].join(''),
      ['NS', 'MicrophoneUsageDescription'].join(''),
      ['NS', 'PhotoLibraryUsageDescription'].join(''),
      ['NS', 'ContactsUsageDescription'].join(''),
      ['com.apple.security', 'device.camera'].join('.'),
      ['com.apple.security', 'device.microphone'].join('.'),
      ['com.apple.security', 'device.audio-input'].join('.'),
      ['com.apple.security', 'personal-info.location'].join('.'),
      ['com.apple.security', 'personal-info.photos-library'].join('.'),
      ['com.apple.security', 'personal-info.addressbook'].join('.'),
    ];

    const files = collectRepoFiles(REPO_ROOT);
    const violations: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const token of forbiddenPrivacyTokens) {
        if (content.includes(token)) {
          violations.push(`${path.relative(REPO_ROOT, file)} contains "${token}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('enforces strict Electron security flags and permission denials in main.ts & safe-secrets.ts', () => {
    const mainTs = fs.readFileSync(path.join(DESKTOP_ROOT, 'electron', 'main.ts'), 'utf8');
    expect(mainTs).toContain('contextIsolation: true');
    expect(mainTs).toContain('nodeIntegration: false');
    expect(mainTs).toContain('sandbox: true');
    expect(mainTs).toContain('webSecurity: true');
    expect(mainTs).toContain('allowRunningInsecureContent: false');
    expect(mainTs).toContain('setPermissionRequestHandler');
    expect(mainTs).toContain('setPermissionCheckHandler');
    expect(mainTs).toContain('setWindowOpenHandler');

    for (const perm of ['geolocation', 'media', 'display-capture', 'clipboard-read', 'usb', 'bluetooth']) {
      expect(mainTs).toContain(`'${perm}'`);
    }

    const secretsTs = fs.readFileSync(path.join(DESKTOP_ROOT, 'electron', 'safe-secrets.ts'), 'utf8');
    expect(secretsTs).toContain('safeStorage.isEncryptionAvailable()');
    expect(secretsTs).toContain('safeStorage.encryptString');
    expect(secretsTs).toContain('safeStorage.decryptString');
  });

  it('declares strictly minimal macOS entitlements (only outbound network & user-selected files)', () => {
    const plistPath = path.join(REPO_ROOT, 'build', 'entitlements.mac.plist');
    expect(fs.existsSync(plistPath)).toBe(true);
    const plist = fs.readFileSync(plistPath, 'utf8');

    const keys = Array.from(plist.matchAll(/<key>([^<]+)<\/key>/g)).map((m) => m[1]);
    expect(keys).toEqual([
      'com.apple.security.network.client',
      'com.apple.security.files.user-selected.read-write',
    ]);
  });

  it('provides complete electron-builder.yml and GitHub Actions workflow for Windows and macOS', () => {
    const builderYmlPath = path.join(REPO_ROOT, 'build', 'electron-builder.yml');
    expect(fs.existsSync(builderYmlPath)).toBe(true);
    const builderYml = fs.readFileSync(builderYmlPath, 'utf8');

    expect(builderYml).toContain('appId: com.antieconomic.desktop');
    expect(builderYml).toContain('productName: Anti-economic');
    expect(builderYml).toContain('pdfjs-dist');
    expect(builderYml).toContain('nsis');
    expect(builderYml).toContain('zip');
    expect(builderYml).toContain('dmg');
    expect(builderYml).toContain('entitlements.mac.plist');

    const desktopPkg = JSON.parse(
      fs.readFileSync(path.join(DESKTOP_ROOT, 'package.json'), 'utf8')
    ) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(desktopPkg.devDependencies?.['electron-builder']).toBeTruthy();
    expect(desktopPkg.scripts?.['pack:win']).toContain('electron-builder');

    const workflowPath = path.join(REPO_ROOT, '.github', 'workflows', 'build-release.yml');
    expect(fs.existsSync(workflowPath)).toBe(true);
    const workflow = fs.readFileSync(workflowPath, 'utf8');
    expect(workflow).toContain('windows-latest');
    expect(workflow).toContain('macos-latest');
    expect(workflow).toContain('pack:win');
    expect(workflow).toContain('pack:mac');
  });

  it('provides complete Chinese documentation in docs/01-feasibility-and-roadmap.md and README.md', () => {
    const assessmentDocPath = path.join(REPO_ROOT, 'docs', '01-feasibility-and-roadmap.md');
    expect(fs.existsSync(assessmentDocPath)).toBe(true);
    const assessmentDoc = fs.readFileSync(assessmentDocPath, 'utf8');
    for (const kw of ['五端', 'Electron', '消费级网页会员', '离线', '每 6 篇', 'macOS']) {
      expect(assessmentDoc).toContain(kw);
    }

    const readmePath = path.join(REPO_ROOT, 'README.md');
    expect(fs.existsSync(readmePath)).toBe(true);
    const readme = fs.readFileSync(readmePath, 'utf8');
    for (const kw of [
      'Anti-economic',
      'docs/01-feasibility-and-roadmap.md',
      'npm.cmd',
      'Google Gemini API',
      'OpenAI 兼容接口',
      'Anthropic Claude API',
      'Ollama',
      'Gemini Pro',
      '一文一目录',
      'portable-data',
      '7 栏',
      '每 6 篇',
      'pack:win',
      'macOS',
      'AuthAdapter',
      'FriendShareAdapter',
      'PluginAdapter',
    ]) {
      expect(readme).toContain(kw);
    }
  });

  const runPackTests = process.env.CI_PRE_PACK !== 'true';
  const packIt = runPackTests ? it : it.skip;

  packIt('verifies packaged Windows artifacts exist, include offline pdfjs-dist, and leave no plaintext secrets', () => {
    const releaseDir = path.join(DESKTOP_ROOT, 'release');
    expect(fs.existsSync(releaseDir)).toBe(true);

    const unpackedDir = path.join(releaseDir, 'win-unpacked');
    const exePath = path.join(unpackedDir, 'Anti-economic.exe');
    const asarPath = path.join(unpackedDir, 'resources', 'app.asar');
    const iconResourcePath = path.join(unpackedDir, 'resources', 'build', 'icon.png');
    const pdfjsUnpackedDir = path.join(
      unpackedDir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'pdfjs-dist'
    );

    expect(fs.existsSync(exePath)).toBe(true);
    expect(fs.existsSync(asarPath)).toBe(true);
    expect(fs.existsSync(iconResourcePath)).toBe(true);
    expect(fs.existsSync(pdfjsUnpackedDir)).toBe(true);

    const entries = fs.readdirSync(releaseDir);
    const zipArtifact = entries.find((name) => /^Anti-economic-.*\.zip$/i.test(name));
    const nsisArtifact = entries.find((name) => /^Anti-economic-Setup-.*\.exe$/i.test(name));
    expect(zipArtifact).toBeTruthy();
    expect(nsisArtifact).toBeTruthy();

    expect(fs.statSync(path.join(releaseDir, zipArtifact!)).size).toBeGreaterThan(50 * 1024 * 1024);
    expect(fs.statSync(path.join(releaseDir, nsisArtifact!)).size).toBeGreaterThan(50 * 1024 * 1024);

    // Ensure no plaintext secret files leaked into win-unpacked/resources
    const resourceEntries = fs.readdirSync(path.join(unpackedDir, 'resources'));
    expect(resourceEntries).not.toContain('secrets.enc.json');
    expect(resourceEntries).not.toContain('.env');
  });

  packIt('launches the packaged Windows executable with --smoke-check and exits cleanly with code 0', () => {
    const exePath = path.join(DESKTOP_ROOT, 'release', 'win-unpacked', 'Anti-economic.exe');
    expect(fs.existsSync(exePath)).toBe(true);

    const res = spawnSync(exePath, ['--smoke-check'], {
      encoding: 'utf8',
      timeout: 25_000,
      windowsHide: true,
    });

    expect(res.status).toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain('[smoke-check] PASS');
  }, 30_000);

  packIt('launches the packaged Windows executable with --e2e-pdf-switch and verifies PDF canvas -> bilingual -> original round-trip', () => {
    const exePath = path.join(DESKTOP_ROOT, 'release', 'win-unpacked', 'Anti-economic.exe');
    expect(fs.existsSync(exePath)).toBe(true);

    const res = spawnSync(exePath, ['--e2e-pdf-switch'], {
      encoding: 'utf8',
      timeout: 45_000,
      windowsHide: true,
    });

    expect(res.status).toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain('[e2e-pdf-switch] PASS');
  }, 50_000);
});
