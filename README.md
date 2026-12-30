# magpie-autoglm-browser-login

给 magpie 的 `autoclaw` provider **增加一条「用日常浏览器登录」方式**，其余功能
（聊天 / 额度 / 签到 / 模型表）**原样用 autoclaw 插件自己的**。

## 怎么做到「只多一条登录方式」

magpie 一个 provider 只认一个 auth 对象（`host.js` 的 `auths()` 是覆盖式 Map），
所以不能「两个插件各注册一个 auth」自动合并。做法是**包装 autoclaw 插件的 hooks**：

```
本插件加载 → import autoclaw 的模块 → 调它的插件函数拿到 hooks
          → auth.methods 前面插一条「日常浏览器登录」
          → 其余钩子（refresh / loader / usage / checkin / models / config）原样返回
```

结果：
- `auth.methods` = [我们的浏览器登录, autoclaw 网页登录, autoclaw 粘贴 token]
- `auth.refresh` / `auth.loader` / `auth.usage` / `auth.checkin` / `provider.models` = autoclaw 的
  → **autoclaw 升级（改聊天头、改签到接口、改实现）时，这些自动跟着新版本走**
  → 本插件不用改，变的是什么都不受影响（这就是「不随 autoclaw 更新而失效」）
- 登录页/回调/OAuth 协议全部由本插件自己实现（`src/oauth-session.mjs` + `src/autoglm.mjs`），
  只依赖上游 REST 契约 `/userapi/overseasv1/{zai|google}-oauth-url` / `-oauth-login`。

唯一锁定：autoclaw 的安装路径与导出函数名（`findAutoclawDir()` / `importAutoclaw()`）。
找不到时会退化到「只有登录方式」（聊天不可用）并在日志里说清楚。

## 安装 / 启用要求（重要）

1. **本插件必须排在 autoclaw 之后加载**（`host.js` 的 auths() 后加载者胜出）。
   两种做法任选：
   - `plugins.json` 里本插件的条目在 autoclaw 之后（顺序）
   - 或设置 `prefer["autoclaw"]` 为本插件的 spec（面板「Use for」）
2. **必须用「路径 spec」安装**（plugins.json 里 `spec` 是 `/config/...` 或 `./...` 这种绝对/相对路径）。
   因为 autoclaw 是 `@magpie-community` 社区包，`host.js:2186` 有社区保护：
   `held && communitySpec(held.spec) && !communitySpec(h.spec) && !folderSpec(h.spec) → 跳过`。
   路径 spec 是 `folderSpec`，不受保护。
3. autoclaw 保持**启用**（不要停用它）——本插件包装的是它的 hooks。

## 三种登录方式（methods）

| # | 方法 | 适用 | 原理 |
|---|---|---|---|
| 0 | **AutoClaw 网页登录（面板）** | **云端 / Docker 可用** | 本插件起 127.0.0.1:18741 面板，由 magpie 的 `magpie.page.service` 代理到 `/_magpie/plugin/<id>/_magpie/service/`。浏览器访问的是 magpie 的 Web 地址（不是 127.0.0.1）。面板里：滑块 → 拿授权链接 → 新标签页打开 → 授权后**粘贴回调地址** → 面板换 token → 给一次性完成码 → 粘到 magpie 登录框。方案来自社区 PR #1066（未合并），这里搬进本插件。 |
| 1 | 用日常浏览器登录 | 本机 magpie（桌面版） | 起 OAuth 回调端口 + 用日常 Chromium profile 打开授权页，登录态复用 |
| 2-3 | autoclaw 自带（网页登录 / 粘贴 accessToken） | 原样 | 包装转发 |

面板方式的边界：**回调地址仍是 `http://localhost:18432/auth/callback-<vendor>`**，所以本地
浏览器打开授权页后会跳到打不开的 localhost——**这正是设计**：把地址栏里那条 localhost
URL 复制下来粘回面板即可完成（面板不监听该端口）。

`magpie.page` 声明在 package.json（`service: { port: 18741, option: loginPort }`），
`/api/plugin-pages` 里应能看到 `AutoClaw 登录` 页。

## ⚠ 云端「Failed to fetch」根因与修法（2026-12-30）

面板在 magpie 里是**沙箱 iframe**（宿主给页面发的 CSP 是 `sandbox allow-scripts`，**没有
`allow-same-origin`**），所以页面 origin 恒为 `"null"`，它对 `_magpie/service/api/*` 的每次
`fetch` 都是跨源请求。

云端平台的边缘（魔搭 EAS）会**抢答所有 OPTIONS 预检**，且应答头固定为：

```
Access-Control-Allow-Headers: Origin,Content-Length,Content-Type,X-Studio-Token
Access-Control-Allow-Origin: *
```

→ 原实现发 `Content-Type: application/json` + `X-Autoclaw-Panel`，两者都会触发预检，
预检要求的 `x-autoclaw-panel` 不在白名单 ⇒ 浏览器拒绝实际请求 ⇒ 页面只拿到
**`Failed to fetch`**（按钮点了没反应／一直转）。

修法：面板请求降级成 **CORS 简单请求**（不触发预检）：

- `Content-Type: text/plain;charset=UTF-8`（简单请求允许的三种之一）
- 去掉 `X-Autoclaw-Panel` 自定义头，CSRF 令牌改放 body 的 `p` 字段
- 服务端 `bodyOf()` 同时接受 `application/json` 与 `text/plain`；令牌认 `body.p` 或旧头两处，
  校验后立刻 `delete data.p`，不会混进发往上游的字段

判据（可直接复现）：对面板发
`OPTIONS /_magpie/service/api/start` 带 `Access-Control-Request-Headers: x-autoclaw-panel`
→ 边缘回 204 但 `allow-headers` 里没有它；改成只带 `content-type` → 预检不会被浏览器否决。

## 安装

```bash
# 把本目录放到 magpie 的插件目录，再在 plugins.json 里加一条（路径 spec）
cp -r autoglm-browser-login /config/magpie/plugins/node_modules/autoglm-browser-login
# plugins.json: { "spec": "/config/magpie/plugins/node_modules/autoglm-browser-login" }
```
（或在面板「插件」页填路径。）

## 测试

```bash
node --test tests/*.test.mjs
```
- `tests/offline.test.mjs`：协议函数（tokenFields/bareToken/jwtClaim/bizHeaders）、
  auth 钩子形状、本地回调 → 换 token 流程
- `tests/wrap.test.mjs`：包装真实 autoclaw 插件（用 `MAGPIE_AUTOCLAW_DIR` 指定）
