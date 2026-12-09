//! Sounds, music and patches for the client's audio loaders.
//!
//! - `sounds/<id>.wav` (index 4): PCM WAV (8, 16, 24 or 32-bit integer, any channels and
//!   rate), or `sounds/<id>.ogg` (Ogg Vorbis, decoded here), written as a mono 8-bit WAV,
//!   which the client's sound loader reads beside the synth format. The client plays 8-bit
//!   samples, so nothing is lost. A loop comes from the WAV's `smpl` chunk or from
//!   `sounds/<id>.json` (`{ "loop": [start, end] }`) and is kept as a `smpl` chunk.
//! - `music/<id>.mid` (index 6) and `jingles/<id>.mid` (index 11): standard MIDI files,
//!   stored as they are; the client's track loader takes a file starting `MThd` as MIDI.
//! - `patches/<id>.json` (index 15): an instrument for MIDI program `id` (bank * 128 +
//!   program; 128 is the drum kit), sounds over key ranges, encoded in the patch format
//!   `MusicPatch` reads.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::Deserialize;

use crate::build::{CacheWriter, numbered, parse};
use crate::invalid;

const SOUNDS_INDEX: u8 = 4;
const TRACKS_INDEX: u8 = 6;
const JINGLES_INDEX: u8 = 11;
const PATCHES_INDEX: u8 = 15;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    /// Key ranges, each playing one sound; keys outside every range are silent.
    pub samples: Vec<Sample>,
    /// `[key, amp]` points scaling each key's volume by amp / 64, linear between points.
    #[serde(default)]
    pub volume_curve: Vec<(u8, u8)>,
    /// `[key, offset]` points adding to each key's pan (even, -128 to 128), linear between.
    #[serde(default)]
    pub pan_curve: Vec<(u8, i16)>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sample {
    /// First and last key, inclusive.
    pub keys: [u8; 2],
    /// The authored sound (index 4).
    pub sound: u32,
    /// The key at which the sound plays at its own pitch.
    #[serde(default = "middle_c")]
    pub root_key: u8,
    /// Fine tuning in 1/256 semitones; positive is sharper.
    #[serde(default)]
    pub tune: i16,
    /// Hold the note by repeating the sound's loop.
    #[serde(default, rename = "loop")]
    pub looped: bool,
    /// 1 to 255; OSRS's instruments sit around 32.
    #[serde(default = "default_volume")]
    pub volume: u16,
    /// -64 (left) to 64 (right), in steps of 4.
    #[serde(default)]
    pub pan: i8,
    /// A note cuts the channel's sounding notes of the same class (0 to 126).
    #[serde(default)]
    pub exclusive_class: Option<u8>,
    #[serde(default)]
    pub envelope: Envelope,
}

/// Amplitudes are 0 to 64 (64 = full); times are synth ticks / 256, 0 to 255.
#[derive(Debug, Default, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    /// `[time, amp]` points while the note is held, the first at time 0.
    #[serde(default)]
    pub volume: Vec<(u8, u8)>,
    #[serde(default)]
    pub volume_rate: u8,
    /// `[time, amp]` points after note-off, from an implicit `[0, 64]`, ending at amp 0.
    #[serde(default)]
    pub release: Vec<(u8, u8)>,
    #[serde(default)]
    pub release_rate: u8,
    /// Exponential fade while held; 0 is none.
    #[serde(default)]
    pub decay: u8,
    #[serde(default)]
    pub decay_modifier: u8,
    #[serde(default)]
    pub vibrato_rate: u8,
    #[serde(default)]
    pub vibrato_depth: u8,
    #[serde(default)]
    pub vibrato_delay: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SoundMeta {
    /// Loop start and end in frames, end exclusive.
    #[serde(rename = "loop")]
    looped: Option<(u32, u32)>,
}

fn middle_c() -> u8 {
    60
}

fn default_volume() -> u16 {
    32
}

