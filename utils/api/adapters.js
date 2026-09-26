/**
 * 后端 DTO → 本地模型的适配器（纯函数，不碰 wx、不发请求，可单测）
 *
 * 这一层存在的理由：mall-trade 的模型与小程序 Demo 的模型有几处结构性错位，
 * 全部在这里消化掉，页面与 utils 的其余部分不必知道后端长什么样：
 *   1. 订单状态码：后端 0 基、语义错位；小程序 1 基
 *   2. SKU：后端 spec 是 JSON 字符串，小程序整套 SKU 逻辑建立在 '值1|值2' 的 skuKey 上
 *   3. 商品：后端列表是扁平 SKU 且不带分类，小程序是 SPU 粒度
 *   4. id：后端是 19 位雪花数，超出 JS 安全整数，本地一律 hash53 派生
 *   5. 缺失字段：sales / galleryImages / detailImages / detail / pointsUsed / freight
 *      后端没有，但页面无保护地读它们（detail.wxml 会对 goods.detail 做 wx:for，
 *      review.js:98 会取 g.galleryImages[2]），必须补成正确的类型
 */
const { hash53 } = require('./ids')

// ---------- 时间 ----------

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}

function formatTime(date) {
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
  )
}

/**
 * 后端 LocalDateTime → 本地 'YYYY-MM-DD HH:mm:ss'
 * 兼容三种序列化形态：
 *   ISO 字符串 '2026-10-26T12:00:00'（Boot 默认，write-dates-as-timestamps=false）
 *   数组 [2026,10,26,12,0,0]（若哪天开了 timestamps 序列化）
 *   已是本地格式的串
 */
function parseLocalDateTime(v) {
  if (v === null || v === undefined || v === '') return ''
  if (Array.isArray(v)) {
    const d = new Date(Number(v[0]) || 1970, (Number(v[1]) || 1) - 1, Number(v[2]) || 1,
      Number(v[3]) || 0, Number(v[4]) || 0, Number(v[5]) || 0)
    return formatTime(d)
  }
  const s = String(v).trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/)
  if (m) return m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + (m[6] || '00')
  return s
}

// 本地时间串 → 毫秒时间戳（解析失败返回 0）
function dateTimeToMs(v) {
  const s = parseLocalDateTime(v)
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/)
  if (!m) return 0
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6])).getTime()
}

// ---------- 订单状态：后端 0 基 ↔ 小程序 1 基 ----------
// 后端：0待支付 1已支付 2已发货 3已完成 4已关闭(超时) 5已取消(未付前主动) 6退款中 7已退款
// 小程序：1待付款 2待发货 3待收货 4已完成 5已取消 6售后中 7已退款
const BE2FE = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 5, 6: 6, 7: 7 }

// 小程序 → 后端查询码。5（已取消）在后端是两个码，所以是数组
const FE2BE = { 1: [0], 2: [1], 3: [2], 4: [3], 5: [4, 5], 6: [6], 7: [7] }

// 后端状态码 → 小程序状态码；未知码回落到「待付款」之外最保守的 1，避免整列表崩掉
function beStatusToFe(status) {
  const n = Number(status)
  return BE2FE[n] === undefined ? 1 : BE2FE[n]
}

// 小程序 tab key → 后端 status 查询码数组（'all'/'refund' 返回空数组表示不带 status 参数）
function feStatusQuery(key) {
  if (key === 'refund') return [6, 7]
  const arr = FE2BE[Number(key)]
  return arr ? arr.slice() : []
}

// ---------- 规格：后端 spec JSON 串 ↔ 小程序 skuKey ----------

// spec JSON 串 → 对象；畸形返回 null
function parseSpecJson(specJson) {
  if (!specJson) return null
  if (typeof specJson === 'object') return specJson
  try {
    const o = JSON.parse(specJson)
    return o && typeof o === 'object' ? o : null
  } catch (e) {
    return null
  }
}

/**
 * '{"颜色":"曜石黑","存储":"128G"}' → '曜石黑|128G'
 * 这是整套 SKU 逻辑的地基：getSku / specText / sku-sheet._calc / 购物车 key 都用 '值|值'。
 * 依赖 JSON 键的插入顺序 —— JS 对「非数字样式」的键保序，但 '128' 这类数字样式键会被
 * 引擎重排到最前。若后端出现数字样式的规格名，这里与 sku-sheet 的拼接会不一致（已知限制）。
 */
