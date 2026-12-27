//! `vo-services peers`: pairs Valve Oil printers and carries what they share between them, run as qidi by
//! vo-peers.service on 127.0.0.1:7140 behind nginx (openspec/changes/pair-printers).
//!
//! | Path | For |
//! |---|---|
//! | `/api/v1/...` | both UIs, behind Moonraker's check at `/vo-peers/api/v1/`, see [`Service::ui`] |
//! | `/peer/v1/...` | other printers, open to the network at `/vo-peer/v1/`, see [`Service::peer`] |
//! | `/share/v1/news`, `/release/<checksum>` | this printer's own services and updater, never through nginx |
//!
//! # What a device on the network can and can't do
//!
//! Every device can ask a printer for its name, model, release, and whether it can pair ([`find`]), and can ask to
//! pair. A request to pair does nothing until an operator accepts it on the asked printer. One is shown at a time, a
//! new one is taken every five seconds at most, and a declined device is ignored for ten minutes.
//!
//! It can't:
//!
//! - get between two printers that pair without the six digits differing, but for one chance in a million for each
//!   pairing an operator starts ([`pairing`]);
//! - read or change anything paired printers send, pass one body off as another, send it to another printer, or send it
//!   again ([`seal`]);
//! - make a printer forget another. Only a sealed message says that one was unpaired ([`group`]);
//! - get anything by taking a printer's address. Without the pair's key it counts as not answering, no change goes to
//!   it, and no browser is passed on to it ([`link`]);
//! - make a printer ask anything but port 80 of an address on a local network, or go where an answer points ([`web`]).
//!
//! It can see that two printers talk, when, and how much, and can keep them from talking. What a browser and a printer
//! say to each other through `/printer/<id>/` is HTTP without encryption, as it is at the printer's own address, so a
//! device that can read or change traffic between them can read and change that.
//!
//! A paired printer is trusted with what is shared, and through [`access`] with whoever can open one of them. It can
//! add and remove printers of the group. A key that leaks from one printer opens only what that printer sends and gets.
//! The keys are in `printers.json`, which only the printer's own user can read. None is ever logged or answered.
//!
//! # Threads
//!
//! One listens for other printers and one waits for a request, one looks after the group and one asks for alerts, both
//! asleep while there is nothing to do, and each paired printer has one that visits it. The state is behind one lock,
//! which nobody holds while asking another service or printer. [`events::Hub`]'s lock is taken before it, never after.

mod access;
mod carry;
mod events;
mod find;
mod group;
mod link;
mod own;
mod owner;
mod pairing;
mod presets;
mod release;
mod seal;
mod web;

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Map, Value};
use vo_common::paths::host;
use vo_common::{clock, files, jobs, net};
use vo_http::{ActionCheck, Reply, Request, Server};

use carry::Carrier;
use events::Hub;
use find::{Finder, Greeting};
use group::{Book, Entry};
use link::Peer;
use owner::{Loopback, Owner, Refused};
use pairing::Pairings;
use seal::{Head, Id, HEAD};
use web::Web;

const LISTEN: &str = "127.0.0.1:7140";
/// Every request to another printer goes to its web server.
const PORT_WEB: u16 = 80;
/// Where printers announce themselves, by broadcast and by multicast.
const PORT_BROADCAST: u16 = 5729;
const PORT_MULTICAST: u16 = 5863;
const ANNOUNCED_TO: Ipv4Addr = Ipv4Addr::new(239, 255, 255, 250);
const FILAMENTS_SERVICE: &str = "127.0.0.1:7135";
const NOTIFY_SERVICE: &str = "127.0.0.1:7136";

const PRINTERS: &str = "/home/qidi/printer_data/valve_oil/printers.json";
/// The same without keys, for the services that keep what is shared.
const GROUP: &str = "/home/qidi/printer_data/valve_oil/group.json";
const READ: &str = "/home/qidi/.cache/valve-oil/peers/read.json";
/// There while this printer asks another to pair, with that one's name, so it can say why nothing came of it when it
/// restarts first.
const ASKING: &str = "/home/qidi/.cache/valve-oil/peers/asking.json";

