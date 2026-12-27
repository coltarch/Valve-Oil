//! Spools shared with paired printers (`shared.sql`).
//!
//! **Use.** Each printer counts what it used itself, and that count only goes up. A printer keeps the others' counts by
//! spool and printer, and a higher one replaces a lower one, so nothing is lost or counted twice whatever arrives when.
//! After an earlier `spools.db` is put back, this printer's own count comes back from the others the same way.
//!
//! **Weights.** What was used is the sum of all counts less `base`, and what's left is the starting weight less that.
//! Setting what's left can't lower a count, so it sets `base` to what makes the counts known then come to that weight.
//! The starting weight and `base` travel together as one change, and the last change wins everywhere. As every printer
//! ends with the same counts and the same change, what's left comes out the same on all. Use that another printer had
//! counted, and this one hadn't heard of when the weight was set, comes off it once it arrives, since no clock can say
//! which came first.
//!
//! **Joining.** Two spools with one tag are one spool, unless the tag was given to the second on purpose, which its
//! turn tells. The spool then has both UUIDs, and goes by the lower one. Its use is what both used, and its starting
//! weight is set so that what's left is that of the spool used last. A deleted spool takes every UUID it had along and
//! never comes back.
//!
//! **The log.** A shared spool has one place in it, which moves to the end with each change, so another printer reads
//! what comes after the last place it has. A charge moves it too, without counting as a change of the weight.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};

use super::store::{drop_spool, exists, filament_row, spool, Events, Failed, Filament, DROP_ELSEWHERE, DROP_UNUSED_FILAMENT};

pub const SCHEMA: &str = include_str!("shared.sql");

/// A UUID's 16 bytes, which order as its text does.
pub type Id = [u8; 16];

/// The most spools looked at for one page while the spools from before are numbered.
const NUMBERED_AT_ONCE: i64 = 5000;
/// The highest weight, count, or time taken from another printer.
const MAX_NUMBER: i64 = 1 << 50;
/// The most UUIDs, printers, or tags taken for one spool.
const MAX_ENTRIES: usize = 256;

pub const ME: &str = "SELECT me FROM sharing";
pub const NEXT: &str = "SELECT spool FROM shared WHERE seq > ?1 ORDER BY seq LIMIT ?2";
pub const LOG: &str = "UPDATE shared SET seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM shared) WHERE spool = ?1";
pub const SHARED: &str = "SELECT ord, by, own, last, base, tags, gone FROM shared WHERE spool = ?1";
pub const PARTS: &str = "SELECT p.uuid, p.k, p.origin, COALESCE(p.number, p.spool), r.uuid FROM part p \
     CROSS JOIN printer r ON r.id = p.origin WHERE p.spool = ?1 ORDER BY p.uuid";
pub const COUNTS: &str = "SELECT k, printer, used, last FROM counted WHERE spool = ?1";
pub const PART: &str = "SELECT spool FROM part WHERE uuid = ?1";
pub const CLAIM: &str =
    "SELECT t.spool, COALESCE(n.turn, 1) FROM tag t LEFT JOIN turn n ON n.tag = t.uid WHERE t.uid = ?1";
pub const NUMBERED_THERE: &str = "SELECT spool FROM part WHERE number = ?1 AND spool > 0 LIMIT 50";
pub const STARTED_ON: &str = "SELECT r.uuid, r.name, COALESCE(p.number, p.spool), p.origin = (SELECT me FROM sharing) \
     FROM part p CROSS JOIN printer r ON r.id = p.origin WHERE p.spool = ?1 ORDER BY p.uuid";
pub const NEXT_TAGS: &str = "SELECT uid, spool FROM tag WHERE uid > ?1 ORDER BY uid LIMIT ?2";
pub const NEXT_SPOOLS: &str = "SELECT s.id FROM spool s LEFT JOIN shared r ON r.spool = s.id \
     WHERE s.id > ?1 AND s.id <= ?2 AND r.spool IS NULL ORDER BY s.id LIMIT ?3";

/// What sharing needs of the filament library.
pub trait Filaments {
    /// What a filament of this printer's library is known as on every printer, `shipped:<ID>` or its UUID.
    fn shared_id(&self, library: &str) -> Option<String>;
    /// This printer's ID for a filament by what every printer knows it as.
    fn library_id(&self, shared: &str) -> Option<String>;
}

/// This printer and the names of the printers it is paired with.
pub struct Group {
    pub me: Id,
    pub names: Vec<(Id, String)>,
}

/// A spool as one printer gives it to another.
#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    pub id: Id,
    pub order: i64,
    pub by: Id,
    pub deleted: bool,
    pub value: Value,
}

pub fn id_text(id: &Id) -> String {
    let hex: String = id.iter().map(|byte| format!("{byte:02x}")).collect();
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}

pub fn id_of(text: &str) -> Option<Id> {
    let hex = super::hex(&text.replace('-', ""))?;
    hex.try_into().ok().filter(|_| text.len() == 36)
}

fn new_id(connection: &Connection) -> Result<Id, Failed> {
    let mut id: Id = connection.query_row("SELECT randomblob(16)", [], |row| row.get(0))?;
    id[6] = id[6] & 0x0F | 0x40;
    id[8] = id[8] & 0x3F | 0x80;
    Ok(id)
}

/// This printer's row, None until spools are shared.
fn me(connection: &Connection) -> Result<Option<i64>, Failed> {
    Ok(connection.prepare_cached(ME)?.query_row([], |row| row.get(0)).optional()?)
}

