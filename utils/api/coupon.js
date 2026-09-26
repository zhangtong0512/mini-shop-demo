/**
 * 优惠券的网络原语（只做 HTTP，storage 的读写与合并在 utils/coupon.js）
 *
 * 后端接口：
 *   GET  /coupon/my              我的券（与 my-usable 同一实现，amount 传空）
 *   GET  /coupon/my-usable?amount=  指定金额下可用的券
 *   POST /coupon/claim/{couponId}   领取
 *
 * 注意：后端**没有**「可领券模板列表」接口，所以领券中心的模板只能在前端硬编码
 * （见 utils/coupon.js 的 REMOTE_TEMPLATES，值与 sql/05-data-init.sql 的种子一致）。
 */
const { request } = require('../request')

function fetchMyCoupons() {
  return request('/coupon/my', { silent: true, retry: 0 })
}

function fetchUsable(amount) {
  return request('/coupon/my-usable', { query: { amount: amount }, silent: true, retry: 0 })
}

// 领取：失败要让用户知道（重复领取/已下架等），故不静默
function claim(couponId) {
  return request('/coupon/claim/' + couponId, { method: 'POST' })
}

module.exports = {
  fetchMyCoupons,
  fetchUsable,
  claim
}
