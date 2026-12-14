// 页面上的版本号从网关 /health 读取；读取失败时保留 HTML 里的静态版本号。
(() => {
  const versionNodes = document.querySelectorAll('[data-version]');
  if (versionNodes.length === 0) return;
  // 直接双击打开本地 HTML 时没有同源网关，跳过请求，避免控制台报错。
  if (window.location.protocol === 'file:') return;

  async function refreshVersion() {
    try {
      const response = await fetch('/health', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (typeof data.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.version)) return;
      versionNodes.forEach((node) => {
        node.textContent = data.version;
      });
    } catch {
      // 内网离线或网关暂不可用时，保留静态版本号，不影响页面阅读。
    }
  }

  refreshVersion();
})();
