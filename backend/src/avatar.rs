// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Avatar image handling (pure, synchronous; call from `spawn_blocking`).
//!
//! Incoming avatars are untrusted: they are size-checked, decoded with
//! strict limits by the `image` crate, cropped square, downscaled and
//! re-encoded as PNG before anything is handed to the UI.

use std::collections::{HashMap, HashSet};
use std::io::Cursor;

use base64::Engine;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, ImageReader, Limits};
use sha1::{Digest, Sha1};

/// Largest avatar payload we accept from the network.
pub const MAX_INCOMING_BYTES: usize = 1024 * 1024;
/// Largest local file we accept for `set_avatar`.
pub const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
/// Edge length of avatars sent to the UI.
pub const UI_SIZE: u32 = 128;
/// Edge length of avatars we publish.
pub const PUBLISH_SIZE: u32 = 256;

pub fn sha1_hex(bytes: &[u8]) -> String {
    let digest = Sha1::digest(bytes);
    let mut s = String::with_capacity(40);
    for b in digest.iter() {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Decode an image with hard limits on dimensions and allocations.
pub fn decode_limited(bytes: &[u8]) -> Result<DynamicImage, String> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "unrecognised image data".to_string())?;
    match reader.format() {
        Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::WebP) => {}
        _ => return Err("unsupported image format (use PNG, JPEG, GIF or WebP)".into()),
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|e| format!("could not decode image: {e}"))
}

/// A picture somebody else uploaded. What a browser would still show, Arkta shows too: a PNG with
/// a wrong checksum or a missing end, and one larger than usual (read one at a time, since it
/// needs more memory).
fn decode_incoming(bytes: &[u8]) -> Result<DynamicImage, String> {
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let first = match decode_limited(bytes) {
        Ok(img) => return Ok(img),
        Err(e) => e,
    };
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| first.clone())?;
    match reader.format() {
        Some(ImageFormat::Png) => return decode_png_leniently(bytes).ok_or(first),
        Some(ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::WebP) => {}
        _ => return Err(first),
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(BIG_SIDE);
    limits.max_image_height = Some(BIG_SIDE);
    limits.max_alloc = Some(BIG_ALLOC as u64);
    reader.limits(limits);
    reader.decode().map_err(|_| first)
}

const BIG_SIDE: u32 = 12_000;
const BIG_ALLOC: usize = 160 * 1024 * 1024;

/// The PNG's picture (the first one, if it moves), as far as it can be read.
fn decode_png_leniently(bytes: &[u8]) -> Option<DynamicImage> {
    let mut dec = png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: BIG_ALLOC });
    dec.ignore_checksums(true);
    dec.set_ignore_text_chunk(true);
    dec.set_ignore_iccp_chunk(true);
    dec.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = dec.read_info().ok()?;
    let (w, h) = reader.info().size();
    let size = reader.output_buffer_size().filter(|n| *n <= BIG_ALLOC)?;
    if w == 0 || h == 0 || w > BIG_SIDE || h > BIG_SIDE {
        return None;
    }
    let color = reader.output_color_type().0;
    let mut buf = vec![0u8; size];
    // Stopping early leaves the rest empty; nothing at all is no picture.
    if reader.next_frame(&mut buf).is_err() && buf.iter().all(|b| *b == 0) {
        return None;
    }
    Some(match color {
        png::ColorType::Grayscale => DynamicImage::ImageLuma8(image::GrayImage::from_raw(w, h, buf)?),
        png::ColorType::GrayscaleAlpha => DynamicImage::ImageLumaA8(image::GrayAlphaImage::from_raw(w, h, buf)?),
        png::ColorType::Rgb => DynamicImage::ImageRgb8(image::RgbImage::from_raw(w, h, buf)?),
        png::ColorType::Rgba => DynamicImage::ImageRgba8(image::RgbaImage::from_raw(w, h, buf)?),
        png::ColorType::Indexed => return None,
    })
}

/// Whether these first bytes are a moving picture (GIF, APNG or animated WebP): its first frame
/// comes first, so the start of the file is enough to show it.
pub fn moves(start: &[u8]) -> bool {
    let head = &start[..start.len().min(64 * 1024)];
    let has = |mark: &[u8]| head.windows(mark.len()).any(|w| w == mark);
    head.starts_with(b"GIF8") || head.starts_with(b"\x89PNG") && has(b"acTL") || head.starts_with(b"RIFF") && has(b"WEBPVP8X") && has(b"ANIM")
}

