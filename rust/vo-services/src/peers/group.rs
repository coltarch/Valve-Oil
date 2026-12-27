//! This printer's identity, the printers it's paired with and their keys, and what it shares, in `printers.json`.
//!
//! The list of printers is the same on every printer of the group once they have talked. Each printer's entry has a
//! count that goes up when the printer is added or removed. A removal is an entry too, and the higher count wins, a
//! removal when they are equal, so an old copy of the list can't bring a printer back ([`Group::merge`]). A printer
//! that is told of its own removal leaves the group.
//!
//! A printer keeps the keys of the printers it was paired with only to tell them, sealed, that they aren't any more. A
//! refusal without the key can come from any device, and so never unpairs.
//!
//! Each two printers have a key of their own. A printer that knows another only from the list asks one that has keys
//! with both, which makes them one and keeps it until each has it ([`Group::introduce`]). Two printers can so make a
//! key for the same pair at once. Both printers of the pair then have both, and either works.

use std::collections::BTreeMap;
use std::io;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};
use vo_common::files;

use super::seal::{derive, hex, Id, Secret};
use super::{log, Kind};

/// The most printers in a group.
pub const MAX_PRINTERS: usize = 16;
/// The most entries kept, removals included. Past it the oldest removals go.
const MAX_ENTRIES: usize = 64;
/// The most keys kept for one printer.
const MAX_KEYS: usize = 4;
/// The most offers turned down that are kept.
const MAX_DISMISSED: usize = 64;
const MAX_FILE: u64 = 1024 * 1024;
/// The longest name of a printer kept, in characters.
const MAX_NAME: usize = 60;
/// The highest count taken from another printer, far past any that is reached.
const MAX_COUNT: u64 = 1 << 50;

/// A printer's name, model, or release as another printer sent it, cut to a length a page can show.
pub fn text(value: &Value) -> String {
    let text: String = value
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_NAME)
        .collect();
    text.trim().to_string()
}

/// A printer's entry in the list as printers send it to each other.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: Id,
    pub count: u64,
    pub removed: bool,
    pub name: String,
    pub model: String,
    pub address: Option<Ipv4Addr>,
}

impl Entry {
    pub fn json(&self) -> Value {
        json!({"id": self.id.to_string(), "count": self.count, "removed": self.removed, "name": self.name,
               "model": self.model, "address": self.address.map(|address| address.to_string())})
    }

    fn parse(value: &Value) -> Option<Entry> {
        Some(Entry {
            id: Id::parse(value["id"].as_str()?)?,
            count: value["count"].as_u64().filter(|count| *count <= MAX_COUNT)?,
            removed: value["removed"].as_bool()?,
            name: text(&value["name"]),
            model: text(&value["model"]),
            address: value["address"].as_str().and_then(|address| address.parse().ok()),
        })
    }

    /// A list of entries, or None when one isn't an entry.
    pub fn list(value: &Value) -> Option<Vec<Entry>> {
        let list = value.as_array().filter(|list| list.len() <= MAX_ENTRIES + 1)?;
        list.iter().map(Entry::parse).collect()
    }
}

/// A printer that is or was in the group.
#[derive(Clone, Debug, PartialEq)]
pub struct Member {
    pub count: u64,
    pub removed: bool,
    /// The one that last worked comes first.
    pub keys: Vec<Secret>,
    pub name: String,
    pub model: String,
    pub version: String,
    /// Where its key was last checked.
    pub address: Option<Ipv4Addr>,
    /// When it last answered, in seconds since 1970.
    pub seen: Option<u64>,
}

/// A key this printer made for two others, until `to` has it.
#[derive(Clone, Debug, PartialEq)]
struct Handover {
    to: Id,
    with: Id,
    key: Secret,
}

