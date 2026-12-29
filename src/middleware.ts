import type { MiddlewareHandler } from 'astro'
import { isEdgeCacheable, matchEdgeCache, storeEdgeCache } from './lib/edgeCache'

/**
 * 边缘缓存中间件。
 *
 * 数据已静态化：sync/ 每日产出 public/data/**.json 并随部署发布，
 * 运行时不再有数据库连接或请求作用域，因此中间件只负责 Cloudflare Cache API 加速。
 */
export const onRequest: MiddlewareHandler = async (context, next) => {
  const url = new URL(context.request.url)

  if (isEdgeCacheable(url)) {
    const cached = await matchEdgeCache(context.request)
    if (cached) return cached
  }

  const res = await next()

  if (isEdgeCacheable(url)) {
    await storeEdgeCache(context.request, res)
  }
  return res
}
