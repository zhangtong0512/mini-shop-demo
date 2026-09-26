/**
 * 优惠券本地存储与操作
 * 用户持有的券保存在 storage key `couponList`；领券中心的可领模板内置在本模块
 *
 * 券字段：
 *   id / tid(模板id) / title / amount(抵扣金额) / minAmount(满多少可用，0=无门槛)
 *   desc / status(0未使用 1已使用 2已过期) / receiveTime / expireTime
 *   type(0满减 1折扣) / rate(折扣券的折扣率，如 0.9) —— remote 模式用
 * 抵扣规则：抵扣金额 = min(amount, 商品金额)，不能超过商品金额
 *
 * remote 模式：
 *   读：hydrate() 把 /coupon/my 拉进本地 storage，之后 getCoupons() 仍是同步读
 *   写：receiveCoupon 变异步（返回 Promise）；useCoupon / restoreCoupon 变空操作
 *       —— 券的锁定与核销由后端的下单事务负责，前端再动本地缓存只会让状态打架
 */
const api = require('./api')
const adapters = require('./api/adapters')

const COUPON_KEY = 'couponList'

// 领券中心可领取的券模板（mock 模式）
const templates = [
  { tid: 't1', title: '新人专享券', amount: 5, minAmount: 0, desc: '无门槛，全场通用', expireDays: 30 },
  { tid: 't2', title: '满99减10', amount: 10, minAmount: 99, desc: '满 99 元可用', expireDays: 30 },
  { tid: 't3', title: '满299减40', amount: 40, minAmount: 299, desc: '满 299 元可用', expireDays: 30 }
]

// remote 模式的可领模板：后端**没有**「券模板列表」接口，只能按 sql/05-data-init.sql
// 的种子券硬编码（couponId 5001 满100减20 / 5002 九折券）。真实项目应让后端补
// GET /coupon/templates，见 README「对接后端」的已知缺口。
const REMOTE_TEMPLATES = [
  { tid: '5001', couponId: '5001', title: '满100减20券', amount: 20, minAmount: 100, desc: '满 100 元可用', expireDays: 30 },
  { tid: '5002', couponId: '5002', title: '九折券', amount: 0, minAmount: 0, desc: '9 折（按订单金额折算）', expireDays: 30 }
]

const STATUS_TEXT = { 0: '未使用', 1: '已使用', 2: '已过期' }

function getCoupons() {
  const list = wx.getStorageSync(COUPON_KEY) || []
  // 顺带把过期的未使用券标记为已过期
  const now = Date.now()
  let changed = false
  list.forEach(c => {
    if (c.status === 0 && c.expireTime && now > c.expireTime) {
      c.status = 2
      changed = true
    }
  })
  if (changed) wx.setStorageSync(COUPON_KEY, list)
  return list
}

function saveCoupons(list) {
  wx.setStorageSync(COUPON_KEY, list)
}

function getCouponById(id) {
  return getCoupons().find(c => c.id === Number(id)) || null
}

function getTemplates() {
  return api.isRemote('coupon') ? REMOTE_TEMPLATES : templates
}

// 是否已领取过该模板（有任意一张即视为已领）
function hasClaimed(tid) {
  return getCoupons().some(c => c.tid === tid)
}

/**
 * 折扣券换算成抵扣金额（remote 模式）
 * 后端 CouponService 对折扣券按金额折算，这里用同一语义做结算页预览；
 * 实际以服务端 payAmount 为准，可能有分位差异
 */
function rateDiscount(coupon, goodsAmount) {
  const rate = Number(coupon.rate) || 0
  if (!rate) return 0
  const cut = Number(goodsAmount) * (1 - rate)
  return Math.round(cut * 100) / 100
}

// 当前可用于某金额订单的券：未使用、未过期、满足满减门槛
function getUsableCoupons(goodsAmount) {
  const now = Date.now()
  return getCoupons()
    .filter(c => c.status === 0 && c.expireTime > now && c.minAmount <= goodsAmount)
    .map(c => (c.type === 1 ? Object.assign({}, c, { amount: rateDiscount(c, goodsAmount) }) : c))
}