/// A printer accepted here that hasn't used its key yet.
#[derive(Clone, Debug, PartialEq)]
pub struct Accepted {
    pub id: Id,
    pub key: Secret,
    /// The group's list with it.
    pub entries: Vec<Entry>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub me: Id,
    /// This printer's own count.
    count: u64,
    /// What the cookie for `/printer/` is signed with.
    pub cookie: Secret,
    /// The kinds shared, by [`Kind`]'s order.
    share: [bool; Kind::ALL.len()],
    /// A UUID for each kind shared now, made when its switch was turned on or the first printer was paired. The
    /// services that keep what is shared start over with another one, as in a first pairing.
    since: BTreeMap<Kind, Id>,
    members: BTreeMap<Id, Member>,
    /// The printers of a group this printer left, and their keys.
    former: BTreeMap<Id, Vec<Secret>>,
    handovers: Vec<Handover>,
    /// The printers not offered any more.
    dismissed: Vec<Id>,
    pub accepted: Option<Accepted>,
}

/// What a list from another printer changed.
#[derive(Debug, Default, PartialEq)]
pub struct Merged {
    /// This printer was taken out of the group.
    pub left: bool,
    /// Addresses the sender has for printers.
    pub addresses: Vec<(Id, Ipv4Addr)>,
}

impl Group {
    pub fn new() -> Group {
        Group {
            me: Id::new(),
            count: 1,
            cookie: Secret::new(),
            share: [true; Kind::ALL.len()],
            since: BTreeMap::new(),
            members: BTreeMap::new(),
            former: BTreeMap::new(),
            handovers: Vec::new(),
            dismissed: Vec::new(),
            accepted: None,
        }
    }

    pub fn shares(&self, kind: Kind) -> bool {
        self.share[kind as usize]
    }

    pub fn set_share(&mut self, kind: Kind, on: bool) {
        self.share[kind as usize] = on;
    }

    pub fn since(&self) -> &BTreeMap<Kind, Id> {
        &self.since
    }

    fn renew_since(&mut self) {
        let paired = self.is_paired();
        for kind in Kind::ALL {
            if paired && self.shares(kind) {
                self.since.entry(kind).or_default();
            } else {
                self.since.remove(&kind);
            }
        }
    }

    /// The printers in the group, without this one.
    pub fn printers(&self) -> impl Iterator<Item = (Id, &Member)> {
        self.members
            .iter()
            .filter(|(_, member)| !member.removed)
            .map(|(id, member)| (*id, member))
    }

    pub fn is_paired(&self) -> bool {
        self.printers().next().is_some()
    }

    pub fn printer(&self, id: Id) -> Option<&Member> {
        self.members.get(&id).filter(|member| !member.removed)
    }

    pub fn printer_mut(&mut self, id: Id) -> Option<&mut Member> {
        self.members.get_mut(&id).filter(|member| !member.removed)
    }

    pub fn is_dismissed(&self, id: Id) -> bool {
        self.dismissed.contains(&id)
    }

    pub fn dismiss(&mut self, id: Id) {
        if !self.is_dismissed(id) {
            if self.dismissed.len() >= MAX_DISMISSED {
                self.dismissed.remove(0);
            }
            self.dismissed.push(id);
        }
    }

    /// The list, this printer included, which is called `name` and is a `model`.
    pub fn entries(&self, name: &str, model: &str) -> Vec<Entry> {
        let me = Entry {
            id: self.me,
            count: self.count,
            removed: false,
            name: name.to_string(),
            model: model.to_string(),
            address: None,
        };
        let members = self.members.iter().map(|(id, member)| Entry {
            id: *id,
            count: member.count,
            removed: member.removed,
            name: member.name.clone(),
            model: member.model.clone(),
            address: member.address,
        });
        std::iter::once(me).chain(members).collect()
    }

    /// The same text on every printer with the same list.
    pub fn digest(&self) -> String {
        let mut entries: Vec<(Id, u64, bool)> = self
            .members
            .iter()
            .map(|(id, member)| (*id, member.count, member.removed))
            .collect();
        entries.push((self.me, self.count, false));
        entries.sort();
        let bytes: Vec<u8> = entries
            .iter()
            .flat_map(|(id, count, removed)| {
                let mut entry = id.0.to_vec();
                entry.extend_from_slice(&count.to_be_bytes());
                entry.push(u8::from(*removed));
                entry
            })
            .collect();
        hex(&derive(&bytes, b"", &[b"valve-oil peers list"])[..8])
    }

