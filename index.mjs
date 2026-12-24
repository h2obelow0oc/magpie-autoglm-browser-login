// magpie 插件入口：给 autoclaw 的 auth 加一条「用日常浏览器登录」方式，
// 其余（聊天 loader / 额度 usage / 签到 checkin / 模型表 models）**原样用 autoclaw 插件的**。
//
// 形态（与用户确认）：autoclaw 插件保持启用；本插件启用时包装它的 hooks：
//   · 调 autoclaw 的插件函数拿到 hooks
//   · 在 auth.methods 最前面插一条我们的 OAuth（用日常浏览器打开授权页）
//   · 别的钩子（config/auth.refresh/auth.loader/auth.usage/auth.checkin/provider.models）原样转发
//
// 这样 autoclaw 升级时，聊天/额度/签到跟着它走，本插件只多一个登录方式——「不随
// autoclaw 更新而失效」。唯一依赖：autoclaw 的安装路径与导出函数名（找不到会明确报错）。
//
// ⚠ 加载顺序：本插件必须排在 autoclaw 之后（plugins.json）或把 prefer["autoclaw"] 设为本
// 插件的 spec，否则 host.js 的 auths() 会让 autoclaw 的 auth 覆盖我们。且因为 autoclaw
// 是 @magpie-community 社区包，非社区插件会被社区保护跳过——所以本插件要以**路径 spec**
// 安装（folderSpec，不受保护）。

import { buildAuthHook } from "./src/auth-hook.mjs";
import { createLoginMethod, LOGIN_PORT } from "./src/login-panel.mjs";
import { wrapAutoclaw, findAutoclawDir } from "./src/wrap-autoclaw.mjs";
import { createOAuthSession } from "./src/oauth-session.mjs";
import { findBrowser, findUserDataDir, launchBrowser, closeBrowser, listCdpTargets } from "./src/browser.mjs";
import { openCdp } from "./src/cdp.mjs";

const LOG = (msg) => { try { console.error(`[autoglm-browser-login] ${msg}`); } catch { /* ignore */ } };

export const AutoglmBrowserLoginPlugin = async (input, options = {}) => {
  const opt = {
    listenHost: options.listenHost || process.env.MAGPIE_AUTOGLM_LISTEN_HOST || "127.0.0.1",
    autoclawDir: options.autoclawDir || process.env.MAGPIE_AUTOCLAW_DIR || findAutoclawDir(),
  };

  // 我们自己的那条登录方式（OAuth：起本地回调端口 + 动态浏览器打开授权页）——本机 magpie 用
  const ourAuth = buildAuthHook({ options: () => opt, log: LOG });
  const ourMethod = ourAuth.methods[0];

  // 面板登录（magpie.page.service 代理，云端/Docker 可用）：PR #1066 的方案搬进本插件
  const panelPort = Number(options.loginPort ?? process.env.MAGPIE_AUTOGLM_LOGIN_PORT ?? LOGIN_PORT);
  const panel = createLoginMethod({ port: Number.isInteger(panelPort) && panelPort > 0 && panelPort <= 65535 ? panelPort : LOGIN_PORT });
  if (input?.magpie) await panel.warm();

  let base;
  try {
    // wrapAutoclaw 返回 autoclaw 的 hooks；我们把 auth.methods 插一条
    const wrapped = await wrapAutoclaw({ input, options, ourMethod, log: LOG, dir: opt.autoclawDir });
    base = wrapped;
  } catch (e) {
    // 找不到/导入不了 autoclaw 时：退化到「只有登录方式」的独立形态（会让聊天不可用，但至少登录能走）
    LOG(`包装 autoclaw 失败（${e?.message ?? e}）——退化为只提供登录方式`);
    return { auth: { ...ourAuth, methods: [panel.method, ourMethod] } };
  }

  // 覆盖 auth：沿用 autoclaw 的 auth 对象（refresh/loader/usage/checkin 都是它的），
  // 只把 methods 换成 [面板登录, 日常浏览器登录, ...autoclaw 的]。
  const autoclawAuth = base.auth ?? {};
  const methods = [panel.method, ourMethod, ...(Array.isArray(autoclawAuth.methods) ? autoclawAuth.methods : [])];
  return { ...base, auth: { ...autoclawAuth, methods } };
};

/** 用日常浏览器 profile 打开一个授权页 URL，等它跳到 localhost 回调（通用工具）。 */
async function openUrlInDailyBrowser(url, { browserPath = "", userDataDir = "", profile = "Default", headless = false, port = 0 } = {}) {
  const exe = browserPath || findBrowser();
  if (!exe) throw new Error("未找到 Chromium/Chrome 可执行文件（可在选项里填 browserPath）");
  const found = findUserDataDir({ configured: userDataDir, profile });
  if (!found) throw new Error("未找到浏览器用户数据目录（可在选项里填 userDataDir）");

  const { child, port: cdpPort } = await launchBrowser({ browserPath: exe, userDataDir: found.root, profile: found.profile || profile, headless, port });
  let resolveFinal, rejectFinal;
  const finalUrl = new Promise((res, rej) => { resolveFinal = res; rejectFinal = rej; });
  let cdp = null;
  try {
    const targets = await listCdpTargets(cdpPort);
    const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!page) throw new Error("浏览器没有可用的页面目标");
    cdp = openCdp(page.webSocketDebuggerUrl, (u) => {
      if (/^https?:\/\/(127\.0\.0\.1|localhost):\d+\/auth\/callback-/.test(u)) resolveFinal(u);
    });
    await cdp.enable();
    await cdp.send("Page.navigate", { url });
  } catch (e) {
    try { cdp?.close(); } catch { /* ignore */ }
    closeBrowser(child);
    throw e;
  }
  return {
    port: cdpPort,
    finalUrl,
    close() {
      try { cdp?.close(); } catch { /* ignore */ }
      closeBrowser(child);
      rejectFinal(new Error("窗口已关闭"));
    },
  };
}

function probe() {
  return { browser: findBrowser(), userData: findUserDataDir({}), autoclawDir: findAutoclawDir() };
}

export const _internal = {
  createOAuthSession, openUrlInDailyBrowser, probe, buildAuthHook, wrapAutoclaw, createLoginMethod,
};