/// Center-crop to a square and resize to `size`×`size` RGBA, encoded as PNG.
pub fn square_png(img: &DynamicImage, size: u32) -> Result<Vec<u8>, String> {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    let side = w.min(h);
    let cropped = img.crop_imm((w - side) / 2, (h - side) / 2, side, side);
    let resized = cropped.resize_exact(size, size, FilterType::CatmullRom);
    let rgba = DynamicImage::ImageRgba8(resized.to_rgba8());
    let mut out = Vec::new();
    rgba.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(|e| format!("could not encode PNG: {e}"))?;
    Ok(out)
}

pub fn data_uri(png: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}

/// Largest Spacebar avatar or server icon we fetch: its CDN ignores the size
/// asked for and sends the file as it was uploaded (animated GIFs can be several MB).
pub const MAX_SB_IMAGE_BYTES: usize = 24 * 1024 * 1024;

/// Untrusted network avatar → UI data URI.
pub fn incoming_to_data_uri(bytes: &[u8]) -> Result<String, String> {
    incoming_to_data_uri_up_to(bytes, MAX_INCOMING_BYTES)
}

/// As `incoming_to_data_uri`, accepting files up to `cap` bytes.
pub fn incoming_to_data_uri_up_to(bytes: &[u8], cap: usize) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("empty avatar".into());
    }
    if bytes.len() > cap {
        return Err("avatar too large".into());
    }
    let img = decode_incoming(bytes)?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    let side = w.min(h);
    let square = img.crop_imm((w - side) / 2, (h - side) / 2, side, side).resize_exact(UI_SIZE, UI_SIZE, FilterType::CatmullRom);
    // Most avatars are opaque photos: JPEG is a fraction of the PNG's size, and
    // every byte of it is held (as base64 text) by the host and both UI threads.
    if !has_transparency(&square) {
        return jpeg_uri(&square, 85);
    }
    Ok(data_uri(&square_png(&square, UI_SIZE)?))
}

/// Whether any pixel is see-through (an RGBA file whose pixels are all opaque is not).
fn has_transparency(img: &DynamicImage) -> bool {
    img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p.0[3] < 255)
}

fn jpeg_uri(img: &DynamicImage, quality: u8) -> Result<String, String> {
    let rgb = DynamicImage::ImageRgb8(img.to_rgb8());
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)
        .encode_image(&rgb)
        .map_err(|e| format!("could not encode JPEG: {e}"))?;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&out)))
}

/// Banners may be larger than avatars.
pub const MAX_BANNER_BYTES: usize = 4 * 1024 * 1024;

/// Untrusted network banner → 600×240 JPEG data URI (centre-cropped to 5:2).
pub fn banner_to_data_uri(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() > MAX_BANNER_BYTES {
        return Err("banner missing or too large".into());
    }
    let img = decode_incoming(bytes)?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    // Crop to 5:2 around the centre.
    let (cw, ch) = if w * 2 > h * 5 { (h * 5 / 2, h) } else { (w, w * 2 / 5) };
    let (cw, ch) = (cw.max(1), ch.max(1));
    let cropped = img.crop_imm((w - cw) / 2, (h - ch) / 2, cw, ch);
    let resized = cropped.resize_exact(600, 240, FilterType::CatmullRom);
    let rgb = DynamicImage::ImageRgb8(resized.to_rgb8());
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82)
        .encode_image(&rgb)
        .map_err(|e| format!("could not encode JPEG: {e}"))?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&out)
    ))
}

/// Largest message image (attachment or embed) fetched for a preview.
pub const MAX_MEDIA_BYTES: usize = 10 * 1024 * 1024;
/// Largest GIF shown animated (file size, and width or height in pixels).
const GIF_PASS_BYTES: usize = 4 * 1024 * 1024;
const GIF_PASS_SIDE: u32 = 1024;

