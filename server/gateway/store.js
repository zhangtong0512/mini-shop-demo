/**
 * 存根网关的内存状态与业务助手
 *
 * id 策略（重要）：种子数据的 id 与 sql/05-data-init.sql 一致（101/1001/5001 这类小数字），
 * 而**运行时新建**的实体（订单/支付/地址/用户券）用 19 位 id —— 和后端雪花 id 同量级，
 * 这样客户端「雪花 id 精度」那套处理才会被真正跑到。
 * 19 位 id 在 JS 里存成字符串（Number 装不下），输出 JSON 时再按 Java Long 的形态还原成裸数字
 * （见 router.js 的 longAsString 选项）。
 */
const createSeed = require('./seed')

const ID_PREFIX = '1900000000000'   // 13 位 + 6 位序号 = 19 位

let state = createSeed()

function reset() {
  state = createSeed()
}

function get() {
  return state
}

// 运行时 id：19 位字符串，同量级于雪花 id
function nextId() {
  state.seg++
  return ID_PREFIX + String(100000 + state.seg)
}

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}

// 后端 LocalDateTime 的序列化形态：'2026-10-26T12:00:00'（无时区）
function localDateTime(ms) {
  const d = new Date(ms === undefined ? Date.now() : ms)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
}

function nowIso() {
  return localDateTime(Date.now())
}

// ---------- 用户 ----------

function findUserById(id) {
  const key = String(id)
  return state.users.find(u => String(u.id) === key) || null
}

function findUserByName(username) {
  return state.users.find(u => u.username === username) || null
}

function findUserByOpenid(openid) {
  return state.users.find(u => u.openid && u.openid === openid) || null
}

// ---------- 商品 / 库存 ----------

function findSku(skuId) {
  const key = String(skuId)
  return state.skus.find(s => String(s.id) === key) || null
}

function findSpu(spuId) {
  const key = String(spuId)
  return state.spus.find(s => String(s.id) === key) || null
}

function stockOf(skuId) {
  const n = state.stock[String(skuId)]
  return n === undefined ? 0 : n
}

function deductStock(skuId, qty) {
  const key = String(skuId)
  const left = stockOf(key)
  if (left < qty) return false
  state.stock[key] = left - qty
  return true
}

function restoreStock(skuId, qty) {
  const key = String(skuId)
  state.stock[key] = stockOf(key) + qty
}

// ---------- 优惠券 ----------

function findCouponTemplate(couponId) {
  const key = String(couponId)
  return state.couponTemplates.find(c => String(c.id) === key) || null
}

function findUserCoupon(userCouponId) {
  const key = String(userCouponId)
  return state.userCoupons.find(c => String(c.id) === key) || null
}

// 券在当前金额下的抵扣额；不满足门槛返回 null（对应后端 CouponService.usableFor）
function couponDiscount(template, amount) {
  if (!template) return null
  const threshold = Number(template.thresholdAmount) || 0
  if (amount < threshold) return null
  if (Number(template.couponType) === 1) {
    const rate = Number(template.discountRate) || 0
    if (!rate) return null
    return Math.round(amount * (1 - rate) * 100) / 100
  }
  return Math.min(Number(template.discountAmount) || 0, amount)
}

// ---------- 订单 ----------

function findOrder(orderNo) {
  return state.orders.find(o => o.orderNo === orderNo) || null
}

function findPaymentByNo(paymentNo) {
  return state.payments.find(p => p.paymentNo === paymentNo) || null
}

function findPaymentByOrder(orderNo) {
  return state.payments.find(p => p.orderNo === orderNo) || null
}

// 惰性关单：对应后端 OrderTimeoutJob（每分钟扫一次，超时置 CLOSED）
const ORDER_TIMEOUT_MS = 30 * 60 * 1000

function closeExpiredOrders() {
  const now = Date.now()
  let closed = 0
  state.orders.forEach(o => {
    if (o.status !== 0) return
    const created = Date.parse(o.createdTime.replace(/-/g, '/').replace('T', ' '))
    if (!created || now - created < ORDER_TIMEOUT_MS) return
    o.status = 4
    o.closeTime = nowIso()
    o.items.forEach(it => restoreStock(it.skuId, it.quantity))
    if (o.userCouponId) {
      const uc = findUserCoupon(o.userCouponId)
      if (uc && uc.status === 1) uc.status = 0
    }
    const pay = findPaymentByOrder(o.orderNo)
    if (pay && pay.status === 0) pay.status = 4
    closed++
  })
  return closed
}

const ORDER_STATUS_DESC = {
  0: '待支付',
  1: '已支付',
  2: '已发货',
  3: '已完成',
  4: '已关闭',
  5: '已取消',
  6: '退款中',
  7: '已退款'
}

// ---------- DTO 组装（字段名与 mall-api 的 DTO 保持一致） ----------

function addressDto(a) {
  if (!a) return null
  return {
    id: a.id, userId: a.userId, receiverName: a.receiverName, receiverPhone: a.receiverPhone,
    province: a.province, city: a.city, district: a.district, detailAddress: a.detailAddress,
    isDefault: a.isDefault
  }
}

