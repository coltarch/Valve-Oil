//! The shared copy of the temperature presets, whose own list Moonraker's database holds.

use serde_json::Value;

use super::owner::{Answer, Owner, Refused};

pub struct Presets;

impl Presets {
    pub fn new() -> Presets {
        Presets
    }
}

const NOT_KEPT: &str = "Temperature presets aren't shared yet.";

impl Owner for Presets {
    fn changes(&self, _log: Option<&str>, _after: u64, _limit: usize) -> Answer {
        Err(Refused::new(409, NOT_KEPT))
    }

    fn take(&self, _from: &str, _changes: Value) -> Answer {
        Err(Refused::new(409, NOT_KEPT))
    }

    fn questions(&self) -> Answer {
        Err(Refused::new(409, NOT_KEPT))
    }

    fn answer(&self, _body: &Value) -> Answer {
        Err(Refused::new(409, NOT_KEPT))
    }
}