/// Encodes one source file, given its path and bytes.
type Encode = dyn Fn(&Path, &[u8]) -> io::Result<Vec<u8>>;

/// Every audio file of a source directory, encoded.
#[derive(Default)]
pub struct Audio {
    pub sounds: Vec<(u32, Vec<u8>)>,
    pub tracks: Vec<(u32, Vec<u8>)>,
    pub jingles: Vec<(u32, Vec<u8>)>,
    pub patches: Vec<(u32, Vec<u8>)>,
}

impl Audio {
    pub fn read(dir: &Path) -> io::Result<Self> {
        let each = |sub: &str, ext: &str, f: &Encode| {
            numbered(dir, sub, ext)?
                .into_iter()
                .map(|(id, path)| {
                    let at = |e: io::Error| invalid(format!("{}: {e}", path.display()));
                    Ok((id, f(&path, &std::fs::read(&path)?).map_err(at)?))
                })
                .collect::<io::Result<Vec<_>>>()
        };
        let midi = |_: &Path, b: &[u8]| check_midi(b).map(|()| b.to_vec());
        let sound = |path: &Path, b: &[u8]| {
            let mut pcm = if path.extension().is_some_and(|e| e == "ogg") {
                read_ogg(b)?
            } else {
                read_wav(b)?
            };
            let meta = path.with_extension("json");
            if meta.exists() {
                let m: SoundMeta = parse(&meta)?;
                pcm.looped = m.looped.or(pcm.looped);
            }
            write_wav(&pcm)
        };
        let mut sounds = each("sounds", "wav", &sound)?;
        sounds.extend(each("sounds", "ogg", &sound)?);
        sounds.sort_by_key(|s| s.0);
        if let Some(w) = sounds.windows(2).find(|w| w[0].0 == w[1].0) {
            return Err(invalid(format!("sounds: two files for sound {}", w[0].0)));
        }
        for (id, path) in numbered(dir, "sounds", "json")? {
            if !sounds.iter().any(|s| s.0 == id) {
                return Err(invalid(format!("{}: no sound {id}", path.display())));
            }
        }
        let patches = numbered(dir, "patches", "json")?
            .into_iter()
            .map(|(id, path)| {
                let p: Patch = parse(&path)?;
                Ok((
                    id,
                    encode_patch(&p).map_err(|e| invalid(format!("{}: {e}", path.display())))?,
                ))
            })
            .collect::<io::Result<_>>()?;
        Ok(Self {
            sounds,
            tracks: each("music", "mid", &midi)?,
            jingles: each("jingles", "mid", &midi)?,
            patches,
        })
    }

    /// One archive per id, file 0, as the client's `getFileSmart` looks them up.
    pub fn encode_into(&self, w: &mut CacheWriter) -> io::Result<()> {
        for (index, list) in [
            (SOUNDS_INDEX, &self.sounds),
            (TRACKS_INDEX, &self.tracks),
            (JINGLES_INDEX, &self.jingles),
            (PATCHES_INDEX, &self.patches),
        ] {
            for (id, bytes) in list {
                w.put_archive(index, *id, BTreeMap::from([(0, bytes.clone())]))?;
            }
        }
        Ok(())
    }
}

fn check_midi(b: &[u8]) -> io::Result<()> {
    if b.len() < 14 || &b[..4] != b"MThd" {
        return Err(invalid("not a standard MIDI file (no MThd header)"));
    }
    Ok(())
}

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// Mono unsigned 8-bit samples, with an optional loop (frames, end exclusive).
struct Pcm {
    rate: u32,
    mono: Vec<u8>,
    looped: Option<(u32, u32)>,
}

