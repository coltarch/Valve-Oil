//! The spool library (openspec/changes/add-spool-library/design.md): the spools the printer has had, and how much was
//! used from each. It answers the part of Spoolman's API that Moonraker's Spoolman component and Valve Oil's UIs use,
//! under `/spools/api/v1/`, with a spool in Spoolman's shape.
//!
//! - `GET spool/<id>`, `PUT spool/<id>/use`, `PATCH spool/<id>`, and `DELETE spool/<id>`: one spool.
//! - `GET spool?limit=&before=&search=&material=`: a page of earlier spools. `GET material`: the materials they have.
//! - `POST spool/slot`: Klipper asks for the spool of a slot.
//! - WebSocket `spool`: every change ([`events`]).
//!
//! Only Moonraker asks here, and the UIs through it. Nginx passes `/vo-filaments/` to this port too, so a request must
//! be sent to the loopback address itself.

mod density;
mod events;
mod store;

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use vo_http::{websocket, Reply, Request};

use store::{Action, Failed, Filament, Page, SlotRequest, Store, Use};

const PREFIX: &str = "/spools/";
const MAX_BODY: usize = 64 * 1024;
/// The Box's 16 slots, and 16 for the external spool.
const LAST_SLOT: i64 = 16;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
/// The heaviest spool and the most use taken, in grams.
const MAX_GRAMS: f64 = 1_000_000.0;
/// The longest brand, name, or material kept.
const MAX_TEXT: usize = 100;
/// The most colors kept for a filament.
const MAX_COLORS: usize = 16;

type Answer = Result<Value, Failed>;

/// Whether a path is the spool library's.
pub fn is_route(path: &str) -> bool {
    path.trim_start_matches('/').starts_with(PREFIX.trim_start_matches('/'))
}

pub struct Spools {
    store: Store,
    /// The `Host` of a request sent to the service itself.
    address: String,
}

impl Spools {
    pub fn new(database: PathBuf, address: &str) -> Spools {
        Spools {
            store: Store::new(database),
            address: address.to_string(),
        }
    }

    /// Answer a request. `described` gives a filament library filament's name, vendor, and type, with a hold that
    /// keeps its ID its own until the spool has it.
    pub fn serve<Hold>(
        &self,
        mut request: Request,
        described: impl FnOnce(&str) -> (Option<[Option<String>; 3]>, Hold),
    ) {
        let host = request.header("Host").unwrap_or("");
        if host != self.address || !websocket::same_origin(request.header("Origin").unwrap_or(""), host) {
            return request.respond(refusal(403, "The spool library answers only Moonraker."));
        }
        let path = request.path().to_string();
        let route: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
        let ["spools", "api", "v1", route @ ..] = &route[..] else {
            return request.respond(refusal(404, "Not found."));
        };
        if (request.method(), route) == ("GET", &["spool"]) && request.header("Upgrade").is_some() {
            if let Some(connection) = request.websocket() {
                self.store.hub.serve(connection);
            }
            return;
        }
        let method = request.method().to_string();
        let query = parameters(request.query().unwrap_or(""));
        let body = match method.as_str() {
            "GET" | "DELETE" => Ok(Map::new()),
            _ => object(&mut request),
        };
        let answer = body.and_then(|body| match (method.as_str(), route) {
            ("GET", ["info"]) => Ok(Some(json!({"version": env!("CARGO_PKG_VERSION")}))),
            ("GET", ["material"]) => Ok(Some(json!(self.store.materials()?))),
            ("GET", ["spool"]) => self.page(&query).map(Some),
            ("POST", ["spool", "slot"]) => self.slot(&body, described).map(Some),
            ("GET", ["spool", id]) => self.store.spool(number(id)?).map(Some),
            ("PATCH", ["spool", id]) => self.weigh(number(id)?, &body).map(Some),
            ("DELETE", ["spool", id]) => {
                self.store.delete(number(id)?)?;
                Ok(Some(json!({"message": "Success"})))
            }
            ("PUT", ["spool", id, "use"]) => self.charge(number(id)?, &body).map(Some),
            _ => Ok(None),
        });
        request.respond(match answer {
            Ok(Some(body)) => Reply::json(200, &body),
            Ok(None) => refusal(404, "Not found."),
            Err(Failed::Bad(message)) => refusal(400, &message),
            Err(Failed::Unknown(id)) => refusal(404, &format!("Spool {id} isn't in the library.")),
            Err(Failed::Storage(error)) => {
                refusal(503, &format!("The spool library couldn't be read or saved: {error}"))
            }
        });
    }