function specJsonToSkuKey(specJson) {
  const o = parseSpecJson(specJson)
  if (!o) return ''
  return Object.keys(o).map(k => o[k]).join('|')
}

// '{"颜色":"曜石黑","存储":"128G"}' → '曜石黑 / 128G'（与 mock.specText 的展示格式一致）
function specKeyToText(specJson) {
  const o = parseSpecJson(specJson)
  if (!o) return ''
  return Object.keys(o).map(k => o[k]).join(' / ')
}

// 由 SKU 列表反推规格维度 [{name, values[]}]；值顺序决定 sku-sheet 的默认选中项
function deriveSpecs(skus) {
  const names = []
  const values = []
  ;(skus || []).forEach(s => {
    const o = parseSpecJson(s.spec)
    if (!o) return
    Object.keys(o).forEach((k, i) => {
      if (names[i] === undefined) names[i] = k
      if (values[i] === undefined) values[i] = []
      if (values[i].indexOf(o[k]) < 0) values[i].push(o[k])
    })
  })
  return names.map((n, i) => ({ name: n, values: values[i] }))
}

// ---------- 分类 ----------

// 后端分类名 → 本地分类 slug（命中则沿用本地图标与首页筛选体验）
const CATEGORY_SLUG = {
  手机数码: 'digital',
  服饰鞋包: 'apparel',
  家用电器: 'appliance',
  美妆个护: 'beauty',
  食品生鲜: 'food',
  运动户外: 'sports'
}
const CATEGORY_ICON = {
  手机数码: '📱',
  服饰鞋包: '👕',
  家用电器: '🌀',
  美妆个护: '💄',
  食品生鲜: '🍎',
  运动户外: '🏀'
}

// 后端分类 → 本地分类（未知分类给 'c{id}' slug + 通用图标，保证筛选仍可用）
function toLocalCategory(dto) {
  const id = Number(dto.id)
  const name = dto.name || ('分类' + id)
  return {
    id: CATEGORY_SLUG[name] || ('c' + id),
    name,
    icon: CATEGORY_ICON[name] || '🏷️',
    serverId: String(dto.id)
  }
}

// 后端分类列表 → 本地分类列表（首项固定为「全部」）
function toLocalCategories(list) {
  const all = [{ id: 'all', name: '全部', icon: '🏠' }]
  return all.concat((list || []).map(toLocalCategory))
}

// ---------- 商品：扁平 SKU + SPU 详情 → 本地 SPU 粒度商品 ----------

// 后端无 emoji 字段，按 id 稳定分配一个兜底图标
const EMOJI_POOL = ['🛍️', '📦', '🎁', '🧴', '🎧', '👟', '🧥', '⌚', '🥤', '🎒', '🧘', '💄', '🍎', '🌀', '📱']

function emojiFor(key) {
  return EMOJI_POOL[hash53(key) % EMOJI_POOL.length]
}

// 与 mock.js 的图片生成保持同款（picsum 种子图），保证轮播与详情大图照常渲染
function picsum(seed, n, w, h) {
  const out = []
  for (let i = 1; i <= n; i++) {
    out.push('https://picsum.photos/seed/' + seed + '-' + i + '/' + w + '/' + h)
  }
  return out
}

// 后端种子图指向的假域名（sql/05-data-init.sql 里的 img.example.com 解析不了）。
// 这类 URL 会让商品卡片渲染一个空图元素盖住 emoji，所以统一过滤成空串，
// 让卡片回落到 emoji 兜底；真图（自建 CDN / 对象存储）仍然照常使用。
const PLACEHOLDER_IMAGE_HOSTS = ['img.example.com', 'example.com']

function usableImage(url) {
  if (!url) return ''
  const s = String(url)
  for (let i = 0; i < PLACEHOLDER_IMAGE_HOSTS.length; i++) {
    if (s.indexOf(PLACEHOLDER_IMAGE_HOSTS[i]) > -1) return ''
  }
  return s
}

