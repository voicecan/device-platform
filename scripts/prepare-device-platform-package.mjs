import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const packageRoot = resolve(root, 'distribution/device-platform');
const runtimeRoot = resolve(packageRoot, 'runtime');
const bundledRoot = resolve(packageRoot, 'node_modules/@voicecan');

async function requirePath(path) {
  try { await readdir(path); } catch { throw new Error(`Required build output is missing: ${path}`); }
}

async function copyDirectory(source, destination) {
  await requirePath(source);
  await mkdir(destination, { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
}

await rm(runtimeRoot, { recursive: true, force: true });
await rm(resolve(packageRoot, 'node_modules'), { recursive: true, force: true });
await cp(resolve(root, 'LICENSE'), resolve(packageRoot, 'LICENSE'));

for (const name of ['device-server', 'admin-web', 'device-ui', 'device-web', 'contracts']) {
  await copyDirectory(resolve(root, `packages/${name}/dist`), resolve(runtimeRoot, name, 'dist'));
  await rm(resolve(runtimeRoot, name, 'dist/.tsbuildinfo'), { force: true });
}
await rm(resolve(runtimeRoot, 'device-server/dist/src'), { recursive: true, force: true });

for (const name of ['access-control', 'contracts', 'server-client']) {
  const source = resolve(root, 'packages', name);
  const destination = resolve(bundledRoot, name);
  const manifest = JSON.parse(await readFile(resolve(source, 'package.json'), 'utf8'));
  if (manifest.name !== `@voicecan/${name}`) throw new Error(`Unexpected ${name} package identity`);
  await copyDirectory(resolve(source, 'dist'), resolve(destination, 'dist'));
  await rm(resolve(destination, 'dist/.tsbuildinfo'), { force: true });
  await cp(resolve(source, 'package.json'), resolve(destination, 'package.json'));
}

const installedCore = resolve(root, 'node_modules/@voicecan/device-core');
const coreManifest = JSON.parse(await readFile(resolve(installedCore, 'package.json'), 'utf8'));
const coreLock = JSON.parse(await readFile(resolve(root, 'core-artifacts.lock.json'), 'utf8'));
if (coreManifest.name !== coreLock.package || coreManifest.version !== coreLock.version) {
  throw new Error('The installed reviewed protocol-runtime artifact does not match the pinned release');
}
await mkdir(resolve(bundledRoot, 'device-core'), { recursive: true });
await cp(resolve(installedCore, 'package.json'), resolve(bundledRoot, 'device-core/package.json'));
for (const path of [...coreManifest.files, 'README.md']) {
  const source = resolve(installedCore, path);
  const destination = resolve(bundledRoot, 'device-core', path);
  await mkdir(resolve(destination, '..'), { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
}

process.stdout.write('Prepared self-contained @voicecan/device-platform runtime\n');
