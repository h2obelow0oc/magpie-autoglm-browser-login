// AutoClaw (autoglm / z.ai) 国际版协议常量与信封调用（与 autoclaw 插件等价的最小实现）
import { createHash, randomBytes } from "node:crypto";

export const APP_ID = "100003";
export const APP_KEY = "38d2391985e2369a5fb8227d8e6cd5e5";
export const PRODUCT = "autoclaw";
export const CLIENT_VERSION = "1.18.1";
export const CHANNEL = "AutoClaw4";
export const GLOBAL_HOST = "https://autoglm-api.autoglm.ai";
export const PLATFORM = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
export const USER_AGENT = `AutoClaw/${CLIENT_VERSION} (${PLATFORM}-${process.arch})`;
export const OAUTH_EXPIRY_SKEW_MS = 10 * 60 * 1000;
export const FALLBACK_EXPIRES_IN_S = 5 * 3600;
export const FIXED_PORTS = [18432, 19654, 19723, 53699];

export const randomHex = (n) => randomBytes(n).toString("hex");
export const md5Hex = (s) => createHash("md5").update(s).digest("hex");
export const newDeviceId = () => randomHex(32);
export const nonEmptyString = (v) => (typeof v === "string" && v.length > 0 ? v : undefined);
export function bareToken(v) {
  let t = String(v ?? "").trim();
  while (t.toLowerCase().startsWith("bearer ")) t = t.slice(7).trim();
  return t;
}
export function jwtClaim(token, key) {
  const part = bareToken(token).split(".")[1];
  if (!part) return undefined;
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"))[key];
  } catch { return undefined; }
}
export function jwtExpiresAtMs(token) {
  const exp = jwtClaim(token, "exp");
  return typeof exp === "number" && Number.isFinite(exp) && exp > 0 ? exp * 1000 : undefined;
}
export function bizHeaders(accessToken) {
  const ts = String(Math.floor(Date.now() / 1000));
  const h = {
    "Content-Type": "application/json",
    "Accept": "*/*",
    "User-Agent": USER_AGENT,
    "X-Version": CLIENT_VERSION,
    "X-Tm": PLATFORM,
    "X-Product": PRODUCT,
    "X-Auth-Appid": APP_ID,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
    "X-Trace-Id": randomHex(16),
    "X-Lang": "zh-CN",
    "X-Channel": CHANNEL,
    "Origin": "http://localhost:18432",
    "Referer": "http://localhost:18432/",
  };
  if (accessToken) h["Authorization"] = `Bearer ${accessToken}`;
  return h;
}

export async function callEnvelope(path, { method = "GET", body, base = GLOBAL_HOST, fetchImpl = fetch } = {}) {
  let response, text;
  try {
    response = await fetchImpl(`${base}${path}`, {
      method,
      headers: bizHeaders(),
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    text = await response.text();
  } catch (cause) {
    throw Object.assign(new Error(`AutoClaw request failed: ${cause?.message ?? cause}`), { cause });
  }
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = undefined; }
  if (!parsed || (parsed.code === undefined && response.status >= 400)) {
    throw new Error(`AutoClaw ${path.split("?")[0]} non-envelope response (HTTP ${response.status}): ${text.slice(0, 200)}`);
  }
  return { status: response.status, code: parsed.code, msg: parsed.msg ?? parsed.message, data: parsed.data };
}

export function tokenFields(data) {
  const access = bareToken(nonEmptyString(data.access_token));
  if (!access) throw new Error("token response contained no access_token");
  const refresh = bareToken(nonEmptyString(data.refresh_token));
  if (!refresh) throw new Error("token response contained no refresh_token");
  const jwtExpires = jwtExpiresAtMs(access);
  const expiresInS = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : undefined;
  const expires = jwtExpires !== undefined
    ? jwtExpires - OAUTH_EXPIRY_SKEW_MS
    : Date.now() + (expiresInS ?? FALLBACK_EXPIRES_IN_S) * 1000 - OAUTH_EXPIRY_SKEW_MS;
  return { access, refresh, expires };
}

export async function fetchUserProfile(accessToken, base = GLOBAL_HOST, deviceId = "") {
  try {
    const res = await fetch(`${base}/userapi/v1/user-profile`, {
      method: "POST",
      headers: bizHeaders(accessToken),
      body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const env = await res.json().catch(() => null);
    if (env?.code !== 0 || !env?.data || typeof env.data !== "object") return null;
    const d = env.data;
    const p = { userId: nonEmptyString(d.user_id), name: nonEmptyString(d.user_name), phone: nonEmptyString(d.user_phone) };
    return p.userId || p.name || p.phone ? p : null;
  } catch { return null; }
}

export function accountDisplayName(profile, fallback) {
  if (!profile) return fallback;
  return profile.name ?? profile.phone ?? profile.userId ?? fallback;
}
