# 技术细节

记录实现思路和踩过的坑，方便以后改。

## 1. 取流：WBI 签名

B 站的 `x/player/wbi/playurl` 需要 `w_rid` 签名，否则返回 `-403`。

```
1. GET https://api.bilibili.com/x/web-interface/nav
   → data.wbi_img.img_url / sub_url，各取文件名（去掉目录和扩展名）拼成 64 位原始串
2. 按固定置换表取 32 位 → mixinKey
3. 参数按 key 字典序拼 query（值过滤 !'()* 并 urlencode），末尾拼 mixinKey
4. md5(query + mixinKey) = w_rid
```

`bridge.js` 里那份 MD5 是手写的紧凑实现（不依赖 crypto），因为要跑在页面上下文。
置换表 `MIXIN_TAB` 是 B 站前端里的常量，会随版本变，失效时去 B 站 JS 里搜
`getMixinKey` / 数组长度 64 的那张表。

签名脚本用 `world: "MAIN"` 注入，跑在页面自己的 JS 环境里，所以 `fetch` 自动带登录 Cookie，
`credentials: 'include'` 也不会有跨域问题。

## 2. CDN 的 Referer / UA 校验

`*.bilivideo.com` 的节点要求请求**同时**带浏览器 UA 和 bilibili 的 Referer：

| 组合 | 结果 |
| --- | --- |
| 只带 UA | 403 + `text/html` |
| 只带 Referer | 403 + `text/html` |
| UA + Referer | 200 + `video/mp4` |

这个坑很隐蔽：403 返回的是 HTML 页面，Chrome 下载器看到内容是 HTML 就判
`danger_type=4 / DANGEROUS_URL`，表现为「下载失败」而看不到 403。

**为什么不能用 `chrome.downloads` 直接下直链：** 下载器发起的请求带不上 Referer
（`downloads` 的 `headers` 字段只允许 XHR 白名单头），而 `declarativeNetRequest` 的
`modifyHeaders` 对下载器发起的请求无效——实测加规则照样 403。所以直链下载这条路走不通。

**早期方案（仍保留为兜底）：** 在页面上下文用 `fetch` 把流读成 Blob（Referer 由浏览器自动带），
再把 `blob:` URL 交给下载器。缺点是整个文件驻留标签页内存，>500MB 很危险。

**现方案：** 交给本地服务，用 Node 的 `fetch` 带 UA + Referer + Cookie 拉流，写文件流，
内存占用恒定，还能显示速度。

## 3. 本地服务

`helper/server.js`，只绑 `127.0.0.1:8765`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/ping` | 存活检查，返回 `outDir`、`ffmpeg` 路径、`pid` |
| POST | `/job` | 提交任务，返回 `{id}` |
| GET | `/job?id=` | 查询进度 |
| GET | `/jobs` | 最近任务（最多 40 条） |
| POST | `/open` | 在资源管理器里定位文件或目录 |
| GET/POST | `/shutdown` | 优雅退出（`service.cmd stop` 用它；清 `helper.pid` 后 exit） |

### 进程与自启管理

`service.js` 是控制面（只跑几秒就退出），`server.js` 是被控的常驻进程：

- 启动：`schtasks /Run /TN BiliDownloadHelper` —— 由任务计划程序拉起，
  **进程树不属于任何终端**，关掉命令行/编辑器都不会连带杀掉
- 停止：先 `POST /shutdown`，2 秒内没退就按 `helper.pid` 里的进程号 `taskkill /PID /T /F`
- 任务由 `schtasks /Create /XML` 导入：`LogonTrigger` + `Hidden` + `LeastPrivilege`，
  普通用户权限可注册（`/SC ONLOGON` 那条命令行写法反而需要管理员，这是个坑）
- 服务启动时写 `helper.pid`，退出（含 `exit` 事件）时删掉，避免留下僵尸进程号

`POST /job` 请求体：

```json
{
  "title": "视频标题",
  "kind": "mp4",
  "video": { "url": "https://...", "backups": ["https://..."] },
  "audio": { "url": "https://...", "backups": [], "id": 30232 },
  "ua": "Mozilla/5.0 ...",
  "referer": "https://www.bilibili.com/video/BV..."
}
```

`kind`：

| 值 | 行为 |
| --- | --- |
| `mp4` | 视频 + 音频 → `ffmpeg -c copy` → `标题.mp4` |
| `video` / `audio` | 只下其中一路 → `标题_视频流.m4s` / `标题_音频流.m4s` |
| `danmaku` | 单文件（弹幕 XML）直接落盘 |
| `durl` | B 站已合并好的 mp4，多段时用 concat demuxer 拼接 |

进度字段：`state`（running/done/error）、`phase`（中文阶段名）、`percent`、`gotText`、
`totalText`、`speedText`、`out`、`sizeText`、`elapsed`。

几个实现细节：

- **两路并发下载**，进度按字节数汇总，`percent` 封顶 99，合成完成后才置 100
- **备用地址**：主地址失败会自动换 `backupUrl`，都失败才报错
- **FLAC 音轨**：mp4 不标准，遇到时只把音轨转 `aac 320k`，画面仍然 `-c copy`
- **`+faststart`**：把 moov 前移，网页/手机播放器可以边下边播（代价是合成后多一次重写）
- **唯一文件名**：`uniquePath()` 撞名自动 `标题 (2).mp4`
- **CORS**：所有响应带 `Access-Control-Allow-Origin: *` 和
  `Access-Control-Allow-Private-Network: true`（Chrome 的私有网络访问预检需要）

## 4. 扩展侧通信

```
content.js（隔离世界）
  └ chrome.runtime.sendMessage({type:'helper', path, method, body})
      └ background.js（service worker，有 http://127.0.0.1:8765/* 的 host 权限）
          └ fetch → 本地服务
