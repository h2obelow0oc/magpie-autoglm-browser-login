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

## 云端（容器）magpie 的已知边界

插件起 OAuth 回调在 `http://localhost:<白名单端口>/auth/callback-<vendor>`（本地 127.0.0.1）。
用户浏览器在另一台机器时 `localhost` 指向用户自己的电脑，回调到不了容器——这就是
「云端 magpie 打开 127.0.0.1 报错」的真因。这个边界本插件不解决（是 OAuth
redirect_uri 白名单把回调写死 localhost 导致的）。云端要能用，需要用户浏览器能访问到
容器的该端口（端口转发/隧道到容器），否则云端仍应走 autoclaw 原本的「粘贴 accessToken」方式。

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
