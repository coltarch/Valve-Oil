//! Carrying changes between this printer's owners ([`super::owner`]) and the other printers.
//!
//! An owner numbers the changes it stored in a log, whoever made them. Every message between two printers says how far
//! each one's logs go ([`Carrier::heads`]), and a printer that is behind asks for what follows the last change it has, a
//! page at a time. So a change passes through any printer that has it to one that never meets the printer that made it.
//!
//! How far each printer's logs were read is kept in a file of this service's own, so the owners' databases change only
//! with what they hold. The file may be older than what was read, or gone. Then changes are taken again, which changes
//! nothing.
//!
//! An owner that is asked for what follows a change it doesn't have, as after an earlier database was put back, answers
//! from the start. When that happens with the last change of its own that this service saw, every printer's logs are read
//! again from the start too. The same goes for a kind that is shared anew ([`Carrier::shared_since`]).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use serde_json::{json, Map, Value};
use vo_common::{clock, files, jobs};

use super::owner::{Answer, Owner, Refused, PAGE};
use super::seal::Id;
use super::{log, Kind};

/// How long an owner's last number serves, in seconds, while the printers of a group all ask within a minute.
const HEAD_SERVES: f64 = 5.0;
/// The least time between two writes of what was read, in seconds.
const SAVE_GAP: f64 = 300.0;
const MAX_FILE: u64 = 1024 * 1024;
/// The most releases remembered.
const MAX_RELEASES: usize = 16;

/// A log and the number of a change in it.
#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub log: String,
    pub last: u64,
}

impl Mark {
    pub fn json(&self) -> Value {
        json!({"log": self.log, "last": self.last})
    }

    pub fn parse(value: &Value) -> Option<Mark> {
        Some(Mark {
            log: value["log"].as_str().filter(|log| log.len() <= 100)?.to_string(),
            last: value["last"].as_u64()?,
        })
    }
}

#[derive(Default)]
struct Marks {
    /// How far each printer's logs were read.
    read: BTreeMap<(Id, Kind), Mark>,
    /// How far this printer's own logs went, saved together with `read`.
    own: BTreeMap<Kind, Mark>,
    /// Since when each kind is shared ([`super::group::Group::since`]).
    since: BTreeMap<Kind, Id>,
    /// The releases this printer asked GitHub about, by checksum.
    releases: Vec<String>,
    changed: Option<Instant>,
}

/// An owner's last number, or that it has none now, and when it was asked.
type Asked = (Result<Mark, Refused>, Instant);

pub struct Carrier {
    path: PathBuf,
    owners: BTreeMap<Kind, Box<dyn Owner>>,
    marks: Mutex<Marks>,
    /// Held while the owner is asked, so printers that come together ask it once.
    heads: BTreeMap<Kind, Mutex<Option<Asked>>>,
}

/// An owner's answer to [`Owner::changes`] as this service needs it.
struct Page {
    mark: Mark,
    /// The number the page follows.
    from: Option<u64>,
    changes: Value,
    more: bool,
}

fn page(answer: &Value) -> Option<Page> {
    Some(Page {
        mark: Mark::parse(answer)?,
        from: answer["from"].as_u64(),
        changes: answer["changes"].as_array().map(|_| answer["changes"].clone())?,
        more: answer["more"].as_bool().unwrap_or(false),
    })
}

fn odd() -> Refused {
    Refused::new(500, "The answer about shared changes wasn't one.")
}

impl Carrier {
    pub fn new(path: PathBuf, owners: BTreeMap<Kind, Box<dyn Owner>>) -> Carrier {
        let marks = jobs::read_json(&path, MAX_FILE)
            .as_ref()
            .map(Marks::parse)
            .unwrap_or_default();
        Carrier {
            path,
            heads: owners.keys().map(|kind| (*kind, Mutex::default())).collect(),
            owners,
            marks: Mutex::new(marks),
        }
    }

    fn marks(&self) -> MutexGuard<'_, Marks> {
        self.marks.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn owner(&self, kind: Kind) -> Option<&dyn Owner> {
        self.owners.get(&kind).map(Box::as_ref)
    }

