/**
 * 购物车 / 订单 / 支付接口（对齐 mall-web 的 CartController、OrderController、PayController）
 *
 * 几处刻意「不做好人」的地方，都是为了把客户端的处理跑到：
 *   - /order/create 缺 X-Idempotency-Key → 400
 *   - 同一幂等键重复提交 → 500「请勿重复提交」
 *   - /order/create 的响应**带** paymentNo，GET /order/{orderNo} 的响应**不带**
 *   - 支付回调成功后，订单状态是**异步**推进的（--async 1，默认开），
 *     所以客户端必须轮询；--async 0 时同步推进（测试用，保证确定性）
 *   - 超时关单由「惰性判定 + 定时扫描」完成，客户端不该自己关单
 */
const store = require('../store')

const ORDER_TIMEOUT_MS = store.ORDER_TIMEOUT_MS

// 把订单推进为已支付（支付回调与后台任务共用）
function markPaid(order, payment) {
  order.status = 1
  order.payTime = store.nowIso()
  order.payType = 1
  if (order.userCouponId) {
    const uc = store.findUserCoupon(order.userCouponId)
    if (uc) {
      uc.status = 2
      uc.useTime = order.payTime
      uc.orderNo = order.orderNo
    }
  }
  if (payment) payment.status = 2
}

