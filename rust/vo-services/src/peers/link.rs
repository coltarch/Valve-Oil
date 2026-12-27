//! What paired printers say to each other, all of it sealed ([`super::seal`]) in `POST /peer/v1/message`.
//!
//! Each printer visits every other once a minute, sooner when something changed or a browser's page is open. A visit is
//! a `state` call, in which both say what they do, what they share, how far their logs go, and which list of printers
//! they have. The visitor then asks for what it lacks: `members` for the list and for keys, and `changes` for a kind's
//! changes, a page at a time. `unpair` tells a printer at once what it would hear at its next visit.
//!
//! An answer that opens with the pair's key is what shows that the right printer is at an address. A printer goes to
//! the address where that last happened, and to others it heard of only when nothing answers there. Another one takes
//! its place when the key checks out there and the printer itself, inside a sealed answer, says it has that address. So
//! a device that passes messages on unread never gets a browser's requests.
//!
//! Each paired printer has a thread of its own, so one that is off holds up no other.

use std::collections::{BTreeMap, BTreeSet};
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use vo_common::clock;
use vo_http::{Reply, Request};

use super::carry::Mark;
use super::group::{self, Entry};
use super::release::{self, Answered};
use super::seal::{self, hex, unhex, Head, Id, Incoming, Outgoing, Secret, Use, HEAD};
use super::web::{allowed, Error};
use super::{log, own, protocols, unix_time, Kind, Protocols, Refusal, Service};

/// The time between two visits, in seconds, and while a browser's page is open.
const EVERY: f64 = 60.0;
const EVERY_WATCHED: f64 = 10.0;
/// The least time between two visits, in seconds, and after one that failed.
const GAP: f64 = 1.0;
const GAP_FAILED: f64 = 10.0;
/// How many visits in a row fail before a printer counts as not answering.
const FAILS: u32 = 2;
/// How long a printer may take to answer, with its own services asked meanwhile.
const WAIT: Duration = Duration::from_secs(25);
/// The addresses remembered for a printer besides the saved one.
const MAX_ADDRESSES: usize = 4;
/// The pages asked for in one visit, so a long first sharing doesn't keep a printer from being heard.
const PAGES: usize = 20;
/// The time between two times the last contact is saved, in seconds.
const SAVE_SEEN: u64 = 3600;
const MAX_MESSAGE: usize = 1024 * 1024;
const MAX_ALERTS: usize = 8;
const MAX_ALERT_TEXT: usize = 500;

/// What a printer said of itself in its last `state` call or answer.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Told {
    pub kinds: Protocols,
    share: BTreeSet<Kind>,
    pub state: Option<&'static str>,
    pub progress: Option<f64>,
    pub color: Option<String>,
    addresses: Vec<Ipv4Addr>,
    /// Its list of printers, as [`group::Group::digest`] makes it.
    list: String,
    heads: BTreeMap<Kind, Mark>,
    /// The checksum of the release it has installed.
    pub installed: Option<String>,
    pub alerts: Vec<Value>,
}

impl Told {
    fn parse(value: &Value) -> Told {
        let names = |value: &Value| -> BTreeSet<Kind> {
            let names = value.as_array().into_iter().flatten();
            names.filter_map(Value::as_str).filter_map(Kind::from_name).collect()
        };
        let state = value["state"].as_str();
        Told {
            kinds: protocols(&value["kinds"]),
            share: names(&value["share"]),
            state: ["printing", "paused", "klipper", "idle"]
                .into_iter()
                .find(|known| state == Some(known)),
            progress: value["progress"].as_f64().map(|progress| progress.clamp(0.0, 1.0)),
            color: value["color"].as_str().and_then(own::color_from),
            addresses: addresses(&value["addresses"]),
            list: group::text(&value["list"]),
            heads: Kind::CARRIED
                .iter()
                .filter_map(|kind| Some((*kind, Mark::parse(&value["heads"][kind.name()])?)))
                .collect(),
            installed: value["release"]["installed"]
                .as_str()
                .filter(|checksum| unhex::<32>(checksum).is_some())
                .map(str::to_string),
            alerts: value["alerts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(alert)
                .take(MAX_ALERTS)
                .collect(),
        }
    }
}

fn addresses(value: &Value) -> Vec<Ipv4Addr> {
    let list = value.as_array().into_iter().flatten().take(16);
    list.filter_map(|address| address.as_str()?.parse().ok())
        .filter(|address| allowed(*address))
        .collect()
}

/// An alert as the pages can show it.
pub fn alert(value: &Value) -> Option<Value> {
    let event = value["event"].as_str()?;
    let event = ["finished", "failed", "paused", "klipper"]
        .into_iter()
        .find(|known| event == *known)?;
    let message: String = value["message"]
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|character| *character == '\n' || !character.is_control())
        .take(MAX_ALERT_TEXT)
        .collect();
    Some(json!({"id": Id::parse(value["id"].as_str()?)?.to_string(), "event": event, "message": message}))
}