/**
 * 领取
 * mock 模式：同步返回券对象或 null（重复领取返回 null）
 * remote 模式：返回 Promise<券对象|null>
 */
function receiveCoupon(tid) {
  const tpl = getTemplates().find(t => t.tid === tid)
  if (!tpl) return api.isRemote('coupon') ? Promise.resolve(null) : null
  if (hasClaimed(tid)) return api.isRemote('coupon') ? Promise.resolve(null) : null

  if (api.isRemote('coupon')) {
    if (!tpl.couponId) return Promise.resolve(null)
    return require('./api/coupon').claim(tpl.couponId)
      .then(() => hydrate())
      .then(() => {
        const list = getCoupons()
        return list.find(c => c.tid === tid) || null
      })
  }

  const now = Date.now()
  const coupon = {
    id: now,
    tid: tpl.tid,
    title: tpl.title,
    amount: tpl.amount,
    minAmount: tpl.minAmount,
    desc: tpl.desc,
    type: 0,
    status: 0,
    receiveTime: now,
    expireTime: now + tpl.expireDays * 24 * 60 * 60 * 1000
  }
  const list = getCoupons()
  list.unshift(coupon)
  saveCoupons(list)
  return coupon
}

// 下单时标记为已使用（幂等）
// remote 模式：后端下单事务会锁券/核销，这里必须空操作，否则本地状态与后端不一致
function useCoupon(id) {
  if (api.isRemote('coupon')) return
  saveCoupons(
    getCoupons().map(c => {
      return c.id === Number(id) && c.status === 0 ? Object.assign({}, c, { status: 1 }) : c
    })
  )
}

// 取消待付款订单时回退为未使用（幂等）；remote 模式同理空操作
function restoreCoupon(id) {
  if (api.isRemote('coupon')) return
  saveCoupons(
    getCoupons().map(c => {
      return c.id === Number(id) && c.status === 1 ? Object.assign({}, c, { status: 0 }) : c
    })
  )
}

function statusText(status) {
  return STATUS_TEXT[status] || ''
}

// 首次启动预置：2 张可用券 + 1 张已过期券，方便演示各状态（remote 模式不预置）
function ensureSeed() {
  if (api.isRemote('coupon')) return
  if (wx.getStorageSync(COUPON_KEY)) return
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  saveCoupons([
    { id: 1, tid: 't2', title: '满99减10', amount: 10, minAmount: 99, desc: '满 99 元可用', status: 0, receiveTime: now - 2 * day, expireTime: now + 28 * day },
    { id: 2, tid: 't1', title: '新人专享券', amount: 5, minAmount: 0, desc: '无门槛，全场通用', status: 0, receiveTime: now - 5 * day, expireTime: now + 25 * day },
    { id: 3, tid: 'seed-expired', title: '满299减40', amount: 40, minAmount: 299, desc: '满 299 元可用', status: 2, receiveTime: now - 40 * day, expireTime: now - 10 * day }
  ])
}

/**
 * 服务端券水合（cache 预取时调用）
 * 服务端为准，直接覆盖本地列表；失败保留本地（页面不至于空）
 */
function hydrate() {
  if (!api.isRemote('coupon')) return Promise.resolve(getCoupons())
  return require('./api/coupon').fetchMyCoupons()
    .then(list => {
      const items = (list || []).map(adapters.userCouponDtoToLocal)
      saveCoupons(items)
      return items
    })
    .catch(() => getCoupons())
}

module.exports = {
  getCoupons,
  getCouponById,
  getTemplates,
  hasClaimed,
  receiveCoupon,
  getUsableCoupons,
  useCoupon,
  restoreCoupon,
  statusText,
  ensureSeed,
  hydrate,
  rateDiscount,
  REMOTE_TEMPLATES
}
