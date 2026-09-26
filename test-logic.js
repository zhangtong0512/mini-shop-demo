/**
 * 精选商城逻辑测试（零依赖，Node 自带 test runner）
 * 运行：node --test test-logic.js
 *
 * utils 模块不在加载时触碰 wx，可先注入内存 store 的 global.wx 再 require；
 * 各 util 共享一个内存 store，故每个测试前重置；goodsList 库存为模块级内存，
 * 跨测试累积，断言一律用“差值”而非绝对值。
 */
'use strict'
const { test } = require('node:test')
const assert = require('node:assert')

const store = {}
// 网络与登录 stub：默认为空（未安装 handler 时请求直接失败），用例通过
// installRequest / installLogin 注入；请求与登录次数用于断言重试与重登行为
const reqLog = []
const netStat = { loginCount: 0, toastCount: 0, toastMsg: '' }
function installRequest(handler) {
  global.__requestHandler = handler
  reqLog.length = 0
  netStat.toastCount = 0
  netStat.toastMsg = ''
}
function installLogin(handler) {
  global.__loginHandler = handler
  netStat.loginCount = 0
}
// 便捷：让后端回一段 JSON 文本（dataType:'text' 时 wx.request 给的就是文本）
function replyJson(body, statusCode) {
  return opts => opts.success({
    statusCode: statusCode || 200,
    data: typeof body === 'string' ? body : JSON.stringify(body)
  })
}
function lastRequest() {
  return reqLog[reqLog.length - 1]
}
global.wx = {
  getStorageSync: k => (k in store ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v },
  removeStorageSync: k => { delete store[k] },
  clearStorageSync: () => { for (const k in store) delete store[k] },
  setTabBarBadge() {}, removeTabBarBadge() {},
  showToast(o) { netStat.toastCount++; netStat.toastMsg = (o && o.title) || '' },
  showModal() {}, showLoading() {}, hideLoading() {},
  setNavigationBarTitle() {}, scanCode() {}, previewImage() {}, setClipboardData() {},
  request(opts) {
    reqLog.push(opts)
    const h = global.__requestHandler
    if (typeof h !== 'function') {
      return opts.fail && opts.fail({ errMsg: 'no request stub' })
    }
    h(opts)
  },
  login(opts) {
    netStat.loginCount++
    const h = global.__loginHandler
    if (typeof h === 'function') return h(opts)
    if (opts.success) opts.success({ code: 'test-code-' + netStat.loginCount })
  }
}
function resetStore() {
  for (const k in store) delete store[k]
}

const mock = require('./utils/mock')
const cart = require('./utils/cart')
const points = require('./utils/points')
const coupon = require('./utils/coupon')
const member = require('./utils/member')
const notification = require('./utils/notification')
const storeModule = require('./utils/store')
const groupBuy = require('./utils/group-buy')
const live = require('./utils/live')
const ar = require('./utils/ar')
const distribution = require('./utils/distribution')
const compare = require('./utils/compare')
const ids = require('./utils/api/ids')
const adapters = require('./utils/api/adapters')
const jsonApi = require('./utils/api/json')
const requestApi = require('./utils/request')
const authApi = require('./utils/api/auth')
const userModule = require('./utils/user')
const cacheApi = require('./utils/cache')
const catalogApi = require('./utils/api/catalog')
const configModule = require('./utils/config')
const addressModule = require('./utils/address')
const orderApi = require('./utils/api/order')
const payApi = require('./utils/pay')

test.beforeEach(() => {
  resetStore()
  mock.ensureSeedOrders()
  coupon.ensureSeed()
  points.ensureSeed()
  member.ensureSeed()
  notification.ensureSeed()
  storeModule.ensureSeed()
  groupBuy.ensureSeed()
  live.ensureSeed()
  ar.ensureSeed()
  distribution.ensureSeed()
  compare.ensureSeed()
})

// 便捷：生成单商品订单 items 片段（有规格商品自动带首个 SKU）
function itemsOf(gid) {
  const g = mock.getGoodsById(gid)
  const skuKey = (g.skus && g.skus.length) ? g.skus[0].key : ''
  return [{
    id: g.id, title: g.title, emoji: g.emoji, image: g.image,
    price: mock.getSkuPrice(g, skuKey), count: 1, skuKey
  }]
}
function createSimpleOrder() {
  const g = mock.getGoodsById(1006)
  return mock.createOrder({
    items: itemsOf(1006),
    goodsAmount: g.price,
    freight: 0,
    totalPrice: g.price,
    totalCount: 1
  })
}

// ---------- 订单基线（既有行为回归） ----------
test('订单基线：创建→支付→发货→确认收货', () => {
  const order = createSimpleOrder()
  assert.strictEqual(order.status, 1)
  assert.ok(order.payDeadline > Date.now())
  mock.payOrder(order.id)
  assert.strictEqual(mock.getOrderById(order.id).status, 2)
  mock.shipOrder(order.id)
  assert.strictEqual(mock.getOrderById(order.id).status, 3)
  mock.confirmOrder(order.id)
  assert.strictEqual(mock.getOrderById(order.id).status, 4)
  assert.ok(mock.getOrderById(order.id).finishTime)
})

// ---------- 限时秒杀 ----------
test('秒杀：getFlashSale 形状与价格', () => {
  const flash = mock.getFlashSale()
  assert.ok(flash.endsAt > Date.now())
  assert.ok(flash.list.length >= 4)
  for (const g of flash.list) {
    assert.ok(g.flashPrice < g.price, g.id + ' 秒杀价应低于原价')
    assert.ok(g.flashSold > 0 && g.flashStock > 0)
    assert.strictEqual(g.flashEndsAt, flash.endsAt)
  }
})

test('秒杀：getEffectivePrice 生效与过期回落', () => {
  const g = mock.getGoodsById(1002)
  assert.ok(mock.isFlashActive(g))
  assert.strictEqual(mock.getEffectivePrice(g), g.flashPrice)
  // 到期后（now > endsAt）回落原价
  assert.ok(!mock.isFlashActive(g, g.flashEndsAt + 1))
  assert.strictEqual(mock.getEffectivePrice(g, g.flashEndsAt + 1), g.price)
  // 非秒杀商品不受影响
  const normal = mock.getGoodsById(1006)
  assert.strictEqual(mock.getEffectivePrice(normal), normal.price)
  assert.strictEqual(mock.isFlashActive(normal), false)
})

test('购物车：闪购价固化', () => {
  const g = mock.getGoodsById(1002)
  cart.addToCart(Object.assign({}, g, { price: mock.getEffectivePrice(g) }), 2)
  const item = cart.getCart()[0]
  assert.strictEqual(item.price, g.flashPrice)
  assert.strictEqual(item.count, 2)
})

// ---------- 积分 / 签到 ----------
test('积分：签到每天一次 + 余额/账本', () => {
  assert.strictEqual(points.getBalance(), 200)
  const r1 = points.checkIn()
  assert.strictEqual(r1.ok, true)
  assert.strictEqual(points.getBalance(), 205)
  assert.strictEqual(points.isCheckedToday(), true)
  const r2 = points.checkIn()
  assert.strictEqual(r2.ok, false)
  assert.strictEqual(points.getBalance(), 205) // 当天不重复加分
  const p = points.getPoints()
  assert.strictEqual(p.totalDays, 1)
  assert.strictEqual(p.records.length, 1)
  assert.strictEqual(p.ledger.length, 2) // 新用户奖励 + 签到
})

test('积分：扣减/不足/账本记录', () => {
  assert.strictEqual(points.deductPoints(50, '测试扣减'), true)
  assert.strictEqual(points.getBalance(), 150)
  assert.strictEqual(points.deductPoints(9999, '超额'), false)
  assert.strictEqual(points.getBalance(), 150)
  const ledger = points.getPoints().ledger[0]
  assert.strictEqual(ledger.points, -50)
  assert.strictEqual(ledger.desc, '测试扣减')
})

test('积分：calcPointsDiscount 边界', () => {
  // 999 积分买 250 元：可用 999，抵扣 floor(999/100)=9 元
  assert.deepStrictEqual(points.calcPointsDiscount(250, 999), { usablePoints: 999, pointsAmount: 9, canUse: true })
  // 20000 积分买 250 元：可用封顶 min(20000, 25000)=20000 → 200 元
  assert.deepStrictEqual(points.calcPointsDiscount(250, 20000), { usablePoints: 20000, pointsAmount: 200, canUse: true })
  // 余额 50：不可用
  assert.deepStrictEqual(points.calcPointsDiscount(250, 50), { usablePoints: 50, pointsAmount: 0, canUse: false })
  // 恰好 100 积分 → 抵扣 1 元
  assert.deepStrictEqual(points.calcPointsDiscount(1, 100), { usablePoints: 100, pointsAmount: 1, canUse: true })
})

test('积分：优惠券 + 积分叠加不超商品金额', () => {
  // 结算页按「商品金额 − 优惠券」作为抵扣上限，模拟叠加场景
  const full = points.calcPointsDiscount(100, 20000) // 无券：上限 ¥100
  const afterCoupon = points.calcPointsDiscount(100 - 50, 20000) // 用 50 元券后剩余 ¥50
  assert.strictEqual(full.pointsAmount, 100)
  assert.strictEqual(afterCoupon.pointsAmount, 50) // 叠加不超商品金额
})

test('积分：下单占用，取消/超时退回', () => {
  const order = mock.createOrder({
    items: itemsOf(1001),
    goodsAmount: 3999,
    totalPrice: 3999,
    totalCount: 1,
    pointsUsed: 150,
    pointsAmount: 1
  })
  assert.strictEqual(points.getBalance(), 50) // 200 - 150
  mock.cancelOrder(order.id)
  assert.strictEqual(points.getBalance(), 200) // 取消退回
  assert.strictEqual(mock.getOrderById(order.id).status, 5)
  // 余额不足时下单自动取消积分抵扣
  const g = mock.getGoodsById(1001)
  const order2 = mock.createOrder({
    items: itemsOf(1001),
    goodsAmount: 3999,
    totalPrice: 3999,
    totalCount: 1,
    pointsUsed: 999999,
    pointsAmount: 9999
  })
  assert.strictEqual(order2.pointsUsed, 0)
  assert.strictEqual(order2.pointsAmount, 0)
})

// ---------- 退款状态机 ----------
test('退款：待发货申请→退款中→同意→已退款（库存只恢复一次）', () => {
  const order = createSimpleOrder()
  const before = mock.getGoodsById(1006).stock
  mock.payOrder(order.id)
  assert.strictEqual(mock.getGoodsById(1006).stock, before - 1) // 支付扣库存

  assert.strictEqual(mock.applyRefund(order.id, '不想要了'), true)
  const o1 = mock.getOrderById(order.id)
  assert.strictEqual(o1.status, 6)
  assert.strictEqual(o1.refundReason, '不想要了')
  assert.strictEqual(o1.refundFrom, 2)
  assert.strictEqual(o1.stockDeducted, false)
  assert.strictEqual(mock.getGoodsById(1006).stock, before) // 已回补

  // 退款中不可重复申请
  assert.strictEqual(mock.applyRefund(order.id), false)
  assert.strictEqual(mock.getGoodsById(1006).stock, before) // 不重复回补

  assert.strictEqual(mock.agreeRefund(order.id), true)
  const o2 = mock.getOrderById(order.id)
  assert.strictEqual(o2.status, 7)
  assert.ok(o2.refundTime)

  // 已退款不可再操作
  assert.strictEqual(mock.agreeRefund(order.id), false)
  assert.strictEqual(mock.cancelRefund(order.id), false)
})

test('退款：待收货→申请→撤销→回待收货', () => {
  const order = createSimpleOrder()
  const before = mock.getGoodsById(1006).stock
  mock.payOrder(order.id)
  mock.shipOrder(order.id)
  assert.strictEqual(mock.getOrderById(order.id).status, 3)

  assert.strictEqual(mock.applyRefund(order.id), true)
  assert.strictEqual(mock.getGoodsById(1006).stock, before)
  assert.strictEqual(mock.cancelRefund(order.id), true)
  const o2 = mock.getOrderById(order.id)
  assert.strictEqual(o2.status, 3)
  assert.strictEqual(o2.refundReason, '')
  assert.strictEqual(o2.refundFrom, 0)
  assert.strictEqual(mock.getGoodsById(1006).stock, before) // 撤销后不重新扣库存（文档约定）
})

test('退款：同意退款退回下单抵扣的积分', () => {
  const order = mock.createOrder({
    items: itemsOf(1001),
    goodsAmount: 3999,
    totalPrice: 3999,
    totalCount: 1,
    pointsUsed: 150,
    pointsAmount: 1
  })
  mock.payOrder(order.id)
  mock.applyRefund(order.id)
  assert.strictEqual(points.getBalance(), 50)
  mock.agreeRefund(order.id)
  assert.strictEqual(points.getBalance(), 200)
})

test('退款：非法转移全部拒绝', () => {
  const order = createSimpleOrder()
  // 待付款不能申请退款
  assert.strictEqual(mock.applyRefund(order.id), false)
  assert.strictEqual(mock.agreeRefund(order.id), false)
  // 已完成不能申请退款
  mock.payOrder(order.id)
  mock.shipOrder(order.id)
  mock.confirmOrder(order.id)
  assert.strictEqual(mock.applyRefund(order.id), false)
  // 待发货可申请，退款中可撤销/同意
  const o2 = createSimpleOrder()
  mock.payOrder(o2.id)
  assert.strictEqual(mock.applyRefund(o2.id), true)
  assert.strictEqual(mock.rejectRefund(o2.id), true)
  assert.strictEqual(mock.getOrderById(o2.id).status, 2) // 驳回回待发货
})

