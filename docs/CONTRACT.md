# 小程序 ↔ mall-trade 接口契约

本文件描述 `mini-shop-demo` 在 `API_MODE='remote'` 时**实际消费**的接口与字段。
用途：把小程序与后端（或存根网关）逐字段对照，避免「存根能过、真后端过不了」的偏差。

- 后端入口：`mall-web`（默认 `http://127.0.0.1:8080`，无 context-path）
- 存根网关：`server/gateway.js`（同端口同路径，切真后端只改 `utils/config.js` 的 host）
- 客户端实现：`utils/request.js`（唯一网络出口）、`utils/api/*.js`、`utils/api/adapters.js`（字段映射）

## 0. 通用约定

| 约定 | 说明 |
|---|---|
| 响应信封 | 恒为 `{ code, msg, data }`；`code=200` 成功，其余为业务错误 |
| HTTP 状态码 | **恒为 200**，错误也走 `code`（客户端必须判 `code`，不能判 http status） |
| 未登录 | `code=401`，msg「未登录或登录已过期」 |
| 鉴权头 | `Authorization: Bearer <token>`（不透明 token，Redis 存 `login:token:{token}`，TTL 2h 滑动续期） |
| 免登录路径 | `/user/login`、`/user/register`、`/user/wx-login`、`/product/`、`/seckill/activities`、`/pay/mock-callback/`、`/admin/` |
| 分页 | `PageDTO{ total, pages, list }` |
| 长整数 | 后端未配 `ToStringSerializer`，19 位雪花 id 以**裸 JSON 数字**下发；客户端用 `utils/api/json.js` 无损解析（`dataType:'text'` + 长整数加引号后再 parse） |
| 时间 | `LocalDateTime` 序列化为 `2026-10-26T12:00:00`；客户端 `adapters.parseLocalDateTime` 兼容 ISO / 数组 / 本地格式 |
| `spec` | 全项目统一是 **JSON 字符串**（如 `{"颜色":"曜石黑","存储":"128G"}`），客户端转成 `'曜石黑|128G'` 的 skuKey |

## 1. 登录

### POST /user/wx-login（本期为后端新增接口）
```json
// 请求
{ "code": "<wx.login 的一次性 code>", "deviceId": "dev_xxx" }
// 响应 data：LoginResultDTO
{ "token": "...", "userId": 1900000000000100001, "username": "wx_mock_xxx", "nickname": "微信用户adcf", "role": "USER" }
```
- `deviceId` 由客户端生成一次后**永久持久化**（storage key `apiDeviceId`）。未配 `wx.appid/secret` 时后端按 `'mock_' + sha1(deviceId)` 派生 openid；若改用单次性的 `code` 派生，**每次静默重登都会新建一个空账户**（购物车/订单看起来会「丢」）。
- 后端未配凭据且未开 `WX_MOCK_OPENID=true` → `code=500`「微信登录未配置…」。
- 白名单必须显式包含 `/user/wx-login`（`/user/login` 的前缀匹配接不住它）。

客户端：`utils/api/auth.js`（`login/ensureLogin/relogin/restore/logout`）。登录后把 `userId` 回写本地 `userInfo`，供分销/拼团/评价等模块使用（否则各模块拿不到同一身份）。

### 其它（沿用后端既有接口，客户端仅在排障时用）
`POST /user/login {username,password}`、`POST /user/register`、`GET /user/info`、`PUT /user`。

## 2. 商品

| 接口 | 请求 | 客户端消费的字段 |
|---|---|---|
| `GET /product/categories` | — | `id, name` → 映射成本地分类 `{id:'digital'…, name, icon}`（`adapters.toLocalCategory`） |
| `GET /product/page` | `page,size,categoryId?,keyword?` | `list[].{id,spuId,spuName,skuName,spec,price,originalPrice,image,stock}`；**返回扁平 SKU** |
| `GET /product/spu/{spuId}` | — | `id,categoryId,categoryName,spuName,mainImage,detail,brand,skus[]` |
| `GET /product/sku/{skuId}` | — | 同上单条 |

**客户端怎么用**：`utils/api/catalog.js` 把扁平 SKU 按 `spuId` 聚合成 SPU 粒度商品（同 SPU 多规格合成一张卡片），并建 `skuId → 商品` 索引。合成规则见 `adapters.buildGoodsFromSkuDtos`：

- `id = hash53(spuId)`（**绝不用 19 位雪花 id 当本地 id**）；`spuId` 以字符串保留
- `category` 取自 **SPU**（`SkuDTO` 不带 categoryId）
- `price = min(sku.price)`；`originalPrice` 取该 SKU 的 originalPrice；`stock = Σ sku.stock`
- `sales = 0`（后端无此字段）、`tags = []`、`emoji` 由 id 稳定分配
- `galleryImages/detailImages/detail` **合成为数组**（后端只有 `mainImage` 与一段 `detail` 文本）。
  必须合成：`pages/detail/detail.wxml` 对 `goods.detail` 做 `wx:for`（给字符串会**逐字符渲染**），`utils/review.js:98` 取 `galleryImages[2]`（undefined 会在 `onLaunch` 抛错）
- 图片：`img.example.com` 是占位域名，`adapters.usableImage` 会过滤成空串让卡片回落 emoji；轮播与详情大图用 picsum 种子图

## 3. 购物车（服务端）

