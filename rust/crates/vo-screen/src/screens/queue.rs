//! The queue: Prints' Queue tab (mockup `queue`), the prints waiting for the build plate in their order with the slots
//! they would start from and what one is missing or short of, and a queued print's page (mockup `queue-item`), with its
//! place, copies, slots, and Remove. A print scheduled for a set time comes last, with whether it starts then or joins the
//! queue. The bed mesh and the polar cooler stay as the print was queued.
//!
//! The page sends each change on its own. Runs of taps wait for the last one, and what was tapped shows until Klipper
//! reports it.

use super::files::{corner_cut, LIST_THUMB};
use super::frame::{CONTENT, RAIL};
use super::home::ScheduleAct;
use super::print_flow::SHOW_SENT;
use super::print_setup::{self, SourceCard, Tone};
use super::{scroll, Action, Tab, View};
use crate::data::files::file_tools;
use crate::data::format;
use crate::data::i18n::{self, Language};
use crate::data::print_queue::{self, Draft, Place, Problem, Queue, QueueNeeds, Queued, MAX_COPIES};
use crate::data::qbox::{self, BoxState, EXTERNAL_SLOT};
use crate::data::queue_text;
use crate::data::schedule;
use crate::data::state::State;
use crate::gfx::color::Color;
use crate::gfx::geom::Rect;
use crate::gfx::icons::Icon;
use crate::gfx::text::{baseline, TextStyle};
use crate::ui::frame::Ui;
use crate::ui::step::{Ring, Step};
use crate::ui::widgets::{self, lh, ButtonKind, Label, BOLD};
use std::cell::Cell;
use std::collections::BTreeMap;
use std::time::Instant;

const GAP: f32 = 12.0;
const ROW_H: f32 = 64.0;
/// The totals' line and the gap under it.
const HEAD: f32 = 21.0 + 10.0;
/// The most slots a row shows. With more, the rest are counted.
const ROW_SLOTS: usize = 4;
/// Place in queue's and Copies' rows, their buttons, and the field between them.
const STEP_ROW: f32 = 68.0;
const STEP_BUTTON: (f32, f32) = (52.0, 48.0);
const STEP_FIELD: f32 = 84.0;

/// A touch on the queue, or one elsewhere that opens it.
#[derive(Clone, Debug, PartialEq)]
pub enum QueueAct {
    /// Prints on its Queue tab, from Home.
    Show,
    /// Choose the slots of this entry again, on its page, coming back to where it was asked. The last print isn't in the
    /// queue, so [`print_queue::LAST`] opens the print options for its file.
    Choose(String),
    /// A row's page.
    Open(String),
    /// The page's back arrow.
    Back,
    /// The page's place, a place earlier (true) or later.
    Place(bool),
    /// The page's copies, one more (true) or fewer.
    Copies(bool),
    /// A tool's Box slot.
    Slot(u32, usize),
    /// Every tool on the external spool.
    External,
    Remove,
}

fn act(a: QueueAct) -> Action {
    Action::Queue(a)
}

/// A value tapped on the page: sent once the taps stop, and shown until Klipper reports it.
#[derive(Clone, Debug, PartialEq)]
pub struct Tapped<T> {
    pub value: T,
    /// When it's sent, unless another tap comes.
    pub due: Option<Instant>,
    pub sent: Option<Instant>,
}

impl<T: Clone> Tapped<T> {
    /// A tap at `now` on top of `before`.
    pub fn again(before: Option<Tapped<T>>, value: T, now: Instant) -> Option<Tapped<T>> {
        let due = Some(now + super::print_flow::SETTLE_TAPS);
        Some(Tapped { value, due, sent: before.and_then(|b| b.sent) })
    }

    /// The value to send, once its taps have stopped.
    pub fn take_due(&mut self, now: Instant) -> Option<T> {
        self.due.filter(|due| *due <= now)?;
        self.due = None;
        self.sent = Some(now);
        Some(self.value.clone())
    }

    /// Whether it's done with: sent, and either `reported` by Klipper or not within [`SHOW_SENT`].
    pub fn over(&self, reported: bool, now: Instant) -> bool {
        self.due.is_none() && (reported || self.sent.is_none_or(|at| now.duration_since(at) > SHOW_SENT))
    }
}

