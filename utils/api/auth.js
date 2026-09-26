/**
 * 登录态：微信登录 + token 管理
 *
 * 流程：wx.login 拿 code → POST /user/wx-login { code, deviceId } → 后端 code2session 换 openid
 *       → 找到或创建用户 → 返回 { token, userId, nickname, role }，token 存 storage key `apiAuth`
 *
 * deviceId 是**必须**的，不是装饰：
 *   开发者工具的 wx.login 每次都返回全新 code，若后端按 code 派生 openid，
 *   每次静默重登都会新建一个空购物车、无订单的用户（看起来就像丢数据）。
 *   所以本地生成一次 deviceId 后永久持久化，后端在未配微信凭据时按 deviceId 派生 openid，
 *   同一台设备永远映射到同一用户。
 *
 * token 有效期 2h、后端无 refresh 接口，但拦截器每次请求都会滑动续期，
 * 所以只有「闲置超过 2h」才会 401，由 request.js 的静默重登覆盖。
 */
const { request } = require('../request')
const user = require('../user')

const AUTH_KEY = 'apiAuth'
const DEVICE_KEY = 'apiDeviceId'

// ---------- 本地登录态存取 ----------

// 注意：对象型存储读取必须 || null（沿用 utils/user.js 的教训）
function getAuth() {
  const a = wx.getStorageSync(AUTH_KEY)
  return (a && a.token) ? a : null
}

function saveAuth(a) {
  wx.setStorageSync(AUTH_KEY, a)
}

function clearAuth() {
  try {
    wx.removeStorageSync(AUTH_KEY)
  } catch (e) {
    // 忽略
  }
}

function getToken() {
  const a = getAuth()
  return a ? a.token : ''
}

function getUserId() {
  const a = getAuth()
  return a ? a.userId : ''
}

function isLoggedIn() {
  return !!getAuth()
}

// 设备标识：生成一次后永久保留
function getDeviceId() {
  let id = wx.getStorageSync(DEVICE_KEY)
  if (!id) {
    id = 'dev_' + Date.now() + Math.random().toString(36).slice(2, 10)
    wx.setStorageSync(DEVICE_KEY, id)
  }
  return id
}

// ---------- 登录 ----------

// 采纳后端返回的登录结果：存 token，并把用户身份回写本地 userInfo
// 回写是必要的：分销/拼团/评价/会员都读 user.getUserId()，不写就会各说各话。
// id 用后端 userId（字符串），保证同一设备每次登录身份稳定，数据不会分裂。
function adopt(d) {
  const auth = {
    token: d.token,
    userId: d.userId === undefined || d.userId === null ? '' : String(d.userId),
    username: d.username || '',
    nickname: d.nickname || '',
    role: d.role || 'USER',
    loginAt: Date.now(),
    deviceId: getDeviceId()
  }
  saveAuth(auth)
  const old = user.getUserInfo() || {}
  user.saveUserInfo({
    avatar: old.avatar || '',
    nickname: auth.nickname || old.nickname || '微信用户',
    id: auth.userId || old.id || '',
    loginTime: old.loginTime || Date.now()
  })
  return auth
}

// 微信登录（失败 reject，不弹 toast —— 由调用方决定怎么提示）
function login() {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || typeof wx.login !== 'function') {
      return reject({ code: -1, msg: '当前环境不支持微信登录' })
    }
    wx.login({
      success(res) {
        if (!res || !res.code) {
          return reject({ code: -1, msg: '微信登录失败，请重试' })
        }
        request('/user/wx-login', {
          method: 'POST',
          auth: false,
          silent: true,
          retry: 0,
          data: { code: res.code, deviceId: getDeviceId() }
        }).then(d => {
          if (!d || !d.token) return reject({ code: -1, msg: '登录响应异常' })
          resolve(adopt(d))
        }).catch(reject)
      },
      fail() {
        reject({ code: -1, msg: '微信登录失败，请重试' })
      }
    })
  })
}

// 确保已登录：有 token 直接返回，否则走一次微信登录
function ensureLogin() {
  const a = getAuth()
  if (a) return Promise.resolve(a)
  return login()
}

// 401 时由 request.js 调用：清掉失效 token 后重登（retry:0 由 request.js 传入，不会递归）
function relogin() {
  clearAuth()
  return login()
}

// 启动时恢复：把 deviceId 准备好（token 本就在 storage 里，无需搬运）
function restore() {
  getDeviceId()
  return getAuth()
}

// 退出登录：只清后端登录态，不动本地 mock 数据（订单/收藏等仍保留）
function logout() {
  clearAuth()
}

module.exports = {
  AUTH_KEY,
  DEVICE_KEY,
  getAuth,
  saveAuth,
  clearAuth,
  getToken,
  getUserId,
  isLoggedIn,
  getDeviceId,
  login,
  ensureLogin,
  relogin,
  restore,
  logout
}
