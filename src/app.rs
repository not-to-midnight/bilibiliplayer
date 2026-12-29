use crate::api;
use crate::model::{fmt_time, load_data, save_data, Data, Folder, Order, Playlist, Song};
use crate::player::Player;
use std::time::{Duration, Instant};

pub struct AppState {
    pub data: Data,
    pub queue: Vec<Song>,
    pub current: Option<usize>,
    pub active_part: usize,
    pub order: Order,
    pub player: Player,
    pub volume: f32,
    pub muted: bool,
    pub expanded: Option<usize>,
    pub status: String,
    pub login_open: bool,
    pub qr_key: String,
    pub qr_url: String,
    pub qr_message: String,
    pub import_open: bool,
    pub folders: Vec<Folder>,
    pub next_up: Option<usize>,
    pub last_poll: Instant,
    pub last_pos: Instant,
    pub playing_since: Option<Instant>,
    pub play_started_at: u64,
    pub total_duration: u64,
    pub search: String,
    pub manual_cookie: String,
    pub load_rx: Option<std::sync::mpsc::Receiver<(Result<Vec<u8>, String>, String)>>,
}

impl AppState {
    pub fn new() -> Self {
        let data = load_data();
        let active = data.playlists.iter().find(|p| p.id == data.active_id).cloned();
        let queue = active.map(|p| p.songs.clone()).unwrap_or_default();
        Self {
            data, queue, current: None, active_part: 0, order: Order::Sequential,
            player: Player::new(), volume: 0.8, muted: false, expanded: None,
            status: String::new(), login_open: false, qr_key: String::new(), qr_url: String::new(),
            qr_message: String::new(), import_open: false, folders: Vec::new(), next_up: None,
            last_poll: Instant::now(), last_pos: Instant::now(), playing_since: None,
            play_started_at: 0, total_duration: 0, search: String::new(), manual_cookie: String::new(), load_rx: None,
        }
    }

    fn active_playlist(&self) -> Option<&Playlist> {
        self.data.playlists.iter().find(|p| p.id == self.data.active_id)
    }

    fn select_playlist(&mut self, id: &str) {
        self.data.active_id = id.to_string();
        save_data(&self.data);
        self.queue = self.active_playlist().map(|p| p.songs.clone()).unwrap_or_default();
        self.current = None; self.expanded = None; self.next_up = None;
    }

    fn next_index(&self) -> Option<usize> {
        if self.queue.is_empty() { return None; }
        if let Some(n) = self.next_up {
            if n < self.queue.len() { return Some(n); }
        }
        match self.order {
            Order::Single => self.current,
            Order::Shuffle => Some(fastrand::usize(..self.queue.len())),
            Order::Sequential | Order::Repeat => {
                let i = self.current.map(|c| c + 1).unwrap_or(0);
                if i >= self.queue.len() {
                    if self.order == Order::Repeat { Some(0) } else { None }
                } else { Some(i) }
            }
        }
    }

    fn play_index(&mut self, idx: usize) {
        if idx >= self.queue.len() { return; }
        self.current = Some(idx);
        self.active_part = 0;
        self.start_current();
    }

    fn start_current(&mut self) {
        let Some(idx) = self.current else { return; };
        let Some(song) = self.queue.get(idx).cloned() else { return; };
        self.total_duration = song.part_duration(self.active_part);
        let cid = song.part_cid(self.active_part);
        let bvid = song.bvid.clone();
        let cookie = self.data.cookie.clone();
        self.status = "正在获取播放地址…".into();
        // 后台线程取地址并下载音频，避免阻塞 UI（同步请求会让窗口无响应）
        let (tx, rx) = std::sync::mpsc::channel();
        let title = song.display_title(self.active_part);
        std::thread::spawn(move || {
            let result: Result<Vec<u8>, String> = (|| {
                let url = api::play_url(&bvid, cid, &cookie, true)?;
                let resp = ureq::get(&url).set("User-Agent", "Mozilla/5.0")
                    .set("Referer", "https://www.bilibili.com/").call()
                    .map_err(|e| format!("下载失败: {e}"))?;
                let mut buf = Vec::new();
                resp.into_reader().read_to_end(&mut buf).map_err(|e| format!("读取失败: {e}"))?;
                Ok(buf)
            })();
            let _ = tx.send((result, title));
        });
        self.load_rx = Some(rx);
    }

