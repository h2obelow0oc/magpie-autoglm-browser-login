// magpie auth 钩子：给 provider "autoclaw" 增加一条登录方式（与 autoclaw 插件并存，
// 登录成功后账号进同一个 plugin-auth.json，自动驾驶到 autoclaw 的 provider）。
import { createOAuthSession } from "./oauth-session.mjs";

/** 每条登录方式共享一个 options 读取器（magpie 的 plugin options 或环境变量）。 */
function vendorOf(inputs = {}) {
  return inputs.vendor === "google" ? "google" : "zai";
}

export function buildAuthHook({ options = () => ({}), log = () => {} } = {}) {
  const methods = [
    {
      type: "oauth",
      label: "用日常浏览器登录（复用 z.ai / Google 登录态）",
      async authorize(inputs, ctx) {
        const vendor = vendorOf(inputs);
        const opt = options();
        const session = await createOAuthSession({ vendor, listenHost: opt.listenHost || "127.0.0.1" });
        log?.(`autoclaw 登录页已就绪: ${session.url} (vendor=${vendor})`);
        return {
          url: session.url,
          instructions: `已在 localhost:${session.port} 等回调。请用你日常的浏览器（已登录 z.ai / Google）打开：${session.url}`,
          method: "auto",
          opened: false,
          async callback() {
            try {
              return await session.wait(ctx?.signal);
            } catch (e) {
              log?.(`autoclaw 登录失败: ${e?.message ?? e}`);
              return { type: "failed", error: e?.message ?? String(e) };
            }
          },
        };
      },
      prompts: [
        {
          type: "select", key: "vendor", message: "账号类型",
          options: [
            { label: "z.ai 账号", value: "zai" },
            { label: "Google 账号", value: "google" },
          ],
        },
      ],
    },
  ];
  return { provider: "autoclaw", methods };
}
