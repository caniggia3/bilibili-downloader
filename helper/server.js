/* B站下载助手 · 本地合成服务
 * ------------------------------------------------------------------
 * 为什么需要它：
 *   chrome.downloads 只能写进浏览器默认下载目录（本机是 D:\下载），
 *   扩展也没办法调用本机 ffmpeg。所以把「下载 + 合并」这两件事交给这个
 *   本地小服务，扩展只负责选清晰度、把流地址递过来。
 *
 * 它做的事：
 *   1. 用 UA + Referer + Cookie 从 bilivideo CDN 拉音视频流（比在标签页里
 *      读 Blob 稳，也不吃浏览器内存）
 *   2. 调本机 ffmpeg 用 -c copy 无损拼成 mp4（不重新编码，几秒完成）
 *   3. 成品直接落到 D:\bilidownload，临时文件自动清掉
 *
 * 监听：http://127.0.0.1:8765 （只绑回环地址，外网访问不到）
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const VERSION = '1.0.0';
const PORT = 8765;
const HOST = '127.0.0.1';
const OUT_DIR = 'D:\\bilidownload';
const TMP_DIR = path.join(OUT_DIR, '.tmp');
const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'helper.log');
const PID_FILE = path.join(__dirname, 'helper.pid');
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ---------------- 日志 ---------------- */

function log(...args) {
  const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 19) + '] ' + args.join(' ');
  console.log(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const st = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : null;
    if (st && st.size > 2 * 1024 * 1024) fs.truncateSync(LOG_FILE, 0);
    fs.appendFileSync(LOG_FILE, line + os.EOL);
  } catch (e) {
    /* 日志写不进去不影响主流程 */
  }
}

/* 兜底：任何未捕获异常都写进日志，别让服务静默退出 */
process.on('unhandledRejection', (e) => log('未处理的 Promise 异常：' + ((e && e.stack) || e)));
process.on('uncaughtException', (e) => log('未捕获异常：' + ((e && e.stack) || e)));

/* ---------------- 找 ffmpeg ---------------- */

function findFfmpeg() {
  const cands = [];
  const add = (p) => p && cands.push(p);
  const local = process.env.LOCALAPPDATA;
  if (local) {
    const base = path.join(local, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const dir of fs.readdirSync(base)) {
        if (!/^Gyan\.FFmpeg/i.test(dir)) continue;
        const pkg = path.join(base, dir);
        for (const v of fs.readdirSync(pkg)) {
          add(path.join(pkg, v, 'bin', 'ffmpeg.exe'));
        }
      }
    } catch (e) { /* 没装 winget 版就跳过 */ }
  }
  add('C:\\ffmpeg\\bin\\ffmpeg.exe');
  add('C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe');
  add('C:\\Program Files (x86)\\ffmpeg\\bin\\ffmpeg.exe');
  add(path.join(__dirname, 'ffmpeg.exe'));
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  return 'ffmpeg'; // 退回 PATH
}

const FFMPEG = findFfmpeg();

function probeFfmpeg() {
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, ['-version'], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.on('error', () => resolve(false));
    p.on('close', (code) => resolve(code === 0 && /ffmpeg version/i.test(out)));
  });
}

/* ---------------- 小工具 ---------------- */