/// A queued print's page.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Item {
    pub id: String,
    /// Where Back goes: the Queue tab, or Home from the build plate question.
    pub from: Tab,
    pub copies: Option<Tapped<u32>>,
    /// Its place, 0 first.
    pub place: Option<Tapped<usize>>,
    pub slots: Option<Tapped<BTreeMap<u32, Option<usize>>>>,
    /// Remove was sent, and the page closes once Klipper has taken the print out.
    pub removing: bool,
    /// How far the right column is scrolled, and how far it could when last drawn.
    pub scroll: f32,
    pub most: Cell<f32>,
}

impl Item {
    pub fn new(id: &str, from: Tab) -> Item {
        Item { id: id.to_string(), from, ..Item::default() }
    }

    /// Lets go of what was tapped, after Klipper refused a change or the connection went.
    pub fn forget(&mut self) {
        self.copies = None;
        self.place = None;
        self.slots = None;
        self.removing = false;
    }

    /// Has the changes waiting for their taps to stop sent at `now`.
    pub fn send_now(&mut self, now: Instant) {
        let due = |due: &mut Option<Instant>| *due = due.map(|_| now);
        self.copies.iter_mut().for_each(|t| due(&mut t.due));
        self.place.iter_mut().for_each(|t| due(&mut t.due));
        self.slots.iter_mut().for_each(|t| due(&mut t.due));
    }

    /// When the next change is sent.
    pub fn due(&self) -> Option<Instant> {
        let due = |due: Option<Option<Instant>>| due.flatten();
        [
            due(self.copies.as_ref().map(|t| t.due)),
            due(self.place.as_ref().map(|t| t.due)),
            due(self.slots.as_ref().map(|t| t.due)),
        ]
        .into_iter()
        .flatten()
        .min()
    }
}

/// What the operator is looking at of the queue.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct QueueView {
    pub item: Option<Item>,
    /// How far the list is scrolled, in pixels.
    pub scroll: f32,
}

/// A queued print as its page shows it, with what was tapped in place of what Klipper reports.
pub struct Shown {
    pub entry: Queued,
    /// 0 first.
    pub place: usize,
    /// Prints in the queue.
    pub count: usize,
}

/// The print the page is for, or None when it isn't open or its print has left the queue.
pub fn shown(s: &State, view: &View) -> Option<Shown> {
    let item = view.queue.item.as_ref().filter(|_| view.tab == Tab::Files)?;
    let queue = print_queue::queue(&s.printer)?;
    let count = queue.entries.len();
    let at = queue.entries.iter().position(|e| e.id == item.id)?;
    let mut entry = queue.entries.into_iter().nth(at)?;
    if let Some(copies) = &item.copies {
        entry.copies = copies.value;
    }
    if let Some(slots) = &item.slots {
        entry.slots = slots.value.clone();
        entry.missing = entry.slots.iter().filter(|(_, slot)| slot.is_none()).map(|(tool, _)| *tool).collect();
        entry.problem = None;
    }
    let place = item.place.as_ref().map_or(at, |p| p.value.min(count - 1));
    Some(Shown { entry, place, count })
}

/// The slots chosen for a queued print. One that doesn't hold its filament any more, and any of a file uploaded again,
/// has to be chosen again.
pub fn chosen(entry: &Queued) -> BTreeMap<u32, usize> {
    if entry.problem == Some(Problem::FileChanged) {
        return BTreeMap::new();
    }
    let has = |(tool, slot): (&u32, &Option<usize>)| Some((*tool, (*slot).filter(|_| !entry.missing.contains(tool))?));
    entry.slots.iter().filter_map(has).collect()
}

// ---- the list ----------------------------------------------------------------------------------------------------------

/// Where the rows scroll, under the totals while there are any.
fn viewport(prints: usize) -> Rect {
    let head = if prints > 0 { HEAD } else { 0.0 };
    Rect::new(CONTENT.x, CONTENT.y + head, CONTENT.w, CONTENT.h - head)
}

/// How many prints are queued, and how many rows they and the scheduled one take.
fn counts(s: &State) -> (usize, usize) {
    let prints = print_queue::queue(&s.printer).map_or(0, |q| q.entries.len());
    (prints, prints + schedule::scheduled(&s.printer).is_some() as usize)
}

/// How far the list can scroll.
pub fn max_scroll(s: &State) -> f32 {
    let (prints, rows) = counts(s);
    scroll::overflow(rows as f32 * ROW_H, viewport(prints).h)
}

fn visible_rows(v: Rect, rows: usize, scroll: f32) -> std::ops::Range<usize> {
    let first = (scroll / ROW_H).floor().max(0.0) as usize;
    let last = ((scroll + v.h) / ROW_H).ceil().max(0.0) as usize;
    first.min(rows)..last.min(rows)
}

