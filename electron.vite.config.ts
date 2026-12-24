import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
const alias = { '@shared': resolve('src/shared'), '@': resolve('src/renderer') }
// Hot reload needs inline scripts and a socket; the shipped app allows neither.
const devCsp = { name: 'dev-csp', apply: 'serve' as const, transformIndexHtml: (h: string) => h.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("connect-src 'self'", "connect-src 'self' ws://localhost:*") }
export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()], resolve: { alias }, build: { rollupOptions: { input: resolve('src/main/index.ts') } } },
  preload: { build: { rollupOptions: { input: resolve('src/preload/index.ts'), output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: { root: 'src/renderer', plugins: [react(), devCsp], resolve: { alias }, build: { target: 'chrome128', rollupOptions: { input: resolve('src/renderer/index.html') } } }
})
