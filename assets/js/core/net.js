/* ============================================================
   net.js — 「同源反代」的 fetch 封装（群档案 / 群书阁共用同一份）
   ------------------------------------------------------------
   ⚠ 已停用（默认 mode='off'）
     Vercel 的 Fair Use / 使用条款把「代理」列为禁止用途：不允许把平台当
     反向代理转发第三方流量。原来 /proxy/<host>/<path> 由站点转发到
     api.github.com / raw / img 等目标，属于典型违规形态，规则已从
     vercel.json 删除。

   保留代码的理由
     个别自建通道（自家服务器 / CF Worker 单独起的中转）允许做反代时，
     把 PROXY.mode 显式设为 'auto' 并配上 hosts 即可复用；宿主平台不支持
     就保持 'off'，前端一律直连。

   直连可行性
     · GitHub api / raw 返回 Access-Control-Allow-Origin: *，跨域读写无需中转；
     · 自家 oauth / upload / img / api 子域已按白名单放行站点域名；
     · 换域名部署被 CORS 拦时，正解是把新域加进后端白名单，而不是开站点转发。

   机制说明（mode='auto' 时）
     · 只对「跨域且在白名单里」的地址生效；同源地址原样直连。
     · 带 Cookie 的写接口经反代后 Cookie 的 Domain 会对不上，不要加进白名单。
     · 命中 404 / 501 或网络错误即判定「本站没配转发」，本次会话内改直连。
   ============================================================ */
(function (root) {
  'use strict';

  const DEFAULTS = {
    mode: 'off',      // 'off' 直连（默认，合规）| 'auto' 先试反代再直连 | 'always' 只走反代
    base: '/proxy',   // 同源反代前缀
    hosts: null,      // 允许代理的 host 列表；null/空 表示「任意跨域地址」
    skipOn: null      // 在这些「本页域名」上直接直连（后端已放行的域，不必代理）
  };

  function create(opt) {
    const cfg = Object.assign({}, DEFAULTS, opt || {});

    const base = String(cfg.base == null ? DEFAULTS.base : cfg.base).replace(/\/+$/, '');
    const mode = (cfg.mode === false || cfg.mode === 'off') ? 'off'
      : (cfg.mode === true || cfg.mode === 'always') ? 'always'
        : 'auto';
    const allow = (Array.isArray(cfg.hosts) && cfg.hosts.length)
      ? cfg.hosts.map(h => String(h).trim().toLowerCase()).filter(Boolean)
      : null;
    const skipOn = (Array.isArray(cfg.skipOn) && cfg.skipOn.length)
      ? cfg.skipOn.map(h => String(h).trim().toLowerCase()).filter(Boolean)
      : null;

    const state = {
      mode,
      dead: false,     // 本会话内反代已判定不可用
      hits: 0,         // 成功走反代的次数
      misses: 0,       // 反代不可用而降级的次数
      last: ''         // 最近一次反代地址（排查用）
    };

    function href() {
      const l = root.location;
      return (l && l.href) ? l.href : 'http://localhost/';
    }
    function here() {
      try { return new URL(href()).host.toLowerCase(); }
      catch (e) { return ''; }
    }
    function abs(u) {
      try { return new URL(String(u), href()); }
      catch (e) { return null; }
    }

    /** 这个地址是否值得走反代 */
    function canProxy(url) {
      if (mode === 'off' || state.dead) return false;
      const a = abs(url);
      if (!a) return false;
      if (a.protocol !== 'https:' && a.protocol !== 'http:') return false;
      if (a.host.toLowerCase() === here()) return false;          // 本来就同源
      if (skipOn && skipOn.indexOf(here()) > -1) return false;    // 本页所在域已被后端放行
      if (allow && allow.indexOf(a.host.toLowerCase()) < 0) return false;
      return true;
    }

    /** 直连地址 → 同源反代地址 */
    function toProxy(url) {
      const a = abs(url);
      if (!a) return String(url);
      return base + '/' + a.host + a.pathname + a.search;
    }

    /** 响应像不像「站点自己的 404 页」（HTML）而不是接口返回 */
    function isSite404(res) {
      if (res.status !== 404 && res.status !== 501 && res.status !== 405) return false;
      let ct = '';
      try { ct = String(res.headers.get('content-type') || ''); } catch (e) { }
      return !/json/i.test(ct);
    }

    /**
     * 标记反代不可用。只有 auto 会真的降级；always 保持原样，
     * 让调用方直接看到失败 —— 那是它存在的意义（排查用）。
     * @returns {boolean} 是否应该降级重试
     */
    function markDead(why, proxied) {
      state.misses++;
      if (mode !== 'auto') {
        try { console.warn('[proxy] 反代不可用（' + why + '），mode=' + mode + ' 不降级：' + proxied); } catch (e) { }
        return false;
      }
      state.dead = true;
      try {
        console.info('[proxy] 站内反代不可用（' + why + '），本会话改直连：' + proxied);
      } catch (e) { }
      return true;
    }

    /**
     * fetch 的代理版。签名与 fetch 一致。
     * @param {string} url 绝对地址（也接受相对地址，相对就必然同源，不代理）
     * @param {RequestInit} [init]
     */
    async function netFetch(url, init) {
      if (!canProxy(url)) return fetch(url, init);

      const proxied = toProxy(url);
      state.last = proxied;

      let res;
      try {
        res = await fetch(proxied, init);
      } catch (e) {
        // 反代路径连不上（网络抖动，或站点根本没配这条转发）
        if (!markDead('网络错误', proxied)) throw e;
        return fetch(url, init);
      }

      if (isSite404(res)) {
        if (!markDead('HTTP ' + res.status, proxied)) return res;
        return fetch(url, init);
      }

      state.hits++;
      return res;
    }

    /** 取 JSON：非 2xx 直接抛，省掉每处都写 if (!res.ok) */
    async function netJSON(url, init) {
      const res = await netFetch(url, init);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    /** 取文本 */
    async function netText(url, init) {
      const res = await netFetch(url, init);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }

    return {
      config: { mode, base, hosts: allow, skipOn },
      state,
      canProxy,
      toProxy,
      fetch: netFetch,
      json: netJSON,
      text: netText
    };
  }

  root.BNNET = { create };
})(typeof window !== 'undefined' ? window : this);

/* ---------------- Vercel Web Analytics（静态站直引官方脚本） ---------------- */
/* book.blacknet.cc.cd 部署在 Vercel，同域自动提供 /_vercel/insights/script.js；
   本机预览（localhost）时该路径不存在，跳过以免 404 报错。 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const h = window.location && window.location.hostname;
  if (h === 'localhost' || h === '127.0.0.1' || !h) return;
  const s = document.createElement('script');
  s.src = '/_vercel/insights/script.js';
  s.defer = true;
  document.head.appendChild(s);
})();