    /// Take what is newer in a list from a printer of the group.
    pub fn merge(&mut self, entries: &[Entry]) -> Merged {
        let mut merged = Merged::default();
        if let Some(entry) = entries.iter().find(|entry| entry.id == self.me) {
            if entry.removed && entry.count >= self.count {
                self.leave(entry.count);
                merged.left = true;
                return merged;
            }
            self.count = self.count.max(entry.count);
        }
        let me = self.me;
        for entry in entries.iter().filter(|entry| entry.id != me) {
            let known = self.members.get(&entry.id).map(|member| (member.count, member.removed));
            if known.is_none_or(|known| (entry.count, entry.removed) > known) {
                self.put(entry);
            }
            if let (false, Some(address), true) = (entry.removed, entry.address, self.printer(entry.id).is_some()) {
                merged.addresses.push((entry.id, address));
            }
        }
        self.trim();
        merged
    }

    fn put(&mut self, entry: &Entry) {
        let former = self.former.remove(&entry.id).unwrap_or_default();
        let member = self.members.entry(entry.id).or_insert_with(|| Member {
            count: 0,
            removed: false,
            keys: former,
            name: String::new(),
            model: String::new(),
            version: String::new(),
            address: None,
            seen: None,
        });
        member.count = entry.count;
        member.removed = entry.removed;
        if !entry.name.is_empty() {
            member.name = entry.name.clone();
        }
        if !entry.model.is_empty() {
            member.model = entry.model.clone();
        }
        if entry.removed {
            self.handovers
                .retain(|handover| handover.to != entry.id && handover.with != entry.id);
        } else {
            self.dismissed.retain(|id| *id != entry.id);
        }
    }

    fn trim(&mut self) {
        while self.members.len() > MAX_ENTRIES {
            let oldest = self
                .members
                .iter()
                .filter(|(_, member)| member.removed)
                .min_by_key(|(_, member)| member.count)
                .map(|(id, _)| *id);
            match oldest {
                Some(id) => self.members.remove(&id),
                None => return,
            };
        }
    }

    /// The list of two groups that become one, for the two printers `pair` in them. Whoever is in either is in it, also
    /// a printer the other group had removed, as the operator was asked about all of them.
    pub fn joined(ours: &[Entry], theirs: &[Entry], pair: [Id; 2]) -> Vec<Entry> {
        let mut all: BTreeMap<Id, Entry> = BTreeMap::new();
        for entry in ours.iter().chain(theirs) {
            let Some(known) = all.get_mut(&entry.id) else {
                all.insert(entry.id, entry.clone());
                continue;
            };
            let both = known.count.max(entry.count);
            let mut joined = if known.removed || known.address.is_none() && !entry.removed {
                entry.clone()
            } else {
                known.clone()
            };
            // Past the count a removal had, so no copy of that removal counts any more.
            joined.count = both + u64::from(known.removed != entry.removed);
            *known = joined;
        }
        for id in pair {
            if let Some(entry) = all.get_mut(&id) {
                entry.removed = false;
            }
        }
        all.into_values().collect()
    }

    /// Whether a list has more printers than a group holds.
    pub fn too_many(entries: &[Entry]) -> bool {
        entries.iter().filter(|entry| !entry.removed).count() > MAX_PRINTERS
    }

    /// Take a printer out of the group. It isn't offered again.
    pub fn remove(&mut self, id: Id) {
        let Some(member) = self.printer(id) else {
            return;
        };
        let entry = Entry {
            id,
            count: member.count + 1,
            removed: true,
            name: String::new(),
            model: String::new(),
            address: None,
        };
        self.put(&entry);
        self.dismiss(id);
    }

    /// Leave the group, removed with `count` or by this printer's own operator.
    pub fn leave(&mut self, count: u64) {
        // Kept past the removal's, so this printer can be paired again.
        self.count = self.count.max(count) + 1;
        for (id, member) in std::mem::take(&mut self.members) {
            if !member.removed {
                self.dismiss(id);
                if !member.keys.is_empty() {
                    self.former.insert(id, member.keys);
                }
            }
        }
        while self.former.len() > MAX_ENTRIES {
            self.former.pop_first();
        }
        self.handovers.clear();
        self.accepted = None;
    }

    /// The keys a printer's sealed request may have.
    pub fn keys(&self, id: Id) -> Vec<Secret> {
        let known = self.members.get(&id).map(|member| &member.keys);
        known.or_else(|| self.former.get(&id)).cloned().unwrap_or_default()
    }

