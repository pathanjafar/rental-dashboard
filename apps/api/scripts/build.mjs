// Production build: dist/server.js and dist/seed.js. Third-party packages stay
// external (installed with `pnpm install --prod`); the workspace's own
// TypeScript package (@rental/shared) is compiled in, since Node cannot load it.
import { build } from 'esbuild'

await build({
  // The seed is bundled too, so a fresh server can create its owner account without dev tools.
  entryPoints: { server: 'src/server.ts', seed: 'prisma/seed.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  // ESM output still needs `require` for the few CommonJS dependencies that use it internally.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  plugins: [
    {
      name: 'externalise-third-party',
      setup(b) {
        b.onResolve({ filter: /^[^./]|^\.[^./]|^\.\.[^/]/ }, (args) => {
          if (args.path.startsWith('@rental/')) return undefined
          if (args.kind === 'entry-point') return undefined
          return { path: args.path, external: true }
        })
      },
    },
  ],
})
