import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../apps/commerce/package.json', import.meta.url));
const { build } = require('esbuild');
await build({
  entryPoints: [fileURLToPath(new URL('../apps/commerce/src/client/index.tsx', import.meta.url))],
  outfile: fileURLToPath(new URL('../apps/commerce/dist/client.js', import.meta.url)),
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'chrome144',
  external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  plugins: [
    {
      name: 'harness-client-entry',
      setup(builder) {
        builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-skill\/client$/ }, () => ({
          path: '@deepseek-ai/dsh-client-ui-skill',
          external: true,
        }));
      },
    },
  ],
  loader: { '.css': 'text', '.svg': 'text' },
  banner: {
    js: 'window.__ModuleLoader__.load({id:"@commerce/app",factory:(require)=>{var module={exports:{}};var exports=module.exports;',
  },
  footer: { js: 'return module.exports;}});' },
});
