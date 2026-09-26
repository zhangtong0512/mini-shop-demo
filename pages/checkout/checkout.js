const cart = require('../../utils/cart')
const mock = require('../../utils/mock')
const address = require('../../utils/address')
const pay = require('../../utils/pay')
const config = require('../../utils/config')
const coupon = require('../../utils/coupon')
const points = require('../../utils/points')
const member = require('../../utils/member')
const store = require('../../utils/store')
const distribution = require('../../utils/distribution')
const api = require('../../utils/api')
const orderApi = require('../../utils/api/order')
const cache = require('../../utils/cache')

Page({
  data: {
    source: 'cart', // cart 购物车结算 / buynow 立即购买
    remoteMode: false, // 远端下单：运费/积分/会员折扣为本地演示，不计入后端结算
    items: [],
    goodsAmount: 0,
    freight: 0,
    totalPrice: 0,
    totalCount: 0,
    address: null,
    remark: '',
    usableCoupons: [], // 当前可用优惠券（满减门槛已筛）
    couponId: 0,
    couponAmount: 0,
    pointsBalance: 0,
    pointsUsable: 0,
    pointsAmount: 0,
    usePoints: false,
    pointsCanUse: false,
    submitting: false,
    freeShippingThreshold: config.FREE_SHIPPING_THRESHOLD,
    memberDiscount: 1,
    memberLevelName: '',
    memberDiscountAmount: 0,
    deliveryMode: 'express', // express快递 / selfPickup自提
    currentStore: null
  },

  onLoad(options) {
    const source = options.from === 'buynow' ? 'buynow' : 'cart'
    const deliveryMode = store.getDeliveryMode()
    const currentStore = store.getCurrentStore()
    this.setData({ source, deliveryMode, currentStore, remoteMode: api.isRemote('order') })
    if (source === 'buynow') {
      this._buyNow = {
        id: Number(options.id),
        count: Math.max(1, Math.min(Number(options.count) || 1, 99)),
        skuKey: options.sku || ''
      }
    }
    // 预取门：远端模式要等目录/地址/券水合完成，否则商品与地址都是空的
    cache.ready()
      .then(() => this.refresh())
      .catch(() => wx.showToast({ title: '数据加载失败，请稍后重试', icon: 'none' }))
  },

  refresh() {
    let items = []
    if (this.data.source === 'buynow' && this._buyNow) {
      const g = mock.getGoodsById(this._buyNow.id)
      if (!g) {
        wx.showToast({ title: '商品不存在或已下架', icon: 'none' })
        setTimeout(() => wx.navigateBack(), 900)
        return
      }
      const item = mock.toOrderItem(g, this._buyNow.count, this._buyNow.skuKey)
      if (mock.isFlashActive(g)) item.price = mock.getEffectivePrice(g) // 闪购商品按秒杀价结算
      items = [item]
    } else {
      // 购物车条目只取订单所需字段（剥离 key/selected 等购物车态字段）
      items = cart.getSelectedItems().map(i => ({
        id: i.id,
        title: i.title,
        emoji: i.emoji,
        image: i.image,
        price: i.price,
        count: i.count,
        skuKey: i.skuKey || '',
        spec: i.spec || '',
        skuId: i.skuId || ''   // 远端下单按 skuId 提交，缺了会在 createOrder 里按目录反查
      }))
      if (items.length === 0) {
        wx.showToast({ title: '没有待结算的商品', icon: 'none' })
        setTimeout(() => wx.navigateBack(), 900)
        return
      }
    }

    const goodsAmount = items.reduce((s, i) => s + i.price * i.count, 0)
    const totalCount = items.reduce((s, i) => s + i.count, 0)
    // 满额免运费，否则收固定运费；自提免运费
    // 远端模式强制 0：后端没有运费概念，结算金额必须与服务端 payAmount 对齐
    const remote = this.data.remoteMode
    const freight = remote ? 0
      : (this.data.deliveryMode === 'selfPickup' ? 0 : (goodsAmount >= config.FREE_SHIPPING_THRESHOLD ? 0 : config.SHIPPING_FEE))
    // 可用优惠券；已选券失效（已用/过期/不满足门槛）时自动清空
    const usableCoupons = coupon.getUsableCoupons(goodsAmount)
    let couponId = this.data.couponId
    if (couponId && !usableCoupons.some(c => c.id === couponId)) {
      couponId = 0
    }
    const selected = couponId ? coupon.getCouponById(couponId) : null
    const couponAmount = selected ? Math.min(selected.amount, goodsAmount) : 0

    // 积分抵扣：100 积分 = 1 元；上限按「商品金额 − 优惠券」计算，避免叠加超扣为负；余额不足自动关闭
    // 远端模式：后端没有积分，抵扣只记录在本地镜像上，**不计入结算金额**（见下方 hint）
    const pointsBalance = points.getBalance()
    const disc = points.calcPointsDiscount(goodsAmount - couponAmount, pointsBalance)
    let usePoints = this.data.usePoints
    if (usePoints && !disc.canUse) usePoints = false
    const pointsAmount = (!remote && usePoints) ? disc.pointsAmount : 0

    // 会员折扣（同样只在本地下单时计入金额）
    const memberInfo = member.getMemberInfo()
    const memberDiscount = memberInfo.discount
    const memberLevelName = memberInfo.levelName
    const memberDiscountAmount = remote ? 0 : Math.round(goodsAmount * (1 - memberDiscount) * 100) / 100

    this.setData({
      items,
      goodsAmount,
      freight,
      usableCoupons,
      couponId,
      couponAmount,
      pointsBalance,
      pointsUsable: disc.usablePoints,
      pointsAmount,
      usePoints,
      pointsCanUse: disc.canUse,
      memberDiscount,
      memberLevelName,
      memberDiscountAmount,
      totalPrice: goodsAmount + freight - couponAmount - pointsAmount - memberDiscountAmount,
      totalCount,
      // 用户已选过地址则保留，否则用默认地址
      address: this.data.address || address.getDefaultAddress()
    })
  },

  // 使用积分抵扣开关
  onPointsTap() {
    if (!this.data.pointsCanUse) {
      wx.showToast({ title: '积分不足 100，暂不可用', icon: 'none' })
      return
    }
    this.setData({ usePoints: !this.data.usePoints })
    this.refresh()
  },

  // 选择优惠券：跳优惠券页（选择模式），经事件通道回传
  onCouponTap() {
    if (!this.data.usableCoupons.length) {
      wx.showToast({ title: '暂无可用优惠券', icon: 'none' })
      return
    }
    wx.navigateTo({
      url: '/pages/coupon/coupon?mode=select',
      events: {
        selectCoupon: data => {
          this.setData({ couponId: data.coupon ? data.coupon.id : 0 })
          this.refresh()
        }
      }
    })
  },

  onAddressTap() {
    wx.navigateTo({
      url: '/pages/address/address?mode=select',
      events: {
        selectAddress: data => {
          this.setData({ address: data.address })
        }
      }
    })
  },

  onDeliveryModeTap(e) {
    const mode = e.currentTarget.dataset.mode
    this.setData({ deliveryMode: mode })
    store.setDeliveryMode(mode)
    this.refresh()
  },

  onStoreTap() {
    wx.navigateTo({
      url: '/pages/store-select/store-select',
      events: {
        selectStore: data => {
          this.setData({ currentStore: data.store })
          // 门店变了要重新算：自提免运费 + 门店分仓库存提示
          this.refresh()
        }
      }
    })
  },

  onRemark(e) {
    this.setData({ remark: e.detail.value })
  },

  onSubmit() {
    if (this.data.submitting) return
    if (this.data.deliveryMode === 'express' && !this.data.address) {
      wx.showToast({ title: '请选择收货地址', icon: 'none' })
      return
    }
    if (this.data.deliveryMode === 'selfPickup' && !this.data.currentStore) {
      wx.showToast({ title: '请选择自提门店', icon: 'none' })
      return
    }
    // 自提订单校验门店分仓库存，快递订单校验总仓库存
    const storeId = this.data.deliveryMode === 'selfPickup' && this.data.currentStore
      ? this.data.currentStore.id
      : 0
    const stockRes = mock.checkStock(this.data.items, storeId)
    if (!stockRes.ok) {
      wx.showToast({ title: stockRes.msg, icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    wx.showLoading({ title: '提交中' })

    // 远端模式：订单提交给后端（POST /order/create），本地只做镜像
    if (this.data.remoteMode) {
      return this.submitRemote()
    }

    // 模拟网络提交耗时
    setTimeout(() => {
      const order = mock.createOrder({
        items: this.data.items,
        address: this.data.deliveryMode === 'selfPickup' ? this.data.currentStore : this.data.address,
        remark: this.data.remark,
        goodsAmount: this.data.goodsAmount,
        freight: this.data.freight,
        couponId: this.data.couponId,
        couponAmount: this.data.couponAmount,
        pointsUsed: this.data.usePoints ? this.data.pointsUsable : 0,
        pointsAmount: this.data.usePoints ? this.data.pointsAmount : 0,
        totalPrice: this.data.totalPrice,
        totalCount: this.data.totalCount,
        deliveryMode: this.data.deliveryMode,
        storeId: this.data.deliveryMode === 'selfPickup' ? this.data.currentStore.id : 0,
        storeName: this.data.deliveryMode === 'selfPickup' ? this.data.currentStore.name : '',
        // 分销推广位：分销员分享链接带来的订单，支付成功后自动结算佣金
        agentId: distribution.getPendingAgent()
      })
      if (!order) {
        wx.hideLoading()
        this.setData({ submitting: false })
        wx.showToast({ title: '库存不足，请调整数量', icon: 'none' })
        return
      }
      // 购物车结算才清空已选商品；立即购买不经过购物车
      if (this.data.source === 'cart') {
        cart.removeSelected()
      }
      wx.hideLoading()

      pay.payOrder(order, { sheet: this.selectComponent('#paySheet') }).then(paid => {
        if (paid) {
          wx.redirectTo({ url: '/pages/pay-success/pay-success?id=' + order.id })
        } else {
          this.setData({ submitting: false })
          wx.showToast({ title: '订单已生成，待支付', icon: 'none' })
          setTimeout(() => wx.switchTab({ url: '/pages/order/order' }), 1200)
        }
      })
    }, 600)
  },

  /**
   * 远端下单
   * 与本地下单的差异：
   *   - 地址要传后端的 addressId（本地地址对象里存着 serverId）
   *   - 券要传后端的 userCouponId（本地券里存着 serverId）
   *   - 后端没有运费/积分/会员折扣/门店，这些作为「本地演示信息」记进镜像订单
   *   - 幂等键在同一次提交内复用：超时重试时后端会返回「请勿重复提交」，
   *     由 utils/api/order.js 采纳已存在的订单，不再新建
   */
  submitRemote() {
    const fail = msg => {
      wx.hideLoading()
      this.setData({ submitting: false })
      if (msg) wx.showToast({ title: msg, icon: 'none' })
    }
    // 自提订单后端没有门店概念，用默认地址占位（门店信息以本地演示字段留在镜像上）
    const addr = this.data.deliveryMode === 'selfPickup'
      ? (address.getDefaultAddress() || this.data.address)
      : this.data.address
    if (!addr || !addr.serverId) {
      return fail('收货地址未同步到服务器，请在地址页重新保存')
    }
    const localCoupon = this.data.couponId ? coupon.getCouponById(this.data.couponId) : null
    const selfPickup = this.data.deliveryMode === 'selfPickup' && this.data.currentStore

    orderApi.createOrder({
      items: this.data.items,
      addressId: addr.serverId,
      userCouponId: localCoupon && localCoupon.serverId ? localCoupon.serverId : undefined,
      idempotencyKey: orderApi.newIdempotencyKey(),
      expectAmount: this.data.totalPrice,
      local: {
        remark: this.data.remark,
        pointsUsed: this.data.usePoints ? this.data.pointsUsable : 0,
        pointsAmount: this.data.usePoints ? this.data.pointsAmount : 0,
        deliveryMode: this.data.deliveryMode,
        storeId: selfPickup ? this.data.currentStore.id : 0,
        storeName: selfPickup ? this.data.currentStore.name : '',
        // 分销推广位：分销员分享链接带来的订单，支付成功后自动结算佣金
        agentId: distribution.getPendingAgent()
      }
    }).then(order => {
      if (!order) return fail('下单失败，请重试')
      if (this.data.source === 'cart') cart.removeSelected()
      wx.hideLoading()
      // 后端下单时会清掉这些 sku 的服务端购物车，本地重新水合保持一致
      if (this.data.source === 'cart') cart.hydrate()
      return pay.payOrder(order, { sheet: this.selectComponent('#paySheet') }).then(paid => {
        if (paid) {
          wx.redirectTo({ url: '/pages/pay-success/pay-success?id=' + order.id })
        } else {
          this.setData({ submitting: false })
          wx.showToast({ title: '订单已生成，待支付', icon: 'none' })
          setTimeout(() => wx.switchTab({ url: '/pages/order/order' }), 1200)
        }
      })
    }).catch(() => fail())
  }
})
