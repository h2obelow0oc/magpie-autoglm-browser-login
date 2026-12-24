// AutoClaw 网页 OAuth 本地会话：起白名单端口、等回调、code 换 token。
// 登录页不由本模块打开——由调用方（magpie 的 openSignIn 或用户手动）打开，
// 这正是「复用日常浏览器登录态」的接入点。
import * as http from "node:http";
import { randomUUID } from "node:crypto";
import {
  GLOBAL_HOST, PRODUCT, FIXED_PORTS, callEnvelope, newDeviceId,
  tokenFields, fetchUserProfile, accountDisplayName,
} from "./autoglm.mjs";

async function pickPort(host) {
  const probe = http.createServer();
  for (const p of FIXED_PORTS) {
    const ok = await new Promise((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(p, host, () => probe.close(() => resolve(true)));
    });
    if (ok) return p;
  }
  throw new Error(`本地端口 ${FIXED_PORTS.join("/")} 均被占用（官方回调白名单端口）。请关闭占用进程后重试。`);
}

const PAGE = (ok, text) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AutoClaw 登录</title>
<style>html,body{margin:0;height:100%;background:#f5f6fa;font:15px system-ui,"PingFang SC",sans-serif}
.w{height:100%;display:flex;align-items:center;justify-content:center}
.c{background:#fff;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.08);padding:32px 44px;text-align:center;max-width:420px}
h1{font-size:19px;margin:0 0 8px;color:${ok ? "#1a9c5b" : "#d43c3c"}}p{color:#666;font-size:14px;margin:0}</style></head>
<body><div class="w"><div class="c"><h1>${ok ? "✓ 授权成功" : "✗ 授权失败"}</h1><p>${text}</p></div></div></body></html>`;

export async function createOAuthSession({ vendor = "zai", base = GLOBAL_HOST, listenHost = "127.0.0.1", fetchImpl = fetch } = {}) {
  if (!["zai", "google"].includes(vendor)) throw new Error(`不支持的 vendor: ${vendor}`);
  const deviceId = newDeviceId();
  const port = await pickPort(listenHost);
  const redirectUri = `http://localhost:${port}/auth/callback-${vendor}`;
  const sessionId = randomUUID();

  let resolveCode, rejectCode;
  const codePromise = new Promise((res, rej) => { resolveCode = res; rejectCode = rej; });
  let settled = false;
  const finish = (c) => { if (!settled) { settled = true; resolveCode(c); } };
  const fail = (e) => { if (!settled) { settled = true; rejectCode(e); } };

  const server = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url, `http://127.0.0.1:${port}`); } catch { res.writeHead(400); res.end(); return; }
    if (u.pathname === `/auth/callback-${vendor}`) {
      const code = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      if (code) {
        finish(code);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(PAGE(true, "正在返回 magpie 完成登录，本页可以关闭。"));
      } else {
        fail(new Error(`授权回调缺少 code${err ? `（${err}）` : ""}`));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(PAGE(false, "回调缺少 code，请重新登录。"));
      }
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, listenHost, () => resolve());
  });
  // 会话服务器不单独拖住宿主进程（宿主不调 callback 时靠定时器兜底收尾）
  server.unref?.();

  let r;
  try {
    r = await callEnvelope(`/userapi/overseasv1/${vendor}-oauth-url`, {
      method: "POST",
      body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId, navigate_uri: redirectUri }),
      base, fetchImpl,
    });
  } catch (e) {
    try { server.close(); } catch { /* ignore */ }
    throw e;
  }
  if (r.code !== 0 || !r.data) {
    try { server.close(); } catch { /* ignore */ }
    throw new Error(`获取授权页失败: ${r.msg ?? `code ${r.code}`}`);
  }
  const authorizeUrl = String(r.data.oauth_url ?? r.data.url ?? r.data.login_url ?? r.data.auth_url ?? r.data.verify_url ?? "");
  if (!authorizeUrl) {
    try { server.close(); } catch { /* ignore */ }
    throw new Error("上游未返回授权页地址");
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try { server.close(); } catch { /* ignore */ }
    try { server.closeAllConnections?.(); } catch { /* ignore */ }
  };

  return {
    url: authorizeUrl,
    vendor,
    deviceId,
    redirectUri,
    sessionId,
    port,

    async wait(signal) {
      if (signal?.aborted) { close(); throw new Error("登录已取消"); }
      const onAbort = () => { fail(new Error("登录已取消")); close(); };
      signal?.addEventListener("abort", onAbort, { once: true });
      let timer;
      try {
        const code = await Promise.race([
          codePromise,
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("等待浏览器授权超时（5 分钟）")), 5 * 60 * 1000); }),
        ]);
        const res = await callEnvelope(`/userapi/overseasv1/${vendor}-oauth-login`, {
          method: "POST",
          body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId, code, state: "", navigate_uri: redirectUri }),
          base, fetchImpl,
        });
        if (res.code !== 0 || !res.data?.access_token) {
          throw new Error(`登录失败: ${res.msg ?? `code ${res.code}`}`);
        }
        const t = tokenFields(res.data);
        const profile = await fetchUserProfile(t.access, GLOBAL_HOST, deviceId);
        const displayName = accountDisplayName(profile, `${vendor} 账号`);
        return { type: "success", ...t, accountId: displayName, email: displayName, uid: res.data.user_id || undefined };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        close();
      }
    },

    cancel() { fail(new Error("登录已取消")); close(); },
  };
}
