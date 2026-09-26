const mock = require('../../utils/mock')
const pay = require('../../utils/pay')
const api = require('../../utils/api')
const orderApi = require('../../utils/api/order')
const cache = require('../../utils/cache')

const TABS = [
  { key: 'all', name: '全部' },
  { key: 1, name: '待付款' },
  { key: 2, name: '待发货' },
  { key: 3, name: '待收货' },
  { key: 4, name: '已完成' },
  { key: 6, name: '售后' },
  { key: 7, name: '已退款' },
  { key: 5, name: '已取消' }
]

Page({
  data: {
    tabs: TABS,
    activeTab: 'all',
    orders: [],
    kw: ''
  },

  onLoad(options) {
    if (options.tab) {
      this.setData({ activeTab: Number(options.tab) })
    }
  },

  onShow() {
    // 「我的」页经 switchTab 跳入时携带的指定 tab（switchTab 无法带参，走全局临时状态）
    const tab = getApp().globalData.orderTab
    if (tab) {
      getApp().globalData.orderTab = null
      this.setData({ activeTab: tab })
    }
    // 预取门：远端模式要等购物车/订单预取完成（mock 模式立即 resolve）
    cache.ready()
      .then(() => this.refresh())
      .catch(() => wx.showToast({ title: '订单加载失败，请稍后重试', icon: 'none' }))
  },

  onHide() {
    this.clearTimer()
  },

  onUnload() {
    this.clearTimer()
  },

  onTabTap(e) {
    this.setData({ activeTab: e.currentTarget.dataset.key })
    this.refresh()
  },

  // 搜索订单号 / 商品名（与状态 tab 叠加过滤）
  onKwInput(e) {
    this.setData({ kw: e.detail.value })
    this.refresh()
  },

  onClearKw() {
    if (!this.data.kw) return
    this.setData({ kw: '' })
    this.refresh()
  },

  onPullDownRefresh() {
    cache.ready()
      .then(() => this.refresh())
      .catch(() => null)
      .then(() => wx.stopPullDownRefresh())
  },

  refresh() {
    // 超时关单：远端模式返回 0（关单是后端 MQ + 定时任务的职责，本地跑会和服务端打架）
    orderApi.expireLocal()
    if (api.isRemote('order')) {
      return this.refreshRemote()
    }
    const all = mock.getOrders()
    const orders = mock.filterOrders(all, this.data.activeTab, this.data.kw).map(o => {
      return Object.assign({}, o, {
        statusText: mock.statusText(o.status),
        remainText: mock.remainText(o)
      })
    })
    this.setData({ orders })
    this.syncTimer()
  },

  // 远端模式：拉服务端订单（已镜像进本地）后按 tab/关键词做客户端过滤
  refreshRemote() {
    if (this._fetching) return Promise.resolve()
    this._fetching = true
    return orderApi.getMyOrders({ statusKey: this.data.activeTab })
      .then(() => this.renderMirrored())
      .catch(() => {
        this.renderMirrored()
        wx.showToast({ title: '订单加载失败', icon: 'none' })
      })
      .then(() => {
        this._fetching = false
      })
  },

  renderMirrored() {
    const orders = orderApi.readMyOrdersSync(this.data.activeTab, this.data.kw).map(o => {
      return Object.assign({}, o, {
        statusText: mock.statusText(o.status),
        remainText: mock.remainText(o)
      })
    })
    this.setData({ orders })
    this.syncTimer()
  },

  // 有待付款订单时每秒刷新倒计时
  syncTimer() {
    const hasPending = this.data.orders.some(o => o.status === 1)
    if (hasPending && !this._timer) {
      this._timer = setInterval(() => {
        // 远端模式不能每秒请求一次后端：只重算倒计时文案，归零时才拉一次状态
        if (api.isRemote('order')) return this.tickRemote()
        this.refresh()
      }, 1000)
    } else if (!hasPending && this._timer) {
      this.clearTimer()
    }
  },

  // 远端模式倒计时 tick：只更新文案；倒计时归零时同步一次服务端状态
  // （关单由后端完成，前端不自行取消）
  tickRemote() {
    if (!this.data.orders.some(o => o.status === 1)) return this.clearTimer()
    const orders = this.data.orders.map(o => Object.assign({}, o, {
      remainText: mock.remainText(o)
    }))
    this.setData({ orders })
    const expired = orders.some(o => o.status === 1 && o.payDeadline > 0 && o.payDeadline - Date.now() <= 0)
    if (expired) this.refreshRemote()
  },

  clearTimer() {
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  },

  onOrderTap(e) {
    wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + e.currentTarget.dataset.id })
  },

  onPay(e) {
    const id = Number(e.currentTarget.dataset.id)
    const order = mock.getOrderById(id)
    if (!order) return
    pay.payOrder(order, { sheet: this.selectComponent('#paySheet') }).then(paid => {
      if (paid) {
        wx.navigateTo({ url: '/pages/pay-success/pay-success?id=' + order.id })
      } else {
        wx.showToast({ title: '已取消支付', icon: 'none' })
        this.refresh()
      }
    })
  },

  onCancel(e) {
    const id = Number(e.currentTarget.dataset.id)
    const order = mock.getOrderById(id)
    if (!order) return
    wx.showModal({
      title: '提示',
      content: '确定要取消该订单吗？',
      success: res => {
        if (!res.confirm) return
        // 远端模式：取消要在服务端执行（后端会释放库存与优惠券）
        if (api.isRemote('order')) {
          orderApi.cancelOrder(order)
            .then(() => this.refresh())
            .catch(() => this.refresh())
          return
        }
        mock.cancelOrder(id)
        this.refresh()
      }
    })
  },

  onConfirm(e) {
    const id = Number(e.currentTarget.dataset.id)
    const order = mock.getOrderById(id)
    if (!order) return
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品吗？',
      success: res => {
        if (!res.confirm) return
        if (api.isRemote('order')) {
          orderApi.confirmOrder(order)
            .then(() => {
              wx.showToast({ title: '已确认收货', icon: 'success' })
              this.refresh()
            })
            .catch(() => this.refresh())
          return
        }
        mock.confirmOrder(id)
        wx.showToast({ title: '已确认收货', icon: 'success' })
        this.refresh()
      }
    })
  },

  onGoShopping() {
    wx.switchTab({ url: '/pages/index/index' })
  }
})
