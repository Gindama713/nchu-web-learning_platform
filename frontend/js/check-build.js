// Independent artifact check, after Vite has finished every plugin hook.
import { readdir, readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'

const assets = new globalThis.URL('../dist/assets/', import.meta.url)
const names = (await readdir(assets)).filter(name => /\.(js|css)$/.test(name))
if (!names.length) throw new Error('No built JavaScript or CSS assets')
for (const name of names) {
  const [plain, compressed] = await Promise.all([readFile(new globalThis.URL(name, assets)), readFile(new globalThis.URL(name + '.gz', assets))])
  if (!plain.equals(gunzipSync(compressed))) throw new Error(`Stale gzip asset: ${name}`)
}
console.log(`Verified ${names.length} gzip assets against final build bytes`)
