/**
 * 订单的网络层 + 镜像写入（remote 模式的核心）
 *
 * 两件事同时发生：
 *   1. 与后端打交道：下单 / 订单列表 / 订单详情 / 取消 / 确认收货 / 支付回调
 *   2. 把拿到的服务端订单一律**镜像**写入本地 orderList（utils/mock.js 的 upsertOrder），
 *      让本地专有能力（售后/评价/物流/积分抵扣）继续工作 —— 见 README「远程模式说明」
 *
 * 三个后端细节必须在这里处理：
 *   - POST /order/create 强制 X-Idempotency-Key；键在「一次提交意图」内复用，
 *     重复提交（500「请勿重复提交」）不弹提示，改为拉取已存在的订单并采纳
 *   - 支付成功后订单状态由 RocketMQ **异步**驱动，回调返回时订单还没变 → 必须轮询
 *   - GET /order/{orderNo} 的响应**不含 paymentNo**，靠 upsertOrder 的合并保护留存
 */
const requestModule = require('../request')
const request = requestModule.request
const toast = requestModule.toast
const config = require('../config')
const adapters = require('./adapters')
const catalog = require('./catalog')

const POLL_TIMES = 5
const POLL_INTERVAL = 400

// 幂等键：一次「提交订单」意图生成一次
function newIdempotencyKey() {
  return 'mp' + Date.now() + Math.random().toString(36).slice(2, 10)
}

function mirror(dto) {
  // data 可能是 null（Result.ok() 无参、或订单不存在）：不能让它造出一条空订单
  if (!dto || !dto.orderNo) return null
  const mock = require('../mock')
  return mock.upsertOrder(adapters.mirrorFromServer(dto, {
    goodsForSkuId: skuId => catalog.goodsForSkuId(skuId)
  }, {
    payTimeoutMs: (config.PAY_TIMEOUT_MINUTES || 30) * 60 * 1000
  }))
}

function isDuplicateSubmit(err) {
  return !!(err && err.code === 500 && String(err.msg || '').indexOf('重复提交') > -1)
}

/**
 * 幂等键已被消费：不提示，改拉订单列表采纳已存在的那条
 * 判定依据：2 分钟内创建、金额与本次一致的最新订单
 */
function adoptExisting(expectedAmount) {
  return getMyOrders({ statusKey: 'all', size: 50 }).then(() => {
    const mock = require('../mock')
    const list = mock.readMirroredOrders()
    const now = Date.now()
    const fresh = list.filter(o => {
      const t = Date.parse((o.createTime || '').replace(/-/g, '/'))
      return t && now - t < 2 * 60 * 1000
    })
    const exact = fresh.filter(o => !expectedAmount || Math.abs(Number(o.totalPrice) - Number(expectedAmount)) < 0.01)
    return (exact[0] || fresh[0] || null)
  })
}

/**
 * 解析条目对应的后端 skuId
 * 立即购买链路带来的条目是商品快照（只有 id + skuKey），没有 skuId，
 * 这里按「本地商品 id + skuKey」回目录反查
 */
function resolveSkuId(item) {
  if (item.skuId) return String(item.skuId)
  const goods = catalog.getById(item.id)
  if (!goods) return ''
  const sku = (goods.skus || []).find(s => s.key === (item.skuKey || ''))
  return sku && sku.skuId ? String(sku.skuId) : ''
}

/**
 * 创建订单
 * input: {
 *   items: [{ skuId?, id, skuKey, count }],
 *   addressId,              // 后端地址 id（字符串）
 *   userCouponId,           // 后端用户券 id（字符串，可选）
 *   idempotencyKey,         // 可选，重试时复用同一个
 *   expectAmount,           // 可选，幂等冲突时用于匹配已存在的订单
 *   local: { remark, pointsUsed, pointsAmount, deliveryMode, storeId, storeName, agentId, groupBuyId, ... }
 *                           // 后端没有的字段，写进镜像供本地功能使用
 * }
 * 返回 Promise<本地形态订单>
 */
function createOrder(input) {
  const o = input || {}
  const key = o.idempotencyKey || newIdempotencyKey()
  const missing = []
  const items = (o.items || []).map(it => {
    const skuId = resolveSkuId(it)
    if (!skuId) missing.push(it.title || it.id)
    return {
      skuId: skuId,                             // 字符串回传，避免雪花 id 精度问题
      quantity: it.count || it.quantity || 1
    }
  }).filter(it => it.skuId)

  if (!items.length || missing.length) {
    const err = { code: -1, msg: missing.length ? ('无法下单：缺少规格信息（' + missing.join('、') + '）') : '没有可下单的商品' }
    toast(err.msg)
    return Promise.reject(err)
  }

  const body = { addressId: o.addressId, items }
  if (o.userCouponId) body.userCouponId = o.userCouponId

  return request('/order/create', {
    method: 'POST',
    data: body,
    header: { 'X-Idempotency-Key': key },
    silent: true
  }).then(dto => {
    if (!dto || !dto.orderNo) throw { code: -1, msg: '下单响应异常' }
    const rec = mirror(dto)
    // 本地附加字段（备注/积分/门店等）：显式写入，覆盖服务端给不出值的部分
    if (o.local && Object.keys(o.local).length) {
      const mock = require('../mock')
      return mock.upsertOrder(Object.assign({}, rec, o.local, { _mirrored: true, id: rec.id }))
    }
    return rec
  }).catch(err => {
    if (isDuplicateSubmit(err)) {
      return adoptExisting(o.expectAmount)
    }
    toast(err && err.msg)
    throw err
  })
}

