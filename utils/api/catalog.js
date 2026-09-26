/**
 * 远端目录缓存（remote 模式的商品数据源）
 *
 * 后端 `/product/page` 返回的是**扁平 SKU**，同一 SPU 的多规格会变成多行；
 * 而小程序整套逻辑是 SPU 粒度的（goods.skus / goods.specs / 购物车按 skuKey 区分规格）。
 * 所以这里做三件事：
 *   1. 拉分类 + 全量 SKU，按 spuId 分组，再逐个取 SPU 详情
 *   2. 合成本地形态商品（映射规则全部在 utils/api/adapters.js）
 *   3. 建 skuId → 商品 的索引，供购物车/订单把后端 skuId 还原成本地商品
 *
 * 对外读接口**全部同步**：这是刻意的 —— utils/cart.js 的 getCart() 内部要读商品目录，
 * 一旦目录变异步，会连锁把 cart.js、各页面和 132 个测试全部拖成异步。
 * 异步只发生在 loadCatalog()，由 utils/cache.js 的预取门统一触发。
 */
const { request } = require('../request')
const adapters = require('./adapters')

const PAGE_SIZE = 200

let goods = []          // 本地形态商品（SPU 粒度）
let byLocalId = {}      // 本地 id → 商品
let bySpuKey = {}       // 后端 spuId（字符串）→ 商品
let skuIndex = {}       // 后端 skuId（字符串）→ 商品
let categories = []     // 本地形态分类
let loaded = false

// 分类索引：slugById 供商品映射用，categories 供页面筛选用
function buildCategoryIndex(catDtos) {
  const list = (catDtos || []).filter(c => c && c.id !== undefined)
  const slugById = {}
  list.forEach(c => {
    const local = adapters.toLocalCategory(c)
    slugById[Number(c.id)] = local.id
  })
  return { slugById, categories: adapters.toLocalCategories(list) }
}

function commit(list, cats) {
  goods = list
  byLocalId = {}
  bySpuKey = {}
  skuIndex = {}
  goods.forEach(g => {
    byLocalId[g.id] = g
    bySpuKey[g.spuId] = g
    ;(g.skus || []).forEach(s => {
      if (s.skuId) skuIndex[String(s.skuId)] = g
    })
  })
  if (cats && cats.length) categories = cats
  loaded = true
}

/**
 * 拉取并重建目录缓存
 * 单个 SPU 详情失败会退化为「用扁平 SKU 行合成」，不让一个坏 SPU 拖垮整个列表
 */
function loadCatalog() {
  return Promise.all([
    // 分类失败不致命（商品仍可浏览，只是筛选少一项）
    request('/product/categories', { silent: true, retry: 0 }).catch(() => []),
    request('/product/page', { query: { page: 1, size: PAGE_SIZE }, silent: true, retry: 0 })
  ]).then(res => {
    const catDtos = res[0] || []
    const page = res[1] || {}
    const index = buildCategoryIndex(catDtos)
    const skus = (page.list || []).filter(s => s && s.spuId !== undefined)

    // 按 spuId 分组
    const groups = {}
    skus.forEach(s => {
      const k = String(s.spuId)
      if (!groups[k]) groups[k] = []
      groups[k].push(s)
    })
    const spuIds = Object.keys(groups)
    if (!spuIds.length) {
      commit([], index.categories)
      return []
    }

    return Promise.all(spuIds.map(id =>
      request('/product/spu/' + id, { silent: true, retry: 0 }).catch(() => null)
    )).then(details => {
      const list = spuIds.map((id, i) => {
        const skuRows = groups[id]
        const spu = details[i] || {
          // 兜底：详情取不到就用扁平 SKU 行拼一个最小 SPU
          id,
          spuName: skuRows[0].spuName,
          mainImage: skuRows[0].image,
          categoryId: null,
          detail: ''
        }
        return adapters.buildGoodsFromSkuDtos(spu, skuRows, index)
      }).filter(g => g.title)
      commit(list, index.categories)
      return list
    })
  })
}

// ---------- 同步读接口（页面与 mock.js 用） ----------

function getList() {
  return goods
}

function getById(id) {
  return byLocalId[Number(id)] || null
}

// 详情页 URL 里可能直接是后端 spuId，这里也认
function getBySpuId(spuId) {
  return bySpuKey[String(spuId)] || null
}

function getCategories() {
  return categories
}

// 后端 skuId → 本地商品（购物车水合与订单镜像用）
function goodsForSkuId(skuId) {
  return skuIndex[String(skuId)] || null
}

function isLoaded() {
  return loaded
}

// 退出登录/重置演示数据时清空
function reset() {
  goods = []
  byLocalId = {}
  bySpuKey = {}
  skuIndex = {}
  categories = []
  loaded = false
}

module.exports = {
  loadCatalog,
  getList,
  getById,
  getBySpuId,
  getCategories,
  goodsForSkuId,
  isLoaded,
  reset
}