    /// What a printer that isn't in the group with this one is told: whose removal, and its count.
    pub fn removal(&self, id: Id) -> Option<Entry> {
        let (gone, count) = match self.members.get(&id) {
            Some(member) if member.removed => (id, member.count),
            Some(_) => return None,
            // This printer left.
            None if self.former.contains_key(&id) => (self.me, self.count - 1),
            None => return None,
        };
        Some(Entry {
            id: gone,
            count,
            removed: true,
            name: String::new(),
            model: String::new(),
            address: None,
        })
    }

    /// The printer's keys now, after pairing with it.
    pub fn pair(&mut self, id: Id, key: Secret) {
        if let Some(member) = self.printer_mut(id) {
            member.keys = vec![key];
        }
    }

    /// Keep a key another printer made for this one and `id`.
    pub fn learn(&mut self, id: Id, key: Secret) -> bool {
        let Some(member) = self.printer_mut(id) else {
            return false;
        };
        if member.keys.contains(&key) {
            return false;
        }
        if member.keys.len() >= MAX_KEYS {
            // Never the one that last worked.
            member.keys.remove(1);
        }
        member.keys.push(key);
        true
    }

    /// Put the key that worked first. Returns whether it wasn't.
    pub fn prefer(&mut self, id: Id, key: &Secret) -> bool {
        let Some(member) = self.printer_mut(id) else {
            return false;
        };
        match member.keys.iter().position(|known| known == key) {
            None | Some(0) => false,
            Some(at) => {
                member.keys[..=at].rotate_right(1);
                true
            }
        }
    }

    /// The printers this one has no key with yet.
    pub fn lacking(&self) -> Vec<Id> {
        self.printers()
            .filter(|(_, member)| member.keys.is_empty())
            .map(|(id, _)| id)
            .collect()
    }

    /// The keys `asker` gets with the printers it lacks, for those this printer has a key with, and keep each for the
    /// other printer.
    pub fn introduce(&mut self, asker: Id, lacking: &[Id]) -> Vec<(Id, Secret)> {
        let mut keys = Vec::new();
        if self.printer(asker).is_none() {
            return keys;
        }
        for id in lacking.iter().take(MAX_PRINTERS) {
            if *id == asker || self.printer(*id).is_none_or(|member| member.keys.is_empty()) {
                continue;
            }
            // Made before, when either asked and the answer was lost.
            let made = self
                .handovers
                .iter()
                .find(|made| [made.to, made.with] == [*id, asker] || [made.to, made.with] == [asker, *id]);
            let key = match made {
                Some(made) => made.key.clone(),
                None => {
                    let key = Secret::new();
                    self.handovers.push(Handover {
                        to: *id,
                        with: asker,
                        key: key.clone(),
                    });
                    key
                }
            };
            keys.push((*id, key));
        }
        keys
    }

    /// The keys kept for `id`.
    pub fn handovers(&self, id: Id) -> Vec<(Id, Secret)> {
        self.handovers
            .iter()
            .filter(|handover| handover.to == id)
            .map(|handover| (handover.with, handover.key.clone()))
            .collect()
    }

    /// `id` has these keys now.
    pub fn handed(&mut self, id: Id, keys: &[(Id, Secret)]) {
        self.handovers
            .retain(|made| made.to != id || !keys.iter().any(|(with, key)| *with == made.with && *key == made.key));
    }

