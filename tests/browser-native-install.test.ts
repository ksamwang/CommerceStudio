import { expect, it } from 'vitest';
import { join } from 'node:path';
import { nativeDirectory } from '../scripts/install-browser-native.mjs';
import { probeNative } from '../scripts/doctor-browser-native.mjs';
import { connectionError } from '../extensions/chrome/connection-error.js';

it('installs Windows native hosts outside MSIX-virtualized AppData', () => {
  expect(nativeDirectory('win32', 'C:/Users/example')).toBe(
    join('C:/Users/example', '.commercestudio', 'browser-native'),
  );
  expect(nativeDirectory('linux', '/home/example')).toBe(
    join('/home/example', '.local/share/CommerceStudio/browser-native'),
  );
});

const fakeHost = (body: string, timeout = 2000) =>
  probeNative(process.execPath, {
    args: ['--input-type=module', '-e', body],
    timeout,
  });

it('doctor sends a native hello and accepts fragmented welcome frames', async () => {
  await fakeHost(`
    let input = Buffer.alloc(0);
    process.stdin.on('data', data => {
      input = Buffer.concat([input, data]);
      if(input.length < 4 || input.length < input.readUInt32LE() + 4) return;
      const hello = JSON.parse(input.subarray(4).toString());
      if(hello.type !== 'hello' || hello.protocol !== 1 || !hello.profileId.startsWith('doctor-') || hello.tabs.length) process.exit(2);
      const body = Buffer.from(JSON.stringify({type:'welcome', protocol:1}));
      const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
      const frame = Buffer.concat([size, body]);
      process.stdout.write(frame.subarray(0, 2));
      setTimeout(()=>process.stdout.write(frame.subarray(2)), 10);
    });
  `);
});

it('doctor rejects invalid replies instead of reporting a successful connection', async () => {
  await expect(
    fakeHost(`
    process.stdin.on('data', () => {
      const body = Buffer.from('{"type":"welcome","protocol":2}');
      const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
      process.stdout.write(Buffer.concat([size,body]));
    });
  `),
  ).rejects.toThrow('有效的桌面应用握手');
});

it('doctor handles missing executables, early exit and timeout without hanging', async () => {
  await expect(probeNative(join(process.cwd(), 'missing-native-host.exe'))).rejects.toThrow();
  await expect(fakeHost('process.exit(1)')).rejects.toThrow('通信组件退出');
  await expect(fakeHost('process.stdin.resume()', 100)).rejects.toThrow('握手超时');
});

it('connection errors distinguish installation, origin permission and desktop availability', () => {
  expect(connectionError('Specified native messaging host not found.')).toContain(
    'pnpm browser:install',
  );
  expect(connectionError('Access to the specified native messaging host is forbidden.')).toContain(
    '扩展 ID',
  );
  expect(connectionError('Native host has exited.')).toContain('先启动 CommerceStudio');
  expect(connectionError('Failed to start specified native messaging host.')).toContain('无法启动');
  expect(connectionError('Unknown diagnostic')).toBe('Unknown diagnostic');
});
