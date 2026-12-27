//! Which browsers may go on to a paired printer (`GET /api/v1/route/<id>`, nginx's `auth_request` for
//! `/printer/<id>/`).
//!
//! A browser gets through when this printer's Moonraker would let it in by its address, as it does on a home network. A
//! browser that had to log in here has a cookie from `POST /api/v1/enter`, which nginx passes on only after Moonraker
//! took the login. The page asks for another each time it goes to a printer. The cookie is signed, so it holds after a
//! restart of this service, and nothing is kept for it. It ends after a day, and all of them end when a printer is
//! unpaired, as the key they are signed with changes then ([`super::group::Book::change`]).

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ring::hmac;
use vo_common::{clock, net};

use super::seal::{hex, random, unhex, Secret};
use super::unix_time;
use super::web::{Error, Web};

const COOKIE: &str = "vo_printer";
/// How long a cookie is good for, in seconds. The browser drops it when it's closed.
const COOKIE_LASTS: u64 = 24 * 3600;
/// How long Moonraker's answer for an address serves, in seconds. A page asks for dozens of files at once.
const SERVES: f64 = 10.0;
const MAX_KNOWN: usize = 64;
const WAIT: Duration = Duration::from_secs(5);

/// The cookie's value: when it was made, a random number, and their signature.
fn signed(secret: &Secret, text: &str) -> hmac::Tag {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.bytes());
    hmac::sign(&key, format!("valve-oil peers 1 cookie {text}").as_bytes())
}

/// The `Set-Cookie` header for a browser that got through Moonraker's login.
pub fn cookie(secret: &Secret) -> String {
    let text = format!("{}.{}", unix_time(), hex(&random::<8>()));
    let tag = signed(secret, &text);
    format!(
        "{COOKIE}={text}.{}; Path=/printer/; HttpOnly; SameSite=Strict",
        hex(tag.as_ref())
    )
}

fn good(secret: &Secret, value: &str, now: u64) -> bool {
    let Some((text, tag)) = value.rsplit_once('.') else {
        return false;
    };
    let Some(tag) = unhex::<32>(tag) else {
        return false;
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.bytes());
    if hmac::verify(&key, format!("valve-oil peers 1 cookie {text}").as_bytes(), &tag).is_err() {
        return false;
    }
    // Either way, as a printer without internet can have any time until it has the right one.
    let made = text.split('.').next().and_then(|made| made.parse::<u64>().ok());
    made.is_some_and(|made| made.abs_diff(now) <= COOKIE_LASTS)
}

/// Whether a `Cookie` header has one of this printer's cookies.
pub fn has_cookie(secret: &Secret, header: &str) -> bool {
    header
        .split(';')
        .filter_map(|cookie| cookie.trim().split_once('='))
        .any(|(name, value)| name == COOKIE && good(secret, value, unix_time()))
}

/// Moonraker's answers for browsers' addresses.
pub struct Trust {
    web: Web,
    url: String,
    known: Mutex<HashMap<IpAddr, (bool, Instant)>>,
}

impl Trust {
    pub fn new(web: Web) -> Trust {
        Trust {
            web,
            url: format!("{}/access/user", net::local(vo_moonraker::URL)),
            known: Mutex::default(),
        }
    }

    /// Whether Moonraker lets a browser at `address` in without a login, or None while it doesn't answer.
    pub fn lets_in(&self, address: IpAddr) -> Option<bool> {
        let known = || self.known.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((good, at)) = known().get(&address) {
            if at.elapsed() < clock::seconds(SERVES) {
                return Some(*good);
            }
        }
        let text = address.to_string();
        let good = match self
            .web
            .get_local(&self.url, &[("X-Real-IP", &text), ("X-Forwarded-For", &text)], WAIT)
        {
            Ok(_) => true,
            Err(Error::Status(401 | 403, _)) => false,
            Err(_) => return None,
        };
        let mut known = known();
        if known.len() >= MAX_KNOWN {
            known.clear();
        }
        known.insert(address, (good, Instant::now()));
        Some(good)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cookie_is_this_printers_and_ends() {
        let secret = Secret::new();
        let header = cookie(&secret);
        assert!(header.contains("HttpOnly") && header.contains("SameSite=Strict") && header.contains("Path=/printer/"));
        let sent = header.split(';').next().unwrap();
        assert!(has_cookie(&secret, &format!("other=1; {sent}")));
        assert!(!has_cookie(&Secret::new(), sent));
        for text in [
            "",
            "vo_printer",
            "vo_printer=",
            "vo_printer=1.2.3",
            &sent.replace('.', "1."),
        ] {
            assert!(!has_cookie(&secret, text), "{text}");
        }
        let value = sent.split_once('=').unwrap().1;
        assert!(good(&secret, value, unix_time()));
        assert!(!good(&secret, value, unix_time() + COOKIE_LASTS + 60));
    }
}
