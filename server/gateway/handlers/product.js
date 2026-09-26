/**
 * 商品接口（对齐 mall-web 的 ProductController）
 *   GET /product/categories
 *   GET /product/spu/:spuId
 *   GET /product/sku/:skuId
 *   GET /product/page?page=&size=&categoryId=&keyword=
 */
const store = require('../store')

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/product/categories',
      auth: false,
      handler: () => store.get().categories.map(c => ({
        id: c.id, parentId: c.parentId, name: c.name, level: c.level, sort: c.sort, status: c.status
      }))
    },

    {
      method: 'GET',
      path: '/product/spu/:spuId',
      auth: false,
      handler: ctx => store.spuDetailDto(store.findSpu(ctx.params.spuId))
    },

    {
      method: 'GET',
      path: '/product/sku/:skuId',
      auth: false,
      handler: ctx => store.skuDto(store.findSku(ctx.params.skuId))
    },

    {
      method: 'GET',
      path: '/product/page',
      auth: false,
      handler: ctx => {
        const state = store.get()
        const page = Math.max(1, Number(ctx.query.page) || 1)
        const size = Math.max(1, Number(ctx.query.size) || 10)
        const categoryId = ctx.query.categoryId
        const kw = (ctx.query.keyword || '').trim().toLowerCase()

        let rows = state.skus.slice()
        if (categoryId) {
          // SkuDTO 不带 categoryId，要靠 SPU 关联（客户端也因此必须按 spuId 聚合）
          const spuIds = state.spus
            .filter(s => String(s.categoryId) === String(categoryId))
            .map(s => String(s.id))
          rows = rows.filter(s => spuIds.indexOf(String(s.spuId)) > -1)
        }
        if (kw) {
          // 后端只按 spuName / skuName 匹配（不搜 detail / tags）
          rows = rows.filter(s =>
            String(s.spuName || '').toLowerCase().indexOf(kw) > -1 ||
            String(s.skuName || '').toLowerCase().indexOf(kw) > -1
          )
        }
        const total = rows.length
        const start = (page - 1) * size
        return {
          total: total,
          pages: Math.ceil(total / size),
          list: rows.slice(start, start + size).map(store.skuDto)
        }
      }
    }
  ]
}