/// The files whose rows are on the screen, for their pictures.
pub fn visible_files(s: &State, view: &QueueView) -> Vec<String> {
    let mut files: Vec<String> =
        print_queue::queue(&s.printer).map(|q| q.entries.into_iter().map(|e| e.file).collect()).unwrap_or_default();
    let prints = files.len();
    files.extend(schedule::scheduled(&s.printer).map(|scheduled| scheduled.file));
    let range = visible_rows(viewport(prints), files.len(), view.scroll.clamp(0.0, max_scroll(s)));
    files.drain(range).collect()
}

pub fn draw(ui: &mut Ui<Action>, s: &State, view: &QueueView) {
    let queue = print_queue::queue(&s.printer).unwrap_or_default();
    let scheduled = schedule::scheduled(&s.printer);
    let prints = queue.entries.len();
    let rows = prints + scheduled.is_some() as usize;
    let v = viewport(prints);
    if rows == 0 {
        let style = TextStyle::new(16.0, widgets::SEMIBOLD);
        let ink_3 = ui.theme.ink_3;
        let empty = queue_text::text(s.language(), "empty", &[]);
        let mut y = v.y + 48.0;
        for line in widgets::wrap(ui, &empty, &style, v.w - 48.0, 3) {
            let w = ui.measure(&line, &style);
            widgets::text(ui, v.center_x() - w / 2.0, y, lh(16.0), &line, style, ink_3);
            y += lh(16.0);
        }
        return;
    }
    let scroll = view.scroll.clamp(0.0, max_scroll(s));
    let hits = ui.hit_count();
    // The card ends under its last row when the rows don't fill the screen.
    let card = Rect::new(v.x, v.y, v.w, (rows as f32 * ROW_H).min(v.h));
    let (surface, line, ink_2) = (ui.theme.surface, ui.theme.line, ui.theme.ink_2);
    ui.push(Step::Box { r: card, radius: 14.0, fill: surface, ring: None });
    let needs = print_queue::queue_needs(s, &queue, |file| s.queue_meta(file), None);
    let held = qbox::derive(&s.printer);
    // Two digits need more room, and every row's picture stays in line.
    let number_w = if prints > 9 { 22.0 } else { 14.0 };
    for i in visible_rows(v, rows, scroll) {
        let r = Rect::new(v.x, v.y + i as f32 * ROW_H - scroll, v.w, ROW_H);
        let row = Row { r, card, number_w, border: i > 0 };
        match (queue.entries.get(i), &scheduled) {
            (Some(entry), _) => print_row(ui, s, entry, i + 1, &needs, &held, &row),
            (None, Some(scheduled)) => scheduled_row(ui, s, scheduled, &row),
            _ => {}
        }
    }
    scroll::clip(ui, card, hits, RAIL);
    ui.push(Step::Box { r: card, radius: 14.0, fill: Color::TRANSPARENT, ring: Some(Ring::outset(line, 1.0)) });
    if prints > 0 {
        let totals = print_queue::totals_text(&queue, |file| s.queue_meta(file), s.language());
        let style = TextStyle::new(14.0, 400);
        widgets::text_right(ui, CONTENT.right() - 4.0, CONTENT.y, lh(14.0), &totals, style, ink_2);
    }
}

/// Where a row goes.
struct Row {
    r: Rect,
    card: Rect,
    number_w: f32,
    border: bool,
}

impl Row {
    /// Its line, and its picture, or an icon without one. Returns the row's middle and where its text starts.
    fn start(&self, ui: &mut Ui<Action>, s: &State, file: &str) -> (f32, f32) {
        let r = self.r;
        let (line, inset, ink_3) = (ui.theme.line, ui.theme.inset, ui.theme.ink_3);
        if self.border {
            let cut = corner_cut(self.card, r.y);
            let line_r = Rect::new(r.x + cut, r.y, r.w - 2.0 * cut, 1.0);
            ui.push(Step::Box { r: line_r, radius: 0.0, fill: line, ring: None });
        }
        let cy = r.center_y();
        let pic = Rect::new(r.x + 12.0 + self.number_w + 12.0, cy - 25.0, 50.0, 50.0);
        ui.push(Step::Box { r: pic, radius: 8.0, fill: inset, ring: None });
        match s.files.thumb(file, LIST_THUMB) {
            Some(img) => {
                let x = (pic.center_x() - img.width as f32 / 2.0).round() as i32;
                let y = (pic.center_y() - img.height as f32 / 2.0).round() as i32;
                ui.push(Step::Image { image: img.clone(), x, y, clip: pic, radii: [0.0; 4], opacity: 1.0 });
            }
            None => {
                let (x, y) = (pic.center_x() - 9.0, cy - 9.0);
                ui.push(Step::Icon { icon: Icon::Layers, x, y, size: 18.0, color: ink_3 });
            }
        }
        (cy, pic.right() + 12.0)
    }

