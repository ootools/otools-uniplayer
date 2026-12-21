import path from 'node:path';

export function portableRuntimeTarget(suffix, llvmMingwRoot = process.env.LLVM_MINGW_ROOT) {
  const targets = {
    windows: { suffix: 'windows', os: 'win32', arch: 'x64', host: 'x86_64-w64-mingw32', prefix: 'x86_64-w64-mingw32-', targetOS: 'mingw32', ffmpegArch: 'x86_64' },
    'windows-arm': { suffix: 'windows-arm', os: 'win32', arch: 'arm64', host: 'aarch64-w64-mingw32', prefix: llvmMingwRoot ? path.join(llvmMingwRoot, 'bin', 'aarch64-w64-mingw32-') : 'aarch64-w64-mingw32-', targetOS: 'mingw32', ffmpegArch: 'aarch64' },
  };
  if (!targets[suffix]) throw new Error(`Unsupported portable target: ${suffix}`);
  return targets[suffix];
}

export function requireNativeTarget(suffix, platform = process.platform, architecture = process.arch) {
  const target = portableRuntimeTarget(suffix);
  if (target.os !== platform || target.arch !== architecture) throw new Error(`Runtime ${suffix} requires its native OS/architecture; got ${platform}/${architecture}`);
  return target;
}