    fn tick(&mut self, ctx: &egui::Context) {
        // 接收后台加载结果
        if let Some(rx) = &self.load_rx {
            match rx.try_recv() {
                Ok((Ok(buf), title)) => {
                    match self.player.load(buf) {
                        Ok(()) => {
                            self.player.set_volume(if self.muted { 0.0 } else { self.volume });
                            self.play_started_at = 0;
                            self.status = format!("正在播放：{title}");
                        }
                        Err(e) => self.status = e,
                    }
                    self.load_rx = None;
                }
                Ok((Err(e), _)) => { self.status = e; self.load_rx = None; }
                Err(std::sync::mpsc::TryRecvError::Empty) => {}
                Err(std::sync::mpsc::TryRecvError::Disconnected) => { self.load_rx = None; }
            }
        }
        if self.load_rx.is_some() { ctx.request_repaint_after(Duration::from_millis(100)); }
        let finished = self.player.is_finished();
        if finished && self.player.playing && self.current.is_some() {
            if let Some(next) = self.next_index() { self.next_up = None; self.play_index(next); }
        }
        // 进度条要跟得上，播放中 200ms 刷新一次（原 300ms 会显得进度「慢半拍」）
        if self.player.playing {
            ctx.request_repaint_after(Duration::from_millis(200));
        }
    }
}

pub fn run() -> eframe::Result<()> {
    // 捕获 panic 到日志，方便排查崩溃
    let log_path = std::env::var("APPDATA").map(std::path::PathBuf::from).unwrap_or_else(|_| std::env::temp_dir())
        .join("bili-music").join("rust-panic.log");
    std::panic::set_hook(Box::new(move |info| {
        let msg = format!("[{}] {}\n", chrono_now(), info);
        let _ = std::fs::create_dir_all(log_path.parent().unwrap_or(std::path::Path::new(".")));
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_path) {
            use std::io::Write; let _ = f.write_all(msg.as_bytes());
        }
        eprintln!("{msg}");
    }));
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("B 站音乐")
            .with_inner_size([1180.0, 760.0])
            .with_min_inner_size([900.0, 600.0]),
        ..Default::default()
    };
    eframe::run_native("B 站音乐", options, Box::new(|cc| {
        install_cjk_fonts(&cc.egui_ctx);
        apply_theme(&cc.egui_ctx);
        Ok(Box::new(AppState::new()))
    }))
}

fn chrono_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("{}", secs)
}

/// 浅色粉蓝主题（和 Electron 版风格一致）
fn apply_theme(ctx: &egui::Context) {
    use egui::{Color32, FontFamily, FontId, TextStyle};
    ctx.set_visuals(egui::Visuals::light());
    ctx.style_mut(|style| {
        style.spacing.item_spacing = egui::vec2(8.0, 6.0);
        style.spacing.button_padding = egui::vec2(10.0, 6.0);
        style.text_styles.insert(TextStyle::Heading, FontId::new(22.0, FontFamily::Proportional));
        style.text_styles.insert(TextStyle::Body, FontId::new(14.0, FontFamily::Proportional));
        style.text_styles.insert(TextStyle::Button, FontId::new(14.0, FontFamily::Proportional));
        style.text_styles.insert(TextStyle::Small, FontId::new(12.0, FontFamily::Proportional));
        let v = &mut style.visuals;
        v.panel_fill = Color32::from_rgb(246, 248, 255);
        v.window_fill = Color32::from_rgb(252, 253, 255);
        v.extreme_bg_color = Color32::from_rgb(255, 255, 255);
        v.faint_bg_color = Color32::from_rgb(238, 242, 252);
        v.selection.bg_fill = Color32::from_rgb(251, 114, 153);
        v.selection.stroke.color = Color32::from_rgb(255, 255, 255);
        v.hyperlink_color = Color32::from_rgb(0, 161, 214);
        v.widgets.noninteractive.bg_stroke.color = Color32::from_rgb(220, 226, 240);
        v.widgets.inactive.bg_fill = Color32::from_rgb(255, 255, 255);
        v.widgets.inactive.bg_stroke.color = Color32::from_rgb(210, 218, 234);
        v.widgets.hovered.bg_fill = Color32::from_rgb(255, 230, 238);
        v.widgets.hovered.bg_stroke.color = Color32::from_rgb(251, 114, 153);
        v.widgets.active.bg_fill = Color32::from_rgb(251, 114, 153);
    });
}