// ---------- 订单筛选 ----------
test('filterOrders：状态tab/关键词/退款tab/组合', () => {
  const orders = mock.getOrders() // 种子：10001 待发货(星野), 10002 已完成(循环扇)
  assert.strictEqual(mock.filterOrders(orders, 'all').length, 2)
  assert.strictEqual(mock.filterOrders(orders, 2).length, 1)
  assert.strictEqual(mock.filterOrders(orders, '2').length, 1) // 字符串数字也兼容
  // 订单号匹配（大小写不敏感）
  assert.strictEqual(mock.filterOrders(orders, 'all', 'D2026081510240001').length, 1)
  assert.strictEqual(mock.filterOrders(orders, 'all', 'd2026081510240001').length, 1)
  // 商品名匹配
  assert.strictEqual(mock.filterOrders(orders, 'all', '星野').length, 1)
  assert.strictEqual(mock.filterOrders(orders, 'all', '循环扇').length, 1)
  // 关键词 + 状态 AND
  assert.strictEqual(mock.filterOrders(orders, 4, '星野').length, 0)
  assert.strictEqual(mock.filterOrders(orders, 4, '循环扇').length, 1)
  // 退款tab：无退款单为空
  assert.strictEqual(mock.filterOrders(orders, 'refund').length, 0)
})

// ---------- 物流跟踪 ----------
test('物流：确定性 + 状态4含签收、状态3不含', () => {
  // 种子已完成订单（status 4，含 shipTime）→ 含签收
  const a = mock.getLogistics(10002)
  const b = mock.getLogistics(10002)
  assert.deepStrictEqual(a, b) // 确定性
  assert.ok(a.some(t => t.desc.indexOf('签收') > -1))
  assert.ok(a.length >= 5)

  // 新订单走支付→发货（status 3）→ 不含签收
  const order = createSimpleOrder()
  mock.payOrder(order.id)
  mock.shipOrder(order.id)
  const logs = mock.getLogistics(order.id)
  assert.ok(logs.length > 0)
  assert.ok(!logs.some(t => t.desc.indexOf('签收') > -1))
})

test('物流：不存在订单返回空', () => {
  assert.deepStrictEqual(mock.getLogistics(999999), [])
})

// ---------- 会员等级 ----------
test('会员：初始等级为普通会员', () => {
  const info = member.getMemberInfo()
  assert.strictEqual(info.level, 1)
  assert.strictEqual(info.levelName, '普通会员')
  assert.strictEqual(info.discount, 1)
  assert.strictEqual(info.growth, 100)
})

test('会员：成长值增加与升级', () => {
  // 初始100成长值，再加400达到500升级银卡
  const result = member.addGrowth(400, '测试增加')
  assert.strictEqual(result.upgraded, true)
  assert.strictEqual(result.newLevel, 2)
  const info = member.getMemberInfo()
  assert.strictEqual(info.levelName, '银卡会员')
  assert.strictEqual(info.discount, 0.98)
})

test('会员：消费金额增加成长值', () => {
  const before = member.getMemberInfo().growth
  member.addConsumption(100)
  const after = member.getMemberInfo().growth
  assert.strictEqual(after, before + 100)
  assert.strictEqual(member.getMemberInfo().totalConsumed, 100)
})

test('会员：折扣价计算', () => {
  // 普通会员无折扣
  assert.strictEqual(member.calcMemberPrice(100), 100)
  // 升级到银卡(0.98折)
  member.addGrowth(400, '升级')
  assert.strictEqual(member.calcMemberPrice(100), 98)
  assert.strictEqual(member.calcMemberPrice(199), 195.02) // 199 * 0.98 = 195.02
})

test('会员：等级配置正确', () => {
  const levels = member.getAllLevels()
  assert.strictEqual(levels.length, 4)
  assert.strictEqual(levels[0].level, 1)
  assert.strictEqual(levels[3].level, 4)
  assert.strictEqual(levels[3].discount, 0.92)
})

test('会员：成长值进度计算', () => {
  // 初始100成长值，普通会员(0)到银卡(500)的进度
  const progress = member.getGrowthProgress()
  assert.strictEqual(progress, 20) // 100/500 = 20%
})

// ---------- 消息通知 ----------
test('通知：初始预置2条通知', () => {
  const notifications = notification.getNotifications()
  assert.strictEqual(notifications.length, 2)
  assert.strictEqual(notification.getUnreadCount(), 2)
})

test('通知：添加通知', () => {
  notification.addNotification('order', '订单发货', '您的订单已发货', { orderId: 10001 })
  const notifications = notification.getNotifications()
  assert.strictEqual(notifications.length, 3)
  assert.strictEqual(notifications[0].type, 'order')
  assert.strictEqual(notifications[0].title, '订单发货')
  assert.strictEqual(notification.getUnreadCount(), 3)
})

test('通知：标记已读', () => {
  const notifications = notification.getNotifications()
  const id = notifications[0].id
  notification.markAsRead(id)
  assert.strictEqual(notification.getUnreadCount(), 1)
  const updated = notification.getNotifications().find(n => n.id === id)
  assert.strictEqual(updated.isRead, true)
})

test('通知：全部已读', () => {
  notification.markAllRead()
  assert.strictEqual(notification.getUnreadCount(), 0)
  const notifications = notification.getNotifications()
  assert.ok(notifications.every(n => n.isRead))
})

test('通知：删除通知', () => {
  const notifications = notification.getNotifications()
  const id = notifications[0].id
  notification.deleteNotification(id)
  const remaining = notification.getNotifications()
  assert.strictEqual(remaining.length, 1)
  assert.strictEqual(remaining[0].id !== id, true)
})

test('通知：清空所有', () => {
  notification.clearAll()
  assert.strictEqual(notification.getNotifications().length, 0)
  assert.strictEqual(notification.getUnreadCount(), 0)
})

test('通知：按类型筛选', () => {
  notification.addNotification('system', '系统消息', '测试')
  const systemNotifs = notification.getNotifications('system')
  assert.ok(systemNotifs.every(n => n.type === 'system'))
  const orderNotifs = notification.getNotifications('order')
  assert.ok(orderNotifs.every(n => n.type === 'order'))
})

test('通知：设置管理', () => {
  const settings = notification.getSettings()
  assert.strictEqual(settings.orderNotify, true)
  notification.updateSettings({ orderNotify: false })
  const updated = notification.getSettings()
  assert.strictEqual(updated.orderNotify, false)
})

// ---------- 多门店系统 ----------
test('门店：初始预置5个门店', () => {
  const stores = storeModule.getStores()
  assert.strictEqual(stores.length, 5)
})

test('门店：获取门店详情', () => {
  const store = storeModule.getStoreById(1)
  assert.ok(store)
  assert.strictEqual(store.name, '精选商城·上海旗舰店')
  assert.strictEqual(store.status, 1)
})

test('门店：设置和获取当前门店', () => {
  const store = storeModule.getStoreById(1)
  storeModule.setCurrentStore(store)
  const current = storeModule.getCurrentStore()
  assert.strictEqual(current.id, 1)
})

test('门店：清除当前门店', () => {
  const store = storeModule.getStoreById(1)
  storeModule.setCurrentStore(store)
  storeModule.clearCurrentStore()
  assert.strictEqual(storeModule.getCurrentStore(), null)
})

test('门店：距离计算', () => {
  const distance = storeModule.calculateDistance(31.2304, 121.4737, 39.9042, 116.4074)
  assert.ok(distance > 0)
  assert.ok(distance < 2000) // 上海到北京约1000km
})

test('门店：格式化距离', () => {
  assert.strictEqual(storeModule.formatDistance(0.5), '500m')
  assert.strictEqual(storeModule.formatDistance(1.5), '1.5km')
  assert.strictEqual(storeModule.formatDistance(null), '未知')
})

test('门店：搜索门店', () => {
  const results = storeModule.searchStores('上海')
  assert.strictEqual(results.length, 1)
  assert.strictEqual(results[0].name, '精选商城·上海旗舰店')
  
  const allResults = storeModule.searchStores('精选')
  assert.strictEqual(allResults.length, 5)
})

test('门店：配送方式管理', () => {
  storeModule.setDeliveryMode('selfPickup')
  assert.strictEqual(storeModule.getDeliveryMode(), 'selfPickup')
  
  storeModule.setDeliveryMode('express')
  assert.strictEqual(storeModule.getDeliveryMode(), 'express')
})

test('门店：获取营业中的门店', () => {
  const openStores = storeModule.getOpenStores()
  assert.ok(openStores.length > 0)
  assert.ok(openStores.every(s => s.status === 1))
})

// ---------- 拼团功能 ----------
test('拼团：初始预置1个进行中的拼团', () => {
  const groups = groupBuy.getActiveGroups()
  assert.strictEqual(groups.length, 1)
  assert.strictEqual(groups[0].status, 0)
})

test('拼团：获取拼团商品配置', () => {
  const config = groupBuy.getGroupGoodsConfig()
  assert.strictEqual(config.length, 4)
  assert.ok(config[0].groupPrice < config[0].originalPrice)
})

test('拼团：获取拼团商品信息', () => {
  const goods = groupBuy.getGroupGoods(mock)
  assert.ok(goods.length > 0)
  assert.ok(goods[0].groupPrice)
  assert.ok(goods[0].groupSize)
})

test('拼团：发起拼团', () => {
  const result = groupBuy.createGroup(1002, 'user_test', '测试用户', '')
  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.group.goodsId, 1002)
  assert.strictEqual(result.group.currentCount, 1)
  assert.strictEqual(result.group.status, 0)
})

test('拼团：参与拼团', () => {
  const groups = groupBuy.getActiveGroups()
  const groupId = groups[0].id
  const result = groupBuy.joinGroup(groupId, 'user_joiner', '参团用户', '')
  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.group.currentCount, 2)
  assert.strictEqual(result.group.status, 1) // 成团
})

test('拼团：重复参团失败', () => {
  const groups = groupBuy.getActiveGroups()
  const groupId = groups[0].id
  const userId = groups[0].ownerId
  const result = groupBuy.joinGroup(groupId, userId, '团长', '')
  assert.strictEqual(result.ok, false)
  assert.strictEqual(result.msg, '您已参与该拼团')
})

test('拼团：检查用户拼团次数', () => {
  groupBuy.createGroup(1002, 'user_test', '测试用户', '')
  const count = groupBuy.getUserGroupCount(1002, 'user_test')
  assert.strictEqual(count, 1)
})

test('拼团：检查是否可以发起新拼团', () => {
  // 初始可以发起
  assert.strictEqual(groupBuy.canCreateGroup(1002, 'user_new'), true)
  
  // 发起后，达到限制（limitPerUser=2）
  groupBuy.createGroup(1002, 'user_new', '用户1', '')
  groupBuy.createGroup(1002, 'user_new', '用户2', '')
  assert.strictEqual(groupBuy.canCreateGroup(1002, 'user_new'), false)
})

test('拼团：获取可参与的拼团', () => {
  const groups = groupBuy.getJoinableGroups(1001, 'user_new')
  assert.ok(groups.length > 0)
  assert.ok(groups[0].status === 0)
  assert.ok(!groups[0].members.some(m => m.userId === 'user_new'))
})

test('拼团：格式化剩余时间', () => {
  const ms = 3661000 // 1小时1分1秒
  const text = groupBuy.formatRemainTime(ms)
  assert.strictEqual(text, '01:01:01')
  
  const expired = groupBuy.formatRemainTime(0)
  assert.strictEqual(expired, '已结束')
})

test('拼团：拼团详情获取', () => {
  const groups = groupBuy.getActiveGroups()
  const group = groupBuy.getGroupById(groups[0].id)
  assert.ok(group)
  assert.strictEqual(group.id, groups[0].id)
})

// ========== 直播功能 ==========

test('直播：初始化种子数据', () => {
  live.ensureSeed()
  const rooms = live.getLiveRooms()
  assert.ok(rooms.length > 0)
})

test('直播：获取所有直播间', () => {
  const rooms = live.getLiveRooms()
  assert.ok(Array.isArray(rooms))
  assert.ok(rooms.length >= 3)
})

test('直播：按状态筛选直播间', () => {
  const living = live.getLiveRooms(1)
  assert.ok(Array.isArray(living))
  living.forEach(r => assert.strictEqual(r.status, 1))
  
  const upcoming = live.getLiveRooms(0)
  upcoming.forEach(r => assert.strictEqual(r.status, 0))
})

test('直播：获取直播间详情', () => {
  const rooms = live.getLiveRooms()
  const room = live.getLiveRoomById(rooms[0].roomId)
  assert.ok(room)
  assert.strictEqual(room.roomId, rooms[0].roomId)
})

test('直播：获取不存在的直播间', () => {
  const room = live.getLiveRoomById(9999)
  assert.strictEqual(room, null)
})

test('直播：获取直播间商品', () => {
  const rooms = live.getLiveRooms()
  const goods = live.getLiveGoods(rooms[0].roomId, mock)
  assert.ok(Array.isArray(goods))
  assert.ok(goods.length > 0)
})

test('直播：更新观看人数', () => {
  const rooms = live.getLiveRooms()
  const roomId = rooms[0].roomId
  const originalCount = rooms[0].viewerCount
  live.updateViewerCount(roomId, 9999)
  const updated = live.getLiveRoomById(roomId)
  assert.strictEqual(updated.viewerCount, 9999)
})

test('直播：更新点赞数', () => {
  const rooms = live.getLiveRooms()
  const roomId = rooms[0].roomId
  live.updateLikeCount(roomId, 88888)
  const updated = live.getLiveRoomById(roomId)
  assert.strictEqual(updated.likeCount, 88888)
})

test('直播：检查是否直播中', () => {
  const rooms = live.getLiveRooms(1)
  if (rooms.length > 0) {
    assert.strictEqual(live.isLiveRoomLive(rooms[0].roomId), true)
  }
  assert.strictEqual(live.isLiveRoomLive(9999), false)
})

test('直播：状态文本', () => {
  assert.strictEqual(live.getLiveStatusText(0), '即将开始')
  assert.strictEqual(live.getLiveStatusText(1), '直播中')
  assert.strictEqual(live.getLiveStatusText(2), '已结束')
  assert.strictEqual(live.getLiveStatusText(9), '未知')
})