/// Untrusted message image → preview data URI that fits 480×360 (never
/// enlarged). JPEG, or PNG when the image has transparency.
pub fn media_to_data_uri(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() > MAX_MEDIA_BYTES {
        return Err("image missing or too large".into());
    }
    let img = decode_incoming(bytes)?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    // GIFs are passed on as they are so they keep moving (re-encoding keeps one
    // frame). Only once the first frame decoded, and only modest ones: Lynx keeps
    // the frames in memory. Bigger GIFs fall through to a still picture.
    // One that arrived cut short (no end mark) is only safe as a still picture.
    let whole = bytes[bytes.len().saturating_sub(16)..].contains(&0x3B);
    if bytes.starts_with(b"GIF8") && whole && bytes.len() <= GIF_PASS_BYTES && w <= GIF_PASS_SIDE && h <= GIF_PASS_SIDE {
        return Ok(format!("data:image/gif;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
    }
    let scale = (480.0 / w as f64).min(360.0 / h as f64).min(1.0);
    let (nw, nh) = (((w as f64 * scale).round() as u32).max(1), ((h as f64 * scale).round() as u32).max(1));
    let small = if scale < 1.0 { img.resize_exact(nw, nh, FilterType::CatmullRom) } else { img };
    if has_transparency(&small) {
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(small.to_rgba8())
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .map_err(|e| format!("could not encode PNG: {e}"))?;
        return Ok(data_uri(&out));
    }
    jpeg_uri(&small, 80)
}

/// A user-chosen file prepared for publishing (XEP-0084).
pub struct Prepared {
    pub png: Vec<u8>,
    pub id: String,
    pub size: u32,
}

pub fn prepare_for_publish(file_bytes: &[u8]) -> Result<Prepared, String> {
    if file_bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("image file is larger than 10 MB".into());
    }
    let img = decode_limited(file_bytes)?;
    let png = square_png(&img, PUBLISH_SIZE)?;
    Ok(Prepared {
        id: sha1_hex(&png),
        png,
        size: PUBLISH_SIZE,
    })
}

/// What a picture the user picked is for.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Shape {
    /// Profile picture or server icon: 512×512.
    Square,
    /// 5:2, at most 1200 wide.
    Banner,
    /// At most 128 on its longer side, never cropped.
    Emoji,
    /// A thumbnail in the composer.
    Preview,
}

/// Largest GIF sent as it is, so it keeps moving.
const GIF_KEEP_BYTES: usize = 2 * 1024 * 1024;
const GIF_EMOJI_BYTES: usize = 256 * 1024;

