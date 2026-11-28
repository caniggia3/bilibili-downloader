/* B站视频下载助手 —— 后台服务（service worker）
 * 两件事：
 *   1. 代理对本地合成服务（127.0.0.1:8765）的请求 —— 扩展后台带 host 权限，
 *      不受页面 CSP / 私有网络访问限制，最稳。
 *   2. 兜底：本地服务没起来时，仍然能把页面里的 blob 交给浏览器原生下载器。
 */

const HELPER = 'http://127.0.0.1:8765';

async function helperCall(path, method, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  try {
    const res = await fetch(HELPER + path, {
      method: method || 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: ctrl.signal
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('本地服务返回了非 JSON 内容（HTTP ' + res.status + '）');
    }
    if (!res.ok || data.ok === false) throw new Error(data.error || '本地服务返回 HTTP ' + res.status);
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('本地服务响应超时');
    if (e instanceof TypeError) throw new Error('连不上本地合成服务（127.0.0.1:8765）');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const tracked = new Map(); // downloadId -> { tabId, kind, filename }

// 启动时向本地服务打个招呼，方便在 helper.log 里确认扩展与服务的链路是否通了
try {
  const v = chrome.runtime.getManifest().version;
  fetch(HELPER + '/ping?from=sw&v=' + encodeURIComponent(v), { cache: 'no-store' }).catch(() => {});
} catch (e) {
  /* ignore */
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'helper') {
    helperCall(msg.path, msg.method, msg.body, msg.timeout)
      .then((data) => sendResponse({ data }))
      .catch((e) => sendResponse({ error: (e && e.message) || String(e) }));
    return true;
  }

  if (msg.type === 'openFolder') {
    helperCall('/open', 'POST', { path: msg.path }, 8000)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ error: e.message }));
    return true;
  }

  if (msg.type === 'download') {
    const { url, filename, kind } = msg;
    if (!url) {
      sendResponse({ error: '没有可用的下载地址' });
      return false;
    }
    try {
      chrome.downloads.download(
        {
          url,
          filename,
          conflictAction: 'uniquify',
          saveAs: false
        },
        (id) => {
          const err = chrome.runtime.lastError;
          if (err || id === undefined) {
            sendResponse({ error: err ? err.message : '浏览器拒绝了这个下载' });
            return;
          }
          tracked.set(id, { tabId: sender.tab ? sender.tab.id : null, kind, filename });
          sendResponse({ id });
        }
      );
    } catch (e) {
      sendResponse({ error: (e && e.message) || String(e) });
    }
    return true; // 异步响应
  }

  if (msg.type === 'openDownloads') {
    chrome.downloads.showDefaultFolder();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.downloads.onChanged.addListener((delta) => {
  const info = tracked.get(delta.id);
  if (!info) return;
  if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
    tracked.delete(delta.id);
    if (info.tabId != null) {
      chrome.tabs.sendMessage(info.tabId, {
        type: 'dlDone',
        kind: info.kind,
        ok: delta.state.current === 'complete',
        filename: info.filename
      }).catch(() => {});
    }
  }
});

// 首次安装时打开说明页
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  }
});