test('直播：状态样式类', () => {
  assert.strictEqual(live.getLiveStatusClass(0), 'upcoming')
  assert.strictEqual(live.getLiveStatusClass(1), 'living')
  assert.strictEqual(live.getLiveStatusClass(2), 'ended')
})

test('直播：格式化数字', () => {
  assert.strictEqual(live.formatNumber(999), '999')
  assert.strictEqual(live.formatNumber(1500), '1.5k')
  assert.strictEqual(live.formatNumber(25000), '2.5万')
})

test('直播：计算直播时长', () => {
  const start = new Date(Date.now() - 3600000).toISOString() // 1小时前
  const end = new Date().toISOString()
  const duration = live.getLiveDuration(start, end)
  assert.ok(duration.includes('小时'))
})

// ========== AR试穿/试用功能 ==========

test('AR：初始化种子数据', () => {
  ar.ensureSeed()
  const data = ar.getArData()
  assert.ok(data.arGoods.length > 0)
})

test('AR：获取AR商品配置列表', () => {
  const config = ar.getArGoodsConfig()
  assert.ok(Array.isArray(config))
  assert.ok(config.length >= 3)
})

test('AR：获取AR商品配置（按商品ID）', () => {
  const config = ar.getArConfigByGoodsId(1004)
  assert.ok(config)
  assert.strictEqual(config.goodsId, 1004)
  assert.strictEqual(config.type, 'wear')
})

test('AR：获取不存在的AR配置', () => {
  const config = ar.getArConfigByGoodsId(9999)
  assert.strictEqual(config, null)
})

test('AR：检查商品是否支持AR', () => {
  assert.strictEqual(ar.isArSupported(1004), true)
  assert.strictEqual(ar.isArSupported(9999), false)
})

test('AR：获取AR商品详情', () => {
  const detail = ar.getArGoodsDetail(1004, mock)
  assert.ok(detail)
  assert.ok(detail.goods)
  assert.strictEqual(detail.goodsId, 1004)
})

test('AR：添加收藏', () => {
  ar.addFavorite(1004)
  assert.strictEqual(ar.isFavorite(1004), true)
})

test('AR：移除收藏', () => {
  ar.addFavorite(1004)
  ar.removeFavorite(1004)
  assert.strictEqual(ar.isFavorite(1004), false)
})

test('AR：添加浏览历史', () => {
  ar.addHistory(1004)
  ar.addHistory(1005)
  const history = ar.getHistory()
  assert.ok(history.includes(1004))
  assert.ok(history.includes(1005))
})

test('AR：浏览历史去重', () => {
  ar.addHistory(1004)
  ar.addHistory(1004)
  const history = ar.getHistory()
  const count = history.filter(id => id === 1004).length
  assert.strictEqual(count, 1)
})

test('AR：清空浏览历史', () => {
  ar.addHistory(1004)
  ar.clearHistory()
  const history = ar.getHistory()
  assert.strictEqual(history.length, 0)
})

test('AR：AR_GOODS_CONFIG导出', () => {
  assert.ok(Array.isArray(ar.AR_GOODS_CONFIG))
  assert.ok(ar.AR_GOODS_CONFIG.length >= 3)
})

// ========== 分销功能 ==========

test('分销：初始化种子数据', () => {
  distribution.ensureSeed()
  const agents = distribution.getAgents()
  assert.ok(agents.length > 0)
})

test('分销：获取分销配置', () => {
  const config = distribution.getConfig()
  assert.ok(config)
  assert.ok(typeof config.commissionRate === 'number')
})

test('分销：获取分销员列表', () => {
  const agents = distribution.getAgents()
  assert.ok(Array.isArray(agents))
  assert.ok(agents.length >= 3)
})

test('分销：按状态筛选分销员', () => {
  const active = distribution.getAgents(1)
  assert.ok(Array.isArray(active))
  active.forEach(a => assert.strictEqual(a.status, 1))
})

test('分销：获取分销员详情', () => {
  const agent = distribution.getAgentById('agent_001')
  assert.ok(agent)
  assert.strictEqual(agent.agentId, 'agent_001')
})

test('分销：获取不存在的分销员', () => {
  const agent = distribution.getAgentById('agent_999')
  assert.strictEqual(agent, null)
})

test('分销：通过用户ID获取分销员', () => {
  const agent = distribution.getAgentByUserId('user_001')
  assert.ok(agent)
  assert.strictEqual(agent.userId, 'user_001')
})

test('分销：检查是否是分销员', () => {
  assert.strictEqual(distribution.isAgent('user_001'), true)
  assert.strictEqual(distribution.isAgent('user_999'), false)
})

test('分销：计算佣金', () => {
  const commission = distribution.calculateCommission(100, 1)
  assert.strictEqual(commission, 10)
  const commission2 = distribution.calculateCommission(100, 2)
  assert.strictEqual(commission2, 5)
})

test('分销：获取商品佣金比例', () => {
  const rate = distribution.getGoodsCommissionRate(1001)
  assert.strictEqual(rate, 0.1)
})

test('分销：检查商品是否可分销', () => {
  assert.strictEqual(distribution.isGoodsPromotable(1001), true)
  assert.strictEqual(distribution.isGoodsPromotable(9999), false)
})

test('分销：添加佣金记录', () => {
  const record = distribution.addCommissionRecord('agent_001', 'ORD_TEST_001', 500, 1)
  assert.ok(record)
  assert.strictEqual(record.commission, 50)
})

test('分销：获取佣金记录', () => {
  const records = distribution.getCommissionRecords('agent_001')
  assert.ok(Array.isArray(records))
  assert.ok(records.length > 0)
})

test('分销：获取佣金统计', () => {
  const stats = distribution.getCommissionStats('agent_001')
  assert.ok(typeof stats.total === 'number')
  assert.ok(typeof stats.count === 'number')
})

test('分销：申请提现', () => {
  const result = distribution.applyWithdraw('agent_001', 100, '工商银行', '6222 **** **** 1234')
  assert.strictEqual(result.ok, true)
})

test('分销：提现金额不足', () => {
  const result = distribution.applyWithdraw('agent_001', 999999, '工商银行', '6222 **** **** 1234')
  assert.strictEqual(result.ok, false)
})

test('分销：获取提现记录', () => {
  const records = distribution.getWithdrawRecords('agent_001')
  assert.ok(Array.isArray(records))
})

test('分销：获取下级分销员', () => {
  const subAgents = distribution.getSubAgents('agent_001')
  assert.ok(Array.isArray(subAgents))
})

test('分销：生成分享链接', () => {
  const link = distribution.getShareLink(1001, 'agent_001')
  assert.ok(link.includes('1001'))
  assert.ok(link.includes('agent_001'))
})

// ========== 商品对比功能 ==========

test('对比：初始化种子数据', () => {
  compare.ensureSeed()
  const list = compare.getCompareList()
  assert.ok(Array.isArray(list))
})

test('对比：添加商品到对比', () => {
  const result = compare.addToCompare(1001)
  assert.strictEqual(result.ok, true)
  assert.strictEqual(compare.getCompareCount(), 1)
})

test('对比：重复添加商品', () => {
  compare.addToCompare(1001)
  const result = compare.addToCompare(1001)
  assert.strictEqual(result.ok, false)
})

test('对比：添加超过上限', () => {
  compare.addToCompare(1001)
  compare.addToCompare(1002)
  compare.addToCompare(1003)
  compare.addToCompare(1004)
  const result = compare.addToCompare(1005)
  assert.strictEqual(result.ok, false)
  assert.strictEqual(compare.getCompareCount(), compare.MAX_COMPARE)
})

test('对比：移除商品', () => {
  compare.clearCompare()
  compare.addToCompare(1001)
  const result = compare.removeFromCompare(1001)
  assert.strictEqual(result.ok, true)
  assert.strictEqual(compare.getCompareCount(), 0)
})

test('对比：移除不存在的商品', () => {
  compare.clearCompare()
  const result = compare.removeFromCompare(9999)
  assert.strictEqual(result.ok, false)
})

test('对比：清空对比列表', () => {
  compare.addToCompare(1001)
  compare.addToCompare(1002)
  compare.clearCompare()
  assert.strictEqual(compare.getCompareCount(), 0)
})

test('对比：检查商品是否在对比中', () => {
  compare.clearCompare()
  compare.addToCompare(1001)
  assert.strictEqual(compare.isInCompare(1001), true)
  assert.strictEqual(compare.isInCompare(1002), false)
})

test('对比：获取对比商品详情', () => {
  compare.clearCompare()
  compare.addToCompare(1001)
  compare.addToCompare(1002)
  const goods = compare.getCompareGoods(mock)
  assert.ok(Array.isArray(goods))
  assert.strictEqual(goods.length, 2)
})

test('对比：获取对比维度', () => {
  const dimensions = compare.getCompareDimensions()
  assert.ok(Array.isArray(dimensions))
  assert.ok(dimensions.length > 0)
})

test('对比：分析对比结果', () => {
  compare.clearCompare()
  compare.addToCompare(1001)
  compare.addToCompare(1002)
  const goods = compare.getCompareGoods(mock)
  const result = compare.analyzeCompare(goods)
  assert.strictEqual(result.ok, true)
  assert.ok(result.analysis)
})

test('对比：商品数量不足时分析', () => {
  compare.clearCompare()
  compare.addToCompare(1001)
  const goods = compare.getCompareGoods(mock)
  const result = compare.analyzeCompare(goods)
  assert.strictEqual(result.ok, false)
})

test('对比：MAX_COMPARE导出', () => {
  assert.strictEqual(compare.MAX_COMPARE, 4)
})

// ========== 断点打通（分销闭环 / 通知事件化 / 拼团下单 / 门店落地） ==========

// ---------- 通知事件化 ----------

test('通知：订单生命周期自动写入通知', () => {
  const before = notification.getNotifications().length
  const order = createSimpleOrder()
  assert.strictEqual(notification.getNotifications().length, before + 1, '下单应写 1 条通知')
  mock.payOrder(order.id)
  mock.shipOrder(order.id)
  mock.confirmOrder(order.id)
  const titles = notification.getNotifications('order').map(n => n.title)
  assert.ok(titles.includes('订单提交成功'))
  assert.ok(titles.includes('支付成功'))
  assert.ok(titles.includes('您的订单已发货'))
  assert.ok(titles.includes('订单已完成'))
})

test('通知：取消订单写入通知', () => {
  const order = createSimpleOrder()
  mock.cancelOrder(order.id)
  const titles = notification.getNotifications('order').map(n => n.title)
  assert.ok(titles.includes('订单已取消'))
})

test('通知：退款流程写入通知', () => {
  const order = createSimpleOrder()
  mock.payOrder(order.id)
  mock.applyRefund(order.id, '不想要了')
  assert.ok(notification.getNotifications('order').some(n => n.title === '退款申请已提交'))
  mock.agreeRefund(order.id)
  assert.ok(notification.getNotifications('order').some(n => n.title === '退款成功'))
})

test('通知：驳回退款写入通知', () => {
  const order = createSimpleOrder()
  mock.payOrder(order.id)
  mock.applyRefund(order.id, '买错了')
  mock.rejectRefund(order.id)
  assert.ok(notification.getNotifications('order').some(n => n.title === '退款申请未通过'))
})

test('通知：关闭订单通知后不再写入', () => {
  notification.updateSettings({ orderNotify: false })
  const before = notification.getNotifications().length
  const order = createSimpleOrder()
  mock.payOrder(order.id)
  assert.strictEqual(notification.getNotifications().length, before, '关闭后不应再写入')
  assert.strictEqual(notification.isTypeEnabled('order'), false)
  assert.strictEqual(notification.addNotification('order', 'T', 'C'), null)
})

// ---------- 分销闭环 ----------

test('分销：申请 → 审核通过 → 成为分销员', () => {
  const applied = distribution.applyAgent('u_test', '测试用户', '13800000000')
  assert.strictEqual(applied.ok, true)
  assert.strictEqual(applied.apply.status, 0)
  assert.strictEqual(distribution.getMyDistribution('u_test').status, 'pending')

  // 审核中不允许重复提交
  assert.strictEqual(distribution.applyAgent('u_test', '测试用户', '13800000000').ok, false)

  const audit = distribution.auditAgent(applied.apply.id, 1)
  assert.strictEqual(audit.ok, true)
  const mine = distribution.getMyDistribution('u_test')
  assert.strictEqual(mine.status, 'agent')
  assert.strictEqual(mine.agent.userId, 'u_test')
  assert.strictEqual(distribution.isAgent('u_test'), true)
})

test('分销：申请被拒后可重新申请并显示 rejected', () => {
  const applied = distribution.applyAgent('u_rej', '被拒用户', '13800000009')
  distribution.auditAgent(applied.apply.id, 2)
  assert.strictEqual(distribution.getMyDistribution('u_rej').status, 'rejected')
  assert.strictEqual(distribution.applyAgent('u_rej', '被拒用户', '13800000009').ok, true)
})

test('分销：未登录不可申请', () => {
  const r = distribution.applyAgent('', '匿名', '13800000000')
  assert.strictEqual(r.ok, false)
})

test('分销：按商品佣金比例逐项计算', () => {
  const r = distribution.applyAgent('u_calc', 'C', '13800000010')
  const agent = distribution.auditAgent(r.apply.id, 1).agent
  // 1002 的推广比例为 12%
  const order = mock.createOrder({
    items: itemsOf(1002),
    goodsAmount: 499,
    totalPrice: 499,
    totalCount: 1
  })
  const res = distribution.settleOrderCommission(order, agent.agentId)
  assert.strictEqual(res.ok, true)
  assert.strictEqual(res.commission, Math.floor(499 * 0.12 * 100) / 100)
})

test('分销：同一订单佣金只结算一次（幂等）', () => {
  const r = distribution.applyAgent('u_idem', 'I', '13800000011')
  const agent = distribution.auditAgent(r.apply.id, 1).agent
  const order = mock.createOrder({ items: itemsOf(1002), goodsAmount: 499, totalPrice: 499, totalCount: 1 })
  assert.strictEqual(distribution.settleOrderCommission(order, agent.agentId).ok, true)
  const again = distribution.settleOrderCommission(order, agent.agentId)
  assert.strictEqual(again.ok, false)
  assert.strictEqual(distribution.getCommissionRecords(agent.agentId).length, 1)
})

