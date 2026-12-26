//! WebAssembly entry points: a private table for one human, driven by the page.
//! Messages are the same JSON the server speaks over its WebSocket.

use crate::table::{Hello, Invite, Request, Table};
use std::{cell::RefCell, time::Duration};
use tokio::sync::mpsc::{channel, Receiver};

struct Solo {
    table: Table,
    id: u32,
    serial: u64,
    inbox: Receiver<String>,
    current: String,
}

thread_local! {
    static SOLO: RefCell<Option<Solo>> = const { RefCell::new(None) };
    static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn time(ms: f64) -> Duration {
    Duration::from_millis(ms.max(0.0) as u64)
}

/// Room for the page to write its next message into.
#[no_mangle]
pub extern "C" fn buffer(len: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        b.clear();
        b.resize(len, 0);
        b.as_mut_ptr()
    })
}

/// Start a table hosted by whoever's name is in the buffer.
#[no_mangle]
pub extern "C" fn start(seed: f64, now: f64) {
    let name = BUFFER.with_borrow(|b| String::from_utf8_lossy(b).into_owned());
    let mut bytes = [0u8; 32];
    bytes[..8].copy_from_slice(&seed.to_bits().to_le_bytes());
    let mut table = Table::new("solo".into(), Invite::default(), bytes);
    let (tx, inbox) = channel(512);
    let hello = Hello { name, host_key: "solo".into(), ..Default::default() };
    if let Ok((id, serial)) = table.join(hello, tx, time(now)) {
        SOLO.set(Some(Solo { table, id, serial, inbox, current: String::new() }));
    }
}

/// Handle the request in the buffer.
#[no_mangle]
pub extern "C" fn send(now: f64) {
    let request = BUFFER.with_borrow(|b| serde_json::from_slice::<Request>(b));
    SOLO.with_borrow_mut(|s| {
        if let (Some(s), Ok(r)) = (s, request) {
            s.table.handle(s.id, s.serial, r, time(now));
        }
    });
}

#[no_mangle]
pub extern "C" fn tick(now: f64) {
    SOLO.with_borrow_mut(|s| {
        if let Some(s) = s {
            s.table.tick(time(now));
        }
    });
}

/// Move to the next message for the page and return its length, or 0 if there is none.
#[no_mangle]
pub extern "C" fn receive() -> usize {
    SOLO.with_borrow_mut(|s| {
        let Some(s) = s else { return 0 };
        s.current = s.inbox.try_recv().unwrap_or_default();
        s.current.len()
    })
}

#[no_mangle]
pub extern "C" fn message() -> *const u8 {
    SOLO.with_borrow(|s| s.as_ref().map_or(std::ptr::null(), |s| s.current.as_ptr()))
}
