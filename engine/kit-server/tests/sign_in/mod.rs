//! A wallet sign-in token for the integration tests: what the client sends, signed for a
//! localhost page, which a server with no site configured takes.

use alloy::signers::SignerSync;
use alloy::signers::local::PrivateKeySigner;
use base64::Engine;

/// The account key the server stores for `key`'s wallet: its address, lowercase.
pub fn did(key: &str) -> String {
    format!("{:#x}", key.parse::<PrivateKeySigner>().unwrap().address())
}

/// A token for `key`'s wallet, issued now and good for an hour.
pub fn token(key: &str) -> String {
    let signer: PrivateKeySigner = key.parse().unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let message = format!(
        "localhost:3000 wants you to sign in with your Ethereum account:\n{}\n\nSign in to play.\n\n\
         URI: http://localhost:3000\nVersion: 1\nChain ID: 31337\nNonce: abcdefgh12345678\n\
         Issued At: {}\nExpiration Time: {}",
        signer.address(),
        iso(now),
        iso(now + 3600),
    );
    let signature = signer.sign_message_sync(message.as_bytes()).unwrap();
    base64::engine::general_purpose::STANDARD.encode(
        serde_json::json!({ "message": message, "signature": signature.to_string() }).to_string(),
    )
}

/// Epoch seconds as `2026-11-17T00:00:00Z` (Howard Hinnant's civil-from-days).
fn iso(secs: i64) -> String {
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (
        doy - (153 * mp + 2) / 5 + 1,
        if mp < 10 { mp + 3 } else { mp - 9 },
    );
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}
