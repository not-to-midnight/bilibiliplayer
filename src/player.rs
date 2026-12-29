use std::io::Cursor;
use std::time::Duration;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions};
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

pub struct Player {
    stream: Option<rodio::OutputStream>,
    handle: Option<rodio::OutputStreamHandle>,
    sink: Option<rodio::Sink>,
    pub position: Duration,
    pub duration: Duration,
    pub playing: bool,
    last_played_volume: f32,
}

/// 自己实现的 symphonia 解码 Source，绕过 rodio 0.20.1 symphonia 封装在 m4a/DASH 流上的 panic。
struct SymphoniaSource {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    channels: u16,
    sample_rate: u32,
    buffer: Vec<i16>,
    pos: usize,
    total_frames: Option<u64>,
    done: bool,
}

impl SymphoniaSource {
    fn new(bytes: Vec<u8>) -> Result<Self, String> {
        let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
        let mut hint = Hint::new();
        hint.with_extension("m4a");
        let probed = symphonia::default::get_probe()
            .format(&hint, mss, &FormatOptions { enable_gapless: true, ..Default::default() }, &MetadataOptions::default())
            .map_err(|e| format!("探测音频失败: {e}"))?;
        let mut format = probed.format;
        // 先确定 track 参数，再初始化解码器
        let (track_id, params, channels, sample_rate, total_frames) = {
            let track = format.default_track().ok_or_else(|| "没有可用音轨".to_string())?;
            let p = track.codec_params.clone();
            let ch = p.channels.map(|c| c.count() as u16).unwrap_or(2);
            let sr = p.sample_rate.unwrap_or(44100);
            let nf = p.n_frames;
            (track.id, p, ch, sr, nf)
        };
        let decoder = symphonia::default::get_codecs()
            .make(&params, &DecoderOptions::default())
            .map_err(|e| format!("解码器初始化失败: {e}"))?;
        // m4a 的 n_frames 常为 0，用最后一包 ts+dur 估总时长
        let total_frames = total_frames.filter(|n| *n > 0).or_else(|| {
            // 扫描一遍 packet 只能读一次流；这里用 seek 归零前的尽力估算保留 None
            None
        });
        Ok(Self { format, decoder, track_id, channels, sample_rate, buffer: Vec::new(), pos: 0, total_frames, done: false })
    }

    fn fill(&mut self) {
        self.buffer.clear();
        self.pos = 0;
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(_) => { self.done = true; return; }
            };
            if packet.track_id() != self.track_id { continue; }
            match self.decoder.decode(&packet) {
                Ok(decoded) => {
                    let duration = symphonia::core::units::Duration::from(decoded.capacity() as u64);
                    let spec = *decoded.spec();
                    let mut sb = SampleBuffer::<i16>::new(duration, spec);
                    sb.copy_interleaved_ref(decoded);
                    self.buffer.extend_from_slice(sb.samples());
                    if self.channels == 0 { self.channels = spec.channels.count() as u16; }
                    return;
                }
                Err(_) => continue,
            }
        }
    }

    fn seek_to(&mut self, pos: Duration) -> Result<(), String> {
        let time = Time { seconds: pos.as_secs(), frac: pos.subsec_nanos() as f64 / 1e9 };
        self.format.seek(SeekMode::Accurate, SeekTo::Time { time, track_id: Some(self.track_id) })
            .map_err(|e| format!("跳转失败: {e}"))?;
        self.done = false;
        self.buffer.clear();
        self.pos = 0;
        Ok(())
    }
}

impl Iterator for SymphoniaSource {
    type Item = i16;
    fn next(&mut self) -> Option<i16> {
        if self.pos >= self.buffer.len() {
            if self.done { return None; }
            self.fill();
            if self.pos >= self.buffer.len() { return None; }
        }
        let s = self.buffer[self.pos];
        self.pos += 1;
        Some(s)
    }
}

impl rodio::Source for SymphoniaSource {
    fn current_frame_len(&self) -> Option<usize> { Some(self.channels as usize) }
    fn channels(&self) -> u16 { self.channels }
    fn sample_rate(&self) -> u32 { self.sample_rate }
    fn total_duration(&self) -> Option<Duration> {
        self.total_frames.map(|f| Duration::from_secs_f64(f as f64 / self.sample_rate.max(1) as f64))
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.seek_to(pos).map_err(|_| rodio::source::SeekError::NotSupported {
            underlying_source: "SymphoniaSource",
        })
    }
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
        let source = SymphoniaSource::new(bytes)?;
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
    pub fn try_seek(&self, pos: Duration) -> bool {
        self.sink.as_ref().map(|s| s.try_seek(pos).is_ok()).unwrap_or(false)
    }
}