fn printer(transaction: &Transaction, id: &Id) -> Result<i64, Failed> {
    let known = transaction
        .prepare_cached("SELECT id FROM printer WHERE uuid = ?1")?
        .query_row([id], |row| row.get(0))
        .optional()?;
    if let Some(row) = known {
        return Ok(row);
    }
    transaction.execute("INSERT INTO printer (uuid) VALUES (?1)", [id])?;
    Ok(transaction.last_insert_rowid())
}

fn printer_id(connection: &Connection, row: i64) -> Result<Id, Failed> {
    Ok(connection
        .prepare_cached("SELECT uuid FROM printer WHERE id = ?1")?
        .query_row([row], |row| row.get(0))?)
}

/// Share the spools from now on, as this printer.
pub fn begin(transaction: &Transaction, group: &Group) -> Result<(), Failed> {
    let now = printer(transaction, &group.me)?;
    for (id, name) in &group.names {
        transaction.execute(
            "INSERT INTO printer (uuid, name) VALUES (?1, ?2) ON CONFLICT (uuid) DO UPDATE SET name = excluded.name \
             WHERE name IS NOT excluded.name",
            params![id, name],
        )?;
    }
    match me(transaction)? {
        None => {
            transaction.execute(
                "INSERT INTO sharing (me, log, ord, stage, tag, spool) VALUES (?1, ?2, 0, 0, x'', 0)",
                params![now, new_id(transaction)?],
            )?;
        }
        Some(before) if before != now => {
            // The printer lost its identity and got another. What it counted under the last one stays counted, as the
            // others know it by that one, and it starts from nothing under this one.
            transaction.execute(
                "INSERT INTO counted (spool, k, printer, used, last) \
                 SELECT spool, 0, ?1, own, last FROM shared WHERE own > 0 \
                 ON CONFLICT DO UPDATE SET used = MAX(used, excluded.used), last = MAX(last, excluded.last)",
                [before],
            )?;
            transaction.execute(
                "UPDATE shared SET own = COALESCE((SELECT used FROM counted c \
                 WHERE c.spool = shared.spool AND c.k = 0 AND c.printer = ?1), 0)",
                [now],
            )?;
            transaction.execute("UPDATE part SET origin = ?2 WHERE origin = ?1", [before, now])?;
            transaction.execute("UPDATE sharing SET me = ?1", [now])?;
        }
        Some(_) => {}
    }
    Ok(())
}