test('分销：不可分销商品无佣金可结', () => {
  const r = distribution.applyAgent('u_np', 'N', '13800000012')
  const agent = distribution.auditAgent(r.apply.id, 1).agent
  // 1009 不在 promoteGoods 里
  const order = mock.createOrder({ items: itemsOf(1009), goodsAmount: 249, totalPrice: 249, totalCount: 1 })
  const res = distribution.settleOrderCommission(order, agent.agentId)
  assert.strictEqual(res.ok, false)
})

test('分销：推广位下单支付后自动结算佣金并发通知', () => {
  const r = distribution.applyAgent('u_pend', 'P', '13800000013')
  const agent = distribution.auditAgent(r.apply.id, 1).agent

  assert.strictEqual(distribution.setPendingAgent(agent.agentId), true)
  assert.strictEqual(distribution.getPendingAgent(), agent.agentId)
  // 不存在的分销员不能设为推广位
  assert.strictEqual(distribution.setPendingAgent('agent_not_exist'), false)

  const order = mock.createOrder({
    items: itemsOf(1002),
    goodsAmount: 499,
    totalPrice: 499,
    totalCount: 1,
    agentId: agent.agentId
  })
  // 下单还没结算，支付后才结算
  assert.strictEqual(distribution.getCommissionRecords(agent.agentId).length, 0)
  mock.payOrder(order.id)
  assert.strictEqual(distribution.getCommissionRecords(agent.agentId).length, 1)
  assert.ok(notification.getNotifications('distribution').length > 0, '应发佣金通知')
  distribution.clearPendingAgent()
  assert.strictEqual(distribution.getPendingAgent(), '')
})

test('分销：提现审核到账', () => {
  const r = distribution.applyAgent('u_w1', 'W1', '13800000014')
  const agent = distribution.auditAgent(r.apply.id, 1).agent
  distribution.addCommissionRecord(agent.agentId, 'ORD_W1', 1000, 1) // 佣金 100

  const w = distribution.applyWithdraw(agent.agentId, 50, '工商银行', '6222')
  assert.strictEqual(w.ok, true)
  let a = distribution.getAgentById(agent.agentId)
  assert.strictEqual(a.availableCommission, 50, '申请后转冻结')
  assert.strictEqual(a.frozenCommission, 50)

  const rec = distribution.getWithdrawRecords(agent.agentId).find(x => x.status === 0)
  assert.ok(rec)
  assert.strictEqual(distribution.auditWithdraw(rec.id, 1).ok, true)
  a = distribution.getAgentById(agent.agentId)
  assert.strictEqual(a.frozenCommission, 0)
  assert.strictEqual(a.withdrawnCommission, 50)
  // 已处理的提现不能重复审核
  assert.strictEqual(distribution.auditWithdraw(rec.id, 1).ok, false)
})

test('分销：提现被拒金额退回可提现', () => {
  const r = distribution.applyAgent('u_w2', 'W2', '13800000015')
  const agent = distribution.auditAgent(r.apply.id, 1).agent
  distribution.addCommissionRecord(agent.agentId, 'ORD_W2', 500, 1) // 佣金 50

  distribution.applyWithdraw(agent.agentId, 30, '支付宝', '138')
  const rec = distribution.getWithdrawRecords(agent.agentId).find(x => x.status === 0)
  assert.strictEqual(distribution.auditWithdraw(rec.id, 2).ok, true)
  const a = distribution.getAgentById(agent.agentId)
  assert.strictEqual(a.frozenCommission, 0)
  assert.strictEqual(a.availableCommission, 50, '拒绝后金额应回到可提现')
})

// ---------- 拼团接入下单 ----------

test('拼团：拼团订单落库带拼团字段', () => {
  const item = itemsOf(1002)[0]
  item.price = 1599
  const order = mock.createOrder({
    items: [item],
    goodsAmount: 1599,
    totalPrice: 1599,
    totalCount: 1,
    isGroupBuy: true,
    groupBuyId: 'G_TEST',
    groupPrice: 1599
  })
  assert.strictEqual(order.isGroupBuy, true)
  assert.strictEqual(order.groupBuyId, 'G_TEST')
  assert.strictEqual(order.groupPrice, 1599)
  assert.strictEqual(mock.getOrderById(order.id).isGroupBuy, true)
})

test('拼团：订单号回写拼团并可反查', () => {
  const created = groupBuy.createGroup(1002, 'u_g1', '团长', '')
  assert.strictEqual(created.ok, true)
  const gid = created.group.id

  const attached = groupBuy.attachOrder(gid, 'D20240101000000')
  assert.strictEqual(attached.ok, true)
  assert.strictEqual(groupBuy.getGroupById(gid).orderNo, 'D20240101000000')
  assert.strictEqual(groupBuy.getGroupByOrderNo('D20240101000000').id, gid)
  // 不存在的拼团
  assert.strictEqual(groupBuy.attachOrder('G_NONE', 'D1').ok, false)
})

test('拼团：满员成团并发成团通知', () => {
  const created = groupBuy.createGroup(1002, 'u_owner', '团长', '')
  const joined = groupBuy.joinGroup(created.group.id, 'u_join', '团友', '')
  assert.strictEqual(joined.ok, true)
  assert.strictEqual(joined.success, true)
  assert.strictEqual(groupBuy.getGroupById(created.group.id).status, 1)
  assert.ok(notification.getNotifications('group').some(n => n.title === '拼团成功'))
})

test('拼团：过期未成团判定失败并发通知', () => {
  const created = groupBuy.createGroup(1002, 'u_exp', '过期团长', '')
  const data = groupBuy.getGroupBuyData()
  data.groups.find(g => g.id === created.group.id).expireTime = new Date(Date.now() - 1000).toISOString()
  groupBuy.saveGroupBuyData(data)

  const failed = groupBuy.checkGroupStatus(created.group.id)
  assert.strictEqual(failed.length, 1)
  assert.strictEqual(groupBuy.getGroupById(created.group.id).status, 2)
  assert.ok(notification.getNotifications('group').some(n => n.title === '拼团失败'))
})

test('拼团：我的拼团详情含商品与状态文案', () => {
  const created = groupBuy.createGroup(1002, 'u_mine', '我的团', '')
  const list = groupBuy.getMyGroupsDetail(mock)
  const mine = list.find(m => m.groupId === created.group.id)
  assert.ok(mine)
  assert.strictEqual(mine.goodsId, 1002)
  assert.strictEqual(mine.statusText, '拼团中')
  assert.ok(mine.goodsTitle.length > 0)
})

// ---------- 门店落地 ----------

test('门店：分仓库存校验与扣减回补', () => {
  const capacity = storeModule.getStoreStock(1, 1002)
  assert.ok(capacity >= 5, '容量应随门店+商品确定性分配')
  const items = [{ id: 1002, title: '测试商品', count: capacity }]
  assert.strictEqual(storeModule.checkStoreStock(1, items).ok, true)

  storeModule.deductStoreStock(1, items)
  assert.strictEqual(storeModule.getStoreStock(1, 1002), 0)
  assert.strictEqual(storeModule.checkStoreStock(1, [{ id: 1002, count: 1 }]).ok, false)

  storeModule.restoreStoreStock(1, items)
  assert.strictEqual(storeModule.getStoreStock(1, 1002), capacity)
})

test('门店：未选门店时校验失败', () => {
  assert.strictEqual(storeModule.checkStoreStock(0, [{ id: 1002, count: 1 }]).ok, false)
})

test('门店：自提订单扣门店分仓库存，总仓不变', () => {
  const totalBefore = mock.getGoodsById(1002).stock
  const storeBefore = storeModule.getStoreStock(1, 1002)

  const order = mock.createOrder({
    items: itemsOf(1002),
    goodsAmount: 499,
    totalPrice: 499,
    totalCount: 1,
    deliveryMode: 'selfPickup',
    storeId: 1,
    storeName: '精选商城·上海旗舰店'
  })
  assert.ok(order)
  assert.strictEqual(order.deliveryMode, 'selfPickup')
  assert.strictEqual(order.storeId, 1)
  assert.strictEqual(order.storeName, '精选商城·上海旗舰店')

  mock.payOrder(order.id)
  assert.strictEqual(storeModule.getStoreStock(1, 1002), storeBefore - 1, '扣门店分仓')
  assert.strictEqual(mock.getGoodsById(1002).stock, totalBefore, '总仓不动')
})

test('门店：自提订单发货生成提货码并通知可提货', () => {
  const order = mock.createOrder({
    items: itemsOf(1002),
    goodsAmount: 499,
    totalPrice: 499,
    totalCount: 1,
    deliveryMode: 'selfPickup',
    storeId: 2,
    storeName: '精选商城·北京国贸店'
  })
  mock.payOrder(order.id)
  mock.shipOrder(order.id)

  const shipped = mock.getOrderById(order.id)
  assert.strictEqual(shipped.status, 3)
  assert.ok(shipped.pickupCode, '自提订单应有提货码')
  assert.ok(notification.getNotifications('order').some(n => n.title === '备货完成，可提货'))
})

test('门店：快递订单不生成提货码', () => {
  const order = createSimpleOrder()
  mock.payOrder(order.id)
  mock.shipOrder(order.id)
  const shipped = mock.getOrderById(order.id)
  assert.ok(!shipped.pickupCode)
  assert.ok(notification.getNotifications('order').some(n => n.title === '您的订单已发货'))
})

test('门店：自提取消订单回补门店库存', () => {
  const storeBefore = storeModule.getStoreStock(3, 1002)
  const order = mock.createOrder({
    items: itemsOf(1002),
    goodsAmount: 499,
    totalPrice: 499,
    totalCount: 1,
    deliveryMode: 'selfPickup',
    storeId: 3,
    storeName: '精选商城·广州天河店'
  })
  // 未支付即取消：门店库存本来就没扣，应保持不变
  mock.cancelOrder(order.id)
  assert.strictEqual(storeModule.getStoreStock(3, 1002), storeBefore)
})

// ==========================================================================
// 后端适配层（utils/api/adapters.js）契约测试
// 这批用例不碰网络，纯函数；它们把「后端契约」钉死，后端改动时最先报警
// ==========================================================================

// ---------- 稳定 id ----------
test('适配器：hash53 稳定、非负、在安全整数内且区分度足够', () => {
  const a = ids.hash53('D20261026120000')
  assert.strictEqual(a, ids.hash53('D20261026120000'))   // 稳定
  assert.ok(a > 0 && a <= Number.MAX_SAFE_INTEGER, 'hash53 必须落在安全整数内: ' + a)
  assert.strictEqual(Number(String(a)), a, 'hash53 结果经 String/Number 往返不得变形')
  // 5 个种子订单号的散列互不相同（碰撞会串单，必须验）
  const nos = ['D20261026000001', 'D20261026000002', 'D20261026000003', 'D20261026000004', 'D20261026000005']
  const set = new Set(nos.map(n => ids.hash53(n)))
  assert.strictEqual(set.size, nos.length)
  // 19 位雪花 id 直接 Number 会丢精度，这正是要 hash53 的原因
  const snow = '1900000000000000001'
  assert.notStrictEqual(String(Number(snow)), snow)
})

// ---------- 无损 JSON 解析 ----------
test('无损解析：普通 JSON.parse 会丢雪花 id 精度，无损解析能还原', () => {
  const text = '{"id":1900000000000000001,"orderNo":"D1","payAmount":3978.5}'
  // 先确认这确实是个真问题（否则这层就是多余的）
  assert.strictEqual(JSON.parse(text).id, 1900000000000000000)   // 精度已丢
  assert.strictEqual(String(JSON.parse(text).id), '1900000000000000000')
  // 无损解析
  const o = jsonApi.parseLossless(text)
  assert.strictEqual(o.id, '1900000000000000001')   // 字符串形态存活
  assert.strictEqual(o.orderNo, 'D1')               // 短字符串不受影响
  assert.strictEqual(o.payAmount, 3978.5)           // 普通数字仍是 number
})

test('无损解析：不动字符串内容、短数字、嵌套结构', () => {
  // 字符串里出现形似长数字的内容不得被加引号破坏
  const o1 = jsonApi.parseLossless('{"spec":"{\\"颜色\\":\\"黑\\"}","id":1001}')
  assert.strictEqual(o1.spec, '{"颜色":"黑"}')
  assert.strictEqual(o1.id, 1001)
  // 短数字（含 15 位）保持 number
  assert.strictEqual(jsonApi.parseLossless('{"a":123456789012345}').a, 123456789012345)
  assert.strictEqual(typeof jsonApi.parseLossless('{"a":123456789012345}').a, 'number')
  // 嵌套对象与数组里的长整数
  const o2 = jsonApi.parseLossless('{"items":[{"skuId":1900000000000000003,"quantity":2}],"total":2}')
  assert.strictEqual(o2.items[0].skuId, '1900000000000000003')
  assert.strictEqual(o2.items[0].quantity, 2)
  // 负数与末尾无分隔符的形态
  assert.strictEqual(jsonApi.parseLossless('{"a":-1900000000000000001}').a, '-1900000000000000001')
  // 容错
  assert.strictEqual(jsonApi.parseLossless('{坏'), null)
  assert.strictEqual(jsonApi.parseLossless(''), null)
  assert.strictEqual(jsonApi.parseLossless(null), null)
  const obj = { a: 1 }
  assert.strictEqual(jsonApi.parseLossless(obj), obj)   // 已是对象则原样返回
})

