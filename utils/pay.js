/**
 * 支付统一入口
 * 模拟模式：弹自定义「模拟支付」底部弹层（pay-sheet 组件，样式仿微信支付），确认后调用 mock.payOrder 将订单置为已支付
 * 真实模式：wx.login → 请求后端统一下单 → wx.requestPayment（系统原生支付弹层）；失败时询问是否回退到模拟支付
 * 远端模式（API_MODE='remote'）：后端支付本身是 mock 的 —— 拉起同一个支付弹层确认后，
 *   调 POST /pay/mock-callback/{paymentNo}，再轮询订单状态（状态由后端 MQ 异步推进）。
 *   此时 PAY_MODE 被忽略：拿真实微信支付去付一个后端认为未支付的订单是错的。
 *
 * 页面通过 `pay.payOrder(order, { sheet: this.selectComponent('#paySheet') })`
 * 注入自定义支付弹层；未注入时自动回退到 wx.showModal 确认框。
 */
const config = require('./config')
const mock = require('./mock')
const api = require('./api')
const requestModule = require('./request')

// 是否走远端支付链路
function remotePayEnabled() {
  return api.isRemote('pay') || api.isRemote('order')
}

// 落库：远端模式下走服务端回调 + 轮询，本地模式写本地 storage
// 返回 Promise<boolean>
function settle(order) {
  if (remotePayEnabled()) {
    return require('./api/order').payOrder(order).then(() => true)
  }
  mock.payOrder(order.id)
  return Promise.resolve(true)
}

// 从 opts 中取出页面注入的支付弹层组件实例（无则返回 null）
function getSheet(opts) {
  const sheet = opts && opts.sheet
  return sheet && typeof sheet.show === 'function' ? sheet : null
}

// 通过自定义弹层确认支付；确认后由 settle 统一落库
function payViaSheet(sheet, order, mode) {
  return sheet.show(order, { mode }).then(paid => {
    if (!paid) return false
    return settle(order).then(() => true)
  })
}

// 模拟支付：系统确认框兜底（页面未注入 pay-sheet 时使用）
function mockPayModal(order) {
  return new Promise(resolve => {
    wx.showModal({
      title: '模拟支付',
      content: 'Demo 环境确认支付 ¥' + order.totalPrice + ' 元？',
      confirmText: '确认支付',
      cancelText: '取消',
      success(res) {
        if (res.confirm) {
          settle(order).then(() => resolve(true)).catch(() => resolve(false))
        } else {
          resolve(false)
        }
      },
      fail() {
        resolve(false)
      }
    })
  })
}

// 模拟支付：优先用自定义底部弹层
function mockPay(order, opts) {
  const sheet = getSheet(opts)
  if (sheet) return payViaSheet(sheet, order, 'pay')
  return mockPayModal(order)
}

// 真实支付失败时询问是否用模拟支付兜底（系统确认框兜底）
function fallbackModal(order) {
  return new Promise(resolve => {
    wx.showModal({
      title: '支付未完成',
      content: '是否改用模拟支付完成本单（¥' + order.totalPrice + ' 元）？',
      confirmText: '模拟支付',
      cancelText: '取消',
      success(res) {
        if (res.confirm) {
          mock.payOrder(order.id)
          resolve(true)
        } else {
          resolve(false)
        }
      },
      fail() {
        resolve(false)
      }
    })
  })
}

// 真实支付失败时的模拟支付兜底
function fallbackMock(order, opts) {
  const sheet = getSheet(opts)
  if (sheet) return payViaSheet(sheet, order, 'fallback')
  return fallbackModal(order)
}

// 真实微信支付流程
function realPay(order, opts) {
  return new Promise(resolve => {
    const done = paid => {
      if (!paid) return resolve(false)
      settle(order).then(() => resolve(true)).catch(() => resolve(false))
    }
    const onFail = () => fallbackMock(order, opts).then(done)

    wx.login({
      success(loginRes) {
        wx.request({
          url: config.PAY_SERVER_URL + '/api/pay/unifiedorder',
          method: 'POST',
          header: { 'Content-Type': 'application/json' },
          data: {
            code: loginRes.code,
            orderNo: order.orderNo,
            totalFee: Math.round(order.totalPrice * 100),
            description: (order.items || []).map(i => i.title).join(',')
          },
          success(res) {
            const d = res.data || {}
            if (res.statusCode !== 200 || d.code !== 0 || !d.data) {
              return onFail()
            }
            const p = d.data
            wx.requestPayment({
              timeStamp: p.timeStamp,
              nonceStr: p.nonceStr,
              package: p.package,
              signType: p.signType,
              paySign: p.paySign,
              success() {
                done(true)
              },
              fail() {
                onFail()
              }
            })
          },
          fail: onFail
        })
      },
      fail: onFail
    })
  })
}

/**
 * 远端支付：弹层确认 → POST /pay/mock-callback/{paymentNo} → 轮询订单状态
 * 失败不回退本地模拟支付：服务端才是订单状态的真相，本地把它标成已支付只会造成两套状态
 */
function remotePay(order, opts) {
  const sheet = getSheet(opts)
  const confirmed = sheet ? sheet.show(order, { mode: 'pay' }) : mockPayModalConfirm(order)
  return confirmed.then(ok => {
    if (!ok) return false
    return require('./api/order').payOrder(order)
      .then(() => true)
      .catch(err => {
        // 轮询超时也算成功（回调已成功，只是状态还没同步回来），其余情况提示失败
        if (err && err.code === -1 && err.msg) requestModule.toast(err.msg)
        return false
      })
  })
}

// 只做确认、不落库的确认框（远端支付用，落库交给服务端回调）
function mockPayModalConfirm(order) {
  return new Promise(resolve => {
    wx.showModal({
      title: '确认支付',
      content: '确认支付 ¥' + order.totalPrice + ' 元？',
      confirmText: '确认支付',
      cancelText: '取消',
      success(res) {
        resolve(!!res.confirm)
      },
      fail() {
        resolve(false)
      }
    })
  })
}

// 支付入口：返回 Promise<boolean>，true 已支付 / false 取消或失败
// opts.sheet 为页面注入的自定义支付弹层（pay-sheet 组件实例）
function payOrder(order, opts) {
  if (!order || !order.id) return Promise.resolve(false)
  // 远端模式优先，且与 PAY_MODE 无关（后端支付本身是 mock 的）
  if (remotePayEnabled()) {
    return remotePay(order, opts)
  }
  if (config.PAY_MODE === 'real') {
    return realPay(order, opts)
  }
  return mockPay(order, opts)
}

module.exports = {
  payOrder,
  remotePayEnabled,
  PAY_MODE: config.PAY_MODE
}
