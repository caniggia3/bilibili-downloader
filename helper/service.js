/* B站下载助手 · 本地服务控制器
 * ------------------------------------------------------------------
 * 用法（双击 service.cmd 看状态，或命令行带参数）：
 *   service.cmd install        装好开机自启并立刻启动（推荐，只需一次）
 *   service.cmd start          启动
 *   service.cmd stop           停止
 *   service.cmd restart        重启
 *   service.cmd status         状态 / 进程号 / 端口
 *   service.cmd log            看最近 40 行日志
 *   service.cmd open           打开成品目录 D:\bilidownload
 *   service.cmd autostart on|off   开机自启开关
 *   service.cmd uninstall      取消自启并停止
 *
 * 常驻的是 server.js，由 Windows 计划任务 "BiliDownloadHelper" 拉起
 * （登录时自动启动、隐藏窗口、不需要管理员权限）。本脚本执行完就退出。
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const DIR = __dirname;
const PORT = 8765;
const HOST = '127.0.0.1';
const PID_FILE = path.join(DIR, 'helper.pid');
const LOG_FILE = path.join(DIR, 'logs', 'helper.log');
const OUT_DIR = 'D:\\bilidownload';
const TASK_NAME = 'BiliDownloadHelper';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'BiliDownloadHelper';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 基础探测 ---------------- */

