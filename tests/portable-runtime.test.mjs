import assert from 'node:assert/strict';
import test from 'node:test';
import { portableRuntimeTarget } from '../scripts/runtime-targets.mjs';
import { ffmpegMakeTargets, parseDependencies } from '../scripts/portable-runtime.mjs';

test('Windows x64 portable runtime target uses MinGW and PE tools', () => {
  assert.deepEqual(portableRuntimeTarget('windows'), {
    suffix: 'windows', os: 'win32', arch: 'x64', host: 'x86_64-w64-mingw32',
    prefix: 'x86_64-w64-mingw32-', targetOS: 'mingw32', ffmpegArch: 'x86_64',
  });
  assert.deepEqual(ffmpegMakeTargets('windows'), ['ffmpeg.exe', 'ffprobe.exe']);
});

test('Windows runtime rejects non-system DLL dependencies', () => {
  const report = 'DLL Name: KERNEL32.dll\nDLL Name: api-ms-win-core-file-l1-2-0.dll\n';
  assert.deepEqual(parseDependencies('windows', report), ['KERNEL32.dll', 'api-ms-win-core-file-l1-2-0.dll'].sort());
  assert.throws(() => parseDependencies('windows', 'DLL Name: libx264.dll\n'), /external dynamic dependencies/);
});
