# Open Liar's Dice

Liar's dice for 2–6 players in the browser, with bots and a lot of house rules. One person runs a small program; everyone else opens a link on a phone or computer. Nobody else installs anything.

The table is 3D: green velvet, a wooden rail, leather cups and bone dice, drawn with three.js. Your dice stay under your cup: press it (or Space) to tip it up and peek underneath, press again to cover them, or hold for a quick look. A card shields them while you peek. It adapts to phones and desktops, draws only while something is moving, and lowers its own resolution on slow machines. Devices without WebGL get a flat table instead, and anyone can switch to it under Menu > Use simple graphics.

## Hosting

1. Run `open-liars-dice.exe` (Windows) or `./open-liars-dice` (Linux). Your browser opens as the host.
2. Friends on your home network can use the link shown in the lobby.
3. For friends elsewhere, forward TCP port 8080 on your router to your computer. Then type your public IP address into the lobby to get a link for them.
4. Pick a preset or change the rules, add bots if you like, and start.

If the port can't be reached from outside, your provider may be sharing one public address between customers (CGNAT). Tailscale or a Cloudflare tunnel gets around that.

| Option | |
|---|---|
| `--port 9000` | Use another port |
| `--password "text"` | Set the table password instead of a random one |
| `--no-password` | Anyone with the link can sit down |
| `--no-open` | Don't open the browser |

The connection is plain HTTP, so don't reuse a real password. Players you invite can see your public IP address. Keep the host link (the one with `#host=`) to yourself, because it controls the table.

## Playing

Bid on how many dice across the whole table show a number. Each bid must be higher than the last: more dice, or the same number of dice with a higher number. If you don't believe a bid, call it. Red pips mark whatever is wild.

Keys on a computer: `1`–`6` pick a number, arrows change the amount, `Enter` bids, `L` calls liar, `S` calls spot on.

If you refresh or drop out, your seat is kept. After 20 seconds a bot plays your turns until you're back.

## House rules

- **Dice and wilds:** 1–8 dice each. Wild ones can be on, off, or on until someone bids ones. Bids on ones can be half price, as in Perudo.
- **Bidding:** by default, adding dice lets you switch to any number. With climbing bids, neither the number nor the quantity can go down.
- **Calling:** lose one die or the amount you were off by, spot-on calls with or without a reward, rising stakes, and last-stand rounds.
- **Show and reroll:** put some dice in the open as you bid and reroll the rest.
- **Trick cards:** Peek, Reroll, Loaded die, Shield, Reverse and Pass. You choose which are in the deck.
- **Round twists:** eight surprise rules that each last one round. You choose which can happen.
- **Table:** turn timer, bot skill, and an odds helper for beginners.

You can save your own set as "My rules".

## Building

With [Rust](https://rustup.rs): `cargo run --release`. Tests: `cargo test --release`.

Release builds from Linux (needs `mingw-w64` and `musl-tools`):

    rustup target add x86_64-pc-windows-gnu x86_64-unknown-linux-musl
    cargo build --release --target x86_64-pc-windows-gnu
    cargo build --release --target x86_64-unknown-linux-musl

Single-file solo version (bots only, no server):

    rustup target add wasm32-unknown-unknown
    cargo rustc --lib --crate-type cdylib --profile wasm --target wasm32-unknown-unknown
    node tools/build-solo.mjs target/wasm32-unknown-unknown/wasm/liars.wasm solo.html

## Layout

- `src/game.rs` rules engine, `src/rules.rs` options and presets, `src/bot.rs` bots
- `src/table.rs` seats, lobby and timing, `src/main.rs` the web server, `src/solo.rs` the in-browser build
- `web/` the page; it's built into the executable. `scene.js` is the 3D table, `app.js` everything else
- `web/vendor/three.js` the parts of three.js the table uses, packed by the command in `tools/three-entry.mjs`

The server rolls the dice and sends each player only what they're allowed to see. Bots get the same limited view. The bundled fonts, Caprasimo and Figtree, are under the SIL Open Font License (see `web/fonts`), and three.js is under the MIT License (see `web/vendor`).