// ---------- 订单状态双向表 ----------
test('适配器：订单状态双向映射表逐项钉死', () => {
  assert.deepStrictEqual(adapters.BE2FE, { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 5, 6: 6, 7: 7 })
  assert.deepStrictEqual(adapters.FE2BE, { 1: [0], 2: [1], 3: [2], 4: [3], 5: [4, 5], 6: [6], 7: [7] })
  // 后端 4已关闭(超时) 与 5已取消(主动) 都落到小程序 5已取消
  assert.strictEqual(adapters.beStatusToFe(4), 5)
  assert.strictEqual(adapters.beStatusToFe(5), 5)
  assert.strictEqual(adapters.beStatusToFe(7), 7)
  // 未知码不抛错（后端 OrderStatus.of 遇未知码会 500，客户端不能跟着崩）
  assert.strictEqual(adapters.beStatusToFe(99), 1)
  // tab 查询码
  assert.deepStrictEqual(adapters.feStatusQuery(5), [4, 5])
  assert.deepStrictEqual(adapters.feStatusQuery('refund'), [6, 7])
  assert.deepStrictEqual(adapters.feStatusQuery('all'), [])
})

// ---------- 规格：spec JSON ↔ skuKey ----------
test('适配器：spec JSON 串转 skuKey / 规格文案', () => {
  assert.strictEqual(adapters.specJsonToSkuKey('{"颜色":"曜石黑","存储":"128G"}'), '曜石黑|128G')
  assert.strictEqual(adapters.specJsonToSkuKey('{"颜色":"黑"}'), '黑')
  assert.strictEqual(adapters.specKeyToText('{"颜色":"曜石黑","存储":"128G"}'), '曜石黑 / 128G')
  // 容错：空/畸形/已是对象
  assert.strictEqual(adapters.specJsonToSkuKey(''), '')
  assert.strictEqual(adapters.specJsonToSkuKey(null), '')
  assert.strictEqual(adapters.specJsonToSkuKey('{不是json'), '')
  assert.strictEqual(adapters.specJsonToSkuKey('null'), '')
  assert.strictEqual(adapters.specJsonToSkuKey({ 颜色: '白' }), '白')
})

// ---------- 商品：扁平 SKU + SPU → 本地 SPU ----------
// 种子形态取自 mall-trade/sql/05-data-init.sql
const SPU_101 = {
  id: 101, categoryId: 1, categoryName: '手机数码', spuName: '智能手机 A1',
  mainImage: 'https://img.example.com/a1.png', detail: '6.7英寸 120Hz 5000mAh', brand: 'DemoBrand', status: 1
}
const SKU_1001 = { id: 1001, spuId: 101, spuName: '智能手机 A1', skuName: 'A1 曜石黑 128G', spec: '{"颜色":"曜石黑","存储":"128G"}', price: 1999, originalPrice: 2299, image: 'https://img.example.com/a1-black.png', stock: 100, status: 1 }
const SKU_1002 = { id: 1002, spuId: 101, spuName: '智能手机 A1', skuName: 'A1 珍珠白 128G', spec: '{"颜色":"珍珠白","存储":"128G"}', price: 1999, originalPrice: 2299, image: 'https://img.example.com/a1-white.png', stock: 100, status: 1 }

test('适配器：SpuDetailDTO + SKU 列表合成 SPU 粒度商品', () => {
  const g = adapters.buildGoodsFromSkuDtos(SPU_101, [SKU_1001, SKU_1002])
  assert.strictEqual(g.id, ids.hash53(101))
  assert.strictEqual(g.spuId, '101')            // 原样字符串，不 Number
  assert.strictEqual(g.title, '智能手机 A1')
  assert.strictEqual(g.category, 'digital')     // 扁平 SKU 行没有 category，必须来自 SPU
  assert.strictEqual(g.price, 1999)             // 最低价 SKU
  assert.strictEqual(g.originalPrice, 2299)
  assert.strictEqual(g.stock, 200)              // SKU 库存求和
  assert.strictEqual(g.sales, 0)                // 后端无销量字段
  // 后端种子图是 img.example.com（解析不了），过滤成空串让卡片回落 emoji
  assert.strictEqual(g.image, '')
  assert.strictEqual(adapters.usableImage('https://cdn.myshop.com/a1.png'), 'https://cdn.myshop.com/a1.png')
  assert.strictEqual(adapters.usableImage('https://img.example.com/a1.png'), '')
  assert.strictEqual(adapters.usableImage(''), '')
  // 规格维度由 SKU 反推
  assert.deepStrictEqual(g.specs, [
    { name: '颜色', values: ['曜石黑', '珍珠白'] },
    { name: '存储', values: ['128G'] }
  ])
  // 每个维度的首值拼起来必须命中一个真实 SKU —— sku-sheet 打开时就是按这个默认选中的
  const defaultKey = g.specs.map(s => s.values[0]).join('|')
  assert.ok(g.skus.some(s => s.key === defaultKey), '默认选中组合必须命中 SKU: ' + defaultKey)
  assert.strictEqual(g.skus[0].key, '曜石黑|128G')
  assert.strictEqual(g.skus[0].skuId, '1001')   // 字符串，下单回传用
  assert.strictEqual(g.skus[0].price, 1999)
  assert.strictEqual(g.skus[0].stock, 100)
})

test('适配器：合成商品必须带数组字段（页面无保护地读它们）', () => {
  const g = adapters.buildGoodsFromSkuDtos(SPU_101, [SKU_1001])
  // detail.wxml 对 goods.detail 做 wx:for —— 字符串会被逐字符渲染
  assert.ok(Array.isArray(g.detail), 'detail 必须是数组')
  assert.ok(g.detail.length > 0)
  assert.strictEqual(g.detail[0], '6.7英寸 120Hz 5000mAh')
  assert.ok(Array.isArray(g.galleryImages) && g.galleryImages.length === 4)
  assert.ok(Array.isArray(g.detailImages) && g.detailImages.length === 4)
  // review.js:98 会取 g.galleryImages[2]，undefined 会在 onLaunch 抛错
  assert.ok(typeof g.galleryImages[2] === 'string')
  assert.strictEqual(typeof g.sales, 'number')
  assert.ok(Array.isArray(g.tags))
  assert.strictEqual(typeof g.emoji, 'string')
  assert.ok(g.emoji.length > 0)
})

test('适配器：后端分类转本地分类（含未知分类兜底）', () => {
  const list = adapters.toLocalCategories([
    { id: 1, name: '手机数码' }, { id: 2, name: '服饰鞋包' }, { id: 9, name: '未知类目' }
  ])
  assert.strictEqual(list[0].id, 'all')
  assert.strictEqual(list[1].id, 'digital')
  assert.strictEqual(list[1].icon, '📱')
  assert.strictEqual(list[3].id, 'c9')        // 未知分类给稳定 slug，筛选仍可用
  assert.strictEqual(list[1].serverId, '1')
})

// ---------- 订单镜像 ----------
const ORDER_DTO = {
  // 注意：id 写成字符串。后端 Jackson 把 Long 序列化成裸 JSON 数字，19 位雪花值在
  // JSON.parse 那一刻就会失真（见下方「雪花 id」用例），所以能安全使用的形态只有字符串。
  id: '1900000000000000001', orderNo: 'D20261026120000', userId: 2,
  totalAmount: 3998, discountAmount: 20, payAmount: 3978,
  userCouponId: 5001, paymentNo: 'P20261026120000', status: 0, statusDesc: '待支付',
  source: 1, addressSnapshot: '{"receiverName":"张三","receiverPhone":"13800000000","province":"上海市","city":"上海市","district":"浦东新区","detailAddress":"世纪大道100号","isDefault":1}',
  items: [
    { id: 1, orderId: '1900000000000000001', orderNo: 'D20261026120000', skuId: '1001', skuName: 'A1 曜石黑 128G', spec: '{"颜色":"曜石黑","存储":"128G"}', image: 'https://img.example.com/a1-black.png', price: 1999, quantity: 2, totalAmount: 3998 }
  ],
  payTime: null, deliveryTime: null, confirmTime: null, closeTime: null,
  createdTime: '2026-10-26T12:00:00'
}
// 目录查询：把 skuId 1001 关联到本地 goods 1001
const lookupGoods = {
  goodsForSkuId: skuId => (String(skuId) === '1001' ? mock.getGoodsById(1001) : null)
}

test('适配器：OrderDTO → 本地订单', () => {
  const o = adapters.mirrorFromServer(ORDER_DTO, lookupGoods, { payTimeoutMs: 30 * 60 * 1000 })
  assert.strictEqual(o.id, ids.hash53('D20261026120000'))   // 不用雪花 id
  assert.strictEqual(o.orderNo, 'D20261026120000')
  assert.strictEqual(o._serverId, '1900000000000000001')    // 雪花 id 存字符串
  assert.strictEqual(o.status, 1)                          // 后端 0待支付 → 本地 1待付款
  assert.strictEqual(o.totalPrice, 3978)                   // 以服务端 payAmount 为准
  assert.strictEqual(o.goodsAmount, 3998)
  assert.strictEqual(o.couponAmount, 20)                   // discountAmount
  assert.strictEqual(o.freight, 0)                         // 后端无运费
  assert.strictEqual(o.pointsUsed, 0)
  assert.strictEqual(o.pointsAmount, 0)
  assert.strictEqual(o.createTime, '2026-10-26 12:00:00')  // ISO → 本地格式
  assert.ok(o.payDeadline > 0, '待支付订单应算出超时时间戳')
  assert.strictEqual(o.stockDeducted, false)
  assert.strictEqual(o.paymentNo, 'P20261026120000')
  assert.strictEqual(o.statusDesc, '待支付')
  assert.strictEqual(o._mirrored, true)
  assert.deepStrictEqual(o.address.region, ['上海市', '上海市', '浦东新区'])
  assert.strictEqual(o.address.name, '张三')
  // items
  assert.strictEqual(o.items.length, 1)
  const it = o.items[0]
  assert.strictEqual(it.skuId, '1001')
  assert.strictEqual(it.count, 2)                          // quantity → count
  assert.strictEqual(it.skuKey, '曜石黑|128G')              // spec JSON → skuKey
  assert.strictEqual(it.spec, '曜石黑 / 128G')
  assert.strictEqual(it.price, 1999)
  assert.strictEqual(it.id, 1001)                          // 命中目录 → 本地 goods id
  // spuName 取自目录查询结果（真实 remote 模式下即后端 SPU 名，此处 lookup 指向本地目录）
  assert.strictEqual(it.spuName, '星野 X10 智能手机')
  assert.strictEqual(o.totalCount, 2)
})

test('适配器：已支付订单的 payDeadline 清零、时间字段各就各位', () => {
  const paid = Object.assign({}, ORDER_DTO, {
    status: 1, payTime: '2026-10-26T12:05:00', deliveryTime: '2026-10-27T09:00:00'
  })
  const o = adapters.mirrorFromServer(paid, lookupGoods, { payTimeoutMs: 30 * 60 * 1000 })
  assert.strictEqual(o.status, 2)
  assert.strictEqual(o.payDeadline, 0)
  assert.strictEqual(o.stockDeducted, true)
  assert.strictEqual(o.payTime, '2026-10-26 12:05:00')
  assert.strictEqual(o.shipTime, '2026-10-27 09:00:00')     // deliveryTime → shipTime
})

test('适配器：addressSnapshot 为 null/畸形时不得抛错（秒杀单是 null）', () => {
  assert.strictEqual(adapters.parseAddressSnapshot(null), null)
  assert.strictEqual(adapters.parseAddressSnapshot(''), null)
  assert.strictEqual(adapters.parseAddressSnapshot('{坏json'), null)
  assert.strictEqual(adapters.parseAddressSnapshot('null'), null)
  const o = adapters.mirrorFromServer(Object.assign({}, ORDER_DTO, { addressSnapshot: null }), lookupGoods, {})
  assert.strictEqual(o.address, null)
})

test('适配器：镜像合并保留本地专有字段', () => {
  // 本地已有一条订单：支付后有 paymentNo，用户填了备注、用了积分
  const existing = {
    id: 123, orderNo: 'D1', status: 2, paymentNo: 'P1', remark: '加急发货',
    pointsUsed: 100, pointsAmount: 1, agentId: 'A9', refundReason: '不想要了',
    payDeadline: 0, stockDeducted: true, _local: false, _mirrored: true
  }
  // 服务端 GET /order/{orderNo} 的响应里没有 paymentNo / remark / pointsUsed / agentId
  const mirrored = adapters.mirrorFromServer(
    Object.assign({}, ORDER_DTO, { orderNo: 'D1', status: 1, paymentNo: undefined }),
    lookupGoods, {}
  )
  const merged = adapters.mergeMirror(existing, mirrored)
  assert.strictEqual(merged.paymentNo, 'P1', 'paymentNo 服务端给不出，必须保留')
  assert.strictEqual(merged.remark, '加急发货')
  assert.strictEqual(merged.pointsUsed, 100)
  assert.strictEqual(merged.agentId, 'A9')
  assert.strictEqual(merged.refundReason, '不想要了')
  assert.strictEqual(merged.status, 2, '无本地状态锁时以服务端状态为准')
})

test('适配器：本地演示把订单推进到售后中后，镜像不得把状态打回', () => {
  const existing = {
    id: 123, orderNo: 'D1', status: 6, _localStatusOverride: true,
    serverStatus: 2, refundFrom: 2, applyRefundTime: '2026-10-26 13:00:00', _mirrored: true
  }
  const mirrored = adapters.mirrorFromServer(
    Object.assign({}, ORDER_DTO, { orderNo: 'D1', status: 1 }), lookupGoods, {}
  )
  const merged = adapters.mergeMirror(existing, mirrored)
  assert.strictEqual(merged.status, 6, '有本地状态锁时保留本地状态')
  assert.strictEqual(merged.serverStatus, 2)
  assert.strictEqual(merged.refundFrom, 2)
  // 清掉锁后，服务端状态应当能透过来
  const unlocked = adapters.mergeMirror(Object.assign({}, existing, { _localStatusOverride: false }), mirrored)
  assert.strictEqual(unlocked.status, 2)
})

