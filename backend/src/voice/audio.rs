// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The sound of a call. One thread takes the microphone in 10 ms blocks, removes the echo of
//! what is being played, and encodes it; and turns everyone else's packets back into one
//! stream for the speakers. All of it runs at 48 kHz, mono, 16 bit.

use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use neteq::{AudioFrame, NetEq, RtpHeader, RtpPacketInfo, SdpAudioFormat};
use ropus::{Application, Bitrate, Channels, Encoder, InbandFec, Signal};
use sonora::config::{AdaptiveDigital, EchoCanceller, GainController2, HighPassFilter, NoiseSuppression};
use sonora::{AudioProcessing, StreamConfig};
use sonora_common_audio::push_sinc_resampler::PushSincResampler;
use tokio::sync::mpsc::UnboundedSender;

pub(crate) const RATE: u32 = 48_000;
/// 10 ms.
pub(crate) const BLOCK: usize = 480;
/// 20 ms, one packet.
const FRAME: usize = BLOCK * 2;
pub(crate) const PAYLOAD_TYPE: u8 = 111;
/// People heard at once, at most.
const MAX_VOICES: usize = 64;
/// Someone silent this long gives up their buffer.
const FORGET: Duration = Duration::from_secs(5);
/// Louder than this is speech (dBFS); it stays "speaking" for a moment after.
const SPEECH: f32 = -48.0;
const HOLD: Duration = Duration::from_millis(350);
/// Audio is sent without gaps at first: the server waits a few seconds to hear someone
/// before it passes them on.
const WARM_UP: Duration = Duration::from_secs(12);
/// A device that takes or gives nothing for this long is replaced by a clock.
const STALLED: Duration = Duration::from_millis(250);

/// ...and opened again after this.
const REOPEN: Duration = Duration::from_secs(3);

/// One packet of someone else's voice.
pub(crate) struct Heard {
    pub ssrc: u32,
    pub seq: u16,
    pub time: u32,
    pub payload: Arc<[u8]>,
}

pub(crate) enum ToEngine {
    Heard(Heard),
    Quiet { muted: bool, deafened: bool },
    /// Use other devices (None: the system's own choice).
    Devices(Choice),
    /// How loud one voice plays (1: as it comes).
    Gain { ssrc: u32, gain: f32 },
    /// How loud one person plays; the connection turns this into [`ToEngine::Gain`].
    Person { user: String, gain: f32 },
    Tone(Tone),
}

/// Sounds the engine makes itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Tone {
    /// Someone came in, or left.
    Join,
    Leave,
    /// Someone calls you. Goes on until the engine stops.
    Ring,
    /// You call someone, and it rings there. Goes on as well.
    Ringback,
}

impl Tone {
    /// Notes (start and length in ms, pitch), how loud, and when it starts again (0: never).
    fn notes(self) -> (&'static [(u32, u32, f32)], f32, u32) {
        match self {
            Tone::Join => (&[(0, 110, 523.3), (90, 170, 784.0)], 0.10, 0),
            Tone::Leave => (&[(0, 110, 784.0), (90, 170, 523.3)], 0.10, 0),
            Tone::Ring => (&[(0, 260, 659.3), (180, 260, 784.0), (360, 420, 1046.5), (900, 260, 659.3), (1080, 260, 784.0), (1260, 420, 1046.5)], 0.20, 3200),
            Tone::Ringback => (&[(0, 1000, 425.0)], 0.06, 4000),
        }
    }

