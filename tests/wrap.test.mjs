import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { AutoglmBrowserLoginPlugin, _internal } from "../index.mjs";

const AUTOCLAW = process.env.MAGPIE_AUTOCLAW_DIR ||
  "/tmp/epb/plugins/node_modules/@magpie-community/opencode-autoclaw-auth";

test("wrap autoclaw: 方法前插一条，其余 hooks 原样转发", { skip: !existsSync(AUTOCLAW) }, async () => {
  process.env.MAGPIE_AUTOCLAW_DIR = AUTOCLAW;
  const hooks = await AutoglmBrowserLoginPlugin({ client: { auth: { set: async () => ({ data: true }) } } }, {});
  assert.equal(hooks.auth.provider, "autoclaw");
  const labels = hooks.auth.methods.map((m) => m.label);
  assert.match(labels[0], /面板/);
  assert.equal(labels[1], "用日常浏览器登录（复用 z.ai / Google 登录态）");
  assert.ok(labels.length >= 3, `期望 ≥3 条登录方式，实际 ${labels.length}`);
  // autoclaw 自己的 refresh/loader/usage/checkin 必须还在
  for (const k of ["refresh", "loader", "usage", "checkin"]) {
    assert.equal(typeof hooks.auth[k], "function", `${k} 应该转发自 autoclaw`);
  }
  assert.equal(typeof hooks.provider.models, "function");
  assert.equal(typeof hooks.config, "function");
});

test("无 autoclaw 时退化为仅登录方式", async () => {
  process.env.MAGPIE_AUTOCLAW_DIR = "/nonexistent/autoclaw";
  const hooks = await AutoglmBrowserLoginPlugin({ client: { auth: { set: async () => ({ data: true }) } } }, {});
  assert.equal(hooks.auth.provider, "autoclaw");
  assert.equal(hooks.auth.methods.length, 2); // 面板登录 + 日常浏览器登录
  assert.match(hooks.auth.methods[0].label, /面板/);
});