test('适配器：本地时间解析兼容 ISO / 数组 / 本地格式 / 空值', () => {
  assert.strictEqual(adapters.parseLocalDateTime('2026-10-26T12:00:00'), '2026-10-26 12:00:00')
  assert.strictEqual(adapters.parseLocalDateTime('2026-10-26T12:00:00.123'), '2026-10-26 12:00:00')
  assert.strictEqual(adapters.parseLocalDateTime([2026, 10, 26, 12, 0, 0]), '2026-10-26 12:00:00')
  assert.strictEqual(adapters.parseLocalDateTime('2026-10-26 12:00:00'), '2026-10-26 12:00:00')
  assert.strictEqual(adapters.parseLocalDateTime(null), '')
  assert.strictEqual(adapters.parseLocalDateTime(''), '')
  assert.strictEqual(adapters.dateTimeToMs('2026-10-26T12:00:00'),
    new Date(2026, 9, 26, 12, 0, 0).getTime())
  assert.strictEqual(adapters.dateTimeToMs(null), 0)
})

// ---------- 购物车 / 券 / 地址 ----------
test('适配器：CartItemDTO → 本地购物车条目', () => {
  const item = adapters.cartItemDtoToLocal(
    { id: 9, userId: 2, skuId: 1001, skuName: 'A1 曜石黑 128G', image: 'x.png', price: 1999, spec: '{"颜色":"曜石黑","存储":"128G"}', quantity: 3, checked: 1 },
    mock.getGoodsById(1001)
  )
  assert.strictEqual(item.id, 1001)            // 命中目录 → 本地 goods id
  assert.strictEqual(item.count, 3)            // quantity → count
  assert.strictEqual(item.skuKey, '曜石黑|128G')
  assert.strictEqual(item.spec, '曜石黑 / 128G')
  assert.strictEqual(item.skuId, '1001')
  assert.strictEqual(item.price, 1999)
  // 目录里查不到该 sku 时也得给出可用条目（不能返回 undefined）
  const orphan = adapters.cartItemDtoToLocal({ skuId: 999999, skuName: 'X', price: 1, quantity: 1, spec: null }, null)
  assert.strictEqual(orphan.skuKey, '')
  assert.ok(orphan.id > 0)
})

test('适配器：UserCouponDTO → 本地券（含折扣券与状态映射）', () => {
  const fixed = adapters.userCouponDtoToLocal({
    id: 7001, couponId: 5001, couponName: '满100减20券', couponType: 0,
    thresholdAmount: 100, discountAmount: 20, status: 0,
    getTime: '2026-10-01T10:00:00', expireTime: '2026-11-01T10:00:00'
  })
  assert.strictEqual(fixed.title, '满100减20券')
  assert.strictEqual(fixed.amount, 20)
  assert.strictEqual(fixed.minAmount, 100)
  assert.strictEqual(fixed.status, 0)
  assert.strictEqual(fixed.couponId, '5001')
  assert.ok(fixed.expireTime > fixed.receiveTime)
  // 折扣券：本地模型只有固定抵扣额，amount 置 0，由结算时按金额换算
  const rate = adapters.userCouponDtoToLocal({
    id: 7002, couponId: 5002, couponName: '九折券', couponType: 1, discountRate: 0.9,
    thresholdAmount: 0, status: 1
  })
  assert.strictEqual(rate.type, 1)
  assert.strictEqual(rate.rate, 0.9)
  assert.strictEqual(rate.amount, 0)
  assert.ok(rate.desc.indexOf('9') > -1, '折扣券文案应体现折扣: ' + rate.desc)
  assert.strictEqual(rate.status, 1)           // 后端 1锁定 → 本地 1已使用
  // 后端 3过期 → 本地 2已过期
  assert.strictEqual(adapters.userCouponDtoToLocal({ id: 1, status: 3 }).status, 2)
  assert.strictEqual(adapters.COUPON_STATUS[3], 2)
})

test('适配器：地址双向映射（id 以字符串回传，避免雪花精度丢失）', () => {
  const local = adapters.toLocalAddress({
    id: '1900000000000000002', receiverName: '李四', receiverPhone: '13900000000',
    province: '广东省', city: '深圳市', district: '南山区', detailAddress: '科技园1号', isDefault: 1
  })
  assert.strictEqual(local.serverId, '1900000000000000002')
  assert.strictEqual(local.name, '李四')
  assert.deepStrictEqual(local.region, ['广东省', '深圳市', '南山区'])
  assert.strictEqual(local.regionText, '广东省 深圳市 南山区')
  assert.strictEqual(local.detail, '科技园1号')
  assert.strictEqual(local.isDefault, true)
  assert.ok(local.id > 0 && local.id <= Number.MAX_SAFE_INTEGER)
  // 回传
  const dto = adapters.addressToDto(local)
  assert.strictEqual(dto.id, '1900000000000000002')   // 字符串 → Jackson 强转 Long
  assert.strictEqual(dto.province, '广东省')
  assert.strictEqual(dto.isDefault, 1)
  const fresh = adapters.addressToDto({ name: '王五', region: ['北京市'], detail: 'x' })
  assert.strictEqual(fresh.id, undefined)             // 新增地址不带 id
  assert.strictEqual(fresh.city, '')
})

// ---------- 配置与模式分发 ----------
test('配置：默认必须是 mock 模式（误改开关会把整个 Demo 弄坏）', () => {
  const config = require('./utils/config')
  const api = require('./utils/api')
  assert.strictEqual(config.API_MODE, 'mock')
  assert.strictEqual(config.API_BASE_URL, 'http://127.0.0.1:8080')  // 与 mall-web 同端口
  assert.strictEqual(api.isRemote(), false)
  api.CHAINS.forEach(c => assert.strictEqual(api.isRemote(c), false, c + ' 默认应为 mock'))
  assert.deepStrictEqual(api.modeMap().chains, {
    catalog: 'mock', cart: 'mock', order: 'mock', pay: 'mock', coupon: 'mock', address: 'mock'
  })
  api.warnContradictions()   // mock 模式下不应抛错
})

test('配置：API_OVERRIDE 可按链路覆盖，且不污染其它链路', () => {
  const config = require('./utils/config')
  const api = require('./utils/api')
  const savedMode = config.API_MODE
  const savedOverride = Object.assign({}, config.API_OVERRIDE)
  try {
    // 全局 mock 时，单链路显式打开 remote
    config.API_OVERRIDE.catalog = true
    assert.strictEqual(api.isRemote('catalog'), true)
    assert.strictEqual(api.isRemote('order'), false)
    // 全局 remote 时，单链路回退到本地
    config.API_MODE = 'remote'
    assert.strictEqual(api.isRemote('order'), true)
    config.API_OVERRIDE.order = false
    assert.strictEqual(api.isRemote('order'), false)
    assert.strictEqual(api.isRemote('cart'), true)
    // null 表示跟随全局
    config.API_OVERRIDE.order = null
    assert.strictEqual(api.isRemote('order'), true)
  } finally {
    config.API_MODE = savedMode
    Object.keys(savedOverride).forEach(k => { config.API_OVERRIDE[k] = savedOverride[k] })
  }
  assert.strictEqual(api.isRemote(), false)
})

// ==========================================================================
// 请求层（utils/request.js）与登录（utils/api/auth.js）
// ==========================================================================

test('请求层：URL 拼接（尾斜杠 / 无前导斜杠 / query 编码 / 空值跳过）', () => {
  assert.strictEqual(requestApi.buildUrl('/product/page'), 'http://127.0.0.1:8080/product/page')
  assert.strictEqual(requestApi.buildUrl('product/page'), 'http://127.0.0.1:8080/product/page')
  assert.strictEqual(requestApi.buildUrl('/x'), 'http://127.0.0.1:8080/x')
  assert.strictEqual(
    requestApi.buildUrl('/x', { a: 1, b: undefined, c: null, d: '中文' }),
    'http://127.0.0.1:8080/x?a=1&d=%E4%B8%AD%E6%96%87'
  )
})

test('请求层：拆 Result 信封，响应里的雪花 id 不被削精度', async () => {
  installRequest(replyJson('{"code":200,"msg":"ok","data":{"id":1900000000000000001,"name":"x"}}'))
  const d = await requestApi.request('/user/info')
  assert.strictEqual(d.id, '1900000000000000001')   // 无损解析的功劳
  assert.strictEqual(d.name, 'x')
  assert.strictEqual(lastRequest().method, 'GET')
  assert.strictEqual(lastRequest().url, 'http://127.0.0.1:8080/user/info')
  assert.strictEqual(lastRequest().dataType, 'text')  // 必须拿文本，否则精度已丢
  assert.strictEqual(netStat.toastCount, 0)
})

test('请求层：query 拼接与 Authorization 注入（auth:false 不注入）', async () => {
  wx.setStorageSync('apiAuth', { token: 'T1' })
  installRequest(replyJson({ code: 200, data: true }))
  await requestApi.request('/cart/add', {
    method: 'POST',
    query: { skuId: '1900000000000000003', quantity: 2 }
  })
  const r = lastRequest()
  assert.strictEqual(r.method, 'POST')
  assert.strictEqual(r.url, 'http://127.0.0.1:8080/cart/add?skuId=1900000000000000003&quantity=2')
  assert.strictEqual(r.header.Authorization, 'Bearer T1')

  installRequest(replyJson({ code: 200, data: true }))
  await requestApi.request('/product/page', { auth: false })
  assert.strictEqual(lastRequest().header.Authorization, undefined)
})

test('请求层：401 触发一次静默重登并重放（用新 token）', async () => {
  wx.setStorageSync('apiAuth', { token: 'EXPIRED' })
  installLogin(opts => opts.success({ code: 'c1' }))
  installRequest(opts => {
    if (opts.url.indexOf('/user/wx-login') > -1) {
      return replyJson({ code: 200, data: { token: 'T2', userId: '2', nickname: '微信用户' } })(opts)
    }
    if (opts.header.Authorization === 'Bearer EXPIRED') {
      return replyJson({ code: 401, msg: '未登录或登录已过期' })(opts)
    }
    return replyJson({ code: 200, data: { ok: true } })(opts)
  })
  const d = await requestApi.request('/cart')
  assert.strictEqual(d.ok, true)
  assert.strictEqual(netStat.loginCount, 1, '应恰好重登一次')
  assert.strictEqual(netStat.toastCount, 0, '重登成功不应打扰用户')
  assert.strictEqual(lastRequest().header.Authorization, 'Bearer T2', '重放须用新 token')
  // 登录结果要回写本地 userInfo：分销/拼团/评价都读 user.getUserId()
  assert.strictEqual(userModule.getUserId(), '2')
  assert.strictEqual(userModule.getDisplayName(), '微信用户')
})

test('请求层：重登后仍失败则 reject 并提示，且不递归重试', async () => {
  wx.setStorageSync('apiAuth', { token: 'EXPIRED' })
  installLogin(opts => opts.success({ code: 'c1' }))
  installRequest(opts => {
    if (opts.url.indexOf('/user/wx-login') > -1) {
      return replyJson({ code: 200, data: { token: 'T3', userId: '2' } })(opts)
    }
    return replyJson({ code: 401, msg: '未登录或登录已过期' })(opts)
  })
  await assert.rejects(() => requestApi.request('/cart'), err => err.code === 401)
  assert.strictEqual(netStat.loginCount, 1, '只重登一次，不得递归')
  assert.strictEqual(netStat.toastCount, 1)
})

test('请求层：非 200 业务码 reject 并默认 toast，silent 时不打扰', async () => {
  installRequest(replyJson({ code: 500, msg: '库存不足' }))
  await assert.rejects(
    () => requestApi.request('/order/create', { method: 'POST' }),
    err => err.code === 500 && err.msg === '库存不足'
  )
  assert.strictEqual(netStat.toastCount, 1)
  assert.strictEqual(netStat.toastMsg, '库存不足')

  installRequest(replyJson({ code: 400, msg: '缺少幂等键' }))
  await assert.rejects(
    () => requestApi.request('/order/create', { method: 'POST', silent: true }),
    err => err.code === 400
  )
  assert.strictEqual(netStat.toastCount, 0)
})

test('请求层：网络失败 / 响应非 JSON / data 为 null', async () => {
  installRequest(opts => opts.fail({ errMsg: 'request:fail timeout' }))
  await assert.rejects(() => requestApi.request('/product/page'), err => err.code === -1)
  assert.strictEqual(netStat.toastCount, 1)

  installRequest(replyJson('<html>502 Bad Gateway</html>'))
  await assert.rejects(() => requestApi.request('/product/page'), err => err.code === -1)

  installRequest(replyJson('{"code":200,"msg":"ok","data":null}'))
  assert.strictEqual(await requestApi.request('/pay/P1'), null)
})

test('请求层：环境不支持 wx.request 时 reject 而不是抛异常', async () => {
  const saved = wx.request
  delete wx.request
  await assert.rejects(
    () => requestApi.request('/product/page', { silent: true }),
    err => err.code === -1
  )
  wx.request = saved
})

test('登录：微信登录换 token、deviceId 稳定、退出清态', async () => {
  installLogin(opts => opts.success({ code: 'c1' }))
  installRequest(replyJson({
    code: 200,
    data: { token: 'T1', userId: '2', username: 'wx_abc', nickname: '微信用户', role: 'USER' }
  }))
  const auth = await authApi.login()
  assert.strictEqual(auth.token, 'T1')
  assert.strictEqual(authApi.getToken(), 'T1')
  assert.strictEqual(authApi.getUserId(), '2')
  assert.strictEqual(authApi.isLoggedIn(), true)

  // 请求体必须带 code 与 deviceId（deviceId 决定后端认不认得出「同一个我」）
  // 注意：wx.request 收到的 data 是对象，序列化由微信自己做
  const sent = reqLog.filter(r => r.url.indexOf('/user/wx-login') > -1)[0]
  assert.strictEqual(sent.data.code, 'c1')
  assert.strictEqual(sent.data.deviceId, authApi.getDeviceId())
  assert.ok(authApi.getDeviceId().indexOf('dev_') === 0)

  // 已登录时 ensureLogin 不再发请求
  const before = reqLog.length
  await authApi.ensureLogin()
  assert.strictEqual(reqLog.length, before)

  // 再次登录（等价于静默重登）：deviceId 必须不变，否则会新建一个空账户
  const dev = authApi.getDeviceId()
  await authApi.login()
  assert.strictEqual(authApi.getDeviceId(), dev, 'deviceId 必须永久稳定')

  // 退出登录只清后端登录态
  authApi.logout()
  assert.strictEqual(authApi.getToken(), '')
  assert.strictEqual(authApi.isLoggedIn(), false)
})