/// A PCM WAV mixed down to mono 8-bit, with the first loop of its `smpl` chunk.
fn read_wav(b: &[u8]) -> io::Result<Pcm> {
    if b.len() < 12 || &b[..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return Err(invalid("not a RIFF WAVE file"));
    }
    let (mut fmt, mut data, mut looped) = (None, None, None);
    let mut at = 12;
    while at + 8 <= b.len() {
        let len = u32_at(b, at + 4) as usize;
        let body = b
            .get(at + 8..at + 8 + len)
            .ok_or_else(|| invalid("wav chunk runs past the end"))?;
        match &b[at..at + 4] {
            b"fmt " if len >= 16 => fmt = Some(body),
            b"data" => data = Some(body),
            // The smpl loop end is inclusive.
            b"smpl" if len >= 60 && u32_at(body, 28) > 0 => {
                looped = Some((u32_at(body, 44), u32_at(body, 48) + 1));
            }
            _ => {}
        }
        at += 8 + len + (len & 1);
    }
    let fmt = fmt.ok_or_else(|| invalid("wav has no fmt chunk"))?;
    let data = data.ok_or_else(|| invalid("wav has no data chunk"))?;
    let (tag, channels, rate, bits) = (
        u16_at(fmt, 0),
        u16_at(fmt, 2),
        u32_at(fmt, 4),
        u16_at(fmt, 14),
    );
    // 0xfffe is WAVE_FORMAT_EXTENSIBLE; its subformat must be PCM too.
    let pcm = tag == 1 || (tag == 0xfffe && fmt.len() >= 26 && u16_at(fmt, 24) == 1);
    if !pcm || channels == 0 || rate == 0 || ![8, 16, 24, 32].contains(&bits) {
        return Err(invalid(format!(
            "wav must be integer PCM of 8, 16, 24 or 32 bits (format {tag:#x}, {bits} bits, {channels} channels)"
        )));
    }
    let width = usize::from(bits / 8);
    let frame = width * usize::from(channels);
    // Each sample as a signed value scaled to 32 bits, averaged over the channels.
    let sample = |s: &[u8]| -> i64 {
        if width == 1 {
            return (i64::from(s[0]) - 128) << 24;
        }
        let mut v = [0u8; 4];
        v[4 - width..].copy_from_slice(s);
        i64::from(i32::from_le_bytes(v))
    };
    let mono = data
        .chunks_exact(frame)
        .map(|f| {
            let sum: i64 = f.chunks_exact(width).map(sample).sum();
            let v = (sum / i64::from(channels)) >> 24;
            (v + 128) as u8
        })
        .collect();
    Ok(Pcm { rate, mono, looped })
}

/// An Ogg Vorbis file decoded and mixed down to mono 8-bit.
fn read_ogg(b: &[u8]) -> io::Result<Pcm> {
    let err = |e: lewton::VorbisError| invalid(format!("ogg vorbis: {e}"));
    let mut r = lewton::inside_ogg::OggStreamReader::new(io::Cursor::new(b)).map_err(err)?;
    let channels = usize::from(r.ident_hdr.audio_channels);
    let mut mono = Vec::new();
    while let Some(packet) = r.read_dec_packet_itl().map_err(err)? {
        mono.extend(packet.chunks_exact(channels).map(|f| {
            let sum: i32 = f.iter().map(|&s| i32::from(s)).sum();
            ((sum / channels as i32) >> 8) as u8 ^ 0x80
        }));
    }
    Ok(Pcm {
        rate: r.ident_hdr.audio_sample_rate,
        mono,
        looped: None,
    })
}

