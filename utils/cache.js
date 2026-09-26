/**
 * 远端数据缓存与「预取门」
 *
 * 为什么需要这道门：app.js 的 onLaunch **不能 await** —— 首个页面的 onLoad 会在
 * onLaunch 返回后的同一个同步 tick 内跑完，此时预取还没回来。所以：
 *   onLaunch 只「发起」prefetch()（fire-and-forget）
 *   页面在 onLoad 里等 cache.ready()，回来后再执行原来的同步读 + setData 逻辑
 *
 * mock 模式下 ready() 立即 resolve，页面行为与最初 Demo 完全一致。
 *
 * 失败语义（刻意区分）：
 *   目录预取失败 → ready() reject，页面显示网络错误（没有商品可展示，必须让用户知道）
 *   购物车/券/地址/登录失败 → 静默降级为空，不阻塞页面（各自页面按需再提示）
 */
const api = require('./api')

const state = {
  status: 'idle',   // idle | loading | ready | error
  promise: null,
  error: null
}

// 需要登录态的链路 → 各自的「水合」函数（拉远端覆盖本地缓存）
// 注意 hydrate 都定义在**持有 storage 的 util 模块**里（cart/coupon/address），
// 而 utils/api/*.js 只做 HTTP：这样既避免循环 require，也不会出现「调错模块」的空实现
const HYDRATORS = {
  cart: () => require('./cart').hydrate(),
  coupon: () => require('./coupon').hydrate(),
  address: () => require('./address').hydrate()
}

const AUTHED_CHAINS = ['cart', 'order', 'coupon', 'address']

function anyRemote(chains) {
  return chains.some(c => api.isRemote(c))
}

// 是否需要预取（全是本地链路则什么都不用做）
function needsPrefetch() {
  return api.isRemote('catalog') || anyRemote(AUTHED_CHAINS)
}

// 需要登录态的链路水合：静默登录取 token 后并行拉取，任一失败只降级不阻塞
function hydrateAuthed() {
  const tasks = []
  Object.keys(HYDRATORS).forEach(c => {
    if (api.isRemote(c)) tasks.push(HYDRATORS[c]())
  })
  if (!tasks.length) return Promise.resolve()
  return require('./api/auth').ensureLogin()
    .then(() => Promise.all(tasks.map(p => p.catch(() => null))))
    .catch(() => null)   // 后端未启动时登录会失败：目录仍可用，页面各自提示
}

/**
 * 发起预取（幂等；同一次会话内只跑一次）
 * 返回 Promise<boolean>
 */
function prefetch() {
  if (state.promise) return state.promise
  if (!needsPrefetch()) {
    state.status = 'ready'
    state.promise = Promise.resolve(true)
    return state.promise
  }
  state.status = 'loading'
  state.error = null

  const catalogTask = api.isRemote('catalog')
    ? require('./api/catalog').loadCatalog()
    : Promise.resolve([])

  state.promise = catalogTask
    .then(() => hydrateAuthed())
    .then(() => {
      state.status = 'ready'
      return true
    })
    .catch(err => {
      state.status = 'error'
      state.error = err || { code: -1, msg: '数据加载失败' }
      throw state.error
    })
  return state.promise
}

/**
 * 页面用的门：resolve 表示可以同步读缓存了
 * 上一次失败后再调用会重试（不会卡在错误态里出不来）
 */
function ready() {
  if (state.status === 'error') {
    state.promise = null
    state.status = 'idle'
  }
  return prefetch()
}

// 同步判断：首帧是否该显示骨架/加载态
function isReady() {
  return state.status === 'ready'
}

function isLoading() {
  return state.status === 'loading'
}

function getError() {
  return state.error
}

// 退出登录 / 重置演示数据 / 清缓存时调用
function reset() {
  state.status = 'idle'
  state.promise = null
  state.error = null
  require('./api/catalog').reset()
}

module.exports = {
  prefetch,
  ready,
  isReady,
  isLoading,
  getError,
  reset,
  needsPrefetch
}
