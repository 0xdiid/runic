//! Token metadata for marketplaces: `GET /api/character/<id>` on the game port, the path the
//! character contract's renderer names. It shows a character's name and whether it is banned, since
//! a ban stays with a sold character. Read-only and public, so it says nothing about the owner.

use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::auth::Accounts;
use crate::gate::Shared;

const PREFIX: &[u8] = b"GET /api/character/";
const MAX_HEAD: usize = 2048;
const READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Whether this connection is a metadata request rather than a game socket.
pub async fn requested(stream: &TcpStream) -> bool {
    let mut head = [0; PREFIX.len()];
    matches!(stream.peek(&mut head).await, Ok(n) if head[..n] == *PREFIX)
}

/// The token id in a request's first line, if it is exactly `GET /api/character/<digits> ...`.
fn token_id(head: &[u8]) -> Option<u64> {
    let rest = head.strip_prefix(PREFIX)?;
    let end = rest.iter().position(|b| *b == b' ')?;
    let id = std::str::from_utf8(&rest[..end]).ok()?;
    id.bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| id.parse().ok())?
}

/// A setting's art URL for a character: `{item}` becomes the item it wears in its first equipment
/// slot, which is what it looks like, or `default` if it has none yet.
fn art_url(setting: &str, item: Option<u64>) -> Option<String> {
    let template = std::env::var(setting).ok().filter(|t| !t.is_empty())?;
    let item = item.map_or_else(|| "default".to_owned(), |i| i.to_string());
    Some(template.replace("{item}", &item))
}

/// The token's metadata. A ban is in force until tick `banned_until`, and `u64::MAX` is for good.
pub fn document(
    token: u64,
    name: Option<&str>,
    banned_until: Option<u64>,
    tick: u64,
    (genesis_ms, tick_ms): (u64, u64),
    image: Option<&str>,
    model: Option<&str>,
) -> Value {
    let banned = banned_until.filter(|until| tick < *until);
    let status = if banned.is_some() { "Banned" } else { "Active" };
    let mut attributes = vec![json!({"trait_type": "Status", "value": status})];
    if let Some(until) = banned.filter(|until| *until != u64::MAX) {
        attributes.push(json!({
            "trait_type": "Banned until",
            "display_type": "date",
            "value": (genesis_ms + tick_ms * until) / 1000,
        }));
    }
    let mut doc = json!({
        "name": name.map_or_else(|| format!("Character #{token}"), str::to_owned),
        "attributes": attributes,
    });
    if let Some(image) = image {
        doc["image"] = image.into();
    }
    if let Some(model) = model {
        doc["animation_url"] = model.into();
    }
    doc
}

/// Answers one request and closes the connection.
pub async fn serve(mut stream: TcpStream, accounts: &std::sync::Mutex<Accounts>, shared: &Shared) {
    let mut head = vec![0; MAX_HEAD];
    let mut read = 0;
    let complete = tokio::time::timeout(READ_TIMEOUT, async {
        while read < MAX_HEAD && !head[..read].windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut head[read..]).await {
                Ok(0) | Err(_) => return false,
                Ok(n) => read += n,
            }
        }
        true
    })
    .await
    .unwrap_or(false);
    if !complete {
        return;
    }
    let record = token_id(&head[..read]).and_then(|id| {
        let accounts = accounts.lock().unwrap_or_else(|e| e.into_inner());
        Some((id, accounts.character_record(id).ok()??))
    });
    let response = match record {
        Some((id, (name, banned_until, item))) => {
            let image = art_url("RUNIC_CHARACTER_IMAGE", item);
            let model = art_url("RUNIC_CHARACTER_MODEL", item);
            let body = document(
                id,
                name.as_deref(),
                banned_until,
                shared.tick.load(std::sync::atomic::Ordering::SeqCst),
                (shared.genesis_ms, shared.tick_ms),
                image.as_deref(),
                model.as_deref(),
            )
            .to_string();
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
                 Cache-Control: public, max-age=60\r\nAccess-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\r\n{body}",
                body.len()
            )
        }
        None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\
                 Connection: close\r\n\r\n"
            .to_string(),
    };
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_token_path_is_a_token() {
        let id = |s: &str| token_id(s.as_bytes());
        assert_eq!(id("GET /api/character/12 HTTP/1.1\r\n\r\n"), Some(12));
        for bad in [
            "GET /api/character/ HTTP/1.1\r\n",
            "GET /api/character/1x HTTP/1.1\r\n",
            "GET /api/character/1?a=2 HTTP/1.1\r\n",
            "GET /api/character/99999999999999999999999 HTTP/1.1\r\n",
            "GET /api/character/../../etc HTTP/1.1\r\n",
            "POST /api/character/1 HTTP/1.1\r\n",
        ] {
            assert_eq!(id(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_document_says_whether_and_until_when_a_character_is_banned() {
        let doc =
            |banned, tick| document(7, Some("Pip"), banned, tick, (1_000_000, 600), None, None);
        let status = |d: &Value| d["attributes"][0]["value"].clone();

        let active = doc(None, 10);
        assert_eq!(active["name"], "Pip");
        assert_eq!(status(&active), "Active");
        assert!(active.get("image").is_none());

        let timed = doc(Some(1000), 10);
        assert_eq!(status(&timed), "Banned");
        assert_eq!(
            timed["attributes"][1]["value"],
            (1_000_000 + 600_000) / 1000
        );

        let forever = doc(Some(u64::MAX), 10);
        assert_eq!(status(&forever), "Banned");
        assert_eq!(
            forever["attributes"].as_array().unwrap().len(),
            1,
            "no date"
        );

        assert_eq!(
            status(&doc(Some(1000), 1000)),
            "Active",
            "a served ban is over"
        );

        let unplayed = document(
            7,
            None,
            None,
            0,
            (0, 600),
            Some("https://x/i.png"),
            Some("https://x/m.glb"),
        );
        assert_eq!(unplayed["name"], "Character #7");
        assert_eq!(unplayed["image"], "https://x/i.png");
        assert_eq!(unplayed["animation_url"], "https://x/m.glb");
    }
}