/// How printers pair and seal messages. A printer pairs only with one that has the same.
const PROTOCOL: u64 = 1;
/// How often the group is looked after, in seconds, and while a browser's page is open.
const LOOK: f64 = 60.0;
const LOOK_WATCHED: f64 = 10.0;
/// The requests of other devices answered at once.
const MAX_OPEN: usize = 4;
const MAX_SEALED: usize = 16;
const MAX_PAIR_BODY: usize = 16 * 1024;
const MAX_FOUND: usize = 32;
const MAX_NOT_SHARED: usize = 100;
const ALERTS_WAIT: Duration = Duration::from_secs(35);
const ACTION_CHECK: ActionCheck = ActionCheck {
    service: "peers",
    max_body: 256 * 1024,
    refuse_transfer_encoding: false,
    bad_length_status: 400,
};

fn log(message: &str) {
    println!("{message}");
}

fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// What printers share, each with a switch.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Filaments,
    Spools,
    Presets,
    Notifications,
    Alerts,
    Downloads,
}

impl Kind {
    pub const ALL: [Kind; 6] = [
        Kind::Filaments,
        Kind::Spools,
        Kind::Presets,
        Kind::Notifications,
        Kind::Alerts,
        Kind::Downloads,
    ];
    /// Those whose changes are carried ([`carry`]).
    pub const CARRIED: [Kind; 4] = [Kind::Filaments, Kind::Spools, Kind::Presets, Kind::Notifications];

    pub fn name(self) -> &'static str {
        match self {
            Kind::Filaments => "filaments",
            Kind::Spools => "spools",
            Kind::Presets => "presets",
            Kind::Notifications => "notifications",
            Kind::Alerts => "alerts",
            Kind::Downloads => "downloads",
        }
    }

    pub fn from_name(name: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|kind| kind.name() == name)
    }

    /// The ways of sharing it that this release knows. A release that changes how keeps the earlier number beside its
    /// own while it can still do it that way.
    fn protocols(self) -> &'static [u64] {
        &[1]
    }
}

/// The ways of sharing each kind that a printer knows.
pub type Protocols = BTreeMap<Kind, Vec<u64>>;

fn protocols(value: &Value) -> Protocols {
    let numbers = |kind: &Kind| -> Option<Vec<u64>> {
        let list = value[kind.name()].as_array()?.iter().take(16);
        Some(list.filter_map(Value::as_u64).collect())
    };
    Kind::ALL
        .into_iter()
        .filter_map(|kind| Some((kind, numbers(&kind)?)))
        .collect()
}

fn own_kinds() -> Protocols {
    Kind::ALL
        .into_iter()
        .map(|kind| (kind, kind.protocols().to_vec()))
        .collect()
}

fn own_protocols() -> Value {
    let kinds: Map<String, Value> = Kind::ALL
        .into_iter()
        .map(|kind| (kind.name().to_string(), json!(kind.protocols())))
        .collect();
    Value::Object(kinds)
}

/// Why something an operator asked for wasn't done, in words for them.
#[derive(Debug)]
pub struct Refusal {
    status: u16,
    message: String,
}

impl Refusal {
    pub fn new(status: u16, message: impl Into<String>) -> Refusal {
        Refusal {
            status,
            message: message.into(),
        }
    }

    fn reply(&self) -> Reply {
        Reply::json(self.status, &json!({"message": self.message}))
    }
}

impl From<Refused> for Refusal {
    fn from(refused: Refused) -> Refusal {
        Refusal::new(refused.status, refused.message)
    }
}

