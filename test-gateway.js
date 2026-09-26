/**
 * 存根网关的端到端验证（零依赖）
 * 运行：node test-gateway.js
 *
 * 它做的事：起一个 server/gateway.js 子进程（18080，同步推进订单状态以保证确定性），
 * 然后按 mall-trade/scripts/e2e-verify.sh 的顺序把整条后端链路走一遍，
 * 再额外覆盖几处**只有真跑才会暴露**的契约细节：
 *   - 长整数（19 位）在裸数字形态下 JSON.parse 会失真，项目自己的无损解析能还原
 *   - 下单响应带 paymentNo、列表/详情不带（且是 null 而非缺失）
 *   - 幂等键缺失 → 400；重复 → 500「请勿重复提交」
 *   - 未登录取购物车 → code 401（HTTP 仍是 200）
 *   - 「设默认地址」的后端两步语义
 *   - /user/wx-login：同一 deviceId 恒定同一 userId（否则每次静默重登都是新空账户）
 * 失败时进程退出码为 1。
 */
'use strict'

const { spawn } = require('node:child_process')
const http = require('node:http')
const path = require('node:path')
const jsonApi = require('./utils/api/json')
const adapters = require('./utils/api/adapters')

// 端口由系统分配（--port 0），启动日志里会打印实际端口 —— 这样测试不会被
// 「本地已经开着一个网关」这种情况干扰
let PORT = 0
let PORT_STR = 0          // --long-as-string 的实例

let failed = 0
function ok(label, cond, extra) {
  if (cond) {
    console.log('✓ ' + label + (extra !== undefined && extra !== '' ? ' — ' + extra : ''))
  } else {
    failed++
    console.log('✗ ' + label + (extra !== undefined && extra !== '' ? ' — ' + extra : ''))
  }
}

function call(method, urlPath, opts) {
  const o = opts || {}
  return new Promise((resolve, reject) => {
    const payload = o.body === undefined ? null : JSON.stringify(o.body)
    const headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {})
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload)
    const req = http.request({
      host: '127.0.0.1', port: o.port || PORT, path: urlPath, method: method, headers: headers
    }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', c => { raw += c })
      res.on('end', () => resolve({
        status: res.statusCode,
        raw: raw,
        // 用项目自己的无损解析（与被测客户端同一条代码路径）
        body: jsonApi.parseLossless(raw)
      }))
    })
    req.on('error', reject)
    req.setTimeout(5000, () => { req.destroy(new Error('timeout ' + urlPath)) })
    if (payload) req.write(payload)
    req.end()
  })
}

/**
 * 起一个网关子进程，并且**等到它自己打印「已启动」**才算就绪
 * 这一步是必须的：端口被占用时子进程会立刻退出，若不显式等待，
 * 测试会静默连上「上一个残留实例」并跑在脏状态上（表现为一堆莫名其妙的断言失败）
 */
function startGateway(port, extraArgs) {
  const args = [path.join(__dirname, 'server', 'gateway.js'), '--port', String(port)].concat(extraArgs || [])
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  child.ready = new Promise((resolve, reject) => {
    let out = ''
    child.stdout.on('data', d => {
      out += String(d)
      const m = out.match(/已启动: http:\/\/127\.0\.0\.1:(\d+)/)
      if (m) {
        child.port = Number(m[1])
        resolve(child.port)
      }
    })
    child.stderr.on('data', d => {
      out += String(d)
    })
    child.on('exit', code => {
      reject(new Error('网关进程退出（port ' + port + '，exit ' + code + '）——端口可能被占用:\n' + out))
    })
    setTimeout(() => reject(new Error('网关启动超时（port ' + port + '）:\n' + out)), 8000)
  })
  return child
}

// 再轮询一次 /health 确认可以对外服务
function waitReady(port, tries) {
  const left = tries === undefined ? 30 : tries
  return call('GET', '/health', { port: port }).then(res => {
    if (res.body && res.body.code === 200) return true
    if (left <= 0) throw new Error('网关 /health 未就绪')
    return new Promise(r => setTimeout(r, 100)).then(() => waitReady(port, left - 1))
  }).catch(err => {
    if (left <= 0) throw err
    return new Promise(r => setTimeout(r, 100)).then(() => waitReady(port, left - 1))
  })
}

