use crate::model::{Folder, Part, Song};
use serde_json::Value;
use std::time::Duration;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .redirects(3)
        .build()
}

fn get(url: &str, cookie: &str, referer: &str) -> Result<Value, String> {
    let req = agent().get(url)
        .set("User-Agent", UA)
        .set("Referer", referer)
        .set("Accept", "application/json, text/plain, */*");
    let req = if cookie.is_empty() { req } else { req.set("Cookie", cookie) };
    let v: Value = req.call()
        .map_err(|e| format!("请求失败: {}", e))?
        .into_json()
        .map_err(|e| format!("解析失败: {}", e))?;
    if v.get("code").and_then(|c| c.as_i64()) != Some(0) {
        return Err(format!("B站接口返回 {}: {}", v.get("code").cloned().unwrap_or_default(), v.get("message").cloned().unwrap_or_default()));
    }
    Ok(v["data"].clone())
}

pub fn nav(cookie: &str) -> Result<(String, String), String> {
    if cookie.is_empty() { return Err("未设置 Cookie".into()); }
    let d = get("https://api.bilibili.com/x/web-interface/nav", cookie, "https://www.bilibili.com/")?;
    if d["isLogin"].as_bool() != Some(true) { return Err("Cookie 无效或未登录".into()); }
    Ok((d["mid"].to_string().trim_matches('"').to_string(), d["uname"].as_str().unwrap_or("B站用户").to_string()))
}

pub fn fav_folders(mid: &str, cookie: &str) -> Result<Vec<Folder>, String> {
    let url = format!("https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid={mid}");
    let d = get(&url, cookie, "https://www.bilibili.com/")?;
    let list = d["list"].as_array().cloned().unwrap_or_default();
    Ok(list.iter().map(|f| Folder {
        id: f["id"].as_u64().unwrap_or(0),
        title: f["title"].as_str().unwrap_or("未命名收藏夹").to_string(),
        media_count: f["media_count"].as_u64().unwrap_or(0),
    }).collect())
}

fn fav_items(pid: u64, cookie: &str) -> Result<Vec<String>, String> {
    let mut all = Vec::new();
    for page in 1..=50 {
        let url = format!("https://api.bilibili.com/x/v3/fav/resource/list?media_id={pid}&pn={page}&ps=40&platform=web");
        let d = get(&url, cookie, "https://www.bilibili.com/")?;
        let medias = d["medias"].as_array().cloned().unwrap_or_default();
        for m in &medias {
            if let Some(b) = m["bvid"].as_str() { all.push(b.to_string()); }
        }
        // B 站每页数量可能不足 ps，必须以 has_more 为准
        if d["has_more"].as_bool() != Some(true) || medias.is_empty() { break; }
    }
    Ok(all)
}

fn view(bvid: &str, cookie: &str) -> Result<Value, String> {
    let url = format!("https://api.bilibili.com/x/web-interface/view?bvid={bvid}");
    get(&url, cookie, "https://www.bilibili.com/")
}

pub fn import_folder(folder: &Folder, cookie: &str) -> Result<Vec<Song>, String> {
    let bvids = fav_items(folder.id, cookie)?;
    let mut songs = Vec::new();
    for bvid in bvids {
        let Ok(v) = view(&bvid, cookie) else {
            songs.push(Song { bvid: bvid.clone(), title: bvid.clone(), ..Default::default() });
            continue;
        };
        let title = v["title"].as_str().unwrap_or(&bvid).to_string();
        let author = v.get("owner").and_then(|o| o.get("name")).and_then(|n| n.as_str()).unwrap_or("").to_string();
        let cover = v["pic"].as_str().unwrap_or("").to_string();
        let pages = v["pages"].as_array().cloned().unwrap_or_default();
        if pages.len() > 1 {
            let parts: Vec<Part> = pages.iter().map(|p| Part {
                cid: p["cid"].as_u64().unwrap_or(0),
                page: p["page"].as_u64().unwrap_or(1) as u32,
                title: p["part"].as_str().unwrap_or("").to_string(),
                duration: p["duration"].as_u64().unwrap_or(0),
            }).collect();
            let duration = parts.iter().map(|p| p.duration).sum();
            songs.push(Song { bvid, cid: parts[0].cid, title, author, cover, duration, parts });
        } else {
            songs.push(Song {
                bvid, cid: v["cid"].as_u64().unwrap_or(0), title, author, cover,
                duration: v["duration"].as_u64().unwrap_or(0), parts: vec![],
            });
        }
    }
    Ok(songs)
}

