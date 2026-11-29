# 安装与配置

> 目标：Chrome 里出现「⬇ 下载」按钮，点一下就能在 `D:\bilidownload` 拿到合成好的 mp4。

## 0. 检查依赖

| 依赖 | 版本 | 用途 | 检查命令 |
| --- | --- | --- | --- |
| Node.js | 18+（推荐 22） | 跑本地合成服务 | `node -v` |
| ffmpeg | 任意近期版本 | 无损合成 mp4 | `ffmpeg -version` |
| Chrome | 任意 MV3 版本 | 扩展宿主 | `chrome://version` |

没装的话：

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
```

装完**新开一个终端**再验证（PATH 要刷新）。

> 不想装 Node.js 的话，把任意便携版 `node.exe`（18+）复制到 `helper\` 目录也行，
> 启动脚本会优先用同目录下的 `node.exe`，不依赖系统 PATH。

## 1. 部署本地服务

1. 把 `helper/` 整个目录复制到你想放的位置，例如 `C:\bili-helper`
2. **双击 `install.cmd`** —— 注册登录自启（计划任务 `BiliDownloadHelper`，隐藏窗口、不需要管理员）
   并立刻启动服务
3. 验证：

   ```powershell
   helper\service.cmd status
   ```

   ```
   状态    : 运行中
   地址    : http://127.0.0.1:8765  (只绑本机，外网访问不到)
   进程号  : 12345
   输出目录: D:\bilidownload
   ffmpeg  : C:\...\ffmpeg.exe
   开机自启: 已开启（计划任务 BiliDownloadHelper，登录时隐藏启动）
   ```

   或者直接：

   ```powershell
   curl http://127.0.0.1:8765/ping
   ```

   返回 `{"ok":true,...}` 即成功。`ffmpeg` 字段是空的话说明没找到 ffmpeg，只能下载不能合并。

> 服务只绑定 `127.0.0.1`，外网 / 局域网访问不到，也不会触发 Windows 防火墙弹窗。
> 端口被占用时新实例会自己退出，不会打架。

### 启停管理

服务本体是 `server.js`，**由 Windows 计划任务拉起，不挂在任何命令行窗口下**。
关掉终端、关掉编辑器、注销当前工具都不会影响它；想停就自己停：

| 操作 | 双击 | 命令行 |
|---|---|---|
| 看状态 | `service.cmd` | `service.cmd status` |
| 装自启 + 启动 | `install.cmd` | `service.cmd install` |
| 启动 | — | `service.cmd start` |
| 停止 | `stop.cmd` | `service.cmd stop` |
| 重启 | — | `service.cmd restart` |
| 看日志 | — | `service.cmd log` |
| 打开成品目录 | — | `service.cmd open` |
| 自启开关 | — | `service.cmd autostart on\|off` |
| 取消自启 + 停止 | `uninstall-autostart.cmd` | `service.cmd uninstall` |

停止走的是 `POST /shutdown`（优雅退出、清掉 `helper.pid`），端口没响应时自动退回 `taskkill`，
进程号从 `helper.pid` 里取，所以不会误杀别的 node.exe。

### 开机自启是怎么装的

`service.cmd install` 会生成一份任务 XML 并用 `schtasks /Create /XML` 导入：

- 触发器：当前用户登录时（`LogonTrigger`）
- `Hidden=true` + `LeastPrivilege` + `InteractiveToken` → 登录时不闪窗、不需要管理员
- `MultipleInstancesPolicy=IgnoreNew` → 不会起两份
- `RestartOnFailure` 1 分钟内最多重试 3 次
- `ExecutionTimeLimit=PT0S` → 不因超时被系统掐掉

如果 `schtasks` 因为组策略被拒，会自动退回写 `HKCU\...\CurrentVersion\Run`（同样不需要管理员），
只是登录时会闪一下命令行窗口。

> 手动排查时用 `start-visible.cmd`（带窗口跑，能直接看到报错）；
> 也可以把 `start-hidden.vbs` 的快捷方式丢进 `shell:startup` 作为第三种兜底。

> 注意：脚本会优先用 `helper\` 目录里的 `node.exe`（便携版），没有就用 PATH 里的 `node.exe`。
> 所以要么把 node.exe 复制进 `helper\`，要么确保 `node -v` 能跑。

## 2. 安装扩展

### 方式一：加载已解压的扩展（推荐，稳定）

1. 解压 `dist/bilibili-downloader-1.3.0.zip`（或直接用仓库里的 `extension/` 目录）
2. 地址栏打开 `chrome://extensions/`
3. 右上角打开「**开发者模式**」
4. 点「**加载已解压的扩展程序**」，选中解压出来的 `bilibili-downloader` 文件夹（里面有 `manifest.json` 的那层）
5. 卡片出现即成功。建议点一下图钉把图标固定到工具栏，方便看服务状态

