// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Real microphones and speakers. On Mac, Windows and Linux through cpal; on Android the app
//! has them (only it may ask for the microphone) and passes the sound over a local socket.

use super::audio::Devices;
use crate::ipc::SbVoiceDevice;

#[cfg(test)]
pub(crate) type Make = std::sync::Arc<dyn Fn() -> Box<dyn Devices> + Send + Sync>;
/// Tests put devices of their own here.
#[cfg(test)]
pub(crate) static FAKE: std::sync::Mutex<Option<Make>> = std::sync::Mutex::new(None);
/// Held by tests that do, so they take turns.
#[cfg(test)]
pub(crate) static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[cfg_attr(test, allow(unreachable_code))]
pub(crate) fn system() -> Box<dyn Devices> {
    #[cfg(test)]
    {
        // A test never touches the real microphone.
        let made = FAKE.lock().unwrap().clone();
        return made.map_or_else(|| Box::new(super::audio::fake::Fake { tone: 0.0, played: Default::default(), rate: 48_000 }) as Box<dyn Devices>, |f| f());
    }
    Box::new(imp::System)
}

/// Microphones and speakers to choose from.
pub(crate) fn list() -> (Vec<SbVoiceDevice>, Vec<SbVoiceDevice>) {
    imp::list()
}

#[cfg(not(target_os = "android"))]
mod imp {
    use std::sync::Arc;

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{FromSample, Sample, SampleFormat, SizedSample, StreamConfig};

    use super::super::audio::{Devices, Mic, Ring, Speakers};
    use super::SbVoiceDevice;

    pub(crate) struct System;

    fn named(devices: impl Iterator<Item = cpal::Device>) -> Vec<SbVoiceDevice> {
        let mut v: Vec<SbVoiceDevice> = devices
            .filter_map(|d| Some(SbVoiceDevice { id: d.id().ok()?.to_string(), name: d.description().ok()?.name().chars().take(80).collect() }))
            .take(40)
            .collect();
        v.dedup_by(|a, b| a.id == b.id);
        v
    }

    pub(crate) fn list() -> (Vec<SbVoiceDevice>, Vec<SbVoiceDevice>) {
        let host = cpal::default_host();
        (host.input_devices().map(named).unwrap_or_default(), host.output_devices().map(named).unwrap_or_default())
    }

    /// The chosen device, or the system's when it is gone.
    fn find(id: Option<&str>, default: impl Fn(&cpal::Host) -> Option<cpal::Device>) -> Option<cpal::Device> {
        let host = cpal::default_host();
        id.and_then(|i| host.device_by_id(&i.parse().ok()?)).or_else(|| default(&host))
    }

    /// A hiccup passes; anything else means opening it again.
    fn failed(e: &cpal::Error, ring: &Ring) {
        if !matches!(e.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied) {
            ring.lose();
        }
    }

    fn record<T: SizedSample + Send + 'static>(d: &cpal::Device, c: StreamConfig, ring: Arc<Ring>) -> Result<cpal::Stream, cpal::Error>
    where
        i16: FromSample<T>,
    {
        let channels = usize::from(c.channels).max(1);
        let gone = ring.clone();
        // The first channel: averaging would halve a microphone that only fills one.
        d.build_input_stream(c, move |data: &[T], _: &_| ring.put(data.chunks_exact(channels).map(|f| i16::from_sample(f[0]))), move |e| failed(&e, &gone), None)
    }

    fn play<T: SizedSample + FromSample<i16> + Send + 'static>(d: &cpal::Device, c: StreamConfig, ring: Arc<Ring>) -> Result<cpal::Stream, cpal::Error> {
        let channels = usize::from(c.channels).max(1);
        let gone = ring.clone();
        d.build_output_stream(
            c,
            move |data: &mut [T], _: &_| {
                let n = data.len() / channels;
                let mut frames = data.chunks_exact_mut(channels);
                ring.take(n, |s| {
                    if let Some(f) = frames.next() {
                        // Left and right; any further channels stay silent.
                        for (i, to) in f.iter_mut().enumerate() {
                            *to = if i < 2 { T::from_sample(s) } else { T::EQUILIBRIUM };
                        }
                    }
                });
            },
            move |e| failed(&e, &gone),
            None,
        )
    }

    macro_rules! by_format {
        ($format:expr, $f:ident, $($arg:expr),*) => {
            match $format {
                SampleFormat::F32 => $f::<f32>($($arg),*),
                SampleFormat::I16 => $f::<i16>($($arg),*),
                SampleFormat::I32 => $f::<i32>($($arg),*),
                SampleFormat::U16 => $f::<u16>($($arg),*),
                SampleFormat::U8 => $f::<u8>($($arg),*),
                _ => return Err(()),
            }
        };
    }

    impl Devices for System {
        fn mic(&mut self, id: Option<&str>) -> Result<Mic, ()> {
            let d = find(id, |h| h.default_input_device()).ok_or(())?;
            // The device's own rate: another one would change it for every app.
            let c = d.default_input_config().map_err(|_| ())?;
            let ring = Ring::new(c.sample_rate());
            let s = by_format!(c.sample_format(), record, &d, c.config(), ring.clone()).map_err(|_| ())?;
            s.play().map_err(|_| ())?;
            Ok(Mic { ring, clean: false, _open: Box::new(s) })
        }

        fn speakers(&mut self, id: Option<&str>) -> Result<Speakers, ()> {
            let d = find(id, |h| h.default_output_device()).ok_or(())?;
            let c = d.default_output_config().map_err(|_| ())?;
            let ring = Ring::new(c.sample_rate());
            let s = by_format!(c.sample_format(), play, &d, c.config(), ring.clone()).map_err(|_| ())?;
            s.play().map_err(|_| ())?;
            Ok(Speakers { ring, _open: Box::new(s) })
        }
    }
}