    fn json(&self) -> Value {
        let keys = |keys: &[Secret]| -> Vec<String> { keys.iter().map(Secret::text).collect() };
        let share: Map<String, Value> = Kind::ALL
            .iter()
            .map(|kind| (kind.name().to_string(), json!(self.shares(*kind))))
            .collect();
        let since: Map<String, Value> = self
            .since
            .iter()
            .map(|(kind, id)| (kind.name().to_string(), json!(id.to_string())))
            .collect();
        let members: Vec<Value> = self
            .members
            .iter()
            .map(|(id, member)| {
                json!({"id": id.to_string(), "count": member.count, "removed": member.removed,
                       "keys": keys(&member.keys), "name": member.name, "model": member.model,
                       "version": member.version, "address": member.address.map(|address| address.to_string()),
                       "seen": member.seen})
            })
            .collect();
        let former: Vec<Value> = self
            .former
            .iter()
            .map(|(id, known)| json!({"id": id.to_string(), "keys": keys(known)}))
            .collect();
        let handovers: Vec<Value> = self
            .handovers
            .iter()
            .map(|made| json!({"to": made.to.to_string(), "with": made.with.to_string(), "key": made.key.text()}))
            .collect();
        let accepted = self.accepted.as_ref().map(|accepted| {
            let entries: Vec<Value> = accepted.entries.iter().map(Entry::json).collect();
            json!({"id": accepted.id.to_string(), "key": accepted.key.text(), "printers": entries})
        });
        json!({"id": self.me.to_string(), "count": self.count, "cookie": self.cookie.text(), "share": share, "since": since,
               "printers": members, "former": former, "handovers": handovers, "accepted": accepted,
               "dismissed": self.dismissed.iter().map(Id::to_string).collect::<Vec<_>>()})
    }

    fn parse(value: &Value) -> Option<Group> {
        let id = |value: &Value| Id::parse(value.as_str()?);
        let key = |value: &Value| Secret::parse(value.as_str()?);
        let keys = |value: &Value| value.as_array()?.iter().map(key).collect::<Option<Vec<_>>>();
        let mut group = Group {
            me: id(&value["id"])?,
            count: value["count"].as_u64()?,
            cookie: key(&value["cookie"])?,
            ..Group::new()
        };
        for kind in Kind::ALL {
            // A switch this file doesn't have is one a later release added, which starts on.
            group.set_share(kind, value["share"][kind.name()].as_bool().unwrap_or(true));
            if let Some(since) = id(&value["since"][kind.name()]) {
                group.since.insert(kind, since);
            }
        }
        for printer in value["printers"].as_array()? {
            let entry = Entry::parse(printer)?;
            let member = Member {
                count: entry.count,
                removed: entry.removed,
                keys: keys(&printer["keys"])?,
                name: entry.name,
                model: entry.model,
                version: text(&printer["version"]),
                address: entry.address,
                seen: printer["seen"].as_u64(),
            };
            group.members.insert(entry.id, member);
        }
        for printer in value["former"].as_array()? {
            group.former.insert(id(&printer["id"])?, keys(&printer["keys"])?);
        }
        for made in value["handovers"].as_array()? {
            group.handovers.push(Handover {
                to: id(&made["to"])?,
                with: id(&made["with"])?,
                key: key(&made["key"])?,
            });
        }
        group.accepted = match &value["accepted"] {
            Value::Null => None,
            accepted => Some(Accepted {
                id: id(&accepted["id"])?,
                key: key(&accepted["key"])?,
                entries: Entry::list(&accepted["printers"])?,
            }),
        };
        group.dismissed = value["dismissed"].as_array()?.iter().map(id).collect::<Option<_>>()?;
        Some(group)
    }
}

/// The group and its file.
pub struct Book {
    path: PathBuf,
    /// The group without keys, for the services that keep what is shared.
    public: PathBuf,
    group: Result<Group, String>,
    name: String,
    published: Option<Value>,
}

impl Book {
    pub fn open(path: PathBuf, public: PathBuf) -> Book {
        let mut book = Book {
            path,
            public,
            group: Err(String::new()),
            name: String::new(),
            published: None,
        };
        book.load();
        book
    }

    fn load(&mut self) {
        self.group = read(&self.path).and_then(|group| match group {
            Some(group) => Ok(group),
            None => {
                let group = Group::new();
                save(&self.path, &group)?;
                Ok(group)
            }
        });
        match &self.group {
            // Also for a kind that a later release added.
            Ok(_) => {
                if let Err(message) = self.change(|_| ()) {
                    log(&format!("Paired printers: {message}"));
                }
            }
            Err(message) => log(&format!("Paired printers: {message}")),
        }
        self.publish();
    }

    /// The group, or why its file can't be used. The file is tried again each time.
    pub fn group(&mut self) -> Result<&Group, String> {
        if self.group.is_err() {
            self.load();
        }
        self.group.as_ref().map_err(String::clone)
    }

    /// The group as it was last read or saved.
    pub fn known(&self) -> Option<&Group> {
        self.group.as_ref().ok()
    }