    fn number_x(&self) -> f32 {
        self.r.x + 12.0 + self.number_w / 2.0
    }
}

/// The name's line and the line under it start here, around the row's middle.
fn text_top(cy: f32) -> f32 {
    cy - (lh(16.0) + lh(13.0)) / 2.0
}

fn print_row(ui: &mut Ui<Action>, s: &State, e: &Queued, n: usize, needs: &QueueNeeds, held: &BoxState, row: &Row) {
    let t = ui.theme;
    let (ink, ink_2, ink_3, warn, hover) = (t.ink, t.ink_2, t.ink_3, t.warn, t.hover_2);
    let action = act(QueueAct::Open(e.id.clone()));
    if ui.is_pressed(&action) {
        ui.push(Step::Box { r: row.r.inset_xy(3.0, 3.0), radius: 10.0, fill: hover, ring: None });
    }
    let (cy, tx) = row.start(ui, s, &e.file);
    let style = TextStyle::new(16.0, BOLD);
    let number = n.to_string();
    let w = ui.measure(&number, &style);
    widgets::text(ui, row.number_x() - w / 2.0, cy - lh(16.0) / 2.0, lh(16.0), &number, style, ink_3);
    let chevron = row.r.right() - 12.0 - 20.0;
    ui.push(Step::Icon { icon: Icon::ChevronRight, x: chevron, y: cy - 10.0, size: 20.0, color: ink_3 });
    let right = slots(ui, s, e, held, chevron - 12.0, cy) - 12.0;

    let top = text_top(cy);
    let copies = if e.copies > 1 { format!("×{}", e.copies) } else { String::new() };
    let copies_style = TextStyle::new(15.0, BOLD);
    let copies_w = if copies.is_empty() { 0.0 } else { 8.0 + ui.measure(&copies, &copies_style) };
    let name = ui.fit(&format::display_name(&e.file), &style, (right - tx - copies_w).max(0.0));
    let runs = [(name.as_str(), style, ink, 0.0), (copies.as_str(), copies_style, ink_3, 8.0)];
    widgets::text_runs(ui, tx, baseline(top, lh(16.0), 16.0), &runs);

    let facts = facts(s, &e.file);
    let warning = warning(s, e, needs);
    let small = TextStyle::new(13.0, 400);
    let room = (right - tx).max(0.0);
    let top = top + lh(16.0);
    let lead = if facts.is_empty() || warning.is_empty() { "" } else { " · " };
    let whole = ui.measure(&facts, &small) + ui.measure(lead, &small) + ui.measure(&warning, &small);
    if warning.is_empty() || whole <= room {
        let facts = ui.fit(&facts, &small, room);
        let runs = [(facts.as_str(), small, ink_2, 0.0), (lead, small, ink_2, 0.0), (&warning, small, warn, 0.0)];
        widgets::text_runs(ui, tx, baseline(top, lh(13.0), 13.0), &runs);
    } else {
        // The warning matters more than the numbers, which the print's page has.
        widgets::text_fit(ui, tx, top, lh(13.0), &warning, small, warn, room);
    }
    ui.hit(row.r, action);
}

/// The print that starts, or joins the queue, at its time, with a cross that cancels its schedule, as VO UI's queue has.
fn scheduled_row(ui: &mut Ui<Action>, s: &State, scheduled: &schedule::Scheduled, row: &Row) {
    let t = ui.theme;
    let (ink, ink_2, ink_3) = (t.ink, t.ink_2, t.ink_3);
    let (cy, tx) = row.start(ui, s, &scheduled.file);
    ui.push(Step::Icon { icon: Icon::Clock, x: row.number_x() - 8.0, y: cy - 8.0, size: 16.0, color: ink_3 });
    let cancel = Rect::new(row.r.right() - 12.0 - 48.0, cy - 23.0, 48.0, 46.0);
    let label = Label::new("", 16.0).icon(Icon::X, 19.0);
    widgets::button(ui, cancel, ButtonKind::Plain, label, Action::Schedule(ScheduleAct::Cancel), s.printer.ready());
    let (top, room) = (text_top(cy), cancel.x - 12.0 - tx);
    let name = format::display_name(&scheduled.file);
    widgets::text_fit(ui, tx, top, lh(16.0), &name, TextStyle::new(16.0, BOLD), ink, room);
    let time = schedule::when_text(scheduled.at, s.twelve_hour, s.language());
    let line = if scheduled.joins_queue {
        queue_text::text(s.language(), "scheduled", &[("time", &time)])
    } else {
        schedule::starts_text(scheduled.at, s.twelve_hour, s.language())
    };
    widgets::text_fit(ui, tx, top + lh(16.0), lh(13.0), &line, TextStyle::new(13.0, 400), ink_2, room);
}

