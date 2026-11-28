/* B站视频下载助手 —— 页面上下文桥接脚本（MAIN world）
 * 作用：在 B 站页面自己的 JS 环境里调用 playurl 接口（自动携带登录 Cookie），
 *      把可下载的流地址通过 postMessage 交给隔离世界的 content.js。
 * 注意：本文件运行在页面上下文，不能用任何 chrome.* API。
 */
(function () {
  'use strict';

  const TAG = 'bili-dl';
  const MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
    26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
    20, 34, 44, 52
  ];

  const QUALITY_NAME = {
    127: '8K 超高清', 126: '杜比视界', 125: 'HDR 真彩', 120: '4K 超清',
    116: '1080P60', 112: '1080P+', 80: '1080P 高清', 74: '720P60',
    64: '720P 高清', 32: '480P 清晰', 16: '360P 流畅', 6: '240P 极速'
  };

  let wbiCache = { key: '', ts: 0 };

  /* ---------------- 工具 ---------------- */

  function md5(str) {
    // 精简 md5 实现（输入为 ASCII 参数串）
    function safeAdd(x, y) { const l = (x & 0xffff) + (y & 0xffff); return (((x >> 16) + (y >> 16) + (l >> 16)) << 16) | (l & 0xffff); }
    function rol(n, c) { return (n << c) | (n >>> (32 - c)); }
    function cmn(q, a, b, x, s, t) { return safeAdd(rol(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b); }
    function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t); }
    function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t); }
    function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
    function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t); }
    function toWords(s) {
      const n = s.length, w = [];
      for (let i = 0; i < n * 8; i += 8) w[i >> 5] = (w[i >> 5] || 0) | ((s.charCodeAt(i / 8) & 0xff) << (i % 32));
      return w;
    }
    const x = toWords(unescape(encodeURIComponent(str)));
    const len = str.length * 8;
    x[len >> 5] = (x[len >> 5] || 0) | (0x80 << (len % 32));
    const wc = (((len + 64) >>> 9) << 4) + 14;
    x[wc] = len;
    let a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
    for (let i = 0; i < x.length; i += 16) {
      const oa = a, ob = b, oc = c, od = d;
      a = ff(a, b, c, d, x[i] | 0, 7, -680876936); d = ff(d, a, b, c, x[i + 1] | 0, 12, -389564586);
      c = ff(c, d, a, b, x[i + 2] | 0, 17, 606105819); b = ff(b, c, d, a, x[i + 3] | 0, 22, -1044525330);
      a = ff(a, b, c, d, x[i + 4] | 0, 7, -176418897); d = ff(d, a, b, c, x[i + 5] | 0, 12, 1200080426);
      c = ff(c, d, a, b, x[i + 6] | 0, 17, -1473231341); b = ff(b, c, d, a, x[i + 7] | 0, 22, -45705983);
      a = ff(a, b, c, d, x[i + 8] | 0, 7, 1770035416); d = ff(d, a, b, c, x[i + 9] | 0, 12, -1958414417);
      c = ff(c, d, a, b, x[i + 10] | 0, 17, -42063); b = ff(b, c, d, a, x[i + 11] | 0, 22, -1990404162);
      a = ff(a, b, c, d, x[i + 12] | 0, 7, 1804603682); d = ff(d, a, b, c, x[i + 13] | 0, 12, -40341101);
      c = ff(c, d, a, b, x[i + 14] | 0, 17, -1502002290); b = ff(b, c, d, a, x[i + 15] | 0, 22, 1236535329);
      a = gg(a, b, c, d, x[i + 1] | 0, 5, -165796510); d = gg(d, a, b, c, x[i + 6] | 0, 9, -1069501632);
      c = gg(c, d, a, b, x[i + 11] | 0, 14, 643717713); b = gg(b, c, d, a, x[i] | 0, 20, -373897302);
      a = gg(a, b, c, d, x[i + 5] | 0, 5, -701558691); d = gg(d, a, b, c, x[i + 10] | 0, 9, 38016083);
      c = gg(c, d, a, b, x[i + 15] | 0, 14, -660478335); b = gg(b, c, d, a, x[i + 4] | 0, 20, -405537848);
      a = gg(a, b, c, d, x[i + 9] | 0, 5, 568446438); d = gg(d, a, b, c, x[i + 14] | 0, 9, -1019803690);
      c = gg(c, d, a, b, x[i + 3] | 0, 14, -187363961); b = gg(b, c, d, a, x[i + 8] | 0, 20, 1163531501);
      a = gg(a, b, c, d, x[i + 13] | 0, 5, -1444681467); d = gg(d, a, b, c, x[i + 2] | 0, 9, -51403784);
      c = gg(c, d, a, b, x[i + 7] | 0, 14, 1735328473); b = gg(b, c, d, a, x[i + 12] | 0, 20, -1926607734);
      a = hh(a, b, c, d, x[i + 5] | 0, 4, -378558); d = hh(d, a, b, c, x[i + 8] | 0, 11, -2022574463);
      c = hh(c, d, a, b, x[i + 11] | 0, 16, 1839030562); b = hh(b, c, d, a, x[i + 14] | 0, 23, -35309556);
      a = hh(a, b, c, d, x[i + 1] | 0, 4, -1530992060); d = hh(d, a, b, c, x[i + 4] | 0, 11, 1272893353);
      c = hh(c, d, a, b, x[i + 7] | 0, 16, -155497632); b = hh(b, c, d, a, x[i + 10] | 0, 23, -1094730640);
      a = hh(a, b, c, d, x[i + 13] | 0, 4, 681279174); d = hh(d, a, b, c, x[i] | 0, 11, -358537222);
      c = hh(c, d, a, b, x[i + 3] | 0, 16, -722521979); b = hh(b, c, d, a, x[i + 6] | 0, 23, 76029189);
      a = hh(a, b, c, d, x[i + 9] | 0, 4, -640364487); d = hh(d, a, b, c, x[i + 12] | 0, 11, -421815835);
      c = hh(c, d, a, b, x[i + 15] | 0, 16, 530742520); b = hh(b, c, d, a, x[i + 2] | 0, 23, -995338651);
      a = ii(a, b, c, d, x[i] | 0, 6, -198630844); d = ii(d, a, b, c, x[i + 7] | 0, 10, 1126891415);
      c = ii(c, d, a, b, x[i + 14] | 0, 15, -1416354905); b = ii(b, c, d, a, x[i + 5] | 0, 21, -57434055);
      a = ii(a, b, c, d, x[i + 12] | 0, 6, 1700485571); d = ii(d, a, b, c, x[i + 3] | 0, 10, -1894986606);
      c = ii(c, d, a, b, x[i + 10] | 0, 15, -1051523); b = ii(b, c, d, a, x[i + 1] | 0, 21, -2054922799);
      a = ii(a, b, c, d, x[i + 8] | 0, 6, 1873313359); d = ii(d, a, b, c, x[i + 15] | 0, 10, -30611744);
      c = ii(c, d, a, b, x[i + 6] | 0, 15, -1560198380); b = ii(b, c, d, a, x[i + 13] | 0, 21, 1309151649);
      a = ii(a, b, c, d, x[i + 4] | 0, 6, -145523070); d = ii(d, a, b, c, x[i + 11] | 0, 10, -1120210379);
      c = ii(c, d, a, b, x[i + 2] | 0, 15, 718787259); b = ii(b, c, d, a, x[i + 9] | 0, 21, -343485551);
      a = safeAdd(a, oa); b = safeAdd(b, ob); c = safeAdd(c, oc); d = safeAdd(d, od);
    }
    const hex = (n) => {
      let s = '';
      for (let i = 0; i < 4; i++) s += ('0' + ((n >> (i * 8)) & 0xff).toString(16)).slice(-2);
      return s;
    };
    return hex(a) + hex(b) + hex(c) + hex(d);
  }

  async function getJSON(url, referer) {
    const res = await fetch(url, {
      credentials: 'include',
      headers: { 'Accept': 'application/json, text/plain, */*' },
      referrer: referer || 'https://www.bilibili.com/'
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  /* ---------------- WBI 签名 ---------------- */

  async function getMixinKey() {
    if (wbiCache.key && Date.now() - wbiCache.ts < 10 * 60 * 1000) return wbiCache.key;
    const nav = await getJSON('https://api.bilibili.com/x/web-interface/nav');
    const img = (nav.data && nav.data.wbi_img && nav.data.wbi_img.img_url) || '';
    const sub = (nav.data && nav.data.wbi_img && nav.data.wbi_img.sub_url) || '';
    if (!img || !sub) throw new Error('无法获取 WBI 签名密钥（nav 接口异常）');
    const pick = (u) => u.substring(u.lastIndexOf('/') + 1).split('.')[0];
    const raw = pick(img) + pick(sub);
    let key = '';
    for (let i = 0; i < MIXIN_TAB.length && i < raw.length; i++) key += raw[MIXIN_TAB[i]];
    wbiCache = { key, ts: Date.now() };
    return key;
  }

  function signQuery(params, mixinKey) {
    const q = Object.keys(params).sort()
      .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k]).replace(/[!'()*]/g, '')))
      .join('&');
    const w_rid = md5(q + mixinKey);
    return q + '&w_rid=' + w_rid;
  }

  /* ---------------- 页面信息 ---------------- */

  function stateOf() {
    try { return window.__INITIAL_STATE__ || {}; } catch (e) { return {}; }
  }

  function bvidFromUrl() {
    const m = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
    return m ? m[1] : '';
  }

  async function resolveVideo() {
    const st = stateOf();
    const vd = st.videoData || {};
    const bvid = bvidFromUrl() || vd.bvid || '';
    if (!bvid) throw new Error('没有识别到视频 BV 号，请在视频播放页使用');

    // 分P：__INITIAL_STATE__ 里的 cid 就是当前这一 P
    if (vd.bvid === bvid && vd.cid) {
      const part = (vd.pages && vd.pages.length > 1)
        ? 'P' + ((vd.pages.findIndex((p) => p.cid === vd.cid) + 1) || 1) + ' '
        : '';
      return { bvid, aid: vd.aid, cid: vd.cid, title: (part + (vd.title || document.title)).trim() };
    }
    // 兜底：用接口查
    const pl = await getJSON('https://api.bilibili.com/x/player/pagelist?bvid=' + bvid);
    if (pl.code !== 0 || !pl.data || !pl.data.length) throw new Error('获取视频信息失败：' + (pl.message || pl.code));
    const p = parseInt(new URLSearchParams(location.search).get('p') || '1', 10) || 1;
    const page = pl.data[Math.min(p, pl.data.length) - 1];
    const t = page.part && pl.data.length > 1 ? 'P' + p + ' ' + page.part : (document.title || bvid);
    return { bvid, aid: '', cid: page.cid, title: t };
  }

  async function resolveBangumi() {
    const st = stateOf();
    const ep = st.epInfo || {};
    if (ep.cid) {
      return {
        bvid: ep.bvid || '',
        aid: ep.aid,
        cid: ep.cid,
        title: (ep.titleFormat || ep.long_title || ep.share_copy || document.title || '').trim()
      };
    }
    const m = location.pathname.match(/\/(ep|ss)(\d+)/);
    if (!m) throw new Error('没有识别到番剧信息');
    const q = m[1] === 'ep' ? 'ep_id=' + m[2] : 'season_id=' + m[2];
    const d = await getJSON('https://api.bilibili.com/pgc/view/web/season?' + q);
    const r = d.result;
    if (!r || !r.episodes || !r.episodes.length) throw new Error('获取番剧信息失败');
    let target = r.episodes[0];
    if (m[1] === 'ep') target = r.episodes.find((e) => String(e.id) === m[2]) || target;
    return {
      bvid: target.bvid || '',
      aid: target.aid,
      cid: target.cid,
      title: (target.titleFormat || (r.season_title + ' ' + target.title) || '').trim()
    };
  }

  /* ---------------- 取流 ---------------- */

  async function fetchPlayurl(info, qn) {
    const params = {
      bvid: info.bvid || undefined,
      avid: info.aid || undefined,
      cid: info.cid,
      qn: qn || 127,
      fnval: 4048,
      fnver: 0,
      fourk: 1,
      platform: 'pc'
    };
    Object.keys(params).forEach((k) => params[k] === undefined && delete params[k]);

    let data = null;
    try {
      const mixin = await getMixinKey();
      const qs = signQuery(Object.assign({}, params, { wts: Math.floor(Date.now() / 1000) }), mixin);
      const r = await getJSON('https://api.bilibili.com/x/player/wbi/playurl?' + qs);
      if (r.code === 0) data = r.data;
      else var errMsg = r.message || ('错误码 ' + r.code);
    } catch (e) {
      var errMsg = e.message;
    }
    if (!data) {
      // 兜底：不带 wbi 的老接口
      const qs = Object.keys(params).map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
      const r2 = await getJSON('https://api.bilibili.com/x/player/playurl?' + qs);
      if (r2.code === 0) data = r2.data;
      else throw new Error(errMsg || r2.message || '取流失败');
    }
    return data;
  }

  function normalize(data) {
    const dash = data.dash || {};
    const videos = (dash.video || []).map((s) => ({
      id: s.id,
      qn: s.id,
      label: QUALITY_NAME[s.id] || (s.id + 'P'),
      codecs: s.codecs || '',
      width: s.width,
      height: s.height,
      bandwidth: s.bandwidth || 0,
      frameRate: s.frameRate || '',
      url: s.baseUrl || s.base_url,
      backups: s.backupUrl || s.backup_url || []
    }));
    const audios = (dash.audio || []).map((s) => ({
      id: s.id,
      label: '音频 ' + (s.id || '') + (s.bandwidth ? ' · ' + Math.round(s.bandwidth / 1000) + 'kbps' : ''),
      bandwidth: s.bandwidth || 0,
      url: s.baseUrl || s.base_url,
      backups: s.backupUrl || s.backup_url || []
    }));
    if (dash.flac && dash.flac.audio) {
      audios.unshift({
        id: 'flac', label: 'Hi-Res 无损 · ' + Math.round((dash.flac.audio.bandwidth || 0) / 1000) + 'kbps',
        bandwidth: dash.flac.audio.bandwidth || 0,
        url: dash.flac.audio.baseUrl || dash.flac.audio.base_url,
        backups: dash.flac.audio.backupUrl || dash.flac.audio.backup_url || []
      });
    }
    const durl = (data.durl || []).map((s, i) => ({
      idx: i, url: s.url, size: s.size, label: '合并好的 MP4' + (data.durl.length > 1 ? ' 第' + (i + 1) + '段' : '')
    }));
    return { videos, audios, durl, accept: data.accept_quality || [], acceptDesc: data.accept_description || [] };
  }

  async function buildStreams(qn) {
    const isBangumi = /\/bangumi\/play\//.test(location.pathname);
    const info = isBangumi ? await resolveBangumi() : await resolveVideo();
    const data = await fetchPlayurl(info, qn);
    const n = normalize(data);
    return {
      title: info.title || document.title,
      cid: info.cid,
      bvid: info.bvid,
      quality: data.quality,
      videos: n.videos,
      audios: n.audios,
      durl: n.durl
    };
  }

  /* ---------------- 抓取流数据 ----------------
   * 关键点：B站 CDN 要求请求同时带 Chrome UA 和 bilibili 的 Referer，否则返回
   * 403 的 text/html 页面。chrome.downloads 发起的请求无法携带 Referer（DNR 也
   * 管不到），所以改在这里用 fetch 把数据读成 Blob —— 页面上下文的 Referer 由
   * 浏览器自动带上，CDN 才会放行。读完后把 blob: URL 交给隔离世界保存。
   */

  const blobPool = new Map();

  async function grabStream(msg) {
    const res = await fetch(msg.url, { referrer: location.href, cache: 'no-store' });
    if (!res.ok) throw new Error('CDN 返回 HTTP ' + res.status);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.indexOf('text/html') === 0) {
      throw new Error('CDN 拒绝了请求（403），请刷新页面后重试');
    }
    const total = Number(res.headers.get('content-length') || 0);
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    let lastTick = 0;
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      got += step.value.length;
      const now = Date.now();
      if (now - lastTick > 250) {
        lastTick = now;
        window.postMessage({ __biliDl: 'progress', id: msg.id, got: got, total: total }, '*');
      }
    }
    const blob = new Blob(chunks, { type: ct || 'application/octet-stream' });
    if (!blob.size) throw new Error('CDN 返回了空内容');
    const blobUrl = URL.createObjectURL(blob);
    blobPool.set(blobUrl, blob);
    return { blobUrl: blobUrl, size: blob.size, type: ct, total: total };
  }

  function releaseBlob(url) {
    try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
    blobPool.delete(url);
  }

  function anchorSave(blobUrl, name) {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = name || 'download.bin';
    a.rel = 'noopener';
    a.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); } catch (e) {} }, 4000);
  }

  /* ---------------- 消息通道 ---------------- */

  window.addEventListener('message', async (ev) => {
    if (ev.source !== window) return;
    const msg = ev.data;
    if (!msg || msg.__biliDl !== 'req') return;
    const reply = (payload) => window.postMessage(Object.assign({ __biliDl: 'res', id: msg.id }, payload), '*');
    try {
      if (msg.type === 'ping') return reply({ ok: true, data: { ready: true } });
      if (msg.type === 'streams') {
        const data = await buildStreams(msg.qn);
        return reply({ ok: true, data });
      }
      if (msg.type === 'grab') {
        const data = await grabStream(msg);
        return reply({ ok: true, data });
      }
      if (msg.type === 'release') {
        releaseBlob(msg.blobUrl);
        return reply({ ok: true, data: {} });
      }
      if (msg.type === 'anchor') {
        anchorSave(msg.blobUrl, msg.name);
        return reply({ ok: true, data: {} });
      }
      return reply({ ok: false, error: '未知请求' });
    } catch (e) {
      return reply({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // 告诉隔离世界：桥接脚本就绪
  window.postMessage({ __biliDl: 'ready' }, '*');
})();
