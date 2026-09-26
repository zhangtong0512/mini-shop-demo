/**
 * 购物车本地存储与操作
 * 购物车保存在 storage 中，购物车 tab（index=1）会同步角标数量
 * SKU 化：同商品不同规格视为两条，复合键 = id + '_' + skuKey
 *
 * remote 模式（后端购物车）：
 *   读：cache 预取时 hydrate() 把服务端购物车拉进本地 storage，之后 getCart() 仍是同步读
 *   写：乐观更新本地 + 300ms 防抖后台同步，**所有导出函数的签名与返回值都不变**，
 *       因此 4 个页面的调用点与 132 个测试都不必改
 *   每次同步完重新拉一次服务端购物车覆盖本地，避免「超时重试导致数量翻倍」
 */
const mock = require('./mock')
const api = require('./api')
const adapters = require('./api/adapters')
const catalog = require('./api/catalog')

const CART_KEY = 'cartList'
const SYNC_DELAY = 300

function itemKey(id, skuKey) {
  return id + '_' + (skuKey || '')
}

// 归一化购物车条目：旧数据（无 skuKey）自动绑定首个 SKU 并回填价格/规格，注入复合 key
// 带 skuId 的条目来自服务端水合，价格以服务端为准，不做回填
function normalize(item) {
  const g = mock.getGoodsById(item.id)
  const isOld = !item.skuKey && !item.skuId
  let skuKey = item.skuKey || ''
  if (isOld && g && g.skus && g.skus.length) {
    skuKey = g.skus[0].key
  }
  // 价格：闪购价加购时固化，不被重算覆盖；仅「有规格的旧数据」才回填 SKU 价格
  let price = item.price
  if (mock.isFlashActive(g)) {
    price = mock.getEffectivePrice(g)
  } else if (isOld && g && g.skus && g.skus.length) {
    price = mock.getSkuPrice(g, skuKey)
  }
  return Object.assign({}, item, {
    skuKey,
    key: itemKey(item.id, skuKey),
    spec: isOld ? mock.specText(g, skuKey) : item.spec,
    price
  })
}

function getCart() {
  return (wx.getStorageSync(CART_KEY) || []).map(normalize)
}

function saveCart(list) {
  wx.setStorageSync(CART_KEY, list)
  updateBadge()
}

function init() {
  if (!wx.getStorageSync(CART_KEY)) {
    wx.setStorageSync(CART_KEY, [])
  }
  updateBadge()
}

// 购物车 tab 角标数量（上限 99）
function updateBadge() {
  const total = getCart().reduce((sum, item) => sum + item.count, 0)
  try {
    if (total > 0) {
      wx.setTabBarBadge({ index: 1, text: String(total > 99 ? 99 : total) })
    } else {
      wx.removeTabBarBadge({ index: 1 })
    }
  } catch (e) {
    // tabBar 未就绪时忽略
  }
}

// ---------- 后台同步（remote 模式） ----------

let syncQueue = []
let syncTimer = null
let syncing = false

function enqueue(op) {
  if (!api.isRemote('cart')) return
  syncQueue.push(op)
  scheduleFlush()
}

function scheduleFlush() {
  if (syncTimer) return
  syncTimer = setTimeout(() => {
    syncTimer = null
    flush()
  }, SYNC_DELAY)
}

// 把服务端购物车覆盖进本地（保留本地勾选态，保留服务端没有的本地下线条目）
function applyServerList(serverList) {
  const current = getCart()
  const selectedBySku = {}
  current.forEach(i => {
    if (i.skuId) selectedBySku[i.skuId] = i.selected
  })
  const items = (serverList || []).map(dto => {
    // 目录里查不到该 sku 时传 null，适配器会用 skuName 兜底（不会抛错）
    const local = adapters.cartItemDtoToLocal(dto, catalog.goodsForSkuId(dto && dto.skuId))
    if (selectedBySku[local.skuId] === false) local.selected = false
    return local
  })
  saveCart(items)
  return items
}

/**
 * 把队列里的操作同步到服务端，然后重新拉取购物车覆盖本地
 * 失败不抛错：后台同步失败就等下次 flush，页面无需感知
 */
function flush() {
  if (!api.isRemote('cart')) return Promise.resolve()
  if (syncing || !syncQueue.length) return Promise.resolve()
  const ops = syncQueue
  syncQueue = []
  syncing = true
  const apiCart = require('./api/cart')
  return Promise.all(ops.map(op => apiCart.runOp(op).catch(() => null)))
    .then(() => apiCart.fetchCart())
    .then(list => {
      applyServerList(list)
    })
    .catch(() => null)
    .then(() => {
      syncing = false
      if (syncQueue.length) scheduleFlush()
    })
}

// 立即把待同步操作推上去并刷新（结算前调用，保证服务端与本地一致）
function flushNow() {
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
  }
  return flush()
}

/**
 * 服务端购物车水合（cache 预取时调用）
 * 服务端优先；本地有、服务端没有的条目（离线加购还没推上去）保留并补推
 */