/// One copy's time and grams, "38 min · 14 g".
fn facts(s: &State, file: &str) -> String {
    let Some(meta) = s.queue_meta(file) else { return String::new() };
    let time = meta.estimated_time.map(|t| format::duration(t, s.language()));
    let grams = meta.filament_weight_total.map(|g| format::weight(g, s.language()));
    [time, grams].into_iter().flatten().collect::<Vec<_>>().join(" · ")
}

/// What a row says is wrong: the file or Use QIDI Box, a filament that isn't loaded, or a spool that may be too short.
fn warning(s: &State, e: &Queued, needs: &QueueNeeds) -> String {
    let language = s.language();
    if let Some(problem) = e.problem {
        return problem.text(language);
    }
    if let Some(tool) = e.missing.first() {
        return print_queue::missing_text(s, e, *tool, language);
    }
    let short = needs.entries.get(&e.id).and_then(|n| n.short.first());
    short.map_or(String::new(), |short| {
        queue_text::text(language, "short.row", &[("slot", &qbox::slot_label(short.slot))])
    })
}

/// The slots the print would start from, each once, or the filament that isn't loaded, ending at `right`. Returns where
/// they start.
fn slots(ui: &mut Ui<Action>, s: &State, e: &Queued, held: &BoxState, right: f32, cy: f32) -> f32 {
    let (ink, ink_2, warn) = (ui.theme.ink, ui.theme.ink_2, ui.theme.warn);
    // (its slot, or None for a missing filament, and its color).
    let mut cells: Vec<(Option<usize>, Option<Color>)> = Vec::new();
    for (tool, slot) in &e.slots {
        let queued = e.filaments.get(tool).and_then(|f| f.color);
        let slot = slot.filter(|_| !e.missing.contains(tool));
        let color = slot.map_or(queued, |slot| held.slot(slot).and_then(|h| h.color).or(queued));
        if slot.is_none() || !cells.iter().any(|(other, _)| *other == slot) {
            cells.push((slot, color));
        }
    }
    let style = TextStyle::new(14.0, BOLD);
    let more = cells.len().saturating_sub(ROW_SLOTS);
    let mut x = right;
    if more > 0 {
        cells.truncate(ROW_SLOTS);
        x = widgets::text_right(ui, x, cy - lh(14.0) / 2.0, lh(14.0), &format!("+{more}"), style, ink_2) - 10.0;
    }
    for (slot, color) in cells.into_iter().rev() {
        match slot {
            Some(slot) => {
                let label = if slot == EXTERNAL_SLOT { ui.tr("External").to_string() } else { qbox::slot_label(slot) };
                x = widgets::text_right(ui, x, cy - lh(14.0) / 2.0, lh(14.0), &label, style, ink) - 4.0;
            }
            None => {
                x -= 16.0;
                ui.push(Step::Icon { icon: Icon::TriangleAlert, x, y: cy - 8.0, size: 16.0, color: warn });
                x -= 5.0;
            }
        }
        let left = slot.and_then(|slot| s.slot_left(slot));
        widgets::spool_left(ui, (x - 13.0, cy), 24.0, color, true, false, left);
        x -= 26.0 + 10.0;
    }
    x + 10.0
}

// ---- a queued print's page -----------------------------------------------------------------------------------------------

pub fn draw_item(ui: &mut Ui<Action>, s: &State, item: &Item, shown: &Shown) {
    let (left, right) = CONTENT.split_left(220.0, GAP);
    let enabled = s.connected && s.printer.ready() && !item.removing;
    item_card(ui, s, &shown.entry, enabled, left);
    let mark = ui.mark();
    let scroll = item.scroll.max(0.0);
    let height = item_column(ui, s, shown, enabled, right, scroll);
    let most = scroll::overflow(height, right.h);
    item.most.set(most);
    if scroll > most {
        ui.rewind(mark);
        item_column(ui, s, shown, enabled, right, most);
    }
    scroll::clip(ui, right, mark.1, right.x - GAP / 2.0);
}