/**
 * SpuDetailDTO + 该 SPU 的 SKU 列表 → 本地商品对象
 * opts: { slugById: { [categoryId]: slug }, iconByName: { [name]: icon } }（可选）
 */
function buildGoodsFromSkuDtos(spu, skus, opts) {
  const o = opts || {}
  const s = spu || {}
  const list = (skus || []).slice().sort((a, b) => Number(a.id) - Number(b.id))
  const slugById = o.slugById || {}
  const catId = s.categoryId
  const category = slugById[catId] || CATEGORY_SLUG[s.categoryName] || ('c' + catId)

  // 展示价取最低价 SKU；划线价取该 SKU 的 originalPrice
  let cheapest = null
  list.forEach(sku => {
    const p = Number(sku.price)
    if (isNaN(p)) return
    if (!cheapest || p < Number(cheapest.price)) cheapest = sku
  })
  const price = cheapest ? Number(cheapest.price) : 0
  const orig = cheapest ? Number(cheapest.originalPrice) : 0

  const stock = list.reduce((sum, sku) => sum + (Number(sku.stock) || 0), 0)
  const detailText = s.detail ? String(s.detail) : ''
  const paragraphs = detailText ? detailText.split(/\n+/).filter(t => t.trim()) : []

  return {
    id: hash53(s.id),
    spuId: String(s.id),
    title: s.spuName || (list[0] && list[0].spuName) || '',
    category,
    emoji: emojiFor(s.id),
    image: usableImage(s.mainImage || (list[0] && list[0].image)),
    desc: detailText,
    price,
    originalPrice: orig > 0 ? orig : price,
    sales: 0,                       // 后端没有销量字段
    stock,
    tags: [],
    brand: s.brand || '',
    specs: deriveSpecs(list),
    skus: list.map(sku => ({
      key: specJsonToSkuKey(sku.spec),
      price: Number(sku.price),
      stock: Number(sku.stock) || 0,
      skuId: String(sku.id),        // 字符串：雪花 id 不能进 Number
      skuName: sku.skuName || '',
      spec: specKeyToText(sku.spec)
    })),
    // 以下三个必须是数组：detail.wxml 对 detail 做 wx:for（字符串会逐字符渲染），
    // review.js:98 取 galleryImages[2]，undefined 会在 onLaunch 抛错
    galleryImages: picsum('shop-gallery-' + s.id, 4, 750, 750),
    detailImages: picsum('shop-detail-' + s.id, 4, 750, 1000),
    detail: paragraphs.length ? paragraphs : (s.brand ? ['品牌：' + s.brand] : ['暂无图文详情'])
  }
}

// ---------- 购物车 ----------

// CartItemDTO → 本地购物车条目（本地条目形状见 utils/cart.js 的 normalize）
function cartItemDtoToLocal(dto, goods) {
  const d = dto || {}
  const skuKey = specJsonToSkuKey(d.spec)
  return {
    id: goods ? goods.id : hash53('sku' + d.skuId),
    title: goods ? goods.title : (d.skuName || ''),
    emoji: goods ? goods.emoji : '🛍️',
    image: usableImage(d.image) || (goods && goods.image) || '',
    price: Number(d.price),
    count: Number(d.quantity) || 0,
    selected: true,
    skuKey,
    spec: specKeyToText(d.spec),
    skuId: String(d.skuId),
    serverId: String(d.id)
  }
}

// ---------- 优惠券 ----------

const COUPON_STATUS = { 0: 0, 1: 1, 2: 1, 3: 2 }   // 后端 1锁定 视同已使用；3过期 → 2已过期

