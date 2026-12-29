use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct Part {
    pub cid: u64,
    pub page: u32,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub duration: u64,
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct Song {
    pub bvid: String,
    pub cid: u64,
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub cover: String,
    #[serde(default)]
    pub duration: u64,
    #[serde(default)]
    pub parts: Vec<Part>,
}

impl Song {
    pub fn display_title(&self, part: usize) -> String {
        if let Some(p) = self.parts.get(part) {
            format!("{} · P{} {}", self.title, p.page, p.title)
        } else {
            self.title.clone()
        }
    }
    pub fn part_cid(&self, part: usize) -> u64 {
        self.parts.get(part).map(|p| p.cid).unwrap_or(self.cid)
    }
    pub fn part_duration(&self, part: usize) -> u64 {
        self.parts.get(part).map(|p| p.duration).unwrap_or(self.duration)
    }
    pub fn is_collection(&self) -> bool { self.parts.len() > 1 }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub songs: Vec<Song>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Folder {
    pub id: u64,
    pub title: String,
    #[serde(default)]
    pub media_count: u64,
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct Data {
    #[serde(default)]
    pub cookie: String,
    #[serde(default)]
    pub mid: String,
    #[serde(default)]
    pub playlists: Vec<Playlist>,
    #[serde(default)]
    pub active_id: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum Order {
    #[default]
    Sequential,
    Shuffle,
    Repeat,
    Single,
}

impl Order {
    pub fn label(self) -> &'static str {
        match self {
            Order::Sequential => "顺序播放",
            Order::Shuffle => "随机播放",
            Order::Repeat => "列表循环",
            Order::Single => "单曲循环",
        }
    }
}

pub fn data_path() -> std::path::PathBuf {
    let dir = std::env::var("APPDATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    dir.join("bili-music").join("bili-music-data.json")
}

pub fn load_data() -> Data {
    let path = data_path();
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_data(d: &Data) {
    let path = data_path();
    if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string_pretty(d) {
        let tmp = path.with_extension("tmp");
        if std::fs::write(&tmp, json).is_ok() { let _ = std::fs::rename(&tmp, &path); }
    }
}

pub fn fmt_time(sec: u64) -> String {
    format!("{}:{:02}", sec / 60, sec % 60)
}
