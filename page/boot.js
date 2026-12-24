(async () => {
  const status = document.getElementById("status");
  try {
    // magpie.ready 可能一直不返回（宿主没应答）——最多等 1.5 秒就走兜底路径，
    // 否则页面会永远停在「正在打开 AutoClaw 登录面板…」。
    const ready = window.magpie && window.magpie.ready;
    if (ready) {
      await Promise.race([
        ready,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    const bridge = window.magpie || {};
    let service = bridge.service;
    if (!service && (location.protocol === "wails:" || location.hostname === "wails.localhost")) {
      const port = Number((await bridge.options?.get?.())?.loginPort ?? 18741);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("loginPort 配置无效");
      service = `http://127.0.0.1:${port}/`;
    }
    // 兜底：service 代理就在本页同级目录的 `_magpie/service/` 下
    // （页面地址 /_magpie/plugin/<id>/index.html → /_magpie/plugin/<id>/_magpie/service/）。
    if (!service) service = new URL("_magpie/service/", location.href).href;
    const target = new URL(service, location.href);
    if (target.protocol === "http:" || target.protocol === "https:") {
      target.hash = new URLSearchParams({ theme: JSON.stringify(bridge.theme ?? {}) }).toString();
    }
    location.replace(target.href);
  } catch (error) { status.textContent = `无法打开登录面板：${error.message}`; }
})();