/**
 * 我的订单（拉取 + 镜像）
 * statusKey: 'all' | 1..7 | 'refund'；后端「已取消」是两个状态码，会自动发两次请求
 * 返回 Promise<{ list, total }>，list 是**拉取后的完整镜像列表**，
 * 页面再按 tab/关键词用 mock.filterOrders 做客户端过滤（后端没有关键词过滤）
 */
function getMyOrders(opts) {
  const o = opts || {}
  const size = o.size || 100
  const codes = adapters.feStatusQuery(o.statusKey)
  const queries = codes.length ? codes : [null]

  return Promise.all(queries.map(code => {
    const query = { page: o.page || 1, size: size }
    if (code !== null) query.status = code
    return request('/order/my', { query: query, silent: true, retry: 0 }).catch(() => ({ list: [] }))
  })).then(pages => {
    let count = 0
    pages.forEach(p => {
      const rows = (p && p.list) || []
      count += rows.length
      rows.forEach(dto => mirror(dto))
    })
    const mock = require('../mock')
    const list = mock.readMirroredOrders()
    return { list: list, total: list.length, fetched: count }
  })
}

// 订单详情（拉取 + 镜像）
function getOrderDetail(orderNo) {
  return request('/order/' + orderNo, { silent: true, retry: 0 }).then(dto => mirror(dto))
}

/**
 * 支付成功后轮询订单状态
 * 后端在 /pay/mock-callback 返回后才由 MQ 消费者把订单推进到「已支付」，
 * 所以回调成功 ≠ 订单已支付，必须轮询（真环境里这个间隔通常是几百毫秒）
 */
function pollOrder(orderNo) {
  let tries = 0
  function attempt() {
    tries++
    return getOrderDetail(orderNo).then(rec => {
      // serverStatus 0 = 待支付；变了就说明已被推进
      if (rec && rec.serverStatus !== 0) return rec
      if (tries >= POLL_TIMES) return rec
      return new Promise(resolve => {
        setTimeout(() => resolve(attempt()), POLL_INTERVAL)
      })
    }).catch(() => {
      if (tries >= POLL_TIMES) return null
      return new Promise(resolve => {
        setTimeout(() => resolve(attempt()), POLL_INTERVAL)
      })
    })
  }
  return attempt()
}

/**
 * 取支付单号
 * GET /order/{orderNo} 的响应里**没有** paymentNo（只有下单响应有），跨会话后再支付
 * 一条旧的待付款订单就取不到，此时用 GET /pay/{orderNo} 补（PaymentDTO.paymentNo）
 */
function resolvePaymentNo(order) {
  if (order && order.paymentNo) return Promise.resolve(order.paymentNo)
  if (!order || !order.orderNo) return Promise.resolve('')
  return request('/pay/' + order.orderNo, { silent: true, retry: 0 })
    .then(dto => (dto && dto.paymentNo) || '')
    .catch(() => '')
}

/**
 * 支付（remote 模式）
 * 拿不到支付单号的订单（本地营销模块下的单）退回本地模拟支付
 * 返回 Promise<boolean>
 */
function payOrder(order) {
  const mock = require('../mock')
  if (!order) return Promise.resolve(false)
  return resolvePaymentNo(order).then(paymentNo => {
    if (!paymentNo) return !!mock.payOrder(order.id)
    // 把支付单号写回镜像，后续支付不必再查一次
    mock.upsertOrder(Object.assign({}, order, { paymentNo: paymentNo }))
    return request('/pay/mock-callback/' + paymentNo, {
      method: 'POST',
      auth: false,
      silent: true,
      retry: 0
    }).then(() => pollOrder(order.orderNo))
      .then(() => true)
  })
}

// 取消订单（后端会释放库存与券）
function cancelOrder(order) {
  if (!order || !order.orderNo) return Promise.resolve(null)
  return request('/order/' + order.orderNo + '/cancel', { method: 'POST' })
    .then(() => getOrderDetail(order.orderNo))
}

// 确认收货
function confirmOrder(order) {
  if (!order || !order.orderNo) return Promise.resolve(null)
  return request('/order/' + order.orderNo + '/confirm', { method: 'POST' })
    .then(() => getOrderDetail(order.orderNo))
}

// 同步读镜像（订单页 tab/搜索用，不触发网络）
function readMyOrdersSync(statusKey, kw) {
  const mock = require('../mock')
  return mock.filterOrders(mock.readMirroredOrders(), statusKey, kw)
}

/**
 * 超时关单
 * remote 模式必须返回 0 —— 关单是后端 RocketMQ 延迟消息 + 定时任务的职责
 * （后端会置为 CLOSED，本地再跑一遍会和服务端打架）
 * 保留这个函数是为了让三个调用点不必改（mock 模式行为完全不变）
 */
function expireLocal() {
  if (require('./index').isRemote('order')) return 0
  return require('../mock').cancelExpiredOrders()
}

module.exports = {
  newIdempotencyKey,
  createOrder,
  getMyOrders,
  getOrderDetail,
  payOrder,
  cancelOrder,
  confirmOrder,
  pollOrder,
  readMyOrdersSync,
  expireLocal
}