    /// Change the group and save it. A change that can't be saved isn't made.
    pub fn change<T>(&mut self, change: impl FnOnce(&mut Group) -> T) -> Result<T, String> {
        let mut group = self.group()?.clone();
        let made = change(&mut group);
        group.renew_since();
        if self.group.as_ref() != Ok(&group) {
            save(&self.path, &group)?;
            self.group = Ok(group);
            self.publish();
        }
        Ok(made)
    }

    /// What this printer is called, for the services that keep what is shared.
    pub fn called(&mut self, name: &str) {
        if self.name != name {
            self.name = name.to_string();
            self.publish();
        }
    }

    fn publish(&mut self) {
        let Ok(group) = &self.group else { return };
        let printers: Vec<Value> = group
            .printers()
            .map(|(id, member)| json!({"id": id.to_string(), "name": member.name}))
            .collect();
        let since: Map<String, Value> = group
            .since
            .iter()
            .map(|(kind, id)| (kind.name().to_string(), json!(id.to_string())))
            .collect();
        let public = json!({"id": group.me.to_string(), "name": self.name, "printers": printers, "since": since});
        if self.published.as_ref() == Some(&public) {
            return;
        }
        match files::replace(&self.public, public.to_string().as_bytes(), 0o600) {
            Ok(()) => self.published = Some(public),
            Err(error) => log(&format!("Couldn't save {}: {error}", self.public.display())),
        }
    }
}

fn save(path: &Path, group: &Group) -> Result<(), String> {
    let text = format!("{}\n", group.json());
    path.parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| files::replace(path, text.as_bytes(), 0o600))
        .map_err(|error| format!("The list of paired printers couldn't be saved: {error}"))
}

