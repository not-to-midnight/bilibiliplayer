# B 站音乐（bilibiliplayer）

将 B 站收藏夹导入为歌单的 Electron 桌面播放器，支持音乐与 MV、分 P 视频、扫码登录和本地歌单管理。

## 安装与运行

源码运行需要 Node.js 和 npm。在项目目录执行：

```powershell
npm ci
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npx electron .
```

桌面版本使用项目内的 `dist/electron.exe`。已有该运行时的用户执行 `npm run build`，会将最新应用写入 `dist/resources/app`，然后双击 `启动.bat` 或 `dist/electron.exe`，也可执行 `npm start` 启动构建版。后续修改源码需要重新执行 `npm run build`。Electron 运行时与 `node_modules` 不纳入 Git。

## 使用

1. 点击「登录」，使用 B 站 App 扫码；也可手动输入 Cookie。
2. 点击「导入收藏夹」，选择收藏夹导入。多 P 视频按分 P 展开。
3. 选择左侧歌单，点击歌曲开始播放；底部支持上一首、播放／暂停、下一首和进度拖动。
4. 底部「音乐／MV」按钮切换同一首歌的播放模式，保留歌曲、进度、音量和暂停状态。歌曲行的 MV 标记可直接播放该视频。两种模式共用当前歌单。
5. 「播放顺序」菜单提供顺序播放、随机播放、列表循环和单曲循环；音乐／MV 模式及播放顺序会记住，下次启动恢复选择。
6. 悬停底部喇叭图标显示竖向音量条，移开后收起；点击同一个喇叭图标静音，再次点击恢复之前的音量。
7. 右键歌曲可选择「下一首播放」。点击左下角唱片可展开播放幕布。

Cookie 和歌单保存在本机 `%APPDATA%\bili-music\bili-music-data.json`。播放偏好保存在 Electron 本地存储。旧版 MV 收藏数据保留，但界面使用共用歌单。

## 性能处理

- 大歌单只渲染可见行，播放状态变化不重建列表。
- 播放进度由媒体事件更新，没有常驻的逐帧轮询。
- 窗口失去焦点、最小化或隐藏时停止界面动画、背景模糊运算和无用刷新，音频与自动切歌继续运行；切回窗口同步进度和按钮。
- 音乐优先使用 AAC 纯音频流，保留兼容回退；MV 使用视频流。
- 歌单按需加载；本地数据缓存读取，异步写入并替换临时文件。
- 播放地址解析合并重复请求，采用有界短期缓存，并处理过期和登录变化。
- 导入最多并发 3 个请求，保留歌曲和分 P 顺序。

CPU 占用取决于设备、媒体格式和窗口状态，具体数值需在播放时测量。

## 测试

```powershell
npm test
```

37 项离线测试覆盖歌单渲染与搜索、播放请求竞争、音乐／MV 切换、音量、播放偏好恢复、后台播放和窗口状态、主进程 IPC、持久化及并发导入，不需要账号或网络。

另有需要联网的接口自检：

```powershell
node selftest.mjs
```

## 项目结构

| 文件 | 作用 |
|---|---|
| `main.js` | 窗口、B 站接口、扫码登录和 IPC |
| `preload.js` | 渲染进程的 IPC 桥接 |
| `index.html` | 界面和播放控制，无构建步骤 |
| `performance.cjs` | 数据存储、播放地址缓存和并发控制 |
| `window-activity.cjs` | 窗口焦点和可见状态通知 |
| `scripts/build.cjs` | 将最新代码打包到现有 Electron 运行时并校验文件 |
| `renderer-harness.cjs` | 离线渲染测试夹具 |
| `*.test.cjs` | 离线测试 |
| `default-cover.svg` | 默认封面 |
| `启动.bat` | 使用本地 `dist` 运行时的 Windows 启动脚本 |
