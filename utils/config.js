/**
 * 全局配置
 *
 * API_MODE:
 *   'mock'   本地 storage（默认）：商品/订单/购物车都在本地，与最初 Demo 行为完全一致
 *   'remote' 真实后端：核心交易闭环（登录/商品/购物车/下单/支付/订单/地址/券）走 mall-trade
 *            的 mall-web(8080)；后端没有的能力（积分/会员/评价/售后/秒杀/拼团/分销/直播/AR/门店）
 *            仍走本地 mock，见 README「对接后端」章节
 * API_BASE_URL: 后端地址。本机 stub 网关（server/gateway.js）与 mall-web 同为 8080，
 *               所以切真后端只需改 host
 * API_TIMEOUT: 单请求超时（ms）
 * API_RELOGIN_RETRY: 收到 401 后静默重登并重放的次数
 * API_OVERRIDE: 按链路单独回退到本地（排障用）。null/undefined 表示跟随 API_MODE
 *               可取 catalog / cart / order / pay / coupon / address
 *
 * PAY_MODE:
 *   'mock'  模拟支付（默认）：开发者工具里弹自定义「模拟支付」底部弹层（样式仿微信支付），无需后端与商户号
 *   'real'  真实微信支付：需先启动 server/ 后端并配置商户号，失败时会回退到模拟支付
 *          注意：API_MODE='remote' 时此项被忽略（后端支付本身是 mock，走 /pay/mock-callback）
 * PAY_SERVER_URL: 真实模式下后端地址（server/ 的微信支付服务，端口 3000）
 * 运费规则：商品金额满 FREE_SHIPPING_THRESHOLD 免运费，否则收取 SHIPPING_FEE
 *          API_MODE='remote' 时后端没有运费概念，结算页强制运费为 0
 * PAY_TIMEOUT_MINUTES: 待付款订单超时自动取消的分钟数
 */
module.exports = {
  API_MODE: 'mock',
  API_BASE_URL: 'http://127.0.0.1:8080',
  API_TIMEOUT: 8000,
  API_RELOGIN_RETRY: 1,
  API_OVERRIDE: {
    catalog: null,
    cart: null,
    order: null,
    pay: null,
    coupon: null,
    address: null
  },

  PAY_MODE: 'mock',
  PAY_SERVER_URL: 'http://127.0.0.1:3000',

  SHIPPING_FEE: 12,
  FREE_SHIPPING_THRESHOLD: 99,
  PAY_TIMEOUT_MINUTES: 30
}
