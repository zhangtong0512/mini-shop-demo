/**
 * 优惠券 / 管理端 / 杂项接口
 *   GET  /coupon/my、/coupon/my-usable?amount=
 *   POST /coupon/claim/:couponId
 *   POST /admin/login
 *   GET  /admin/orders、POST /admin/orders/:orderNo/ship、POST /admin/orders/:orderNo/refund
 *   GET  /health（存根自检）、GET /seckill/activities（本期未接，返回空）
 */
const store = require('../store')
const auth = require('../auth')

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/coupon/my',
      handler: ctx => store.get().userCoupons
        .filter(uc => String(uc.userId) === String(ctx.userId))
        .map(store.userCouponDto)
    },

    {
      method: 'GET',
      path: '/coupon/my-usable',
      handler: ctx => {
        const amount = ctx.query.amount === undefined || ctx.query.amount === ''
          ? null
          : Number(ctx.query.amount)
        return store.get().userCoupons
          .filter(uc => String(uc.userId) === String(ctx.userId) && uc.status === 0)
          .filter(uc => {
            // amount 为空时返回全部未使用券（与后端同一实现）
            if (amount === null) return true
            const tpl = store.findCouponTemplate(uc.couponId)
            return store.couponDiscount(tpl, amount) !== null
          })
          .map(store.userCouponDto)
      }
    },

    {
      method: 'POST',
      path: '/coupon/claim/:couponId',
      handler: ctx => {
        const tpl = store.findCouponTemplate(ctx.params.couponId)
        if (!tpl) throw { code: 500, msg: '优惠券不存在' }
        if (Number(tpl.status) !== 1) throw { code: 500, msg: '优惠券已下架' }
        const state = store.get()
        const owned = state.userCoupons.some(uc =>
          String(uc.userId) === String(ctx.userId) && String(uc.couponId) === String(tpl.id))
        if (owned) throw { code: 500, msg: '该券已领取过' }
        state.userCoupons.push({
          id: store.nextId(),
          userId: ctx.userId,
          couponId: tpl.id,
          status: 0,
          orderNo: '',
          getTime: store.nowIso(),
          useTime: null,
          expireTime: store.localDateTime(tpl.endTime)
        })
        return true
      }
    },

    // ---------------- 管理端（对应 AdminController / AdminAuthInterceptor） ----------------
    {
      method: 'POST',
      path: '/admin/login',
      auth: false,
      handler: ctx => {
        const b = ctx.body || {}
        const user = store.findUserByName(b.username)
        if (!user || user.password !== b.password) throw { code: 500, msg: '用户名或密码错误' }
        if (user.role !== 'ADMIN') throw { code: 500, msg: '非管理员账号' }
        const token = auth.issueToken(user.id, true)
        return { token: token }
      }
    },

    {
      method: 'GET',
      path: '/admin/orders',
      // 注意：AuthInterceptor 放行 /admin/** 不代表不需要鉴权 ——
      // 真实后端由 AdminAuthInterceptor 单独校验管理员 token
      auth: 'admin',
      handler: ctx => {
        store.closeExpiredOrders()
        const page = Math.max(1, Number(ctx.query.page) || 1)
        const size = Math.max(1, Number(ctx.query.size) || 10)
        const rows = store.get().orders.slice().sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1))
        const start = (page - 1) * size
        return {
          total: rows.length,
          pages: Math.ceil(rows.length / size),
          list: rows.slice(start, start + size).map(o => store.orderDto(o, { withPaymentNo: true }))
        }
      }
    },

    {
      method: 'POST',
      path: '/admin/orders/:orderNo/ship',
      auth: 'admin',
      handler: ctx => {
        const order = store.findOrder(ctx.params.orderNo)
        if (!order) throw { code: 500, msg: '订单不存在' }
        if (order.status !== 1) throw { code: 500, msg: '订单当前状态不可发货' }
        order.status = 2
        order.deliveryTime = store.nowIso()
        return true
      }
    },

    {
      method: 'POST',
      path: '/admin/orders/:orderNo/refund',
      auth: 'admin',
      handler: ctx => {
        const order = store.findOrder(ctx.params.orderNo)
        if (!order) throw { code: 500, msg: '订单不存在' }
        if (order.status !== 1) throw { code: 500, msg: '订单当前状态不可退款' }
        order.status = 6
        return true
      }
    },

    // ---------------- 杂项 ----------------
    {
      method: 'GET',
      path: '/health',
      auth: false,
      handler: () => ({ ok: true, service: 'mini-shop-demo stub gateway' })
    },

    {
      method: 'GET',
      path: '/seckill/activities',
      auth: false,
      // 秒杀本期未接（前端 remote 模式会隐藏秒杀区块），返回空数组避免前端报错
      handler: () => []
    }
  ]
}