async function runFlow() {
  // ---------- 登录 ----------
  console.log('\n【1】登录与鉴权')
  const login = await call('POST', '/user/login', { body: { username: 'u1', password: '123456' } })
  ok('u1/123456 登录成功', login.body.code === 200 && !!login.body.data.token)
  const token = login.body.data.token
  const auth = { Authorization: 'Bearer ' + token }

  const bad = await call('POST', '/user/login', { body: { username: 'u1', password: 'wrong' } })
  ok('错误密码返回业务错误码（HTTP 仍 200）', bad.status === 200 && bad.body.code === 500, bad.body.msg)

  const noAuth = await call('GET', '/cart')
  ok('未登录取购物车 → code 401', noAuth.status === 200 && noAuth.body.code === 401, noAuth.body.msg)

  // ---------- 商品与长整数 ----------
  console.log('\n【2】商品接口与长整数形态')
  const cats = await call('GET', '/product/categories')
  ok('分类列表', cats.body.code === 200 && cats.body.data.length === 2)
  ok('分类数字 id 与 sql 种子一致', cats.body.data[0].id === 1 && cats.body.data[1].name === '服饰鞋包')

  const page = await call('GET', '/product/page?page=1&size=100')
  ok('SKU 分页返回 5 条种子 SKU', page.body.data.list.length === 5, '总数 ' + page.body.data.total)
  const sku1001 = page.body.data.list.filter(s => String(s.id) === '1001')[0]
  ok('SKU 带 spec JSON 串（客户端负责转 skuKey）',
    sku1001 && adapters.specJsonToSkuKey(sku1001.spec) === '曜石黑|128G', sku1001 && sku1001.spec)
  ok('SKU 带库存快照', sku1001 && sku1001.stock === 100, sku1001 && String(sku1001.stock))

  const spu = await call('GET', '/product/spu/101')
  ok('SPU 详情含 skus 与 categoryName', spu.body.data.skus.length === 2 && spu.body.data.categoryName === '手机数码')

  // 运行时生成的 19 位 id 在裸数字形态下会失真，项目自己的无损解析要能还原
  const addrCreate = await call('POST', '/user/address', {
    headers: auth,
    body: {
      receiverName: '张三', receiverPhone: '13800000000', province: '上海市', city: '上海市',
      district: '浦东新区', detailAddress: '世纪大道 100 号', isDefault: 1
    }
  })
  ok('新增收货地址', addrCreate.body.code === 200 && !!addrCreate.body.data, String(addrCreate.body.data))
  const rawAddrId = (addrCreate.raw.match(/"data":(\d+)/) || [])[1]
  ok('运行时 id 是 19 位且以裸数字下发（模拟 Java Long）', !!rawAddrId && rawAddrId.length === 19, rawAddrId)
  ok('裸数字经无损解析后完整保留',
    String(addrCreate.body.data) === rawAddrId, addrCreate.body.data)
  ok('普通 JSON.parse 会把同一个 id 削掉精度（这就是必须无损解析的原因）',
    String(JSON.parse(addrCreate.raw).data) !== rawAddrId,
    'JSON.parse → ' + String(JSON.parse(addrCreate.raw).data))
  const addressId = String(addrCreate.body.data)

  // ---------- 地址默认语义（后端两步） ----------
  console.log('\n【3】地址：后端的「设默认」是两步')
  const addr2 = await call('POST', '/user/address', {
    headers: auth,
    body: {
      receiverName: '李四', receiverPhone: '13900000000', province: '广东省', city: '深圳市',
      district: '南山区', detailAddress: '科技园 1 号', isDefault: 0
    }
  })
  const addressId2 = String(addr2.body.data)
  let list = await call('GET', '/user/address', { headers: auth })
  ok('列表按默认优先排序，且只有一条默认',
    list.body.data.length === 2 && list.body.data.filter(a => a.isDefault === 1).length === 1)

  // 只把第二条置 1（不做第二步）→ 后端不会取消第一条，于是出现两个默认
  await call('PUT', '/user/address', {
    headers: auth,
    body: {
      id: addressId2, receiverName: '李四', receiverPhone: '13900000000', province: '广东省',
      city: '深圳市', district: '南山区', detailAddress: '科技园 1 号', isDefault: 1
    }
  })
  list = await call('GET', '/user/address', { headers: auth })
  ok('PUT 只置目标为默认、不取消其它 → 出现两个默认（客户端的 setDefault 必须补第二步）',
    list.body.data.filter(a => a.isDefault === 1).length === 2)

  // 第二步：把第一条置 0
  await call('PUT', '/user/address', {
    headers: auth,
    body: {
      id: addressId, receiverName: '张三', receiverPhone: '13800000000', province: '上海市',
      city: '上海市', district: '浦东新区', detailAddress: '世纪大道 100 号', isDefault: 0
    }
  })
  list = await call('GET', '/user/address', { headers: auth })
  const defaults = list.body.data.filter(a => a.isDefault === 1)
  ok('补上第二步后只剩一条默认', defaults.length === 1 && String(defaults[0].id) === addressId2)

  // ---------- 购物车 ----------
  console.log('\n【4】购物车（服务端）')
  await call('POST', '/cart/add?skuId=1001&quantity=2', { headers: auth })
  await call('POST', '/cart/add?skuId=1001&quantity=1', { headers: auth })
  const cart1 = await call('GET', '/cart', { headers: auth })
  ok('同 sku 重复加购是累加语义', cart1.body.data.length === 1 && cart1.body.data[0].quantity === 3)
  ok('购物车条目带 spec 与价格快照',
    cart1.body.data[0].spec === '{"颜色":"曜石黑","存储":"128G"}' && cart1.body.data[0].price === 1999)

  await call('PUT', '/cart/1001/quantity?quantity=2', { headers: auth })
  const cart2 = await call('GET', '/cart', { headers: auth })
  ok('改数量', cart2.body.data[0].quantity === 2)

  // ---------- 优惠券 ----------
  console.log('\n【5】优惠券')
  const claim = await call('POST', '/coupon/claim/5001', { headers: auth })
  ok('领取满减券 5001', claim.body.code === 200)
  const claimAgain = await call('POST', '/coupon/claim/5001', { headers: auth })
  ok('重复领取被拒（客户端会先本地拦截，这里是后端兜底）', claimAgain.body.code === 500, claimAgain.body.msg)
  const claimRate = await call('POST', '/coupon/claim/5002', { headers: auth })
  ok('领取折扣券 5002', claimRate.body.code === 200)

  const usable = await call('GET', '/coupon/my-usable?amount=3998', { headers: auth })
  ok('3998 元下两张券都可用', usable.body.data.length === 2)
  const usableSmall = await call('GET', '/coupon/my-usable?amount=50', { headers: auth })
  ok('50 元下满 100 的券不可用，折扣券仍可用',
    usableSmall.body.data.length === 1 && String(usableSmall.body.data[0].couponId) === '5002')
  const my5 = await call('GET', '/coupon/my', { headers: auth })
  const userCouponId = String(my5.body.data.filter(c => String(c.couponId) === '5001')[0].id)

  // ---------- 下单 ----------
  console.log('\n【6】下单（幂等键强制）')
  const noKey = await call('POST', '/order/create', {
    headers: auth, body: { addressId: addressId, items: [{ skuId: '1001', quantity: 2 }] }
  })
  ok('缺 X-Idempotency-Key → 400', noKey.body.code === 400, noKey.body.msg)

  const idemKey = 'test-' + Date.now()
  const created = await call('POST', '/order/create', {
    headers: Object.assign({ 'X-Idempotency-Key': idemKey }, auth),
    body: { addressId: addressId, items: [{ skuId: '1001', quantity: 2 }], userCouponId: userCouponId }
  })
  ok('下单成功', created.body.code === 200 && !!created.body.data.orderNo, created.body.msg)
  const order = created.body.data
  ok('下单响应**带** paymentNo', !!order.paymentNo, order.paymentNo)
  ok('订单号以 D 开头', String(order.orderNo).charAt(0) === 'D')
  ok('金额：3998 − 20（满100减20）= 3978',
    order.totalAmount === 3998 && order.discountAmount === 20 && order.payAmount === 3978,
    order.totalAmount + ' / ' + order.discountAmount + ' / ' + order.payAmount)
  ok('状态 0=待支付、statusDesc=待支付', order.status === 0 && order.statusDesc === '待支付')
  ok('addressSnapshot 是 JSON 字符串且能解析',
    typeof order.addressSnapshot === 'string' && adapters.parseAddressSnapshot(order.addressSnapshot).name === '张三')
  ok('订单条目带 spec 与 skuId', order.items[0].spec === '{"颜色":"曜石黑","存储":"128G"}')
  ok('订单状态映射：后端 0 → 小程序 1', adapters.beStatusToFe(order.status) === 1)

  const dup = await call('POST', '/order/create', {
    headers: Object.assign({ 'X-Idempotency-Key': idemKey }, auth),
    body: { addressId: addressId, items: [{ skuId: '1001', quantity: 2 }] }
  })
  ok('同一幂等键重复提交 → 500「请勿重复提交」', dup.body.code === 500 && dup.body.msg.indexOf('重复提交') > -1, dup.body.msg)

  const afterCreate = await call('GET', '/sku-stock-check/1001').catch(() => null)
  const pageAfter = await call('GET', '/product/page?page=1&size=100')
  const skuAfter = pageAfter.body.data.list.filter(s => String(s.id) === '1001')[0]
  ok('下单扣库存 100 → 98', skuAfter.stock === 98, String(skuAfter.stock) + (afterCreate ? '' : ''))

  const cartAfter = await call('GET', '/cart', { headers: auth })
  ok('下单后该 sku 从购物车移除', cartAfter.body.data.length === 0)

  const detail = await call('GET', '/order/' + order.orderNo, { headers: auth })
  ok('详情响应**不带** paymentNo（值为 null）',
    detail.body.data.paymentNo === null && detail.raw.indexOf('"paymentNo":null') > -1,
    'paymentNo=' + String(detail.body.data && detail.body.data.paymentNo) +
    ' / data.title=' + String(detail.body.data && detail.body.data.orderNo))
  ok('详情响应地址快照可解析', adapters.parseAddressSnapshot(detail.body.data.addressSnapshot) !== null)

  // ---------- 支付 ----------
  console.log('\n【7】支付回调（--async 0 → 同步推进，便于断言）')
  const pay1 = await call('POST', '/pay/mock-callback/' + order.paymentNo, { body: {} })
  ok('支付回调成功（白名单，无需登录）', pay1.body.code === 200)
  const paid = await call('GET', '/order/' + order.orderNo, { headers: auth })
  ok('订单已推进为 1=已支付（映射到小程序 2 待发货）',
    paid.body.data.status === 1 && adapters.beStatusToFe(paid.body.data.status) === 2)
  ok('payTime 已写入', !!paid.body.data.payTime)
  ok('statusDesc 来自后端文案', paid.body.data.statusDesc === '已支付', paid.body.data.statusDesc)

  const payDto = await call('GET', '/pay/' + order.orderNo, { headers: auth })
  ok('GET /pay/{orderNo} 可回查支付单号（客户端缺 paymentNo 时靠它）',
    payDto.body.data.paymentNo === order.paymentNo && payDto.body.data.status === 2)

  const couponUsed = await call('GET', '/coupon/my', { headers: auth })
  ok('券已被核销（status 2=已使用）',
    couponUsed.body.data.filter(c => String(c.id) === userCouponId)[0].status === 2)

  // ---------- 管理端发货 → 确认收货 ----------
  console.log('\n【8】管理端发货 → 用户确认收货')
  const adminLogin = await call('POST', '/admin/login', { body: { username: 'admin', password: 'admin123' } })
  ok('管理员登录', adminLogin.body.code === 200 && !!adminLogin.body.data.token)
  const adminAuth = { Authorization: 'Bearer ' + adminLogin.body.data.token }
  const shipAsUser = await call('POST', '/admin/orders/' + order.orderNo + '/ship', { headers: auth })
  ok('普通用户 token 打管理端接口 → 401', shipAsUser.body.code === 401)

  const ship = await call('POST', '/admin/orders/' + order.orderNo + '/ship', { headers: adminAuth })
  ok('管理员发货', ship.body.code === 200)
  const shipped = await call('GET', '/order/' + order.orderNo, { headers: auth })
  ok('状态 2=已发货、deliveryTime 已写', shipped.body.data.status === 2 && !!shipped.body.data.deliveryTime)

  const confirm = await call('POST', '/order/' + order.orderNo + '/confirm', { headers: auth })
  ok('用户确认收货', confirm.body.code === 200)
  const done = await call('GET', '/order/' + order.orderNo, { headers: auth })
  ok('状态 3=已完成（映射到小程序 4）', adapters.beStatusToFe(done.body.data.status) === 4)

  // ---------- 列表与状态过滤 ----------
  console.log('\n【9】订单列表与状态过滤')
  const myAll = await call('GET', '/order/my?page=1&size=100', { headers: auth })
  ok('全部订单 1 条', myAll.body.data.list.length === 1)
  const myDone = await call('GET', '/order/my?status=3&page=1&size=100', { headers: auth })
  ok('按 status=3 过滤命中', myDone.body.data.list.length === 1)
  const myCanceled = await call('GET', '/order/my?status=5&page=1&size=100', { headers: auth })
  ok('按 status=5（已取消）过滤为空', myCanceled.body.data.list.length === 0)
  ok('分页结构符合 PageDTO', myAll.body.data.total === 1 && myAll.body.data.pages === 1)

  // 再下一单并取消：验证「已取消」在后端是 status 5，且库存与券都回补
  const stockBefore = (await call('GET', '/product/page?page=1&size=100')).body.data.list
    .filter(s => String(s.id) === '1001')[0].stock
  const created2 = await call('POST', '/order/create', {
    headers: Object.assign({ 'X-Idempotency-Key': 'test-cancel-' + Date.now() }, auth),
    body: { addressId: addressId, items: [{ skuId: '1001', quantity: 1 }] }
  })
  const orderNo2 = created2.body.data.orderNo
  const canceled = await call('POST', '/order/' + orderNo2 + '/cancel', { headers: auth })
  ok('取消待支付订单', canceled.body.code === 200)
  const canceledDto = await call('GET', '/order/' + orderNo2, { headers: auth })
  ok('取消后状态 5=已取消，映射到小程序 5', canceledDto.body.data.status === 5 && adapters.beStatusToFe(5) === 5)
  const stockAfterCancel = (await call('GET', '/product/page?page=1&size=100')).body.data.list
    .filter(s => String(s.id) === '1001')[0].stock
  ok('取消后库存回补', stockAfterCancel === stockBefore, stockBefore + ' → ' + stockAfterCancel)

  // ---------- 微信登录 ----------
  console.log('\n【10】微信登录：deviceId 决定「我是谁」')
  const wx1 = await call('POST', '/user/wx-login', { body: { code: 'code-a', deviceId: 'device-X' } })
  const wx2 = await call('POST', '/user/wx-login', { body: { code: 'code-b', deviceId: 'device-X' } })
  ok('同一 deviceId、不同 code → 同一 userId',
    wx1.body.code === 200 && String(wx1.body.data.userId) === String(wx2.body.data.userId),
    wx1.body.data.userId + ' vs ' + wx2.body.data.userId)
  ok('两次拿到不同的 token（各自有效）', wx1.body.data.token !== wx2.body.data.token)
  const wx3 = await call('POST', '/user/wx-login', { body: { code: 'code-a', deviceId: 'device-Y' } })
  ok('不同 deviceId → 不同 userId（各设备一个账户）',
    String(wx3.body.data.userId) !== String(wx1.body.data.userId))

  const wxCart = await call('GET', '/cart', { headers: { Authorization: 'Bearer ' + wx2.body.data.token } })
  ok('微信登录的 token 可以正常访问需登录接口', wxCart.body.code === 200 && wxCart.body.data.length === 0)

  return true
}

