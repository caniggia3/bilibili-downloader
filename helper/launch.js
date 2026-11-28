/* 启动器：把真正的服务进程以「无控制台」方式拉起来，然后自己退出。
 * 计划任务指向这个文件，登录时最多闪一下窗口（<0.3s），服务本体完全静默。
 */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');

const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  cwd: __dirname,
  detached: true,
  stdio: 'ignore',
  windowsHide: true
});
child.unref();
