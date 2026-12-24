import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import os from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

import { tokenFields, callEnvelope, bizHeaders, jwtClaim, bareToken, GLOBAL_HOST, PRODUCT } from "../src/autoglm.mjs";
import { buildAuthHook } from "../src/auth-hook.mjs";

test("tokenFields: JWT exp 优先于 expires_in，并带去偏置", () => {
  const payload = Buffer.from(JSON.stringify({ exp: 2000000000, device_id: "d" })).toString("base64url");
  const at = `x.${payload}.y`;
  const t = tokenFields({ access_token: at, refresh_token: "r" });
  assert.equal(t.access, at);
  assert.equal(t.refresh, "r");
  assert.equal(t.expires, 2000000000 * 1000 - 10 * 60 * 1000);
});

test("tokenFields: 缺 refresh_token 抛错", () => {
  const payload = Buffer.from(JSON.stringify({ exp: 2000000000 })).toString("base64url");
  assert.throws(() => tokenFields({ access_token: `x.${payload}.y` }), /refresh_token/);
});

test("bareToken 剥 Bearer 前缀；jwtClaim 无签名读取", () => {
  assert.equal(bareToken("Bearer abc"), "abc");
  const p = Buffer.from(JSON.stringify({ device_id: "dev-1" })).toString("base64url");
  assert.equal(jwtClaim(`a.${p}.c`, "device_id"), "dev-1");
});

test("bizHeaders: 必带签名头与客户端 UA，且带 token 时加 Authorization", () => {
  const h = bizHeaders("tok");
  assert.equal(h["Authorization"], "Bearer tok");
  assert.equal(h["X-Product"], PRODUCT);
  assert.match(h["X-Auth-Sign"], /^[0-9a-f]{32}$/);
  assert.match(h["User-Agent"], /^AutoClaw\//);
  assert.equal(bizHeaders()["Authorization"], undefined);
});

test("callEnvelope: 非信封响应抛错", async () => {
  const fakeFetch = async () => new Response("<html>oops</html>", { status: 500 });
  await assert.rejects(() => callEnvelope("/x", { fetchImpl: fakeFetch }), /non-envelope/);
});

test("auth hook shape: provider=autoclaw, oauth method, authorize 立即返回 url+callback", async () => {
  // 打桩上游：oauth-url 回一个授权地址；不真正等回调（callback 不被调用）
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (u, init) => {
    const s = String(u);
    if (s.includes("/overseasv1/zai-oauth-url")) {
      return new Response(JSON.stringify({
        code: 0, msg: "ok",
        data: { oauth_url: "https://chat.z.ai/oauth/authorize?state=abc", state: "abc" },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return origFetch(u, init);
  });
  try {
    const hook = buildAuthHook({ options: () => ({}), log: () => {} });
    assert.equal(hook.provider, "autoclaw");
    assert.equal(hook.methods.length, 1);
    const m = hook.methods[0];
    assert.equal(m.type, "oauth");
    assert.deepEqual(m.prompts.map((p) => p.key), ["vendor"]);

    const r = await m.authorize({ vendor: "zai" });
    assert.match(r.url, /^https?:\/\//);
    assert.equal(r.method, "auto");
    assert.equal(typeof r.callback, "function");
    assert.match(r.instructions, /localhost:\d+/);
    // 收尾：不调 callback（会挂 5 分钟超时）；直接让事件循环结束即可。
    // 该会话的端口在测试进程退出后自然关闭——server 已 unref，且 wait 的定时器未启动。
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("createOAuthSession 真回调：本地回调端口收到 code 后换 token", async () => {
  const { createOAuthSession } = await import("../src/oauth-session.mjs");
  const payload = Buffer.from(JSON.stringify({ exp: 2000000000, device_id: "d" })).toString("base64url");
  const fakeAt = `a.${payload}.b`;
  const fakeFetch = async (u, init) => {
    const s = String(u);
    const j = JSON.parse(String(init?.body ?? "{}"));
    if (s.includes("-oauth-url")) {
      return new Response(JSON.stringify({ code: 0, data: { oauth_url: "https://example.test/auth?state=s1" } }), { status: 200 });
    }
    if (s.includes("-oauth-login")) {
      assert.equal(j.code, "CODE-123");
      return new Response(JSON.stringify({
        code: 0, data: { access_token: fakeAt, refresh_token: "rt", user_id: "u1" },
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const session = await createOAuthSession({ vendor: "zai", fetchImpl: fakeFetch });
  assert.equal(typeof session.port, "number");
  // 模拟浏览器授权后跳回本地回调：先发起 wait()，再请求回调
  const waiting = session.wait();
  const r = await fetch(`http://127.0.0.1:${session.port}/auth/callback-zai?code=CODE-123&state=s1`);
  assert.equal(r.status, 200);
  const res = await waiting;
  assert.equal(res.type, "success");
  assert.equal(res.access, fakeAt);
  assert.equal(res.accountId, "zai 账号");
});
