# 更新日志

## 1.3.1 — 2026-11-29

**服务不再依附任何终端，随时可启停。**

- 新增 `helper/service.js` + `service.cmd`：`install / start / stop / restart / status / log / open / autostart on|off / uninstall`
- 新增 `install.cmd`（双击 = 装自启 + 启动）、`stop.cmd`（双击 = 停止）
- 自启改为 `schtasks /Create /XML` 导入计划任务：登录触发 + `Hidden` + `LeastPrivilege`，
  **不需要管理员权限**，登录不闪窗；注册表 Run 项降级为兜底
- 启动统一走 `schtasks /Run`，服务进程归任务计划程序管，关掉命令行 / 编辑器不会连带杀掉
- `server.js` 启动写 `helper.pid`、退出自动删；`stop` 先优雅 `POST /shutdown`，再按 pid `taskkill`
- `install-autostart.cmd` / `uninstall-autostart.cmd` 保留为兼容入口，内部转调 `service.cmd`

## 1.3.0 — 2026-11-29

**新增本地合成服务，下载完直接拿到 mp4。**

- 新增 `bili-helper`：只监听 `127.0.0.1:8765` 的 Node 服务，负责下载两路流并调用本机 ffmpeg
  用 `-c copy` 无损合成，成品固定写 `D:\bilidownload`
- 扩展改为「提交任务 + 轮询进度」，面板新增进度条、速度、合成阶段、`打开文件夹` 按钮
- 输出目录固定 `D:\bilidownload`，同名文件自动 `标题 (2).mp4`
- 主按钮改为「下载 MP4」，`只下视频流` / `只下音频流` / `弹幕` 保留
- 新增看门狗：服务轮询浏览器下载目录，成对的 `*_video.m4s` + `*_audio.m4s` 自动合成并清理
- 工具栏弹窗显示本地服务状态（运行中 / 未启动）
- 流地址增加 `backupUrl` 备用地址，主地址失败自动切换
- Hi-Res（FLAC）音轨自动转 AAC 320k 以保证 mp4 兼容性
- 移除无用的 `declarativeNetRequest` 权限与规则（对下载器发起的请求无效）
- 本地服务未启动时仍可退回「页面抓流 → 浏览器下载」的老路径

## 1.2.0 — 2026-11-23

- 修复直链下载 403：`chrome.downloads` 带不上 Referer，改为在页面上下文 `fetch` 成 Blob 再交给下载器
- 进度回传改为流式 `getReader()`，下载时能看到实时百分比
- 支持弹幕 XML 下载

## 1.0.0 — 2026-11-23

- 从零重写的 MV3 版本：WBI 签名、DASH 流解析、清晰度/音轨选择、番剧与分 P 支持