// 第二个实例：长整数按字符串下发（对应后端加了 ToStringSerializer 之后的形态）
async function runStringIdFlow() {
  console.log('\n【11】长整数按字符串下发的形态（--long-as-string）')
  const login = await call('POST', '/user/login', { port: PORT_STR, body: { username: 'u1', password: '123456' } })
  const auth = { Authorization: 'Bearer ' + login.body.data.token }
  const addr = await call('POST', '/user/address', {
    port: PORT_STR,
    headers: auth,
    body: { receiverName: '王五', receiverPhone: '13700000000', province: '北京市', city: '北京市', district: '朝阳区', detailAddress: 'x', isDefault: 1 }
  })
  ok('字符串形态的 id 能被无损解析原样读出',
    typeof addr.body.data === 'string' && addr.body.data.length === 19, addr.body.data)
  ok('两种形态下客户端拿到的值一致（都是 19 位字符串）', addr.raw.indexOf('"data":"19') > -1)
}

async function main() {
  const child = startGateway(0, ['--async', '0'])
  const child2 = startGateway(0, ['--async', '0', '--long-as-string'])
  try {
    const ports = await Promise.all([child.ready, child2.ready])
    PORT = child.port
    PORT_STR = child2.port
    await waitReady(PORT)
    await waitReady(PORT_STR)
    console.log('存根网关已就绪（' + PORT + ' 裸数字 / ' + PORT_STR + ' 字符串）')
    await runFlow()
    await runStringIdFlow()
  } finally {
    child.kill()
    child2.kill()
  }

  console.log('')
  if (failed) {
    console.log('有 ' + failed + ' 项失败 ✗')
    process.exit(1)
  }
  console.log('全部流程通过 ✓')
}

main().catch(err => {
  console.error('测试异常终止：', err && err.message ? err.message : err)
  process.exit(1)
})
