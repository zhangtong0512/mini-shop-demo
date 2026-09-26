/**
 * 用户与收货地址接口（对齐 mall-web 的 UserController + mall-user-service 的行为）
 *   POST /user/register
 *   POST /user/login
 *   POST /user/wx-login      ← 本期给后端新增的接口，存根先落地同一套契约
 *   GET  /user/info
 *   PUT  /user
 *   GET/POST/PUT /user/address、DELETE /user/address/:id
 *
 * 微信登录的 openid 派生规则必须与 Java 侧 WxAuthService 完全一致：
 *   配了 appid/secret → 真调 jscode2session
 *   没配 → 'mock_' + sha1(deviceId || code).slice(0, 20)
 * deviceId 由客户端永久持久化，同一台设备永远映射到同一用户；
 * 若改用单次性的 code 派生，每次静默重登都会新建一个空账户（购物车/订单看起来会「丢」）
 */
const crypto = require('crypto')
const store = require('../store')
const auth = require('../auth')
const gatewayConfig = require('../config')

function sha1(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex')
}

function userDto(u) {
  if (!u) return null
  return {
    id: u.id, username: u.username, nickname: u.nickname,
    phone: u.phone, role: u.role, status: u.status
  }
}

function loginResult(user, admin) {
  return {
    token: auth.issueToken(user.id, admin),
    userId: user.id,
    username: user.username,
    nickname: user.nickname,
    role: user.role
  }
}

// 真 code2session（零依赖 https）；失败抛业务异常
function code2session(appid, secret, code) {
  return new Promise((resolve, reject) => {
    const url = 'https://api.weixin.qq.com/sns/jscode2session?appid=' + encodeURIComponent(appid) +
      '&secret=' + encodeURIComponent(secret) + '&js_code=' + encodeURIComponent(code) +
      '&grant_type=authorization_code'
    const req = require('https').get(url, res => {
      let raw = ''
      res.on('data', c => {
        raw += c
      })
      res.on('end', () => {
        try {
          const d = JSON.parse(raw)
          if (d.openid) return resolve(d.openid)
          reject({ code: 500, msg: '微信登录失败：' + (d.errmsg || '未知错误') })
        } catch (e) {
          reject({ code: 500, msg: '微信登录响应异常' })
        }
      })
    })
    req.on('error', e => reject({ code: 500, msg: '微信登录请求失败：' + e.message }))
    req.setTimeout(5000, () => {
      req.destroy()
      reject({ code: 500, msg: '微信登录超时' })
    })
  })
}

function resolveOpenid(code, deviceId) {
  const cfg = gatewayConfig.get()
  if (cfg.appid && cfg.secret) {
    return code2session(cfg.appid, cfg.secret, code)
  }
  return Promise.resolve('mock_' + sha1(deviceId || code).slice(0, 20))
}

module.exports = {
  routes: [
    {
      method: 'POST',
      path: '/user/register',
      auth: false,
      handler: ctx => {
        const b = ctx.body || {}
        if (!b.username || !b.password) throw { code: 400, msg: '用户名与密码不能为空' }
        if (store.findUserByName(b.username)) throw { code: 500, msg: '用户名已存在' }
        const user = {
          id: store.nextId(), username: b.username, password: b.password,
          nickname: b.nickname || b.username, phone: b.phone || null,
          role: 'USER', status: 0, openid: null
        }
        store.get().users.push(user)
        return user.id
      }
    },

    {
      method: 'POST',
      path: '/user/login',
      auth: false,
      handler: ctx => {
        const b = ctx.body || {}
        const user = store.findUserByName(b.username)
        // 微信建号时 password 为空串：空串永远匹配不上，因此无法用密码登录
        if (!user || !user.password || user.password !== b.password) {
          throw { code: 500, msg: '用户名或密码错误' }
        }
        if (user.status === 1) throw { code: 500, msg: '账号已冻结' }
        return loginResult(user, false)
      }
    },

    {
      method: 'POST',
      path: '/user/wx-login',
      auth: false,
      handler: ctx => {
        const b = ctx.body || {}
        if (!b.code) throw { code: 400, msg: 'code 不能为空' }
        return resolveOpenid(b.code, b.deviceId).then(openid => {
          let user = store.findUserByOpenid(openid)
          if (!user) {
            user = {
              id: store.nextId(),
              username: 'wx_' + openid,      // t_user.username 是 NOT NULL UNIQUE
              password: '',                  // 不参与密码登录
              nickname: '微信用户' + openid.slice(-4),
              phone: null,
              role: 'USER',
              status: 0,
              openid: openid
            }
            store.get().users.push(user)
          }
          if (user.status === 1) throw { code: 500, msg: '账号已冻结' }
          return loginResult(user, false)
        })
      }
    },

    {
      method: 'GET',
      path: '/user/info',
      handler: ctx => userDto(store.findUserById(ctx.userId))
    },

    {
      method: 'PUT',
      path: '/user',
      handler: ctx => {
        const user = store.findUserById(ctx.userId)
        if (!user) throw { code: 500, msg: '用户不存在' }
        const b = ctx.body || {}
        if (b.nickname !== undefined) user.nickname = b.nickname
        if (b.phone !== undefined) user.phone = b.phone
        return true
      }
    },

    {
      method: 'GET',
      path: '/user/address',
      handler: ctx => store.get().addresses
        .filter(a => String(a.userId) === String(ctx.userId))
        .map(store.addressDto)
    },

    {
      method: 'POST',
      path: '/user/address',
      handler: ctx => {
        const b = ctx.body || {}
        const state = store.get()
        const id = store.nextId()
        // 与后端一致：只有 isDefault=1 时才清掉其它默认地址；
        // 「第一条地址自动设默认」是客户端的职责（后端不管）
        if (Number(b.isDefault) === 1) {
          state.addresses.forEach(a => {
            if (String(a.userId) === String(ctx.userId)) a.isDefault = 0
          })
        }
        state.addresses.push({
          id: id,
          userId: ctx.userId,
          receiverName: b.receiverName || '',
          receiverPhone: b.receiverPhone || '',
          province: b.province || '',
          city: b.city || '',
          district: b.district || '',
          detailAddress: b.detailAddress || '',
          isDefault: Number(b.isDefault) === 1 ? 1 : 0
        })
        return id
      }
    },

    {
      method: 'PUT',
      path: '/user/address',
      handler: ctx => {
        const b = ctx.body || {}
        if (!b.id) throw { code: 500, msg: '地址id不能为空' }
        const target = store.get().addresses.find(a => String(a.id) === String(b.id))
        // 归属校验（与后端一致）
        if (!target || String(target.userId) !== String(ctx.userId)) {
          throw { code: 500, msg: '地址不存在' }
        }
        // 与后端一致：**全字段覆盖**，且**不**取消其它地址的默认标记
        // （所以「设默认」客户端要两步：本地址置 1，其余逐个置 0）
        target.receiverName = b.receiverName
        target.receiverPhone = b.receiverPhone
        target.province = b.province
        target.city = b.city
        target.district = b.district
        target.detailAddress = b.detailAddress
        target.isDefault = b.isDefault
        return true
      }
    },

    {
      method: 'DELETE',
      path: '/user/address/:id',
      handler: ctx => {
        const state = store.get()
        const before = state.addresses.length
        // 与后端一致：只按 id 删除，不校验归属（后端这里也没有归属校验，README 已列为已知安全问题）
        state.addresses = state.addresses.filter(a => String(a.id) !== String(ctx.params.id))
        return state.addresses.length < before
      }
    }
  ]
}
