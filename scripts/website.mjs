// Builds the reports website into out/website/worker.js: one file, with the page inside.
import { build } from 'esbuild'
const base = { bundle: true, minify: true, write: false, target: 'es2022', alias: { '@shared': './src/shared' } }
const text = async (o) => (await build({ ...base, ...o })).outputFiles[0].text.trim()
const js = await text({ entryPoints: ['src/website/page.ts'], format: 'iife', target: 'safari15' })
const css = await text({ entryPoints: ['src/website/page.css'], target: 'safari15' })
await build({ ...base, entryPoints: ['src/website/worker.ts'], format: 'esm', write: true, outfile: 'out/website/worker.js', define: { PAGE: JSON.stringify({ js: js.replaceAll('</', '<\\/'), css }) } })