/// A paired printer as it is now, all in memory alone.
pub struct Peer {
    /// Which thread visits it. One that finds another number ends.
    visitor: u64,
    incoming: Incoming,
    /// Held during a call, so a printer's messages arrive in order.
    outgoing: Arc<Mutex<Outgoing>>,
    /// It answered with its key at the saved address.
    pub online: bool,
    fails: u32,
    pub told: Option<Told>,
    /// Where else it may be, the last heard of first.
    addresses: Vec<Ipv4Addr>,
    /// When it was last visited, and when the next visit is wanted before its time.
    visited: Option<Instant>,
    wanted: Option<Instant>,
    heard: Option<Instant>,
    /// The list it had when the two were last compared, so two that stay different aren't compared without end.
    compared: String,
}

impl Peer {
    fn new(visitor: u64) -> Peer {
        Peer {
            visitor,
            incoming: Incoming::new(),
            outgoing: Arc::default(),
            online: false,
            fails: 0,
            told: None,
            addresses: Vec::new(),
            visited: None,
            wanted: None,
            heard: None,
            compared: String::new(),
        }
    }

    /// Visit it soon.
    pub fn soon(&mut self) {
        let gap = if self.fails > 0 { GAP_FAILED } else { GAP };
        let earliest = self
            .visited
            .map_or_else(Instant::now, |visited| visited + clock::seconds(gap));
        self.wanted = Some(self.wanted.map_or(earliest, |wanted| wanted.min(earliest)));
    }

    /// When its next visit is.
    fn due(&self, watched: bool) -> Instant {
        let every = if watched { EVERY_WATCHED } else { EVERY };
        let Some(visited) = self.visited else {
            return Instant::now();
        };
        let retry = (1..FAILS)
            .contains(&self.fails)
            .then(|| visited + clock::seconds(GAP_FAILED));
        [self.wanted, retry]
            .into_iter()
            .flatten()
            .fold(visited + clock::seconds(every), Instant::min)
            .max(visited + clock::seconds(GAP))
    }

    /// Whether it shares `kind`, or true while it hasn't said.
    pub fn may_share(&self, kind: Kind) -> bool {
        self.told.as_ref().is_none_or(|told| told.share.contains(&kind))
    }

    /// It announced itself. Returns whether to visit it there now.
    pub fn announced(&mut self, address: Ipv4Addr) -> bool {
        let new = self.may_be_at(address) && !self.online;
        if new {
            self.soon();
        }
        new
    }

    fn may_be_at(&mut self, address: Ipv4Addr) -> bool {
        if !allowed(address) || self.addresses.first() == Some(&address) {
            return false;
        }
        let new = !self.addresses.contains(&address);
        self.addresses.retain(|known| *known != address);
        self.addresses.insert(0, address);
        self.addresses.truncate(MAX_ADDRESSES);
        new
    }
}

/// Whether two printers have a protocol for `kind` in common.
pub fn common(ours: &Protocols, theirs: &Protocols, kind: Kind) -> bool {
    match (ours.get(&kind), theirs.get(&kind)) {
        (Some(ours), Some(theirs)) => ours.iter().any(|protocol| theirs.contains(protocol)),
        _ => false,
    }
}

/// Why a call has no answer.
#[derive(Debug, PartialEq)]
enum Failed {
    Away,
    /// It answered, and not with a key of the pair.
    Refused,
    /// It says that the two aren't paired any more.
    Removed,
}

fn entries(list: &[Entry]) -> Vec<Value> {
    list.iter().map(Entry::json).collect()
}

fn keys(keys: &[(Id, Secret)]) -> Vec<Value> {
    keys.iter()
        .map(|(with, key)| json!({"with": with.to_string(), "key": key.text()}))
        .collect()
}

fn parse_keys(value: &Value) -> Vec<(Id, Secret)> {
    let list = value.as_array().into_iter().flatten().take(group::MAX_PRINTERS);
    list.filter_map(|made| {
        Some((
            Id::parse(made["with"].as_str()?)?,
            Secret::parse(made["key"].as_str()?)?,
        ))
    })
    .collect()
}

fn ids(value: &Value) -> Vec<Id> {
    let list = value.as_array().into_iter().flatten().take(group::MAX_PRINTERS);
    list.filter_map(|id| Id::parse(id.as_str()?)).collect()
}

impl Service {
    // ---- Asking another printer ----

    /// Send `body` to the printer at `address`, and return its answer.
    fn call_at(&self, id: Id, address: Ipv4Addr, body: &Value) -> Result<Value, Failed> {
        let post = |sealed: &[u8]| self.web.post(address, "message", sealed, WAIT);
        let (answer, secret, me, salt) = self.send(id, Use::Message, body, post)?;
        let text = seal::open_answer(&secret, Use::Message, id, me, &salt, &answer).ok_or(Failed::Refused)?;
        let answer: Value = serde_json::from_slice(&text).map_err(|_| Failed::Refused)?;
        if let Some(removal) = Entry::list(&json!([answer["removed"]])) {
            self.told_removed(id, &removal);
            return Err(Failed::Removed);
        }
        Ok(answer)
    }

