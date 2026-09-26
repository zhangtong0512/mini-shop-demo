#!/usr/bin/env node
/**
 * mall-web 的存根网关（零依赖）
 *
 * 本机跑不起真后端（无 MySQL/Redis/Nacos/RocketMQ、无 Docker），所以用它在本地
 * 把小程序的前端链路真正跑通：接口路径、Result 信封、鉴权头、错误码形状、
 * 乃至于「下单响应带 paymentNo 而详情响应不带」这种细节都照抄 mall-web。
 *
 * 用法：
 *   node server/gateway.js                          # 监听 8080（与 mall-web 同端口）
 *   node server/gateway.js --port 18080 --async 0   # 测试用：换端口 + 同步推进订单状态
 *   node server/gateway.js --long-as-string         # 长整数按字符串下发（对应后端加了 ToStringSerializer）
 *
 * 与 server/index.js（微信支付 v3 那个 3000 端口服务）互不相干，独立进程、独立信封。
 * 切真后端：只改 utils/config.js 的 API_BASE_URL 主机即可（路径完全一致）。
 */
const http = require('http')
const { createRouter } = require('./gateway/router')
const store = require('./gateway/store')

const DEFAULTS = { port: 8080, asyncFlip: true, longAsString: false }

function parseArgs(argv) {
  const opts = Object.assign({}, DEFAULTS)
  const args = argv || []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--port') {
      // 注意不能用 `|| DEFAULTS.port`：--port 0（让系统分配）会被 0 的假值吃掉
      const v = Number(args[++i])
      opts.port = Number.isFinite(v) && v >= 0 ? v : DEFAULTS.port
    }
    else if (a === '--async') opts.asyncFlip = String(args[++i]) !== '0'
    else if (a === '--long-as-string') opts.longAsString = true
    else if (a === '--help' || a === '-h') opts.help = true
  }
  return opts
}

function createServer(opts) {
  const options = Object.assign({}, DEFAULTS, opts)
  // 每次起服务都重置内存态，保证测试可重复
  store.reset()
  store.get().asyncFlip = options.asyncFlip

  const router = createRouter({ longAsString: options.longAsString })
  router.use(require('./gateway/handlers/product'))
  router.use(require('./gateway/handlers/user'))
  router.use(require('./gateway/handlers/trade'))
  router.use(require('./gateway/handlers/marketing'))

  const server = http.createServer((req, res) => {
    router.handle(req, res)
  })

  // 超时关单扫描：对应后端 OrderTimeoutJob（cron 每分钟扫一次）
  const timer = setInterval(() => store.closeExpiredOrders(), 30 * 1000)
  if (timer.unref) timer.unref()
  server.on('close', () => clearInterval(timer))

  server.gatewayOptions = options
  return server
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('用法: node server/gateway.js [--port 8080] [--async 0|1] [--long-as-string]')
    process.exit(0)
  }
  const server = createServer(opts)
  server.listen(opts.port, () => {
    // 打印**实际**端口：--port 0 时由系统分配，测试脚本据此拿到端口，避免端口冲突
    const actual = server.address().port
    console.log('[gateway] mall-web 存根网关已启动: http://127.0.0.1:' + actual)
    console.log('[gateway] 订单状态异步推进: ' + (opts.asyncFlip ? '开（--async 0 可关）' : '关'))
    console.log('[gateway] 长整数下发形态: ' + (opts.longAsString ? '字符串' : '裸数字（模拟 Java Long）'))
    console.log('[gateway] 种子账号: u1/123456、admin/admin123')
  })
}

module.exports = { createServer, parseArgs }
