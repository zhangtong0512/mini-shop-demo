/**
 * 收货地址的网络原语（只做 HTTP，storage 的读写与合并在 utils/address.js）
 *
 * 后端接口：
 *   GET    /user/address
 *   POST   /user/address            新增（后端仅在 isDefault=1 时会取消其它默认）
 *   PUT    /user/address            更新（**全字段覆盖**，必须传完整地址）
 *   DELETE /user/address/{id}
 *
 * 两个后端行为必须知道（已在 utils/address.js 里适配）：
 *   1. updateAddress 是全字段覆盖：只想「设默认」也必须把省市区详情一起传回，
 *      否则字段会被写成 null。所以这里提供 putFull 而不是 patch。
 *   2. updateAddress **不会**取消其它地址的默认标记 —— 「设默认」需要两步：
 *      先把目标地址置 isDefault=1，再把其余地址逐个置 0。
 */
const { request } = require('../request')

function listAddresses() {
  return request('/user/address', { silent: true, retry: 0 })
}

function createAddress(dto) {
  return request('/user/address', { method: 'POST', data: dto })
}

function updateAddress(dto) {
  return request('/user/address', { method: 'PUT', data: dto })
}

function deleteAddress(serverId) {
  return request('/user/address/' + serverId, { method: 'DELETE' })
}

module.exports = {
  listAddresses,
  createAddress,
  updateAddress,
  deleteAddress
}
