const cart = require('./utils/cart')
const mock = require('./utils/mock')
const address = require('./utils/address')
const coupon = require('./utils/coupon')
const review = require('./utils/review')
const points = require('./utils/points')
const afterSale = require('./utils/after-sale')
const member = require('./utils/member')
const notification = require('./utils/notification')
const store = require('./utils/store')
const groupBuy = require('./utils/group-buy')
const live = require('./utils/live')
const ar = require('./utils/ar')
const distribution = require('./utils/distribution')
const compare = require('./utils/compare')
const api = require('./utils/api')
const cache = require('./utils/cache')
const auth = require('./utils/api/auth')

App({
  // 跨页面传递的临时状态（如「我的 → 订单中心」指定 tab，switchTab 无法带参）
  globalData: {
    orderTab: null
  },

  onLaunch() {
    // 初始化本地数据
    cart.init()
    address.ensureSeed()
    mock.ensureSeedOrders()
    coupon.ensureSeed()
    review.ensureSeed()
    points.ensureSeed()
    afterSale.ensureSeed()
    member.ensureSeed()
    notification.ensureSeed()
    store.ensureSeed()
    groupBuy.ensureSeed()
    live.ensureSeed()
    ar.ensureSeed()
    distribution.ensureSeed()
    compare.ensureSeed()

    // 远端模式（API_MODE='remote'）：恢复登录态并预取目录/购物车/券/地址
    // 注意这里**不能 await** —— 首个页面的 onLoad 会在 onLaunch 返回后的同一个同步 tick 内跑完，
    // 所以「预取门」放在各页面的 onLoad 里等 cache.ready()，见 utils/cache.js
    api.warnContradictions()
    auth.restore()
    cache.prefetch()
  }
})