/// The picture, one copy's time and grams, and Remove.
fn item_card(ui: &mut Ui<Action>, s: &State, e: &Queued, enabled: bool, r: Rect) {
    widgets::card(ui, r);
    let inner = r.inset(12.0);
    let pic = Rect::new(inner.x, inner.y, inner.w, 150.0);
    print_setup::picture(ui, s, &e.file, pic);
    let meta = s.queue_meta(&e.file);
    let dash = || "—".to_string();
    let time = meta.and_then(|m| m.estimated_time).map(|t| format::duration(t, s.language())).unwrap_or_else(dash);
    let grams =
        meta.and_then(|m| m.filament_weight_total).map(|g| format::weight(g, s.language())).unwrap_or_else(dash);
    let stats = [(ui.tr("Time"), time), (ui.tr("Filament"), grams)];
    print_setup::file_stats(ui, inner.x, pic.bottom() + 12.0, inner.w, &stats);
    let remove = Rect::new(inner.x, inner.bottom() - 52.0, inner.w, 52.0);
    let label = Label::new(ui.tr("Remove"), 16.0).icon(Icon::Trash, 18.0);
    widgets::button(ui, remove, ButtonKind::Danger, label, act(QueueAct::Remove), enabled);
}

/// The right column, scrolled by `scroll`. Returns its height.
fn item_column(ui: &mut Ui<Action>, s: &State, shown: &Shown, enabled: bool, r: Rect, scroll: f32) -> f32 {
    let e = &shown.entry;
    let language = s.language();
    let mut y = r.y - scroll;
    y += steps_card(ui, s, shown, enabled, Rect::new(r.x, y, r.w, 0.0)) + GAP;
    // What keeps it from starting stands over the slots that put it right.
    let mut stops: Vec<String> = e.problem.map(|p| p.text(language)).into_iter().collect();
    if e.problem.is_none() {
        stops.extend(e.missing.iter().map(|tool| print_queue::missing_text(s, e, *tool, language)));
    }
    for text in stops {
        y += print_setup::note(ui, r.x, y, r.w, &text, Tone::Warn, true) + GAP;
    }
    let held = qbox::derive(&s.printer);
    let meta = s.queue_meta(&e.file).filter(|_| e.problem != Some(Problem::FileMissing));
    if let Some(meta) = meta.filter(|_| held.box_count > 0) {
        let (tools, _) = file_tools(meta);
        let card = SourceCard {
            tools: &tools,
            mapping: &chosen(e),
            qbox: &held,
            use_box: qbox::box_enabled(&s.printer),
            offers_external: !e.slots.is_empty(),
            enabled,
            title: None,
            notes: Vec::new(),
            slot: |tool, slot| act(QueueAct::Slot(tool, slot)),
            external: act(QueueAct::External),
        };
        y += print_setup::box_card(ui, s, &card, Rect::new(r.x, y, r.w, 0.0)) + GAP;
    }
    for text in short_texts(s, e) {
        y += print_setup::note(ui, r.x, y, r.w, &text, Tone::Warn, true) + GAP;
    }
    y - GAP - (r.y - scroll)
}

/// The warnings for its short spools, for the copies and slots the page shows.
fn short_texts(s: &State, e: &Queued) -> Vec<String> {
    let queue: Queue = print_queue::queue(&s.printer).unwrap_or_default();
    let at = Place::Of(e.id.clone());
    let draft = Draft { meta: s.queue_meta(&e.file), slots: e.slots.clone(), copies: e.copies, at };
    let needs = print_queue::queue_needs(s, &queue, |file| s.queue_meta(file), Some(&draft)).draft.unwrap_or_default();
    needs.short.iter().map(|short| print_queue::short_text(short, e.copies, s.language())).collect()
}

/// "2 of 3".
fn place_text(place: usize, count: usize, language: Language) -> String {
    let text = i18n::text(language, "{place} of {count}");
    text.replace("{place}", &(place + 1).to_string()).replace("{count}", &count.to_string())
}

