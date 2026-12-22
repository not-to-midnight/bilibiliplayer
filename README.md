# B 站音乐（bilibiliplayer）

把 B 站收藏夹里的视频当歌曲导入的 **Electron 桌面客户端**：像音乐管理器一样管理歌单、播放、随机、循环、看 MV。

## 安装与运行

需要 Node.js 与 npm（建议 Node 20+）。

```bash
npm install electron@30.0.9
npm start
```

Windows 也可直接双击 `启动.bat`（前提是已安装 `node_modules/electron`）。

## 首次使用

1. 点右上角 **登录**：弹出二维码，**用 B 站 App 扫一扫**，程序自动轮询、登录并保存 Cookie（无需手动复制）。二维码过期可点「刷新二维码」；扫码失败可展开「手动输入 Cookie」兜底。
2. 点 **＋ 导入收藏夹**：列出你的所有收藏夹，点一个即可导入成歌单。多 P 视频会按分 P 自动展开成多首歌（各自带分 P 标题与时长）。
3. 左侧选中歌单，点歌曲播放；底部支持 上一首/播放暂停/下一首/随机/循环（点 🔁 切换：顺序 → 列表循环 → 单曲循环）、竖向音量、进度条拖动。
4. 每首歌右侧的 **▶ MV** 打开 MV 影院窗口；点歌曲行的「▶ MV」会自动加入「MV 收藏」，侧栏可进入 MV 收藏连续播放。
5. **右键任意歌曲 → 下一首播放**：按当前顺序/随机/循环规则把这首歌插到下一首并播放。
6. 点左下角旋转唱片可打开全屏播放幕布，点任意位置关闭。

Cookie 与歌单只保存在本机（`%APPDATA%\bili-music\bili-music-data.json`），不会上传。

## 功能一览

- 扫码登录（自动获取 Cookie）+ 手动 Cookie 兜底
- 导入 B 站收藏夹为歌单，多 P 视频自动展开
- 播放/暂停、上一首/下一首、进度拖动、竖向音量、静音
- 随机播放、顺序/列表循环/单曲循环、右键「下一首播放」
- MV 播放窗口（收藏、连续播放、随机、循环、全屏）
- 全屏播放幕布（点唱片打开）
- 按标题/UP 主搜索、本地持久化

## 技术说明

- 播放走 B 站官方接口：收藏夹列表 `x/v3/fav/resource/list`、视频详情 `x/web-interface/view`（含 `pages[]` 分 P）、播放地址 `x/player/playurl`（`fnval=0` 取带声音的 mp4 合流），音频与 MV 共用该地址。
- 扫码登录走 `passport.bilibili.com/x/passport-login/web/qrcode/generate` 与 `.../poll`，扫码成功后从响应 `Set-Cookie` 提取登录态并校验。
- 渲染进程媒体请求由主进程注入 `Referer` / `User-Agent`，音乐与 MV 互斥播放。
- 主进程用 `Menu.setApplicationMenu(null)` 隐藏默认菜单。
- 播放地址带时效签名，每次点歌都会重新解析。
- 部分视频因版权/登录限制无法播放，会提示错误。

## 项目结构

| 文件 | 作用 |
|---|---|
| `main.js` | Electron 主进程：窗口、B 站 API、扫码登录、持久化、媒体请求头 |
| `preload.js` | 安全 IPC 桥接 |
| `index.html` | 界面与播放控制逻辑（无构建步骤） |
| `default-cover.svg` | 默认封面 |
| `selftest.mjs` | 接口与播放逻辑自检 |
| `启动.bat` | Windows 启动脚本 |

## 自检

```bash
node selftest.mjs
```
验证 B 站接口链路、播放控制逻辑与扫码登录链路（实测 19/19 通过）。