    /// Seal `body` with a key of the pair and hand it to `post`, with another key when the first is refused, and again
    /// when the printer says which number to use.
    fn send<T>(
        &self,
        id: Id,
        purpose: Use,
        body: &Value,
        post: impl Fn(&[u8]) -> Result<T, Error>,
    ) -> Result<(T, Secret, Id, [u8; seal::SALT]), Failed> {
        let (me, keys, outgoing) = {
            let inner = self.lock();
            let group = inner.book.known().ok_or(Failed::Refused)?;
            let outgoing = inner.peers.get(&id).map(|peer| Arc::clone(&peer.outgoing));
            (group.me, group.keys(id), outgoing.unwrap_or_default())
        };
        let mut outgoing = outgoing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for secret in keys {
            for _ in 0..2 {
                let (number, count) = outgoing.next();
                let mut text = body.clone();
                text["number"] = json!(number.map(|number| hex(&number)));
                text["count"] = json!(count);
                let (sealed, salt) = seal::request(&secret, purpose, me, id, text.to_string().as_bytes());
                match post(&sealed) {
                    Ok(answer) => {
                        self.key_worked(id, &secret);
                        return Ok((answer, secret, me, salt));
                    }
                    Err(Error::Status(409, body)) => {
                        let number = seal::open_answer(&secret, purpose, id, me, &salt, &body)
                            .and_then(|text| serde_json::from_slice::<Value>(&text).ok())
                            .and_then(|answer| unhex(answer["number"].as_str()?));
                        outgoing.renew(number.ok_or(Failed::Refused)?);
                    }
                    Err(Error::Status(403, _)) => break,
                    Err(_) => return Err(Failed::Away),
                }
            }
        }
        Err(Failed::Refused)
    }

    /// Try a key that worked first from now on.
    fn key_worked(&self, id: Id, secret: &Secret) {
        let mut inner = self.lock();
        let first = |inner: &super::Inner| {
            inner
                .book
                .known()
                .is_none_or(|group| group.keys(id).first() == Some(secret))
        };
        if !first(&inner) {
            let _ = inner.book.change(|group| group.prefer(id, secret));
        }
    }

    /// Send `body` to the printer at its saved address.
    fn call(&self, id: Id, body: &Value) -> Result<Value, Failed> {
        let address = self.address(id).ok_or(Failed::Refused)?;
        self.call_at(id, address, body)
    }

    pub fn address(&self, id: Id) -> Option<Ipv4Addr> {
        self.lock().book.known()?.printer(id)?.address
    }

    /// Ask a printer for a release, whose answer is read as it comes.
    pub fn request_release(&self, id: Id, body: &Value, wait: Duration) -> Option<Answered> {
        let address = self.address(id)?;
        let post = |sealed: &[u8]| self.web.stream(address, "release", sealed, wait);
        let (body, secret, to, salt) = self.send(id, Use::Release, body, post).ok()?;
        Some(Answered {
            body,
            secret,
            from: id,
            to,
            salt,
        })
    }

    // ---- Visiting ----