pub fn qr_generate() -> Result<(String, String), String> {
    let d = get("https://passport.bilibili.com/x/passport-login/web/qrcode/generate", "", "https://passport.bilibili.com/login")?;
    Ok((d["qrcode_key"].as_str().unwrap_or("").to_string(), d["url"].as_str().unwrap_or("").to_string()))
}

pub enum QrStatus { Waiting, Scanned, Expired, Ok { cookie: String, mid: String, name: String }, Error(String) }

pub fn qr_poll(key: &str) -> Result<QrStatus, String> {
    let url = format!("https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key={key}");
    let resp = agent().get(&url)
        .set("User-Agent", UA)
        .set("Referer", "https://passport.bilibili.com/login")
        .call().map_err(|e| format!("轮询失败: {}", e))?;
    let headers: Vec<String> = resp.headers_names().into_iter()
        .filter_map(|n| resp.all(&n).into_iter().map(|v| format!("{n}: {v}")).next())
        .collect();
    let v: Value = resp.into_json().map_err(|e| format!("解析失败: {}", e))?;
    let d = &v["data"];
    match d["code"].as_i64() {
        Some(86101) => Ok(QrStatus::Waiting),
        Some(86090) => Ok(QrStatus::Scanned),
        Some(86038) => Ok(QrStatus::Expired),
        Some(0) => {
            let mut cookies = std::collections::HashMap::new();
            for line in headers {
                let Some((k, val)) = line.split_once(':') else { continue };
                if !k.eq_ignore_ascii_case("set-cookie") { continue; }
                let pair = val.split(';').next().unwrap_or("");
                if let Some((name, value)) = pair.split_once('=') {
                    cookies.insert(name.trim().to_string(), value.trim().to_string());
                }
            }
            if let Some(url) = d["url"].as_str() {
                if let Ok(parsed) = url::Url::parse(url) {
                    for (k, v) in parsed.query_pairs() {
                        cookies.insert(k.to_string(), v.to_string());
                    }
                }
            }
            let Some(_sess) = cookies.get("SESSDATA") else {
                return Ok(QrStatus::Error("未获取到 SESSDATA".into()));
            };
            let cookie = cookies.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("; ");
            let mid = cookies.get("DedeUserID").cloned().unwrap_or_default();
            let name = nav(&cookie).map(|(_, n)| n).unwrap_or_else(|_| "B站用户".into());
            Ok(QrStatus::Ok { cookie, mid, name })
        }
        _ => Ok(QrStatus::Error(d["message"].as_str().unwrap_or("未知状态").to_string())),
    }
}

pub fn play_url(bvid: &str, cid: u64, cookie: &str, audio_only: bool) -> Result<String, String> {
    let fnval = if audio_only { 16 } else { 0 };
    let url = format!("https://api.bilibili.com/x/player/playurl?bvid={bvid}&cid={cid}&qn=64&fnval={fnval}&fourk=0");
    let d = get(&url, cookie, "https://www.bilibili.com/")?;
    if audio_only {
        if let Some(a) = d.get("dash").and_then(|x| x.get("audio")).and_then(|a| a.as_array()).and_then(|a| a.first()) {
            if let Some(u) = a.get("baseUrl").and_then(|u| u.as_str()).or_else(|| a.get("base_url").and_then(|u| u.as_str())) {
                return Ok(u.to_string());
            }
        }
    }
    d.get("durl").and_then(|x| x.as_array()).and_then(|a| a.first())
        .and_then(|x| x.get("url")).and_then(|u| u.as_str()).map(|s| s.to_string())
        .ok_or_else(|| "未获取到播放地址（可能需要登录或视频不可播）".into())
}

pub fn qr_image_url(text: &str) -> String {
    format!("https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=0&data={}", url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>())
}


