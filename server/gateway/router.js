/**
 * 存根网关的路由与响应信封
 *
 * 三条与真实后端对齐的硬规则：
 *   1. 信封固定为 { code, msg, data }，**HTTP 状态码恒为 200**（错误也走 code）
 *   2. 免登录路径照抄 AuthInterceptor 的白名单；其余路径默认需要登录
 *   3. JSON 输出默认把 16 位以上的数字**还原成裸数字**（模拟 Java Long 的序列化形态），
 *      用于验证客户端的无损解析；--long-as-string 可切成字符串形态
 *      （对应后端加了 ToStringSerializer 之后的样子），两种形态客户端都必须能处理
 */
const auth = require('./auth')

// 把 '/order/:orderNo/cancel' 编译成正则 + 参数名
function compile(path) {
  const names = []
  const pattern = path.replace(/:[A-Za-z0-9_]+/g, m => {
    names.push(m.slice(1))
    return '([^/]+)'
  })
  return { re: new RegExp('^' + pattern + '$'), names }
}

function stringify(body, opts) {
  const s = JSON.stringify(body)
  if (opts && opts.longAsString) return s
  // 模拟 Java 的 Long：把长数字的引号去掉（客户端必须能无损处理）
  return s.replace(/"(\d{16,})"/g, '$1')
}

function sendJson(res, body, opts) {
  const text = stringify(body, opts)
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': '*'
  })
  res.end(text)
}

// 请求体里的长整数要无损解析：Java 的 Long 解析是精确的，而 JS 的 JSON.parse 会把
// 19 位数字削成 ...000。客户端发的是字符串不受影响，但如 scripts/e2e-verify.sh 这类
// 直接用 shell 拼 JSON 的调用方会发裸数字 —— 存根必须像 Java 一样接住，
// 否则会出现「真后端能过、存根过不了」的假差异。
const LONG_NUMBER = /("(?:[^"\\]|\\.)*"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g

function parseBody(raw) {
  if (!raw) return null
  try {
    return JSON.parse(String(raw).replace(LONG_NUMBER, '$1"$2"'))
  } catch (e) {
    return null
  }
}

function readBody(req) {
  return new Promise(resolve => {
    let raw = ''
    req.on('data', chunk => {
      raw += chunk
      if (raw.length > 1e6) req.destroy()     // 防呆：不接收超大 body
    })
    req.on('end', () => resolve(parseBody(raw)))
    req.on('error', () => resolve(null))
  })
}

function createRouter(opts) {
  const options = opts || {}
  const routes = []

  // 注册一个 handler 模块的 routes
  function use(mod) {
    ;(mod.routes || []).forEach(r => {
      const c = compile(r.path)
      routes.push({
        method: r.method || 'GET',
        path: r.path,
        re: c.re,
        names: c.names,
        // 不显式声明时交给白名单决定（与后端拦截器的行为一致）
        auth: r.auth === undefined ? 'auto' : r.auth,
        handler: r.handler
      })
    })
  }

  function match(method, pathname) {
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i]
      if (r.method !== method) continue
      const m = pathname.match(r.re)
      if (!m) continue
      const params = {}
      r.names.forEach((n, idx) => {
        params[n] = decodeURIComponent(m[idx + 1])
      })
      return { route: r, params: params }
    }
    return null
  }

  async function handle(req, res) {
    // CORS 预检
    if (req.method === 'OPTIONS') return sendJson(res, { code: 200, msg: 'ok', data: null }, options)

    const u = new URL(req.url, 'http://127.0.0.1')
    const pathname = u.pathname
    const query = {}
    u.searchParams.forEach((v, k) => {
      query[k] = v
    })

    const hit = match(req.method, pathname)
    if (!hit) {
      return sendJson(res, { code: 404, msg: '接口不存在：' + pathname, data: null }, options)
    }

    const ctx = {
      req: req,
      res: res,
      path: pathname,
      query: query,
      params: hit.params,
      body: await readBody(req),
      userId: ''
    }

    // 鉴权：显式声明优先，未声明则「非白名单即需登录」
    const rule = hit.route.auth
    try {
      if (rule === 'admin') {
        ctx.userId = auth.requireAdmin(req)
      } else if (rule === 'user' || (rule === 'auto' && !auth.isWhitelisted(pathname))) {
        ctx.userId = auth.requireUser(req)
      }
    } catch (e) {
      return sendJson(res, { code: e.code || 401, msg: e.msg || '未登录或登录已过期', data: null }, options)
    }

    try {
      const out = await hit.route.handler(ctx)
      // handler 返回 undefined 视为 ok(null)
      const payload = out === undefined ? null : out
      if (payload && payload.__result) {
        return sendJson(res, { code: payload.code, msg: payload.msg, data: payload.data === undefined ? null : payload.data }, options)
      }
      return sendJson(res, { code: 200, msg: 'ok', data: payload }, options)
    } catch (e) {
      // 业务异常 → { code, msg }；其它 → 500 系统繁忙（对齐 GlobalExceptionHandler）
      if (e && e.code) {
        return sendJson(res, { code: e.code, msg: e.msg || '请求失败', data: null }, options)
      }
      console.error('[gateway] handler error:', e)
      return sendJson(res, { code: 500, msg: '系统繁忙', data: null }, options)
    }
  }

  return { use, handle, match }
}

module.exports = {
  createRouter,
  sendJson,
  readBody,
  stringify
}