pub struct Inner {
    book: Book,
    pairings: Pairings,
    peers: BTreeMap<Id, Peer>,
    /// The visiting threads started so far.
    visitors: u64,
    /// The browsers' pages open now.
    watching: usize,
    /// What holds on this printer, for the others' pages.
    alerts: Vec<Value>,
    /// The questions each owner has, and whether to ask again.
    questions: BTreeMap<Kind, usize>,
    not_shared: BTreeMap<Kind, Vec<Value>>,
    look_questions: bool,
    /// An owner that was away hasn't said.
    questions_missed: bool,
    /// An archive is on its way to another printer.
    sending: bool,
    /// The release this printer downloads itself, since when.
    downloading: Option<(String, Instant)>,
    /// A release a paired printer saw, to ask GitHub about.
    ask_github: Option<String>,
}

pub struct Service {
    this: Weak<Service>,
    web: Web,
    own: own::Printer,
    carrier: Carrier,
    hub: Hub,
    finder: Finder,
    trust: access::Trust,
    inner: Mutex<Inner>,
    bell: Condvar,
    /// The requests being answered for devices that aren't known, and sealed ones.
    open: AtomicUsize,
    sealed: AtomicUsize,
}

pub fn main(args: &[String]) -> u8 {
    if !args.is_empty() {
        eprintln!("usage: vo-services peers");
        return 2;
    }
    let server = match Server::bind(&*net::local(LISTEN)) {
        Ok(server) => server,
        Err(error) => {
            log(&format!("Couldn't listen on {LISTEN}: {error}"));
            return 1;
        }
    };
    let service = Service::new();
    service.start();
    log(&format!("Listening on {LISTEN}"));
    server.serve(move |request| service.serve(request));
    0
}

/// A place among the requests answered at once.
struct Place<'a>(&'a AtomicUsize);

impl<'a> Place<'a> {
    fn take(count: &'a AtomicUsize, most: usize) -> Option<Place<'a>> {
        let place = Place(count);
        (count.fetch_add(1, Ordering::SeqCst) < most).then_some(place)
    }
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The address nginx got a request from.
fn sent_from(request: &Request) -> Option<Ipv4Addr> {
    request.header("X-Real-IP")?.trim().parse().ok()
}

fn not_found() -> Reply {
    Refusal::new(404, "Not found.").reply()
}

impl Service {
    fn new() -> Arc<Service> {
        let web = Web::new();
        let loopback = |kind: Kind, address: &str| -> (Kind, Box<dyn Owner>) {
            (kind, Box::new(Loopback::new(web.clone(), kind, address)))
        };
        let owners: BTreeMap<Kind, Box<dyn Owner>> = BTreeMap::from([
            loopback(Kind::Filaments, FILAMENTS_SERVICE),
            loopback(Kind::Spools, FILAMENTS_SERVICE),
            loopback(Kind::Notifications, NOTIFY_SERVICE),
            (Kind::Presets, Box::new(presets::Presets::new())),
        ]);
        let mut pairings = Pairings::default();
        if let Some(asking) = jobs::read_json(&host(ASKING), 4096) {
            pairings.ended = Some(("restarted", group::text(&asking["printer"])));
        }
        Arc::new_cyclic(|this| Service {
            this: this.clone(),
            own: own::Printer::new(web.clone()),
            carrier: Carrier::new(host(READ), owners),
            hub: Hub::default(),
            finder: Finder::default(),
            trust: access::Trust::new(web.clone()),
            web,
            inner: Mutex::new(Inner {
                book: Book::open(host(PRINTERS), host(GROUP)),
                pairings,
                peers: BTreeMap::new(),
                visitors: 0,
                watching: 0,
                alerts: Vec::new(),
                questions: BTreeMap::new(),
                not_shared: BTreeMap::new(),
                look_questions: false,
                questions_missed: false,
                sending: false,
                downloading: None,
                ask_github: None,
            }),
            bell: Condvar::new(),
            open: AtomicUsize::new(0),
            sealed: AtomicUsize::new(0),
        })
    }

    fn start(&self) {
        self.keep_asked(None);
        self.group_changed();
        let service = self.handle();
        std::thread::spawn(move || service.look_after());
        let service = self.handle();
        std::thread::spawn(move || service.follow_alerts());
        let service = self.handle();
        std::thread::spawn(move || {
            service.finder.run(
                &service.web,
                |address, greeting| service.found(address, greeting),
                || service.push(),
            )
        });
    }

    fn handle(&self) -> Arc<Service> {
        self.this.upgrade().expect("the service runs until the program ends")
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Wait for [`Service::wake`], for `most` at most.
    fn wait<'a>(&self, inner: MutexGuard<'a, Inner>, most: Option<Duration>) -> MutexGuard<'a, Inner> {
        match most {
            Some(most) => match self.bell.wait_timeout(inner, most) {
                Ok((inner, _)) => inner,
                Err(poisoned) => poisoned.into_inner().0,
            },
            None => self.bell.wait(inner).unwrap_or_else(|poisoned| poisoned.into_inner()),
        }
    }

    fn wake(&self) {
        self.bell.notify_all();
    }

    /// Send the pages the state if it changed. Never called with the lock held.
    fn push(&self) {
        self.hub.state(|| self.state());
    }

    fn keep_asked(&self, name: Option<&str>) {
        let path = host(ASKING);
        let done = match name {
            Some(name) => path
                .parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|()| files::replace(&path, json!({"printer": name}).to_string().as_bytes(), 0o600)),
            None if !path.exists() => Ok(()),
            None => std::fs::remove_file(&path),
        };
        if let Err(error) = done {
            log(&format!("Couldn't change {}: {error}", path.display()));
        }
    }

