//! The app's side of the build plate question (`screens::plate`).

use super::App;
use crate::screens::plate::PlateAct;

impl App {
    pub(super) fn plate_act(&mut self, act: PlateAct) {
        match act {
            PlateAct::Ask => {}
        }
    }
}
