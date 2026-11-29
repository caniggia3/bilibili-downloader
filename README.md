# B站视频下载助手

在 B 站视频页 / 番剧页一键下载，音视频**自动用本机 ffmpeg 无损合成 mp4**，成品固定存到 `D:\bilidownload`，不用再手动跑合并脚本。

- 扩展版本：**1.3.0**（Manifest V3）
- 本地服务：`bili-helper`，只监听 `127.0.0.1:8765`
- 平台：Windows（依赖本机 ffmpeg + Node.js）

---

## 特性

| | |
| --- | --- |
| 清晰度可选 | 8K / 4K / HDR / 杜比视界 / 1080P60 / 1080P+ / 1080P …（取决于账号权限） |
| 音频可选 | 132k / 192k / Hi-Res 无损（FLAC 会自动转 AAC 塞进 mp4） |
| 自动合成 | 服务下载两路流后 `ffmpeg -c copy` 直接拼接，**不重新编码，画质不掉**，几秒钟完成 |
| 固定目录 | 成品固定写 `D:\bilidownload`，同名自动 `标题 (2).mp4`，不覆盖 |
| 实时进度 | 面板显示下载百分比、速度、「合成 MP4」阶段 |
| 弹幕 | 可选下载弹幕 XML，与视频放同一目录 |
| 兜底 | 本地服务没启动时，退回浏览器下载原始流（可在服务起来后由看门狗自动合并） |

## 为什么需要两个部分

```
┌─────────────────────────┐        ┌──────────────────────────┐
│ Chrome 扩展              │        │ bili-helper（本地服务）    │
│                          │        │ 127.0.0.1:8765            │
│ bridge.js  页面上下文     │        │                          │
│  ├ WBI 签名              │        │  ├ 带 UA+Referer 拉流     │
│  └ playurl → 流地址      │        │  ├ ffmpeg -c copy 合成    │
│ content.js  悬浮面板      │  HTTP  │  └ 写 D:\bilidownload     │
│  └ 提交任务 / 轮询进度 ───┼───────▶│                          │
└─────────────────────────┘        └──────────────────────────┘
```

两个硬约束决定了必须这么拆：

1. **扩展无法指定下载的绝对路径。** `chrome.downloads.download` 的 `filename` 只能是相对浏览器下载目录的路径，带盘符或 `..` 会被直接拒绝。
2. **扩展无法调用本机 ffmpeg。** 浏览器里合并需要 ffmpeg.wasm + SharedArrayBuffer，而 B 站页面没有跨源隔离，跑不起来。

所以：扩展只负责解析流地址和展示界面，下载与合并交给本机的小服务。

## 安装

详细步骤见 [docs/install.md](docs/install.md)，这里是速览。

### 1. 准备本地服务

需要 **Node.js 18+**（推荐 22）和 **ffmpeg**（在 PATH 里，或用 winget 装的版本，服务会自动找）。

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
```

把 `helper/` 目录放到任意位置（例如 `C:\bili-helper`），双击 `install.cmd`：
它会注册登录自启（Windows 计划任务 `BiliDownloadHelper`，隐藏窗口、不需要管理员）并立刻把服务拉起来。

验证：

```powershell
helper\service.cmd status
# 状态    : 运行中
# 地址    : http://127.0.0.1:8765  (只绑本机，外网访问不到)
# 进程号  : 12345
# 输出目录: D:\bilidownload

curl http://127.0.0.1:8765/ping
# {"ok":true,"app":"bili-helper","version":"1.0.0","outDir":"D:\\bilidownload",...}
```

### 日常管理

服务本体是 `server.js`，由 Windows 计划任务拉起，**不挂在任何命令行窗口下** —— 关掉终端、
关掉编辑器、注销工具都不会影响它。想停就停：

```text
双击 stop.cmd                 停止（双击即可）
双击 service.cmd              看状态
service.cmd start             启动
service.cmd stop              停止
service.cmd restart           重启
service.cmd log               看最近 40 行日志
service.cmd open              打开 D:\bilidownload
service.cmd autostart on|off  开机自启开关
service.cmd uninstall         取消自启 + 停止
```

> 自启走的是 `schtasks /Create /XML` 导入的计划任务（登录触发 + `Hidden` + `LeastPrivilege`），
> 普通用户权限就能注册，登录时不闪窗；注册表 Run 项作为兜底保留。
> `launch.js` 以无控制台方式拉起 `server.js` 再自己退出，不会留黑框。

### 2. 安装扩展

**方式一（推荐）：加载已解压的扩展**

1. 下载本仓库，或解压 `dist/bilibili-downloader-1.3.0.zip`
2. 打开 `chrome://extensions/`，右上角开启「开发者模式」
3. 点「加载已解压的扩展程序」，选中 `extension/`（或解压出来的文件夹）
4. 扩展 ID 由路径决定，会显示在卡片上

**方式二：CRX**