function cleanName(s) {
  let t = String(s || '视频')
    .replace(/[\\/:*?"<>|\u0000-\u001f\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110)
    .replace(/[. ]+$/, '');
  return t || '视频';
}

async function uniquePath(dir, name, ext) {
  let p = path.join(dir, name + ext);
  let i = 1;
  for (;;) {
    try {
      await fsp.access(p);
      i += 1;
      p = path.join(dir, name + ' (' + i + ')' + ext);
    } catch (e) {
      return p;
    }
  }
}

function fmtSize(b) {
  if (!b) return '0 B';
  if (b > 1 << 30) return (b / (1 << 30)).toFixed(2) + ' GB';
  if (b > 1 << 20) return (b / (1 << 20)).toFixed(1) + ' MB';
  return Math.round(b / 1024) + ' KB';
}

function json(res, data, code) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(code || 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store'
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('请求体太大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

/* ---------------- 任务表 ---------------- */

const jobs = new Map();
const MAX_KEEP = 40;

function newJobId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function publicJob(j) {
  return {
    id: j.id,
    title: j.title,
    kind: j.kind,
    state: j.state,
    phase: j.phase,
    percent: Math.round(j.percent * 10) / 10,
    got: j.got,
    total: j.total,
    gotText: fmtSize(j.got),
    totalText: j.total ? fmtSize(j.total) : '',
    speedText: j.speed ? fmtSize(j.speed) + '/s' : '',
    out: j.out,
    size: j.size || 0,
    sizeText: j.size ? fmtSize(j.size) : '',
    error: j.error,
    elapsed: Math.round(((j.endedAt || Date.now()) - j.startedAt) / 100) / 10
  };
}

function trimJobs() {
  if (jobs.size <= MAX_KEEP) return;
  const done = [...jobs.values()].filter((j) => j.state !== 'running').sort((a, b) => a.startedAt - b.startedAt);
  while (jobs.size > MAX_KEEP && done.length) jobs.delete(done.shift().id);
}

/* ---------------- 下载 ---------------- */

const UA_HEADERS_BASE = {
  'accept': '*/*',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'origin': 'https://www.bilibili.com'
};

/* 从 URL 列表里依次尝试，成功一个就返回；失败抛最后一个错误 */
async function fetchToFile(urls, headers, dest, onProgress) {
  let lastErr = null;
  for (const url of urls) {
    if (!url) continue;
    try {
      return await fetchOne(url, headers, dest, onProgress);
    } catch (e) {
      lastErr = e;
      onProgress && onProgress(0, 0, true);
      try { await fsp.unlink(dest); } catch (e2) { /* ignore */ }
    }
  }
  throw lastErr || new Error('没有可用的下载地址');
}

async function fetchOne(url, headers, dest, onProgress) {
  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error('CDN 返回 HTTP ' + res.status);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('text/html')) {
    throw new Error('CDN 拒绝了请求（403），可能链接已过期，请刷新页面重新解析');
  }
  const total = Number(res.headers.get('content-length') || 0);
  const reader = res.body.getReader();
  const ws = fs.createWriteStream(dest);
  let got = 0;
  let lastTick = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      got += step.value.length;
      if (!ws.write(Buffer.from(step.value))) {
        await new Promise((r) => ws.once('drain', r));
      }
      const now = Date.now();
      if (now - lastTick > 200) {
        lastTick = now;
        onProgress && onProgress(got, total, false);
      }
    }
  } finally {
    await new Promise((r) => ws.end(r));
  }
  onProgress && onProgress(got, total || got, false);
  if (!got) throw new Error('CDN 返回了空内容');
  return { got, total: total || got, type: ct };
}

/* ---------------- ffmpeg ---------------- */

function runFfmpeg(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 8000) err = err.slice(-8000);
    });
    const timer = setTimeout(() => {
      try { p.kill(); } catch (e) { /* ignore */ }
      reject(new Error('ffmpeg 超时（' + Math.round(timeoutMs / 1000) + ' 秒）'));
    }, timeoutMs || 20 * 60 * 1000);
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error('无法启动 ffmpeg：' + e.message));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      const tail = err.trim().split(/\r?\n/).slice(-4).join(' | ');
      reject(new Error('ffmpeg 失败（退出码 ' + code + '）：' + tail));
    });
  });
}

async function mergeTo(vPath, aPath, outPath, audioIsFlac) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', vPath,
    '-i', aPath,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c', 'copy'
  ];
  // FLAC 塞进 mp4 不标准，ffmpeg 会拒绝；只把音轨转成 AAC，画面仍然直接复制
  if (audioIsFlac) args.push('-c:a', 'aac', '-b:a', '320k');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
}

