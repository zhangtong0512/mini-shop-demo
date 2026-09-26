/**
 * 存根网关的鉴权（照抄 mall-web 的 AuthInterceptor 行为）
 *   - 不透明 token 存在「Redis」里（这里就是内存 map），TTL 2h，每次请求滑动续期
 *   - 请求头 Authorization: Bearer <token>
 *   - 未登录抛 401 → 由 router 包成 { code: 401, msg: '未登录或登录已过期' }，且 **HTTP 仍是 200**
 *   - 管理员 token 走另一套（login:admin 前缀），用于 /admin/**
 */
const crypto = require('crypto')
const store = require('./store')

const TTL = 2 * 60 * 60 * 1000

// 免登录路径，逐条对齐 AuthInterceptor：
//   /user/login、/user/register、/product/、/seckill/activities、/pay/mock-callback/、/admin/
// 外加 /user/wx-login（后端也要加进白名单，否则「换 token 的接口自己 401」）
// 与 /health（存根自检用）
const WHITELIST = [
  '/user/login',
  '/user/register',
  '/user/wx-login',
  '/product/',
  '/seckill/activities',
  '/pay/mock-callback/',
  '/admin/',
  '/health'
]

function isWhitelisted(path) {
  return WHITELIST.some(p => path.indexOf(p) === 0)
}

function issueToken(userId, admin) {
  const token = crypto.randomBytes(16).toString('hex')
  store.get().tokens[token] = { userId: String(userId), admin: !!admin, expireAt: Date.now() + TTL }
  return token
}

function peek(token) {
  const rec = store.get().tokens[token]
  if (!rec) return null
  if (rec.expireAt < Date.now()) {
    delete store.get().tokens[token]
    return null
  }
  rec.expireAt = Date.now() + TTL   // 滑动续期
  return rec
}

function bearer(req) {
  const raw = req.headers['authorization'] || req.headers['Authorization']
  if (!raw || raw.indexOf('Bearer ') !== 0) return ''
  return raw.slice(7).trim()
}

// 普通用户鉴权：返回 userId 或抛 401
function requireUser(req) {
  const token = bearer(req)
  const rec = token ? peek(token) : null
  if (!rec || rec.admin) throw { code: 401, msg: '未登录或登录已过期' }
  return rec.userId
}

// 管理员鉴权（AdminAuthInterceptor）
function requireAdmin(req) {
  const token = bearer(req)
  const rec = token ? peek(token) : null
  if (!rec || !rec.admin) throw { code: 401, msg: '未登录或登录已过期' }
  return rec.userId
}

module.exports = {
  WHITELIST,
  isWhitelisted,
  issueToken,
  requireUser,
  requireAdmin,
  bearer
}
