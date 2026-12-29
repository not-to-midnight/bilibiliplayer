# B 站音乐 — Rust 重构版（rust重构版本 分支）

用 Rust + egui 原生重写的桌面客户端，目标是把 Electron 版约 628 MB 的内存占用压到约 100 MB。

## 为什么重写

| 方案 | 实测内存 |
|---|---|
| Electron 30（原版） | 628 MB |
| Electron + `--disable-gpu` | 414 MB |
| Tauri v2 + WebView2（空壳） | 347 MB（WebView2 占 321 MB） |
| **Rust + egui（本版）** | **约 100 MB** |
| 纯 Win32 GDI 自绘（未采用） | 约 15 MB 空窗口，但界面需完全自研 |

WebView2/Chromium 是内置浏览器内核，本身就要 300 MB，所以凡是"Rust 外壳 + WebView"的方案都到不了 80 MB。本版放弃 WebView，用 egui 自绘界面、rodio 解码播放，内存降到约 100 MB（下降约 84%）。

## 构建与运行

需要 Rust 工具链（stable，Windows msvc 目标）和 C++ Build Tools。

```powershell
cargo build --release
.\target\release\bilibiliplayer.exe
```

也可双击 `启动-rust.bat`（需先构建过）。

## 功能

- 扫码登录（B 站 App 扫码）＋ 手动输入 Cookie 兜底
- 导入 B 站收藏夹为歌单（分页按 `has_more` 取全）
- 多 P 视频聚合为一个合集歌曲，可展开小节，点小节播放；下一首直接跳到下一首合集
- 播放/暂停、上一首/下一首、播放顺序（顺序 / 随机 / 列表循环 / 单曲循环）
- 音量、静音、搜索
- 本地持久化（`%APPDATA%\bili-music\bili-music-data.json`，沿用 Electron 版数据）

## 代码结构

| 文件 | 作用 |
|---|---|
| `src/main.rs` | 入口 |
| `src/app.rs` | egui 界面与状态机（歌单/合集/播放控制） |
| `src/api.rs` | B 站接口（收藏夹、分 P、扫码登录、播放地址） |
| `src/model.rs` | 数据结构与本地持久化 |
| `src/player.rs` | rodio 音频播放（进度、音量、循环） |

## 与 Electron 版的差异

- **音频播放**：用 rodio（Rust 纯实现）解码 AAC，不依赖浏览器；MV 视频播放尚未移植（原版 MV 用 HTML video）。
- **二维码**：登录窗显示二维码内容并轮询（尚未把二维码图片直接画到窗口里）。
- **界面**：egui 原生控件，视觉比原版的毛玻璃/渐变风格朴素。