function request(method, p, body, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: HOST, port: PORT, path: p, method, timeout },
      (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          try { resolve(JSON.parse(buf)); } catch (e) { resolve(null); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

const ping = () => request('GET', '/ping');

function readPid() {
  try {
    const n = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    return Number.isFinite(n) ? n : null;
  } catch (e) {
    return null;
  }
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function tail(n) {
  try {
    return fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean).slice(-n);
  } catch (e) {
    return [];
  }
}

/* 跑一条命令，失败不抛，返回 {ok, out} */
function run(cmd, args) {
  try {
    const out = execFileSync(cmd, args, { encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out: out.toString('utf8') };
  } catch (e) {
    const o = e.stdout ? e.stdout.toString('utf8') : '';
    return { ok: false, out: o + (e.stderr ? e.stderr.toString('utf8') : '') };
  }
}

function taskExists() {
  return run('schtasks', ['/Query', '/TN', TASK_NAME]).ok;
}

function taskState() {
  const r = run('schtasks', ['/Query', '/TN', TASK_NAME, '/FO', 'LIST']);
  if (!r.ok) return '';
  const line = r.out.split(/\r?\n/).find((l) => /Status|状态/i.test(l));
  return line ? line.split(':').pop().trim() : 'registered';
}

function autostartInfo() {
  if (taskExists()) return '已开启（计划任务 ' + TASK_NAME + '，登录时隐藏启动）';
  const r = run('reg', ['query', RUN_KEY, '/v', RUN_NAME]);
  if (r.ok) return '已开启（注册表 Run 项）';
  return '未开启';
}

/* ---------------- 计划任务 ---------------- */

function taskXml() {
  const domain = process.env.USERDOMAIN || os.hostname();
  const user = process.env.USERNAME || os.userInfo().username;
  const full = domain + '\\' + user;
  const node = path.join(DIR, 'node.exe');
  const launch = path.join(DIR, 'launch.js');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>BiliHelper - local download/merge service (127.0.0.1:8765)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${full}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${full}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${node}</Command>
      <Arguments>"${launch}"</Arguments>
      <WorkingDirectory>${DIR}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function installTask() {
  const xmlPath = path.join(os.tmpdir(), 'bilihelper-task.xml');
  const body = '\ufeff' + taskXml();
  fs.writeFileSync(xmlPath, Buffer.from(body, 'utf16le'));
  const r = run('schtasks', ['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F']);
  try { fs.unlinkSync(xmlPath); } catch (e) { /* ignore */ }
  if (r.ok) {
    // 计划任务已接管，清掉旧的注册表 Run 项，避免登录时起两份
    run('reg', ['delete', RUN_KEY, '/v', RUN_NAME, '/f']);
    return true;
  }
  // 兜底：写注册表 Run 项（同样不需要管理员）
  const node = fs.existsSync(path.join(DIR, 'node.exe')) ? path.join(DIR, 'node.exe') : process.execPath;
  const value = '"' + node + '" "' + path.join(DIR, 'launch.js') + '"';
  const rr = run('reg', ['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', value, '/f']);
  return rr.ok;
}

function removeTask() {
  let done = false;
  if (taskExists()) done = run('schtasks', ['/Delete', '/TN', TASK_NAME, '/F']).ok || done;
  run('reg', ['delete', RUN_KEY, '/v', RUN_NAME, '/f']);
  return done || !taskExists();
}

/* ---------------- 命令 ---------------- */

async function status() {
  const info = await ping();
  const pid = readPid();
  if (info && info.ok) {
    console.log('状态    : 运行中');
    console.log('地址    : http://' + HOST + ':' + PORT + '  (只绑本机，外网访问不到)');
    console.log('进程号  : ' + info.pid);
    console.log('输出目录: ' + info.outDir);
    console.log('ffmpeg  : ' + (info.ffmpeg && !/未找到/.test(info.ffmpeg) ? info.ffmpeg : '未找到（只能下载不能合并）'));
    console.log('进行中  : ' + (info.jobs || 0) + ' 个任务');
    console.log('开机自启: ' + autostartInfo());
    return 0;
  }
  console.log('状态    : 未运行');
  if (pid && alive(pid)) {
    console.log('注意    : helper.pid 指向 ' + pid + '，但端口没响应，可能卡住了');
    console.log('          执行 service.cmd restart 可以强制重来');
  }
  console.log('开机自启: ' + autostartInfo());
  console.log('');
  console.log('启动    : service.cmd start');
  console.log('看日志  : service.cmd log');
  return 1;
}

async function start() {
  const info = await ping();
  if (info && info.ok) {
    console.log('已经在运行了（进程号 ' + info.pid + '），不用重复启动。');
    return 0;
  }

  // 优先用计划任务拉起：进程归 Windows 任务计划程序管，
  // 不挂在任何终端/命令行窗口下，关掉窗口也不影响。
  if (taskExists()) {
    run('schtasks', ['/Run', '/TN', TASK_NAME]);
  } else {
    const child = spawn(process.execPath, [path.join(DIR, 'server.js')], {
      cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true
    });
    child.unref();
  }

  for (let i = 0; i < 48; i++) {
    await sleep(250);
    const p = await ping();
    if (p && p.ok) {
      console.log('已启动。进程号 ' + p.pid + '，输出目录 ' + p.outDir);
      return 0;
    }
  }
  console.log('启动失败：12 秒内没等到端口 ' + PORT + ' 响应。');
  console.log('排查：service.cmd log，或双击 start-visible.cmd 用窗口方式跑看报错。');
  return 1;
}

async function stop() {
  const info = await ping();
  const pid = (info && info.ok && info.pid) || readPid();

  if (!info && !(pid && alive(pid))) {
    console.log('本来就没在运行。');
    return 0;
  }

  if (info && info.ok) {
    await request('POST', '/shutdown', {}, 2000);
    for (let i = 0; i < 20; i++) {
      await sleep(200);
      if (!(await ping())) break;
    }
  }

  if (pid && alive(pid)) {
    run('taskkill', ['/PID', String(pid), '/T', '/F']);
    await sleep(400);
  }

  const still = await ping();
  if (still) {
    console.log('停止失败：端口 ' + PORT + ' 仍有响应（进程号 ' + still.pid + '）。');
    console.log('可以在任务管理器里结束这个 node.exe，或者重启电脑。');
    return 1;
  }
  console.log('已停止。下载中的任务会中断，已下的部分留在 ' + OUT_DIR + '\\.tmp');
  return 0;
}

async function restart() {
  await stop();
  await sleep(600);
  return start();
}

async function install() {
  if (!installTask()) {
    console.log('自启注册失败。可以手动把 start-hidden.vbs 的快捷方式放进 shell:startup。');
    return 1;
  }
  console.log('开机自启已装好（计划任务 ' + TASK_NAME + '，登录时隐藏启动，不需要管理员）。');
  return start();
}

async function uninstall() {
  await stop();
  if (!removeTask()) {
    console.log('自启项删除失败，去「任务计划程序」里手动删掉 ' + TASK_NAME + '。');
    return 1;
  }
  console.log('自启已取消。');
  return 0;
}

function showLog() {
  const lines = tail(40);
  if (!lines.length) {
    console.log('还没有日志：' + LOG_FILE);
    return 0;
  }
  console.log('=== ' + LOG_FILE + '（最近 ' + lines.length + ' 行）===');
  lines.forEach((l) => console.log(l));
  return 0;
}

async function openDir() {
  const info = await ping();
  if (info && info.ok) {
    await request('POST', '/open', { path: OUT_DIR }, 2000);
    console.log('已打开 ' + OUT_DIR);
    return 0;
  }
  console.log('服务没在运行，直接打开目录。');
  spawn('explorer.exe', [OUT_DIR], { detached: true, stdio: 'ignore' }).unref();
  return 0;
}

function setAutostart(on) {
  if (on) {
    if (installTask()) {
      console.log('已开启开机自启（计划任务 ' + TASK_NAME + '）。');
      return 0;
    }
    console.log('开启失败：schtasks 和注册表都被拒绝。');
    return 1;
  }
  if (removeTask()) {
    console.log('已关闭开机自启。');
    return 0;
  }
  console.log('关闭失败，去「任务计划程序」里手动删掉 ' + TASK_NAME + '。');
  return 1;
}

/* ---------------- 入口 ---------------- */

async function main() {
  const cmd = (process.argv[2] || 'status').toLowerCase();
  const arg = (process.argv[3] || '').toLowerCase();

  switch (cmd) {
    case 'install': return install();
    case 'uninstall': return uninstall();
    case 'start': return start();
    case 'stop': return stop();
    case 'restart': return restart();
    case 'status': case 'st': return status();
    case 'log': case 'logs': return showLog();
    case 'open': return openDir();
    case 'autostart':
      if (arg === 'on' || arg === '1') return setAutostart(true);
      if (arg === 'off' || arg === '0') return setAutostart(false);
      console.log('用法：service.cmd autostart on|off');
      return 1;
    default:
      console.log('未知命令：' + cmd);
      console.log('可用：install / start / stop / restart / status / log / open / autostart on|off / uninstall');
      return 1;
  }
}

main().then((code) => process.exit(code)).catch((e) => {
  console.log('出错：' + ((e && e.message) || e));
  process.exit(1);
});