    /// Take a filament library ID off the spools, before the library gives it to another filament.
    pub fn forget_filament(&self, id: &str) -> Result<(), String> {
        self.store.forget_filament(id).map_err(|failed| match failed {
            Failed::Storage(error) => format!("the spool library couldn't be saved: {error}"),
            other => format!("{other:?}"),
        })
    }

    fn page(&self, query: &[(String, String)]) -> Answer {
        let value = |name: &str| {
            let found = query.iter().find(|(key, _)| key == name)?;
            Some(found.1.trim()).filter(|value| !value.is_empty())
        };
        let limit = match value("limit") {
            None => DEFAULT_LIMIT,
            Some(text) => match text.parse::<usize>() {
                Ok(limit) if limit > 0 => limit.min(MAX_LIMIT),
                _ => return Err(bad("limit must be a whole number above 0.")),
            },
        };
        let before = match value("before") {
            None => None,
            Some(text) => Some(
                text.split_once('-')
                    .and_then(|(last, id)| Some((last.parse().ok()?, id.parse().ok()?)))
                    .ok_or_else(|| bad("before must be the last page's next."))?,
            ),
        };
        let (spools, next) = self.store.page(&Page {
            limit,
            before,
            search: value("search").unwrap_or("").to_string(),
            material: value("material").map(str::to_string),
        })?;
        Ok(json!({"spools": spools, "next": next.map(|(last, id)| format!("{last}-{id}"))}))
    }

    fn charge(&self, id: i64, body: &Map<String, Value>) -> Answer {
        let amount = match (body.get("use_length"), body.get("use_weight")) {
            (Some(length), None) => Use::Length(
                length
                    .as_f64()
                    // A gram of any filament is under a metre.
                    .filter(|length| (0.0..=MAX_GRAMS * 1000.0).contains(length))
                    .ok_or_else(|| bad("use_length must be a length in mm, 0 or more."))?,
            ),
            (None, Some(weight)) => Use::Weight(milligrams("use_weight", weight)?),
            _ => return Err(bad("Expected use_length or use_weight.")),
        };
        self.store.charge(id, amount, now())
    }

    fn weigh(&self, id: i64, body: &Map<String, Value>) -> Answer {
        let weight = |name: &str| body.get(name).map(|value| milligrams(name, value)).transpose();
        let (start, left) = (weight("initial_weight")?, weight("remaining_weight")?);
        if start.is_none() && left.is_none() {
            return Err(bad("Expected initial_weight or remaining_weight."));
        }
        if start == Some(0) {
            return Err(bad("initial_weight must be above 0."));
        }
        self.store.weigh(id, start, left)
    }

    fn slot<Hold>(
        &self,
        body: &Map<String, Value>,
        described: impl FnOnce(&str) -> (Option<[Option<String>; 3]>, Hold),
    ) -> Answer {
        let given = |name: &str| body.get(name).filter(|value| !value.is_null());
        let action = match given("action").and_then(Value::as_str) {
            Some("find") => Action::Find,
            Some("start") => Action::Start,
            Some("new") => Action::New,
            Some("give") => Action::Give,
            Some("filament") => Action::Filament,
            _ => return Err(bad("action must be find, start, new, give, or filament.")),
        };
        let slot = given("slot")
            .and_then(Value::as_i64)
            .filter(|slot| (0..=LAST_SLOT).contains(slot))
            .ok_or_else(|| bad("slot must be 0 to 16."))?;
        let spool = given("spool")
            .map(|spool| spool.as_i64().ok_or_else(|| bad("spool must be a spool's number.")))
            .transpose()?;
        let tag = given("tag")
            .map(|tag| {
                tag.as_str()
                    .and_then(hex)
                    .filter(|tag| (4..=10).contains(&tag.len()))
                    .ok_or_else(|| bad("tag must be 4 to 10 bytes in hex."))
            })
            .transpose()?;
        let mut filament = given("filament").map(filament).transpose()?;
        let mut _hold = None;
        if let Some(filament) = &mut filament {
            // An ID the filament library doesn't know isn't kept, as the library may give it to another filament.
            if let Some(id) = filament.library.take() {
                let (known, hold) = described(&id);
                _hold = Some(hold);
                if let Some(known) = known {
                    let [name, vendor, material] = known.map(|text| text.as_deref().and_then(kept_text));
                    (filament.name, filament.vendor, filament.material) = (name, vendor, material);
                    filament.library = Some(id);
                }
            }
        }
        let spool = self.store.slot(&SlotRequest {
            slot,
            action,
            spool,
            tag,
            filament,
        })?;
        Ok(json!({ "spool": spool }))
    }
}