    fn asked(&self, kind: Kind) -> Option<MutexGuard<'_, Option<Asked>>> {
        let head = self.heads.get(&kind)?;
        Some(head.lock().unwrap_or_else(|poisoned| poisoned.into_inner()))
    }

    /// The owner's log changed, so it's asked again.
    pub fn changed(&self, kind: Kind) {
        if let Some(mut asked) = self.asked(kind) {
            *asked = None;
        }
    }

    /// How far this printer's log of `kind` goes.
    pub fn head(&self, kind: Kind) -> Result<Mark, Refused> {
        let mut asked = self.asked(kind).ok_or_else(odd)?;
        if let Some((head, at)) = asked.as_ref() {
            if at.elapsed() < clock::seconds(HEAD_SERVES) {
                return head.clone();
            }
        }
        let head = self.look(kind);
        *asked = Some((head.clone(), Instant::now()));
        head
    }

    fn look(&self, kind: Kind) -> Result<Mark, Refused> {
        let known = self.marks().own.get(&kind).cloned();
        let owner = self.owner(kind).ok_or_else(odd)?;
        let (log_known, last) = known
            .as_ref()
            .map_or((None, 0), |mark| (Some(mark.log.as_str()), mark.last));
        let page = page(&owner.changes(log_known, last, 0)?).ok_or_else(odd)?;
        let earlier = known.is_some() && page.from.is_some_and(|from| from != last);
        let mut marks = self.marks();
        if earlier {
            log(&format!(
                "An earlier copy of the {} was put back. Every printer's changes are read again.",
                kind.name()
            ));
            marks.read.retain(|(_, read), _| *read != kind);
        }
        if marks.own.get(&kind) != Some(&page.mark) {
            marks.own.insert(kind, page.mark.clone());
            marks.changed.get_or_insert_with(Instant::now);
        }
        drop(marks);
        if earlier {
            self.save();
        }
        Ok(page.mark)
    }

    /// A page of this printer's changes for another one, after the last it has.
    pub fn give(&self, kind: Kind, after: Option<Mark>) -> Answer {
        let owner = self.owner(kind).ok_or_else(odd)?;
        let (log, last) = after.map_or((None, 0), |mark| (Some(mark.log), mark.last));
        owner.changes(log.as_deref(), last, PAGE)
    }

    /// Where to go on reading a printer's log.
    pub fn read(&self, printer: Id, kind: Kind) -> Option<Mark> {
        self.marks().read.get(&(printer, kind)).cloned()
    }

    /// Give the owner a page another printer sent. Returns whether there is more, and whether anything was new.
    pub fn take(&self, printer: Id, kind: Kind, answer: &Value) -> Result<(bool, bool), Refused> {
        let page = page(answer).ok_or_else(odd)?;
        let before = self.read(printer, kind);
        let mut new = false;
        if page.changes.as_array().is_some_and(|changes| !changes.is_empty()) {
            let taken = self
                .owner(kind)
                .ok_or_else(odd)?
                .take(&printer.to_string(), page.changes)?;
            new = ["taken", "waiting"]
                .iter()
                .any(|count| taken[count].as_u64().unwrap_or(0) > 0);
        }
        if new {
            // Asked now, so an earlier database put back since the last look is noticed before its log goes on.
            self.changed(kind);
            self.head(kind)?;
        }
        let mut marks = self.marks();
        if marks.read.get(&(printer, kind)) != before.as_ref() {
            // Meanwhile it was set to start again.
            return Ok((true, new));
        }
        marks.read.insert((printer, kind), page.mark);
        marks.changed.get_or_insert_with(Instant::now);
        Ok((page.more, new))
    }

    /// Read the logs of each kind that is shared anew from the start, as in a first pairing.
    pub fn shared_since(&self, since: &BTreeMap<Kind, Id>) {
        let mut marks = self.marks();
        if marks.since == *since {
            return;
        }
        let known = std::mem::replace(&mut marks.since, since.clone());
        marks
            .read
            .retain(|(_, kind), _| since.contains_key(kind) && since.get(kind) == known.get(kind));
        drop(marks);
        self.save();
    }

    /// Forget the printers that aren't in the group any more.
    pub fn keep_only(&self, printers: &[Id]) {
        let mut marks = self.marks();
        let before = marks.read.len();
        marks.read.retain(|(printer, _), _| printers.contains(printer));
        if marks.read.len() != before {
            marks.changed.get_or_insert_with(Instant::now);
        }
    }

    /// Remember a release this printer has asked GitHub about. Returns whether it's new.
    pub fn release_asked(&self, checksum: &str) -> bool {
        let mut marks = self.marks();
        if marks.releases.iter().any(|known| known == checksum) {
            return false;
        }
        if marks.releases.len() >= MAX_RELEASES {
            marks.releases.remove(0);
        }
        marks.releases.push(checksum.to_string());
        drop(marks);
        self.save();
        true
    }

    pub fn knows_release(&self, checksum: &str) -> bool {
        self.marks().releases.iter().any(|known| known == checksum)
    }

    /// Write what was read, when it changed a while ago.
    pub fn save_later(&self) {
        let due = self.marks().changed;
        if due.is_some_and(|since| since.elapsed() >= clock::seconds(SAVE_GAP)) {
            self.save();
        }
    }

    fn save(&self) {
        let mut marks = self.marks();
        marks.changed = None;
        let text = marks.json().to_string();
        let saved = self
            .path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| files::replace(&self.path, text.as_bytes(), 0o600));
        if let Err(error) = saved {
            // Kept in memory, and tried again with the next change.
            log(&format!("Couldn't save {}: {error}", self.path.display()));
        }
    }
}

