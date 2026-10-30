import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../apps/workbench/package.json', import.meta.url));
const vite = resolve(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const children = [
  spawn(process.execPath, [resolve(root, 'apps/commerce/dist/server.js')], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  }),
  spawn(process.execPath, [vite, '--host', '127.0.0.1'], {
    cwd: resolve(root, 'apps/workbench'),
    stdio: 'inherit',
    windowsHide: true,
  }),
];
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
}
for (const child of children) {
  child.on('error', (error) => {
    console.error(error);
    process.exitCode = 1;
    stop();
  });
  child.on('exit', (code) => {
    if (!stopping) {
      process.exitCode = code ?? 1;
      stop();
    }
  });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
