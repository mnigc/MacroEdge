/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

/**
 * `cloudflare:workers` 的最小类型声明。
 * 本项目使用 ASSETS 绑定读取 public/data 下的静态 JSON，不再需要 DATABASE_URL secret。
 * 保持 DOM 类型不变（不跑 `wrangler types` 以免替换全局 runtime 类型）。
 */
declare module 'cloudflare:workers' {
  export const env: Record<string, any>
}