impl Marks {
    fn json(&self) -> Value {
        let read: Vec<Value> = self
            .read
            .iter()
            .map(|((printer, kind), mark)| {
                json!({"printer": printer.to_string(), "kind": kind.name(), "log": mark.log, "last": mark.last})
            })
            .collect();
        let named = |values: Vec<(Kind, Value)>| -> Map<String, Value> {
            values
                .into_iter()
                .map(|(kind, value)| (kind.name().to_string(), value))
                .collect()
        };
        let own = named(self.own.iter().map(|(kind, mark)| (*kind, mark.json())).collect());
        let since = named(
            self.since
                .iter()
                .map(|(kind, id)| (*kind, json!(id.to_string())))
                .collect(),
        );
        json!({"read": read, "own": own, "since": since, "releases": self.releases})
    }

    /// What can be read from the file. The rest is read from the printers again.
    fn parse(value: &Value) -> Marks {
        let mut marks = Marks::default();
        for read in value["read"].as_array().into_iter().flatten() {
            let printer = read["printer"].as_str().and_then(Id::parse);
            let kind = read["kind"].as_str().and_then(Kind::from_name);
            if let (Some(printer), Some(kind), Some(mark)) = (printer, kind, Mark::parse(read)) {
                marks.read.insert((printer, kind), mark);
            }
        }
        for kind in Kind::ALL {
            if let Some(mark) = Mark::parse(&value["own"][kind.name()]) {
                marks.own.insert(kind, mark);
            }
            if let Some(since) = value["since"][kind.name()].as_str().and_then(Id::parse) {
                marks.since.insert(kind, since);
            }
        }
        let releases = value["releases"].as_array().into_iter().flatten();
        marks.releases = releases
            .filter_map(Value::as_str)
            .take(MAX_RELEASES)
            .map(str::to_string)
            .collect();
        marks
    }
}

#[cfg(test)]
mod tests {
    use super::super::group::tests::folder;
    use super::*;
    use std::sync::Arc;

    /// An owner whose items are numbers, with its log as `share` keeps one: the items, and the numbering's names, each
    /// with the number it began after.
    #[derive(Clone, Default)]
    struct Kept {
        items: Vec<u64>,
        runs: Vec<(String, usize)>,
    }