// UserCouponDTO → 本地券（本地券形状见 utils/coupon.js 顶部注释）
function userCouponDtoToLocal(dto) {
  const d = dto || {}
  const type = Number(d.couponType) || 0
  const rate = Number(d.discountRate) || 0
  const threshold = Number(d.thresholdAmount) || 0
  let amount = Number(d.discountAmount) || 0
  let desc = threshold > 0 ? ('满 ' + threshold + ' 元可用') : '无门槛，全场通用'
  if (type === 1) {
    // 折扣券：本地模型只有「固定抵扣金额」，amount 需在结算时按金额换算（见 utils/api/coupon.js）
    amount = 0
    desc = rate > 0 ? ((rate * 10).toFixed(1).replace(/\.0$/, '') + ' 折') : '折扣券'
  }
  return {
    id: hash53('uc' + d.id),
    serverId: String(d.id),
    couponId: String(d.couponId),
    // tid 统一指向模板 id，让 utils/coupon.js 的 hasClaimed(tid) 两种模式共用一套判断
    tid: d.couponId === undefined || d.couponId === null ? '' : String(d.couponId),
    type,
    rate,
    title: d.couponName || '',
    amount,
    minAmount: threshold,
    desc,
    status: COUPON_STATUS[Number(d.status)] === undefined ? 0 : COUPON_STATUS[Number(d.status)],
    orderNo: d.orderNo || '',
    receiveTime: dateTimeToMs(d.getTime),
    expireTime: dateTimeToMs(d.expireTime)
  }
}

// ---------- 收货地址 ----------

// AddressDTO → 本地地址（本地形状见 utils/address.js）
function toLocalAddress(dto) {
  const d = dto || {}
  const region = [d.province, d.city, d.district].filter(Boolean)
  return {
    id: hash53('ad' + d.id),
    serverId: String(d.id),
    name: d.receiverName || '',
    phone: d.receiverPhone || '',
    region,
    regionText: region.join(' '),
    detail: d.detailAddress || '',
    isDefault: Number(d.isDefault) === 1
  }
}

function toLocalAddresses(list) {
  return (list || []).map(toLocalAddress)
}

/**
 * 本地地址 → AddressDTO（提交给后端）
 * id 一律以**字符串**回传：后端字段是 Long，19 位雪花数用 JSON 数字会丢精度，
 * Jackson 能把字符串强转成 Long，所以字符串是安全形态。
 */
function addressToDto(local) {
  const a = local || {}
  const region = a.region || []
  return {
    id: a.serverId || undefined,
    receiverName: a.name || '',
    receiverPhone: a.phone || '',
    province: region[0] || '',
    city: region[1] || '',
    district: region[2] || '',
    detailAddress: a.detail || '',
    isDefault: a.isDefault ? 1 : 0
  }
}

// ---------- 订单 ----------

/**
 * OrderDTO → 本地订单（本地订单形状见 utils/mock.js 顶部注释）
 * lookup: { goodsForSkuId(skuId) → 本地商品 | null }
 * opts:   { payTimeoutMs }
 */
function mirrorFromServer(dto, lookup, opts) {
  const d = dto || {}
  const o = opts || {}
  const find = (lookup && lookup.goodsForSkuId) || (() => null)

  const items = (d.items || []).map(it => {
    const goods = find(it.skuId)
    return {
      id: goods ? goods.id : hash53('sku' + it.skuId),
      skuId: String(it.skuId),                              // 下单回传后端必需
      title: it.skuName || (goods && goods.title) || '',
      spuName: goods ? goods.title : '',                    // 订单搜索用（filterOrders 增量匹配它）
      emoji: goods ? goods.emoji : '🛍️',
      image: usableImage(it.image) || (goods && goods.image) || '',
      price: Number(it.price),
      count: Number(it.quantity) || 0,
      skuKey: specJsonToSkuKey(it.spec),
      spec: specKeyToText(it.spec),
      totalAmount: Number(it.totalAmount) || 0
    }
  })

  const createdMs = dateTimeToMs(d.createdTime)
  const status = Number(d.status)
  const payTimeoutMs = o.payTimeoutMs || 0

  return {
    id: hash53(d.orderNo),                                  // 绝不用雪花 id 当本地 key
    orderNo: d.orderNo || '',
    createTime: parseLocalDateTime(d.createdTime),
    status: beStatusToFe(status),
    items,
    goodsAmount: Number(d.totalAmount) || 0,
    freight: 0,                                             // 后端没有运费字段
    couponId: hash53('uc' + d.userCouponId),                // 与券的本地 id 同源，0 时无意义
    couponAmount: Number(d.discountAmount) || 0,
    pointsUsed: 0,
    pointsAmount: 0,
    totalPrice: Number(d.payAmount) || 0,                   // 以服务端 payAmount 为准，绝不自算
    totalCount: items.reduce((s, i) => s + i.count, 0),
    address: parseAddressSnapshot(d.addressSnapshot),
    remark: '',
    payDeadline: status === 0 && payTimeoutMs ? createdMs + payTimeoutMs : 0,
    stockDeducted: status >= 1,
    payTime: parseLocalDateTime(d.payTime),
    shipTime: parseLocalDateTime(d.deliveryTime),            // 命名映射：后端 deliveryTime → 本地 shipTime
    finishTime: parseLocalDateTime(d.confirmTime),           // 后端 confirmTime → 本地 finishTime
    cancelTime: parseLocalDateTime(d.closeTime),             // 后端 closeTime → 本地 cancelTime
    paymentNo: d.paymentNo || '',                           // 仅下单响应有；靠合并保护跨刷新留存
    serverStatus: status,
    statusDesc: d.statusDesc || '',
    _serverId: d.id === undefined || d.id === null ? '' : String(d.id),
    _mirrored: true
  }
}

