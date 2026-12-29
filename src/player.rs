use std::io::Cursor;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct Player {
    stream: Option<rodio::OutputStream>,
    handle: Option<rodio::OutputStreamHandle>,
    sink: Option<rodio::Sink>,
    pub position: Duration,
    pub duration: Duration,
    pub playing: bool,
    last_played_volume: f32,
}

impl Player {
    pub fn new() -> Self {
        let (stream, handle) = match rodio::OutputStream::try_default() {
            Ok((s, h)) => (Some(s), Some(h)),
            Err(_) => (None, None),
        };
        Self { stream, handle, sink: None, position: Duration::ZERO, duration: Duration::ZERO, playing: false, last_played_volume: 0.8 }
    }

    pub fn load(&mut self, bytes: Vec<u8>) -> Result<(), String> {
        let (Some(_stream), Some(handle)) = (self.stream.as_ref(), self.handle.as_ref()) else {
            return Err("音频设备不可用".to_string());
        };
        let sink = rodio::Sink::try_new(handle).map_err(|e| format!("音频初始化失败: {e}"))?;
        let source = rodio::Decoder::new(Cursor::new(bytes)).map_err(|e| format!("解码失败: {e}"))?;
        sink.append(source);
        sink.set_volume(self.last_played_volume);
        self.sink = Some(sink);
        self.playing = true;
        Ok(())
    }

    pub fn toggle(&mut self) {
        if let Some(sink) = &self.sink {
            if sink.is_paused() { sink.play(); self.playing = true } else { sink.pause(); self.playing = false }
        }
    }
    pub fn play(&mut self) { if let Some(sink) = &self.sink { sink.play(); self.playing = true } }
    pub fn pause(&mut self) { if let Some(sink) = &self.sink { sink.pause(); self.playing = false } }
    pub fn stop(&mut self) { if let Some(sink) = self.sink.take() { sink.stop(); } self.playing = false; self.position = Duration::ZERO; }
    pub fn set_volume(&mut self, v: f32) {
        self.last_played_volume = v.max(0.0).min(1.0);
        if let Some(sink) = &self.sink { sink.set_volume(self.last_played_volume) }
    }
    pub fn volume(&self) -> f32 { self.last_played_volume }
    pub fn is_finished(&self) -> bool { self.sink.as_ref().map(|s| s.empty()).unwrap_or(true) }
    pub fn get_pos(&self) -> Duration {
        self.sink.as_ref().map(|s| s.get_pos()).unwrap_or(Duration::ZERO)
    }
}

pub fn _keep<T>(_: Arc<Mutex<T>>) {}