    #[derive(Default)]
    struct Numbers {
        kept: Mutex<Kept>,
        started: std::sync::atomic::AtomicBool,
    }

    impl Numbers {
        fn add(&self, item: u64) {
            let mut kept = self.kept.lock().unwrap();
            if !self.started.swap(true, std::sync::atomic::Ordering::SeqCst) {
                let began = kept.items.len();
                kept.runs.push((Id::new().to_string(), began));
            }
            kept.items.push(item);
        }

        fn items(&self) -> Vec<u64> {
            let mut items = self.kept.lock().unwrap().items.clone();
            items.sort();
            items
        }

        /// The service starts again, with an earlier copy of what it kept if there is one.
        fn restart(&self, earlier: Option<Kept>) {
            if let Some(earlier) = earlier {
                *self.kept.lock().unwrap() = earlier;
            }
            self.started.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }

    impl Owner for Arc<Numbers> {
        fn changes(&self, log: Option<&str>, after: u64, limit: usize) -> Answer {
            let kept = self.kept.lock().unwrap();
            let (end, after) = (kept.items.len(), after as usize);
            let from = kept
                .runs
                .iter()
                .position(|(name, _)| Some(name.as_str()) == log)
                .map(|at| kept.runs.get(at + 1).map_or(end, |(_, began)| *began))
                .filter(|end| after <= *end)
                .map_or(0, |_| after);
            let name = kept.runs.last().map_or("", |(name, _)| name.as_str());
            if limit == 0 {
                return Ok(json!({"log": name, "changes": [], "last": end, "more": from < end, "from": from}));
            }
            // Small pages.
            let stop = end.min(from + 3);
            Ok(json!({"log": name, "changes": kept.items[from..stop], "last": stop, "more": stop < end, "from": from}))
        }

        fn take(&self, _from: &str, changes: Value) -> Answer {
            let mut taken = 0;
            for item in changes.as_array().unwrap().iter().filter_map(Value::as_u64) {
                if !self.items().contains(&item) {
                    self.add(item);
                    taken += 1;
                }
            }
            Ok(json!({"taken": taken, "waiting": 0}))
        }

        fn questions(&self) -> Answer {
            Ok(json!({"questions": []}))
        }

        fn answer(&self, _body: &Value) -> Answer {
            Ok(json!({}))
        }
    }

    struct Side {
        id: Id,
        owner: Arc<Numbers>,
        carrier: Carrier,
    }

    fn side(name: &str) -> Side {
        let owner = Arc::new(Numbers::default());
        let path = folder(&format!("carry-{name}")).join("read.json");
        Side {
            id: Id::new(),
            carrier: carrier(&path, &owner),
            owner,
        }
    }

    fn carrier(path: &std::path::Path, owner: &Arc<Numbers>) -> Carrier {
        let owners: BTreeMap<Kind, Box<dyn Owner>> =
            BTreeMap::from([(Kind::Filaments, Box::new(Arc::clone(owner)) as Box<dyn Owner>)]);
        Carrier::new(path.to_path_buf(), owners)
    }

    /// `to` reads what it hasn't of `from`. Returns the pages it took.
    fn pull(to: &Side, from: &Side) -> usize {
        const KIND: Kind = Kind::Filaments;
        to.carrier.changed(KIND);
        from.carrier.changed(KIND);
        to.carrier.head(KIND).unwrap();
        let mut pages = 0;
        while to.carrier.read(from.id, KIND) != Some(from.carrier.head(KIND).unwrap()) {
            let answer = from.carrier.give(KIND, to.carrier.read(from.id, KIND)).unwrap();
            to.carrier.take(from.id, KIND, &answer).unwrap();
            pages += 1;
            assert!(pages < 50, "it never ends");
        }
        pages
    }

    #[test]
    fn a_change_passes_between_two_printers_that_never_meet() {
        let (one, middle, other) = (side("one"), side("middle"), side("other"));
        for item in 0..8 {
            one.owner.add(item);
        }
        other.owner.add(100);
        assert_eq!(pull(&middle, &one), 3);
        assert_eq!(pull(&middle, &one), 0);
        pull(&other, &middle);
        pull(&middle, &other);
        pull(&one, &middle);
        assert_eq!(one.owner.items(), other.owner.items());
        assert_eq!(one.owner.items().len(), 9);
    }

