// 极简 CDP 客户端（Node 22+ 全局 WebSocket）。只观察 URL，不改页面、不读 cookie。
export function openCdp(wsUrl, onUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  let resolveOpen, rejectOpen;
  const opened = new Promise((res, rej) => { resolveOpen = res; rejectOpen = rej; });
  ws.addEventListener("open", () => resolveOpen?.());
  ws.addEventListener("error", (e) => rejectOpen?.(new Error(`CDP WebSocket 错误: ${e?.message ?? "connect failed"}`)));
  ws.addEventListener("close", () => { for (const [, p] of pending) p.rej(new Error("CDP closed")); pending.clear(); });
  ws.addEventListener("message", (ev) => {
    let msg; try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message || "CDP error")); else res(msg.result);
      return;
    }
    if (msg.method === "Network.requestWillBeSent") { const u = msg.params?.request?.url; if (u) onUrl?.(u, "request"); }
    else if (msg.method === "Page.frameNavigated") { const u = msg.params?.frame?.url; if (u) onUrl?.(u, "navigate"); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id; pending.set(mid, { res, rej });
    try { ws.send(JSON.stringify({ id: mid, method, params })); } catch (e) { pending.delete(mid); rej(e); }
  });
  return {
    waitOpen: () => opened,
    async enable() { await opened; await send("Network.enable"); await send("Page.enable").catch(() => {}); },
    send,
    close() { try { ws.close(); } catch { /* ignore */ } },
  };
}
