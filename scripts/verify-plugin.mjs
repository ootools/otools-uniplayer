import { readFile, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { options, digest, platforms } from './package-common.mjs';
import { validateRuntimeMetadata } from './runtime-metadata.mjs';
import { readZipEntries } from './zip.mjs';

const { root, dev, packageDir, archiveOnly } = options();
try {
  const outputRoot = packageDir ?? resolve(root, 'dist-pack');
  const meta = JSON.parse(await readFile(resolve(outputRoot, 'meta.json'), 'utf8'));
  if (meta.mode === 'development' && !dev) throw new Error('Development package is not a formal six-platform release');
  if (!/^[a-zA-Z0-9._-]+\.oplg$/.test(meta.output) || !/^stage-[a-zA-Z0-9-]+$/.test(meta.stage)) throw new Error('Invalid package metadata');
  const packageBytes = await readFile(resolve(outputRoot, meta.output));
  if (digest(packageBytes) !== meta.packageSha256) throw new Error('Package checksum mismatch');
  const zipEntries = readZipEntries(packageBytes);
  const entryMap = new Map();
  for (const entry of zipEntries) {
    if (entry.name.startsWith('/') || entry.name.split('/').includes('..') || entry.name.includes('\\')) throw new Error('Unsafe package entry');
    if (entryMap.has(entry.name)) throw new Error(`Duplicate package entry: ${entry.name}`);
    entryMap.set(entry.name, entry.data);
  }
  const actual = [...entryMap.keys()].filter(path => !path.endsWith('/'));
  const expected = [...Object.keys(meta.files), 'SHA256SUMS'].sort();
  if (JSON.stringify([...actual].sort()) !== JSON.stringify(expected)) throw new Error('Package entry list mismatch');
  for (const [file, expectedHash] of Object.entries(meta.files)) {
    if (!archiveOnly) {
      const source = resolve(root, file);
      const info = await lstat(source);
      if (!info.isFile() || info.isSymbolicLink() || digest(await readFile(source)) !== expectedHash) throw new Error(`Source checksum mismatch: ${file}`);
    }
    if (!entryMap.has(file) || digest(entryMap.get(file)) !== expectedHash) throw new Error(`Archive checksum mismatch: ${file}`);
  }
  const checksums = entryMap.get('SHA256SUMS')?.toString('utf8') ?? '';
  for (const [file, hash] of Object.entries(meta.files)) if (!checksums.includes(`${hash}  ${file}\n`)) throw new Error(`Missing checksum entry: ${file}`);
  if (!Array.isArray(meta.platforms) || meta.platforms.length === 0) throw new Error('Package must declare at least one platform');
  for (const suffix of meta.platforms) {
    const target = platforms.find(platform => platform.suffix === suffix);
    if (!target) throw new Error('Unknown platform in package metadata');
    const runtimePrefix = `resources/ffmpeg/${suffix}/`;
    if (archiveOnly) {
      if (meta.mode === 'formal') {
        const extension = target.os === 'win32' ? '.exe' : '';
        for (const tool of ['ffmpeg', 'ffprobe']) {
          if (!entryMap.has(`${runtimePrefix}${tool}${extension}`)) throw new Error(`Package is missing ${tool} runtime: ${suffix}`);
        }
        if (!entryMap.has(`${runtimePrefix}runtime.json`)) throw new Error(`Package is missing runtime metadata: ${suffix}`);
      }
      continue;
    }
    if (Object.keys(meta.files).some(file => file === `${runtimePrefix}runtime.json`)) {
      await validateRuntimeMetadata(root, target, { formal: meta.mode === 'formal' });
    } else if (meta.mode === 'formal') throw new Error('Formal package is missing media runtime metadata');
  }
  console.log(`Verified ${meta.mode} package (${Object.keys(meta.files).length} files): ${meta.output}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
