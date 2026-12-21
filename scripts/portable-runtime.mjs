/** Build the locked FFmpeg/x264 sources on Linux and certify on Windows. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquireSource, extractSource, runBuild, recordFile } from './build-media-runtime.mjs';
import { verifyExecutable } from './package-common.mjs';
import { portableRuntimeTarget, requireNativeTarget } from './runtime-targets.mjs';
import { validateRuntimeMetadata } from './runtime-metadata.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (tool, args, options = {}) => execFileSync(tool, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options });

export function parseDependencies(suffix, report) {
  const target = portableRuntimeTarget(suffix);
  const pattern = target.os === 'win32' ? /DLL Name:\s*(\S+)/g : /\(NEEDED\).*\[([^\]]+)\]/g;
  const dependencies = [...new Set([...report.matchAll(pattern)].map((match) => match[1]))].sort();
  if (!dependencies.length) throw new Error('Dependency report is empty');
  const windows = /^(psapi|avicap32|kernel32|msvcrt|ucrtbase|advapi32|bcrypt|crypt32|ole32|oleaut32|shell32|shlwapi|user32|gdi32|ws2_32|secur32|ntdll|version|winmm|avrt|mfplat|mfuuid|strmiids|dxgi|d3d11|d3d12|dxva2|ksuser)\.dll$|^api-ms-win-[a-z0-9-]+\.dll$/i;
  const external = dependencies.filter((name) => target.os === 'win32' && !windows.test(name));
  if (external.length) throw new Error(`Runtime has external dynamic dependencies: ${external.join(', ')}`);
  return dependencies;
}

export function ffmpegMakeTargets(suffix) {
  return ['ffmpeg', 'ffprobe'].map((name) => `${name}${portableRuntimeTarget(suffix).os === 'win32' ? '.exe' : ''}`);
}

async function build(suffix) {
  const target = portableRuntimeTarget(suffix);
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Portable build requires Linux x64');
  if (suffix === 'windows-arm' && !process.env.LLVM_MINGW_ROOT) throw new Error('Windows ARM build requires pinned LLVM_MINGW_ROOT');
  const lockBytes = await fs.readFile(path.join(root, 'runtime-source-lock.json'));
  const lock = JSON.parse(lockBytes);
  const cache = path.join(root, '.media-runtime-cache');
  await fs.mkdir(cache, { recursive: true });
  const archives = {}, sources = {}, builds = {}, sha256 = {};
  for (const name of ['ffmpeg', 'x264']) {
    archives[name] = await acquireSource(name, lock.sources[name], undefined, cache);
    sources[name] = await extractSource(name, archives[name], cache);
    builds[name] = await fs.mkdtemp(path.join(cache, `${suffix}-${name}-`));
  }
  const prefix = path.join(builds.x264, 'install');
  const env = { ...process.env, PATH: '/usr/bin:/bin', LC_ALL: 'C', PKG_CONFIG_PATH: '', PKG_CONFIG_LIBDIR: path.join(prefix, 'lib/pkgconfig'), PKG_CONFIG_SYSROOT_DIR: '' };
  const cc = `${target.prefix}gcc`, cxx = `${target.prefix}g++`;
  const x264Configure = [`--prefix=${prefix}`, `--host=${target.host}`, '--enable-static', '--enable-pic', '--disable-cli', '--disable-opencl', '--disable-avs', '--disable-swscale', '--disable-lavf', '--disable-ffms', '--disable-gpac', '--disable-lsmash', '--bit-depth=all', ...(suffix === 'windows-arm' ? ['--disable-asm'] : []), `--cross-prefix=${target.prefix}`];
  await runBuild('/bin/bash', [path.join(sources.x264, 'configure'), ...x264Configure], builds.x264, env, 'Configure x264', path.join(builds.x264, 'configure.log'));
  await runBuild('/usr/bin/make', ['-j4', 'install-lib-static'], builds.x264, env, 'Build x264', path.join(builds.x264, 'make.log'));
  const ffmpegConfigure = [`--prefix=${path.join(builds.ffmpeg, 'install')}`, `--target-os=${target.targetOS}`, `--arch=${target.ffmpegArch}`, `--cc=${cc}`, `--cxx=${cxx}`, '--enable-cross-compile', `--cross-prefix=${target.prefix}`, '--enable-static', '--disable-shared', '--disable-autodetect', '--enable-gpl', '--enable-version3', '--enable-libx264', '--disable-network', '--disable-opencl', '--disable-ffplay', '--disable-doc', '--enable-ffmpeg', '--enable-ffprobe', ...(suffix === 'windows-arm' ? ['--disable-asm'] : []), '--pkg-config=/usr/bin/pkg-config', '--pkg-config-flags=--static', `--extra-cflags=-I${prefix}/include`, `--extra-ldflags=-static -static-libgcc -static-libstdc++ -L${prefix}/lib`];
  await runBuild('/bin/bash', [path.join(sources.ffmpeg, 'configure'), ...ffmpegConfigure], builds.ffmpeg, env, 'Configure FFmpeg', path.join(builds.ffmpeg, 'configure.log'));
  await runBuild('/usr/bin/make', ['-j4', ...ffmpegMakeTargets(suffix)], builds.ffmpeg, env, 'Build FFmpeg', path.join(builds.ffmpeg, 'make.log'));
  const directory = path.join(root, 'resources/ffmpeg', suffix);
  await fs.mkdir(directory, { recursive: true });
  const dependencies = new Set();
  for (const name of ['ffmpeg', 'ffprobe']) {
    const binary = `${name}.exe`, source = path.join(builds.ffmpeg, binary);
    run(`${target.prefix}strip`, [source]);
    const bytes = await fs.readFile(source);
    verifyExecutable(bytes, target);
    await recordFile(directory, binary, bytes, sha256);
    const report = run(`${target.prefix}objdump`, ['-p', source]);
    for (const dependency of parseDependencies(suffix, report)) dependencies.add(dependency);
    await recordFile(directory, `sources/${name}-dependencies.txt`, report, sha256);
  }
  for (const name of ['ffmpeg', 'x264']) {
    await recordFile(directory, `sources/${lock.sources[name].archive}`, await fs.readFile(archives[name]), sha256);
    for (const license of lock.sources[name].licenseFiles) await recordFile(directory, name === 'ffmpeg' ? `licenses/${license}` : `licenses/x264/${license}`, await fs.readFile(path.join(sources[name], license)), sha256);
    await recordFile(directory, `sources/${name}-config.h`, await fs.readFile(path.join(builds[name], 'config.h')), sha256);
    await recordFile(directory, `sources/${name}-config.mak`, await fs.readFile(path.join(builds[name], name === 'ffmpeg' ? 'ffbuild/config.mak' : 'config.mak')), sha256);
  }
  for (const name of ['portable-runtime.mjs', 'build-media-runtime.mjs', 'verify-media-runtime.mjs', 'runtime-metadata.mjs', 'package-common.mjs', 'runtime-targets.mjs']) await recordFile(directory, `sources/${name}`, await fs.readFile(path.join(root, 'scripts', name)), sha256);
  await recordFile(directory, 'sources/runtime-source-lock.json', lockBytes, sha256);
  const metadata = { schema: 1, platform: suffix, architecture: target.arch, version: lock.sources.ffmpeg.version, configure: ffmpegConfigure.join(' '), license: 'GPL-3.0-or-later', source: Object.fromEntries(['ffmpeg', 'x264'].map((name) => [name, { ...lock.sources[name], archive: `sources/${lock.sources[name].archive}`, configure: name === 'ffmpeg' ? ffmpegConfigure : x264Configure }])), sourceArchives: ['ffmpeg', 'x264'].map((name) => ({ name, path: `sources/${lock.sources[name].archive}`, sha256: lock.sources[name].sha256 })), build: { toolchain: run(`${target.prefix}gcc`, ['--version']).split('\\n')[0], target: target.host, jobs: 4 }, sha256, dynamicLibraries: [...dependencies].sort().map((library) => ({ path: library, system: true })), selfContained: false, redistributable: false };
  await fs.writeFile(path.join(directory, 'runtime.json'), `${JSON.stringify(metadata, null, 2)}
`);
  console.log(`Built ${suffix}; native certification is required before packaging`);
}

async function certify(suffix) {
  const target = portableRuntimeTarget(suffix);
  requireNativeTarget(suffix);
  const directory = path.join(root, 'resources/ffmpeg', suffix);
  const metadata = await validateRuntimeMetadata(root, { suffix, ...target });
  const extension = '.exe';
  for (const name of ['ffmpeg', 'x264']) if (metadata.source[name].sha256 !== JSON.parse(await fs.readFile(path.join(root, 'runtime-source-lock.json'), 'utf8')).sources[name].sha256) throw new Error('Source does not match repository lock');
  const dependencies = new Set();
  for (const tool of ['ffmpeg', 'ffprobe']) {
    verifyExecutable(await fs.readFile(path.join(directory, `${tool}${extension}`)), target);
    const report = await fs.readFile(path.join(directory, `sources/${tool}-dependencies.txt`), 'utf8');
    for (const dependency of parseDependencies(suffix, report)) dependencies.add(dependency);
  }
  if (JSON.stringify(metadata.dynamicLibraries) !== JSON.stringify([...dependencies].sort().map((library) => ({ path: library, system: true })))) throw new Error('Dependency metadata mismatch');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'uniplayer-runtime-'));
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: path.join(process.env.SystemRoot ?? 'C:\Windows', 'System32'), TEMP: temporary, TMP: temporary };
  try {
    for (const name of ['ffmpeg', 'ffprobe']) await fs.copyFile(path.join(directory, `${name}${extension}`), path.join(temporary, `${name}${extension}`));
    const ffmpeg = path.join(temporary, 'ffmpeg.exe'), ffprobe = path.join(temporary, 'ffprobe.exe');
    const version = run(ffmpeg, ['-version'], { env });
    if (version.match(/^ffmpeg version (\S+)/m)?.[1] !== metadata.version) throw new Error('Native runtime version mismatch');
    const sample = path.join(temporary, '测试 movie.mp4');
    run(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sample], { env });
    const info = JSON.parse(run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', sample], { env }));
    if (!info.streams.some((stream) => stream.codec_name === 'h264') || !info.streams.some((stream) => stream.codec_name === 'aac')) throw new Error('Native encode/probe failed');
    run(ffmpeg, ['-v', 'error', '-nostdin', '-xerror', '-i', sample, '-f', 'null', '-'], { env });
    metadata.selfContained = true;
    metadata.redistributable = true;
    metadata.verification = { verifiedAt: new Date().toISOString(), platform: process.platform, architecture: process.arch, relocated: true, restrictedPath: true, unicodePaths: true, operations: ['h264-aac-encode', 'probe', 'decode'] };
    await fs.writeFile(path.join(directory, 'runtime.json'), `${JSON.stringify(metadata, null, 2)}
`);
    await validateRuntimeMetadata(root, { suffix, ...target }, { formal: true });
    console.log(`Native ${suffix} runtime certification passed`);
  } finally { await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [action, suffix] = process.argv.slice(2);
    if (action === 'build') await build(suffix);
    else if (action === 'certify') await certify(suffix);
    else throw new Error('Usage: portable-runtime.mjs build|certify windows');
  } catch (error) { console.error(error.message); if (error.stderr) console.error(error.stderr.toString()); process.exitCode = 1; }
}
