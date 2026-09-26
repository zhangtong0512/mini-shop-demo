/**
 * 稳定整数 id 工具
 *
 * 后端 id 是 19 位雪花数，超出 JS 安全整数范围（2^53-1）：
 *   Number('1900000000000000001') → 1900000000000000000   // 精度丢失
 * 直接当对象 key / 拼进 URL / 放在 setData 里都会悄悄变形。所以本地一律用 hash53
 * 派生的稳定整数 id，而原始雪花 id 以**字符串**形式另存（goods.spuId / sku.skuId / order._serverId）。
 */

/**
 * cyrb53：把任意字符串散列成 53 位以内的非负整数（稳定、跨端一致）
 * 同一输入永远得到同一结果，可安全用作本地 id 与列表 key。
 */
function hash53(str) {
  const s = str === null || str === undefined ? '' : String(str)
  let h1 = 0xdeadbeef ^ s.length
  let h2 = 0x41c6ce57 ^ s.length
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  // h2 取 21 位、h1 取 32 位 → 53 位，恰好落在安全整数内
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

module.exports = {
  hash53
}
