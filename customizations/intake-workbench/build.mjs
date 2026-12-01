import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: {
    'intake-workbench': 'src/main.jsx',
    'intake-workbench-index': 'src/workbench-entry.jsx',
    'intake-delivery-options': 'src/delivery-options-entry.jsx',
  },
  outdir: 'dist',
  bundle: true,
  format: 'iife',
  target: ['chrome109', 'safari16', 'firefox115'],
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
  legalComments: 'eof',
});