```

走 background 而不是 content 直接 fetch，原因：

- 绕开页面 CSP 和 CORS（扩展后台带 host 权限，不受同源限制）
- 绕开 Chrome 对「公网页面 → 本地地址」的私有网络访问拦截

MV3 service worker 会被回收，但每次 `sendMessage` 都会唤醒它，轮询本身就是在续命，
所以不需要额外 keepalive。

## 5. 看门狗（兜底自动合成）

服务每 6 秒轮询这些目录：

```
D:\下载\BiliDownload、C:\下载\BiliDownload、
%USERPROFILE%\Downloads\BiliDownload、%USERPROFILE%\下载\BiliDownload
```

发现成对的 `*_video.m4s` + `*_audio.m4s`（**连续两轮扫描尺寸不变**才算下载完），
就合成到 `D:\bilidownload\<原名>.mp4`，然后删掉两个 m4s 和空目录。

用途：老版本扩展（1.2.x）只会把流下到浏览器下载目录，靠这个也能自动合成；
新版本扩展直接走 `/job`，不经过这里。

> 早期用 `fs.watch(dir, {recursive:true})` 实现，Windows 上目录被删掉时会在 libuv 层
> 把整个进程搞死（无异常、无日志、直接消失）。改成纯轮询后彻底稳定——这个目录树很小，
> 6 秒一轮的开销可以忽略。

## 6. 打包 CRX

Chrome 自带的打包命令，不需要第三方工具：

```powershell
chrome.exe --pack-extension="C:\path\to\extension" --pack-extension-key="C:\path\to\extension.pem"
```

- `.pem` 是 RSA 私钥，**扩展 ID 由公钥哈希决定**，所以私钥丢了 ID 就变了
- 产物 `extension.crx` 是 CRX3：`Cr24` + 版本号 + 头部长度 + 签名/公钥 + 原始 zip
- 想校验内容可以剥掉头部：找 `PK\x03\x04` 偏移，从那里截断就是标准 zip

自签名 CRX 在 Chrome 官方版 Windows 上一般装不上（`CRX_REQUIRED_PROOF_MISSING`），
这是浏览器策略，不是打包问题。给别人分发时建议直接发 zip + 「加载已解压」。

## 7. 其它坑

- **`chrome.downloads` 只认下载目录**：`filename` 带盘符或 `..` 直接报错，扩展永远写不到
  `D:\bilidownload`，这是加本地服务的根本原因。
- **未打包扩展改文件后必须重载**：`chrome://extensions/` 点 ↻，或重启 Chrome。
  改磁盘文件不会自动生效（`touch manifest.json` 也没用）。
- **Chrome 137+ 忽略 `--load-extension`**：不能再靠命令行临时加载扩展做隔离测试。
- **`chrome-extension://` 页面不能从命令行打开**：所以「用扩展页面里的
  `chrome.runtime.reload()` 自我刷新」这招也走不通。
- **扩展目录下不能有 `_` 开头的文件/目录**（`_metadata`、`_locales` 除外），否则加载报错。
- **批量解析**：`x/player/pagelist` 拿分 P 的 `cid`；番剧走 `pgc/view/web/season`。
