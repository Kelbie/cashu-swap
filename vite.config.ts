import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * Production-only CSP: no inline or third-party scripts can run alongside the
 * wallet. Network access stays open (https/wss) because providers, relays,
 * lightning addresses and the mints a token or seed is checked against are
 * user-chosen hosts.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
  }
}

/**
 * Precompress text assets at build time (brotli q11 + gzip 9) so the static
 * server can send them as-is instead of compressing on every request.
 */
function precompress(): Plugin {
  return {
    name: 'precompress',
    apply: 'build',
    async closeBundle() {
      const dist = path.resolve(__dirname, 'dist')
      const files = (await readdir(dist, { recursive: true })) as string[]
      for (const file of files.filter((f) => /\.(js|css|html|svg|json|txt|webmanifest)$/.test(f))) {
        const full = path.join(dist, file)
        const body = await readFile(full)
        if (body.length < 1024) continue
        await writeFile(`${full}.br`, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }))
        await writeFile(`${full}.gz`, gzipSync(body, { level: 9 }))
      }
    },
  }
}

// Vendor groups change far less often than app code, so they get their own long-cached chunks.
const vendor = (pkgs: string) => new RegExp(`node_modules[\\\\/](${pkgs})[\\\\/]`)

export default defineConfig({
  plugins: [react(), tailwindcss(), contentSecurityPolicy(), precompress()],
  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: vendor('react|react-dom|scheduler'), priority: 40 },
            { name: 'crypto', test: vendor('@noble|@scure'), priority: 30 },
            // The protocol library every tool uses, apart from the wallet engine only Swap does.
            { name: 'cashu', test: /node_modules[\\/]@cashu[\\/]cashu-ts[\\/]/, priority: 25 },
            { name: 'wallet', test: /node_modules[\\/](@cashu[\\/]coco-[a-z]+|dexie)[\\/]/, priority: 20 },
            { name: 'ui', test: vendor('radix-ui|@radix-ui|sonner|lucide-react|qrcode\\.react|cn|class-variance-authority|tailwind-merge|clsx'), priority: 10 },
          ],
        },
      },
    },
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
})