/// The group in the file, or None without one. A file that isn't one, as damaged storage leaves it, is kept beside it
/// and the printer starts again unpaired, since nothing can be read from it.
fn read(path: &Path) -> Result<Option<Group>, String> {
    let unreadable = |error: io::Error| format!("The list of paired printers couldn't be read: {error}");
    let bytes = match std::fs::metadata(path) {
        Ok(found) if found.len() > MAX_FILE => Vec::new(),
        Ok(_) => std::fs::read(path).map_err(unreadable)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(unreadable(error)),
    };
    if let Some(group) = serde_json::from_slice(&bytes).ok().as_ref().and_then(Group::parse) {
        return Ok(Some(group));
    }
    let aside = path.with_extension("json.damaged");
    std::fs::rename(path, &aside).map_err(unreadable)?;
    log(&format!(
        "{} was damaged and is kept as {}. This printer isn't paired any more.",
        path.display(),
        aside.display()
    ));
    Ok(None)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    pub fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vo-peers-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn book(dir: &Path) -> Book {
        Book::open(dir.join("printers.json"), dir.join("group.json"))
    }

    fn list(group: &Group) -> Vec<Entry> {
        group.entries("", "")
    }

    /// Pair two groups as the pairing does.
    fn pair(one: &mut Group, other: &mut Group) {
        let key = Secret::new();
        let joined = Group::joined(&list(one), &list(other), [one.me, other.me]);
        assert!(!one.merge(&joined).left && !other.merge(&joined).left);
        one.pair(other.me, key.clone());
        other.pair(one.me, key);
    }

    /// Two printers' lists meet, with the keys each lacks.
    fn meet(one: &mut Group, other: &mut Group) {
        assert!(one.keys(other.me).iter().any(|key| other.keys(one.me).contains(key)));
        if other.merge(&list(one)).left || one.merge(&list(other)).left {
            return;
        }
        get_keys(one, other);
        get_keys(other, one);
    }

    fn get_keys(asker: &mut Group, asked: &mut Group) {
        let mut keys = asked.introduce(asker.me, &asker.lacking());
        keys.extend(asked.handovers(asker.me));
        for (with, key) in &keys {
            asker.learn(*with, key.clone());
        }
        asked.handed(asker.me, &keys);
    }

    fn names(group: &Group) -> Vec<Id> {
        let mut ids: Vec<Id> = group.printers().map(|(id, _)| id).chain([group.me]).collect();
        ids.sort();
        ids
    }

    fn all(groups: &[&Group]) -> Vec<Id> {
        let mut ids: Vec<Id> = groups.iter().map(|group| group.me).collect();
        ids.sort();
        ids
    }

    #[test]
    fn a_third_printer_reaches_one_that_was_off() {
        let (mut max, mut plus, mut smart) = (Group::new(), Group::new(), Group::new());
        pair(&mut max, &mut plus);
        pair(&mut smart, &mut max);
        let everyone = all(&[&max, &plus, &smart]);
        assert_eq!(names(&smart), everyone);
        // The Plus 5 is off. The Max 4 makes the key for it and the Smart 5.
        meet(&mut smart, &mut max);
        assert!(smart.lacking().is_empty());
        assert!(plus.printer(smart.me).is_none());
        meet(&mut plus, &mut max);
        assert_eq!(names(&plus), everyone);
        meet(&mut plus, &mut smart);
        assert_eq!(max.digest(), plus.digest());
        assert_eq!(max.digest(), smart.digest());
    }

    #[test]
    fn two_printers_of_a_group_pair_with_new_ones_at_the_same_time() {
        let (mut a, mut b, mut c, mut d) = (Group::new(), Group::new(), Group::new(), Group::new());
        pair(&mut a, &mut b);
        // Neither of the new two has met the other, nor the other printer of the pair.
        pair(&mut a, &mut c);
        pair(&mut b, &mut d);
        meet(&mut a, &mut b);
        meet(&mut a, &mut c);
        meet(&mut b, &mut d);
        // C and D each got a key for the other from a printer of their own, so they have two.
        meet(&mut a, &mut b);
        meet(&mut a, &mut c);
        meet(&mut b, &mut d);
        let everyone = all(&[&a, &b, &c, &d]);
        for group in [&a, &b, &c, &d] {
            assert_eq!(names(group), everyone);
        }
        // A and B hand on the keys they made, and then C and D reach each other.
        meet(&mut a, &mut d);
        meet(&mut b, &mut c);
        meet(&mut c, &mut d);
    }

    #[test]
    fn a_removal_wins_over_an_old_copy() {
        let (mut a, mut b, mut c) = (Group::new(), Group::new(), Group::new());
        pair(&mut a, &mut b);
        pair(&mut a, &mut c);
        meet(&mut a, &mut b);
        let old = a.clone();
        a.remove(b.me);
        assert!(a.printer(b.me).is_none());
        meet(&mut a, &mut c);
        // The copy from before the removal, put back on the printer that made it, takes the removal again.
        let mut restored = old;
        meet(&mut restored, &mut c);
        assert!(restored.printer(b.me).is_none());
        // The removed printer is told so, sealed, and leaves. It can still tell the others that it left.
        let told = a.removal(b.me).unwrap();
        assert!(b.merge(&[told]).left);
        assert!(!b.is_paired());
        let left = b.removal(c.me).unwrap();
        assert_eq!((left.id, left.removed), (b.me, true));
        assert!(!c.merge(&[left]).left);
        assert!(b.removal(Id::new()).is_none());
    }

    #[test]
    fn a_removed_printer_can_be_paired_again() {
        let (mut a, mut b, mut c) = (Group::new(), Group::new(), Group::new());
        pair(&mut a, &mut b);
        pair(&mut a, &mut c);
        meet(&mut a, &mut b);
        a.remove(b.me);
        meet(&mut a, &mut c);
        let told = a.removal(b.me).unwrap();
        b.merge(&[told]);
        pair(&mut b, &mut a);
        // Also where the removal is all that was heard.
        meet(&mut a, &mut c);
        assert_eq!(names(&c), all(&[&a, &b, &c]));
        assert!(!c.merge(&list(&b)).left);
        // A printer that leaves by itself, with one that hears of it only later.
        let own = b.clone();
        b.leave(0);
        assert!(b.removal(a.me).is_some_and(|gone| gone.count >= own.count));
        pair(&mut c, &mut b);
        meet(&mut c, &mut a);
        assert_eq!(names(&a), all(&[&a, &b, &c]));
    }

    #[test]
    fn a_printer_one_group_removed_comes_with_the_other_group() {
        let (mut a, mut b, mut c, mut d) = (Group::new(), Group::new(), Group::new(), Group::new());
        pair(&mut a, &mut c);
        a.remove(c.me);
        c.merge(&[a.removal(c.me).unwrap()]);
        pair(&mut b, &mut c);
        pair(&mut a, &mut d);
        pair(&mut a, &mut b);
        meet(&mut a, &mut d);
        assert_eq!(names(&d), all(&[&a, &b, &c, &d]));
        assert_eq!(names(&b), all(&[&a, &b, &c, &d]));
    }

    #[test]
    fn a_group_holds_sixteen() {
        let mut one = Group::new();
        for _ in 1..MAX_PRINTERS {
            let mut other = Group::new();
            assert!(!Group::too_many(&Group::joined(
                &list(&one),
                &list(&other),
                [one.me, other.me]
            )));
            pair(&mut one, &mut other);
        }
        let other = Group::new();
        assert!(Group::too_many(&Group::joined(
            &list(&one),
            &list(&other),
            [one.me, other.me]
        )));
        // Removals are forgotten only past far more than that, the oldest first.
        for _ in 0..80 {
            let mut other = Group::new();
            pair(&mut one, &mut other);
            one.remove(other.me);
        }
        assert_eq!(one.printers().count(), MAX_PRINTERS - 1);
        assert_eq!(one.members.len(), MAX_ENTRIES);
    }

    #[test]
    fn the_file_is_private_and_read_back() {
        let dir = folder("file");
        let mut first = book(&dir);
        let other = Id::new();
        first
            .change(|group| {
                let mut second = Group::new();
                second.me = other;
                pair(group, &mut second);
                group.set_share(Kind::Presets, false);
                group.dismiss(Id::new());
                let third = Group::new();
                pair(group, &mut third.clone());
                group.introduce(third.me, &[other]);
                group.accepted = Some(Accepted {
                    id: Id::new(),
                    key: Secret::new(),
                    entries: list(&second),
                });
                let member = group.printer_mut(other).unwrap();
                member.address = Some(Ipv4Addr::new(192, 168, 1, 20));
                member.name = "Plus 5".into();
                member.seen = Some(1_766_822_400);
            })
            .unwrap();
        let path = dir.join("printers.json");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(book(&dir).group().unwrap(), first.group().unwrap());
        // The copy for the other services has no key.
        let public = std::fs::read_to_string(dir.join("group.json")).unwrap();
        assert!(public.contains(&other.to_string()) && public.contains("Plus 5"));
        let key = first.group().unwrap().keys(other)[0].text();
        assert!(!public.contains(&key) && std::fs::read_to_string(&path).unwrap().contains(&key));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_damaged_file_is_kept_aside_and_one_that_cant_be_saved_changes_nothing() {
        let dir = folder("damaged");
        let me = book(&dir).group().unwrap().me;
        for damage in ["", "{", "{\"id\": 5}", "[]"] {
            std::fs::write(dir.join("printers.json"), damage).unwrap();
            let mut opened = book(&dir);
            assert_ne!(opened.group().unwrap().me, me);
            assert_eq!(
                std::fs::read_to_string(dir.join("printers.json.damaged")).unwrap(),
                damage
            );
        }
        let mut opened = book(&dir);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        let refused = opened.change(|group| group.set_share(Kind::Spools, false));
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(refused.unwrap_err().contains("couldn't be saved"));
        assert!(opened.group().unwrap().shares(Kind::Spools));
        opened.change(|group| group.set_share(Kind::Spools, false)).unwrap();
        assert!(!opened.group().unwrap().shares(Kind::Spools));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_key_that_works_comes_first_and_stays() {
        let (mut a, mut b) = (Group::new(), Group::new());
        pair(&mut a, &mut b);
        let made: Vec<Secret> = (0..6).map(|_| Secret::new()).collect();
        assert!(a.learn(b.me, made[0].clone()));
        assert!(!a.learn(b.me, made[0].clone()));
        assert!(a.prefer(b.me, &made[0]));
        assert!(!a.prefer(b.me, &made[0]));
        for key in &made[1..] {
            a.learn(b.me, key.clone());
        }
        assert_eq!(a.keys(b.me).len(), MAX_KEYS);
        assert_eq!(a.keys(b.me)[0], made[0]);
        assert_eq!(a.keys(b.me)[MAX_KEYS - 1], made[5]);
    }
}