> 扩展 ID 由目录绝对路径哈希而来，**同一路径重复加载 ID 不变**；换路径 ID 会变。
> 换路径后需要重新加载，权限也会重新授予（本地服务不受影响，它只认 127.0.0.1）。

### 方式二：CRX

把 `dist/bilibili-downloader-1.3.0.crx` 拖进 `chrome://extensions/`。

- 自签名 CRX 的 ID 固定为 `oimakfjinjijifamoejhhplhddjanama`
- **Chrome 官方版在 Windows 上通常拒绝非商店来源的 CRX**，报 `CRX_REQUIRED_PROOF_MISSING`
  或「无法添加此扩展程序」——这是浏览器的策略限制，不是包坏了
- Edge / Brave / Vivaldi 等 Chromium 一般可以直接装
- 企业环境可以用组策略 `ExtensionInstallForcelist` 强制安装

**Chrome 装不上就用方式一**，功能完全一样。

### 方式三：从源码重打包

```powershell
# 首次打包（生成 crx + pem，pem 是签名私钥，务必保管好，丢了扩展 ID 会变）
chrome.exe --pack-extension="C:\path\to\extension"

# 之后用同一把私钥重打包，ID 保持不变
chrome.exe --pack-extension="C:\path\to\extension" --pack-extension-key="C:\path\to\extension.pem"
```

## 3. 首次验证

1. 打开任意视频页，例如 `https://www.bilibili.com/video/BV1GJ411x7h7`
2. 右下角出现粉色「⬇ 下载」，点开
3. 状态栏显示「已就绪：<标题>」→ 说明 WBI 签名和 playurl 都通了
4. 点「下载 MP4」，进度条走完后面板提示「完成 · 已存到 D:\bilidownload\...mp4」
5. 资源管理器打开 `D:\bilidownload` 确认文件可正常播放（有画面有声音）

如果状态栏是「⚠ 本地合成服务未启动」，回到第 1 步。

## 4. 升级

- 扩展：替换 `extension/` 里的文件 → `chrome://extensions/` 点该卡片的 ↻ 重新加载
- 服务：替换 `helper/` 里的文件 → 结束旧的 `node.exe` 进程 → 重新启动（或重启电脑）

## 5. 卸载

1. `chrome://extensions/` 移除扩展
2. 双击 `helper\uninstall-autostart.cmd`（= `service.cmd uninstall`，取消自启并停止服务）
3. 删掉 `helper/` 目录和 `D:\bilidownload`（如不需要已下载的文件）

## 排错清单

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `curl` 连不上 8765 | 服务没起 / 被杀软拦 | 双击 `start-visible.cmd` 看报错；日志 `helper/logs/helper.log` |
| 面板「解析失败」 | 未登录 / 视频受限 / 接口变动 | 先在 B 站网页确认能正常播放；登录后重试 |
| 下载 403 | 流地址过期 | 点「重新获取」 |
| 合成失败（ffmpeg 退出码非 0） | 磁盘满 / 文件损坏 / 音轨不兼容 | 看日志最后几行 ffmpeg 报错，原始 m4s 会保留在 `.tmp` |
| 面板进度不动 | 服务卡住 | 重启服务；任务状态可用 `curl http://127.0.0.1:8765/jobs` 查 |
| CRX 拖不进去 | Chrome 策略 | 改用「加载已解压的扩展程序」 |
