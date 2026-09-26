/**
 * 唯一的网络出入口（全项目只有这个文件直接调用 wx.request）
 *
 * 职责：
 *   1. 拼 baseURL 与 query，注入 Authorization: Bearer <token>
 *   2. 拆后端统一信封 Result{ code, msg, data }：code===200 时 resolve(data)
 *   3. code===401 → 静默重登一次后重放（relogin 内部 retry:0，防止递归）
 *   4. 其它错误码 reject { code, msg }，默认弹 toast
 *
 * 两个刻意的设计：
 *   - dataType: 'text' + 无损解析：后端把 Long 序列化成裸 JSON 数字，19 位雪花 id
 *     经 JSON.parse 会变成 ...000（见 utils/api/json.js），所以不让 wx.request 自动 parse
 *   - 不在模块加载期触碰 wx：沿用 utils 的既有约定，测试环境才能先注入 global.wx
 */
const config = require('./config')
const jsonApi = require('./api/json')

const AUTH_KEY = 'apiAuth'
const DEFAULT_TIMEOUT = 8000

// 当前 token（登录态存 storage key `apiAuth`，对象非数组，故 || null）
function currentToken() {
  try {
    const a = wx.getStorageSync(AUTH_KEY)
    return (a && a.token) ? a.token : ''
  } catch (e) {
    return ''
  }
}

// 拼接 query（值统一 encode；undefined/null 跳过）
function buildUrl(path, query) {
  const base = (config.API_BASE_URL || '').replace(/\/+$/, '')
  const p = path.charAt(0) === '/' ? path : '/' + path
  let url = base + p
  if (query) {
    const parts = []
    Object.keys(query).forEach(k => {
      const v = query[k]
      if (v === undefined || v === null) return
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v))
    })
    if (parts.length) url += (url.indexOf('?') > -1 ? '&' : '?') + parts.join('&')
  }
  return url
}

function toast(msg) {
  try {
    if (typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
      wx.showToast({ title: msg || '请求失败', icon: 'none' })
    }
  } catch (e) {
    // toast 失败不影响主流程
  }
}

// 发一次请求，不做任何重试；成功 resolve(data)，失败 reject({code,msg})
function send(path, opts, token) {
  const o = opts || {}
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || typeof wx.request !== 'function') {
      return reject({ code: -1, msg: '当前环境不支持网络请求' })
    }
    const header = Object.assign({ 'Content-Type': 'application/json' }, o.header || {})
    if (token) header.Authorization = 'Bearer ' + token
    const payload = {
      url: buildUrl(path, o.query),
      method: (o.method || 'GET').toUpperCase(),
      header,
      // 关键：拿原始文本自行无损解析，避免雪花 id 被 JSON.parse 削精度
      dataType: 'text',
      timeout: o.timeout || config.API_TIMEOUT || DEFAULT_TIMEOUT,
      success(res) {
        const raw = res && res.data
        const body = typeof raw === 'string' ? jsonApi.parseLossless(raw) : raw
        if (!body || typeof body !== 'object') {
          return reject({ code: -1, msg: '响应格式异常', httpStatus: res && res.statusCode })
        }
        if (body.code === 200) return resolve(body.data)
        reject({
          code: body.code,
          msg: body.msg || '请求失败',
          httpStatus: res && res.statusCode
        })
      },
      fail(err) {
        reject({ code: -1, msg: (err && err.errMsg) || '网络异常，请稍后重试' })
      }
    }
    if (o.data !== undefined) payload.data = o.data
    wx.request(payload)
  })
}

/**
 * 请求入口
 * opts:
 *   method   默认 GET
 *   query    拼进 URL 的查询参数（后端购物车接口用 query 而非 body）
 *   data     请求体（JSON）
 *   header   额外请求头
 *   auth     默认 true：注入 Authorization；登录接口传 false
 *   silent   默认 false：失败时弹 toast；true 则静默（调用方自行处理）
 *   retry    401 重登重放次数，默认取 config.API_RELOGIN_RETRY；relogin 自身用 0
 */
function request(path, opts) {
  const o = opts || {}
  const useAuth = o.auth !== false
  const retries = o.retry === undefined ? (config.API_RELOGIN_RETRY || 0) : o.retry
  const first = useAuth ? currentToken() : ''

  return send(path, o, first).catch(err => {
    // 登录态失效：静默重登一次后重放（重登本身 retry:0，不会递归）
    if (useAuth && retries > 0 && err && err.code === 401) {
      const auth = require('./api/auth')
      return auth.relogin()
        .then(() => send(path, o, currentToken()))
        .catch(err2 => {
          // 重登后再失败（或重登本身失败）：正常提示并抛给调用方
          if (!o.silent) toast(err2 && err2.msg)
          throw err2
        })
    }
    if (!o.silent) toast(err && err.msg)
    throw err
  })
}

module.exports = {
  request,
  buildUrl,
  currentToken,
  toast,
  AUTH_KEY
}