/// 字体回退链：中文（simhei）→ 符号（seguisym）→ emoji（egui 默认 NotoEmoji）。
/// egui 默认字体不含中文，之前只加载了 simhei，导致 emoji/符号（⏸⏭⏮▶♪ 等）显示成方块。
fn install_cjk_fonts(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    // 中文主字体
    for (key, path) in [
        ("cjk", r"C:\Windows\Fonts\simhei.ttf"),
        ("cjk", r"C:\Windows\Fonts\msyh.ttc"),
        ("cjk", r"C:\Windows\Fonts\simsun.ttc"),
    ] {
        if let Ok(bytes) = std::fs::read(path) {
            if ab_glyph_ok(&bytes) {
                fonts.font_data.insert(key.to_owned(), std::sync::Arc::new(egui::FontData::from_owned(bytes)));
                break;
            }
        }
    }
    // 符号字体（覆盖 ⏸⏭⏮▶▾●─♪♫🔍🔊🔇 等）
    if let Ok(bytes) = std::fs::read(r"C:\Windows\Fonts\seguisym.ttf") {
        if ab_glyph_ok(&bytes) {
            fonts.font_data.insert("sym".to_owned(), std::sync::Arc::new(egui::FontData::from_owned(bytes)));
        }
    }
    // emoji 字体
    if let Ok(bytes) = std::fs::read(r"C:\Windows\Fonts\seguiemj.ttf") {
        if ab_glyph_ok(&bytes) {
            fonts.font_data.insert("emoji".to_owned(), std::sync::Arc::new(egui::FontData::from_owned(bytes)));
        }
    }
    if fonts.font_data.contains_key("cjk") {
        let fam = fonts.families.entry(egui::FontFamily::Proportional).or_default();
        // 中文放最前，其次符号、emoji，最后是 egui 自带的拉丁字体
        let mut chain = vec!["cjk".to_owned()];
        if fonts.font_data.contains_key("sym") { chain.push("sym".to_owned()); }
        if fonts.font_data.contains_key("emoji") { chain.push("emoji".to_owned()); }
        for existing in fam.iter() {
            if !chain.contains(existing) { chain.push(existing.clone()); }
        }
        *fam = chain;
        let mono = fonts.families.entry(egui::FontFamily::Monospace).or_default();
        mono.push("cjk".to_owned());
        ctx.set_fonts(fonts);
    }
}

/// 检查字体字节能否被解析（用 egui 内部同款 ab_glyph），避免 set_fonts 时 panic。
fn ab_glyph_ok(bytes: &[u8]) -> bool {
    // 简单魔数检查 + 用 egui 的 FontData 构造后不触发解析，这里做最小校验
    bytes.len() > 12 && (bytes.starts_with(b"\x00\x01\x00\x00") || bytes.starts_with(b"OTTO") || bytes.starts_with(b"ttcf"))
}

impl eframe::App for AppState {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        use egui::{Color32, RichText};
        self.tick(ctx);