    /// Visit a printer for as long as it's in the group.
    fn visitor(&self, id: Id, visitor: u64) {
        loop {
            {
                let mut inner = self.lock();
                loop {
                    let watched = inner.watching > 0;
                    let Some(peer) = inner.peers.get_mut(&id).filter(|peer| peer.visitor == visitor) else {
                        return;
                    };
                    let left = peer.due(watched).saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        peer.wanted = None;
                        break;
                    }
                    inner = self.wait(inner, Some(left));
                }
            }
            let again = self.visit(id);
            let mut inner = self.lock();
            if let Some(peer) = inner.peers.get_mut(&id).filter(|peer| peer.visitor == visitor) {
                peer.visited = Some(Instant::now());
                if again {
                    peer.soon();
                }
            }
        }
    }

    /// One visit. Returns whether there is more to ask for.
    fn visit(&self, id: Id) -> bool {
        let mine = self.mine(id);
        let reached = self.reach(id, &mine);
        let answer = {
            let mut inner = self.lock();
            let Some(peer) = inner.peers.get_mut(&id) else {
                return false;
            };
            match reached {
                Some(answer) => {
                    peer.online = true;
                    peer.fails = 0;
                    answer
                }
                None => {
                    peer.fails = peer.fails.saturating_add(1);
                    let gone = peer.fails >= FAILS && peer.online;
                    let since = peer
                        .heard
                        .map(|heard| unix_time().saturating_sub(heard.elapsed().as_secs()));
                    let alerts = match peer.fails >= FAILS {
                        true => peer.told.as_mut().map(|told| std::mem::take(&mut told.alerts)),
                        false => None,
                    };
                    peer.online &= peer.fails < FAILS;
                    if gone {
                        let _ = inner.book.change(|group| {
                            if let (Some(member), Some(since)) = (group.printer_mut(id), since) {
                                member.seen = Some(since);
                            }
                        });
                    }
                    drop(inner);
                    self.alerts_over(id, &alerts.unwrap_or_default());
                    self.push();
                    return false;
                }
            }
        };
        self.heard(id, &answer);
        if self.lists_differ(id) || self.lacks_keys() {
            self.exchange_members(id);
        }
        self.pull(id)
    }

    /// Find where the printer answers with its key.
    fn reach(&self, id: Id, body: &Value) -> Option<Value> {
        let (saved, others) = {
            let inner = self.lock();
            let saved = inner.book.known()?.printer(id)?.address;
            let others = inner.peers.get(&id)?.addresses.clone();
            (saved, others)
        };
        for address in saved
            .into_iter()
            .chain(others.into_iter().filter(|other| Some(*other) != saved))
        {
            let answer = match self.call_at(id, address, body) {
                Ok(answer) => answer,
                Err(Failed::Removed) => return None,
                Err(_) => {
                    // Tried again once it's heard of again.
                    if let Some(peer) = self.lock().peers.get_mut(&id) {
                        peer.addresses.retain(|known| *known != address);
                    }
                    continue;
                }
            };
            if saved == Some(address) {
                return Some(answer);
            }
            if !addresses(&answer["addresses"]).contains(&address) {
                continue;
            }
            let kept = self.lock().book.change(|group| {
                if let Some(member) = group.printer_mut(id) {
                    member.address = Some(address);
                }
            });
            if let Err(why) = kept {
                log(&why);
                return None;
            }
            log(&format!("{id} is at {address} now"));
            return Some(answer);
        }
        None
    }

    /// What this printer says of itself to another.
    fn mine(&self, to: Id) -> Value {
        let own = self.own.read();
        let (list, share, alerts) = {
            let mut inner = self.lock();
            inner.book.called(&own.name);
            let Some(group) = inner.book.known() else {
                return json!({"call": "state"});
            };
            let share: Vec<Kind> = Kind::ALL
                .into_iter()
                .filter(|kind| group.shares(*kind) && (*kind != Kind::Spools || own.spools))
                .collect();
            let alerts = match share.contains(&Kind::Alerts) {
                true => inner.alerts.clone(),
                false => Vec::new(),
            };
            (group.digest(), share, alerts)
        };
        let heads: serde_json::Map<String, Value> = Kind::CARRIED
            .into_iter()
            .filter(|kind| self.shares_with(to, *kind))
            .filter_map(|kind| Some((kind.name().to_string(), self.carrier.head(kind).ok()?.json())))
            .collect();
        let addresses: Vec<String> = own::addresses().iter().map(Ipv4Addr::to_string).collect();
        let share: Vec<&str> = share.iter().map(|kind| kind.name()).collect();
        json!({"call": "state", "name": own.name, "model": own.model, "version": own.version,
               "kinds": super::own_protocols(), "share": share, "state": own.state, "progress": own.progress,
               "color": own.color, "addresses": addresses, "list": list, "heads": heads,
               "release": release::known(), "alerts": alerts})
    }

    /// Keep what a printer said of itself. Returns whether its logs or its list are others than before.
    fn heard(&self, id: Id, value: &Value) -> bool {
        let told = Told::parse(value);
        let (name, model, version) = (
            group::text(&value["name"]),
            group::text(&value["model"]),
            group::text(&value["version"]),
        );
        let (over, new, shown, changed) = {
            let mut inner = self.lock();
            let shown = inner.book.known().is_some_and(|group| group.shares(Kind::Alerts));
            let Some(member) = inner.book.known().and_then(|group| group.printer(id)) else {
                return false;
            };
            let now = unix_time();
            let renamed = [
                (&name, &member.name),
                (&model, &member.model),
                (&version, &member.version),
            ]
            .iter()
            .any(|(told, known)| !told.is_empty() && told != known);
            let old = member.seen.is_none_or(|seen| now.saturating_sub(seen) > SAVE_SEEN);
            if renamed || old {
                let _ = inner.book.change(|group| {
                    if let Some(member) = group.printer_mut(id) {
                        for (told, known) in [
                            (name, &mut member.name),
                            (model, &mut member.model),
                            (version, &mut member.version),
                        ] {
                            if !told.is_empty() {
                                *known = told;
                            }
                        }
                        member.seen = Some(now);
                    }
                });
            }
            let Some(peer) = inner.peers.get_mut(&id) else {
                return false;
            };
            peer.heard = Some(Instant::now());
            for address in &told.addresses {
                peer.may_be_at(*address);
            }
            let before = peer.told.replace(told.clone()).unwrap_or_default();
            let changed = before.heads != told.heads || before.list != told.list;
            let before = before.alerts;
            let without = |some: &[Value], others: &[Value]| -> Vec<Value> {
                let there = |alert: &&Value| !others.iter().any(|other| other["id"] == alert["id"]);
                some.iter().filter(there).cloned().collect()
            };
            (
                without(&before, &told.alerts),
                without(&told.alerts, &before),
                shown,
                changed,
            )
        };
        self.alerts_over(id, &over);
        for alert in new.iter().filter(|_| shown) {
            self.show_alert(id, alert, true);
        }
        if value["release"].is_object() && self.shares_with(id, Kind::Downloads) {
            self.heard_release(&value["release"]);
        }
        // Whether alerts are wanted may have changed.
        self.wake();
        self.push();
        changed
    }

    fn lacks_keys(&self) -> bool {
        let inner = self.lock();
        inner.book.known().is_some_and(|group| !group.lacking().is_empty())
    }

    /// Whether the two have another list of printers, or this one has a key for the other.
    fn lists_differ(&self, id: Id) -> bool {
        let inner = self.lock();
        let Some(group) = inner.book.known() else {
            return false;
        };
        let told = inner.peers.get(&id).and_then(|peer| peer.told.as_ref());
        let compared = inner.peers.get(&id).map(|peer| &peer.compared);
        told.is_some_and(|told| told.list != group.digest() && Some(&told.list) != compared)
            || !group.handovers(id).is_empty()
    }

    /// Compare the lists of printers, and get and give keys.
    fn exchange_members(&self, id: Id) {
        let own = self.own.last();
        let (body, given) = {
            let inner = self.lock();
            let Some(group) = inner.book.known() else {
                return;
            };
            let given = group.handovers(id);
            let lacking: Vec<String> = group.lacking().iter().map(Id::to_string).collect();
            let list = entries(&group.entries(&own.name, &own.model));
            (
                json!({"call": "members", "printers": list, "lacking": lacking, "keys": keys(&given)}),
                given,
            )
        };
        let Ok(answer) = self.call(id, &body) else {
            return;
        };
        let Some(list) = Entry::list(&answer["printers"]) else {
            return;
        };
        let got = parse_keys(&answer["keys"]);
        let compared = answer["list"].as_str().map(str::to_string);
        if let (Some(peer), Some(list)) = (self.lock().peers.get_mut(&id), compared) {
            peer.compared = list;
        }
        if self.merge(id, &list, &got, &given).is_ok() && !got.is_empty() {
            let _ = self.call(id, &json!({"call": "members", "got": keys(&got)}));
        }
    }

    /// Take a list of printers and keys from another printer, which has the keys in `given` now.
    fn merge(&self, from: Id, list: &[Entry], got: &[(Id, Secret)], given: &[(Id, Secret)]) -> Result<(), String> {
        let (merged, changed) = {
            let mut inner = self.lock();
            let by = inner
                .book
                .known()
                .and_then(|group| Some(group.printer(from)?.name.clone()));
            let (merged, changed) = inner.book.change(|group| {
                let before = group.clone();
                let merged = group.merge(list);
                group.handed(from, given);
                for (with, key) in got {
                    group.learn(*with, key.clone());
                }
                (merged, *group != before)
            })?;
            if merged.left {
                inner.pairings.ended = Some(("unpaired", by.unwrap_or_default()));
            }
            (merged, changed)
        };
        if changed {
            self.group_changed();
        }
        let mut inner = self.lock();
        for (id, address) in merged.addresses {
            if let Some(peer) = inner.peers.get_mut(&id) {
                if peer.may_be_at(address) && !peer.online {
                    peer.soon();
                }
            }
        }
        for (with, _) in got {
            if let Some(peer) = inner.peers.get_mut(with) {
                peer.fails = 0;
                peer.soon();
            }
        }
        drop(inner);
        if merged.left {
            log("This printer was unpaired by another one");
        }
        self.wake();
        Ok(())
    }

    /// A printer says, sealed, that the two aren't paired. It may no longer be in the group, so nothing else is taken.
    fn told_removed(&self, from: Id, removal: &[Entry]) {
        let me = self.lock().book.known().map(|group| group.me);
        if removal
            .iter()
            .any(|entry| !entry.removed || entry.id != from && Some(entry.id) != me)
        {
            return;
        }
        if let Err(why) = self.merge(from, removal, &[], &[]) {
            log(&why);
        }
    }

    /// Ask a printer for the changes this one hasn't. Returns whether there are more.
    fn pull(&self, id: Id) -> bool {
        let (mut new, mut again) = (false, false);
        for kind in Kind::CARRIED {
            let head = {
                let inner = self.lock();
                let told = inner.peers.get(&id).and_then(|peer| peer.told.as_ref());
                told.and_then(|told| told.heads.get(&kind).cloned())
            };
            let Some(head) = head else {
                continue;
            };
            let start = self.carrier.read(id, kind);
            if start == Some(head) {
                continue;
            }
            for page in 1.. {
                if !self.shares_with(id, kind) {
                    break;
                }
                let after = self.carrier.read(id, kind).map(|mark| mark.json());
                let Ok(answer) = self.call(id, &json!({"call": "changes", "kind": kind.name(), "after": after})) else {
                    break;
                };
                if !answer["page"].is_object() {
                    break;
                }
                match self.carrier.take(id, kind, &answer["page"]) {
                    Ok((more, some)) => {
                        new |= some;
                        if !more {
                            break;
                        }
                    }
                    Err(why) => {
                        // 409 is a kind that isn't kept here now, and another a service that's away. Either is tried
                        // again at the next visit.
                        if why.status == 500 {
                            log(&format!("Couldn't take shared {}: {}", kind.name(), why.message));
                        }
                        break;
                    }
                }
                if page == PAGES {
                    // A page can hold nothing yet while the owner prepares its first sharing.
                    again |= self.carrier.read(id, kind) != start;
                    break;
                }
            }
        }
        if new {
            // They may be ones another printer lacks, and there may be new questions.
            let mut inner = self.lock();
            inner.look_questions = true;
            for (other, peer) in &mut inner.peers {
                if *other != id {
                    peer.soon();
                }
            }
            drop(inner);
            self.wake();
        }
        again
    }

    // ---- Answering another printer ----

    /// Open a sealed request, or give the answer it gets instead.
    fn open(&self, request: &mut Request, purpose: Use, limit: usize) -> Result<(Secret, Head, Value), Reply> {
        let refused = || Reply::json(403, &json!({"message": "This printer isn't paired with yours."}));
        let away = |why: String| Reply::json(503, &json!({"message": why}));
        let head = request
            .body(HEAD)
            .ok()
            .and_then(|head| Head::read(&head))
            .ok_or_else(refused)?;
        let from = super::sent_from(request);
        // Nothing more is read for a printer that has no key.
        let (secrets, accepted) = {
            let mut inner = self.lock();
            let group = inner.book.group().map_err(away)?;
            if head.to != group.me {
                return Err(refused());
            }
            let accepted = group.accepted.as_ref().filter(|accepted| accepted.id == head.from);
            let accepted = accepted.map(|accepted| accepted.key.clone());
            let mut secrets = group.keys(head.from);
            secrets.extend(accepted.clone());
            (secrets, accepted)
        };
        if secrets.is_empty() {
            return Err(refused());
        }
        let held = request.body(limit + 1).map_err(|_| refused())?;
        if held.len() > limit {
            return Err(Reply::json(413, &json!({"message": "The message is too long."})));
        }
        let (secret, text) = secrets
            .into_iter()
            .find_map(|secret| {
                let text = seal::open_request(&secret, purpose, &head, &held)?;
                Some((secret, text))
            })
            .ok_or_else(refused)?;
        let value: Value = serde_json::from_slice(&text).map_err(|_| refused())?;
        if accepted.as_ref() == Some(&secret) {
            self.confirm(head.from).map_err(away)?;
        }
        let answer = |status: u16, value: Value| {
            let text = value.to_string();
            let sealed = seal::answer(&secret, purpose, head.to, head.from, &head.salt, text.as_bytes());
            Reply::bytes(status, "application/octet-stream", sealed)
        };
        let mut inner = self.lock();
        let group = inner.book.group().map_err(away)?;
        if let Some(removal) = group.removal(head.from) {
            return Err(answer(200, json!({"removed": removal.json()})));
        }
        let number = value["number"].as_str().and_then(unhex);
        let count = value["count"].as_u64().unwrap_or(0);
        let peer = inner.peers.get_mut(&head.from).ok_or_else(refused)?;
        if let Err(number) = peer.incoming.take(number, count) {
            return Err(answer(409, json!({"number": hex(&number)})));
        }
        if let Some(from) = from {
            if peer.may_be_at(from) && !peer.online {
                peer.fails = 0;
                peer.soon();
            }
        }
        drop(inner);
        self.key_worked(head.from, &secret);
        Ok((secret, head, value))
    }

    /// The printer accepted here has used its key, so it's in the group.
    fn confirm(&self, id: Id) -> Result<(), String> {
        {
            let mut inner = self.lock();
            let joined = inner.book.change(|group| {
                let Some(accepted) = group.accepted.take_if(|accepted| accepted.id == id) else {
                    return false;
                };
                group.merge(&accepted.entries);
                group.pair(id, accepted.key);
                true
            })?;
            if !joined {
                return Ok(());
            }
            inner
                .pairings
                .now
                .take_if(|now| now.asking.is_none() && now.agreed.them.id == id);
        }
        log(&format!("Paired with {id}"));
        self.group_changed();
        Ok(())
    }

    /// `POST /peer/v1/message`.
    pub fn message(&self, request: &mut Request) -> Reply {
        let (secret, head, value) = match self.open(request, Use::Message, MAX_MESSAGE) {
            Ok(opened) => opened,
            Err(reply) => return reply,
        };
        let answer = match self.answer(head.from, &value) {
            Ok(answer) => answer,
            Err(why) => return Reply::json(500, &json!({"message": why})),
        };
        let text = answer.to_string();
        let sealed = seal::answer(&secret, Use::Message, head.to, head.from, &head.salt, text.as_bytes());
        Reply::bytes(200, "application/octet-stream", sealed)
    }

    /// `POST /peer/v1/release`.
    pub fn release_asked(&self, request: &mut Request) -> Reply {
        match self.open(request, Use::Release, 4096) {
            Ok((secret, head, value)) => self.send_release(&secret, &head, &value),
            Err(reply) => reply,
        }
    }

    fn answer(&self, from: Id, value: &Value) -> Result<Value, String> {
        match value["call"].as_str() {
            Some("state") => {
                let changed = self.heard(from, value);
                self.answer_with_visit(from, changed);
                Ok(self.mine(from))
            }
            Some("members") => self.members(from, value),
            Some("changes") => {
                let kind = value["kind"].as_str().and_then(Kind::from_name);
                let kind = kind.filter(|kind| Kind::CARRIED.contains(kind) && self.shares_with(from, *kind));
                Ok(
                    match kind.map(|kind| self.carrier.give(kind, Mark::parse(&value["after"]))) {
                        Some(Ok(page)) => json!({"page": page}),
                        Some(Err(why)) => json!({"page": null, "message": why.message}),
                        None => json!({"page": null}),
                    },
                )
            }
            Some("unpair") => {
                if let Some(removal) = Entry::list(&json!([value["removed"]])) {
                    self.merge(from, &removal, &[], &[])?;
                }
                Ok(json!({}))
            }
            _ => Ok(json!({"unknown": true})),
        }
    }

    /// Visit a printer in turn that visited, when it has something new that this one lacks.
    fn answer_with_visit(&self, id: Id, changed: bool) {
        let (online, behind) = {
            let inner = self.lock();
            let told = inner
                .peers
                .get(&id)
                .and_then(|peer| Some((peer.online, peer.told.as_ref()?.heads.clone())));
            let Some((online, heads)) = told else {
                return;
            };
            let behind = |(kind, head)| self.carrier.read(id, kind) != Some(head);
            (online, heads.into_iter().any(behind))
        };
        if !online || changed && (behind || self.lists_differ(id)) {
            if let Some(peer) = self.lock().peers.get_mut(&id) {
                peer.soon();
            }
            self.wake();
        }
    }

    fn members(&self, from: Id, value: &Value) -> Result<Value, String> {
        let got = parse_keys(&value["got"]);
        let list = Entry::list(&value["printers"]).unwrap_or_default();
        self.merge(from, &list, &parse_keys(&value["keys"]), &got)?;
        let own = self.own.last();
        let lacking = ids(&value["lacking"]);
        let mut inner = self.lock();
        let (list, digest, mut given, others) = inner.book.change(|group| {
            let made = group.introduce(from, &lacking);
            let others = group.handovers(from);
            (group.entries(&own.name, &own.model), group.digest(), made, others)
        })?;
        for key in others {
            if !given.contains(&key) {
                given.push(key);
            }
        }
        // The other printer of each new key gets it at once.
        for (with, _) in &given {
            if let Some(peer) = inner.peers.get_mut(with) {
                peer.soon();
            }
        }
        drop(inner);
        self.wake();
        Ok(json!({"printers": entries(&list), "list": digest, "keys": keys(&given)}))
    }

    // ---- The group ----

    /// Whether this printer and another both share `kind`, in a way both know.
    pub fn shares_with(&self, id: Id, kind: Kind) -> bool {
        let spools = kind != Kind::Spools || self.own.last().spools;
        let inner = self.lock();
        let paired = inner
            .book
            .known()
            .is_some_and(|group| group.shares(kind) && group.printer(id).is_some());
        let told = inner.peers.get(&id).and_then(|peer| peer.told.as_ref());
        spools
            && paired
            && told.is_some_and(|told| told.share.contains(&kind) && common(&super::own_kinds(), &told.kinds, kind))
    }

    /// The paired printers that share `kind`, and those that haven't said yet. None while this printer doesn't.
    pub fn sharing_with(&self, kind: Kind) -> Vec<Id> {
        let inner = self.lock();
        let Some(group) = inner.book.known().filter(|group| group.shares(kind)) else {
            return Vec::new();
        };
        group
            .printers()
            .map(|(id, _)| id)
            .filter(|id| inner.peers.get(id).is_none_or(|peer| peer.may_share(kind)))
            .collect()
    }

    /// After the group changed: visit new printers, and forget those that are gone.
    pub fn group_changed(&self) {
        let (ids, since, gone, new) = {
            let mut inner = self.lock();
            let Some(group) = inner.book.known() else {
                return;
            };
            let ids: Vec<Id> = group.printers().map(|(id, _)| id).collect();
            let since = group.since().clone();
            let mut gone = Vec::new();
            inner.peers.retain(|id, peer| {
                let kept = ids.contains(id);
                if !kept {
                    gone.push((*id, peer.told.take().map(|told| told.alerts).unwrap_or_default()));
                }
                kept
            });
            let mut new = Vec::new();
            for id in &ids {
                if !inner.peers.contains_key(id) {
                    inner.visitors += 1;
                    let visitor = inner.visitors;
                    inner.peers.insert(*id, Peer::new(visitor));
                    new.push((*id, visitor));
                }
            }
            inner.look_questions = true;
            if ids.is_empty() {
                inner.questions.clear();
                inner.not_shared.clear();
            }
            for peer in inner.peers.values_mut() {
                peer.soon();
            }
            (ids, since, gone, new)
        };
        self.carrier.keep_only(&ids);
        self.carrier.shared_since(&since);
        for (id, alerts) in gone {
            self.alerts_over(id, &alerts);
        }
        for (id, visitor) in new {
            let service = self.handle();
            std::thread::spawn(move || service.visitor(id, visitor));
        }
        self.wake();
        self.push();
    }

    /// Take a printer out of the group, or this one when `id` is its own.
    pub fn unpair(&self, id: Id) -> Result<(), Refusal> {
        let own = self.own.last();
        let (told, removal) = {
            let mut inner = self.lock();
            let group = inner.book.group().map_err(|why| Refusal::new(500, why))?;
            let me = group.me;
            if id != me && group.printer(id).is_none() {
                return Err(Refusal::new(404, "That printer isn't paired any more."));
            }
            let told: Vec<(Id, Ipv4Addr)> = group
                .printers()
                .filter(|(other, _)| id == me || *other == id)
                .filter_map(|(other, member)| Some((other, member.address?)))
                .collect();
            let count = group.entries(&own.name, &own.model)[0].count;
            let changed = inner.book.change(|group| match id == me {
                true => {
                    group.leave(count);
                    let mut mine = group.entries("", "").swap_remove(0);
                    mine.count -= 1;
                    mine.removed = true;
                    mine
                }
                false => {
                    group.remove(id);
                    group
                        .removal(id)
                        .unwrap_or_else(|| group.entries("", "").swap_remove(0))
                }
            });
            (told, changed.map_err(|why| Refusal::new(500, why))?)
        };
        self.group_changed();
        log(&format!("{id} was unpaired here"));
        let service = self.handle();
        // One that doesn't answer hears of it when it comes back, or at its next visit.
        std::thread::spawn(move || {
            for (other, address) in told {
                let _ = service.call_at(other, address, &json!({"call": "unpair", "removed": removal.json()}));
            }
        });
        Ok(())
    }

    // ---- Alerts ----

    fn show_alert(&self, id: Id, alert: &Value, active: bool) {
        let name = {
            let inner = self.lock();
            let group = inner.book.known();
            group.and_then(|group| Some(group.printer(id)?.name.clone()))
        };
        self.hub.alert(&shown(id, name.unwrap_or_default(), alert, active));
    }

    fn alerts_over(&self, id: Id, alerts: &[Value]) {
        for alert in alerts {
            self.show_alert(id, alert, false);
        }
    }

    /// Ask vo-notify what holds on this printer, for as long as a paired printer wants to know. It answers once
    /// something changed.
    pub fn follow_alerts(&self) {
        let mut since = String::new();
        loop {
            {
                let mut inner = self.lock();
                loop {
                    let shares = inner.book.known().is_some_and(|group| group.shares(Kind::Alerts));
                    let wanted = |peer: &Peer| {
                        peer.told
                            .as_ref()
                            .is_some_and(|told| told.share.contains(&Kind::Alerts))
                    };
                    if shares && inner.peers.values().any(wanted) {
                        break;
                    }
                    inner.alerts.clear();
                    since.clear();
                    inner = self.wait(inner, None);
                }
            }
            let asked = Instant::now();
            let answer = self.own_alerts(&since);
            let token = answer.as_ref().and_then(|answer| answer["state"].as_str());
            let known = token.is_some_and(|token| token == since);
            match (&answer, token) {
                (Some(answer), Some(token)) if !known => {
                    since = token.to_string();
                    let list = answer["alerts"].as_array().into_iter().flatten();
                    let alerts: Vec<Value> = list.filter_map(alert).take(MAX_ALERTS).collect();
                    let mut inner = self.lock();
                    if inner.alerts != alerts {
                        inner.alerts = alerts;
                        inner.peers.values_mut().for_each(Peer::soon);
                        self.bell.notify_all();
                    }
                }
                // Nothing new, which took it a while to say.
                (Some(_), Some(_)) if asked.elapsed() >= clock::seconds(GAP) => {}
                (Some(_), Some(_)) => std::thread::sleep(clock::seconds(GAP)),
                _ => std::thread::sleep(clock::seconds(GAP_FAILED)),
            }
        }
    }
}

/// An alert of a paired printer as the pages get it.
pub fn shown(id: Id, name: String, alert: &Value, active: bool) -> Value {
    json!({"id": alert["id"], "printer": id.to_string(), "name": name, "event": alert["event"],
           "message": alert["message"], "active": active})
}