| 接口 | 请求 |
|---|---|
| `GET /cart` | — → `[{id,userId,skuId,skuName,image,price,spec,quantity,checked}]` |
| `POST /cart/add` | **query** `skuId,quantity`（加购是**累加**语义） |
| `PUT /cart/{skuId}/quantity` | query `quantity` |
| `DELETE /cart/{skuId}`、`DELETE /cart` | — |

客户端（`utils/cart.js`）：`cache.prefetch()` 时 `hydrate()` 把服务端购物车拉进本地 storage，之后 `getCart()` 仍是**同步读**；写操作是**乐观本地 + 300ms 防抖后台同步**，同步完重新 `GET /cart` 覆盖本地（避免超时重试导致数量翻倍）。所有导出函数签名不变，页面无需改。

## 4. 订单

### POST /order/create
```
必须带 header X-Idempotency-Key（缺失 → code=400「缺少幂等键」；重复使用 → code=500「请勿重复提交」）
{ "addressId": "1900000000000100002", "items": [{ "skuId": "1001", "quantity": 2 }], "userCouponId": "1900000000000100004" }
```
- `skuId/addressId/userCouponId` 都以**字符串**回传（雪花 id 用 JSON 数字会丢精度；Jackson 能把字符串强转 Long）
- `skuId` 若只有商品+规格（立即购买链路），`utils/api/order.js` 会按目录反查补齐
- 响应 data 是 OrderDTO，**带 `paymentNo`**；同时清掉购物车里对应的 sku

### GET /order/my · GET /order/{orderNo}
- `status` 用**后端 0 基**状态码；「已取消」对应 4 与 5 两个码，客户端 tab=已取消时并发两次再合并
- 客户端固定 `size=100` 拉全量，再按 tab/关键词做**客户端过滤**（后端无关键词过滤）
- **`paymentNo` 在列表/详情里是 `null`**（`OrderService.toDTO` 不设该字段，且后端未配 `@JsonInclude(NON_NULL)`）→ 客户端靠 `upsertOrder` 的合并保护留存本地值；跨会话支付时用 `GET /pay/{orderNo}` 回查

### POST /order/{orderNo}/cancel · /confirm
取消会释放库存与优惠券；确认收货把 2→3。

### 状态码映射（`adapters.BE2FE` / `FE2BE`）
```
后端：0待支付 1已支付 2已发货 3已完成 4已关闭(超时) 5已取消 6退款中 7已退款
小程序：1待付款 2待发货 3待收货 4已完成 5已取消 6售后中 7已退款
BE2FE = {0:1,1:2,2:3,3:4,4:5,5:5,6:6,7:7}   FE2BE = {1:[0],2:[1],3:[2],4:[3],5:[4,5],6:[6],7:[7]}
```
**超时关单由后端负责**（RocketMQ 延迟消息 + 定时任务置为 `CLOSED(4)`），客户端**不得**再跑本地关单（`orderApi.expireLocal()` 在 remote 模式恒返回 0）。倒计时归零时只重新拉一次状态。

## 5. 优惠券

| 接口 | 说明 |
|---|---|
| `GET /coupon/my` | 我的券 |
| `GET /coupon/my-usable?amount=` | 指定金额下可用（`amount` 为空返回全部未使用券） |
| `POST /coupon/claim/{couponId}` | 领取；重复领取 `code=500` |

- **后端没有「可领券模板列表」接口** → 领券中心在 remote 模式用硬编码的种子券（5001/5002，见 `utils/coupon.js` 的 `REMOTE_TEMPLATES`）。真实项目应让后端补 `GET /coupon/templates`。
- 折扣券（`couponType=1`）本地模型装不下「折扣率」，`utils/coupon.js` 在结算时按金额换算抵扣额（可能有分位差异，最终以服务端 `payAmount` 为准）。
- remote 模式下 `useCoupon/restoreCoupon` 是**空操作**：券的锁定与核销由后端下单事务负责，前端再动本地缓存只会让状态打架。

## 6. 支付

`POST /pay/mock-callback/{paymentNo}`（白名单，无需登录）→ 支付单置成功，订单状态由**后端异步**推进。
`GET /pay/{orderNo}` → 回查支付单号。

客户端流程（`utils/api/order.js`）：确认弹层 → 回调 → **轮询** `GET /order/{orderNo}`（5 × 400ms，等状态离开「待支付」）。
后端状态由 RocketMQ 事件驱动，回调返回时订单**还没变**，所以轮询是必需的。真实环境该接口是公开的（知道 paymentNo 就能置为已支付）——Demo 限定，见 README 风险说明。

## 7. 地址

| 接口 | 说明 |
|---|---|
| `GET /user/address` | 列表（按 isDefault 降序） |
| `POST /user/address` | 返回 `Result<Long>`（**data 本身就是 id**，不是 `{id:...}`） |
| `PUT /user/address` | **全字段覆盖**：只想改默认也要把省市区详情一起传回；且**不会**取消其它地址的默认标记 |
| `DELETE /user/address/{id}` | 后端**不校验归属**（任何登录用户可按 id 删任意地址，属已知安全问题） |

因此客户端 `address.setDefault` 在 remote 模式做**两步**：目标置 `isDefault=1`，其余逐个置 0。
另外「第一条地址自动设默认」是客户端行为（后端只在新增时传 `isDefault=1` 才清其它默认）。

## 8. 本期未接（remote 模式仍走本地 mock）
秒杀/闪购（`GET /seckill/*` 未接，`mock.getFlashSale()` 返回空 → 首页该区块自动隐藏）、积分与会员折扣（计入金额会被强制为 0，见结算页提示）、评价、售后/退款、物流、拼团、分销、直播、AR、门店、商品对比。