fn bad(message: &str) -> Failed {
    Failed::Bad(message.to_string())
}

fn refusal(status: u16, message: &str) -> Reply {
    Reply::json(status, &json!({ "message": message }))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs() as i64)
}

/// A spool's number from the path.
fn number(text: &str) -> Result<i64, Failed> {
    text.parse().map_err(|_| bad("A spool's number is a whole number."))
}

/// The body's JSON object.
fn object(request: &mut Request) -> Result<Map<String, Value>, Failed> {
    let body = request.body(MAX_BODY).unwrap_or_default();
    match serde_json::from_slice(&body) {
        Ok(Value::Object(object)) => Ok(object),
        _ => Err(bad("Expected a JSON object.")),
    }
}

/// A weight in grams as milligrams.
fn milligrams(name: &str, value: &Value) -> Result<i64, Failed> {
    value
        .as_f64()
        .filter(|grams| (0.0..=MAX_GRAMS).contains(grams))
        .map(|grams| (grams * 1000.0).round() as i64)
        .ok_or_else(|| Failed::Bad(format!("{name} must be a weight in grams, 0 or more.")))
}

/// Text as kept: trimmed and not too long, None when empty.
fn kept_text(text: &str) -> Option<String> {
    let text: String = text.trim().chars().take(MAX_TEXT).collect();
    (!text.is_empty()).then_some(text)
}

fn filament(value: &Value) -> Result<Filament, Failed> {
    let object = value
        .as_object()
        .ok_or_else(|| bad("filament must be an object or null."))?;
    let text = |name: &str| match object.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(kept_text(text)),
        Some(_) => Err(Failed::Bad(format!("filament.{name} must be text or null."))),
    };
    let mut colors = Vec::new();
    match object.get("colors") {
        None | Some(Value::Null) => {}
        Some(Value::Array(list)) if list.len() <= MAX_COLORS => {
            for color in list {
                let color = color.as_str().and_then(hex).filter(|color| color.len() == 3);
                colors.extend(color.ok_or_else(|| bad("filament.colors must be colors such as FF0000."))?);
            }
        }
        Some(_) => return Err(bad("filament.colors must be a list of at most 16 colors.")),
    }
    Ok(Filament {
        library: text("library")?,
        vendor: text("vendor")?,
        name: text("name")?,
        material: text("material")?,
        colors,
    })
}

fn hex(text: &str) -> Option<Vec<u8>> {
    let digits: Vec<u8> = text
        .chars()
        .map(|digit| digit.to_digit(16).map(|value| value as u8))
        .collect::<Option<_>>()?;
    (digits.len() % 2 == 0).then(|| digits.chunks_exact(2).map(|pair| pair[0] << 4 | pair[1]).collect())
}

/// A query string's names and values, decoded as a form's.
fn parameters(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .map(|pair| pair.split_once('=').unwrap_or((pair, "")))
        .map(|(name, value)| (decoded(name), decoded(value)))
        .collect()
}

fn decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let escaped = text.get(at + 1..at + 3).filter(|_| bytes[at] == b'%').and_then(hex);
        match (bytes[at], escaped) {
            (_, Some(byte)) => {
                out.extend(byte);
                at += 2;
            }
            (b'+', None) => out.push(b' '),
            (byte, None) => out.push(byte),
        }
        at += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

