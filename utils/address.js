/**
 * 收货地址本地存储与操作
 * 地址保存在 storage key `addressList` 中，支持新增 / 编辑 / 删除 / 设默认
 *
 * remote 模式：地址在服务端（t_user_address）
 *   读：hydrate() 把 /user/address 拉进本地 storage，getAddresses() 仍是同步读
 *   写：四个写操作都变异步（返回 Promise）；调用点见 pages/address、pages/address-edit
 *
 * 两个后端行为已在此适配：
 *   1. POST /user/address 只在 isDefault=1 时才取消其它默认 —— 所以「第一条地址」
 *      必须显式带 isDefault=1，否则会出现一条默认地址都没有的情况
 *   2. PUT /user/address 是**全字段覆盖**且**不会**取消其它默认 —— 所以「设默认」
 *      需要两步：目标置 1，其余逐个置 0（见 setDefault）
 */
const api = require('./api')
const adapters = require('./api/adapters')

const ADDRESS_KEY = 'addressList'

function getAddresses() {
  return wx.getStorageSync(ADDRESS_KEY) || []
}

function saveAddresses(list) {
  wx.setStorageSync(ADDRESS_KEY, list)
}

// 首次启动预置一条默认地址，保证结算页有地址可用
// remote 模式不预置：地址以后端为准，本地预置会变成一条「假地址」
function ensureSeed() {
  if (api.isRemote('address')) return
  if (getAddresses().length) return
  saveAddresses([
    {
      id: Date.now(),
      name: '张三',
      phone: '13812348888',
      region: ['上海市', '上海市', '浦东新区'],
      regionText: '上海市 上海市 浦东新区',
      detail: '世纪大道 100 号 8 层',
      isDefault: true
    }
  ])
}

// 服务端地址水合（cache 预取时调用）
function hydrate() {
  if (!api.isRemote('address')) return Promise.resolve(getAddresses())
  return require('./api/address').listAddresses()
    .then(list => {
      const items = adapters.toLocalAddresses(list)
      saveAddresses(items)
      return items
    })
    .catch(() => getAddresses())
}

// 新增地址：第一条自动设为默认；设为默认时取消其它默认
// mock 模式同步返回地址对象；remote 模式返回 Promise<地址对象|null>
function addAddress(addr) {
  const list = getAddresses()
  const isFirst = !list.length
  const willDefault = addr.isDefault || isFirst
  if (api.isRemote('address')) {
    const dto = adapters.addressToDto(Object.assign({}, addr, { isDefault: willDefault }))
    return require('./api/address').createAddress(dto)
      .then(() => hydrate())
      .then(() => {
        const items = getAddresses()
        // 取服务端刚建的那条（id 最大的不一定可靠，按内容匹配更稳）
        return items.filter(a => a.name === addr.name && a.detail === addr.detail).pop() || null
      })
  }
  if (isFirst) addr.isDefault = true
  if (addr.isDefault) {
    list.forEach(a => {
      a.isDefault = false
    })
  }
  addr.id = Date.now()
  list.push(addr)
  saveAddresses(list)
  return addr
}

// 更新地址：mock 同步返回 undefined；remote 返回 Promise<boolean>
function updateAddress(addr) {
  if (api.isRemote('address')) {
    const current = getAddresses().find(a => a.id === addr.id)
    const dto = adapters.addressToDto(Object.assign({}, addr, {
      serverId: addr.serverId || (current && current.serverId)
    }))
    return require('./api/address').updateAddress(dto)
      .then(() => hydrate())
      .then(() => true)
  }
  const list = getAddresses().map(a => {
    return a.id === addr.id ? addr : a
  })
  if (addr.isDefault) {
    list.forEach(a => {
      if (a.id !== addr.id) a.isDefault = false
    })
  }
  saveAddresses(list)
}

// 删除地址：mock 同步；remote 返回 Promise<boolean>
function removeAddress(id) {
  if (api.isRemote('address')) {
    const target = getAddresses().find(a => a.id === id)
    if (!target || !target.serverId) return Promise.resolve(false)
    return require('./api/address').deleteAddress(target.serverId)
      .then(() => hydrate())
      .then(() => true)
  }
  let list = getAddresses().filter(a => a.id !== id)
  // 删掉默认地址后，自动把第一条设为默认
  if (list.length && !list.some(a => a.isDefault)) {
    list[0].isDefault = true
  }
  saveAddresses(list)
}

/**
 * 设为默认
 * remote 模式需要两步：先把目标置 isDefault=1，再把其余地址逐个置 0
 * （后端 PUT 不会自动取消其它默认，只置目标会出现多个默认地址）
 */
function setDefault(id) {
  if (api.isRemote('address')) {
    const apiAddr = require('./api/address')
    const list = getAddresses()
    const target = list.find(a => a.id === id)
    if (!target || !target.serverId) return Promise.resolve(false)
    const others = list.filter(a => a.id !== id && a.isDefault)
    return apiAddr.updateAddress(adapters.addressToDto(Object.assign({}, target, { isDefault: true })))
      .then(() => Promise.all(others.map(a =>
        a.serverId
          ? apiAddr.updateAddress(adapters.addressToDto(Object.assign({}, a, { isDefault: false }))).catch(() => null)
          : null
      )))
      .then(() => hydrate())
      .then(() => true)
  }
  saveAddresses(
    getAddresses().map(a => {
      return Object.assign({}, a, { isDefault: a.id === id })
    })
  )
}

function getDefaultAddress() {
  const list = getAddresses()
  return list.find(a => a.isDefault) || list[0] || null
}

module.exports = {
  getAddresses,
  saveAddresses,
  ensureSeed,
  addAddress,
  updateAddress,
  removeAddress,
  setDefault,
  getDefaultAddress,
  hydrate
}
