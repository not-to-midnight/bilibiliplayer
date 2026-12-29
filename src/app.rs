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
            play_started_at: 0, total_duration: 0, search: String::new(), manual_cookie: String::new(),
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
        match api::play_url(&bvid, cid, &cookie, true) {
            Ok(url) => {
                match ureq::get(&url).set("User-Agent", "Mozilla/5.0").set("Referer", "https://www.bilibili.com/").call() {
                    Ok(resp) => {
                        let mut buf = Vec::new();
                        if resp.into_reader().read_to_end(&mut buf).is_ok() {
                            match self.player.load(buf) {
                                Ok(()) => {
                                    self.player.set_volume(if self.muted { 0.0 } else { self.volume });
                                    self.play_started_at = 0;
                                    self.status = format!("正在播放：{}", song.display_title(self.active_part));
                                }
                                Err(e) => self.status = e,
                            }
                        }
                    }
                    Err(e) => self.status = format!("下载失败: {e}"),
                }
            }
            Err(e) => self.status = e,
        }
    }

    fn tick(&mut self, ctx: &egui::Context) {
        let finished = self.player.is_finished();
        if finished && self.player.playing && self.current.is_some() {
            if let Some(next) = self.next_index() { self.next_up = None; self.play_index(next); }
        }
        if self.player.playing {
            ctx.request_repaint_after(Duration::from_millis(300));
        }
    }
}

pub fn run() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("B 站音乐")
            .with_inner_size([1180.0, 760.0])
            .with_min_inner_size([900.0, 600.0]),
        ..Default::default()
    };
    eframe::run_native("B 站音乐", options, Box::new(|cc| {
        install_cjk_fonts(&cc.egui_ctx);
        Ok(Box::new(AppState::new()))
    }))
}

/// egui 默认字体不含中文，从系统字体目录加载一个中文字体作为回退。
fn install_cjk_fonts(ctx: &egui::Context) {
    for path in [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
    ] {
        if let Ok(bytes) = std::fs::read(path) {
            let mut fonts = egui::FontDefinitions::default();
            fonts
                .font_data
                .insert("cjk".to_owned(), std::sync::Arc::new(egui::FontData::from_owned(bytes)));
            fonts
                .families
                .entry(egui::FontFamily::Proportional)
                .or_default()
                .insert(0, "cjk".to_owned());
            fonts
                .families
                .entry(egui::FontFamily::Monospace)
                .or_default()
                .push("cjk".to_owned());
            ctx.set_fonts(fonts);
            return;
        }
    }
}

impl eframe::App for AppState {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.tick(ctx);
        egui::TopBottomPanel::top("top").show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.heading("♪ B 站音乐");
                if !self.data.cookie.is_empty() { ui.label(format!("已登录 (mid {})", self.data.mid)); }
                else { ui.label("未登录"); }
                if ui.button("登录").clicked() { self.login_open = true; }
                if ui.button("＋ 导入收藏夹").clicked() { self.import_open = true; }
            });
        });
        egui::SidePanel::left("side").width_range(220.0..=320.0).show(ctx, |ui| {
            ui.heading("我的歌单");
            for p in self.data.playlists.clone() {
                let selected = p.id == self.data.active_id;
                if ui.selectable_label(selected, format!("{}  ({} 首)", p.name, p.songs.len())).clicked() {
                    self.select_playlist(&p.id);
                }
            }
        });
        egui::TopBottomPanel::bottom("player").show(ctx, |ui| {
            ui.horizontal(|ui| {
                if ui.button(if self.player.playing { "⏸" } else { "▶" }).clicked() {
                    if self.player.playing { self.player.pause() } else { self.player.play() }
                }
                if ui.button("⏮").clicked() {
                    if let Some(c) = self.current { if c > 0 { self.play_index(c - 1) } }
                }
                if ui.button("⏭").clicked() { if let Some(n) = self.next_index() { self.next_up = None; self.play_index(n) } }
                ui.label(match self.current { Some(i) => self.queue.get(i).map(|s| s.display_title(self.active_part)).unwrap_or_default(), None => "未在播放".into() });
                ui.label(format!("{} / {}", fmt_time(self.player.get_pos().as_secs()), fmt_time(self.total_duration)));
                ui.label("音量");
                if ui.add(egui::Slider::new(&mut self.volume, 0.0..=1.0).show_value(false)).changed() {
                    self.player.set_volume(self.volume);
                }
                if ui.button(if self.muted { "🔇" } else { "🔊" }).clicked() {
                    self.muted = !self.muted;
                    self.player.set_volume(if self.muted { 0.0 } else { self.volume });
                }
                if ui.button(format!("{} ▾", self.order.label())).clicked() {}
            });
            ui.label(&self.status);
        });
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.label("搜索:");
                ui.text_edit_singleline(&mut self.search);
            });
            egui::ScrollArea::vertical().show(ui, |ui| {
                let q = self.search.to_lowercase();
                for (i, song) in self.queue.clone().iter().enumerate() {
                    if !q.is_empty() && !song.title.to_lowercase().contains(&q) && !song.author.to_lowercase().contains(&q) { continue; }
                    let playing = self.current == Some(i);
                    ui.horizontal(|ui| {
                        let label = if playing { format!("▶ {}", song.title) } else { song.title.clone() };
                        if ui.selectable_label(playing, format!("{:>3}. {}", i + 1, label)).clicked() { self.play_index(i); }
                        if song.is_collection() {
                            if ui.button(format!("▾ {} 小节", song.parts.len())).clicked() {
                                if self.expanded == Some(i) { self.expanded = None } else { self.expanded = Some(i) }
                            }
                        }
                        ui.label(&song.author);
                        ui.label(fmt_time(song.duration));
                    });
                    if self.expanded == Some(i) {
                        for pi in 0..song.parts.len() {
                            let p = &song.parts[pi];
                            ui.horizontal(|ui| {
                                ui.add_space(24.0);
                                if ui.button(format!("P{} {}  ({})", p.page, p.title, fmt_time(p.duration))).clicked() {
                                    self.current = Some(i); self.active_part = pi; self.start_current();
                                }
                            });
                        }
                    }
                }
            });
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
