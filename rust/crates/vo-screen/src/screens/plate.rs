//! The question whether the build plate is clear before a queued print, its backup page, and the wait for the last
//! print's timelapse (mockups `queue-plate`, `queue-plate-*`, and `queue-backup`).

/// A touch on the question, or on Home's next print, which opens it.
#[derive(Clone, Debug, PartialEq)]
pub enum PlateAct {
    /// Ask again, from Home's next print.
    Ask,
}