/// Place in queue, while there is another place, and Copies. Returns the card's height.
fn steps_card(ui: &mut Ui<Action>, s: &State, shown: &Shown, enabled: bool, r: Rect) -> f32 {
    let line = ui.theme.line;
    let language = s.language();
    let places = shown.count > 1;
    let h = STEP_ROW * if places { 2.0 } else { 1.0 };
    widgets::card(ui, Rect::new(r.x, r.y, r.w, h));
    let mut row = Rect::new(r.x, r.y, r.w, STEP_ROW);
    if places {
        let label = ui.tr("Place in queue");
        let value = place_text(shown.place, shown.count, language);
        let earlier = (Icon::ArrowUp, act(QueueAct::Place(true)), enabled && shown.place > 0);
        let later = (Icon::ArrowDown, act(QueueAct::Place(false)), enabled && shown.place + 1 < shown.count);
        step_row(ui, row, label, &value, earlier, later);
        row.y += STEP_ROW;
        ui.push(Step::Box { r: Rect::new(r.x, row.y, r.w, 1.0), radius: 0.0, fill: line, ring: None });
    }
    let copies = shown.entry.copies;
    let fewer = (Icon::Minus, act(QueueAct::Copies(false)), enabled && copies > 1);
    let more = (Icon::Plus, act(QueueAct::Copies(true)), enabled && copies < MAX_COPIES);
    step_row(ui, row, &queue_text::text(language, "copies", &[]), &copies.to_string(), fewer, more);
    h
}

/// A label, and at the right a value between two buttons that change it.
fn step_row(
    ui: &mut Ui<Action>,
    r: Rect,
    label: &str,
    value: &str,
    before: (Icon, Action, bool),
    after: (Icon, Action, bool),
) {
    let (ink, inset) = (ui.theme.ink, ui.theme.inset);
    let cy = r.center_y();
    let (w, h) = STEP_BUTTON;
    let after_r = Rect::new(r.right() - 12.0 - w, cy - h / 2.0, w, h);
    let field = Rect::new(after_r.x - 8.0 - STEP_FIELD, after_r.y, STEP_FIELD, h);
    let before_r = Rect::new(field.x - 8.0 - w, after_r.y, w, h);
    for (b, (icon, action, can)) in [(before_r, before), (after_r, after)] {
        widgets::button(ui, b, ButtonKind::Plain, Label::new("", 20.0).icon(icon, 20.0), action, can);
    }
    ui.push(Step::Box { r: field, radius: 12.0, fill: inset, ring: None });
    let style = TextStyle::new(17.0, BOLD);
    let value = ui.fit(value, &style, field.w - 8.0);
    let vw = ui.measure(&value, &style);
    widgets::text(ui, field.center_x() - vw / 2.0, cy - lh(17.0) / 2.0, lh(17.0), &value, style, ink);
    let x = r.x + 12.0;
    let label_style = TextStyle::new(16.0, BOLD);
    widgets::text_fit(ui, x, cy - lh(16.0) / 2.0, lh(16.0), label, label_style, ink, before_r.x - 12.0 - x);
}