/**
 * addressSnapshot 是**JSON 字符串**，且秒杀单为 null，必须容错
 * （OrderService 里秒杀建单传的是 address=null）
 */
function parseAddressSnapshot(s) {
  if (!s) return null
  let a = s
  if (typeof s === 'string') {
    try {
      a = JSON.parse(s)
    } catch (e) {
      return null
    }
  }
  if (!a || typeof a !== 'object') return null
  const region = [a.province, a.city, a.district].filter(Boolean)
  return {
    name: a.receiverName || '',
    phone: a.receiverPhone || '',
    region,
    regionText: region.join(' '),
    detail: a.detailAddress || '',
    isDefault: Number(a.isDefault) === 1
  }
}

// 服务端给不出值（undefined/null/''/0/空数组）时，这几项一律以服务端为准，不做保留
const MERGE_EXCLUDE = { status: true, serverStatus: true, payDeadline: true, stockDeducted: true }

function isEmptyValue(v) {
  return v === undefined || v === null || v === '' || v === 0 ||
    (Array.isArray(v) && v.length === 0)
}

/**
 * 镜像合并：把服务端来的订单合并进本地已有记录
 *
 * 规则一：服务端字段优先；但**服务端给不出值的字段保留本地值**
 *        （paymentNo / remark / pointsUsed / agentId / refund* / pickupCode 等本地专有字段
 *          在 GET /order/{orderNo} 的响应里根本不存在，不保留就会被每次刷新抹掉）
 * 规则二：本地演示已把订单推进到 6/7（售后中/已退款）时，服务端不得把 status 覆盖回去，
 *        否则「申请售后 → 显示售后中 → 下次刷新被打回」——这是本方案最可能出的可见 bug
 */
function mergeMirror(existing, mirrored) {
  if (!existing) return mirrored
  if (!mirrored) return existing
  const out = Object.assign({}, existing, mirrored)
  Object.keys(existing).forEach(k => {
    if (MERGE_EXCLUDE[k]) return
    if (k.charAt(0) === '_' && k !== '_local' && k !== '_mirrored') return
    if (isEmptyValue(mirrored[k]) && !isEmptyValue(existing[k])) out[k] = existing[k]
  })
  if (existing._localStatusOverride) {
    out.status = existing.status
    out.serverStatus = existing.serverStatus
  }
  return out
}

module.exports = {
  // 时间
  pad,
  formatTime,
  parseLocalDateTime,
  dateTimeToMs,
  // 订单状态
  BE2FE,
  FE2BE,
  beStatusToFe,
  feStatusQuery,
  // 规格
  parseSpecJson,
  specJsonToSkuKey,
  specKeyToText,
  deriveSpecs,
  // 分类
  CATEGORY_SLUG,
  CATEGORY_ICON,
  toLocalCategory,
  toLocalCategories,
  // 商品
  EMOJI_POOL,
  emojiFor,
  picsum,
  PLACEHOLDER_IMAGE_HOSTS,
  usableImage,
  buildGoodsFromSkuDtos,
  // 购物车
  cartItemDtoToLocal,
  // 券
  COUPON_STATUS,
  userCouponDtoToLocal,
  // 地址
  toLocalAddress,
  toLocalAddresses,
  addressToDto,
  // 订单
  mirrorFromServer,
  parseAddressSnapshot,
  mergeMirror
}