    /// Sample `n`, or nothing once it is over.
    fn sample(self, n: u32) -> Option<f32> {
        let (notes, loud, every) = self.notes();
        let ms = RATE / 1000;
        let n = if every > 0 { n % (every * ms) } else { n };
        if every == 0 && notes.iter().all(|(at, long, _)| n >= (at + long) * ms) {
            return None;
        }
        let sum: f32 = notes
            .iter()
            .filter(|(at, long, _)| (at * ms..(at + long) * ms).contains(&n))
            .map(|(at, long, hz)| {
                let t = (n - at * ms) as f32 / RATE as f32;
                let left = *long as f32 / 1000.0 - t;
                // Starts and ends softly, so nothing clicks.
                let shape = (t / 0.008).min(1.0) * (left / 0.05).min(1.0);
                (t * hz * std::f32::consts::TAU).sin() * shape
            })
            .sum();
        Some(sum * loud * 32_767.0)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum FromEngine {
    /// 20 ms of your voice.
    Said { time: u32, level: i8, speech: bool, payload: Vec<u8> },
    /// Someone started or stopped speaking; no SSRC: you.
    Speaking { ssrc: Option<u32>, on: bool },
    /// The microphone or the speakers don't work. The call goes on.
    Trouble(Trouble),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Trouble {
    NoMicrophone,
    NoSpeakers,
    /// The microphone only gives perfect silence: the system is blocking it.
    SilentMicrophone,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Choice {
    pub input: Option<String>,
    pub output: Option<String>,
}

/// Samples between a device's own thread and the engine.
pub(crate) struct Ring {
    pub rate: u32,
    q: Mutex<Queue>,
}

#[derive(Default)]
struct Queue {
    samples: VecDeque<i16>,
    /// The most samples taken or given at once.
    burst: usize,
    /// When the device last did anything.
    moved: Option<Instant>,
    gone: bool,
}

impl Ring {
    pub fn new(rate: u32) -> Arc<Self> {
        Arc::new(Self { rate, q: Mutex::default() })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Queue> {
        self.q.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// For the microphone: at most half a second waits.
    pub fn put(&self, samples: impl ExactSizeIterator<Item = i16>) {
        let mut q = self.lock();
        q.burst = q.burst.max(samples.len());
        q.moved = Some(Instant::now());
        q.samples.extend(samples);
        let most = self.rate as usize / 2;
        if q.samples.len() > most {
            let extra = q.samples.len() - most;
            q.samples.drain(..extra);
        }
    }

    /// For the speakers: silence when there isn't enough.
    pub fn take(&self, n: usize, mut each: impl FnMut(i16)) {
        let mut q = self.lock();
        q.burst = q.burst.max(n);
        q.moved = Some(Instant::now());
        for _ in 0..n {
            each(q.samples.pop_front().unwrap_or(0));
        }
    }

    /// The device failed, was unplugged, or is no longer the system's choice.
    pub fn lose(&self) {
        self.lock().gone = true;
    }

    /// Time to open it again: it said so, or it has been still for long.
    fn lost(&self, since: Instant) -> bool {
        let q = self.lock();
        q.gone || q.moved.unwrap_or(since).elapsed() > REOPEN
    }

    fn stalled(&self, since: Instant) -> bool {
        self.lock().moved.unwrap_or(since).elapsed() > STALLED
    }
}

/// Open devices. Dropping it closes them.
pub(crate) struct Mic {
    pub ring: Arc<Ring>,
    /// The system already removes echo and noise.
    pub clean: bool,
    pub _open: Box<dyn std::any::Any>,
}

pub(crate) struct Speakers {
    pub ring: Arc<Ring>,
    pub _open: Box<dyn std::any::Any>,
}

/// Where sound comes from and goes to. Used on the engine's thread only.
pub(crate) trait Devices {
    fn mic(&mut self, id: Option<&str>) -> Result<Mic, ()>;
    fn speakers(&mut self, id: Option<&str>) -> Result<Speakers, ()>;
}

/// Converts whole 10 ms blocks between a device's rate and ours.
struct Convert(Option<PushSincResampler>);

impl Convert {
    fn new(from: u32, to: u32) -> Self {
        Self((from != to).then(|| PushSincResampler::new(from as usize / 100, to as usize / 100)))
    }

    fn run(&mut self, input: Vec<i16>, out: usize) -> Vec<i16> {
        match &mut self.0 {
            None => input,
            Some(r) => {
                let mut v = vec![0; out];
                r.resample_i16(&input, &mut v);
                v
            }
        }
    }
}

fn level(block: &[i16]) -> f32 {
    let sum: f64 = block.iter().map(|s| (f64::from(*s) / 32768.0).powi(2)).sum();
    (10.0 * (sum / block.len().max(1) as f64).max(1e-13).log10()) as f32
}

/// Turns levels into "speaking" and back, without flicker.
#[derive(Default)]
struct Meter {
    on: bool,
    loud: Option<Instant>,
}

impl Meter {
    /// Some(new state) when it changed.
    fn hear(&mut self, db: f32, now: Instant) -> Option<bool> {
        if db > SPEECH {
            self.loud = Some(now);
        }
        let on = self.loud.is_some_and(|t| now.duration_since(t) < HOLD);
        (on != self.on).then(|| {
            self.on = on;
            on
        })
    }
}

struct Voice {
    buffer: NetEq,
    meter: Meter,
    last: Instant,
}

/// Louder than this isn't possible (four times the volume, 12 dB).
const MAX_GAIN: f32 = 4.0;

impl Voice {
    fn new(now: Instant) -> Self {
        let mut buffer = NetEq::builder(neteq::Config { sample_rate_hz: RATE as i32, ..Default::default() }).build();
        let _ = buffer.register_payload_type(PAYLOAD_TYPE.into(), &SdpAudioFormat::new("opus", RATE as i32, 2));
        Self { buffer, meter: Meter::default(), last: now }
    }
}

struct Engine {
    out: UnboundedSender<FromEngine>,
    started: Instant,
    voices: HashMap<u32, Voice>,
    /// Voices played louder or softer than they come.
    gains: HashMap<u32, f32>,
    tone: Option<(Tone, u32)>,
    frame: AudioFrame,
    muted: bool,
    deafened: bool,
    processing: AudioProcessing,
    /// Whether that takes noise out.
    noise: bool,
    encoder: Encoder,
    /// Processed samples waiting to fill a packet.
    said: Vec<i16>,
    time: u32,
    me: Meter,
    /// Blocks of exact zeros from the microphone, in a row.
    zeros: u32,
    told_silent: bool,
}

fn noise_wanted() -> bool {
    super::NOISE.load(std::sync::atomic::Ordering::Relaxed)
}

fn processing(noise: bool) -> AudioProcessing {
    let mono = StreamConfig::new(RATE, 1);
    AudioProcessing::builder()
        .config(sonora::Config {
            high_pass_filter: Some(HighPassFilter::default()),
            echo_canceller: Some(EchoCanceller::default()),
            noise_suppression: noise.then(NoiseSuppression::default),
            gain_controller2: Some(GainController2 { adaptive_digital: Some(AdaptiveDigital::default()), ..Default::default() }),
            ..Default::default()
        })
        .capture_config(mono)
        .render_config(mono)
        .build()
}

fn encoder() -> Option<Encoder> {
    Encoder::builder(RATE, Channels::Mono, Application::Voip)
        .bitrate(Bitrate::Bits(48_000))
        .signal(Signal::Voice)
        .complexity(7)
        .inband_fec(InbandFec::Enabled)
        .packet_loss_perc(8)
        .dtx(true)
        .build()
        .ok()
}

impl Engine {
    fn new(out: UnboundedSender<FromEngine>, muted: bool, deafened: bool) -> Option<Self> {
        let noise = noise_wanted();
        Some(Self {
            out,
            started: Instant::now(),
            voices: HashMap::new(),
            gains: HashMap::new(),
            tone: None,
            frame: AudioFrame::new(),
            muted,
            deafened,
            processing: processing(noise),
            noise,
            encoder: encoder()?,
            said: Vec::with_capacity(FRAME),
            time: rand_u32(),
            me: Meter::default(),
            zeros: 0,
            told_silent: false,
        })
    }

    fn tell(&self, e: FromEngine) {
        let _ = self.out.send(e);
    }

    fn heard(&mut self, p: Heard) {
        let now = Instant::now();
        if !self.voices.contains_key(&p.ssrc) && self.voices.len() >= MAX_VOICES {
            return;
        }
        let v = self.voices.entry(p.ssrc).or_insert_with(|| Voice::new(now));
        v.last = now;
        let h = RtpHeader { marker_bit: false, payload_type: PAYLOAD_TYPE, sequence_number: p.seq, timestamp: p.time, ssrc: p.ssrc };
        let at = now.duration_since(self.started).as_micros() as i64;
        // A packet it can't use is a packet lost.
        let _ = v.buffer.insert_packet(&h, &p.payload, RtpPacketInfo::new(&h, Some(at)));
    }

    /// The next 10 ms for the speakers.
    fn play(&mut self) -> Vec<i16> {
        let now = Instant::now();
        let mut mix = [0i32; BLOCK];
        let mut news = vec![];
        self.voices.retain(|ssrc, v| {
            let silent = now.duration_since(v.last) > FORGET;
            if !silent && v.buffer.get_audio(&mut self.frame, None).is_ok() {
                let step = self.frame.num_channels.max(1);
                let n = self.frame.samples_per_channel.min(BLOCK);
                let mut mono = [0i16; BLOCK];
                for (to, from) in mono[..n].iter_mut().zip(self.frame.data().chunks_exact(step)) {
                    *to = (from.iter().map(|s| i32::from(*s)).sum::<i32>() / step as i32) as i16;
                }
                let gain = self.gains.get(ssrc).copied().unwrap_or(1.0);
                for (m, s) in mix.iter_mut().zip(mono) {
                    *m += (f32::from(s) * gain) as i32;
                }
                if let Some(on) = v.meter.hear(level(&mono), now) {
                    news.push(FromEngine::Speaking { ssrc: Some(*ssrc), on });
                }
            } else if v.meter.on {
                v.meter.on = false;
                news.push(FromEngine::Speaking { ssrc: Some(*ssrc), on: false });
            }
            !silent
        });
        for n in news {
            self.tell(n);
        }
        if self.deafened {
            mix = [0; BLOCK];
        }
        if let Some((tone, at)) = &mut self.tone {
            let mut over = false;
            for m in &mut mix {
                match tone.sample(*at) {
                    Some(s) => *m += s as i32,
                    None => over = true,
                }
                *at = at.wrapping_add(1);
            }
            if over {
                self.tone = None;
            }
        }
        let block: Vec<i16> = mix.iter().map(|s| soften(*s)).collect();
        let mut ignored = [0i16; BLOCK];
        let _ = self.processing.process_render_i16(&block, &mut ignored);
        block
    }

    /// 10 ms from the microphone; `delay`: until what is played now comes back in it.
    fn capture(&mut self, block: &[i16], delay: i32, clean: bool, real: bool) {
        let now = Instant::now();
        let quiet = self.muted || self.deafened;
        if real && !quiet {
            self.zeros = if block.iter().all(|s| *s == 0) { self.zeros + 1 } else { 0 };
            if self.zeros == 300 && !self.told_silent {
                self.told_silent = true;
                self.tell(FromEngine::Trouble(Trouble::SilentMicrophone));
            }
        }
        let mut done = vec![0i16; BLOCK];
        if self.noise != noise_wanted() {
            self.noise = !self.noise;
            self.processing = processing(self.noise);
        }
        if quiet {
            // Stays silent.
        } else if clean {
            done.copy_from_slice(block);
        } else {
            let _ = self.processing.set_stream_delay_ms(delay.clamp(0, 500));
            if self.processing.process_capture_i16(block, &mut done).is_err() {
                done.copy_from_slice(block);
            }
        }
        let db = if quiet { -127.0 } else { level(&done) };
        if let Some(on) = self.me.hear(db, now) {
            self.tell(FromEngine::Speaking { ssrc: None, on });
        }
        self.said.extend_from_slice(&done);
        if self.said.len() < FRAME {
            return;
        }
        let mut packet = [0u8; 1275];
        let n = self.encoder.encode(&self.said, &mut packet).unwrap_or(0);
        self.said.clear();
        self.time = self.time.wrapping_add(FRAME as u32);
        // One or two bytes: Opus has nothing to say, and a gap says it just as well.
        if n > 2 || (n > 0 && self.started.elapsed() < WARM_UP) {
            self.tell(FromEngine::Said { time: self.time, level: db.clamp(-127.0, 0.0) as i8, speech: self.me.on, payload: packet[..n].to_vec() });
        }
    }
}

/// Several loud people at once: bend the peaks instead of cutting them.
fn soften(s: i32) -> i16 {
    const KNEE: f32 = 24_000.0;
    let v = s as f32;
    if v.abs() <= KNEE {
        return s as i16;
    }
    let room = 32_767.0 - KNEE;
    ((KNEE + room * ((v.abs() - KNEE) / room).tanh()) * v.signum()) as i16
}

pub(crate) fn rand_u32() -> u32 {
    rand::random()
}

/// Run a call's sound until `rx` closes. Blocks: give it a thread.
pub(crate) fn run(mut devices: Box<dyn Devices>, mut choice: Choice, muted: bool, deafened: bool, rx: Receiver<ToEngine>, out: UnboundedSender<FromEngine>) {
    let Some(mut e) = Engine::new(out, muted, deafened) else { return };
    let mut mic: Option<(Mic, Convert, Instant)> = None;
    let mut speakers: Option<(Speakers, Convert, Instant)> = None;
    let (mut try_mic, mut try_speakers) = (true, true);
    // Clocks for when a device doesn't keep time.
    let (mut heard_at, mut played_at) = (Instant::now(), Instant::now());
    let block = Duration::from_millis(10);
    let mut looked = Instant::now();
    let (mut told_mic, mut told_speakers) = (false, false);
    loop {
        // A device that went away is tried again, and now and then one that never opened: a
        // headset may be plugged in at any time.
        if mic.as_ref().is_some_and(|(m, _, since)| m.ring.lost(*since)) {
            mic = None;
            try_mic = true;
        }
        if speakers.as_ref().is_some_and(|(s, _, since)| s.ring.lost(*since)) {
            speakers = None;
            try_speakers = true;
        }
        if looked.elapsed() > REOPEN {
            looked = Instant::now();
            try_mic |= mic.is_none();
            try_speakers |= speakers.is_none();
        }
        // Devices: the microphone is open only while it is needed.
        let quiet = e.muted || e.deafened;
        if quiet {
            mic = None;
            try_mic = true;
        } else if mic.is_none() && try_mic {
            try_mic = false;
            match devices.mic(choice.input.as_deref()) {
                Ok(m) => {
                    let c = Convert::new(m.ring.rate, RATE);
                    mic = Some((m, c, Instant::now()));
                    (e.zeros, told_mic) = (0, false);
                }
                Err(()) if told_mic => {}
                Err(()) => {
                    told_mic = true;
                    e.tell(FromEngine::Trouble(Trouble::NoMicrophone));
                }
            }
        }
        if speakers.is_none() && try_speakers {
            try_speakers = false;
            match devices.speakers(choice.output.as_deref()) {
                Ok(s) => {
                    let c = Convert::new(RATE, s.ring.rate);
                    speakers = Some((s, c, Instant::now()));
                    told_speakers = false;
                }
                Err(()) if told_speakers => {}
                Err(()) => {
                    told_speakers = true;
                    e.tell(FromEngine::Trouble(Trouble::NoSpeakers));
                }
            }
        }

        // Play: keep just enough ready for the device.
        let mut waiting_ms = 0;
        let mut ticking = false;
        if let Some((s, convert, since)) = &mut speakers
            && !s.ring.stalled(*since)
        {
            ticking = true;
            let step = s.ring.rate as usize / 100;
            loop {
                let (have, burst) = {
                    let q = s.ring.lock();
                    (q.samples.len(), q.burst)
                };
                waiting_ms = (have / (step / 10).max(1)) as i32;
                if have >= burst + step {
                    break;
                }
                let next = convert.run(e.play(), step);
                s.ring.lock().samples.extend(next);
            }
            played_at = Instant::now();
        }
        if !ticking {
            // Nobody listens, but who is speaking still shows.
            while played_at.elapsed() >= block {
                e.play();
                played_at += block;
            }
        }

        // Record.
        let mut ticking = false;
        if let Some((m, convert, since)) = &mut mic
            && !m.ring.stalled(*since)
        {
            ticking = true;
            let step = m.ring.rate as usize / 100;
            loop {
                let input: Vec<i16> = {
                    let mut q = m.ring.lock();
                    if q.samples.len() < step {
                        break;
                    }
                    q.samples.drain(..step).collect()
                };
                let b = convert.run(input, BLOCK);
                e.capture(&b, waiting_ms + 25, m.clean, true);
            }
            heard_at = Instant::now();
        }
        if !ticking {
            while heard_at.elapsed() >= block {
                e.capture(&[0; BLOCK], 0, true, false);
                heard_at += block;
            }
        }

        // Packets and settings; at most 4 ms, which keeps the devices fed.
        let mut next = match rx.recv_timeout(Duration::from_millis(4)) {
            Ok(m) => Some(m),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        while let Some(m) = next.take() {
            match m {
                ToEngine::Heard(p) => e.heard(p),
                ToEngine::Gain { ssrc, gain } => {
                    if e.gains.len() < 1000 || e.gains.contains_key(&ssrc) {
                        e.gains.insert(ssrc, if gain.is_finite() { gain.clamp(0.0, MAX_GAIN) } else { 1.0 });
                    }
                }
                ToEngine::Person { .. } => {}
                ToEngine::Tone(t) => e.tone = Some((t, 0)),
                ToEngine::Quiet { muted, deafened } => (e.muted, e.deafened) = (muted, deafened),
                ToEngine::Devices(c) => {
                    if c.input != choice.input {
                        mic = None;
                        try_mic = true;
                        e.told_silent = false;
                    }
                    if c.output != choice.output {
                        speakers = None;
                        try_speakers = true;
                    }
                    choice = c;
                }
            }
            next = match rx.try_recv() {
                Ok(m) => Some(m),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => return,
            };
        }
    }
}

/// A running engine. Dropping it stops the sound.
pub(crate) struct Sound(Sender<ToEngine>);

impl Sound {
    pub fn start(
        devices: impl FnOnce() -> Box<dyn Devices> + Send + 'static,
        choice: Choice,
        muted: bool,
        deafened: bool,
        out: UnboundedSender<FromEngine>,
    ) -> Option<Self> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new().name("voice".into()).spawn(move || run(devices(), choice, muted, deafened, rx, out)).ok()?;
        Some(Self(tx))
    }

    pub fn send(&self, m: ToEngine) {
        let _ = self.0.send(m);
    }
}

#[cfg(test)]
pub(crate) mod fake {
    //! Devices for tests: a microphone that hears a tone, and speakers that remember.
    use super::*;

    pub(crate) struct Fake {
        pub tone: f32,
        pub played: Arc<Mutex<Vec<i16>>>,
        pub rate: u32,
    }

    struct Stop(Arc<std::sync::atomic::AtomicBool>);
    impl Drop for Stop {
        fn drop(&mut self) {
            self.0.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }

    /// Runs `f` every 10 ms until dropped, without drifting.
    fn every(mut f: impl FnMut() + Send + 'static) -> Box<dyn std::any::Any> {
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let s = stop.clone();
        std::thread::spawn(move || {
            let mut at = Instant::now();
            while !s.load(std::sync::atomic::Ordering::Relaxed) {
                f();
                at += Duration::from_millis(10);
                std::thread::sleep(at.saturating_duration_since(Instant::now()));
            }
        });
        Box::new(Stop(stop))
    }

    impl Devices for Fake {
        fn mic(&mut self, _: Option<&str>) -> Result<Mic, ()> {
            let ring = Ring::new(self.rate);
            let (r, tone, rate) = (ring.clone(), self.tone, self.rate as f32);
            let mut n = 0u64;
            let open = every(move || {
                let block: Vec<i16> = (0..r.rate as usize / 100)
                    .map(|_| {
                        n += 1;
                        // Syllables, so noise suppression takes it for speech.
                        let env = if (n / (r.rate as u64 / 5)) % 3 == 2 { 0.1 } else { 1.0 };
                        ((n as f32 * tone * std::f32::consts::TAU / rate).sin() * 9000.0 * env) as i16
                    })
                    .collect();
                r.put(block.into_iter());
            });
            Ok(Mic { ring, clean: true, _open: open })
        }

        fn speakers(&mut self, _: Option<&str>) -> Result<Speakers, ()> {
            let ring = Ring::new(self.rate);
            let (r, played) = (ring.clone(), self.played.clone());
            let open = every(move || {
                let mut p = played.lock().unwrap();
                r.take(r.rate as usize / 100, |s| p.push(s));
            });
            Ok(Speakers { ring, _open: open })
        }
    }

    /// The pitch of a recording: from its typical wave, so that a gap left by a busy machine doesn't
    /// count as a lower tone. (Averaged over ten waves at a time, as one is a whole number of samples.)
    pub(crate) fn pitch(pcm: &[i16], rate: u32) -> f32 {
        let ups: Vec<usize> = pcm.windows(2).enumerate().filter(|(_, w)| w[0] < 0 && w[1] >= 0).map(|(i, _)| i).collect();
        let mut tens: Vec<usize> = ups.windows(11).map(|w| w[10] - w[0]).collect();
        tens.sort_unstable();
        tens.get(tens.len() / 2).map_or(0.0, |t| rate as f32 * 10.0 / *t as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loud_sums_bend_and_quiet_ones_pass() {
        assert_eq!(soften(1234), 1234);
        assert_eq!(soften(-24_000), -24_000);
        assert!(soften(60_000) > 31_000);
        assert!(soften(-60_000) < -31_000);
        assert!(soften(26_000) < 26_000);
    }

    #[test]
    fn tones_end_or_go_on_and_never_click() {
        let whole = |t: Tone, n: u32| (0..n).map_while(|i| t.sample(i)).collect::<Vec<_>>();
        for t in [Tone::Join, Tone::Leave, Tone::Ring, Tone::Ringback] {
            let s = whole(t, RATE * 8);
            assert_eq!(s.len() < RATE as usize, matches!(t, Tone::Join | Tone::Leave), "{t:?}");
            assert!(s.windows(2).all(|w| (w[0] - w[1]).abs() < 1700.0), "{t:?} clicks");
            assert!(s.iter().all(|v| v.abs() < 16_000.0) && s.iter().any(|v| v.abs() > 1000.0), "{t:?}");
        }
    }

    #[test]
    fn speaking_holds_through_short_gaps() {
        let mut m = Meter::default();
        let t = Instant::now();
        assert_eq!(m.hear(-60.0, t), None);
        assert_eq!(m.hear(-20.0, t), Some(true));
        assert_eq!(m.hear(-60.0, t + Duration::from_millis(200)), None);
        assert_eq!(m.hear(-60.0, t + Duration::from_millis(400)), Some(false));
    }

    /// What one engine says, another plays, through devices of an awkward rate.
    #[test]
    fn a_voice_comes_out_as_it_went_in() {
        let played = Arc::new(Mutex::new(vec![]));
        let (a_tx, mut a_rx) = tokio::sync::mpsc::unbounded_channel();
        let (b_tx, mut b_rx) = tokio::sync::mpsc::unbounded_channel();
        let p = played.clone();
        let a = Sound::start(move || Box::new(fake::Fake { tone: 440.0, played: Default::default(), rate: 44_100 }), Choice::default(), false, false, a_tx).unwrap();
        let b = Sound::start(move || Box::new(fake::Fake { tone: 0.0, played: p, rate: 44_100 }), Choice::default(), true, false, b_tx).unwrap();
        let started = Instant::now();
        let (mut seq, mut speech) = (0u16, false);
        while started.elapsed() < Duration::from_secs(4) {
            while let Ok(m) = a_rx.try_recv() {
                if let FromEngine::Said { time, payload, speech: s, .. } = m {
                    seq = seq.wrapping_add(1);
                    speech |= s;
                    // One packet in twelve is lost.
                    if seq % 12 != 5 {
                        b.send(ToEngine::Heard(Heard { ssrc: 9, seq, time, payload: payload.into() }));
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(speech, "the tone counts as speech");
        let mut spoke = false;
        while let Ok(m) = b_rx.try_recv() {
            spoke |= m == FromEngine::Speaking { ssrc: Some(9), on: true };
            assert!(!matches!(m, FromEngine::Said { speech: true, .. }), "muted, so never speaking");
        }
        assert!(spoke, "the listener sees who speaks");
        let p = played.lock().unwrap();
        let tail = &p[p.len() - 88_200..];
        let hz = fake::pitch(tail, 44_100);
        assert!((hz - 440.0).abs() < 12.0, "{hz} Hz");
        assert!(level(tail) > -20.0, "{} dB", level(tail));
        drop((a, b));
    }

    /// Muting stops the voice at once, and the packets keep the call alive.
    #[test]
    fn muted_sends_only_silence() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let s = Sound::start(|| Box::new(fake::Fake { tone: 300.0, played: Default::default(), rate: 48_000 }), Choice::default(), true, false, tx).unwrap();
        std::thread::sleep(Duration::from_millis(1200));
        let mut n = 0;
        while let Ok(m) = rx.try_recv() {
            if let FromEngine::Said { level, speech, .. } = m {
                n += 1;
                assert!(level == -127 && !speech);
            }
        }
        assert!((40..=65).contains(&n), "{n} packets in 1.2 s");
        drop(s);
    }
}