`dist/bilibili-downloader-1.3.0.crx`（自签名，ID `oimakfjinjijifamoejhhplhddjanama`）
把文件拖进 `chrome://extensions/` 即可。

> ⚠️ Chrome 官方版对「非应用商店来源」的 CRX 有限制，Windows 上拖入可能报
> `CRX_REQUIRED_PROOF_MISSING` / 「无法添加此扩展程序」。这是 Chrome 的策略，不是包的问题。
> 遇到就用方式一；Edge / Brave 等 Chromium 一般可以直接装。

## 使用

1. 打开任意视频页 `www.bilibili.com/video/BV...` 或番剧页
2. 右下角出现粉色「⬇ 下载」按钮，点开面板
3. 选清晰度和音频码率，点「**下载 MP4**」
4. 面板实时显示进度 → 合成完成 → 提示「已存到 D:\bilidownload\标题.mp4」
5. 点「打开文件夹」直接定位到文件

其他按钮：`只下视频流` / `只下音频流`（存 `.m4s`）、`弹幕`（存 `.xml`）、`重新获取`（重新解析流）。

调试：视频页 URL 后加 `?bili_dl_test=1` 打开会自动跑一次下载，用来验证整条链路。

## 输出目录

```
D:\bilidownload\
├── 视频标题.mp4
├── 视频标题_弹幕.xml
└── .tmp\              # 下载中的临时文件，合成完自动清空
```

目录硬编码在 `helper/server.js` 的 `OUT_DIR`，想改就改这一行然后重启服务。

## 常见问题

**Q：面板提示「本地合成服务未启动」**
服务没在跑。双击 `helper\install.cmd` 装好并启动，或 `helper\service.cmd start`；
仍然失败就看 `helper\service.cmd log` / `helper/logs/helper.log`，或双击 `helper\start-visible.cmd` 用窗口跑看报错。
此时点下载不会失败，会退回浏览器下载原始流到 `下载\BiliDownload\标题\`。

**Q：进度条卡在 99% 很久**
正在 `ffmpeg` 合成。4K / 长视频的 `+faststart` 需要重排 moov，可能十几秒。

**Q：1080P+ / 4K / 8K 选不到**
B 站按账号权限下发流，普通账号最高 1080P，需要大会员；未登录只有 480P 以下。

**Q：下载报 403 / CDN 拒绝了请求**
流地址有有效期（通常 2 小时）。点「重新获取」重新解析即可。

**Q：合成的 mp4 在某些播放器里没声音**
Hi-Res 音轨（FLAC）塞进 mp4 不标准，服务会自动把它转成 AAC 320k；画面仍然直接复制不重编码。

**Q：Chrome 更新后扩展不见了**
未打包扩展在 Chrome 更新 / 清理后可能被移除，重新「加载已解压的扩展程序」即可，ID 不变（同一路径）。

## 目录结构

```
bilibili-downloader/
├── extension/                 扩展本体（可直接「加载已解压」）
│   ├── manifest.json          MV3 清单
│   ├── bridge.js              页面上下文：WBI 签名 + playurl 取流
│   ├── content.js             悬浮面板、提交任务、轮询进度
│   ├── background.js          代理本地服务请求 / 兜底浏览器下载
│   ├── ui.css                 注入样式
│   ├── popup.html / popup.js  工具栏弹窗（显示服务状态）
│   ├── welcome.html           安装后的说明页
│   └── icon16/48/128.png
├── helper/                    本地合成服务
│   ├── server.js              HTTP 服务 + 下载 + ffmpeg + 看门狗
│   ├── service.js             启停控制器（start/stop/status/log/自启）
│   ├── service.cmd            控制入口（双击看状态，带参数执行命令）
│   ├── install.cmd            双击 = 装自启 + 启动
│   ├── stop.cmd               双击 = 停止
│   ├── launch.js              无控制台启动器
│   ├── start-visible.cmd      带窗口启动（排查用）
│   ├── start-hidden.vbs       静默启动（启动文件夹兜底）
│   ├── install-autostart.cmd  兼容旧入口，等同 install.cmd
│   └── uninstall-autostart.cmd 兼容旧入口，等同 service.cmd uninstall
├── dist/
│   ├── bilibili-downloader-1.3.0.crx
│   └── bilibili-downloader-1.3.0.zip
└── docs/
    ├── install.md             详细安装步骤
    └── technical.md           实现细节与踩过的坑
```

## 技术细节

WBI 签名、CDN 的 UA/Referer 校验、DNR 为什么无效、本地服务接口、看门狗机制、MV3 service worker 注意事项，
都写在 [docs/technical.md](docs/technical.md)。

## 免责声明

本项目仅供**个人备份已购买 / 已授权观看**的内容，以及技术学习交流使用。
请勿用于批量抓取、二次分发或任何商业用途。使用产生的一切后果由使用者自行承担，与作者无关。
如果喜欢某个 UP 主的内容，请通过 B 站官方渠道支持（充电、大会员）。

## License

[MIT](LICENSE)