        // ── 顶栏 ──
        egui::TopBottomPanel::top("top").frame(
            egui::Frame::new()
                .fill(Color32::from_rgb(17, 20, 30))
                .inner_margin(egui::Margin::symmetric(20, 12)),
        ).show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("♪").size(26.0).color(Color32::from_rgb(251, 114, 153)));
                ui.label(RichText::new("B 站音乐").size(20.0).strong().color(Color32::from_rgb(120, 200, 255)));
                let (dot, text) = if !self.data.cookie.is_empty() {
                    (Color32::from_rgb(74, 222, 128), format!("● 已登录 · {}", self.data.mid))
                } else {
                    (Color32::from_rgb(120, 126, 140), "● 未登录".to_string())
                };
                ui.label(RichText::new(text).size(12.0).color(dot));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.add(egui::Button::new(RichText::new("＋ 导入收藏夹").size(13.0).color(Color32::WHITE))
                        .fill(Color32::from_rgb(251, 114, 153))
                        .corner_radius(18.0)
                        .min_size(egui::vec2(120.0, 34.0))).clicked() { self.import_open = true; }
                    if ui.add(egui::Button::new(RichText::new("登录").size(13.0)).corner_radius(18.0)
                        .min_size(egui::vec2(64.0, 34.0))).clicked() { self.login_open = true; }
                });
            });
        });

        // ── 左侧歌单 ──
        egui::SidePanel::left("side").width_range(210.0..=300.0).frame(
            egui::Frame::new()
                .fill(Color32::from_rgb(24, 27, 39))
                .inner_margin(egui::Margin::symmetric(12, 16)),
        ).show(ctx, |ui| {
            ui.label(RichText::new("我的歌单").size(12.0).color(Color32::from_rgb(140, 146, 160)));
            ui.add_space(6.0);
            let scroll = egui::ScrollArea::vertical().show(ui, |ui| {
                for p in self.data.playlists.clone() {
                    let selected = p.id == self.data.active_id;
                    let fill = if selected { Color32::from_rgb(48, 42, 62) } else { Color32::TRANSPARENT };
                    let text_color = if selected { Color32::from_rgb(255, 170, 200) } else { Color32::from_rgb(214, 218, 230) };
                    let frame = egui::Frame::new().fill(fill).corner_radius(10.0)
                        .inner_margin(egui::Margin::symmetric(10, 8));
                    let resp = frame.show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.label(RichText::new("♫").color(Color32::from_rgb(251, 114, 153)));
                            ui.label(RichText::new(&p.name).size(13.0).color(text_color));
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                ui.label(RichText::new(format!("{}", p.songs.len())).size(11.0).color(Color32::from_rgb(140, 146, 160)));
                            });
                        });
                    }).response;
                    if ui.interact(resp.rect, egui::Id::new(("pl", &p.id)), egui::Sense::click()).clicked() {
                        self.select_playlist(&p.id);
                    }
                }
            });
            scroll;
        });

        // ── 底部播放条 ──
        egui::TopBottomPanel::bottom("player").frame(
            egui::Frame::new()
                .fill(Color32::from_rgb(20, 23, 34))
                .inner_margin(egui::Margin::symmetric(20, 14)),
        ).show(ctx, |ui| {
            // 第一行：封面 + 曲名/状态 + 控制按钮
            ui.horizontal(|ui| {
                // 封面占位方块（渐变感）
                let (rect, _) = ui.allocate_exact_size(egui::vec2(52.0, 52.0), egui::Sense::hover());
                ui.painter().rect_filled(rect, 10.0, Color32::from_rgb(60, 50, 84));
                ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, "♪",
                    egui::FontId::proportional(22.0), Color32::from_rgb(251, 190, 214));
                ui.add_space(6.0);
                ui.vertical(|ui| {
                    ui.label(RichText::new(match self.current {
                        Some(i) => self.queue.get(i).map(|s| s.display_title(self.active_part)).unwrap_or_default(),
                        None => "未在播放".into(),
                    }).size(15.0).strong().color(Color32::from_rgb(240, 242, 248)));
                    ui.label(RichText::new(&self.status).size(11.0).color(Color32::from_rgb(140, 146, 160)));
                });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.add(egui::Button::new(if self.muted { "🔇" } else { "🔊" }).frame(false)).clicked() {
                        self.muted = !self.muted;
                        self.player.set_volume(if self.muted { 0.0 } else { self.volume });
                    }
                    ui.add(egui::Slider::new(&mut self.volume, 0.0..=1.0).show_value(false));
                    if ui.add(egui::Button::new(format!("{} ▾", self.order.label())).corner_radius(16.0)).clicked() {
                        self.order = match self.order {
                            Order::Sequential => Order::Shuffle,
                            Order::Shuffle => Order::Repeat,
                            Order::Repeat => Order::Single,
                            Order::Single => Order::Sequential,
                        };
                    }
                });
            });
            ui.add_space(4.0);
            // 第二行：进度条（可拖动跳转）
            ui.horizontal(|ui| {
                if ui.add(egui::Button::new(RichText::new(if self.player.playing { "⏸" } else { "▶" }).size(18.0).color(Color32::WHITE))
                    .fill(Color32::from_rgb(251, 114, 153)).corner_radius(22.0).min_size(egui::vec2(42.0, 42.0))).clicked() {
                    if self.player.playing { self.player.pause() } else { self.player.play() }
                }
                if ui.add(egui::Button::new("⏮").frame(false)).clicked() {
                    if let Some(c) = self.current { if c > 0 { self.play_index(c - 1) } }
                }
                if ui.add(egui::Button::new("⏭").frame(false)).clicked() {
                    if let Some(n) = self.next_index() { self.next_up = None; self.play_index(n) }
                }
                ui.label(RichText::new(fmt_time(self.player.get_pos().as_secs())).size(11.0).color(Color32::from_rgb(160, 166, 180)));
                let total = self.total_duration.max(1) as f64;
                let mut progress = (self.player.get_pos().as_secs_f64() / total).clamp(0.0, 1.0) as f32;
                let bar = ui.add(egui::Slider::new(&mut progress, 0.0..=1.0).show_value(false).trailing_fill(true));
                if bar.changed() {
                    let secs = (progress as f64 * self.total_duration as f64) as u64;
                    self.player.try_seek(Duration::from_secs(secs));
                }
                ui.label(RichText::new(fmt_time(self.total_duration)).size(11.0).color(Color32::from_rgb(160, 166, 180)));
            });
        });

        // ── 中央列表 ──
        egui::CentralPanel::default().frame(
            egui::Frame::new().fill(Color32::from_rgb(255, 255, 255)).inner_margin(egui::Margin::symmetric(24, 16)),
        ).show(ctx, |ui| {
            // 歌单标题 + 统计
            let (pl_name, pl_count) = self.data.playlists.iter()
                .find(|p| p.id == self.data.active_id)
                .map(|p| (p.name.clone(), p.songs.len()))
                .unwrap_or_else(|| ("我的音乐".to_string(), 0));
            ui.horizontal(|ui| {
                ui.label(RichText::new(pl_name).size(20.0).strong().color(Color32::from_rgb(30, 34, 48)));
                ui.label(RichText::new(format!("{pl_count} 首 · 来自 B 站收藏夹")).size(12.0).color(Color32::from_rgb(150, 156, 170)));
            });
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                ui.label(RichText::new("🔍").size(14.0));
                ui.add(egui::TextEdit::singleline(&mut self.search).hint_text("搜索歌曲 / UP 主…")
                    .desired_width(260.0).margin(egui::Margin::symmetric(12, 8)));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(RichText::new(format!("共 {} 首", self.queue.len())).size(12.0).color(Color32::from_rgb(140, 146, 160)));
                });
            });
            ui.add_space(8.0);
            let q = self.search.to_lowercase();
            // 不克隆整个队列（126 首 × 每帧克隆会让 UI 卡顿/「播放慢」）
            let mut clicked: Option<usize> = None;
            let mut clicked_part: Option<(usize, usize)> = None;
            let mut toggle_expand: Option<usize> = None;
            egui::ScrollArea::vertical().auto_shrink([false; 2]).show(ui, |ui| {
                for (i, song) in self.queue.iter().enumerate() {
                    if !q.is_empty() && !song.title.to_lowercase().contains(&q) && !song.author.to_lowercase().contains(&q) { continue; }
                    let playing = self.current == Some(i);
                    let bg = if playing { Color32::from_rgb(255, 236, 243) } else { Color32::TRANSPARENT };
                    let frame = egui::Frame::new().fill(bg).corner_radius(10.0)
                        .inner_margin(egui::Margin::symmetric(12, 6));
                    let row = frame.show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.label(RichText::new(format!("{:>3}", i + 1)).size(12.0).color(Color32::from_rgb(150, 156, 170)));
                            let title = if playing { format!("▶ {}", song.title) } else { song.title.clone() };
                            ui.label(RichText::new(title).size(14.0).strong().color(if playing { Color32::from_rgb(210, 80, 130) } else { Color32::from_rgb(40, 44, 58) }));
                            if song.is_collection() {
                                if ui.add(egui::Button::new(RichText::new(format!("▾ {} 小节", song.parts.len())).size(11.0).color(Color32::from_rgb(133, 97, 181)))
                                    .fill(Color32::from_rgb(243, 236, 255)).corner_radius(12.0)).clicked() {
                                    toggle_expand = Some(i);
                                }
                            }
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                ui.label(RichText::new(fmt_time(song.duration)).size(12.0).color(Color32::from_rgb(150, 156, 170)));
                                ui.label(RichText::new(&song.author).size(12.0).color(Color32::from_rgb(120, 126, 140)));
                            });
                        });
                    }).response;
                    let row_resp = ui.interact(row.rect, egui::Id::new(("song", i)), egui::Sense::click());
                    if row_resp.hovered() { ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand); }
                    if row_resp.clicked() { clicked = Some(i); }
                    if self.expanded == Some(i) {
                        for pi in 0..song.parts.len() {
                            let p = &song.parts[pi];
                            let d = egui::Frame::new().corner_radius(8.0).inner_margin(egui::Margin::symmetric(12, 4))
                                .show(ui, |ui| {
                                    ui.horizontal(|ui| {
                                        ui.add_space(34.0);
                                        ui.label(RichText::new(format!("P{}", p.page)).size(11.0).color(Color32::from_rgb(133, 97, 181)));
                                        ui.label(RichText::new(format!("{}  ({})", p.title, fmt_time(p.duration))).size(12.0));
                                    });
                                }).response;
                            if ui.interact(d.rect, egui::Id::new(("part", i, pi)), egui::Sense::click()).clicked() {
                                clicked_part = Some((i, pi));
                            }
                        }
                    }
                }
            });
            if let Some(i) = toggle_expand {
                self.expanded = if self.expanded == Some(i) { None } else { Some(i) };
            }
            if let Some((i, pi)) = clicked_part {
                self.current = Some(i); self.active_part = pi; self.start_current();
            } else if let Some(i) = clicked {
                self.play_index(i);
            }
        });

        if self.login_open { self.login_window(ctx); }
        if self.import_open { self.import_window(ctx); }
    }
}

