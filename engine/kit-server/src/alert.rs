//! Operator alerts: one line each to the Discord webhook in `RUNIC_NOTIFY_WEBHOOK` (content
//! `notify` lines, server up and down, sales, new players, trouble). No webhook, no alerts. Each
//! kind is capped per hour, so a bad day cannot flood the channel, and a post never blocks.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const HOUR: Duration = Duration::from_secs(3600);

/// The webhook body: Discord's shape, with every mention (`@everyone`, users, roles) switched off.
fn body(line: &str) -> String {
    let content: String = line.chars().take(1900).collect(); // format: under Discord's 2000 character cap
    serde_json::json!({ "content": content, "allowed_mentions": { "parse": [] } }).to_string()
}

/// Posts `line` as alert `kind`, at most `per_hour` of that kind in any hour. Returns the
/// thread waiting on the post, for a caller about to exit; everyone else drops it.
pub(crate) fn post(kind: &'static str, per_hour: usize, line: &str) -> Option<JoinHandle<()>> {
    static SENT: Mutex<Option<Limits>> = Mutex::new(None);
    let url = crate::env_var("RUNIC_NOTIFY_WEBHOOK")?;
    let allowed = (SENT.lock().unwrap_or_else(|e| e.into_inner()))
        .get_or_insert_with(Limits::default)
        .allow(kind, per_hour, Instant::now())?;
    let line = if allowed {
        line.to_string()
    } else {
        format!("{line}\n(more {kind} alerts are muted for up to an hour)")
    };
    send(&url, &line)
}

// ponytail: shells out to curl, one process per line; an HTTP client and a queue if lines get frequent.
fn send(url: &str, line: &str) -> Option<JoinHandle<()>> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let child = Command::new("curl")
        .args(["-fsS", "-m", "10", "-H", "Content-Type: application/json"])
        .args(["--data-binary", "@-", url])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn();
    match child {
        Ok(mut child) => {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(body(line).as_bytes());
            }
            Some(std::thread::spawn(move || {
                if !child.wait().is_ok_and(|s| s.success()) {
                    eprintln!("kit-server: notify webhook failed");
                }
            }))
        }
        Err(e) => {
            eprintln!("kit-server: notify webhook: {e}");
            None
        }
    }
}

/// Posts per kind in the last hour.
#[derive(Default)]
struct Limits(HashMap<&'static str, VecDeque<Instant>>);

impl Limits {
    /// `Some(true)` to send, `Some(false)` for the last one this hour (it says so), `None` to drop.
    fn allow(&mut self, kind: &'static str, per_hour: usize, now: Instant) -> Option<bool> {
        let sent = self.0.entry(kind).or_default();
        sent.retain(|&t| now.duration_since(t) < HOUR);
        if sent.len() >= per_hour {
            return None;
        }
        sent.push_back(now);
        Some(sent.len() < per_hour)
    }
}

/// A condition that alerts once when it has held for `raise` and once more when it has been
/// clear for `clear`, however often it is checked in between.
pub(crate) struct Episode {
    raise: Duration,
    clear: Duration,
    on: bool,
    since: Option<Instant>,
}

impl Episode {
    pub(crate) fn new(raise: Duration, clear: Duration) -> Self {
        Self {
            raise,
            clear,
            on: false,
            since: None,
        }
    }

    /// `Some(true)` when an episode starts, `Some(false)` when it ends.
    pub(crate) fn update(&mut self, bad: bool, now: Instant) -> Option<bool> {
        if bad == self.on {
            self.since = None;
            return None;
        }
        let since = *self.since.get_or_insert(now);
        let hold = if bad { self.raise } else { self.clear };
        if now.duration_since(since) < hold {
            return None;
        }
        (self.on, self.since) = (bad, None);
        Some(bad)
    }
}

/// Hits per key: true once when a key reaches `n` hits within `window`.
pub(crate) struct Strikes {
    n: usize,
    window: Duration,
    hits: HashMap<String, VecDeque<Instant>>,
}

impl Strikes {
    pub(crate) fn new(n: usize, window: Duration) -> Self {
        Self {
            n,
            window,
            hits: HashMap::new(),
        }
    }

    pub(crate) fn hit(&mut self, key: &str, now: Instant) -> bool {
        let window = self.window;
        self.hits.retain(|_, q| {
            q.retain(|&t| now.duration_since(t) < window);
            !q.is_empty()
        });
        let q = self.hits.entry(key.to_string()).or_default();
        q.push_back(now);
        q.len() == self.n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_cannot_ping_and_fits_discord() {
        let body: serde_json::Value =
            serde_json::from_str(&body(&"@everyone ".repeat(400))).unwrap();
        assert_eq!(body["content"].as_str().unwrap().chars().count(), 1900);
        assert_eq!(body["allowed_mentions"]["parse"], serde_json::json!([]));
    }

    #[test]
    fn no_webhook_posts_nothing() {
        // SAFETY: no other test in this binary reads or writes this variable.
        unsafe { std::env::remove_var("RUNIC_NOTIFY_WEBHOOK") };
        assert!(post("test", 1, "hello").is_none());
    }

    #[test]
    fn each_kind_is_capped_per_hour_and_says_so() {
        let mut l = Limits::default();
        let t = Instant::now();
        assert_eq!(l.allow("a", 2, t), Some(true));
        assert_eq!(
            l.allow("a", 2, t),
            Some(false),
            "the last one says more are muted"
        );
        assert_eq!(l.allow("a", 2, t), None);
        assert_eq!(l.allow("b", 2, t), Some(true), "kinds are counted apart");
        assert_eq!(l.allow("a", 2, t + HOUR), Some(true));
    }

    #[test]
    fn an_episode_alerts_once_and_once_on_recovery() {
        let s = Duration::from_secs;
        let mut e = Episode::new(s(300), s(0));
        let t = Instant::now();
        assert_eq!(e.update(true, t), None);
        assert_eq!(e.update(true, t + s(200)), None, "not yet five minutes");
        assert_eq!(e.update(true, t + s(300)), Some(true));
        assert_eq!(e.update(true, t + s(900)), None, "one alert per episode");
        assert_eq!(e.update(false, t + s(901)), Some(false), "recovery");
        assert_eq!(e.update(false, t + s(902)), None);
        // A blip shorter than `raise` is not an episode.
        assert_eq!(e.update(true, t + s(1000)), None);
        assert_eq!(e.update(false, t + s(1010)), None);
        assert_eq!(e.update(true, t + s(1301)), None);
    }

    #[test]
    fn strikes_fire_once_at_n_within_the_window() {
        let s = Duration::from_secs;
        let mut k = Strikes::new(3, s(600));
        let t = Instant::now();
        assert!(!k.hit("ann", t));
        assert!(!k.hit("ann", t + s(1)));
        assert!(!k.hit("bob", t + s(2)));
        assert!(k.hit("ann", t + s(3)));
        assert!(!k.hit("ann", t + s(4)), "once per run of hits");
        assert!(!k.hit("bob", t + s(700)), "old hits age out");
    }
}
