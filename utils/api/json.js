/**
 * 无损 JSON 解析
 *
 * 背景：mall-trade 没有对 Long 做 `ToStringSerializer`，雪花 id 是以**裸 JSON 数字**
 * 下发的（如 1900000000000000001）。JS 的 Number 只有 53 位精度，JSON.parse 会把它
 * 变成 1900000000000000000 —— 再拿这个值去调 `POST /cart/add?skuId=` 或下单，
 * 后端查不到商品，链路第一步就断。
 *
 * 做法：解析前先把「作为对象值的 16 位以上整数」整体加引号，再交给 JSON.parse，
 * 于是长整数以字符串形态存活下来；短数字仍是 number，不影响既有逻辑。
 * （`wx.request` 需配 `dataType: 'text'` 才能拿到原始文本。）
 */

// 只匹配「紧跟引号键名与冒号、后面是 , 或 } 或 ]」的长整数，避免动到字符串内部与普通数字
const LONG_NUMBER = /("(?:[^"\\]|\\.)*"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g

// 把长整数加引号（不改动其它内容）
function quoteLongNumbers(text) {
  return String(text === null || text === undefined ? '' : text).replace(LONG_NUMBER, '$1"$2"')
}

/**
 * 无损解析 JSON 文本
 * 非字符串原样返回（调用方可能已经把对象传进来）；空串返回 null；解析失败返回 null
 */
function parseLossless(text) {
  if (typeof text !== 'string') return text
  const s = text.trim()
  if (!s) return null
  try {
    return JSON.parse(quoteLongNumbers(s))
  } catch (e) {
    return null
  }
}

module.exports = {
  quoteLongNumbers,
  parseLossless
}