// ==========================================================================
// 远端目录聚合（utils/api/catalog.js）与预取门（utils/cache.js）
// 用「只把 catalog 一条链路切到 remote」的方式隔离测试，不影响其它链路
// ==========================================================================

const SPU_102 = {
  id: 102, categoryId: 1, categoryName: '手机数码', spuName: '无线降噪耳机',
  mainImage: 'https://img.example.com/e1.png', detail: '主动降噪 30小时续航', brand: 'DemoBrand'
}
const SKU_1003 = { id: 1003, spuId: 102, spuName: '无线降噪耳机', skuName: '降噪耳机 标准版', spec: '{"颜色":"黑"}', price: 299, originalPrice: 399, image: 'https://img.example.com/e1.png', stock: 50 }

function installCatalogStub() {
  installRequest(opts => {
    if (opts.url.indexOf('/product/categories') > -1) {
      return replyJson({ code: 200, data: [{ id: 1, name: '手机数码' }, { id: 2, name: '服饰鞋包' }] })(opts)
    }
    if (opts.url.indexOf('/product/page') > -1) {
      return replyJson({ code: 200, data: { total: 3, pages: 1, list: [SKU_1001, SKU_1002, SKU_1003] } })(opts)
    }
    if (opts.url.indexOf('/product/spu/101') > -1) return replyJson({ code: 200, data: SPU_101 })(opts)
    if (opts.url.indexOf('/product/spu/102') > -1) return replyJson({ code: 200, data: SPU_102 })(opts)
    return replyJson({ code: 200, data: null })(opts)
  })
}

test('目录：remote 模式把扁平 SKU 聚合成 SPU 粒度商品', async () => {
  configModule.API_OVERRIDE.catalog = true
  try {
    installCatalogStub()
    cacheApi.reset()
    await cacheApi.ready()
    assert.strictEqual(cacheApi.isReady(), true)

    // 后端 3 行 SKU（其中 2 行同属 SPU 101）→ 本地 2 张卡片
    const list = mock.getGoodsList()
    assert.strictEqual(list.length, 2, '同一 SPU 的多规格必须合成一张卡片')

    // 用后端 spuId 也能查到（详情页 URL 可能是 spuId 或本地 id）
    const g = mock.getGoodsById(101)
    assert.strictEqual(g.title, '智能手机 A1')
    assert.strictEqual(g.spuId, '101')
    assert.strictEqual(g.skus.length, 2)
    assert.strictEqual(g.skus[0].key, '曜石黑|128G')
    assert.strictEqual(mock.getSkuPrice(g, '珍珠白|128G'), 1999)
    assert.strictEqual(mock.specText(g, '曜石黑|128G'), '曜石黑 / 128G')
    assert.strictEqual(mock.getSkuStock(g, '珍珠白|128G'), 100)

    // skuId → 商品索引（购物车水合与订单镜像要用）
    assert.strictEqual(catalogApi.goodsForSkuId('1001').spuId, '101')
    assert.strictEqual(catalogApi.goodsForSkuId('999999'), null)

    // 分类：后端数字 id → 本地 slug，首页/搜索的分类筛选继续可用
    assert.strictEqual(mock.getCategories()[1].id, 'digital')
    assert.strictEqual(mock.getCategories()[1].icon, '📱')

    // 秒杀区块在 remote 模式为空 → index.wxml 的 wx:if 自动隐藏（无需改 WXML）
    assert.deepStrictEqual(mock.getFlashSale(), { endsAt: 0, list: [] })

    // 热搜词必须真能搜到东西（否则首页点了是空结果）
    const kws = mock.getHotKeywords()
    assert.ok(kws.length > 0)
    assert.ok(mock.searchGoods(kws[0]).length > 0, '热搜词应能搜到商品: ' + kws[0])

    // 轮播由商品现搭，点击跳商品详情
    const banners = mock.getBanners()
    assert.strictEqual(banners.length, 2)
    assert.strictEqual(banners[0].linkType, 'goods')

    // order 链路切到 remote 后不得再预置本地示例订单（否则会混进订单列表）
    resetStore()
    configModule.API_OVERRIDE.order = true
    mock.ensureSeedOrders()
    assert.strictEqual(mock.getOrders().length, 0)
    configModule.API_OVERRIDE.order = null
    // 回到本地链路时照常预置（mock 模式行为不变）
    resetStore()
    mock.ensureSeedOrders()
    assert.strictEqual(mock.getOrders().length, 2)
  } finally {
    cacheApi.reset()
    configModule.API_OVERRIDE.catalog = null
  }
})

test('目录：预取失败时 ready() reject，恢复后再调用会重试', async () => {
  configModule.API_OVERRIDE.catalog = true
  try {
    cacheApi.reset()
    installRequest(opts => opts.fail({ errMsg: 'request:fail' }))
    await assert.rejects(() => cacheApi.ready(), err => err.code === -1)
    assert.strictEqual(cacheApi.isReady(), false)
    assert.ok(cacheApi.getError(), '应记录错误供页面展示')

    // 后端恢复后重试：不能卡在错误态里出不来
    installCatalogStub()
    await cacheApi.ready()
    assert.strictEqual(cacheApi.isReady(), true)
    assert.strictEqual(mock.getGoodsList().length, 2)
  } finally {
    cacheApi.reset()
    configModule.API_OVERRIDE.catalog = null
  }
})

test('目录：单个 SPU 详情取不到时退化为用扁平 SKU 行合成，不拖垮整列表', async () => {
  configModule.API_OVERRIDE.catalog = true
  try {
    installRequest(opts => {
      if (opts.url.indexOf('/product/categories') > -1) return replyJson({ code: 200, data: [] })(opts)
      if (opts.url.indexOf('/product/page') > -1) {
        return replyJson({ code: 200, data: { total: 3, pages: 1, list: [SKU_1001, SKU_1003] } })(opts)
      }
      if (opts.url.indexOf('/product/spu/102') > -1) return replyJson({ code: 200, data: SPU_102 })(opts)
      // spu/101 详情故意 500
      return replyJson({ code: 500, msg: '系统繁忙' })(opts)
    })
    cacheApi.reset()
    await cacheApi.ready()
    const list = mock.getGoodsList()
    assert.strictEqual(list.length, 2)
    const g101 = mock.getGoodsById(101)
    assert.ok(g101, '详情失败的 SPU 仍应出现在列表里')
    assert.strictEqual(g101.title, '智能手机 A1')          // 从扁平 SKU 行的 spuName 兜底
    assert.strictEqual(g101.skus[0].key, '曜石黑|128G')
    assert.strictEqual(g101.sales, 0)
  } finally {
    cacheApi.reset()
    configModule.API_OVERRIDE.catalog = null
  }
})

// ==========================================================================
// 订单镜像（mock.js 的镜像原语）—— remote 模式下本地专有能力靠它继续工作
// ==========================================================================

test('镜像：upsertOrder 按订单号合并，保留本地专有字段', () => {
  resetStore()   // 清掉 beforeEach 预置的演示订单，本组用例只关心镜像订单
  const local = {
    id: 555, orderNo: 'D20261026120000', status: 2, paymentNo: 'P1',
    remark: '加急发货', pointsUsed: 100, _mirrored: true
  }
  mock.upsertOrder(local)
  // 服务端再次下发同一条（GET /order/{orderNo} 的响应里没有 paymentNo/remark/pointsUsed）
  const mirrored = adapters.mirrorFromServer(
    Object.assign({}, ORDER_DTO, { paymentNo: undefined }), lookupGoods, {}
  )
  const merged = mock.upsertOrder(mirrored)
  assert.strictEqual(mock.getOrders().length, 1, '同一订单号必须合并成一条，不能新增')
  assert.strictEqual(merged.paymentNo, 'P1')
  assert.strictEqual(merged.remark, '加急发货')
  assert.strictEqual(merged.pointsUsed, 100)
  assert.strictEqual(mock.getOrderByNo('D20261026120000').id, merged.id)
})

test('镜像：本地状态锁保证售后状态不被服务端覆盖回去', () => {
  resetStore()
  // 待发货(后端1 → 本地2)才可申请售后
  const mirrored = adapters.mirrorFromServer(
    Object.assign({}, ORDER_DTO, { status: 1 }), lookupGoods, {}
  )
  mock.upsertOrder(mirrored)
  const id = mirrored.id

  assert.strictEqual(mock.applyRefund(id, '不想要了'), true)
  assert.strictEqual(mock.getOrderById(id).status, 6)
  assert.strictEqual(mock.getOrderById(id)._localStatusOverride, true)

  // 服务端状态仍是「已支付」，镜像不得把「售后中」打回去
  mock.upsertOrder(adapters.mirrorFromServer(Object.assign({}, ORDER_DTO, { status: 1 }), lookupGoods, {}))
  assert.strictEqual(mock.getOrderById(id).status, 6, '售后中不得被服务端状态覆盖')
  assert.strictEqual(mock.getOrderById(id).refundReason, '不想要了')

  // 同意退款 → 已退款，服务端再下发也不得回退
  assert.strictEqual(mock.agreeRefund(id), true)
  assert.strictEqual(mock.getOrderById(id).status, 7)
  mock.upsertOrder(adapters.mirrorFromServer(Object.assign({}, ORDER_DTO, { status: 1 }), lookupGoods, {}))
  assert.strictEqual(mock.getOrderById(id).status, 7)
})

test('镜像：撤销退款申请后释放状态锁，服务端状态重新生效', () => {
  resetStore()
  const mirrored = adapters.mirrorFromServer(
    Object.assign({}, ORDER_DTO, { status: 1 }), lookupGoods, {}
  )
  mock.upsertOrder(mirrored)
  const id = mirrored.id
  mock.applyRefund(id, 'x')
  assert.strictEqual(mock.getOrderById(id).status, 6)
  mock.cancelRefund(id)
  assert.strictEqual(mock.getOrderById(id).status, 2)
  assert.strictEqual(mock.getOrderById(id)._localStatusOverride, false)
  // 锁释放后，服务端状态（已发货 → 3）可以透过来
  mock.upsertOrder(adapters.mirrorFromServer(Object.assign({}, ORDER_DTO, { status: 2 }), lookupGoods, {}))
  assert.strictEqual(mock.getOrderById(id).status, 3)
})

test('镜像：readMirroredOrders 排除本地下单（拼团）与本地已删除订单', () => {
  resetStore()
  const a = adapters.mirrorFromServer(ORDER_DTO, lookupGoods, {})
  mock.upsertOrder(a)
  // 本地营销模块下的单（如拼团）带 _local:true，不该出现在订单 tab 里
  mock.upsertOrder({ id: 999, orderNo: 'LOCAL1', status: 1, _local: true, items: [], _mirrored: false })
  assert.strictEqual(mock.readMirroredOrders().length, 1)
  assert.strictEqual(mock.readMirroredOrders()[0].id, a.id)

  // 本地删除（后端无删除接口）→ 记入隐藏表
  mock.deleteOrder(a.id)
  assert.strictEqual(mock.getOrderById(a.id), null)
  assert.deepStrictEqual(mock.getHiddenIds(), [a.id])
  // 服务端再次下发也不得让它复活
  mock.upsertOrder(adapters.mirrorFromServer(ORDER_DTO, lookupGoods, {}))
  assert.strictEqual(mock.readMirroredOrders().length, 0)
})

test('镜像：订单关键词搜索能用 SPU 名命中（后端只给 skuName）', () => {
  resetStore()
  mock.upsertOrder(adapters.mirrorFromServer(ORDER_DTO, lookupGoods, {}))
  assert.strictEqual(mock.filterOrders(mock.getOrders(), 'all', '曜石黑').length, 1)
  assert.strictEqual(mock.filterOrders(mock.getOrders(), 'all', '手机').length, 1,
    'SKU 名是「A1 曜石黑 128G」，搜「手机」只能靠镜像写入的 spuName 命中')
  assert.strictEqual(mock.filterOrders(mock.getOrders(), 'all', '不存在的东西').length, 0)
})

// ==========================================================================
// 订单网络层（utils/api/order.js）与支付接缝（utils/pay.js）
// ==========================================================================

// 打开远端订单/支付链路，跑完自动还原
function withRemoteOrder(fn) {
  const savedPay = configModule.API_OVERRIDE.pay
  const savedOrder = configModule.API_OVERRIDE.order
  configModule.API_OVERRIDE.order = true
  configModule.API_OVERRIDE.pay = true
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      configModule.API_OVERRIDE.pay = savedPay
      configModule.API_OVERRIDE.order = savedOrder
    })
}

test('订单：远端下单带幂等键、按 skuId 下单，并把结果镜像回本地', () => withRemoteOrder(() => {
  resetStore()
  const seen = []
  installRequest(opts => {
    seen.push(opts)
    if (opts.url.indexOf('/order/create') > -1) {
      return replyJson({ code: 200, data: ORDER_DTO })(opts)
    }
    return replyJson({ code: 200, data: null })(opts)
  })
  return orderApi.createOrder({
    items: [{ skuId: '1001', count: 2 }],
    addressId: '1900000000000000002',
    userCouponId: '7001',
    local: { remark: '加急发货', pointsUsed: 100, pointsAmount: 1 }
  }).then(order => {
    const req = seen.filter(r => r.url.indexOf('/order/create') > -1)[0]
    assert.ok(req, '应发出下单请求')
    assert.strictEqual(req.method, 'POST')
    assert.ok(req.header['X-Idempotency-Key'], '后端强制要求幂等键，缺失会 400')
    assert.deepStrictEqual(req.data.items, [{ skuId: '1001', quantity: 2 }])
    assert.strictEqual(req.data.addressId, '1900000000000000002')
    assert.strictEqual(req.data.userCouponId, '7001')

    // 镜像已落库，且本地附加字段保留
    assert.strictEqual(order.orderNo, 'D20261026120000')
    assert.strictEqual(order._mirrored, true)
    assert.strictEqual(order.remark, '加急发货')
    assert.strictEqual(order.pointsUsed, 100)
    assert.strictEqual(order.status, 1)                       // 后端 0待支付 → 本地 1待付款
    assert.strictEqual(mock.getOrderByNo('D20261026120000').id, order.id)
    assert.strictEqual(mock.readMirroredOrders().length, 1)
  })
}))

