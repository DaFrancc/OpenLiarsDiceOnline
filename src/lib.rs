//! The game, its bots and the table, shared by the server and the in-browser solo build.

pub mod bot;
pub mod game;
pub mod rules;
#[cfg(target_family = "wasm")]
mod solo;
pub mod table;
