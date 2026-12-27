//! The destinations the operator set up, in a file only the printer's user reads, as an address holds the service's
//! token or password. It is outside the folders Moonraker serves, and no answer of this service has a whole address.

use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde_json::{json, Value};
use vo_common::{files, jobs};

use super::log;
use super::text::Kind;

const LIMIT: u64 = 256 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct Destination {
    pub id: u64,
    /// The same on every printer that shares it.
    pub uuid: String,
    pub name: String,
    /// Apprise's address, with its secrets.
    pub url: String,
    /// The service's name, whether it takes a photo, and the address without its secrets, as Apprise gave them.
    pub service: String,
    pub takes_photo: bool,
    pub address: String,
    pub kinds: Vec<Kind>,
    pub photo: bool,
}

impl Destination {
    fn parse(value: &Value) -> Option<Destination> {
        let shared = Destination::from_shared(value.get("id")?.as_u64()?, "", value)?;
        let uuid = value["uuid"].as_str().unwrap_or("").to_string();
        Some(Destination { uuid, ..shared })
    }

    /// A destination from what paired printers share of it. None for one with events this release doesn't know.
    pub fn from_shared(id: u64, uuid: &str, value: &Value) -> Option<Destination> {
        let text = |key: &str| value.get(key)?.as_str().map(str::to_string);
        Some(Destination {
            id,
            uuid: uuid.to_string(),
            name: text("name")?,
            url: text("url")?,
            service: text("service")?,
            takes_photo: value.get("takes_photo")?.as_bool()?,
            address: text("address")?,
            kinds: kinds(value.get("events")?)?,
            photo: value.get("photo")?.as_bool()?,
        })
    }

    /// What Valve Oil UI gets, which is everything but the address's secrets.
    pub fn shown(&self) -> Value {
        let events: Vec<&str> = self.kinds.iter().map(|kind| kind.id()).collect();
        json!({"id": self.id, "name": self.name, "service": self.service, "takes_photo": self.takes_photo,
               "address": self.address, "events": events, "photo": self.photo})
    }

    fn saved(&self) -> Value {
        let mut value = self.shared();
        value["id"] = json!(self.id);
        value["uuid"] = json!(self.uuid);
        value
    }

    /// What paired printers share of it, which is everything but this printer's own number. It holds the address's
    /// secrets.
    pub fn shared(&self) -> Value {
        let mut value = self.shown();
        value["url"] = json!(self.url);
        if let Some(value) = value.as_object_mut() {
            value.shift_remove("id");
        }
        value
    }
}

/// The kinds a list names, once each in their own order; None for one this service doesn't know.
pub fn kinds(value: &Value) -> Option<Vec<Kind>> {
    let named: Vec<Kind> = value
        .as_array()?
        .iter()
        .map(|id| id.as_str().and_then(Kind::parse))
        .collect::<Option<_>>()?;
    Some(Kind::ALL.into_iter().filter(|kind| named.contains(kind)).collect())
}

pub struct Store {
    path: PathBuf,
    destinations: Mutex<Vec<Destination>>,
}

impl Store {
    /// The saved destinations. A file that can't be read is kept beside a new one. One without a UUID, which a release
    /// before paired printers saved, gets the one `was` knows for its address or a new one.
    pub fn open(path: PathBuf, was: &dyn Fn(&str) -> Option<String>) -> Store {
        let mut destinations: Vec<Destination> = match jobs::read_json(&path, LIMIT) {
            Some(value) => value["destinations"]
                .as_array()
                .map(|all| all.iter().filter_map(Destination::parse).collect())
                .unwrap_or_default(),
            None => {
                if path.exists() {
                    log(&format!("{} can't be read and was set aside.", path.display()));
                    let _ = std::fs::rename(&path, path.with_extension("json.unreadable"));
                }
                Vec::new()
            }
        };
        let named = destinations.iter().all(|destination| !destination.uuid.is_empty());
        for at in 0..destinations.len() {
            if destinations[at].uuid.is_empty() {
                let known =
                    was(&destinations[at].url).filter(|uuid| destinations.iter().all(|other| other.uuid != *uuid));
                destinations[at].uuid = known.unwrap_or_else(crate::share::uuid);
            }
        }
        let store = Store {
            path,
            destinations: Mutex::new(destinations),
        };
        if !named {
            if let Err(error) = store.change(|_| ()) {
                log(&format!("{} couldn't be saved: {error}", store.path.display()));
            }
        }
        store
    }