module.exports = {
  routes: [
    // ---------------- 购物车 ----------------
    {
      method: 'GET',
      path: '/cart',
      handler: ctx => store.get().cartItems
        .filter(i => String(i.userId) === String(ctx.userId))
        .map(store.cartItemDto)
    },

    {
      method: 'POST',
      path: '/cart/add',
      handler: ctx => {
        const skuId = ctx.query.skuId
        const quantity = Math.max(1, Number(ctx.query.quantity) || 1)
        const sku = store.findSku(skuId)
        if (!sku) throw { code: 500, msg: '商品不存在' }
        if (store.stockOf(skuId) < quantity) throw { code: 500, msg: '库存不足' }
        const state = store.get()
        const found = state.cartItems.find(i =>
          String(i.userId) === String(ctx.userId) && String(i.skuId) === String(skuId))
        if (found) {
          found.quantity += quantity          // 与后端一致：加购是累加语义
        } else {
          state.cartItems.push({
            id: store.nextId(), userId: ctx.userId, skuId: skuId,
            quantity: quantity, checked: 1
          })
        }
        return true
      }
    },

    {
      method: 'PUT',
      path: '/cart/:skuId/quantity',
      handler: ctx => {
        const quantity = Math.max(1, Number(ctx.query.quantity) || 1)
        const item = store.get().cartItems.find(i =>
          String(i.userId) === String(ctx.userId) && String(i.skuId) === String(ctx.params.skuId))
        if (!item) throw { code: 500, msg: '购物车条目不存在' }
        item.quantity = quantity
        return true
      }
    },

    {
      method: 'DELETE',
      path: '/cart/:skuId',
      handler: ctx => {
        const state = store.get()
        state.cartItems = state.cartItems.filter(i =>
          !(String(i.userId) === String(ctx.userId) && String(i.skuId) === String(ctx.params.skuId)))
        return true
      }
    },

    {
      method: 'DELETE',
      path: '/cart',
      handler: ctx => {
        const state = store.get()
        state.cartItems = state.cartItems.filter(i => String(i.userId) !== String(ctx.userId))
        return true
      }
    },

    // ---------------- 订单 ----------------
    {
      method: 'POST',
      path: '/order/create',
      handler: ctx => {
        const key = ctx.req.headers['x-idempotency-key'] || ctx.req.headers['X-Idempotency-Key']
        if (!key) throw { code: 400, msg: '缺少幂等键' }
        const state = store.get()
        if (state.idem[key]) throw { code: 500, msg: '请勿重复提交' }

        const b = ctx.body || {}
        const items = b.items || []
        if (!b.addressId) throw { code: 400, msg: '收获地址不能为空' }
        if (!items.length) throw { code: 400, msg: '订单商品不能为空' }

        const address = state.addresses.find(a =>
          String(a.id) === String(b.addressId) && String(a.userId) === String(ctx.userId))
        if (!address) throw { code: 500, msg: '收货地址不存在' }

        // 逐条校验并扣库存
        const rows = []
        let totalAmount = 0
        for (const it of items) {
          const sku = store.findSku(it.skuId)
          if (!sku) throw { code: 500, msg: '商品不存在' }
          const qty = Math.max(1, Number(it.quantity) || 1)
          if (!store.deductStock(sku.id, qty)) {
            // 回滚已扣的库存，避免部分扣减
            rows.forEach(r => store.restoreStock(r.skuId, r.quantity))
            throw { code: 500, msg: '库存不足：' + sku.skuName }
          }
          const amount = Math.round(Number(sku.price) * qty * 100) / 100
          totalAmount = Math.round((totalAmount + amount) * 100) / 100
          rows.push({ sku: sku, quantity: qty, amount: amount })
        }

        // 券：必须属于本人、未使用、满足门槛
        let discountAmount = 0
        let userCoupon = null
        if (b.userCouponId) {
          userCoupon = store.findUserCoupon(b.userCouponId)
          if (!userCoupon || String(userCoupon.userId) !== String(ctx.userId)) {
            throw { code: 500, msg: '优惠券不存在' }
          }
          if (userCoupon.status !== 0) throw { code: 500, msg: '优惠券不可用' }
          const tpl = store.findCouponTemplate(userCoupon.couponId)
          const disc = store.couponDiscount(tpl, totalAmount)
          if (disc === null) throw { code: 500, msg: '优惠券未满足使用条件' }
          discountAmount = disc
          userCoupon.status = 1        // 锁券
        }

        const orderNo = 'D' + String(Date.now()) + String(1000 + state.seg)
        const paymentNo = 'P' + orderNo.slice(1)
        const orderId = store.nextId()
        const order = {
          id: orderId,
          orderNo: orderNo,
          userId: ctx.userId,
          totalAmount: totalAmount,
          discountAmount: discountAmount,
          payAmount: Math.round((totalAmount - discountAmount) * 100) / 100,
          userCouponId: userCoupon ? userCoupon.id : null,
          paymentNo: paymentNo,
          status: 0,
          payType: 1,
          source: 1,
          addressSnapshot: store.addressSnapshot(address),
          createdTime: store.nowIso(),
          payTime: null,
          deliveryTime: null,
          confirmTime: null,
          closeTime: null
        }
        state.orders.push(order)
        rows.forEach(r => {
          state.orderItems.push({
            id: store.nextId(), orderId: orderId, orderNo: orderNo, skuId: r.sku.id,
            skuName: r.sku.skuName, spec: r.sku.spec, image: r.sku.image,
            price: r.sku.price, quantity: r.quantity, totalAmount: r.amount
          })
        })
        state.payments.push({
          paymentNo: paymentNo, orderNo: orderNo, userId: ctx.userId,
          amount: order.payAmount, payType: 1, status: 0,
          txnId: null, notifyTime: null, createdTime: order.createdTime
        })
        // 下单成功后清掉购物车里对应的 sku（与后端一致）
        const skuIds = rows.map(r => String(r.sku.id))
        state.cartItems = state.cartItems.filter(i =>
          !(String(i.userId) === String(ctx.userId) && skuIds.indexOf(String(i.skuId)) > -1))
        state.idem[key] = orderNo

        return store.orderDto(order, { withPaymentNo: true })
      }
    },

    {
      method: 'GET',
      path: '/order/my',
      handler: ctx => {
        store.closeExpiredOrders()
        const page = Math.max(1, Number(ctx.query.page) || 1)
        const size = Math.max(1, Number(ctx.query.size) || 10)
        const status = ctx.query.status
        let rows = store.get().orders.filter(o => String(o.userId) === String(ctx.userId))
        if (status !== undefined && status !== '') {
          rows = rows.filter(o => String(o.status) === String(status))
        }
        rows = rows.slice().sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1))
        const total = rows.length
        const start = (page - 1) * size
        return {
          total: total,
          pages: Math.ceil(total / size),
          list: rows.slice(start, start + size).map(o => store.orderDto(o, {}))
        }
      }
    },

    {
      method: 'GET',
      path: '/order/:orderNo',
      handler: ctx => {
        store.closeExpiredOrders()
        const order = store.findOrder(ctx.params.orderNo)
        if (!order || String(order.userId) !== String(ctx.userId)) return null
        // 注意：这里**不带** paymentNo（后端就不带）
        return store.orderDto(order, {})
      }
    },

    {
      method: 'POST',
      path: '/order/:orderNo/cancel',
      handler: ctx => {
        const order = store.findOrder(ctx.params.orderNo)
        if (!order || String(order.userId) !== String(ctx.userId)) throw { code: 500, msg: '订单不存在' }
        if (order.status !== 0) throw { code: 500, msg: '订单当前状态不可取消' }
        order.status = 5
        order.closeTime = store.nowIso()
        store.get().orderItems
          .filter(it => it.orderNo === order.orderNo)
          .forEach(it => store.restoreStock(it.skuId, it.quantity))
        if (order.userCouponId) {
          const uc = store.findUserCoupon(order.userCouponId)
          if (uc && uc.status === 1) uc.status = 0
        }
        const pay = store.findPaymentByOrder(order.orderNo)
        if (pay && pay.status === 0) pay.status = 4
        return true
      }
    },

    {
      method: 'POST',
      path: '/order/:orderNo/confirm',
      handler: ctx => {
        const order = store.findOrder(ctx.params.orderNo)
        if (!order || String(order.userId) !== String(ctx.userId)) throw { code: 500, msg: '订单不存在' }
        if (order.status !== 2) throw { code: 500, msg: '订单当前状态不可确认收货' }
        order.status = 3
        order.confirmTime = store.nowIso()
        return true
      }
    },

    // ---------------- 支付 ----------------
    {
      method: 'POST',
      path: '/pay/mock-callback/:paymentNo',
      auth: false,   // 后端把这个接口放在白名单里（任何人知道 paymentNo 就能置为已支付，见 README 风险说明）
      handler: ctx => {
        const payment = store.findPaymentByNo(ctx.params.paymentNo)
        if (!payment) throw { code: 500, msg: '支付单不存在' }
        if (payment.status === 2) return true          // 幂等
        payment.status = 2
        payment.txnId = store.nextId()
        payment.notifyTime = store.nowIso()
        const order = store.findOrder(payment.orderNo)
        if (!order) throw { code: 500, msg: '订单不存在' }

        // 真后端的状态翻转是 RocketMQ 异步的：回调返回时订单还没变，客户端必须轮询
        if (store.get().asyncFlip === false) {
          markPaid(order, payment)
        } else {
          setTimeout(() => markPaid(order, payment), 300)
        }
        return true
      }
    },

    {
      method: 'GET',
      path: '/pay/:orderNo',
      handler: ctx => {
        const payment = store.findPaymentByOrder(ctx.params.orderNo)
        if (!payment || String(payment.userId) !== String(ctx.userId)) return null
        return store.paymentDto(payment)
      }
    }
  ],

  // 供 admin 处理器复用
  markPaid,
  ORDER_TIMEOUT_MS
}
