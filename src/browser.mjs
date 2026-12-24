// 探测日常 Chromium/Chrome 的 profile 根目录，并用该 profile 启动带 CDP 的实例。
// 不读 cookie 文件：登录态留在浏览器自己的存储里，由浏览器自己带上去。
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";

export function browserCandidates(platform = process.platform, env = process.env) {
  const out = [];
  const add = (p) => { if (p && !out.includes(p)) out.push(p); };
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || "";
    const pf = env.PROGRAMFILES || "C:\\Program Files";
    const pf86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    for (const base of [pf, pf86, local]) {
      add(join(base, "Google", "Chrome", "Application", "chrome.exe"));
      add(join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
      add(join(base, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"));
    }
    add(join(pf, "Chromium", "Application", "chrome.exe"));
  } else if (platform === "darwin") {
    add("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    add("/Applications/Chromium.app/Contents/MacOS/Chromium");
    add("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
    add("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser");
    add(join(homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
  } else {
    for (const p of [
      "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium",
      "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/lib/chromium/chromium",
      "/opt/google/chrome/chrome", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser",
    ]) add(p);
  }
  return out;
}

export function findBrowser(platform = process.platform, env = process.env) {
  for (const p of browserCandidates(platform, env)) {
    try { if (existsSync(p) && statSync(p).isFile()) return p; } catch { /* ignore */ }
  }
  return "";
}

export function userDataRoots(platform = process.platform, env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local");
    return [
      join(local, "Google", "Chrome", "User Data"),
      join(local, "Chromium", "User Data"),
      join(local, "Microsoft", "Edge", "User Data"),
      join(local, "BraveSoftware", "Brave-Browser", "User Data"),
    ];
  }
  if (platform === "darwin") {
    return [
      join(home, "Library", "Application Support", "Google", "Chrome"),
      join(home, "Library", "Application Support", "Chromium"),
      join(home, "Library", "Application Support", "Microsoft Edge"),
      join(home, "Library", "Application Support", "BraveSoftware", "Brave-Browser"),
    ];
  }
  return [
    join(home, ".config", "google-chrome"), join(home, ".config", "chromium"),
    join(home, ".config", "microsoft-edge"), join(home, ".config", "BraveSoftware", "Brave-Browser"),
  ];
}

export function findUserDataDir({ configured = "", profile = "Default", platform = process.platform, env = process.env } = {}) {
  if (configured) {
    if (!existsSync(configured)) return null;
    const p = join(configured, profile);
    return { root: configured, profile, profileDir: existsSync(p) ? p : configured };
  }
  for (const root of userDataRoots(platform, env)) {
    try {
      if (!existsSync(root)) continue;
      const entries = readdirSync(root).filter((n) => /^(Default|Profile \d+)$/.test(n));
      if (!entries.length) continue;
      const want = entries.includes(profile) ? profile : entries[0];
      return { root, profile: want, profileDir: join(root, want) };
    } catch { /* ignore */ }
  }
  return null;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

export async function waitForCdp(port, { timeoutMs = 15000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const info = await res.json();
        if (info?.webSocketDebuggerUrl) return info;
      }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`CDP 端口 ${port} 在 ${timeoutMs}ms 内没就绪（浏览器可能拒绝了调试端口）`);
}

export async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`/json/list HTTP ${res.status}`);
  return await res.json();
}

/**
 * 用日常 profile 启动浏览器，带 CDP 调试端口。
 * ⚠ Chrome 136+ 会对默认 user-data-dir 拒绝 remote debugging；
 *   这时 waitForCdp 超时抛错——上层提示改用浏览器自身（或配 userDataDir 副本）。
 */
export async function launchBrowser({ browserPath, userDataDir, profile = "Default", headless = false, port = 0 } = {}) {
  if (!browserPath) throw new Error("未找到 Chromium/Chrome 可执行文件");
  if (!userDataDir) throw new Error("未找到浏览器用户数据目录（请配置 userDataDir）");
  const usePort = port || (await freePort());
  const args = [
    `--remote-debugging-port=${usePort}`,
    `--user-data-dir=${userDataDir}`,
    `--profile-directory=${profile}`,
    "--disable-blink-features=AutomationControlled",
    "--no-first-run", "--no-default-browser-check", "--new-window",
  ];
  if (headless) args.push("--headless=new", "--disable-gpu");
  if (process.platform === "linux" && process.getuid?.() === 0) args.push("--no-sandbox", "--disable-dev-shm-usage");

  const child = spawn(browserPath, args, { stdio: "ignore", detached: false });
  child.once("error", () => {});
  try {
    await waitForCdp(usePort, { timeoutMs: 15000 });
  } catch (e) {
    try { child.kill(); } catch { /* ignore */ }
    throw e;
  }
  return { child, port: usePort };
}

export function closeBrowser(child) {
  try { if (child && !child.killed) child.kill(); } catch { /* ignore */ }
}
