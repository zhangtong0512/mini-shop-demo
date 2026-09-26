const mock = require('../../utils/mock')
const live = require('../../utils/live')
const distribution = require('../../utils/distribution')
const cache = require('../../utils/cache')

Page({
  data: {
    banners: [],
    categories: [],
    activeCategory: 'all',
    allGoods: [],
    goodsList: [],
    bannerCurrent: 0,
    flash: [], // 限时秒杀商品
    flashEndsAt: 0,
    flashRemain: '',
    sortMode: 'default',
    priceMin: 0,
    priceMax: Infinity,
    hasLivingLive: false,
    livingLiveTitle: '',
    livingLiveId: 0,
    loading: true,      // 远端模式预取期间为 true；mock 模式首帧即为 false
    loadError: false
  },

  onLoad(options) {
    // 分销推广位：从分销员分享链接进来时记住 agentId，下单支付后据此结算佣金
    if (options && options.agentId && distribution.setPendingAgent(options.agentId)) {
      wx.showToast({ title: '已进入好友推荐', icon: 'none' })
    }
    // 预取门：远端模式等目录/购物车等预取完成；mock 模式 ready() 立即 resolve，行为与改造前一致
    if (!cache.isReady()) this.setData({ loading: true })
    cache.ready()
      .then(() => {
        this.setData({ loading: false, loadError: false })
        this.loadData()
      })
      .catch(() => this.setData({ loading: false, loadError: true }))
  },

  onHide() {
    this.clearFlashTimer()
  },

  onUnload() {
    this.clearFlashTimer()
  },

  // 加载首页数据（onLoad / 下拉刷新共用）
  loadData() {
    const allGoods = mock.getGoodsList()
    const flash = mock.getFlashSale()
    // 获取直播中状态
    const livingRooms = live.getLiveRooms(1)
    const hasLivingLive = livingRooms.length > 0
    const livingLiveTitle = hasLivingLive ? livingRooms[0].title : ''
    const livingLiveId = hasLivingLive ? livingRooms[0].roomId : 0
    
    this.setData({
      banners: mock.getBanners(),
      categories: mock.getCategories(),
      allGoods,
      flash: flash.list,
      flashEndsAt: flash.endsAt,
      flashRemain: mock.flashRemainText(flash.endsAt),
      hasLivingLive,
      livingLiveTitle,
      livingLiveId
    })
    this.applyFilters() // 分类/价格/排序 正交叠加
    this.syncFlashTimer()
  },

  onPullDownRefresh() {
    // 改造前这里是「loadData() 后立刻 stopPullDownRefresh()」，同步数据下没问题；
    // 远端模式下必须等预取/加载回来再收起，否则刷新态会在数据到达前就结束
    cache.ready()
      .then(() => {
        this.loadData()
        wx.stopPullDownRefresh()
      })
      .catch(() => wx.stopPullDownRefresh())
  },

  // 秒杀倒计时：每秒刷新，页面隐藏/卸载时停止
  syncFlashTimer() {
    this.clearFlashTimer()
    if (this.data.flashEndsAt) {
      this._flashTimer = setInterval(() => {
        this.setData({ flashRemain: mock.flashRemainText(this.data.flashEndsAt) })
      }, 1000)
    }
  },

  clearFlashTimer() {
    if (this._flashTimer) {
      clearInterval(this._flashTimer)
      this._flashTimer = null
    }
  },

  // 点击搜索条跳转独立搜索页
  onSearchTap() {
    wx.navigateTo({ url: '/pages/search/search' })
  },

  // 秒杀区块「查看全部」→ 秒杀专场页
  onFlashAll() {
    wx.navigateTo({ url: '/pages/flash/flash' })
  },

  // 拼团专区入口
  onGroupBuyTap() {
    wx.navigateTo({ url: '/pages/group-buy/group-buy' })
  },

  // 直播入口
  onLiveTap() {
    if (this.data.livingLiveId) {
      wx.navigateTo({ url: '/pages/live-detail/live-detail?id=' + this.data.livingLiveId })
    } else {
      wx.navigateTo({ url: '/pages/live/live' })
    }
  },

  // 点击秒杀商品 → 详情（闪购价展示在详情页）
  onTapFlash(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },

  // 扫一扫：调用微信扫码能力（真机打开相机，开发者工具里可模拟扫码）
  onScanTap() {
    wx.scanCode({
      scanType: ['qrCode', 'barCode'],
      success: res => {
        const result = (res.result || '').trim()
        if (!result) {
          wx.showToast({ title: '未识别到内容', icon: 'none' })
          return
        }
        this.handleScanResult(result)
      },
      fail: err => {
        // 用户取消扫码时不提示
        if (err && err.errMsg && err.errMsg.indexOf('cancel') > -1) return
        wx.showToast({ title: '扫码失败，请重试', icon: 'none' })
      }
    })
  },

  // 处理扫码结果：商品码 → 跳详情；链接 → 复制；其它 → 弹窗展示
  handleScanResult(result) {
    // 商品码格式：goods:1001 / goods：1001 / 1001
    const m = result.match(/^goods[:：]?\s*(\d+)$/i)
    const gid = m ? m[1] : (/^\d+$/.test(result) ? result : '')
    if (gid) {
      const g = mock.getGoodsById(gid)
      if (g) {
        wx.navigateTo({ url: '/pages/detail/detail?id=' + g.id })
        return
      }
      wx.showToast({ title: '未找到对应商品', icon: 'none' })
      return
    }

    // http/https 链接：复制到剪贴板
    const isLink = /^https?:\/\//i.test(result)
    wx.showModal({
      title: '扫码结果',
      content: result,
      confirmText: isLink ? '复制链接' : '复制',
      cancelText: '关闭',
      success: r => {
        if (r.confirm) {
          wx.setClipboardData({
            data: result,
            success: () => wx.showToast({ title: isLink ? '链接已复制' : '已复制', icon: 'success' })
          })
        }
      }
    })
  },

  // Banner 轮播切换时同步自定义指示点
  onBannerChange(e) {
    this.setData({ bannerCurrent: e.detail.current })
  },

  // Banner 点击：商品 → 详情；分类 → 切换分类；其它 → 提示
  onBannerTap(e) {
    const b = e.currentTarget.dataset.banner || {}
    if (b.linkType === 'goods' && b.target) {
      wx.navigateTo({ url: '/pages/detail/detail?id=' + b.target })
    } else if (b.linkType === 'category' && b.target) {
      this.setData({ activeCategory: b.target })
      this.applyFilters()
      wx.pageScrollTo({ scrollTop: 320, duration: 300 })
    } else {
      wx.showToast({ title: b.title || '敬请期待', icon: 'none' })
    }
  },

  // 点击秒杀商品
  onCategoryTap(e) {
    this.setData({ activeCategory: e.currentTarget.dataset.id })
    this.applyFilters()
  },

  // 分类 → 价格区间 → 排序 正交叠加
  applyFilters() {
    const { allGoods, activeCategory, sortMode, priceMin, priceMax } = this.data
    let list = allGoods
    if (activeCategory !== 'all') {
      list = list.filter(g => g.category === activeCategory)
    }
    list = mock.filterByPrice(list, priceMin, priceMax)
    list = mock.sortGoods(list, sortMode)
    this.setData({ goodsList: list })
  },

  onSortchange(e) {
    this.setData({ sortMode: e.detail.mode })
    this.applyFilters()
  },

  onPricechange(e) {
    this.setData({ priceMin: e.detail.min, priceMax: e.detail.max })
    this.applyFilters()
  },

  onTapGoods(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.detail.id })
  },

  onShareAppMessage() {
    return {
      title: '精选商城 · 微信小程序 Demo',
      path: '/pages/index/index'
    }
  },

  // 分享到朋友圈
  onShareTimeline() {
    return {
      title: '精选商城 · 微信小程序 Demo'
    }
  }
})
