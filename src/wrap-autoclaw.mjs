// 包装 autoclaw 插件的 hooks：只用它的 refresh/loader/usage/checkin/models/config，
// 在 auth.methods 最前面加一条「日常浏览器登录」。
//
// 为什么是包装而不是复刻：
//   · magpie 一个 provider 只认一个 auth 对象（host.js auths() 覆盖式）。
//   · 用户要求「聊天/额度/签到仍由 autoclaw 跑」——那就必须调用 autoclaw 返回的对象。
//   · 它升级（改聊天头、改签到接口、改实现）时，这些钩子自动跟着新版本走，
//     本插件不用改 —— 这就是「不随 autoclaw 更新而失效」的完成态。
//   · 我们唯一「锁定」的是 autoclaw 的模块路径/导出名（一般很稳定）；找不到就诚实报错。
//
// 加载顺序：本插件必须排在 autoclaw 之后（plugins.json 顺序）或设置 prefer["autoclaw"]。

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** autoclaw 插件的可能安装位置（按 magpie 的实际目录约定）。 */
export function autoclawCandidates() {
  const cfg = process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "magpie") : join(process.env.HOME || ".", ".config", "magpie");
  const dirs = [
    process.env.MAGPIE_AUTOCLAW_DIR, // 显式覆盖
    join(cfg, "plugins", "node_modules", "@magpie-community", "opencode-autoclaw-auth"),
    "/config/magpie/plugins/node_modules/@magpie-community/opencode-autoclaw-auth",
    "/config/local/plugins/node_modules/@magpie-community/opencode-autoclaw-auth",
  ].filter(Boolean);
  return [...new Set(dirs)].filter((d) => existsSync(join(d, "package.json")));
}

/** 找一个可用的 autoclaw 安装目录。 */
export function findAutoclawDir() {
  const cs = autoclawCandidates();
  return cs.length ? cs[0] : "";
}

/**
 * 读 autoclaw 的 package.json + 入口（main / exports），返回模块的导出对象。
 * magpie 加载插件用 main 或 exports["."]；先试 main（opencode.mjs），再试 exports["."]
 * 与 index.mjs。
 */
export async function importAutoclaw(dir) {
  if (!dir) throw new Error("找不到 autoclaw 插件目录（可设 MAGPIE_AUTOCLAW_DIR）");
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const tries = [];
  if (typeof pkg.main === "string") tries.push(pkg.main);
  const ex = pkg.exports;
  if (typeof ex === "string") tries.push(ex);
  else if (ex && typeof ex === "object" && typeof ex["."] === "string") tries.push(ex["."]);
  tries.push("index.mjs", "opencode.mjs");
  const errs = [];
  for (const rel of [...new Set(tries)]) {
    const file = join(dir, rel);
    if (!existsSync(file)) continue;
    try {
      const mod = await import(pathToFileURL(file).href);
      // 找到能产出 provider=autoclaw 的插件函数
      for (const v of Object.values(mod)) {
        if (typeof v === "function") return { mod, file, fn: v };
      }
    } catch (e) { errs.push(`${rel}: ${e?.message ?? e}`); }
  }
  throw new Error(`无法导入 autoclaw 插件（${dir}）：${errs.join("; ") || "没有导出函数"}`);
}

/**
 * 调 autoclaw 的插件函数，得到它的 hooks；把它 auth.methods 的前面插一条我们的方式，
 * 其余钩子**原样转发**。
 */
export async function wrapAutoclaw({ input, options = {}, ourMethod, log = () => {}, dir: explicitDir = "" } = {}) {
  const dir = explicitDir || findAutoclawDir();
  const { fn } = await importAutoclaw(dir);
  const base = (await fn(input, options)) ?? {};
  log?.(`已包装 autoclaw 插件（${dir}）：转发 ${Object.keys(base).join(",")}`);

  const baseAuth = base.auth;
  if (!baseAuth) throw new Error("autoclaw 插件没有 auth 钩子，无法包装");
  const baseMethods = Array.isArray(baseAuth.methods) ? baseAuth.methods : [];

  // 只返回 autoclaw 的原始 hooks；methods 的插入由调用方（index.mjs）统一做，
  // 防止「这里插一次、那里又插一次」的重复。
  void ourMethod; void baseMethods;
  return { ...base };
}