/// `view.queue` of a fixture: `{"item": "<id>", "from": "home", "copies": 4, "removing": true, "scroll": 40}`, or with
/// only `scroll` the list's. `copies` is a number tapped and not reported yet.
pub fn from_fixture(v: &serde_json::Value) -> QueueView {
    let scroll = v["scroll"].as_f64().unwrap_or(0.0) as f32;
    let Some(id) = v["item"].as_str() else { return QueueView { item: None, scroll } };
    let from = if v["from"] == "home" { Tab::Home } else { Tab::Files };
    let copies = v["copies"].as_u64().map(|n| Tapped { value: n as u32, due: None, sent: Some(Instant::now()) });
    let item = Item { copies, removing: v["removing"] == true, scroll, ..Item::new(id, from) };
    QueueView { item: Some(item), scroll: 0.0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gfx::color::Theme;
    use crate::gfx::text::Fonts;
    use std::path::Path;

    fn load(name: &str) -> (State, View) {
        crate::fixture::load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)).unwrap()
    }

    /// The texts drawn, joined, and what can be touched.
    fn drawn(s: &State, draw: impl FnOnce(&mut Ui<Action>)) -> (String, Vec<Action>) {
        let (fonts, theme) = (Fonts::new(), Theme::dark(None));
        let mut ui: Ui<Action> = Ui::new(&fonts, &theme, None).language(s.language());
        draw(&mut ui);
        let frame = ui.finish();
        let texts: Vec<String> = frame
            .items
            .into_iter()
            .filter_map(|item| match item.step {
                Step::Text { text, .. } => Some(text),
                _ => None,
            })
            .collect();
        (texts.join("|"), frame.hits.into_iter().map(|(_, a)| a).collect())
    }

    fn page(name: &str) -> (String, Vec<Action>) {
        let (s, v) = load(name);
        let shown = shown(&s, &v).unwrap();
        drawn(&s, |ui| draw_item(ui, &s, v.queue.item.as_ref().unwrap(), &shown))
    }

    #[test]
    fn a_row_opens_its_print_and_says_what_is_short() {
        let (s, v) = load("queue.json");
        let (text, hits) = drawn(&s, |ui| draw(ui, &s, &v.queue));
        assert_eq!(hits, ["a1", "b2", "c3"].map(|id| act(QueueAct::Open(id.into()))));
        for want in ["5 prints · 7 h 52 m", "cable_clip|×3", "38 min · 14 g", "41 g| · |1C may run out"] {
            assert!(text.contains(want), "{want:?} in {text}");
        }
        let (s, v) = load("queue-empty.json");
        let (text, hits) = drawn(&s, |ui| draw(ui, &s, &v.queue));
        assert_eq!((text.as_str(), hits.len()), ("No prints in the queue.", 0));
    }

    #[test]
    fn a_scheduled_print_is_last_and_can_be_cancelled() {
        let (mut s, _) = load("queue-warnings.json");
        let view = QueueView { item: None, scroll: max_scroll(&s) };
        let (text, hits) = drawn(&s, |ui| draw(ui, &s, &view));
        assert!(text.contains(", then first in the queue"), "{text}");
        assert_eq!(hits.last(), Some(&Action::Schedule(ScheduleAct::Cancel)));
        assert!(visible_files(&s, &view).contains(&"cable_clip_x8.gcode".to_string()));
        // Nothing has printed since it was scheduled, so it still starts by itself.
        s.printer.merge(&serde_json::json!({"vo_print_schedule": {"joins_queue": false}}));
        let (text, _) = drawn(&s, |ui| draw(ui, &s, &view));
        assert!(text.contains("|Starts ") && !text.contains("first in the queue"), "{text}");
    }

    #[test]
    fn a_slot_without_its_filament_isnt_chosen() {
        let (s, v) = load("queue-item-missing.json");
        assert_eq!(chosen(&shown(&s, &v).unwrap().entry), BTreeMap::from([(0, 1)]));
        let (s, v) = load("queue-item-changed.json");
        assert!(chosen(&shown(&s, &v).unwrap().entry).is_empty(), "a file uploaded again may need others");
    }

    #[test]
    fn the_page_warns_for_the_copies_it_shows() {
        let (mut s, mut v) = load("queue-item.json");
        let texts = |s: &State, v: &View| short_texts(s, &shown(s, v).unwrap().entry);
        assert_eq!(texts(&s, &v), ["3 copies need 42 g. 1A has 31 g left, enough for 2."]);
        let copies = Tapped { value: 2, due: Some(Instant::now()), sent: None };
        v.queue.item.as_mut().unwrap().copies = Some(copies);
        assert!(texts(&s, &v).is_empty(), "as the number changes");
        s.printer.merge(&serde_json::json!({"vo_print_queue": {"entries": []}}));
        assert!(shown(&s, &v).is_none());
    }

    #[test]
    fn only_what_applies_can_be_touched() {
        let place = |hits: &[Action], earlier| hits.contains(&act(QueueAct::Place(earlier)));
        let (text, hits) = page("queue-item.json");
        assert!(text.contains("2 of 3") && place(&hits, true) && place(&hits, false));
        let (text, hits) = page("queue-item-missing.json");
        assert!(text.contains("1D is empty. Needs Polymaker PETG."), "{text}");
        assert!(!place(&hits, true) && place(&hits, false), "first already");
        assert!(!hits.contains(&act(QueueAct::Copies(false))) && hits.contains(&act(QueueAct::Copies(true))));
        let (text, hits) = page("queue-item-changed.json");
        assert!(!text.contains("Place in queue") && !place(&hits, false), "the only print");
        let (_, hits) = page("queue-item-box-off.json");
        assert!(hits.contains(&act(QueueAct::External)));
        assert!(!hits.iter().any(|a| matches!(a, Action::Queue(QueueAct::Slot(..)))));
        let (text, hits) = page("queue-item-gone.json");
        assert!(text.contains("The file was deleted.") && hits.is_empty(), "Remove was sent: {hits:?}");
    }
}
