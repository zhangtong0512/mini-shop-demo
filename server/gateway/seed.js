/**
 * 存根网关的种子数据
 *
 * **逐字抄自** mall-trade/sql/05-data-init.sql，保证「对存根跑通」的结论
 * 对真实后端也成立（商品/价格/规格/库存/券/账号都一致）。
 * 真实后端换库时这里要同步改。
 */
module.exports = function createSeed() {
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000

  return {
    // 账号：密码明文存（存根不做 bcrypt），登录时直接比对
    // 种子账号与 mall-user-service 的 DataInitializer 一致：u1/123456、admin/admin123
    users: [
      { id: 1, username: 'u1', password: '123456', nickname: '小明', phone: '13800000001', role: 'USER', status: 0, openid: null },
      { id: 2, username: 'admin', password: 'admin123', nickname: '管理员', phone: '13800000002', role: 'ADMIN', status: 0, openid: null }
    ],
    addresses: [],

    categories: [
      { id: 1, parentId: 0, name: '手机数码', level: 1, sort: 1, status: 1 },
      { id: 2, parentId: 0, name: '服饰鞋包', level: 1, sort: 2, status: 1 }
    ],

    spus: [
      { id: 101, categoryId: 1, spuName: '智能手机 A1', mainImage: 'https://img.example.com/a1.png', detail: '6.7英寸 120Hz 5000mAh', brand: 'DemoBrand', status: 1 },
      { id: 102, categoryId: 1, spuName: '无线降噪耳机', mainImage: 'https://img.example.com/e1.png', detail: '主动降噪 30小时续航', brand: 'DemoBrand', status: 1 },
      { id: 103, categoryId: 2, spuName: '纯棉基础T恤', mainImage: 'https://img.example.com/t1.png', detail: '100%纯棉 亲肤透气', brand: 'DemoBrand', status: 1 }
    ],

    // spec 是 JSON 字符串（后端全项目就是这么存的），适配器负责转成 skuKey
    skus: [
      { id: 1001, spuId: 101, spuName: '智能手机 A1', skuName: 'A1 曜石黑 128G', spec: '{"颜色":"曜石黑","存储":"128G"}', price: 1999.0, originalPrice: 2299.0, image: 'https://img.example.com/a1-black.png', status: 1 },
      { id: 1002, spuId: 101, spuName: '智能手机 A1', skuName: 'A1 珍珠白 128G', spec: '{"颜色":"珍珠白","存储":"128G"}', price: 1999.0, originalPrice: 2299.0, image: 'https://img.example.com/a1-white.png', status: 1 },
      { id: 1003, spuId: 102, spuName: '无线降噪耳机', skuName: '降噪耳机 标准版', spec: '{"颜色":"黑"}', price: 299.0, originalPrice: 399.0, image: 'https://img.example.com/e1.png', status: 1 },
      { id: 1004, spuId: 103, spuName: '纯棉基础T恤', skuName: 'T恤 白色 M', spec: '{"颜色":"白","尺码":"M"}', price: 79.0, originalPrice: 99.0, image: 'https://img.example.com/t1.png', status: 1 },
      { id: 1005, spuId: 103, spuName: '纯棉基础T恤', skuName: 'T恤 黑色 L', spec: '{"颜色":"黑","尺码":"L"}', price: 79.0, originalPrice: 99.0, image: 'https://img.example.com/t1.png', status: 1 }
    ],

    // 库存独立于 SKU（对应 t_stock 表）
    stock: { 1001: 100, 1002: 100, 1003: 50, 1004: 200, 1005: 200 },

    couponTemplates: [
      { id: 5001, couponName: '满100减20券', couponType: 0, thresholdAmount: 100.0, discountAmount: 20.0, discountRate: 0.0, status: 1, startTime: now - day, endTime: now + 30 * day },
      { id: 5002, couponName: '九折券', couponType: 1, thresholdAmount: 0.0, discountAmount: 0.0, discountRate: 0.9, status: 1, startTime: now - day, endTime: now + 30 * day }
    ],
    userCoupons: [],
    cartItems: [],
    orders: [],
    orderItems: [],
    payments: [],
    tokens: {},      // token → { userId, admin }
    idem: {},        // X-Idempotency-Key → orderNo
    seg: 0           // 订单号/支付单号的序号
  }
}