/// The app (CallAudio.kt) has the devices. One connection each: `m` for the microphone, `s`
/// for the speakers, as 10 ms blocks of 16 bit samples. The app checks that we are its own.
#[cfg(target_os = "android")]
mod imp {
    use std::io::{Read, Write};
    use std::net::Shutdown;
    use std::os::android::net::SocketAddrExt;
    use std::os::unix::net::{SocketAddr, UnixStream};
    use std::sync::Arc;
    use std::time::Duration;

    use super::super::audio::{BLOCK, Devices, Mic, RATE, Ring, Speakers};
    use super::SbVoiceDevice;

    pub(crate) struct System;

    const BYTES: usize = BLOCK * 2;

    /// The app answers for its own devices.
    pub(crate) fn list() -> (Vec<SbVoiceDevice>, Vec<SbVoiceDevice>) {
        (Vec::new(), Vec::new())
    }

    /// Hangs up when dropped, which ends the thread and closes the device.
    struct Open(UnixStream);

    impl Drop for Open {
        fn drop(&mut self) {
            let _ = self.0.shutdown(Shutdown::Both);
        }
    }

    /// Connects, and gives what the app says about the device once it runs.
    fn open(what: u8) -> std::io::Result<(UnixStream, u8)> {
        let name = std::env::var("ARKTA_AUDIO").map_err(std::io::Error::other)?;
        let mut s = UnixStream::connect_addr(&SocketAddr::from_abstract_name(name)?)?;
        s.set_read_timeout(Some(Duration::from_secs(2)))?;
        s.write_all(&[what])?;
        let mut answer = [0];
        s.read_exact(&mut answer)?;
        s.set_read_timeout(None)?;
        Ok((s, answer[0]))
    }

    fn run(name: &str, s: &UnixStream, ring: &Arc<Ring>, mut each: impl FnMut(&mut UnixStream, &Ring) -> std::io::Result<()> + Send + 'static) -> Result<(), ()> {
        let (mut s, ring) = (s.try_clone().map_err(|_| ())?, ring.clone());
        std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                while each(&mut s, &ring).is_ok() {}
                ring.lose();
            })
            .map(|_| ())
            .map_err(|_| ())
    }

    impl Devices for System {
        fn mic(&mut self, _: Option<&str>) -> Result<Mic, ()> {
            let (s, clean) = open(b'm').map_err(|_| ())?;
            let ring = Ring::new(RATE);
            let mut b = [0; BYTES];
            run("voice-mic", &s, &ring, move |s, ring| {
                s.read_exact(&mut b)?;
                ring.put(b.chunks_exact(2).map(|x| i16::from_le_bytes([x[0], x[1]])));
                Ok(())
            })?;
            Ok(Mic { ring, clean: clean == 1, _open: Box::new(Open(s)) })
        }

        fn speakers(&mut self, _: Option<&str>) -> Result<Speakers, ()> {
            let (s, _) = open(b's').map_err(|_| ())?;
            let ring = Ring::new(RATE);
            let mut b = Vec::with_capacity(BYTES);
            run("voice-speakers", &s, &ring, move |s, ring| {
                // One byte for each block it wants.
                s.read_exact(&mut [0])?;
                b.clear();
                ring.take(BLOCK, |x| b.extend_from_slice(&x.to_le_bytes()));
                s.write_all(&b)
            })?;
            Ok(Speakers { ring, _open: Box::new(Open(s)) })
        }
    }
}