/// The mono 8-bit WAV the client reads, with a one-loop `smpl` chunk when it loops.
fn write_wav(p: &Pcm) -> io::Result<Vec<u8>> {
    let frames = p.mono.len() as u32;
    if let Some((start, end)) = p.looped
        && !(start < end && end <= frames)
    {
        return Err(invalid(format!(
            "loop {start}..{end} must be a non-empty range within the {frames} frames"
        )));
    }
    let pad = frames & 1;
    let smpl = if p.looped.is_some() { 8 + 60 } else { 0 };
    let mut out = Vec::with_capacity(44 + p.mono.len() + 1 + smpl as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + frames + pad + smpl).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    for v in [1u16, 1] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(&p.rate.to_le_bytes());
    out.extend_from_slice(&p.rate.to_le_bytes());
    for v in [1u16, 8] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&frames.to_le_bytes());
    out.extend_from_slice(&p.mono);
    if pad == 1 {
        out.push(0);
    }
    if let Some((start, end)) = p.looped {
        out.extend_from_slice(b"smpl");
        // 9 header fields (one loop at 28), then cue id, type, start, end (inclusive),
        // fraction and play count.
        let mut fields = [0u32; 15];
        fields[7] = 1;
        fields[11] = start;
        fields[12] = end - 1;
        out.extend_from_slice(&60u32.to_le_bytes());
        for f in fields {
            out.extend_from_slice(&f.to_le_bytes());
        }
    }
    Ok(out)
}

/// A PCM WAV, mixed down to mono 8-bit (unsigned, as WAV stores 8-bit) at its own rate,
/// keeping its `smpl` loop.
pub fn encode_wav(b: &[u8]) -> io::Result<Vec<u8>> {
    write_wav(&read_wav(b)?)
}

/// Run lengths but the last (the decoder runs the last to the end) and each run's value.
fn runs<T: PartialEq + Copy>(v: &[T]) -> (Vec<u8>, Vec<T>) {
    let (mut lens, mut vals) = (Vec::<u8>::new(), Vec::new());
    for &x in v {
        match lens.last_mut() {
            Some(n) if vals.last() == Some(&x) => *n += 1,
            _ => {
                lens.push(1);
                vals.push(x);
            }
        }
    }
    lens.pop();
    (lens, vals)
}

/// Time deltas: each time is the previous plus one plus its byte.
fn time_deltas(b: &mut Vec<u8>, mut prev: i32, times: impl Iterator<Item = u8>) {
    for t in times {
        b.push((i32::from(t) - prev - 1) as u8);
        prev = i32::from(t);
    }
}

fn check(ok: bool, msg: &str) -> io::Result<()> {
    if ok { Ok(()) } else { Err(invalid(msg)) }
}

fn increasing(points: impl Iterator<Item = u8>, from: i32, what: &str) -> io::Result<()> {
    let mut prev = from;
    for t in points {
        check(i32::from(t) > prev, &format!("{what} times must increase"))?;
        prev = i32::from(t);
    }
    Ok(())
}

impl Envelope {
    fn check(&self) -> io::Result<()> {
        let e = self;
        check(
            e.volume.len() < 256 && e.release.len() < 256,
            "an envelope has at most 255 points",
        )?;
        if let Some(&(t, _)) = e.volume.first() {
            check(t == 0, "the volume envelope starts at time 0")?;
        }
        increasing(e.volume.iter().map(|p| p.0), -1, "volume envelope")?;
        increasing(e.release.iter().map(|p| p.0), 0, "release envelope")?;
        if let Some(&(_, a)) = e.release.last() {
            check(a == 0, "the release envelope ends at amp 0")?;
        }
        check(
            !e.volume.is_empty() || e.volume_rate == 0,
            "volume_rate needs a volume envelope",
        )?;
        check(
            !e.release.is_empty() || e.release_rate == 0,
            "release_rate needs a release envelope",
        )?;
        check(
            e.decay > 0 || e.decay_modifier == 0,
            "decay_modifier needs a decay",
        )?;
        check(
            e.vibrato_rate > 0 || e.vibrato_depth == 0,
            "vibrato_depth needs a vibrato_rate",
        )?;
        check(
            e.vibrato_depth > 0 || e.vibrato_delay == 0,
            "vibrato_delay needs a vibrato_depth",
        )
    }
}