/// A picture from the user's own files. Phone photos are larger than anything accepted from
/// the network (`decode_limited`), and carry their rotation separately.
fn decode_picked(bytes: &[u8]) -> Result<DynamicImage, String> {
    use image::ImageDecoder;
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "That isn't a picture Arkta can read.".to_string())?;
    if !matches!(reader.format(), Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::WebP)) {
        return Err("Use a PNG, JPEG, GIF or WebP picture.".into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(320 * 1024 * 1024);
    reader.limits(limits);
    let bad = |_| "That picture is damaged or too large.".to_string();
    let mut dec = reader.into_decoder().map_err(bad)?;
    let turn = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(dec).map_err(bad)?;
    img.apply_orientation(turn);
    Ok(img)
}

/// The picked picture as a data URI, sized for what it is for. Location and other details in
/// the file are left behind (it is encoded again), except in small GIFs, which are kept whole.
pub fn picked_to_data_uri(bytes: &[u8], shape: Shape) -> Result<String, String> {
    let img = decode_picked(bytes)?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("That picture is empty.".into());
    }
    let gif_cap = if shape == Shape::Emoji { GIF_EMOJI_BYTES } else { GIF_KEEP_BYTES };
    if bytes.starts_with(b"GIF8") && shape != Shape::Preview && bytes.len() <= gif_cap {
        return Ok(format!("data:image/gif;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
    }
    // Scale down to fit; never up.
    let fit = |img: DynamicImage, side: u32| if img.width() > side || img.height() > side { img.resize(side, side, FilterType::CatmullRom) } else { img };
    let out = match shape {
        Shape::Square => {
            let side = w.min(h);
            fit(img.crop_imm((w - side) / 2, (h - side) / 2, side, side), 512)
        }
        Shape::Banner => {
            let (cw, ch) = if u64::from(w) * 2 > u64::from(h) * 5 { (h * 5 / 2, h) } else { (w, w * 2 / 5) };
            let (cw, ch) = (cw.max(1), ch.max(1));
            fit(img.crop_imm((w - cw) / 2, (h - ch) / 2, cw, ch), 1200)
        }
        Shape::Emoji => fit(img, 128),
        Shape::Preview => fit(img, 240),
    };
    if shape == Shape::Emoji || has_transparency(&out) {
        let mut png = Vec::new();
        DynamicImage::ImageRgba8(out.to_rgba8())
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .map_err(|e| format!("could not encode PNG: {e}"))?;
        return Ok(data_uri(&png));
    }
    jpeg_uri(&out, 88)
}

/// Shared avatar cache. Keys of `by_jid` are bare JIDs, room JIDs or
/// `room@service/nick` occupant JIDs; values are the current avatar hash
/// (None = known to have no avatar).
#[derive(Default)]
pub struct Cache {
    pub by_hash: HashMap<String, String>,
    pub by_jid: HashMap<String, Option<String>>,
    /// JIDs with a fetch in flight (dedupe).
    pub inflight: HashSet<String>,
    /// JIDs whose avatar comes from PEP (XEP-0084); vCard hints are ignored.
    pub pep: HashSet<String>,
}

impl Cache {
    /// The cached data URI for a JID, if its current hash is known and decoded.
    pub fn uri_for(&self, jid: &str) -> Option<Option<String>> {
        match self.by_jid.get(jid)? {
            None => Some(None),
            Some(h) => self.by_hash.get(h).map(|u| Some(u.clone())),
        }
    }
}

#[cfg(test)]
mod tests {
    fn gif(w: u32, h: u32, frames: u32) -> Vec<u8> {
        use image::codecs::gif::GifEncoder;
        use image::{Delay, Frame, Rgba, RgbaImage};
        let mut out = Vec::new();
        {
            let mut enc = GifEncoder::new(&mut out);
            for i in 0..frames {
                let img = RgbaImage::from_pixel(w, h, Rgba([(i * 40) as u8, 90, 200, 255]));
                enc.encode_frame(Frame::from_parts(img, 0, 0, Delay::from_numer_denom_ms(80, 1))).unwrap();
            }
        }
        out
    }

    #[test]
    fn picked_pictures_fit_what_they_are_for() {
        let png = |w, h, a| {
            let img = image::RgbaImage::from_pixel(w, h, image::Rgba([9, 9, 200, a]));
            let mut out = Vec::new();
            DynamicImage::ImageRgba8(img).write_to(&mut Cursor::new(&mut out), ImageFormat::Png).unwrap();
            out
        };
        let size = |uri: &str| {
            use base64::Engine;
            let b = base64::engine::general_purpose::STANDARD.decode(uri.split(',').nth(1).unwrap()).unwrap();
            image::load_from_memory(&b).unwrap().dimensions()
        };
        // Wider than anything accepted from the network: a phone photo.
        let photo = png(5000, 1500, 255);
        assert!(decode_limited(&photo).is_err());
        let a = picked_to_data_uri(&photo, Shape::Square).unwrap();
        assert!(a.starts_with("data:image/jpeg"));
        assert_eq!(size(&a), (512, 512));
        assert_eq!(size(&picked_to_data_uri(&photo, Shape::Banner).unwrap()), (1200, 480));
        let e = picked_to_data_uri(&png(300, 100, 0), Shape::Emoji).unwrap();
        assert!(e.starts_with("data:image/png"), "emoji keep transparency");
        assert_eq!(size(&e), (128, 43));
        assert_eq!(size(&picked_to_data_uri(&png(40, 40, 255), Shape::Square).unwrap()), (40, 40), "never enlarged");
        assert!(picked_to_data_uri(b"<svg/>", Shape::Square).is_err());
    }

    #[test]
    fn gifs_keep_their_frames_unless_too_big() {
        let small = gif(160, 100, 3);
        let uri = media_to_data_uri(&small).unwrap();
        assert!(uri.starts_with("data:image/gif;base64,"));
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(&uri[22..]).unwrap(), small, "passed on unchanged");
        // Wider than 1024: a still picture.
        assert!(!media_to_data_uri(&gif(1100, 40, 2)).unwrap().starts_with("data:image/gif"));
        // Cut off part-way: its first frame still shows, as a picture and as an icon.
        let long = gif(160, 100, 40);
        let cut = &long[..long.len() / 3];
        assert!(media_to_data_uri(cut).unwrap().starts_with("data:image/jpeg"));
        assert!(incoming_to_data_uri_up_to(cut, MAX_SB_IMAGE_BYTES).unwrap().starts_with("data:image/"));
        // Bytes that only claim to be a GIF are refused.
        assert!(media_to_data_uri(b"GIF89a not really").is_err());
    }

    use super::*;
    use image::{Rgba, RgbaImage};

    fn png_of(w: u32, h: u32) -> Vec<u8> {
        let img = RgbaImage::from_fn(w, h, |x, _| Rgba([(x % 255) as u8, 10, 200, 255]));
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .unwrap();
        out
    }

    #[test]
    fn crops_and_resizes_to_square() {
        let png = square_png(&decode_limited(&png_of(300, 120)).unwrap(), 128).unwrap();
        let back = decode_limited(&png).unwrap();
        assert_eq!(back.dimensions(), (128, 128));
    }

    #[test]
    fn opaque_avatar_becomes_jpeg_and_see_through_stays_png() {
        let uri = incoming_to_data_uri(&png_of(64, 64)).unwrap();
        assert!(uri.starts_with("data:image/jpeg;base64,"), "{}", &uri[..30]);
        let mut clear = image::RgbaImage::new(64, 64);
        clear.put_pixel(3, 3, image::Rgba([0, 0, 0, 0]));
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(clear).write_to(&mut Cursor::new(&mut out), ImageFormat::Png).unwrap();
        assert!(incoming_to_data_uri(&out).unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn rejects_oversized_incoming() {
        let big = vec![0u8; MAX_INCOMING_BYTES + 1];
        assert_eq!(incoming_to_data_uri(&big).unwrap_err(), "avatar too large");
    }

    #[test]
    fn spacebar_avatars_over_1mb_still_load() {
        // Noise doesn't compress, so this PNG is well over 1 MB, as uploaded avatars can be.
        let mut img = image::RgbImage::new(800, 800);
        let mut x: u32 = 1;
        for p in img.pixels_mut() {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            *p = image::Rgb([x as u8, (x >> 8) as u8, (x >> 16) as u8]);
        }
        let mut big = Vec::new();
        DynamicImage::ImageRgb8(img).write_to(&mut Cursor::new(&mut big), ImageFormat::Png).unwrap();
        assert!(big.len() > MAX_INCOMING_BYTES);
        assert!(incoming_to_data_uri(&big).is_err());
        assert!(incoming_to_data_uri_up_to(&big, MAX_SB_IMAGE_BYTES).unwrap().starts_with("data:image/jpeg;base64,"));
    }

    #[test]
    fn rejects_garbage_and_huge_dimensions() {
        assert!(incoming_to_data_uri(b"not an image at all").is_err());
        assert!(incoming_to_data_uri(&png_of(13_000, 10)).is_err());
    }

    #[test]
    fn what_a_browser_shows_is_shown() {
        let ok = |b: &[u8]| incoming_to_data_uri(b).is_ok_and(|u| u.starts_with("data:image/"));
        let png = png_of(200, 300);
        let n = png.len();
        assert!(ok(&png[..n - 12]), "no end mark");
        assert!(ok(&png[..n * 2 / 3]), "cut short");
        for at in [29, n - 14] {
            let mut bad = png.clone();
            bad[at] ^= 1;
            assert!(ok(&bad), "wrong checksum at {at}");
        }
        assert!(ok(&png_of(5000, 10)) && ok(&png_of(10, 9000)), "larger than usual");
        assert!(!ok(&png[..60]), "nothing of the picture is there");
        assert!(!ok(b"\x89PNG\r\n\x1a\nrubbish"));
        // Same picture as when it isn't damaged.
        assert_eq!(decode_incoming(&png[..n - 12]).unwrap().to_rgba8(), decode_limited(&png).unwrap().to_rgba8());
    }

    #[test]
    fn moving_pictures_are_known_by_their_start() {
        assert!(moves(b"GIF89a") && !moves(&png_of(9, 9)) && !moves(b""));
        assert!(moves(b"\x89PNG\r\n\x1a\n....IHDR....acTL") && moves(b"RIFF....WEBPVP8X....ANIM") && !moves(b"RIFF....WEBPVP8 "));
    }

    #[test]
    fn publish_id_is_sha1_of_png() {
        let p = prepare_for_publish(&png_of(400, 400)).unwrap();
        assert_eq!(p.id, sha1_hex(&p.png));
        assert_eq!(p.id.len(), 40);
    }

    #[test]
    fn sha1_known_vector() {
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
    }
}
