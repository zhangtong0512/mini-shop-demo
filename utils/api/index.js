/**
 * API 层总入口：模式分发
 *
 * mock（默认）：一切走本地 storage —— 与最初 Demo 行为完全一致
 * remote      ：核心交易闭环走后端；后端不支持的能力仍走本地 mock
 * API_OVERRIDE：按链路单独回退，排障用（例：catalog 走远端、order 回退本地）
 *
 * 注意：本模块只做判断，不发请求；各链路实现见同目录下的同名模块。
 */
const config = require('../config')

// 可独立切换的链路
const CHAINS = ['catalog', 'cart', 'order', 'pay', 'coupon', 'address']

/**
 * 某条链路是否走后端
 * chain 省略时按全局 API_MODE 判断
 */
function isRemote(chain) {
  const o = config.API_OVERRIDE || {}
  if (chain && o[chain] !== undefined && o[chain] !== null) return !!o[chain]
  return config.API_MODE === 'remote'
}

function isMock(chain) {
  return !isRemote(chain)
}

// 当前各链路生效模式（排障展示用）
function modeMap() {
  const out = { API_MODE: config.API_MODE, API_BASE_URL: config.API_BASE_URL, chains: {} }
  CHAINS.forEach(c => {
    out.chains[c] = isRemote(c) ? 'remote' : 'mock'
  })
  return out
}

// 矛盾组合提示：remote 模式下后端支付本身是 mock，PAY_MODE='real' 不会生效
function warnContradictions() {
  if (config.API_MODE === 'remote' && config.PAY_MODE === 'real') {
    console.warn('[api] API_MODE=remote 时 PAY_MODE=real 不生效：后端支付走 /pay/mock-callback（详见 README）')
  }
}

module.exports = {
  CHAINS,
  isRemote,
  isMock,
  modeMap,
  warnContradictions
}