/// A patch in the field order `MusicPatch`'s constructor reads. Per-key values are run
/// coded over the keys; class, pan and envelope runs skip the silent keys.
pub fn encode_patch(p: &Patch) -> io::Result<Vec<u8>> {
    check(!p.samples.is_empty(), "a patch needs at least one sample")?;
    let mut of: [Option<usize>; 128] = [None; 128];
    for (i, s) in p.samples.iter().enumerate() {
        let [lo, hi] = s.keys;
        check(
            lo <= hi && hi <= 127,
            "keys must be [first, last] within 0 to 127",
        )?;
        check(s.root_key <= 127, "root_key must be 0 to 127")?;
        check((1..=255).contains(&s.volume), "volume must be 1 to 255")?;
        check(
            (-64..=64).contains(&s.pan) && s.pan % 4 == 0,
            "pan must be -64 to 64 in steps of 4",
        )?;
        check(
            s.exclusive_class.is_none_or(|c| c <= 126),
            "exclusive_class must be 0 to 126",
        )?;
        check(
            (0..32768).contains(&(i32::from(s.root_key) * 256 - i32::from(s.tune))),
            "tune takes the pitch below key 0",
        )?;
        s.envelope.check()?;
        for k in lo..=hi {
            if of[usize::from(k)].replace(i).is_some() {
                return Err(invalid(format!("key {k} is in two samples")));
            }
        }
    }
    increasing(p.volume_curve.iter().map(|c| c.0), -1, "volume_curve key")?;
    increasing(p.pan_curve.iter().map(|c| c.0), -1, "pan_curve key")?;
    check(
        (p.volume_curve.iter().map(|c| c.0))
            .chain(p.pan_curve.iter().map(|c| c.0))
            .all(|k| k <= 127),
        "curve keys must be 0 to 127",
    )?;
    check(
        p.pan_curve
            .iter()
            .all(|c| (-128..=128).contains(&c.1) && c.1 % 2 == 0),
        "pan_curve offsets must be even, -128 to 128",
    )?;
    check(
        p.volume_curve.len() < 256 && p.pan_curve.len() < 256,
        "a curve has at most 255 points",
    )?;

    let sounding: Vec<&Sample> = of.iter().flatten().map(|&i| &p.samples[i]).collect();
    // Envelope nodes in order of first use, as the decoder numbers new nodes.
    let mut nodes: Vec<&Envelope> = Vec::new();
    let node_of: Vec<usize> = sounding
        .iter()
        .map(|s| match nodes.iter().position(|n| **n == s.envelope) {
            Some(n) => n,
            None => {
                nodes.push(&s.envelope);
                nodes.len() - 1
            }
        })
        .collect();

    let mut b = Vec::new();
    let section = |b: &mut Vec<u8>, (lens, vals): (Vec<u8>, Vec<u8>)| {
        b.extend(lens);
        b.push(0);
        b.extend(vals);
    };
    let classes: Vec<u8> = sounding
        .iter()
        .map(|s| s.exclusive_class.map_or(0, |c| c + 1))
        .collect();
    section(&mut b, runs(&classes));
    let pans: Vec<u8> = sounding.iter().map(|s| (s.pan / 4) as u8).collect();
    section(&mut b, runs(&pans));
    let (lens, vals) = runs(&node_of);
    b.extend(&lens);
    b.push(0);
    // Runs 0 and 1 take nodes 0 and 1; later runs a fresh node (0) or an earlier one.
    for r in 2..vals.len() {
        let (t, prev) = (vals[r], vals[r - 1]);
        b.push(if !vals[..r].contains(&t) {
            0
        } else if t < prev {
            t as u8 + 1
        } else {
            t as u8
        });
    }
    for n in &nodes {
        b.push(n.volume.len() as u8);
        b.push(n.release.len() as u8);
    }
    b.push(p.volume_curve.len() as u8);
    b.push(p.pan_curve.len() as u8);

    // Sample id: (sound << 2) + (loop << 1) + 1, bit 0 clear (a sound effect, not a music
    // sample); the decoder moves the loop bit into the pitch offset's sign.
    let key: Vec<(u64, u8)> = of
        .iter()
        .map(|i| {
            i.map_or((0, 0), |i| {
                let s = &p.samples[i];
                (
                    (u64::from(s.sound) << 2) + (u64::from(s.looped) << 1) + 1,
                    (s.volume - 1) as u8,
                )
            })
        })
        .collect();
    let (lens, vals) = runs(&key);
    b.extend(&lens);
    b.push(0);
    // Pitch offsets (root_key * 256 - tune), delta coded mod 65536: low bytes, then high.
    let pitch: Vec<u16> = of
        .iter()
        .map(|i| {
            i.map_or(0, |i| {
                (i32::from(p.samples[i].root_key) * 256 - i32::from(p.samples[i].tune)) as u16
            })
        })
        .collect();
    let deltas: Vec<u16> = (0..128)
        .map(|k| pitch[k].wrapping_sub(if k == 0 { 0 } else { pitch[k - 1] }))
        .collect();
    b.extend(deltas.iter().map(|d| *d as u8));
    b.extend(deltas.iter().map(|d| (d >> 8) as u8));
    for (id, _) in &vals {
        let mut groups = vec![(id & 0x7f) as u8];
        let mut rest = id >> 7;
        while rest > 0 {
            groups.push((rest & 0x7f) as u8 | 0x80);
            rest >>= 7;
        }
        b.extend(groups.iter().rev());
    }
    b.extend(vals.iter().filter(|v| v.0 > 0).map(|v| v.1));
    b.push(39); // global volume 40, as OSRS's instruments

    for n in &nodes {
        b.extend(n.volume.iter().map(|p| p.1));
        b.extend(
            n.release
                .iter()
                .take(n.release.len().saturating_sub(1))
                .map(|p| p.1),
        );
    }
    b.extend(p.volume_curve.iter().map(|c| c.1));
    b.extend(p.pan_curve.iter().map(|c| (c.1 / 2) as u8));
    for n in &nodes {
        time_deltas(&mut b, 0, n.release.iter().map(|p| p.0));
    }
    for n in &nodes {
        time_deltas(&mut b, 0, n.volume.iter().skip(1).map(|p| p.0));
    }
    for curve in [
        p.volume_curve.iter().map(|c| c.0).collect::<Vec<_>>(),
        p.pan_curve.iter().map(|c| c.0).collect(),
    ] {
        if let Some((&first, rest)) = curve.split_first() {
            b.push(first);
            time_deltas(&mut b, i32::from(first), rest.iter().copied());
        }
    }
    b.extend(nodes.iter().map(|n| n.decay));
    for n in &nodes {
        if !n.volume.is_empty() {
            b.push(n.volume_rate);
        }
        if !n.release.is_empty() {
            b.push(n.release_rate);
        }
        if n.decay > 0 {
            b.push(n.decay_modifier);
        }
    }
    b.extend(nodes.iter().map(|n| n.vibrato_rate));
    b.extend(
        nodes
            .iter()
            .filter(|n| n.vibrato_rate > 0)
            .map(|n| n.vibrato_depth),
    );
    b.extend(
        nodes
            .iter()
            .filter(|n| n.vibrato_depth > 0)
            .map(|n| n.vibrato_delay),
    );
    Ok(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(channels: u16, bits: u16, data: &[u8]) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0".to_vec();
        b.extend(channels.to_le_bytes());
        b.extend(8000u32.to_le_bytes());
        b.extend((8000 * u32::from(channels * bits / 8)).to_le_bytes());
        b.extend((channels * bits / 8).to_le_bytes());
        b.extend(bits.to_le_bytes());
        b.extend(b"LIST\x02\0\0\0ab");
        b.extend(b"data");
        b.extend((data.len() as u32).to_le_bytes());
        b.extend(data);
        b
    }

    #[test]
    fn wav_mixes_down_to_mono_8_bit() {
        // Stereo 16-bit: (32767, -32768) averages to 0; (16384, 16384) to 64.
        let src = wav(2, 16, &[0xff, 0x7f, 0x00, 0x80, 0x00, 0x40, 0x00, 0x40]);
        let out = encode_wav(&src).unwrap();
        assert_eq!(&out[..4], b"RIFF");
        assert_eq!(u16_at(&out, 22), 1, "mono");
        assert_eq!(u32_at(&out, 24), 8000, "rate kept");
        assert_eq!(u16_at(&out, 34), 8, "8-bit");
        assert_eq!(&out[44..46], &[127, 192]);
        assert_eq!(out.len(), 46);
        // 8-bit mono stays as it is.
        let src = wav(1, 8, &[0, 128, 255]);
        assert_eq!(&encode_wav(&src).unwrap()[44..47], &[0, 128, 255]);
        assert!(encode_wav(b"RIFF\0\0\0\0WAVE").is_err(), "no chunks");
        let mut float = wav(1, 32, &[0; 4]);
        float[20] = 3;
        assert!(encode_wav(&float).is_err(), "IEEE float");
    }

    #[test]
    fn wav_keeps_its_loop() {
        let mut src = wav(1, 8, &[1, 2, 3, 4, 5]);
        src.push(0);
        // A smpl chunk with one loop over frames 1 to 3 (inclusive).
        src.extend(b"smpl\x3c\0\0\0");
        let mut fields = [0u32; 15];
        (fields[7], fields[11], fields[12]) = (1, 1, 3);
        src.extend(fields.iter().flat_map(|f| f.to_le_bytes()));
        let out = encode_wav(&src).unwrap();
        assert_eq!(u32_at(&out, 4) as usize, out.len() - 8);
        assert_eq!(&out[44..50], &[1, 2, 3, 4, 5, 0], "data, padded");
        assert_eq!(&out[50..58], b"smpl\x3c\0\0\0");
        assert_eq!([28, 44, 48].map(|at| u32_at(&out[58..], at)), [1, 1, 3]);
        assert_eq!(out.len(), 58 + 60);
        let bad = Pcm {
            rate: 8000,
            mono: vec![0; 4],
            looped: Some((2, 5)),
        };
        assert!(write_wav(&bad).is_err(), "loop past the end");
    }

    #[test]
    fn ogg_decodes_to_mono_8_bit() {
        let hello = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/cache-source");
        let pcm = read_ogg(&std::fs::read(hello.join("sounds/20002.ogg")).unwrap()).unwrap();
        assert_eq!(pcm.rate, 22050);
        assert!(
            (11025..11025 + 2048).contains(&pcm.mono.len()),
            "{}",
            pcm.mono.len()
        );
        // A 0.5 amplitude sine: peaks near 128 +- 64.
        let (lo, hi) = (
            pcm.mono.iter().min().unwrap(),
            pcm.mono.iter().max().unwrap(),
        );
        assert!((60..=68).contains(&(128 - i32::from(*lo))), "{lo}");
        assert!((60..=68).contains(&(i32::from(*hi) - 128)), "{hi}");
        assert!(read_ogg(b"OggS not really").is_err());
    }

    fn sample(keys: [u8; 2], sound: u32) -> Sample {
        serde_json::from_value(serde_json::json!({ "keys": keys, "sound": sound })).unwrap()
    }

    #[test]
    fn patch_layout() {
        let mut one = sample([0, 127], 300);
        (one.root_key, one.volume) = (64, 100);
        let p = encode_patch(&Patch {
            samples: vec![one],
            volume_curve: vec![],
            pan_curve: vec![],
        })
        .unwrap();
        assert_eq!(&p[..10], &[0; 10]);
        assert_eq!(p.len(), 10 + 256 + 2 + 4);
        assert_eq!(p[10 + 128], 64);
        // (300 << 2) + 1 = 1201 = 9 * 128 + 49.
        assert_eq!(&p[266..268], &[0x89, 49]);
        assert_eq!(&p[268..], &[99, 39, 0, 0]);
        assert!(check_midi(b"MThd\0\0\0\x06\0\0\0\x01\0\x60").is_ok());
        assert!(check_midi(b"RIFF").is_err());
    }

    #[test]
    fn patch_ranges_envelopes_and_curves() {
        let p: Patch = serde_json::from_str(
            r#"{
                "samples": [
                    { "keys": [0, 59], "sound": 1, "volume": 100 },
                    { "keys": [60, 127], "sound": 2, "root_key": 72, "loop": true, "pan": -64,
                      "exclusive_class": 3, "envelope": {
                        "volume": [[0, 64], [10, 32]], "volume_rate": 5,
                        "release": [[4, 16], [9, 0]], "release_rate": 6,
                        "decay": 7, "decay_modifier": 8,
                        "vibrato_rate": 9, "vibrato_depth": 10, "vibrato_delay": 11 } }
                ],
                "volume_curve": [[0, 64], [127, 32]],
                "pan_curve": [[10, -4]]
            }"#,
        )
        .unwrap();
        let mut want = vec![
            60, 0, 0, 4, // class runs: classes none and 3 (+ 1)
            60, 0, 0, 0xf0, // pan runs: centre and -64 / 4
            60, 0, // envelope node runs: nodes 0 and 1
            0, 0, 2, 2, // node 0 has no envelopes; node 1 two volume and release points
            2, 1, // volume and pan curve points
            60, 0, // key runs
        ];
        // Pitch offsets 60 * 256 then 72 * 256, delta coded: low bytes, high bytes.
        want.extend([0; 128]);
        want.push(60);
        want.extend([0; 59]);
        want.push(12);
        want.extend([0; 67]);
        want.extend([
            5, 11, // sample ids: (1 << 2) + 1; (2 << 2) + loop (2) + 1
            99, 31, 39, // volumes, global volume
            64, 32, 16, // node 1 volume amps, release amps but the last
            64, 32, 0xfe, // curve amps; pan offset -4 / 2
            3, 4, // release times 4, 9
            9, // volume time 10
            0, 126, 10, // curve keys
            0, 7, // decay
            5, 6, 8, // node 1 rates and decay modifier
            0, 9, 10, 11, // vibrato rate, depth, delay
        ]);
        assert_eq!(encode_patch(&p).unwrap(), want);

        // Nodes 0, 1, 0, 2, 1 code runs 2.. as an earlier node (+1 when below the last), or 0
        // for a new one.
        let env = |rate| Envelope {
            vibrato_rate: rate,
            ..Envelope::default()
        };
        let mut samples: Vec<Sample> = (0..5).map(|i| sample([i * 10, i * 10 + 9], 1)).collect();
        for (s, rate) in samples.iter_mut().zip([0, 1, 0, 2, 1]) {
            s.envelope = env(rate);
        }
        let p = encode_patch(&Patch {
            samples,
            volume_curve: vec![],
            pan_curve: vec![],
        })
        .unwrap();
        assert_eq!(&p[4..12], &[10, 10, 10, 10, 0, 1, 0, 2]);

        for bad in [
            r#"{ "samples": [] }"#,
            r#"{ "samples": [{ "keys": [0, 10], "sound": 1 }, { "keys": [10, 20], "sound": 1 }] }"#,
            r#"{ "samples": [{ "keys": [0, 128], "sound": 1 }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "root_key": 128 }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "volume": 256 }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "pan": 2 }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "tune": 1 , "root_key": 0 }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "envelope": { "volume": [[1, 64]] } }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "envelope": { "release": [[4, 8]] } }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1, "envelope": { "vibrato_depth": 1 } }] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1 }], "volume_curve": [[5, 1], [5, 2]] }"#,
            r#"{ "samples": [{ "keys": [0, 1], "sound": 1 }], "pan_curve": [[5, 3]] }"#,
        ] {
            let p: Patch = serde_json::from_str(bad).unwrap();
            assert!(encode_patch(&p).is_err(), "{bad}");
        }
    }
}
