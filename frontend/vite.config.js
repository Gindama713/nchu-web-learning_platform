import { defineConfig } from 'vite'
import { gzipSync } from 'node:zlib'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 后端地址：开发时 Flask 跑在本机 5000；被占用时可用 VITE_API 覆盖（如 5001）
const API = globalThis.process?.env?.VITE_API ?? 'http://127.0.0.1:5000'
// changeOrigin 必须保持 false：后端按 Origin 与 Host 是否同源做 CSRF 校验，
// 代理一旦改写 Host，用局域网 IP 访问时 Origin 就对不上，写请求会 403 CSRF_FAILED。
// SPEC-019：/help、/who 挂在 Flask 根路径，开发服务器需一并转发。
const proxy = {
  '/api': { target: API, changeOrigin: false },
  '/help': { target: API, changeOrigin: false },
  '/who': { target: API, changeOrigin: false },
}

export default defineConfig({
  // esm-bundler 版 Vue 需要在构建期注入这些编译开关：显式声明后控制台不再告警，
  // 生产包也能按「纯组合式 API」树摇。
  define: {
    __VUE_OPTIONS_API__: false,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
  // Compress the bytes actually written: Vite rewrites async imports/preload maps
  // after generateBundle hooks, so compressing there can ship obsolete JavaScript.
  plugins:[{name:'precompress-classroom-assets',async writeBundle(options,bundle){
    await Promise.all(Object.values(bundle).filter(item=>/\.(js|css)$/.test(item.fileName)).map(async item=>{
      const path=join(options.dir,item.fileName)
      await writeFile(path+'.gz',gzipSync(await readFile(path)))
    }))
  }}],
  resolve: { alias: { vue: 'vue/dist/vue.esm-bundler.js' } },
  server: { proxy },
  preview: { proxy },
})
