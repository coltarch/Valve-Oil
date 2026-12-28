//! The app's side of the queue's page (`screens::queue`).

use super::App;
use crate::screens::queue::QueueAct;

impl App {
    pub(super) fn queue_act(&mut self, act: QueueAct) {
        match act {
            QueueAct::Show => {}
            QueueAct::Choose(_) => {}
        }
    }
}