    /// The list of printers, this one included.
    fn entries(&self) -> Result<Vec<Entry>, String> {
        let own = self.own.last();
        Ok(self.lock().book.group()?.entries(&own.name, &own.model))
    }

    /// A printer announced itself.
    fn found(&self, address: Ipv4Addr, greeting: &Greeting) {
        let mut inner = self.lock();
        if let Some(peer) = inner.peers.get_mut(&greeting.id) {
            if peer.announced(address) {
                self.bell.notify_all();
            }
        }
        drop(inner);
        self.push();
    }

    /// Look after pairings, questions, and releases.
    fn look_after(&self) {
        let mut looked: Option<Instant> = None;
        let own = self.own.read();
        self.lock().book.called(&own.name);
        loop {
            let pairing = self.watch_pairing();
            {
                let inner = self.lock();
                let every = clock::seconds(if inner.watching > 0 { LOOK_WATCHED } else { LOOK });
                let due = looked.is_none_or(|looked| looked.elapsed() >= every);
                if inner.peers.is_empty() || !(due || inner.look_questions) {
                    let left = match (pairing, inner.peers.is_empty()) {
                        (true, _) => Some(clock::seconds(1.0)),
                        (false, true) => None,
                        (false, false) => looked.map(|looked| every.saturating_sub(looked.elapsed())),
                    };
                    // Something may have come between the two looks.
                    let pairing_new = !pairing && inner.pairings.now.is_some();
                    if !pairing_new {
                        drop(self.wait(inner, left));
                    }
                    if pairing {
                        self.push();
                    }
                    continue;
                }
            }
            looked = Some(Instant::now());
            let own = self.own.read();
            {
                let mut inner = self.lock();
                inner.book.called(&own.name);
                inner.look_questions |= std::mem::take(&mut inner.questions_missed);
            }
            self.ask_questions();
            self.carrier.save_later();
            self.check_release();
            self.tidy_releases();
            self.push();
        }
    }

