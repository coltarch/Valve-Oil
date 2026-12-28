//! The queue: Prints' Queue tab, and a queued print's page (mockups `queue`, `queue-item`, and `queue-add`).

/// A touch on the queue, or one elsewhere that opens it.
#[derive(Clone, Debug, PartialEq)]
pub enum QueueAct {
    /// Prints on its Queue tab, from Home.
    Show,
    /// Choose the slots of this entry again, in the print options.
    Choose(String),
}