impl AppState {
    fn login_window(&mut self, ctx: &egui::Context) {
        let mut open = self.login_open;
        egui::Window::new("扫码登录 B 站").open(&mut open).show(ctx, |ui| {
            ui.label("也可手动输入 Cookie（SESSDATA 等）：");
            ui.horizontal(|ui| {
                ui.text_edit_singleline(&mut self.manual_cookie);
                if ui.button("保存并登录").clicked() {
                    let c = self.manual_cookie.trim().to_string();
                    if c.is_empty() { self.qr_message = "请输入 Cookie".into(); }
                    else {
                        self.data.cookie = c.clone();
                        match api::nav(&c) {
                            Ok((mid, name)) => {
                                self.data.mid = mid; save_data(&self.data);
                                self.qr_message = format!("登录成功：{name}"); self.login_open = false;
                            }
                            Err(e) => self.qr_message = e,
                        }
                    }
                }
            });
            ui.separator();
            if ui.button("生成二维码").clicked() {
                match api::qr_generate() {
                    Ok((key, url)) => { self.qr_key = key; self.qr_url = url; self.qr_message = "请用 B 站 App 扫码".into(); }
                    Err(e) => self.qr_message = e,
                }
            }
            if !self.qr_url.is_empty() {
                ui.label(&self.qr_message);
                ui.label(format!("二维码内容: {}", self.qr_url));
                if ui.button("轮询登录状态").clicked() {
                    match api::qr_poll(&self.qr_key) {
                        Ok(api::QrStatus::Waiting) => self.qr_message = "等待扫码".into(),
                        Ok(api::QrStatus::Scanned) => self.qr_message = "已扫码，请确认".into(),
                        Ok(api::QrStatus::Expired) => self.qr_message = "二维码已过期".into(),
                        Ok(api::QrStatus::Ok { cookie, mid, name }) => {
                            self.data.cookie = cookie; self.data.mid = mid; save_data(&self.data);
                            self.qr_message = format!("登录成功：{name}"); self.login_open = false;
                        }
                        Ok(api::QrStatus::Error(e)) => self.qr_message = e,
                        Err(e) => self.qr_message = e,
                    }
                }
            }
        });
        self.login_open = open;
    }

    fn import_window(&mut self, ctx: &egui::Context) {
        let mut open = self.import_open;
        egui::Window::new("导入收藏夹").open(&mut open).show(ctx, |ui| {
            if ui.button("刷新收藏夹列表").clicked() {
                match api::fav_folders(&self.data.mid, &self.data.cookie) {
                    Ok(fs) => self.folders = fs,
                    Err(e) => self.status = e,
                }
            }
            for f in self.folders.clone() {
                if ui.button(format!("{} ({} 首)", f.title, f.media_count)).clicked() {
                    match api::import_folder(&f, &self.data.cookie) {
                        Ok(songs) => {
                            let pl = Playlist { id: f.id.to_string(), name: f.title.clone(), songs };
                            if let Some(i) = self.data.playlists.iter().position(|p| p.id == pl.id) { self.data.playlists[i] = pl; }
                            else { self.data.playlists.push(pl); }
                            save_data(&self.data);
                            self.status = format!("已导入「{}」", f.title);
                        }
                        Err(e) => self.status = e,
                    }
                }
            }
        });
        self.import_open = open;
    }
}
