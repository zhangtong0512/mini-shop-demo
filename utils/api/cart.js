/**
 * 购物车的网络原语（只做 HTTP，不碰 storage）
 *
 * 分工：本模块只负责发请求；storage 的读写、乐观更新与同步队列都在 utils/cart.js。
 * 这样避免 utils/cart.js ↔ utils/api/cart.js 的循环 require。
 *
 * 后端购物车在服务端（t_cart_item 唯一键 user_id + sku_id），接口用 **query 参数**：
 *   GET    /cart
 *   POST   /cart/add?skuId=&quantity=
 *   PUT    /cart/{skuId}/quantity?quantity=
 *   DELETE /cart/{skuId}
 *   DELETE /cart
 *
 * 全部 silent + retry:0：这些是后台同步请求，不该弹 toast 打扰用户，
 * 也不该触发 401 重登循环（失败就等下次 flush 再试）。
 */
const { request } = require('../request')

function fetchCart() {
  return request('/cart', { silent: true, retry: 0 })
}

function addItem(skuId, quantity) {
  return request('/cart/add', {
    method: 'POST',
    query: { skuId: skuId, quantity: quantity },
    silent: true,
    retry: 0
  })
}

function setQuantity(skuId, quantity) {
  return request('/cart/' + skuId + '/quantity', {
    method: 'PUT',
    query: { quantity: quantity },
    silent: true,
    retry: 0
  })
}

function removeItem(skuId) {
  return request('/cart/' + skuId, { method: 'DELETE', silent: true, retry: 0 })
}

function clearCart() {
  return request('/cart', { method: 'DELETE', silent: true, retry: 0 })
}

// 把一条队列操作翻译成请求
function runOp(op) {
  switch (op.op) {
    case 'add':
      return addItem(op.skuId, op.quantity)
    case 'setQty':
      return setQuantity(op.skuId, op.quantity)
    case 'remove':
      return removeItem(op.skuId)
    case 'clear':
      return clearCart()
    default:
      return Promise.resolve(null)
  }
}

module.exports = {
  fetchCart,
  addItem,
  setQuantity,
  removeItem,
  clearCart,
  runOp
}