async function concatTo(parts, outPath) {
  const listFile = path.join(TMP_DIR, 'concat-' + Date.now() + '.txt');
  const body = parts.map((p) => "file '" + p.replace(/'/g, "'\\''").replace(/\\/g, '/') + "'").join('\n');
  await fsp.writeFile(listFile, body, 'utf8');
  try {
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', outPath]);
  } finally {
    try { await fsp.unlink(listFile); } catch (e) { /* ignore */ }
  }
}

/* ---------------- 任务执行 ---------------- */

function createJob(body) {
  const job = {
    id: newJobId(),
    title: cleanName(body.title),
    kind: body.kind || 'mp4',
    state: 'running',
    phase: '准备中',
    percent: 0,
    got: 0,
    total: 0,
    speed: 0,
    out: null,
    size: 0,
    error: null,
    startedAt: Date.now(),
    endedAt: 0
  };
  jobs.set(job.id, job);
  trimJobs();
  runJob(job, body).catch((e) => {
    job.state = 'error';
    job.phase = '失败';
    job.error = (e && e.message) || String(e);
    job.endedAt = Date.now();
    log('#' + job.id + ' 失败：' + job.error);
  });
  return job;
}

async function runJob(job, b) {
  await fsp.mkdir(OUT_DIR, { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });

  const headers = Object.assign({}, UA_HEADERS_BASE, {
    'user-agent': b.ua || DEFAULT_UA,
    'referer': b.referer || 'https://www.bilibili.com/'
  });
  if (b.cookies) headers['cookie'] = b.cookies;

  const urlsOf = (o) => {
    if (!o) return [];
    if (typeof o === 'string') return [o];
    if (Array.isArray(o.urls)) return o.urls.filter(Boolean);
    const arr = [];
    if (o.url) arr.push(o.url);
    (o.backups || []).forEach((u) => u && arr.push(u));
    return arr.filter(Boolean);
  };

  const vUrls = urlsOf(b.video);
  const aUrls = urlsOf(b.audio);
  const tracker = {
    v: { got: 0, total: 0 },
    a: { got: 0, total: 0 },
    t0: Date.now()
  };
  const tick = () => {
    const got = tracker.v.got + tracker.a.got;
    const total = tracker.v.total + tracker.a.total;
    job.got = got;
    job.total = total;
    job.percent = total ? Math.min(99, (got / total) * 100) : 0;
    const sec = (Date.now() - tracker.t0) / 1000;
    job.speed = sec > 0.5 ? got / sec : 0;
  };

  log('#' + job.id + ' 开始 ' + job.kind + ' 《' + job.title + '》');

  /* 弹幕：单文件直接落盘 */
  if (job.kind === 'danmaku') {
    job.phase = '下载弹幕';
    const out = await uniquePath(OUT_DIR, job.title + '_弹幕', '.xml');
    await fetchToFile(vUrls, headers, out, (got, total) => {
      tracker.v.got = got;
      tracker.v.total = total;
      tick();
    });
    job.phase = '完成';
    return finish(job, out);
  }

  /* 已经是合并好的 mp4（durl） */
  if (job.kind === 'durl') {
    if (!vUrls.length) throw new Error('没有可用的 MP4 地址');
    if (vUrls.length === 1) {
      job.phase = '下载 MP4';
      const out = await uniquePath(OUT_DIR, job.title, '.mp4');
      await fetchToFile(vUrls, headers, out, (got, total) => {
        tracker.v.got = got;
        tracker.v.total = total;
        tick();
      });
      job.phase = '完成';
      return finish(job, out);
    }
    job.phase = '下载分段 1/' + vUrls.length;
    const parts = [];
    for (let i = 0; i < vUrls.length; i++) {
      const part = path.join(TMP_DIR, job.id + '-seg' + i);
      job.phase = '下载分段 ' + (i + 1) + '/' + vUrls.length;
      await fetchToFile([vUrls[i]], headers, part, (got, total) => {
        tracker.v.got = got;
        tracker.v.total = total;
        tick();
      });
      parts.push(part);
    }
    job.phase = '合并分段';
    job.percent = 99;
    const out = await uniquePath(OUT_DIR, job.title, '.mp4');
    await concatTo(parts, out);
    await Promise.all(parts.map((p) => fsp.unlink(p).catch(() => {})));
    job.phase = '完成';
    return finish(job, out);
  }

  /* 只下视频流 / 只下音频流 */
  if (job.kind === 'video' || job.kind === 'audio') {
    const isVideo = job.kind === 'video';
    const urls = isVideo ? vUrls : aUrls;
    if (!urls.length) throw new Error(isVideo ? '没有视频流地址' : '没有音频流地址');
    const tmp = path.join(TMP_DIR, job.id + (isVideo ? '-v.m4s' : '-a.m4s'));
    job.phase = isVideo ? '下载视频流' : '下载音频流';
    await fetchToFile(urls, headers, tmp, (got, total) => {
      if (isVideo) { tracker.v.got = got; tracker.v.total = total; }
      else { tracker.a.got = got; tracker.a.total = total; }
      tick();
    });
    const out = await uniquePath(OUT_DIR, job.title + (isVideo ? '_视频流' : '_音频流'), '.m4s');
    await fsp.rename(tmp, out);
    job.phase = '完成';
    return finish(job, out);
  }

  /* 默认：视频 + 音频 → mp4 */
  if (!vUrls.length) throw new Error('没有视频流地址');
  if (!aUrls.length) throw new Error('没有音频流地址（该视频可能没有独立音轨）');

  const vPath = path.join(TMP_DIR, job.id + '-v.m4s');
  const aPath = path.join(TMP_DIR, job.id + '-a.m4s');

  job.phase = '下载视频流 + 音频流';
  await Promise.all([
    fetchToFile(vUrls, headers, vPath, (got, total) => {
      tracker.v.got = got;
      tracker.v.total = total;
      tick();
    }),
    fetchToFile(aUrls, headers, aPath, (got, total) => {
      tracker.a.got = got;
      tracker.a.total = total;
      tick();
    })
  ]);

  job.phase = '合成 MP4';
  job.percent = 99;
  const out = await uniquePath(OUT_DIR, job.title, '.mp4');
  const audioIsFlac = !!(b.audio && (b.audio.id === 'flac' || b.audio.flac));
  await mergeTo(vPath, aPath, out, audioIsFlac);

  await fsp.unlink(vPath).catch(() => {});
  await fsp.unlink(aPath).catch(() => {});

  job.phase = '完成';
  return finish(job, out);
}

async function finish(job, out) {
  job.out = out;
  job.state = 'done';
  job.percent = 100;
  job.endedAt = Date.now();
  try {
    const st = await fsp.stat(out);
    job.size = st.size;
  } catch (e) { /* ignore */ }
  log('#' + job.id + ' 完成 → ' + out + '（' + fmtSize(job.size) + '，' +
    ((job.endedAt - job.startedAt) / 1000).toFixed(1) + ' 秒）');
}

/* ---------------- 看门狗：兜底合成 ----------------
 * 老版本扩展（v1.2.x）只把两路流下到浏览器下载目录的 BiliDownload\<标题>\，
 * 自己不会合并。这里盯着这些目录，发现成对的 *_video.m4s / *_audio.m4s
 * 就把它们合成到 D:\bilidownload 并清掉临时文件。
 * 新版本扩展直接把任务交给 /job，不经过这里，所以两者不冲突。
 */

const WATCH_DIRS = [
  'D:\\下载\\BiliDownload',
  'C:\\下载\\BiliDownload',
  path.join(os.homedir(), 'Downloads', 'BiliDownload'),
  path.join(os.homedir(), '下载', 'BiliDownload')
];

const sizeMemo = new Map(); // 文件路径 -> 上次看到的「路径+尺寸」签名

function walkM4s(dir, out, depth) {
  if (depth > 4) return;
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const it of items) {
    const full = path.join(dir, it.name);
    if (it.isDirectory()) {
      if (it.name === '.tmp') continue;
      walkM4s(full, out, depth + 1);
    } else if (/\.m4s$/i.test(it.name)) {
      try { out.push({ path: full, size: fs.statSync(full).size }); } catch (e) { /* ignore */ }
    }
  }
}

async function scanOnce() {
  const files = [];
  for (const dir of WATCH_DIRS) {
    try { if (!fs.existsSync(dir)) continue; } catch (e) { continue; }
    walkM4s(dir, files, 0);
  }
  if (!files.length) return;

  // 按「去掉 _video/_audio 后缀」归组
  const groups = new Map();
  for (const f of files) {
    const m = path.basename(f.path).match(/^(.*)_(video|audio)\.m4s$/i);
    if (!m) continue;
    const key = path.join(path.dirname(f.path), m[1]);
    const g = groups.get(key) || { base: m[1], dir: path.dirname(f.path), v: null, a: null };
    if (m[2].toLowerCase() === 'video') g.v = f; else g.a = f;
    groups.set(key, g);
  }

  for (const g of groups.values()) {
    if (!g.v || !g.a) continue;
    // 两轮扫描尺寸不变才动手，避免合成正在下载的文件
    const sig = g.v.path + '|' + g.v.size + '|' + g.a.path + '|' + g.a.size;
    const prev = sizeMemo.get(g.v.path);
    sizeMemo.set(g.v.path, sig);
    if (prev !== sig) continue;
    if (!g.v.size || !g.a.size) continue;

    try {
      await fsp.mkdir(OUT_DIR, { recursive: true });
      const out = await uniquePath(OUT_DIR, g.base, '.mp4');
      log('看门狗：发现成对流，开始合成 ' + g.base);
      await mergeTo(g.v.path, g.a.path, out, false);
      await fsp.unlink(g.v.path).catch(() => {});
      await fsp.unlink(g.a.path).catch(() => {});
      try {
        if (!fs.readdirSync(g.dir).length) fs.rmdirSync(g.dir);
      } catch (e) { /* ignore */ }
      const st = await fsp.stat(out);
      log('看门狗：完成 → ' + out + '（' + fmtSize(st.size) + '）');
    } catch (e) {
      log('看门狗：合成失败（' + g.base + '）：' + e.message + '，原文件保留');
      sizeMemo.delete(g.v.path);
    }
  }
}

/* 只用轮询，不用 fs.watch —— Windows 上目录被删时 fs.watch 会在 libuv 层炸掉进程，
 * 而这里扫的量很小（每个目录通常只有 0~2 个子目录），6 秒一轮完全不心疼。
 */
function startWatcher() {
  const tick = () => {
    scanOnce().catch((e) => log('看门狗扫描出错：' + ((e && e.message) || e)));
  };
  setTimeout(tick, 3000);
  setInterval(tick, 6000);
  log('看门狗已启动，每 6 秒扫描：' + WATCH_DIRS.join('、'));
}

/* ---------------- 打开文件夹 ---------------- */

function openInExplorer(target) {
  const p = target || OUT_DIR;
  const isFile = fs.existsSync(p) && fs.statSync(p).isFile();
  const args = isFile ? ['/select,' + p] : [p];
  try {
    spawn('explorer.exe', args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return true;
  } catch (e) {
    return false;
  }
}

/* ---------------- HTTP ---------------- */

let lastSwVersion = '';

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-private-network', 'true');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  try {
    if (u.pathname === '/ping') {
      if (u.searchParams.get('from') === 'sw') {
        const v = u.searchParams.get('v') || '?';
        if (lastSwVersion !== v) {
          lastSwVersion = v;
          log('扩展后台已连接（v' + v + '）');
        }
      }
      return json(res, {
        ok: true,
        app: 'bili-helper',
        version: VERSION,
        outDir: OUT_DIR,
        ffmpeg: FFMPEG,
        pid: process.pid,
        jobs: jobs.size
      });
    }

    if (u.pathname === '/job' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body || (!body.video && !body.audio)) return json(res, { ok: false, error: '缺少流地址' }, 400);
      const job = createJob(body);
      return json(res, { ok: true, id: job.id });
    }

    if (u.pathname === '/job' && req.method === 'GET') {
      const id = u.searchParams.get('id');
      const job = jobs.get(id);
      if (!job) return json(res, { ok: false, error: '任务不存在（服务可能重启过）' }, 404);
      return json(res, { ok: true, job: publicJob(job) });
    }

    if (u.pathname === '/jobs') {
      return json(res, { ok: true, jobs: [...jobs.values()].reverse().map(publicJob) });
    }

    if (u.pathname === '/open' && req.method === 'POST') {
      const body = await readJson(req);
      return json(res, { ok: openInExplorer(body.path) });
    }

    if (u.pathname === '/shutdown') {
      json(res, { ok: true });
      log('收到 shutdown，退出');
      setTimeout(() => process.exit(0), 200);
      return;
    }

    return json(res, { ok: false, error: '未知接口 ' + u.pathname }, 404);
  } catch (e) {
    log('请求出错：' + ((e && e.message) || e));
    return json(res, { ok: false, error: (e && e.message) || String(e) }, 500);
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log('端口 ' + PORT + ' 已被占用，可能已经有一个实例在跑，本实例退出');
    process.exit(0);
  }
  log('服务错误：' + e.message);
  process.exit(1);
});

/* 退出时清掉 pid 文件（service.cmd stop 靠它兜底杀进程） */
process.on('exit', () => {
  try {
    if (fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(PID_FILE);
  } catch (e) { /* ignore */ }
});

server.listen(PORT, HOST, async () => {
  try { fs.writeFileSync(PID_FILE, String(process.pid)); } catch (e) { /* ignore */ }
  const ok = await probeFfmpeg();
  log('服务已启动 http://' + HOST + ':' + PORT + ' | 输出目录 ' + OUT_DIR + ' | ffmpeg ' +
    (ok ? FFMPEG : '未找到（只会下载不会合并）') + ' | node ' + process.version);
  startWatcher();
});