    fn lock(&self) -> MutexGuard<'_, Vec<Destination>> {
        self.destinations
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn all(&self) -> Vec<Destination> {
        self.lock().clone()
    }

    pub fn get(&self, id: u64) -> Option<Destination> {
        self.lock().iter().find(|destination| destination.id == id).cloned()
    }

    pub fn is_empty(&self) -> bool {
        self.lock().is_empty()
    }

    /// Change the destinations and save them; one that couldn't be saved leaves them as they were.
    pub fn change<T>(&self, change: impl FnOnce(&mut Vec<Destination>) -> T) -> io::Result<T> {
        let mut destinations = self.lock();
        let mut next = destinations.clone();
        let answer = change(&mut next);
        let saved: Vec<Value> = next.iter().map(Destination::saved).collect();
        if let Some(folder) = self.path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        files::replace(&self.path, json!({"destinations": saved}).to_string().as_bytes(), 0o600)?;
        *destinations = next;
        Ok(answer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn destination(id: u64) -> Destination {
        Destination {
            id,
            uuid: format!("00000000-0000-4000-8000-{id:012}"),
            name: "Phone".into(),
            url: "ntfys://secret-topic".into(),
            service: "ntfy".into(),
            takes_photo: true,
            address: "ntfys://s...c".into(),
            kinds: vec![Kind::Attention, Kind::Finished],
            photo: false,
        }
    }

    #[test]
    fn destinations_come_back_from_a_file_only_the_user_reads() {
        let folder = std::env::temp_dir().join(format!("vo-notify-store-{}", std::process::id()));
        let path = folder.join("notifications.json");
        let store = Store::open(path.clone(), &|_| None);
        assert!(store.is_empty());
        store.change(|all| all.push(destination(1))).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(Store::open(path.clone(), &|_| None).all(), [destination(1)]);
        assert!(!destination(1).shown().to_string().contains("secret-topic"));

        std::fs::write(&path, "{").unwrap();
        assert!(Store::open(path.clone(), &|_| None).is_empty());
        assert!(folder.join("notifications.json.unreadable").exists());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_destination_of_an_earlier_release_gets_one_uuid_for_good() {
        let folder = std::env::temp_dir().join(format!("vo-notify-uuid-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("notifications.json");
        let earlier = |id: u64| {
            let mut saved = destination(id).saved();
            saved.as_object_mut().unwrap().shift_remove("uuid");
            saved
        };
        std::fs::write(&path, json!({"destinations": [earlier(1), earlier(2)]}).to_string()).unwrap();
        let first = Store::open(path.clone(), &|_| None).all();
        assert_ne!(first[0].uuid, first[1].uuid);
        assert_eq!(
            Store::open(path.clone(), &|_| None).all(),
            first,
            "the second update makes none"
        );
        // An earlier release, back after a rolled back install, saves the file without them.
        std::fs::write(&path, json!({"destinations": [earlier(1), earlier(2)]}).to_string()).unwrap();
        let was = |url: &str| (url == "ntfys://secret-topic").then(|| first[0].uuid.clone());
        let again = Store::open(path.clone(), &was).all();
        assert_eq!(again[0], first[0]);
        assert_ne!(again[1].uuid, first[0].uuid);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn kinds_are_known_and_named_once() {
        assert_eq!(
            kinds(&json!(["finished", "attention", "finished"])),
            Some(vec![Kind::Attention, Kind::Finished])
        );
        assert_eq!(kinds(&json!(["finished", "layer"])), None);
        assert_eq!(kinds(&json!("finished")), None);
    }
}