    #[test]
    fn an_earlier_database_gets_everything_again_and_its_new_items_reach_the_others() {
        // The earlier copy grows past what it lost before anyone asks, or doesn't, and this service restarts or not.
        for (name, added, restarts) in [("grown", 20, true), ("short", 1, true), ("running", 20, false)] {
            let (one, other) = (side(name), side(&format!("ahead-{name}")));
            for item in 0..5 {
                one.owner.add(item);
            }
            let backup = one.owner.kept.lock().unwrap().clone();
            for item in 5..10 {
                one.owner.add(item);
            }
            other.owner.add(100);
            pull(&other, &one);
            pull(&one, &other);
            one.carrier.save();
            one.owner.restart(Some(backup));
            for item in 200..200 + added {
                one.owner.add(item);
            }
            let one = match restarts {
                true => Side {
                    carrier: carrier(&one.carrier.path, &one.owner),
                    ..one
                },
                false => one,
            };
            pull(&other, &one);
            pull(&one, &other);
            assert_eq!(one.owner.items(), other.owner.items(), "{name}");
            assert_eq!(one.owner.items().len(), 11 + added as usize, "{name}");
        }
    }

    #[test]
    fn an_owner_that_restarts_isnt_read_again() {
        let (one, other) = (side("again"), side("reads"));
        for item in 0..7 {
            one.owner.add(item);
        }
        assert_eq!(pull(&other, &one), 3);
        one.owner.restart(None);
        one.owner.add(7);
        // Its log has another name, and the numbers go on.
        assert_eq!(pull(&other, &one), 1);
        assert_eq!(other.owner.items().len(), 8);
    }

    #[test]
    fn a_restart_goes_on_and_a_lost_file_or_a_kind_shared_anew_starts_again() {
        let (one, other) = (side("kept"), side("source"));
        for item in 0..7 {
            other.owner.add(item);
        }
        let since = BTreeMap::from([(Kind::Filaments, Id::new())]);
        one.carrier.shared_since(&since);
        pull(&one, &other);
        one.carrier.save();
        let path = one.carrier.path.clone();
        let restarted = Side {
            carrier: carrier(&path, &one.owner),
            ..one
        };
        restarted.carrier.shared_since(&since);
        assert_eq!(pull(&restarted, &other), 0);
        restarted
            .carrier
            .shared_since(&BTreeMap::from([(Kind::Filaments, Id::new())]));
        assert_eq!(pull(&restarted, &other), 3);
        for damage in ["{", "[]", "{\"read\": [5], \"own\": {\"filaments\": 1}}"] {
            std::fs::write(&path, damage).unwrap();
            let lost = Side {
                carrier: carrier(&path, &restarted.owner),
                id: restarted.id,
                owner: Arc::clone(&restarted.owner),
            };
            assert_eq!(pull(&lost, &other), 3);
            assert_eq!(lost.owner.items(), other.owner.items());
        }
    }

    #[test]
    fn an_answer_that_isnt_a_page_is_refused() {
        let one = side("odd");
        for answer in [
            json!({"log": "x"}),
            json!({"log": 5, "last": 1, "changes": []}),
            json!(null),
        ] {
            assert!(one.carrier.take(Id::new(), Kind::Filaments, &answer).is_err());
        }
    }

    #[test]
    fn a_release_is_asked_about_once() {
        let one = side("releases");
        assert!(one.carrier.release_asked("aa"));
        assert!(!one.carrier.release_asked("aa"));
        for index in 0..40 {
            one.carrier.release_asked(&format!("{index}"));
        }
        assert_eq!(one.carrier.marks().releases.len(), MAX_RELEASES);
        assert!(one.carrier.knows_release("39") && !one.carrier.knows_release("aa"));
    }
}
