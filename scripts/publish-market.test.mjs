import assert from 'node:assert/strict';
import test from 'node:test';
import { marketPayload } from './publish-market.mjs';

test('UniPlayer market payload exposes only real macOS and Windows packages', () => {
  const payload = marketPayload(
    { packid: 'otools-uniplayer', version: '0.1.1', entry: 'dist/index.html', sidecars: [{ id: 'player', bin: 'player' }] },
    'owner/repo',
    'plugin-otools-uniplayer-v0.1.1',
    '0.1.1',
    ['macos', 'windows'],
  );
  assert.equal(payload.packageMode, 1);
  assert.equal(payload.packageUrlMacos, 'https://github.com/owner/repo/releases/download/plugin-otools-uniplayer-v0.1.1/otools-uniplayer-0.1.1-macos.oplg');
  assert.equal(payload.packageUrlWindows, 'https://github.com/owner/repo/releases/download/plugin-otools-uniplayer-v0.1.1/otools-uniplayer-0.1.1-windows.oplg');
  assert.equal(payload.packageUrlLinux, undefined);
  assert.equal(payload.supportMacos, true);
  assert.equal(payload.supportWindows, true);
  assert.equal(payload.supportLinux, false);
});