    /// Ask the owners how many questions they have for the operator.
    fn ask_questions(&self) {
        if !std::mem::take(&mut self.lock().look_questions) {
            return;
        }
        for kind in Kind::CARRIED {
            let answer = match (self.shares(kind), self.carrier.owner(kind)) {
                (true, Some(owner)) => owner.questions(),
                _ => Err(Refused::new(409, "")),
            };
            let mut inner = self.lock();
            match answer {
                Ok(answer) => {
                    let count = answer["questions"].as_array().map_or(0, Vec::len);
                    let left_out = answer["not_shared"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .take(MAX_NOT_SHARED);
                    let left_out = left_out.map(|item| {
                        json!({"kind": kind.name(), "name": group::text(&item["name"]),
                               "reason": group::text(&item["reason"])})
                    });
                    inner.questions.insert(kind, count);
                    inner.not_shared.insert(kind, left_out.collect());
                }
                Err(refused) if refused.status == 409 => {
                    inner.questions.remove(&kind);
                    inner.not_shared.remove(&kind);
                }
                // What was known stays until it's back.
                Err(_) => inner.questions_missed = true,
            }
        }
    }

    /// Whether this printer shares `kind` with anyone.
    fn shares(&self, kind: Kind) -> bool {
        let inner = self.lock();
        let group = inner.book.known();
        group.is_some_and(|group| group.is_paired() && group.shares(kind))
    }

    /// What [`Service::follow_alerts`] asks, None without an answer.
    fn own_alerts(&self, since: &str) -> Option<Value> {
        let token = |character: char| character.is_ascii_alphanumeric() || "-._".contains(character);
        let since = match !since.is_empty() && since.chars().all(token) {
            true => format!("?since={since}"),
            false => String::new(),
        };
        let url = format!("http://{}/share/v1/alerts{since}", net::local(NOTIFY_SERVICE));
        self.web.get_local(&url, &[], ALERTS_WAIT).ok()
    }

    // ---- Requests ----

    fn serve(&self, mut request: Request) {
        let path = request.path().to_string();
        if path == "/api/v1/events" {
            return self.events(request);
        }
        let reply = if let Some(path) = path.strip_prefix("/api/v1/") {
            self.ui(&mut request, path)
        } else if let Some(path) = path.strip_prefix("/peer/v1/") {
            self.peer(&mut request, path)
        } else if request.header("Host") != Some(&*net::local(LISTEN)) {
            // Meant for this printer's own programs, so not for a name that leads here.
            not_found()
        } else if let Some(checksum) = path.strip_prefix("/release/") {
            match request.method() {
                "GET" => self.release(checksum),
                _ => not_found(),
            }
        } else if path == "/share/v1/news" && request.method() == "POST" {
            self.news(&mut request)
        } else {
            not_found()
        };
        request.respond(reply);
    }

    /// An owner has a change that was made on this printer.
    fn news(&self, request: &mut Request) -> Reply {
        let body: Value = request
            .body(4096)
            .ok()
            .and_then(|body| serde_json::from_slice(&body).ok())
            .unwrap_or_default();
        let Some(kind) = body["kind"].as_str().and_then(Kind::from_name) else {
            return Refusal::new(400, "Unknown kind.").reply();
        };
        self.changed(kind);
        Reply::json(200, &json!({}))
    }

    /// Tell the others of a change to `kind`, and look at its questions again.
    fn changed(&self, kind: Kind) {
        self.carrier.changed(kind);
        let mut inner = self.lock();
        inner.look_questions = true;
        inner.peers.values_mut().for_each(Peer::soon);
        self.bell.notify_all();
    }

    /// The calls between printers. Anything on the network can make them.
    fn peer(&self, request: &mut Request, path: &str) -> Reply {
        let sealed = matches!(path, "message" | "release");
        let (count, most) = match sealed {
            true => (&self.sealed, MAX_SEALED),
            false => (&self.open, MAX_OPEN),
        };
        let Some(_place) = Place::take(count, most) else {
            return Refusal::new(503, "Busy.").reply();
        };
        let refused = |reason: &str| Reply::json(409, &json!({"reason": reason}));
        match (request.method(), path) {
            ("GET", "hello") => self.hello(),
            ("POST", "message") => self.message(request),
            ("POST", "release") => self.release_asked(request),
            ("POST", "pair/ask" | "pair/key" | "pair/result") => {
                let from = sent_from(request);
                let body = match request.body(MAX_PAIR_BODY + 1) {
                    Ok(body) if body.len() <= MAX_PAIR_BODY => body,
                    _ => return Refusal::new(413, "The request is too long.").reply(),
                };
                match path {
                    "pair/ask" => match self.asked_to_pair(&body, from) {
                        Ok(answer) => Reply::bytes(200, "application/json", answer),
                        Err(reason) => refused(reason),
                    },
                    "pair/key" => match self.asked_with_key(&body) {
                        Ok(()) => Reply::json(200, &json!({})),
                        Err(reason) => refused(reason),
                    },
                    _ => {
                        let head = Head::read(&body);
                        match head.and_then(|head| self.outcome(&head, &body[HEAD..])) {
                            Some(answer) => Reply::bytes(200, "application/octet-stream", answer),
                            None => Refusal::new(403, "This printer isn't being paired with yours.").reply(),
                        }
                    }
                }
            }
            _ => not_found(),
        }
    }

    /// What any device may know of this printer.
    fn hello(&self) -> Reply {
        let own = self.own.read();
        let mut inner = self.lock();
        match inner.book.group() {
            Ok(group) => Reply::json(
                200,
                &json!({"id": group.me.to_string(), "name": own.name, "model": own.model, "version": own.version,
                        "pair": group.printers().count() + 1 < group::MAX_PRINTERS, "protocol": PROTOCOL,
                        "kinds": own_protocols()}),
            ),
            Err(_) => Refusal::new(503, "The list of paired printers can't be read.").reply(),
        }
    }

    /// The `events` WebSocket.
    fn events(&self, request: Request) {
        // The VO screen always listens, and a browser's page only while someone may look at it.
        let browser = !request.header("Host").is_some_and(|host| host.starts_with("127.0.0.1"));
        let Some(connection) = request.websocket() else {
            return;
        };
        self.own.read();
        if browser {
            self.lock().watching += 1;
            self.wake();
        }
        self.hub.serve(connection, || (self.state(), self.alerts()));
        if browser {
            self.lock().watching -= 1;
        }
    }

    /// What both UIs ask, all of it behind Moonraker's check.
    fn ui(&self, request: &mut Request, path: &str) -> Reply {
        let method = request.method().to_string();
        let answer = match (method.as_str(), path.split('/').collect::<Vec<_>>().as_slice()) {
            ("GET", ["state"]) => {
                self.own.read();
                Ok(self.state())
            }
            ("GET", ["route", id]) => return self.route(request, id),
            ("GET", ["questions", kind]) => self.questions(kind),
            ("POST" | "PATCH" | "DELETE", parts) => {
                let body = match ACTION_CHECK.check(request) {
                    Ok(body) => body,
                    Err(error) => return Refusal::new(error.status, error.message).reply(),
                };
                match (method.as_str(), parts) {
                    ("POST", ["enter"]) => return self.enter(),
                    ("POST", ["questions", kind]) => self.answer_questions(kind, &Value::Object(body)),
                    (method, parts) => self.act(method, parts, &body).map(|()| {
                        self.push();
                        self.state()
                    }),
                }
            }
            _ => return not_found(),
        };
        match answer {
            Ok(value) => Reply::json(200, &value),
            Err(refusal) => refusal.reply(),
        }
    }

    fn act(&self, method: &str, path: &[&str], body: &Map<String, Value>) -> Result<(), Refusal> {
        let gone = || Refusal::new(404, "That printer isn't there any more.");
        match (method, path) {
            ("POST", ["pair"]) => {
                let text = |name: &str| body.get(name).and_then(Value::as_str);
                let (address, wanted) = match (text("id"), text("address")) {
                    (Some(id), _) => {
                        let id = Id::parse(id).ok_or_else(gone)?;
                        let found = self.finder.found();
                        let at = found.iter().find(|(_, greeting)| greeting.id == id);
                        (at.ok_or_else(gone)?.0, Some(id))
                    }
                    (None, Some(address)) => (pairing::address(address)?, None),
                    (None, None) => return Err(Refusal::new(400, "Enter the printer's IP address.")),
                };
                self.ask_to_pair(address, wanted)
            }
            ("POST", ["pair", "accept"]) => self.accept_pairing(),
            ("POST", ["pair", "decline"]) => {
                self.decline_pairing();
                Ok(())
            }
            ("POST", ["pair", "cancel"]) => {
                self.cancel_pairing();
                Ok(())
            }
            ("POST", ["found", id, "dismiss"]) => {
                let id = Id::parse(id).ok_or_else(gone)?;
                let kept = self.lock().book.change(|group| group.dismiss(id));
                kept.map_err(|why| Refusal::new(500, why))
            }
            ("DELETE", ["printers", id]) => self.unpair(Id::parse(id).ok_or_else(gone)?),
            ("PATCH", ["share"]) => {
                let switch = |(name, on): (&String, &Value)| Some((Kind::from_name(name)?, on.as_bool()?));
                let switches: Option<Vec<(Kind, bool)>> = body.iter().map(switch).collect();
                let switches = switches.ok_or_else(|| Refusal::new(400, "Unknown switch."))?;
                let kept = self.lock().book.change(|group| {
                    for (kind, on) in switches {
                        group.set_share(kind, on);
                    }
                });
                kept.map_err(|why| Refusal::new(500, why))?;
                self.group_changed();
                Ok(())
            }
            _ => Err(Refusal::new(404, "Not found.")),
        }
    }

    fn questions(&self, kind: &str) -> Result<Value, Refusal> {
        let kind = Kind::from_name(kind).ok_or_else(|| Refusal::new(404, "Not found."))?;
        match self.carrier.owner(kind) {
            Some(owner) if self.shares(kind) => Ok(owner.questions()?),
            _ => Ok(json!({"questions": []})),
        }
    }

    fn answer_questions(&self, kind: &str, body: &Value) -> Result<Value, Refusal> {
        let kind = Kind::from_name(kind).ok_or_else(|| Refusal::new(404, "Not found."))?;
        let owner = self.carrier.owner(kind).filter(|_| self.shares(kind));
        let owner = owner.ok_or_else(|| Refusal::new(409, "These aren't shared any more."))?;
        let answer = owner.answer(body)?;
        self.changed(kind);
        Ok(answer)
    }

    /// Give a browser that got through Moonraker's login the cookie for `/printer/`.
    fn enter(&self) -> Reply {
        let mut inner = self.lock();
        match inner.book.group() {
            Ok(group) => Reply::json(200, &json!({})).header("Set-Cookie", &access::cookie(&group.cookie)),
            Err(why) => Refusal::new(500, why).reply(),
        }
    }

    /// Whether, and to which address, nginx passes a browser on for `/printer/<id>/`.
    fn route(&self, request: &Request, id: &str) -> Reply {
        let secret = match self.lock().book.group() {
            Ok(group) => group.cookie.clone(),
            Err(why) => return Refusal::new(503, why).reply(),
        };
        if !request
            .header("Cookie")
            .is_some_and(|cookie| access::has_cookie(&secret, cookie))
        {
            let from: Option<IpAddr> = request.header("X-Real-IP").and_then(|from| from.trim().parse().ok());
            match from.map_or(Some(false), |from| self.trust.lets_in(from)) {
                Some(true) => {}
                Some(false) => return Reply::empty(401),
                None => return Reply::empty(503),
            }
        }
        let refused = |reason| Reply::empty(403).header("X-VO-Reason", reason);
        let inner = self.lock();
        let id = Id::parse(id);
        let known = id.and_then(|id| inner.book.known()?.printer(id));
        let online = id.and_then(|id| inner.peers.get(&id)).is_some_and(|peer| peer.online);
        match known {
            None => refused("unknown"),
            Some(member) => match member.address.filter(|_| online) {
                Some(address) => Reply::empty(204).header("X-VO-Printer", &address.to_string()),
                None => refused("offline"),
            },
        }
    }

    // ---- The state ----

    /// The alerts that hold on the other printers.
    fn alerts(&self) -> Vec<Value> {
        let inner = self.lock();
        let Some(group) = inner.book.known().filter(|group| group.shares(Kind::Alerts)) else {
            return Vec::new();
        };
        let of = |(id, member): (Id, &group::Member)| -> Vec<Value> {
            let told = inner.peers.get(&id).and_then(|peer| peer.told.as_ref());
            let alerts = told.map(|told| told.alerts.as_slice()).unwrap_or_default();
            alerts
                .iter()
                .map(|alert| link::shown(id, member.name.clone(), alert, true))
                .collect()
        };
        group.printers().flat_map(of).collect()
    }

    /// What `GET state` answers.
    fn state(&self) -> Value {
        let own = self.own.last();
        let found = self.finder.found();
        let mut inner = self.lock();
        let message = inner.book.group().err();
        let Some(group) = inner.book.known() else {
            return json!({"id": null, "name": own.name, "model": own.model, "state": own.state,
                          "progress": own.progress, "color": own.color, "share": {}, "printers": [], "found": [],
                          "pairing": null, "ended": null, "questions": {}, "not_shared": [], "message": message});
        };
        let share: Map<String, Value> = Kind::ALL
            .into_iter()
            .filter(|kind| *kind != Kind::Spools || own.spools)
            .map(|kind| (kind.name().to_string(), json!(group.shares(kind))))
            .collect();
        let printers: Vec<Value> = group
            .printers()
            .map(|(id, member)| self.shown(group.me, id, member, inner.peers.get(&id)))
            .collect();
        let found: Vec<Value> = found
            .iter()
            .filter(|(_, greeting)| greeting.id != group.me && group.printer(greeting.id).is_none())
            .take(MAX_FOUND)
            .map(|(address, greeting)| {
                let offer = greeting.pair && greeting.known && !group.is_dismissed(greeting.id);
                json!({"id": greeting.id.to_string(), "name": greeting.name, "model": greeting.model,
                       "address": address.to_string(), "version": greeting.version, "offer": offer})
            })
            .collect();
        let questions: Map<String, Value> = inner
            .questions
            .iter()
            .filter(|(_, count)| **count > 0)
            .map(|(kind, count)| (kind.name().to_string(), json!(count)))
            .collect();
        let not_shared: Vec<&Value> = inner.not_shared.values().flatten().collect();
        let ended = inner.pairings.ended.as_ref();
        json!({"id": group.me.to_string(), "name": own.name, "model": own.model, "state": own.state,
               "progress": own.progress, "color": own.color, "share": share, "printers": printers, "found": found,
               "pairing": inner.pairings.shown(group.me),
               "ended": ended.map(|(reason, printer)| json!({"reason": reason, "printer": printer})),
               "questions": questions, "not_shared": not_shared})
    }

    fn shown(&self, me: Id, id: Id, member: &group::Member, peer: Option<&Peer>) -> Value {
        let online = peer.is_some_and(|peer| peer.online);
        let told = peer.and_then(|peer| peer.told.as_ref());
        let now = told.filter(|_| online);
        // The older printer of the two is the one with the lower number.
        let ours = own_kinds();
        let apart: Vec<Kind> = match told {
            Some(told) => Kind::ALL
                .into_iter()
                .filter(|kind| !link::common(&ours, &told.kinds, *kind))
                .collect(),
            None => Vec::new(),
        };
        let update_needed = apart.first().map(|kind| {
            let newest = |kinds: &Protocols| kinds.get(kind).and_then(|known| known.iter().max().copied());
            let older = match newest(&ours) < told.and_then(|told| newest(&told.kinds)) {
                true => me,
                false => id,
            };
            let kinds: Vec<&str> = apart.iter().map(|kind| kind.name()).collect();
            json!({"kinds": kinds, "printer": older.to_string()})
        });
        json!({"id": id.to_string(), "name": member.name, "model": member.model,
               "address": member.address.map(|address| address.to_string()), "version": member.version,
               "online": online, "state": now.and_then(|told| told.state),
               "progress": now.and_then(|told| told.progress), "color": told.and_then(|told| told.color.clone()),
               "last_seen": member.seen, "update_needed": update_needed})
    }
}