function hydrate() {
  if (!api.isRemote('cart')) return Promise.resolve(getCart())
  const apiCart = require('./api/cart')
  return apiCart.fetchCart().then(list => {
    const serverSkuIds = {}
    const serverItems = (list || []).map(dto => {
      const skuId = String(dto.skuId)
      serverSkuIds[skuId] = true
      const local = adapters.cartItemDtoToLocal(dto, catalog.goodsForSkuId(skuId))
      const old = getCart().find(i => i.skuId === skuId)
      if (old) local.selected = old.selected
      return local
    })
    const localOnly = getCart().filter(i => i.skuId && !serverSkuIds[i.skuId])
    // 本地独有条目补推给服务端（下次 flush 生效）
    localOnly.forEach(i => enqueue({ op: 'add', skuId: i.skuId, quantity: i.count }))
    saveCart(serverItems.concat(localOnly))
    return getCart()
  }).catch(() => getCart())
}

// ---------- 增删改 ----------

// 加购：返回 { ok: true } 或 { ok: false, msg }（校验 SKU 库存）
function addToCart(goods, count, skuKey) {
  const num = count || 1
  const g = goods || {}
  // 传入的可能是订单/购物车快照（无 specs/skus），回查真实商品做库存与规格
  const real = (g.skus || g.specs) ? g : (mock.getGoodsById(g.id) || g)
  let key = skuKey || ''
  // 有规格但未传 skuKey 时绑定首个 SKU（旧调用兼容）
  if (!key && real.skus && real.skus.length) key = real.skus[0].key
  const sku = mock.getSku(real, key)
  // 闪购商品按秒杀价固化进购物车（覆盖规格/普通价）
  const price = mock.isFlashActive(real) ? mock.getEffectivePrice(real) : (sku ? sku.price : real.price)
  const stock = sku ? sku.stock : real.stock

  const list = getCart()
  const found = list.find(item => item.key === itemKey(g.id, key))
  const baseCount = found ? found.count : 0
  if (stock != null && num + baseCount > stock) {
    return { ok: false, msg: '「' + real.title + '」库存不足（仅剩 ' + stock + ' 件）' }
  }

  if (found) {
    found.count += num
  } else {
    list.push({
      id: g.id,
      title: g.title,
      emoji: g.emoji,
      image: g.image,
      price,
      count: num,
      selected: true,
      skuKey: key,
      spec: g.spec || mock.specText(real, key),
      // 服务端下单/加购按 skuId 识别规格（remote 模式必需）
      skuId: sku && sku.skuId ? sku.skuId : (g.skuId || '')
    })
  }
  saveCart(list)
  const item = list.find(i => i.key === itemKey(g.id, key))
  if (item && item.skuId) {
    // 累加型操作：服务端是加购语义，本地已算好总数，推差值更稳，这里直接推本次数量
    enqueue({ op: 'add', skuId: item.skuId, quantity: num })
  }
  return { ok: true }
}

function changeCount(key, delta) {
  const list = getCart()
  const item = list.find(i => i.key === key)
  if (!item) return
  let next = item.count + delta
  if (next < 1) next = 1
  // 加数时按 SKU 库存截断，避免超卖
  if (delta > 0) {
    const g = mock.getGoodsById(item.id)
    const stock = mock.getSkuStock(g, item.skuKey)
    if (next > stock) next = stock
  }
  if (next === item.count) return
  item.count = next
  saveCart(list)
  if (item.skuId) enqueue({ op: 'setQty', skuId: item.skuId, quantity: next })
}

function toggleSelect(key) {
  const list = getCart()
  const item = list.find(i => i.key === key)
  if (item) {
    item.selected = !item.selected
    saveCart(list)
  }
}

function toggleSelectAll(selected) {
  saveCart(getCart().map(i => Object.assign({}, i, { selected })))
}

function removeItem(key) {
  const list = getCart()
  const item = list.find(i => i.key === key)
  saveCart(list.filter(i => i.key !== key))
  if (item && item.skuId) enqueue({ op: 'remove', skuId: item.skuId })
}

function removeSelected() {
  const list = getCart()
  const removed = list.filter(i => i.selected)
  saveCart(list.filter(i => !i.selected))
  // 后端没有「删除选中」接口，逐条删
  removed.forEach(i => {
    if (i.skuId) enqueue({ op: 'remove', skuId: i.skuId })
  })
}

function getSelectedItems() {
  return getCart().filter(i => i.selected)
}

function getSummary() {
  const selected = getCart().filter(i => i.selected)
  const totalCount = selected.reduce((s, i) => s + i.count, 0)
  const totalPrice = selected.reduce((s, i) => s + i.price * i.count, 0)
  return { totalCount, totalPrice }
}

module.exports = {
  getCart,
  saveCart,
  init,
  updateBadge,
  addToCart,
  changeCount,
  toggleSelect,
  toggleSelectAll,
  removeItem,
  removeSelected,
  getSelectedItems,
  getSummary,
  hydrate,
  flush,
  flushNow
}