/// The log's UUID and its last place.
pub fn log_end(connection: &Connection) -> Result<(Id, i64), Failed> {
    Ok(connection.query_row(
        "SELECT log, (SELECT COALESCE(MAX(seq), 0) FROM shared) FROM sharing",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?)
}

/// Move a spool to the end of the log.
fn log(transaction: &Transaction, id: i64) -> Result<(), Failed> {
    transaction.prepare_cached(LOG)?.execute([id])?;
    Ok(())
}

/// The order of a new change, one past the highest seen.
fn next_order(transaction: &Transaction) -> Result<i64, Failed> {
    Ok(transaction
        .prepare_cached("UPDATE sharing SET ord = ord + 1 RETURNING ord")?
        .query_row([], |row| row.get(0))?)
}

#[derive(Clone)]
struct Part {
    id: Id,
    k: i64,
    /// The printer it was started on and its number there.
    origin: (i64, i64),
    origin_id: Id,
}

#[derive(Clone)]
struct Count {
    k: i64,
    printer: i64,
    used: i64,
    last: i64,
}

/// A shared spool's row with its UUIDs and every printer's count.
struct Shared {
    order: i64,
    by: i64,
    own: i64,
    last: i64,
    base: i64,
    tags: Vec<Vec<u8>>,
    gone: Option<i64>,
    parts: Vec<Part>,
    counts: Vec<Count>,
}

impl Shared {
    fn load(connection: &Connection, id: i64) -> Result<Option<Shared>, Failed> {
        let Some(me) = me(connection)? else {
            return Ok(None);
        };
        let row = connection
            .prepare_cached(SHARED)?
            .query_row([id], |row| {
                Ok(Shared {
                    order: row.get(0)?,
                    by: row.get(1)?,
                    own: row.get(2)?,
                    last: row.get(3)?,
                    base: row.get(4)?,
                    tags: tags_of(&row.get::<_, Option<Vec<u8>>>(5)?.unwrap_or_default()),
                    gone: row.get(6)?,
                    parts: Vec::new(),
                    counts: Vec::new(),
                })
            })
            .optional()?;
        let Some(mut shared) = row else {
            return Ok(None);
        };
        shared.parts = connection
            .prepare_cached(PARTS)?
            .query_map([id], |row| {
                Ok(Part {
                    id: row.get(0)?,
                    k: row.get(1)?,
                    origin: (row.get(2)?, row.get(3)?),
                    origin_id: row.get(4)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        shared.counts = connection
            .prepare_cached(COUNTS)?
            .query_map([id], |row| {
                Ok(Count {
                    k: row.get(0)?,
                    printer: row.get(1)?,
                    used: row.get(2)?,
                    last: row.get(3)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        if shared.own > 0 {
            shared.counts.push(Count {
                k: 0,
                printer: me,
                used: shared.own,
                last: shared.last,
            });
        }
        Ok(Some(shared))
    }

    /// What all printers counted for the UUIDs `among` takes. Two UUIDs for one number of one printer are the same
    /// spool, shared again after a library from before the sharing was put back, so of those the higher count stands.
    fn total(&self, among: impl Fn(&Id) -> bool) -> i64 {
        let mut highest: HashMap<((i64, i64), i64), i64> = HashMap::new();
        for part in self.parts.iter().filter(|part| among(&part.id)) {
            for count in self.counts.iter().filter(|count| count.k == part.k) {
                let known = highest.entry((part.origin, count.printer)).or_default();
                *known = count.used.max(*known);
            }
        }
        highest.values().sum()
    }

    fn has(&self, id: &Id) -> bool {
        self.parts.iter().any(|part| part.id == *id)
    }

    fn last_used(&self) -> i64 {
        self.counts.iter().map(|count| count.last).max().unwrap_or(0)
    }
}

fn tags_of(kept: &[u8]) -> Vec<Vec<u8>> {
    let mut tags = Vec::new();
    let mut rest = kept;
    while let [length, more @ ..] = rest {
        let Some((tag, more)) = more.split_at_checked(usize::from(*length)) else {
            break;
        };
        tags.push(tag.to_vec());
        rest = more;
    }
    tags
}

/// Note that a spool has a tag, returning whether that is new.
fn note_tag(transaction: &Transaction, id: i64, tag: &[u8]) -> Result<bool, Failed> {
    let kept: Option<Vec<u8>> = transaction.query_row("SELECT tags FROM shared WHERE spool = ?1", [id], |row| row.get(0))?;
    let mut kept = kept.unwrap_or_default();
    if tags_of(&kept).iter().any(|known| known == tag) {
        return Ok(false);
    }
    kept.push(tag.len() as u8);
    kept.extend(tag);
    transaction.execute("UPDATE shared SET tags = ?2 WHERE spool = ?1", params![id, kept])?;
    Ok(true)
}

/// The spool a tag is on, which may be deleted, and the tag's turn.
fn claim(connection: &Connection, tag: &[u8]) -> Result<Option<(i64, i64)>, Failed> {
    Ok(connection
        .prepare_cached(CLAIM)?
        .query_row([tag], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?)
}

fn set_claim(transaction: &Transaction, tag: &[u8], id: i64, turn: i64) -> Result<(), Failed> {
    transaction.execute(
        "INSERT INTO tag (uid, spool) VALUES (?1, ?2) ON CONFLICT (uid) DO UPDATE SET spool = excluded.spool",
        params![tag, id],
    )?;
    if turn > 1 {
        transaction.execute(
            "INSERT INTO turn (tag, turn) VALUES (?1, ?2) ON CONFLICT (tag) DO UPDATE SET turn = excluded.turn",
            params![tag, turn],
        )?;
    }
    Ok(())
}

/// Whether a spool here is shared, once it has been given a UUID if it had none. One with neither a tag nor a weight
/// isn't, and nothing is before spools are shared.
fn ensure(transaction: &Transaction, id: i64) -> Result<bool, Failed> {
    let Some(me) = me(transaction)? else {
        return Ok(false);
    };
    let known = "SELECT EXISTS (SELECT 1 FROM shared WHERE spool = ?1)";
    if transaction.prepare_cached(known)?.query_row([id], |row| row.get(0))? {
        return Ok(true);
    }
    let wanted = "SELECT used, last FROM spool WHERE id = ?1 AND id NOT IN (SELECT spool FROM loose)";
    let kept: Option<(i64, i64)> = transaction
        .prepare_cached(wanted)?
        .query_row([id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let Some((own, last)) = kept else {
        return Ok(false);
    };
    transaction.execute(
        "INSERT INTO shared (spool, ord, by, own, last, base) VALUES (?1, ?2, ?3, ?4, ?5, 0)",
        params![id, next_order(transaction)?, me, own, last],
    )?;
    transaction.execute(
        "INSERT INTO part (uuid, spool, k, origin) VALUES (?1, ?2, 0, ?3)",
        params![new_id(transaction)?, id, me],
    )?;
    log(transaction, id)?;
    Ok(true)
}

/// Take what the spool's row has beyond the counts into them: what this printer has just used, or what the release
/// before, which knows only the row, counted or weighed meanwhile.
fn settle(transaction: &Transaction, id: i64) -> Result<Option<Shared>, Failed> {
    let Some(mut shared) = Shared::load(transaction, id)?.filter(|shared| shared.gone.is_none()) else {
        return Ok(None);
    };
    let (used, last): (i64, i64) = transaction
        .prepare_cached("SELECT used, last FROM spool WHERE id = ?1")?
        .query_row([id], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let more = used - (shared.total(|_| true) - shared.base);
    if more == 0 {
        return Ok(Some(shared));
    }
    if more > 0 {
        transaction
            .prepare_cached("UPDATE shared SET own = own + ?2, last = ?3 WHERE spool = ?1")?
            .execute([id, more, last])?;
    } else {
        transaction.execute("UPDATE shared SET base = base - ?2 WHERE spool = ?1", [id, more])?;
    }
    shared = Shared::load(transaction, id)?.expect("just there");
    Ok(Some(shared))
}

/// A spool was charged.
pub fn charged(transaction: &Transaction, id: i64) -> Result<(), Failed> {
    if ensure(transaction, id)? {
        settle(transaction, id)?;
        log(transaction, id)?;
    }
    Ok(())
}

/// A spool is about to be weighed, which sets its use, or its filament changed.
pub fn before_change(transaction: &Transaction, id: i64) -> Result<(), Failed> {
    settle(transaction, id).map(drop)
}

/// A spool's weight or filament was changed here.
pub fn changed(transaction: &Transaction, id: i64) -> Result<(), Failed> {
    if !ensure(transaction, id)? {
        return Ok(());
    }
    let shared = Shared::load(transaction, id)?.expect("just ensured");
    transaction.execute(
        "UPDATE shared SET base = ?2 - (SELECT used FROM spool WHERE id = ?1), ord = ?3, by = ?4 WHERE spool = ?1",
        params![id, shared.total(|_| true), next_order(transaction)?, me(transaction)?],
    )?;
    log(transaction, id)
}

/// A spool was given a tag here, which was on the spool `before`.
pub fn tagged(transaction: &Transaction, tag: &[u8], id: i64, before: Option<i64>) -> Result<(), Failed> {
    if !ensure(transaction, id)? {
        return Ok(());
    }
    if before.is_some_and(|before| before != id) {
        let turn = claim(transaction, tag)?.map_or(1, |(_, turn)| turn) + 1;
        set_claim(transaction, tag, id, turn)?;
    } else if before.is_some() {
        return Ok(());
    }
    note_tag(transaction, id, tag)?;
    log(transaction, id)
}

/// A spool was deleted here.
pub fn deleted(transaction: &Transaction, id: i64) -> Result<(), Failed> {
    if me(transaction)?.is_none() || Shared::load(transaction, id)?.is_none() {
        return Ok(());
    }
    let order = next_order(transaction)?;
    transaction.execute(
        "UPDATE shared SET gone = 0, ord = ?2, by = (SELECT me FROM sharing) WHERE spool = ?1",
        [id, order],
    )?;
    transaction.execute("DELETE FROM counted WHERE spool = ?1", [id])?;
    log(transaction, id)
}

/// The number a spool has here now, which another has once the two became one.
pub fn number_now(connection: &Connection, id: i64) -> Result<i64, Failed> {
    let mut id = id;
    loop {
        let joined: Option<i64> = connection
            .prepare_cached("SELECT gone FROM shared WHERE spool = ?1 AND gone > 0")?
            .query_row([id], |row| row.get(0))
            .optional()?;
        match joined {
            Some(next) => id = next,
            None => return Ok(id),
        }
    }
}

/// The printer a spool was started on and its number there, None when that was this one.
pub fn started_on(connection: &Connection, id: i64) -> Result<Option<Value>, rusqlite::Error> {
    let mut statement = connection.prepare_cached(STARTED_ON)?;
    let mut rows = statement.query([id])?;
    let mut first = None;
    while let Some(row) = rows.next()? {
        if row.get::<_, Option<bool>>(3)? == Some(true) {
            return Ok(None);
        }
        if first.is_none() {
            let mut started = json!({"id": id_text(&row.get(0)?)});
            if let Some(name) = row.get::<_, Option<String>>(1)? {
                started["name"] = json!(name);
            }
            started["spool"] = json!(row.get::<_, i64>(2)?);
            first = Some(started);
        }
    }
    Ok(first)
}

/// The changes after a place in the log, the place of the last one, and whether more follow. A page may be empty and
/// have more after it, while the spools that were there before the sharing are being numbered.
pub fn page(
    transaction: &Transaction,
    after: i64,
    limit: usize,
    filaments: &dyn Filaments,
) -> Result<(Vec<Change>, i64, bool), Failed> {
    let next = |limit: i64| -> Result<Vec<i64>, Failed> {
        let mut statement = transaction.prepare_cached(NEXT)?;
        let rows = statement.query_map([after, limit], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    };
    let limit = limit as i64;
    let mut spools = next(limit + 1)?;
    let mut unnumbered = false;
    if spools.len() as i64 <= limit {
        unnumbered = number(transaction, limit - spools.len() as i64)?;
        spools = next(limit + 1)?;
    }
    let more = spools.len() as i64 > limit || unnumbered;
    spools.truncate(limit as usize);
    let changes = spools
        .iter()
        .map(|id| change(transaction, *id, filaments))
        .collect::<Result<_, _>>()?;
    let last = match spools.last() {
        Some(id) => transaction.query_row("SELECT seq FROM shared WHERE spool = ?1", [id], |row| row.get(0))?,
        None => after,
    };
    Ok((changes, last, more))
}

/// Give up to `room` of the spools that were there before the sharing their UUIDs, returning whether any are left. The
/// tags lead to theirs first, since a spool doesn't lead to its tags.
fn number(transaction: &Transaction, room: i64) -> Result<bool, Failed> {
    let (stage, tag, spool): (i64, Vec<u8>, i64) =
        transaction.query_row("SELECT stage, tag, spool FROM sharing", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
    if stage == 2 || room <= 0 {
        return Ok(stage != 2);
    }
    if stage == 0 {
        let tags: Vec<(Vec<u8>, i64)> = transaction
            .prepare_cached(NEXT_TAGS)?
            .query_map(params![tag, room], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?;
        for (tag, id) in &tags {
            if exists(transaction, *id)? && ensure(transaction, *id)? && note_tag(transaction, *id, tag)? {
                log(transaction, *id)?;
            }
        }
        match tags.last() {
            Some((tag, _)) if tags.len() as i64 == room => transaction.execute("UPDATE sharing SET tag = ?1", [tag])?,
            _ => transaction.execute("UPDATE sharing SET stage = 1", [])?,
        };
        return Ok(true);
    }
    let until = spool + NUMBERED_AT_ONCE;
    let spools: Vec<i64> = transaction
        .prepare_cached(NEXT_SPOOLS)?
        .query_map([spool, until, room], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for id in &spools {
        ensure(transaction, *id)?;
    }
    let reached = match spools.last() {
        Some(id) if spools.len() as i64 == room => *id,
        _ => until,
    };
    let highest: i64 = transaction.query_row("SELECT COALESCE(MAX(id), 0) FROM spool", [], |row| row.get(0))?;
    let stage = if reached >= highest { 2 } else { 1 };
    transaction.execute("UPDATE sharing SET spool = ?1, stage = ?2", [reached, stage])?;
    Ok(stage != 2)
}

/// A shared spool as another printer gets it. `parts` has each UUID with where it was started and what each printer
/// used, in milligrams with the time of its last use.
fn change(connection: &Connection, id: i64, filaments: &dyn Filaments) -> Result<Change, Failed> {
    let shared = Shared::load(connection, id)?.ok_or(Failed::Unknown(id))?;
    let row = connection
        .prepare_cached("SELECT start, first, filament FROM spool WHERE id = ?1")?
        .query_row([id], |row| {
            Ok((
                row.get::<_, Option<i64>>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .optional()?;
    let mut parts = Map::new();
    for part in &shared.parts {
        let mut used = Map::new();
        for count in shared.counts.iter().filter(|count| count.k == part.k) {
            let printer = id_text(&printer_id(connection, count.printer)?);
            used.insert(printer, json!([count.used, count.last]));
        }
        let from = json!([id_text(&part.origin_id), part.origin.1]);
        parts.insert(id_text(&part.id), json!({"from": from, "used": used}));
    }
    let mut value = json!({ "parts": parts });
    let mut tags = Map::new();
    for tag in &shared.tags {
        // One given to another spool since is that one's.
        if let Some((_, turn)) = claim(connection, tag)?.filter(|(on, _)| *on == id || *on == 0 && row.is_none()) {
            tags.insert(tag.iter().map(|byte| format!("{byte:02X}")).collect(), json!(turn));
        }
    }
    if !tags.is_empty() {
        value["tags"] = Value::Object(tags);
    }
    if let Some((start, first, filament)) = row {
        value["base"] = json!(shared.base);
        for (name, number) in [("start", start), ("first", first)] {
            if let Some(number) = number {
                value[name] = json!(number);
            }
        }
        value["filament"] = shared_filament(connection, filament, filaments)?;
    }
    Ok(Change {
        id: shared.parts.first().ok_or(Failed::Unknown(id))?.id,
        order: shared.order,
        by: printer_id(connection, shared.by)?,
        deleted: row.is_none(),
        value,
    })
}

fn shared_filament(connection: &Connection, row: i64, filaments: &dyn Filaments) -> Result<Value, Failed> {
    let (library, elsewhere, texts, colors): (Option<String>, Option<String>, [Option<String>; 3], Vec<u8>) =
        connection
            .prepare_cached(
                "SELECT library, (SELECT id FROM elsewhere WHERE filament = f.id), vendor, name, material, colors \
                 FROM filament f WHERE id = ?1",
            )?
            .query_row([row], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    [row.get(2)?, row.get(3)?, row.get(4)?],
                    row.get(5)?,
                ))
            })?;
    let mut filament = Map::new();
    let id = library.and_then(|library| filaments.shared_id(&library)).or(elsewhere);
    let [vendor, name, material] = texts;
    for (key, text) in [("id", id), ("vendor", vendor), ("name", name), ("material", material)] {
        if let Some(text) = text {
            filament.insert(key.into(), json!(text));
        }
    }
    filament.insert("colors".into(), json!(super::colors_text(&colors)));
    Ok(Value::Object(filament))
}

/// A change's value as read.
struct Incoming {
    parts: Vec<IncomingPart>,
    tags: Vec<(Vec<u8>, i64)>,
    start: Option<i64>,
    base: i64,
    first: Option<i64>,
    filament: Filament,
}

struct IncomingPart {
    id: Id,
    from: (Id, i64),
    used: Vec<(Id, i64, i64)>,
}

fn whole(value: &Value) -> Option<i64> {
    value.as_i64().filter(|number| (0..=MAX_NUMBER).contains(number))
}

/// None when the change isn't in the shape [`change`] gives it.
fn read(change: &Change, filaments: &dyn Filaments) -> Option<Incoming> {
    let value = &change.value;
    let mut parts = Vec::new();
    for (id, part) in value["parts"].as_object()?.iter().take(MAX_ENTRIES) {
        let from = part["from"].as_array()?;
        let mut used = Vec::new();
        for (printer, count) in part["used"].as_object()?.iter().take(MAX_ENTRIES) {
            used.push((id_of(printer)?, whole(count.get(0)?)?, whole(count.get(1)?)?));
        }
        parts.push(IncomingPart {
            id: id_of(id)?,
            from: (id_of(from.first()?.as_str()?)?, from.get(1)?.as_i64()?),
            used,
        });
    }
    if !parts.iter().any(|part| part.id == change.id) || !(1..=MAX_NUMBER).contains(&change.order) {
        return None;
    }
    let mut tags = Vec::new();
    for (tag, turn) in value["tags"].as_object().into_iter().flatten().take(MAX_ENTRIES) {
        let tag = super::hex(tag).filter(|tag| (4..=10).contains(&tag.len()))?;
        tags.push((tag, whole(turn)?.max(1)));
    }
    let number = |name: &str| value.get(name).map(|value| whole(value).ok_or(())).transpose().ok();
    let mut filament = if change.deleted {
        Filament::default()
    } else {
        super::filament(&value["filament"]).ok()?
    };
    if let Some(id) = value["filament"]["id"].as_str() {
        filament.library = filaments.library_id(id);
        filament.elsewhere = filament.library.is_none().then(|| id.to_string());
    }
    Some(Incoming {
        parts,
        tags,
        start: number("start")?,
        // A weight set above what was left makes it negative.
        base: match value.get("base") {
            None => 0,
            Some(base) => base.as_i64().filter(|base| base.abs() <= MAX_NUMBER)?,
        },
        first: number("first")?,
        filament,
    })
}

/// Take a change from another printer, returning whether it had anything new.
pub fn take(
    transaction: &Transaction,
    change: &Change,
    filaments: &dyn Filaments,
    events: &mut Events,
) -> Result<bool, Failed> {
    let incoming = read(change, filaments)
        .ok_or_else(|| Failed::Bad(format!("The change of spool {} can't be read.", id_text(&change.id))))?;
    transaction.execute("UPDATE sharing SET ord = ?1 WHERE ord < ?1", [change.order])?;
    // The spools here that this one is: those with one of its UUIDs, and those with one of its tags at the same turn.
    let mut here: Vec<i64> = Vec::new();
    for part in &incoming.parts {
        let spool = transaction
            .prepare_cached(PART)?
            .query_row([part.id], |row| row.get(0))
            .optional()?;
        if let Some(spool) = spool.filter(|spool| !here.contains(spool)) {
            here.push(spool);
        }
    }
    if !change.deleted {
        for (tag, turn) in &incoming.tags {
            if let Some((spool, ours)) = claim(transaction, tag)? {
                if ours == *turn && !here.contains(&spool) && exists(transaction, spool)? && ensure(transaction, spool)? {
                    note_tag(transaction, spool, tag)?;
                    here.push(spool);
                }
            }
        }
    }
    let mut gone = change.deleted;
    for spool in &here {
        gone |= !exists(transaction, *spool)?;
    }
    if gone {
        take_deletion(transaction, change, &incoming, &here, events)
    } else {
        take_spool(transaction, change, &incoming, &here, events)
    }
}

fn take_deletion(
    transaction: &Transaction,
    change: &Change,
    incoming: &Incoming,
    here: &[i64],
    events: &mut Events,
) -> Result<bool, Failed> {
    let mut new = false;
    let id = match here.first() {
        Some(id) => *id,
        None => {
            new = true;
            let lowest: Option<i64> = transaction.query_row("SELECT MIN(spool) FROM shared", [], |row| row.get(0))?;
            let id = lowest.unwrap_or(0).min(0) - 1;
            insert_shared(transaction, id, change, 0)?;
            id
        }
    };
    for spool in here {
        if exists(transaction, *spool)? {
            drop_spool(transaction, *spool, events)?;
            new = true;
        }
        if *spool != id {
            absorb(transaction, id, *spool)?;
        }
    }
    transaction.execute("UPDATE shared SET gone = 0 WHERE spool = ?1", [id])?;
    transaction.execute("DELETE FROM counted WHERE spool = ?1", [id])?;
    let known = Shared::load(transaction, id)?.expect("just there");
    for part in incoming.parts.iter().filter(|part| !known.has(&part.id)) {
        add_part(transaction, id, part)?;
        new = true;
    }
    for (tag, turn) in &incoming.tags {
        // So that the tag's next spool isn't taken for this one.
        if claim(transaction, tag)?.is_none_or(|(_, ours)| *turn > ours) {
            set_claim(transaction, tag, 0, *turn)?;
            note_tag(transaction, id, tag)?;
            new = true;
        }
    }
    if new {
        log(transaction, id)?;
    }
    Ok(new)
}

/// One version of a spool's weight and filament, and the UUIDs it was made for.
#[derive(Clone)]
struct Version {
    ids: Vec<Id>,
    order: i64,
    by: Id,
    start: Option<i64>,
    base: i64,
    /// The filament's row, None for the change's own.
    filament: Option<i64>,
    last: i64,
}

impl Version {
    fn covers(&self, other: &Version) -> bool {
        other.ids.iter().all(|id| self.ids.contains(id))
    }

    fn newer(&self, other: &Version) -> bool {
        (self.order, self.by) >= (other.order, other.by)
    }

    /// The version two spools that became one have, or two versions of one of which neither knew all of the other. The
    /// starting weight is set so that what's left is that of the spool used last, or of the later version. One that was
    /// never weighed takes the other's weight, less what both used.
    fn joined(self, other: Version, shared: &Shared) -> Version {
        if self.covers(&other) && self.newer(&other) {
            return self;
        }
        if other.covers(&self) && other.newer(&self) {
            return other;
        }
        let apart = !self.ids.iter().any(|id| other.ids.contains(id));
        let first = if apart {
            (self.last, other.ids.iter().min()) >= (other.last, self.ids.iter().min())
        } else {
            self.newer(&other)
        };
        let (kept, given) = if first { (self, other) } else { (other, self) };
        let total = shared.total(|id| kept.ids.contains(id) || given.ids.contains(id));
        let both = kept.base + given.base;
        let (start, base) = match (kept.start, apart) {
            (Some(start), _) => {
                let base = if apart { both } else { kept.base };
                let left = start - (shared.total(|id| kept.ids.contains(id)) - kept.base);
                (Some(left + total - base), base)
            }
            (None, true) => (given.start, both),
            (None, false) if given.start.is_some() => (given.start, given.base),
            (None, false) => (None, kept.base),
        };
        let mut ids = kept.ids;
        ids.extend(given.ids.iter().filter(|id| !ids.contains(id)).copied().collect::<Vec<_>>());
        Version {
            ids,
            // Neither printer's, so it becomes a change of this one's.
            order: 0,
            start,
            base,
            last: kept.last.max(given.last),
            ..kept
        }
    }
}

fn take_spool(
    transaction: &Transaction,
    change: &Change,
    incoming: &Incoming,
    here: &[i64],
    events: &mut Events,
) -> Result<bool, Failed> {
    let me = me(transaction)?.ok_or(Failed::Unknown(0))?;
    let mut versions = Vec::new();
    // Of several spools here that turn out to be one, the last used stays, as the likeliest to be in a slot.
    let mut stays: Option<(i64, i64)> = None;
    for spool in here {
        let shared = settle(transaction, *spool)?.ok_or(Failed::Unknown(*spool))?;
        let (start, filament) = transaction.query_row("SELECT start, filament FROM spool WHERE id = ?1", [spool], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        versions.push(Version {
            ids: shared.parts.iter().map(|part| part.id).collect(),
            order: shared.order,
            by: printer_id(transaction, shared.by)?,
            start,
            base: shared.base,
            filament: Some(filament),
            last: shared.last_used(),
        });
        stays = stays.max(Some((shared.last, *spool)));
    }
    let id = match stays {
        Some((_, id)) => id,
        None => add_spool(transaction, change, incoming, me)?,
    };
    let mut new = here.len() != 1;
    let before = Shared::load(transaction, id)?.expect("just there");
    for spool in here.iter().filter(|spool| **spool != id) {
        absorb(transaction, id, *spool)?;
        transaction.execute("DELETE FROM spool WHERE id = ?1", [spool])?;
    }
    let mut ids = HashMap::new();
    let joined = Shared::load(transaction, id)?.expect("just there");
    for part in &incoming.parts {
        let k = match joined.parts.iter().find(|known| known.id == part.id) {
            Some(known) => known.k,
            None => {
                new = true;
                add_part(transaction, id, part)?
            }
        };
        ids.insert(part.id, k);
    }
    for part in &incoming.parts {
        for (by, used, last) in &part.used {
            let by = printer(transaction, by)?;
            new |= count(transaction, id, ids[&part.id], (by, *used, *last), me)?;
        }
    }
    let mut shared = Shared::load(transaction, id)?.expect("just there");
    // This printer's count for the same spool under another UUID, from before an earlier library was put back.
    let origin = |k: i64| shared.parts.iter().find(|part| part.k == k).map(|part| part.origin);
    let same = shared.counts.iter().filter(|count| count.printer == me && origin(count.k) == origin(0));
    let own = same.map(|count| count.used).max().unwrap_or(0);
    if own > shared.own {
        transaction.execute("UPDATE shared SET own = ?2 WHERE spool = ?1", [id, own])?;
        shared = Shared::load(transaction, id)?.expect("just there");
    }
    let theirs = Version {
        ids: incoming.parts.iter().map(|part| part.id).collect(),
        order: change.order,
        by: change.by,
        start: incoming.start,
        base: incoming.base,
        filament: None,
        last: incoming.parts.iter().flat_map(|part| &part.used).map(|(_, _, last)| *last).max().unwrap_or(0),
    };
    let version = versions
        .into_iter()
        .chain([theirs])
        .reduce(|version, other| version.joined(other, &shared))
        .expect("the change's own");
    let (order, by) = if version.order == 0 {
        (next_order(transaction)?, me)
    } else {
        (version.order, printer(transaction, &version.by)?)
    };
    let filament = match version.filament {
        Some(filament) => filament,
        None => filament_row(transaction, &incoming.filament)?,
    };
    for (tag, turn) in &incoming.tags {
        let ours = claim(transaction, tag)?;
        let taken = match ours {
            None => true,
            Some((spool, ours)) => *turn > ours || *turn == ours && spool != id,
        };
        if taken {
            set_claim(transaction, tag, id, *turn)?;
        }
        if taken || ours.is_some_and(|(spool, _)| spool == id) {
            new |= note_tag(transaction, id, tag)? || taken;
        }
    }
    let was: i64 = transaction.query_row("SELECT filament FROM spool WHERE id = ?1", [id], |row| row.get(0))?;
    new |= (order, by) != (before.order, before.by);
    if !new {
        return Ok(false);
    }
    transaction.execute(
        "UPDATE shared SET ord = ?2, by = ?3, base = ?4 WHERE spool = ?1",
        params![id, order, by, version.base],
    )?;
    transaction.execute(
        "UPDATE spool SET filament = ?2, start = ?3, used = ?4, last = MAX(last, ?5), \
         first = COALESCE(MIN(first, ?6), first, ?6) WHERE id = ?1",
        params![
            id,
            filament,
            version.start,
            shared.total(|_| true) - version.base,
            shared.last_used(),
            incoming.first
        ],
    )?;
    if filament != was {
        transaction.execute(DROP_UNUSED_FILAMENT, [was])?;
        transaction.execute(DROP_ELSEWHERE, [was])?;
    }
    log(transaction, id)?;
    events.push((if here.is_empty() { "added" } else { "updated" }, spool(transaction, id)?));
    Ok(true)
}

/// Add a spool that came from another printer. One that was started here, before an earlier library was put back, has
/// its number again when no other took it.
fn add_spool(transaction: &Transaction, change: &Change, incoming: &Incoming, me: i64) -> Result<i64, Failed> {
    let mut number = None;
    for part in &incoming.parts {
        if part.from.1 > 0 && printer(transaction, &part.from.0)? == me {
            let taken = "SELECT EXISTS (SELECT 1 FROM shared WHERE spool = ?1) OR EXISTS (SELECT 1 FROM spool WHERE id = ?1)";
            let taken: bool = transaction.query_row(taken, [part.from.1], |row| row.get(0))?;
            number = number.or((!taken).then_some(part.from.1));
        }
    }
    let filament = filament_row(transaction, &incoming.filament)?;
    transaction.execute(
        "INSERT INTO spool (id, filament, last) VALUES (?1, ?2, 0)",
        params![number, filament],
    )?;
    let id = transaction.last_insert_rowid();
    insert_shared(transaction, id, change, incoming.base)?;
    Ok(id)
}

fn insert_shared(transaction: &Transaction, id: i64, change: &Change, base: i64) -> Result<(), Failed> {
    transaction.execute(
        "INSERT INTO shared (spool, ord, by, own, last, base) VALUES (?1, ?2, ?3, 0, 0, ?4)",
        params![id, change.order, printer(transaction, &change.by)?, base],
    )?;
    Ok(())
}

/// Give a spool one more UUID, returning its place among them.
fn add_part(transaction: &Transaction, id: i64, part: &IncomingPart) -> Result<i64, Failed> {
    let k: i64 = transaction
        .prepare_cached("SELECT COALESCE(MAX(k) + 1, 0) FROM part WHERE spool = ?1")?
        .query_row([id], |row| row.get(0))?;
    transaction.execute(
        "INSERT INTO part (uuid, spool, k, origin, number) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![part.id, id, k, printer(transaction, &part.from.0)?, part.from.1],
    )?;
    Ok(k)
}

/// Keep a printer's count when it is higher than the one kept, returning whether it was.
fn count(
    transaction: &Transaction,
    id: i64,
    k: i64,
    (printer, used, last): (i64, i64, i64),
    me: i64,
) -> Result<bool, Failed> {
    let changed = if printer == me && k == 0 {
        transaction
            .prepare_cached("UPDATE shared SET own = ?2, last = MAX(last, ?3) WHERE spool = ?1 AND own < ?2")?
            .execute([id, used, last])?
    } else if used > 0 {
        transaction
            .prepare_cached(
                "INSERT INTO counted (spool, k, printer, used, last) VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT DO UPDATE SET used = excluded.used, last = MAX(last, excluded.last) \
                 WHERE used < excluded.used",
            )?
            .execute([id, k, printer, used, last])?
    } else {
        0
    };
    Ok(changed > 0)
}

/// Make another spool's UUIDs, counts, and tags this one's.
fn absorb(transaction: &Transaction, id: i64, other: i64) -> Result<(), Failed> {
    let from: i64 = transaction.query_row("SELECT COALESCE(MAX(k) + 1, 0) FROM part WHERE spool = ?1", [id], |row| {
        row.get(0)
    })?;
    let shared = Shared::load(transaction, other)?.ok_or(Failed::Unknown(other))?;
    transaction.execute(
        "UPDATE part SET number = COALESCE(number, spool), spool = ?1, k = k + ?3 WHERE spool = ?2",
        [id, other, from],
    )?;
    transaction.execute("DELETE FROM counted WHERE spool = ?1", [other])?;
    for count in &shared.counts {
        transaction.execute(
            "INSERT INTO counted (spool, k, printer, used, last) VALUES (?1, ?2, ?3, ?4, ?5)",
            [id, count.k + from, count.printer, count.used, count.last],
        )?;
    }
    for tag in &shared.tags {
        transaction.execute("UPDATE tag SET spool = ?1 WHERE uid = ?2 AND spool = ?3", params![id, tag, other])?;
        note_tag(transaction, id, tag)?;
    }
    // Its place may be the log's last, which no other change may get again.
    log(transaction, id)?;
    transaction.execute(
        "UPDATE shared SET seq = NULL, own = 0, tags = NULL, gone = ?2 WHERE spool = ?1",
        [other, id],
    )?;
    Ok(())
}

/// Give the filaments that weren't in this printer's library their ID there, once they are.
pub fn find_filaments(transaction: &Transaction, filaments: &dyn Filaments) -> Result<(), Failed> {
    let missing: Vec<(i64, String)> = transaction
        .prepare("SELECT filament, id FROM elsewhere")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    for (row, id) in missing {
        if let Some(library) = filaments.library_id(&id) {
            transaction.execute("UPDATE filament SET library = ?2 WHERE id = ?1", params![row, library])?;
            transaction.execute("DELETE FROM elsewhere WHERE filament = ?1", [row])?;
        }
    }
    Ok(())
}
