//! The `events` WebSocket, which sends the pages and the VO screen the state at each change, and alerts as they come.

use std::io::Write;
use std::net::{Shutdown, TcpStream};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};
use vo_common::{clock, pyjson};
use vo_http::websocket::{self, Connection};

/// The pages that may listen at once.
const MAX_PAGES: usize = 32;
/// The messages a page may fall behind by before it is dropped.
const WAITING: usize = 64;
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// Nginx gives up a connection that says nothing for 60 seconds.
const PING_SECONDS: f64 = 25.0;
const MAX_MESSAGE: u64 = 4096;

type Frame = Arc<Vec<u8>>;

struct Page {
    id: u64,
    messages: SyncSender<Frame>,
    stream: TcpStream,
}

#[derive(Default)]
struct Pages {
    pages: Vec<Page>,
    next: u64,
    /// The state last sent.
    state: Value,
}

#[derive(Default)]
pub struct Hub(Mutex<Pages>);

fn frame(message: &Value) -> Frame {
    Arc::new(websocket::frame(websocket::OP_TEXT, pyjson::dumps(message).as_bytes()))
}

impl Pages {
    fn send(&mut self, message: &Value) {
        if self.pages.is_empty() {
            return;
        }
        let frame = frame(message);
        self.pages.retain(|page| {
            let kept = page.messages.try_send(Arc::clone(&frame)).is_ok();
            if !kept {
                let _ = page.stream.shutdown(Shutdown::Both);
            }
            kept
        });
    }
}

impl Hub {
    fn lock(&self) -> MutexGuard<'_, Pages> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Send the state `made` gives when it isn't what was sent last. It is made here, so an earlier one is never sent
    /// after a later one.
    pub fn state(&self, made: impl FnOnce() -> Value) {
        let mut pages = self.lock();
        let state = made();
        if pages.state != state {
            pages.send(&json!({"type": "state", "state": state}));
            pages.state = state;
        }
    }

    pub fn alert(&self, alert: &Value) {
        self.lock().send(&json!({"type": "alert", "alert": alert}));
    }

    /// Serve a page until it leaves, starting with the state and alerts `first` gives.
    pub fn serve(&self, mut connection: Connection, first: impl FnOnce() -> (Value, Vec<Value>)) {
        let (Ok(mut writer), Ok(stream)) = (connection.stream.try_clone(), connection.stream.try_clone()) else {
            return;
        };
        let _ = writer.set_write_timeout(Some(WRITE_TIMEOUT));
        let (messages, waiting) = sync_channel::<Frame>(WAITING);
        let id = {
            let mut pages = self.lock();
            if pages.pages.len() >= MAX_PAGES {
                return;
            }
            // Made while no other state can be sent, so a page never gets an earlier one after a later one.
            let (state, alerts) = first();
            let _ = messages.try_send(frame(&json!({"type": "state", "state": state})));
            for alert in alerts.iter().take(WAITING / 2) {
                let _ = messages.try_send(frame(&json!({"type": "alert", "alert": alert})));
            }
            pages.next += 1;
            let id = pages.next;
            pages.pages.push(Page {
                id,
                messages: messages.clone(),
                stream,
            });
            id
        };
        let writing = std::thread::spawn(move || {
            loop {
                let message = match waiting.recv_timeout(clock::seconds(PING_SECONDS)) {
                    Ok(message) => message,
                    Err(RecvTimeoutError::Timeout) => Arc::new(websocket::frame(websocket::OP_PING, b"")),
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                if writer.write_all(&message).is_err() {
                    break;
                }
            }
            // Ends the reading too.
            let _ = writer.shutdown(Shutdown::Both);
        });
        while let Ok((opcode, payload)) = connection.read_message(MAX_MESSAGE) {
            let answer = match opcode {
                websocket::OP_PING => websocket::OP_PONG,
                websocket::OP_CLOSE => websocket::OP_CLOSE,
                _ => continue,
            };
            let sent = messages.try_send(Arc::new(websocket::frame(answer, &payload)));
            if sent.is_err() || opcode == websocket::OP_CLOSE {
                break;
            }
        }
        self.lock().pages.retain(|page| page.id != id);
        drop(messages);
        let _ = writing.join();
    }
}