function skuDto(s) {
  if (!s) return null
  return {
    id: s.id, spuId: s.spuId, spuName: s.spuName, skuName: s.skuName, spec: s.spec,
    price: s.price, originalPrice: s.originalPrice, image: s.image,
    stock: stockOf(s.id), status: s.status
  }
}

function spuDetailDto(spu) {
  if (!spu) return null
  const cat = state.categories.find(c => String(c.id) === String(spu.categoryId))
  return {
    id: spu.id, categoryId: spu.categoryId, categoryName: cat ? cat.name : '',
    spuName: spu.spuName, mainImage: spu.mainImage, detail: spu.detail, brand: spu.brand,
    status: spu.status,
    skus: state.skus.filter(s => String(s.spuId) === String(spu.id)).map(skuDto)
  }
}

function cartItemDto(item) {
  const sku = findSku(item.skuId)
  return {
    id: item.id,
    userId: item.userId,
    skuId: item.skuId,
    skuName: sku ? sku.skuName : '',
    image: sku ? sku.image : '',
    price: sku ? sku.price : 0,     // 与后端一致：下单时以 SKU 现价为准
    spec: sku ? sku.spec : '',
    quantity: item.quantity,
    checked: item.checked
  }
}

function userCouponDto(uc) {
  const tpl = findCouponTemplate(uc.couponId) || {}
  return {
    id: uc.id, userId: uc.userId, couponId: uc.couponId,
    couponName: tpl.couponName || '', couponType: tpl.couponType,
    thresholdAmount: tpl.thresholdAmount, discountAmount: tpl.discountAmount,
    discountRate: tpl.discountRate, status: uc.status, orderNo: uc.orderNo || '',
    getTime: uc.getTime, useTime: uc.useTime || null, expireTime: tpl.endTime ? localDateTime(tpl.endTime) : uc.expireTime
  }
}

function orderItemDto(it) {
  return {
    id: it.id, orderId: it.orderId, orderNo: it.orderNo, skuId: it.skuId, skuName: it.skuName,
    spec: it.spec, image: it.image, price: it.price, quantity: it.quantity, totalAmount: it.totalAmount
  }
}

/**
 * OrderDTO
 * withPaymentNo: 只有**下单响应**带 paymentNo —— 后端就这么设计的：
 *   OrderService.toDTO 根本不 set paymentNo，只有下单链路单独补上；
 *   而且后端没配 @JsonInclude(NON_NULL)，所以列表/详情里是 `"paymentNo": null`（字段在、值为 null）。
 *   客户端因此需要「合并保护」，否则下次刷新会把它覆盖成空（诚实照抄，不做善意的补齐）
 */
function orderDto(order, opts) {
  const o = opts || {}
  return {
    id: order.id,
    orderNo: order.orderNo,
    userId: order.userId,
    totalAmount: order.totalAmount,
    discountAmount: order.discountAmount,
    payAmount: order.payAmount,
    userCouponId: order.userCouponId || null,
    paymentNo: o.withPaymentNo ? order.paymentNo : null,
    status: order.status,
    statusDesc: ORDER_STATUS_DESC[order.status] || '',
    payType: order.payType,
    source: order.source,
    addressSnapshot: order.addressSnapshot,
    items: state.orderItems.filter(it => it.orderNo === order.orderNo).map(orderItemDto),
    payTime: order.payTime || null,
    deliveryTime: order.deliveryTime || null,
    confirmTime: order.confirmTime || null,
    closeTime: order.closeTime || null,
    createdTime: order.createdTime
  }
}

function paymentDto(p) {
  if (!p) return null
  return {
    paymentNo: p.paymentNo, orderNo: p.orderNo, userId: p.userId, amount: p.amount,
    payType: p.payType, status: p.status, txnId: p.txnId || null,
    notifyTime: p.notifyTime || null, createdTime: p.createdTime
  }
}

// 把地址转成 addressSnapshot（后端存的是 JSON 字符串）
function addressSnapshot(a) {
  if (!a) return null
  return JSON.stringify({
    receiverName: a.receiverName, receiverPhone: a.receiverPhone,
    province: a.province, city: a.city, district: a.district,
    detailAddress: a.detailAddress, isDefault: a.isDefault
  })
}

module.exports = {
  reset,
  get,
  nextId,
  localDateTime,
  nowIso,
  findUserById,
  findUserByName,
  findUserByOpenid,
  findSku,
  findSpu,
  stockOf,
  deductStock,
  restoreStock,
  findCouponTemplate,
  findUserCoupon,
  couponDiscount,
  findOrder,
  findPaymentByNo,
  findPaymentByOrder,
  closeExpiredOrders,
  ORDER_TIMEOUT_MS,
  ORDER_STATUS_DESC,
  addressDto,
  skuDto,
  spuDetailDto,
  cartItemDto,
  userCouponDto,
  orderItemDto,
  orderDto,
  paymentDto,
  addressSnapshot
}
