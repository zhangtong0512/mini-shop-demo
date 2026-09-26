/**
 * 存根网关的可选配置
 *
 * 想在本地跑真实微信 code2session，就在 server/gateway-config.json 里填：
 *   { "wx": { "appid": "wx59717e69847a9df3", "secret": "..." } }
 * 不填则 /user/wx-login 按 deviceId 派生确定性 openid —— 本地联调不需要真凭据，
 * 且派生规则与 mall-trade 的 WxAuthService（WX_MOCK_OPENID=true 时）完全一致。
 */
const fs = require('fs')
const path = require('path')

let cached = null

function get() {
  if (cached) return cached
  cached = { appid: '', secret: '' }
  try {
    const file = path.join(__dirname, '..', 'gateway-config.json')
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
    const wx = cfg.wx || {}
    cached = { appid: wx.appid || '', secret: wx.secret || '' }
  } catch (e) {
    // 文件不存在或格式不对：走 mock openid
  }
  return cached
}

module.exports = { get }