test('订单：重复提交（幂等键已消费）不弹提示，改为采纳已存在订单', () => withRemoteOrder(() => {
  resetStore()
  // 先落一条「上一次已成功」的服务端订单
  mock.upsertOrder(adapters.mirrorFromServer(ORDER_DTO, lookupGoods, {}))
  installRequest(opts => {
    if (opts.url.indexOf('/order/create') > -1) {
      return replyJson({ code: 500, msg: '请勿重复提交' })(opts)
    }
    if (opts.url.indexOf('/order/my') > -1) {
      return replyJson({ code: 200, data: { total: 1, pages: 1, list: [ORDER_DTO] } })(opts)
    }
    return replyJson({ code: 200, data: null })(opts)
  })
  return orderApi.createOrder({ items: [{ skuId: '1001', count: 2 }], addressId: 'X' })
    .then(order => {
      assert.ok(order, '应采纳已存在的订单而不是报错')
      assert.strictEqual(order.orderNo, 'D20261026120000')
      assert.strictEqual(netStat.toastCount, 0, '重复提交不该打扰用户')
    })
}))

test('订单：列表按 tab 翻译状态码（已取消=两个码，需发两次请求）', () => withRemoteOrder(() => {
  resetStore()
  const seen = []
  installRequest(opts => {
    seen.push(opts)
    if (opts.url.indexOf('/order/my') > -1) {
      return replyJson({ code: 200, data: { total: 0, pages: 0, list: [] } })(opts)
    }
    return replyJson({ code: 200, data: null })(opts)
  })
  const urls = () => seen.filter(r => r.url.indexOf('/order/my') > -1).map(r => r.url)

  return orderApi.getMyOrders({ statusKey: 'all' })
    .then(() => {
      assert.strictEqual(urls().length, 1)
      assert.ok(urls()[0].indexOf('status=') < 0, '全部 tab 不带 status')
      assert.ok(urls()[0].indexOf('size=100') > -1, '一次拉全量，客户端再过滤')
      return orderApi.getMyOrders({ statusKey: 5 })
    })
    .then(() => {
      const two = urls().slice(1)
      assert.strictEqual(two.length, 2, '「已取消」在后端是 4/5 两个码')
      assert.ok(two[0].indexOf('status=4') > -1 && two[1].indexOf('status=5') > -1)
      return orderApi.getMyOrders({ statusKey: 'refund' })
    })
    .then(() => {
      const two = urls().slice(3)
      assert.strictEqual(two.length, 2)
      assert.ok(two[0].indexOf('status=6') > -1 && two[1].indexOf('status=7') > -1)
    })
}))

test('订单：支付用 paymentNo 回调，缺 paymentNo 时回查 GET /pay/{orderNo}', () => withRemoteOrder(() => {
  resetStore()
  const seen = []
  installRequest(opts => {
    seen.push(opts)
    if (opts.url.indexOf('/pay/') > -1 && opts.url.indexOf('mock-callback') < 0) {
      return replyJson({ code: 200, data: { paymentNo: 'P9', orderNo: 'D20261026120000', status: 0 } })(opts)
    }
    if (opts.url.indexOf('/pay/mock-callback/P9') > -1) return replyJson({ code: 200, data: true })(opts)
    if (opts.url.indexOf('/order/D20261026120000') > -1) {
      // 轮询：回调成功后订单已被推进为「已支付」
      // 注意这里必须**不带 paymentNo** —— GET /order/{orderNo} 的响应就没有这个字段
      return replyJson({
        code: 200,
        data: Object.assign({}, ORDER_DTO, { status: 1, paymentNo: undefined })
      })(opts)
    }
    return replyJson({ code: 200, data: null })(opts)
  })
  // 模拟「跨会话」：storage 里只有一条镜像订单，且从未拿到过支付单号
  // （GET /order/{orderNo} 的响应本身就不含 paymentNo —— 这正是它需要回查的原因）
  resetStore()
  const rec = mock.upsertOrder(adapters.mirrorFromServer(
    Object.assign({}, ORDER_DTO, { paymentNo: undefined }), lookupGoods, {}
  ))
  assert.strictEqual(rec.paymentNo, '', '详情响应不带 paymentNo')
  return orderApi.payOrder(mock.getOrderById(rec.id)).then(ok => {
    assert.strictEqual(ok, true)
    assert.ok(seen.some(r => r.url.indexOf('/pay/D20261026120000') > -1), '缺 paymentNo 时应回查')
    assert.ok(seen.some(r => r.url.indexOf('/pay/mock-callback/P9') > -1), '应触发支付回调')
    // 回查到的支付单号写回镜像，后续支付不必再查
    assert.strictEqual(mock.getOrderById(rec.id).paymentNo, 'P9')
  })
}))

test('订单：支付后轮询订单状态（状态由后端 MQ 异步推进）', () => withRemoteOrder(() => {
  resetStore()
  let detailCalls = 0
  installRequest(opts => {
    if (opts.url.indexOf('/pay/mock-callback') > -1) return replyJson({ code: 200, data: true })(opts)
    if (opts.url.indexOf('/order/D20261026120000') > -1) {
      detailCalls++
      // 第一次仍返回「待支付」，第二次才变成「已支付」——模拟 MQ 的异步延迟
     const status = detailCalls === 1 ? 0 : 1
      return replyJson({ code: 200, data: Object.assign({}, ORDER_DTO, { status }) })(opts)
    }
    return replyJson({ code: 200, data: null })(opts)
  })
  mock.upsertOrder(adapters.mirrorFromServer(ORDER_DTO, lookupGoods, {}))
  const order = mock.getOrders()[0]
  return orderApi.payOrder(order).then(ok => {
    assert.strictEqual(ok, true)
    assert.strictEqual(detailCalls, 2, '第一次状态未变应继续轮询')
    assert.strictEqual(mock.getOrderById(order.id).status, 2, '镜像应已更新为待发货')
  })
}))

test('订单：远端模式不跑本地超时关单（关单是后端 MQ + 定时任务的职责）', () => withRemoteOrder(() => {
  resetStore()
  // 造一条已过期的待付款本地订单
  const order = mock.createOrder({
    items: itemsOf(1006), goodsAmount: 89, totalPrice: 89, totalCount: 1
  })
  mock.setOrderStatus(order.id, 1)
  const list = mock.getOrders().map(o => Object.assign({}, o, { payDeadline: Date.now() - 1000 }))
  wx.setStorageSync('orderList', list)

  assert.strictEqual(orderApi.expireLocal(), 0, '远端模式必须返回 0')
  assert.strictEqual(mock.getOrderById(order.id).status, 1, '不得被本地关单')

  // 回到本地链路则照常关单（mock 模式行为不变）
  configModule.API_OVERRIDE.order = null
  assert.strictEqual(orderApi.expireLocal(), 1)
  assert.strictEqual(mock.getOrderById(order.id).status, 5)
}))

test('接缝：mock 模式下支付/关单/订单列表三条接缝与改造前等价', () => {
  resetStore()
  configModule.API_OVERRIDE.pay = null
  configModule.API_OVERRIDE.order = null
  const order = mock.createOrder({
    items: itemsOf(1006), goodsAmount: 89, totalPrice: 89, totalCount: 1
  })
  // 支付：注入页面同款支付弹层，确认后本地落库为「待发货」
  const sheet = { show: () => Promise.resolve(true) }
  return payApi.payOrder(order, { sheet }).then(ok => {
    assert.strictEqual(ok, true)
    assert.strictEqual(mock.getOrderById(order.id).status, 2)
    // 取消弹层 → 不落库
    const order2 = mock.createOrder({
      items: itemsOf(1006), goodsAmount: 89, totalPrice: 89, totalCount: 1
    })
    const cancelSheet = { show: () => Promise.resolve(false) }
    return payApi.payOrder(order2, { sheet: cancelSheet }).then(ok2 => {
      assert.strictEqual(ok2, false)
      assert.strictEqual(mock.getOrderById(order2.id).status, 1)
      // 订单列表读接口：readMyOrdersSync 等价于 filterOrders(getOrders())
      assert.deepStrictEqual(
        orderApi.readMyOrdersSync('all', '').map(o => o.id),
        mock.filterOrders(mock.getOrders(), 'all', '').map(o => o.id)
      )
      assert.strictEqual(payApi.remotePayEnabled(), false)
    })
  })
})

// ==========================================================================
// 全链路 remote 模式（所有链路一起切远端的组合验证）
// 单链路测试过不了这类问题：每条链路自己都对，接在一起却调错模块/漏一步。
// 例如 cache 的水合表曾指向 utils/api/coupon.js（那个模块只有 HTTP，没有 hydrate），
// 单链路测试全绿，真机一开 remote 模式却每个页面都加载失败。
// ==========================================================================
test('全链路：所有链路切 remote 时，预取门能把目录/购物车/券/地址/登录一次备齐', () => {
  const savedMode = configModule.API_MODE
  const savedOverride = Object.assign({}, configModule.API_OVERRIDE)
  configModule.API_MODE = 'remote'
  Object.keys(configModule.API_OVERRIDE).forEach(k => { configModule.API_OVERRIDE[k] = null })

  resetStore()
  cacheApi.reset()
  installLogin(opts => opts.success({ code: 'wx-code' }))
  installRequest(opts => {
    const u = opts.url
    if (u.indexOf('/user/wx-login') > -1) {
      return replyJson({ code: 200, data: { token: 'T1', userId: '1900000000000100001', username: 'wx_x', nickname: '微信用户0001', role: 'USER' } })(opts)
    }
    if (u.indexOf('/product/categories') > -1) {
      return replyJson({ code: 200, data: [{ id: 1, name: '手机数码' }, { id: 2, name: '服饰鞋包' }] })(opts)
    }
    if (u.indexOf('/product/page') > -1) {
      return replyJson({ code: 200, data: { total: 3, pages: 1, list: [SKU_1001, SKU_1002, SKU_1003] } })(opts)
    }
    if (u.indexOf('/product/spu/101') > -1) return replyJson({ code: 200, data: SPU_101 })(opts)
    if (u.indexOf('/product/spu/102') > -1) return replyJson({ code: 200, data: SPU_102 })(opts)
    if (u.indexOf('/cart') > -1) {
      return replyJson({ code: 200, data: [{
        id: '1900000000000100009', userId: '1900000000000100001', skuId: '1001',
        skuName: 'A1 曜石黑 128G', image: '', price: 1999,
        spec: '{"颜色":"曜石黑","存储":"128G"}', quantity: 2, checked: 1
      }] })(opts)
    }
    if (u.indexOf('/coupon/my') > -1) {
      return replyJson({ code: 200, data: [{
        id: '1900000000000100004', userId: '1900000000000100001', couponId: 5001,
        couponName: '满100减20券', couponType: 0, thresholdAmount: 100, discountAmount: 20,
        discountRate: 0, status: 0, getTime: '2026-10-01T10:00:00', expireTime: '2026-11-01T10:00:00'
      }] })(opts)
    }
    if (u.indexOf('/user/address') > -1) {
      return replyJson({ code: 200, data: [{
        id: '1900000000000000002', userId: '1900000000000100001', receiverName: '李四',
        receiverPhone: '13900000000', province: '广东省', city: '深圳市', district: '南山区',
        detailAddress: '科技园 1 号', isDefault: 1
      }] })(opts)
    }
    return replyJson({ code: 200, data: null })(opts)
  })

  return cacheApi.ready().then(() => {
    try {
      assert.strictEqual(cacheApi.isReady(), true)
      // 登录：token 已存，身份已回写本地 userInfo
      assert.strictEqual(authApi.isLoggedIn(), true)
      assert.strictEqual(userModule.getUserId(), '1900000000000100001')

      // 目录：3 行扁平 SKU → 2 个 SPU
      assert.strictEqual(mock.getGoodsList().length, 2)
      assert.strictEqual(mock.getGoodsById(101).skus[0].key, '曜石黑|128G')

      // 购物车已水合（同步可读）
      const localCart = cart.getCart()   // 注意别声明成 cart：会遮蔽模块级 require 造成 TDZ
      assert.strictEqual(localCart.length, 1)
      assert.strictEqual(localCart[0].count, 2)
      assert.strictEqual(localCart[0].skuKey, '曜石黑|128G')
      assert.strictEqual(localCart[0].skuId, '1001')
      assert.strictEqual(localCart[0].price, 1999)

      // 券已水合，且能按金额筛出可用
      assert.strictEqual(coupon.getCoupons().length, 1)
      assert.strictEqual(coupon.getUsableCoupons(3998).length, 1)
      assert.strictEqual(coupon.getUsableCoupons(50).length, 0)

      // 地址已水合，且带了后端 id（下单要用）
      const addrs = addressModule.getAddresses()
      assert.strictEqual(addrs.length, 1)
      assert.strictEqual(addrs[0].serverId, '1900000000000000002')
      assert.strictEqual(addressModule.getDefaultAddress().name, '李四')

      // 订单链路：remote 下不再预置本地示例订单
      assert.strictEqual(mock.getOrders().length, 0)
    } finally {
      cacheApi.reset()
      configModule.API_MODE = savedMode
      Object.keys(savedOverride).forEach(k => { configModule.API_OVERRIDE[k] = savedOverride[k] })
    }
  })
})
