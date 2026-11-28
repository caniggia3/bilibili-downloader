/* B站视频下载助手 —— 界面与下载逻辑（隔离世界）
 * 负责：在页面注入下载按钮和面板、向 bridge.js 索取流地址、
 *      把流地址交给本地合成服务（127.0.0.1:8765）下载并用 ffmpeg 合成 mp4。
 */
(function () {
  'use strict';

  if (window.__biliDlUiLoaded) return;
  window.__biliDlUiLoaded = true;

  const HOST_ID = 'bili-dl-root';
  let root, panel, btn, statusEl, progEl;
  let cache = null;          // 最近一次取到的流信息
  let cacheKey = '';         // 对应的 URL，切换视频后失效
  let pending = new Map();
  let seq = 0;
  let open = false;
  let lastOut = '';          // 最近一次成品路径
  let helperState = { ok: false, ts: 0, outDir: 'D:\\bilidownload' };

  const S = {
    get prefQn() { return localStorage.getItem('bili-dl-qn') || ''; },
    set prefQn(v) { localStorage.setItem('bili-dl-qn', v); }
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- 与 bridge.js 通信 ---------- */

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const m = ev.data;
    if (!m) return;

    // 抓流进度：刷新超时计时器并更新状态文字
    if (m.__biliDl === 'progress' && m.id) {
      const p = pending.get(m.id);
      if (!p) return;
      if (p.timer) { clearTimeout(p.timer); p.timer = setTimeout(() => {
        pending.delete(m.id);
        p.reject(new Error('抓流超时'));
      }, p.timeout); }
      if (p.onProgress) p.onProgress(m.got, m.total);
      return;
    }

    if (m.__biliDl !== 'res' || !m.id) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.data);
    else p.reject(new Error(m.error || '未知错误'));
  });

  function ask(type, extra, timeout = 20000, onProgress) {
    return new Promise((resolve, reject) => {
      const id = 'r' + (++seq);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('页面脚本无响应，请刷新页面后重试'));
      }, timeout);
      pending.set(id, { resolve, reject, timer, timeout, onProgress });
      window.postMessage(Object.assign({ __biliDl: 'req', id, type }, extra || {}), '*');
    });
  }

  /* ---------- 与本地合成服务通信 ---------- */

  function helperApi(path, method, body, timeout) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'helper', path, method, body, timeout }, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!res) return reject(new Error('扩展后台无响应'));
        if (res.error) return reject(new Error(res.error));
        resolve(res.data);
      });
    });
  }

  async function helperAlive(force) {
    if (!force && helperState.ts && Date.now() - helperState.ts < 8000) return helperState.ok;
    try {
      const d = await helperApi('/ping', 'GET', null, 4000);
      helperState = { ok: !!(d && d.ok), ts: Date.now(), outDir: (d && d.outDir) || helperState.outDir };
    } catch (e) {
      helperState = { ok: false, ts: Date.now(), outDir: helperState.outDir };
    }
    return helperState.ok;
  }

  function openFolder() {
    chrome.runtime.sendMessage({ type: 'openFolder', path: lastOut || '' }, (res) => {
      if (!res || res.error) setStatus('打开文件夹失败：' + ((res && res.error) || '本地服务未启动'), 'err');
    });
  }

  /* ---------- 工具 ---------- */

  function safeName(s) {
    return String(s || '视频')
      .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 70) || '视频';
  }

  function fmtSize(b) {
    if (!b) return '';
    if (b > 1 << 30) return (b / (1 << 30)).toFixed(2) + ' GB';
    if (b > 1 << 20) return (b / (1 << 20)).toFixed(1) + ' MB';
    return Math.round(b / 1024) + ' KB';
  }

  function setStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.className = 'bili-dl-status' + (kind ? ' is-' + kind : '');
  }

  function setProgress(pct, keep) {
    if (!progEl) return;
    if (pct === null) {
      progEl.classList.remove('is-on');
      progEl.firstElementChild.style.width = '0%';
      return;
    }
    progEl.classList.add('is-on');
    progEl.firstElementChild.style.width = Math.max(0, Math.min(100, pct)) + '%';
    if (!keep && pct >= 100) {
      setTimeout(() => { if (progEl) progEl.classList.remove('is-on'); }, 2500);
    }
  }

  /* ---------- 下载 ---------- */

  function download(url, filename, kind) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'download', url, filename, kind }, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!res || res.error) return reject(new Error((res && res.error) || '下载失败'));
        resolve(res.id);
      });
    });
  }

  const GRAB_TIMEOUT = 20 * 60 * 1000;

  /* 兜底路径：本地服务没起来时，仍按老办法在页面里抓流 → 交给浏览器下载器。
   * CDN 必须要 bilibili 的 Referer，而 chrome.downloads 的请求带不上，
   * 所以先在页面里把数据读成 Blob，再把 blob: URL 交给下载器。
   */
  async function grabAndSave(url, filename, label) {
    setStatus('正在抓取' + label + '…', 'busy');
    const data = await ask('grab', { url }, GRAB_TIMEOUT, (got, total) => {
      const pct = total ? (got / total) * 100 : 0;
      setProgress(pct);
      const big = total > 500 * 1024 * 1024;
      setStatus('正在抓取' + label + ' ' + Math.floor(pct) + '%（' + fmtSize(got) +
        (total ? ' / ' + fmtSize(total) : '') + '）' + (big ? '　⚠ 文件较大，若失败请选较低清晰度' : ''), 'busy');
    });
    const release = () => setTimeout(() => {
      ask('release', { blobUrl: data.blobUrl }, 5000).catch(() => {});
    }, 10 * 60 * 1000);
    try {
      await download(data.blobUrl, filename, 'blob');
      release();
      return { via: 'downloads', size: data.size };
    } catch (e) {
      await ask('anchor', { blobUrl: data.blobUrl, name: filename.split('/').pop() }, 15000);
      release();
      return { via: 'anchor', size: data.size };
    }
  }

  let busy = false;

  function setBusy(v) {
    busy = v;
    if (!panel) return;
    panel.querySelectorAll('[data-act]').forEach((b) => {
      if (b.dataset.act === 'refresh' || b.dataset.act === 'folder') return;
      b.disabled = v;
    });
  }

  function pickStreams() {
    const vSel = panel.querySelector('#bili-dl-q');
    const aSel = panel.querySelector('#bili-dl-a');
    const v = (cache.videos || []).find((x) => String(x.id) === String(vSel && vSel.value)) || (cache.videos || [])[0];
    const a = (cache.audios || []).find((x) => String(x.id) === String(aSel && aSel.value)) || (cache.audios || [])[0];
    return { v, a };
  }

  /* 交给本地服务：它负责下载 + ffmpeg 合成，成品落在 D:\bilidownload */
  async function runLocalJob(payload, label) {
    const created = await helperApi('/job', 'POST', payload, 20000);
    const id = created.id;
    let fails = 0;
    for (;;) {
      await sleep(600);
      let s;
      try {
        s = (await helperApi('/job?id=' + encodeURIComponent(id), 'GET', null, 15000)).job;
        fails = 0;
      } catch (e) {
        if (++fails >= 3) throw e;
        continue;
      }
      if (!s) throw new Error('任务丢失（本地服务可能重启过）');
      const pct = s.percent || 0;
      setProgress(pct);
      if (s.state === 'running') {
        setStatus(label + ' · ' + s.phase + ' ' + Math.floor(pct) + '%　' +
          s.gotText + (s.totalText ? ' / ' + s.totalText : '') + (s.speedText ? '　' + s.speedText : ''), 'busy');
      } else if (s.state === 'done') {
        lastOut = s.out || '';
        setProgress(100, true);
        setStatus('完成 · 已存到 ' + (s.out || helperState.outDir) + '（' + s.sizeText + '，' + s.elapsed + ' 秒）', 'ok');
        return s;
      } else {
        throw new Error(s.error || '合成失败');
      }
    }
  }

  async function fallbackDownload(kind, title, v, a) {
    const dir = 'BiliDownload/' + title + '/';
    if (kind === 'durl') {
      await grabAndSave(cache.durl[0].url, dir + title + '.mp4', ' MP4');
      setStatus('MP4 已下载到 BiliDownload/' + title + '/', 'ok');
      return;
    }
    if ((kind === 'both' || kind === 'video') && v) {
      const tag = (v.label || v.id).replace(/[\\/:*?"<>|\s]/g, '');
      await grabAndSave(v.url, dir + title + '_' + tag + '_video.m4s', '视频流');
    }
    if ((kind === 'both' || kind === 'audio') && a) {
      const tag = v ? (v.label || v.id).replace(/[\\/:*?"<>|\s]/g, '') : 'audio';
      await grabAndSave(a.url, dir + title + '_' + tag + '_audio.m4s', '音频流');
    }
    setStatus('⚠ 本地合成服务没在跑，已改为下载原始流（BiliDownload/' + title + '/）。' +
      '启动 bili-helper\\start-hidden.vbs 后可自动合成 mp4。', 'err');
  }

  async function doDownload(kind) {
    if (!cache || busy) return;
    const title = safeName(cache.title);
    const { v, a } = pickStreams();

    setBusy(true);
    setProgress(0);
    try {
      const alive = await helperAlive(true);
      if (!alive) {
        await fallbackDownload(kind, title, v, a);
        return;
      }

      const payload = {
        title,
        kind: kind === 'both' ? 'mp4' : kind,
        ua: navigator.userAgent,
        referer: location.href
      };

      if (kind === 'danmaku') {
        payload.kind = 'danmaku';
        payload.video = { url: 'https://comment.bilibili.com/' + cache.cid + '.xml' };
        await runLocalJob(payload, '下载弹幕');
        return;
      }

      if (kind === 'durl') {
        payload.kind = 'durl';
        payload.video = { urls: (cache.durl || []).map((d) => d.url) };
        await runLocalJob(payload, '下载 MP4');
        return;
      }

      if (kind === 'both' || kind === 'video') {
        if (!v) throw new Error('没有可用的视频流');
        payload.video = { url: v.url, backups: v.backups || [] };
      }
      if (kind === 'both' || kind === 'audio') {
        if (!a) throw new Error('没有可用的音频流');
        payload.audio = { url: a.url, backups: a.backups || [], id: a.id };
      }
      const label = kind === 'both' ? '下载并合成' : (kind === 'video' ? '下载视频流' : '下载音频流');
      await runLocalJob(payload, label);
    } catch (e) {
      setStatus('失败：' + e.message, 'err');
      setProgress(null);
    } finally {
      setBusy(false);
    }
  }

  async function downloadDanmaku() {
    if (!cache || !cache.cid || busy) return;
    doDownload('danmaku');
  }

  /* ---------- 面板 ---------- */

  function buildPanel() {
    panel = document.createElement('div');
    panel.className = 'bili-dl-panel';
    panel.innerHTML = [
      '<div class="bili-dl-head">',
      '  <span class="bili-dl-title">B站下载助手</span>',
      '  <button class="bili-dl-x" title="关闭">×</button>',
      '</div>',
      '<div class="bili-dl-body">',
      '  <div class="bili-dl-row"><label>清晰度</label><select id="bili-dl-q"></select></div>',
      '  <div class="bili-dl-row"><label>音频</label><select id="bili-dl-a"></select></div>',
      '  <div class="bili-dl-actions">',
      '    <button class="bili-dl-btn primary" data-act="both">下载 MP4</button>',
      '    <button class="bili-dl-btn ghost" data-act="folder">打开文件夹</button>',
      '  </div>',
      '  <div class="bili-dl-actions">',
      '    <button class="bili-dl-btn ghost" data-act="video">只下视频流</button>',
      '    <button class="bili-dl-btn ghost" data-act="audio">只下音频流</button>',
      '    <button class="bili-dl-btn ghost" data-act="danmaku">弹幕</button>',
      '    <button class="bili-dl-btn ghost" data-act="refresh">重新获取</button>',
      '  </div>',
      '  <div class="bili-dl-prog"><i></i></div>',
      '  <div class="bili-dl-hint">音视频由本机 ffmpeg 无损合成，直接存到 <b>D:\\bilidownload</b></div>',
      '  <div class="bili-dl-status"></div>',
      '</div>'
    ].join('');
    root.appendChild(panel);
    statusEl = panel.querySelector('.bili-dl-status');
    progEl = panel.querySelector('.bili-dl-prog');

    panel.querySelector('.bili-dl-x').addEventListener('click', () => toggle(false));
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'refresh') { load(true); return; }
      if (act === 'folder') { openFolder(); return; }
      if (act === 'danmaku') { downloadDanmaku(); return; }
      doDownload(act);
    });
  }

  function fillSelects(data) {
    const q = panel.querySelector('#bili-dl-q');
    const a = panel.querySelector('#bili-dl-a');
    q.innerHTML = '';
    a.innerHTML = '';

    // 同一清晰度可能有多份（hevc/avc/av1），优先 avc 兼容性最好
    const byId = new Map();
    (data.videos || []).forEach((v) => {
      const cur = byId.get(v.id);
      const isAvc = /^avc/i.test(v.codecs);
      if (!cur || (isAvc && !/^avc/i.test(cur.codecs))) byId.set(v.id, v);
    });
    const vids = [...byId.values()].sort((x, y) => y.id - x.id);
    if (!vids.length) {
      q.innerHTML = '<option value="">无可用视频流</option>';
    }
    vids.forEach((v) => {
      const o = document.createElement('option');
      o.value = String(v.id);
      o.textContent = v.label + (v.width ? ' · ' + v.width + '×' + v.height : '') + (v.frameRate ? ' · ' + v.frameRate + 'fps' : '');
      q.appendChild(o);
    });
    if (vids.length) {
      const pref = S.prefQn;
      const hit = vids.find((v) => String(v.id) === String(pref));
      q.value = String((hit || vids[0]).id);
      q.addEventListener('change', () => { S.prefQn = q.value; });
    }

    const auds = (data.audios || []).slice().sort((x, y) => (y.bandwidth || 0) - (x.bandwidth || 0));
    if (!auds.length) a.innerHTML = '<option value="">无独立音频流</option>';
    auds.forEach((x) => {
      const o = document.createElement('option');
      o.value = String(x.id);
      o.textContent = x.label;
      a.appendChild(o);
    });
  }

  async function load(force) {
    const key = location.href;
    if (!force && cache && cacheKey === key) return;
    setStatus('正在解析视频流…', 'busy');
    setProgress(null);
    const q = panel.querySelector('#bili-dl-q');
    const a = panel.querySelector('#bili-dl-a');
    if (q) q.innerHTML = '<option>解析中…</option>';
    if (a) a.innerHTML = '<option>解析中…</option>';
    try {
      const data = await ask('streams', { qn: 127 }, 30000);
      cache = data;
      cacheKey = key;
      fillSelects(data);
      const alive = await helperAlive(true);
      if (!data.videos.length && data.durl.length) {
        setStatus('该视频只提供合并好的 MP4，可直接下载', 'ok');
      } else if (!data.videos.length) {
        setStatus('没有解析到可下载的流，可能需要大会员或该视频受限', 'err');
      } else {
        const t = safeName(data.title);
        setStatus('已就绪：' + t + (alive ? '' : '（⚠ 本地合成服务未启动，只能下原始流）'), alive ? 'ok' : 'err');
      }
    } catch (e) {
      cache = null;
      setStatus('解析失败：' + e.message, 'err');
    }
  }

  function toggle(show) {
    open = show === undefined ? !open : show;
    panel.classList.toggle('is-open', open);
    if (open) load(false);
  }

  /* ---------- 注入 ---------- */

  function ensureUI() {
    if (!document.body) return;
    if (!document.getElementById(HOST_ID)) {
      root = document.createElement('div');
      root.id = HOST_ID;
      document.body.appendChild(root);

      btn = document.createElement('button');
      btn.className = 'bili-dl-fab';
      btn.title = '下载这个视频';
      btn.innerHTML = '<span>⬇</span>下载';
      btn.addEventListener('click', () => toggle());
      root.appendChild(btn);

      buildPanel();
    } else {
      root = document.getElementById(HOST_ID);
      panel = root.querySelector('.bili-dl-panel');
      statusEl = root.querySelector('.bili-dl-status');
      progEl = root.querySelector('.bili-dl-prog');
      btn = root.querySelector('.bili-dl-fab');
    }
  }

  function isVideoPage() {
    return /\/video\/BV/.test(location.pathname) || /\/bangumi\/play\//.test(location.pathname);
  }

  function sync() {
    ensureUI();
    const show = isVideoPage();
    if (btn) btn.style.display = show ? '' : 'none';
    if (!show && open) toggle(false);
    if (cacheKey && cacheKey !== location.href) { cache = null; cacheKey = ''; }
  }

  // B站是单页应用，监听地址变化
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      if (open) toggle(false);
      sync();
    }
  }, 800);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sync);
  } else {
    sync();
  }
  setTimeout(sync, 1500);

  /* 临时自测钩子：URL 带 bili_dl_test=1 时自动跑一次「下载 MP4」，验证完删除 */
  if (/[?&#]bili_dl_test=1/.test(location.href)) {
    setTimeout(async () => {
      toggle(true);
      for (let i = 0; i < 40 && !cache; i++) await sleep(500);
      if (cache) doDownload('both');
      else setStatus('自测失败：没有解析到流', 'err');
    }, 1500);
  }
})();
