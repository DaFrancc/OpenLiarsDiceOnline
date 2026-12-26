//! One table: who is sitting at it, the lobby, and everything that depends on the clock.

use crate::bot::{self, Style, CAST, STAND_IN};
use crate::game::{Action, Game, GameView, Id, Phase};
use crate::rules::*;
use rand::{rngs::StdRng, seq::IndexedRandom, Rng, SeedableRng};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::sync::mpsc::Sender;

/// Time since the server started. A plain duration, because browsers have no `Instant`.
pub type Moment = Duration;

/// How long a dropped player has before a bot plays their turns.
const GRACE: Duration = Duration::from_secs(20);
const REVEAL: Duration = Duration::from_secs(14);
const REVEAL_BOTS_ONLY: Duration = Duration::from_secs(6);
const MAX_MEMBERS: usize = 30;

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
pub struct Hello {
    pub token: String,
    pub host_key: String,
    pub name: String,
    pub password: String,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Request {
    Rules { rules: Rules },
    AddBot,
    Remove { id: Id },
    Start,
    Act { action: Action },
    Ready,
    ToLobby,
    Chat { text: String },
    Leave,
}

#[derive(Clone, Serialize, Debug, Default)]
pub struct Invite {
    pub password: String,
    pub port: u16,
    pub lan: Option<String>,
}

pub struct Link {
    pub serial: u64,
    pub tx: Sender<String>,
}

pub struct Member {
    pub id: Id,
    pub name: String,
    pub is_host: bool,
    pub seated: bool,
    token: String,
    color: u8,
    bot: Option<Style>,
    /// A bot sitting in for someone who left for good; gone at the next lobby.
    stand_in: bool,
    link: Option<Link>,
    gone_since: Option<Moment>,
    ready: bool,
}

#[derive(Clone, Serialize)]
struct Line {
    name: String,
    color: u8,
    text: String,
}

#[derive(Serialize)]
struct MemberView<'a> {
    id: Id,
    name: &'a str,
    color: u8,
    bot: bool,
    host: bool,
    seated: bool,
    connected: bool,
    ready: bool,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Reply<'a> {
    Welcome {
        id: Id,
        token: &'a str,
        presets: Vec<Preset>,
    },
    State {
        you: Id,
        host: bool,
        members: &'a [MemberView<'a>],
        rules: &'a Rules,
        game: Option<GameView>,
        /// Milliseconds left on the turn or the reveal.
        remaining: Option<u64>,
        paused: bool,
        chat: &'a VecDeque<Line>,
        invite: Option<&'a Invite>,
    },
    Error {
        text: &'a str,
    },
    Bye {
        text: &'a str,
    },
}

fn json(r: &Reply) -> String {
    serde_json::to_string(r).expect("replies serialize")
}
pub fn bye(text: &str) -> String {
    json(&Reply::Bye { text })
}

pub struct Table {
    pub members: Vec<Member>,
    pub rules: Rules,
    pub game: Option<Game>,
    host_key: String,
    invite: Invite,
    chat: VecDeque<Line>,
    next_id: Id,
    next_serial: u64,
    /// When the current bot moves, or the reveal ends.
    act_at: Option<Moment>,
    /// When the current human runs out of time.
    deadline: Option<Moment>,
    turn_key: (u32, Id, usize),
    paused: bool,
    rng: StdRng,
}

/// Trim, drop control and direction-changing characters, and cap the length.
fn clean(s: &str, max: usize) -> String {
    let kept: String = s
        .chars()
        .filter(|c| !c.is_control() && !matches!(*c as u32, 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F | 0xFEFF))
        .take(max)
        .collect();
    kept.trim().to_string()
}

impl Table {
    pub fn new(host_key: String, invite: Invite, seed: [u8; 32]) -> Self {
        Table {
            members: vec![],
            rules: Rules::default(),
            game: None,
            host_key,
            invite,
            chat: VecDeque::new(),
            next_id: 1,
            next_serial: 1,
            act_at: None,
            deadline: None,
            turn_key: (0, 0, 0),
            paused: false,
            rng: StdRng::from_seed(seed),
        }
    }

    fn seated(&self) -> usize {
        self.members.iter().filter(|m| m.seated).count()
    }

    fn free_color(&self) -> u8 {
        (0..).find(|c| self.members.iter().all(|m| m.color != *c)).unwrap()
    }

    fn unique_name(&self, wanted: &str) -> String {
        let base = clean(wanted, 16);
        let base = if base.is_empty() { "Player".to_string() } else { base };
        let taken = |n: &str| self.members.iter().any(|m| m.name.eq_ignore_ascii_case(n));
        if !taken(&base) {
            return base;
        }
        (2..).map(|i| format!("{base} {i}")).find(|n| !taken(n)).unwrap()
    }

    fn add(&mut self, name: String, bot: Option<Style>, is_host: bool) -> usize {
        let id = self.next_id;
        self.next_id += 1;
        let m = Member {
            id,
            name,
            is_host,
            seated: self.game.is_none() && self.seated() < MAX_PLAYERS,
            token: format!("{:032x}", self.rng.random::<u128>()),
            color: self.free_color(),
            bot,
            stand_in: false,
            link: None,
            gone_since: None,
            ready: false,
        };
        self.members.push(m);
        self.members.len() - 1
    }

    /// Whether this hello would be let in, without changing anything.
    pub fn admits(&self, h: &Hello) -> bool {
        self.invite.password.is_empty()
            || h.password.trim().eq_ignore_ascii_case(&self.invite.password)
            || h.host_key == self.host_key
            || self.by_token(&h.token).is_some()
    }

    fn by_token(&self, token: &str) -> Option<usize> {
        self.members.iter().position(|m| m.bot.is_none() && m.token == token)
    }

    pub fn join(&mut self, h: Hello, tx: Sender<String>, now: Moment) -> Result<(Id, u64), String> {
        let hosting = h.host_key == self.host_key;
        let found = if hosting {
            self.members.iter().position(|m| m.is_host)
        } else {
            self.by_token(&h.token)
        };
        let i = match found {
            Some(i) => i,
            None => {
                if !self.admits(&h) {
                    return Err("That password isn't right.".into());
                }
                if self.members.len() >= MAX_MEMBERS {
                    return Err("The table is full.".into());
                }
                if clean(&h.name, 16).is_empty() {
                    return Err("Pick a name first.".into());
                }
                let name = self.unique_name(&h.name);
                self.add(name, None, hosting)
            }
        };
        let serial = self.next_serial;
        self.next_serial += 1;
        let m = &mut self.members[i];
        if let Some(old) = m.link.replace(Link { serial, tx }) {
            let _ = old.tx.try_send(bye("You opened the table somewhere else."));
        }
        m.gone_since = None;
        let hello = json(&Reply::Welcome { id: m.id, token: &m.token, presets: presets() });
        let _ = m.link.as_ref().unwrap().tx.try_send(hello);
        let id = m.id;
        if self.paused {
            self.paused = false;
            self.turn_key = (0, 0, 0);
            self.schedule(now);
        }
        self.broadcast(now);
        Ok((id, serial))
    }

    /// A connection closed. Ignored if that player has already reconnected.
    pub fn drop_link(&mut self, id: Id, serial: u64, now: Moment) {
        if let Some(m) = self.members.iter_mut().find(|m| m.id == id) {
            if m.link.as_ref().is_some_and(|l| l.serial == serial) {
                m.link = None;
                m.gone_since = Some(now);
                self.broadcast(now);
            }
        }
    }

    pub fn handle(&mut self, id: Id, serial: u64, req: Request, now: Moment) {
        let Some(i) = self
            .members
            .iter()
            .position(|m| m.id == id && m.link.as_ref().is_some_and(|l| l.serial == serial))
        else {
            return;
        };
        if let Err(text) = self.request(i, req, now) {
            if let Some(l) = &self.members[i].link {
                let _ = l.tx.try_send(json(&Reply::Error { text: &text }));
            }
        }
        self.broadcast(now);
    }

    fn request(&mut self, i: usize, req: Request, now: Moment) -> Result<(), String> {
        let host = self.members[i].is_host;
        let id = self.members[i].id;
        let host_only = || if host { Ok(()) } else { Err("Only the host can do that.".to_string()) };
        let in_lobby = self.game.is_none();
        match req {
            Request::Chat { text } => {
                let text = clean(&text, 200);
                if !text.is_empty() {
                    let m = &self.members[i];
                    self.chat.push_back(Line { name: m.name.clone(), color: m.color, text });
                    if self.chat.len() > 50 {
                        self.chat.pop_front();
                    }
                }
            }
            Request::Rules { rules } => {
                host_only()?;
                if !in_lobby {
                    return Err("Rules can only change between games.".into());
                }
                self.rules = rules.sanitize();
            }
            Request::AddBot => {
                host_only()?;
                if !in_lobby {
                    return Err("Bots can only join between games.".into());
                }
                if self.seated() >= MAX_PLAYERS {
                    return Err(format!("The table seats {MAX_PLAYERS}."));
                }
                let free: Vec<_> =
                    CAST.iter().filter(|c| self.members.iter().all(|m| m.name != c.0)).collect();
                let (name, style) = *free.choose(&mut self.rng).copied().unwrap_or(&CAST[0]);
                let name = self.unique_name(name);
                self.add(name, Some(style), false);
            }
            Request::Remove { id: who } => {
                host_only()?;
                if who == id {
                    return Err("You can't remove yourself.".into());
                }
                self.remove(who, "The host removed you from the table.");
                self.seat_waiting();
                self.schedule(now);
            }
            Request::Leave => {
                if host {
                    return Err("The host can't leave. Close the server to end the table.".into());
                }
                self.remove(id, "You left the table.");
                self.seat_waiting();
                self.schedule(now);
            }
            Request::Start => {
                host_only()?;
                if self.game.as_ref().is_some_and(|g| g.phase != Phase::Over) {
                    return Err("A game is already running.".into());
                }
                self.to_lobby();
                if self.seated() < 2 {
                    return Err("You need at least two players. Add a bot or invite someone.".into());
                }
                let people =
                    self.members.iter().filter(|m| m.seated).map(|m| (m.id, m.name.clone())).collect();
                self.game = Some(Game::new(self.rules.clone(), people, self.rng.random()));
                self.turn_key = (0, 0, 0);
                self.schedule(now);
            }
            Request::ToLobby => {
                host_only()?;
                self.to_lobby();
            }
            Request::Act { action } => {
                let g = self.game.as_mut().ok_or("There's no game running.")?;
                g.act(id, action)?;
                self.schedule(now);
            }
            Request::Ready => {
                self.members[i].ready = true;
                self.tick_reveal(now);
            }
        }
        Ok(())
    }

    fn remove(&mut self, who: Id, why: &str) {
        let Some(i) = self.members.iter().position(|m| m.id == who) else { return };
        let playing = self.game.as_ref().is_some_and(|g| g.players.iter().any(|p| p.id == who));
        if let Some(l) = self.members[i].link.take() {
            let _ = l.tx.try_send(bye(why));
        }
        if playing {
            let m = &mut self.members[i];
            m.bot.get_or_insert(STAND_IN);
            m.stand_in = true;
            m.gone_since = None;
        } else {
            self.members.remove(i);
        }
    }

    fn seat_waiting(&mut self) {
        if self.game.is_some() {
            return;
        }
        let mut free = MAX_PLAYERS - self.seated();
        for m in self.members.iter_mut().filter(|m| !m.seated) {
            if free > 0 {
                m.seated = true;
                free -= 1;
            }
        }
    }

    fn to_lobby(&mut self) {
        self.game = None;
        self.act_at = None;
        self.deadline = None;
        self.members.retain(|m| !m.stand_in);
        self.seat_waiting();
    }

    /// Work out what happens next, after anything has changed.
    fn schedule(&mut self, now: Moment) {
        let Some(g) = &self.game else { return };
        match g.phase {
            Phase::Bidding => {
                let who = g.current();
                let key = (g.round, who, g.bids.len());
                let new_turn = key != self.turn_key;
                self.turn_key = key;
                let is_bot = self.members.iter().any(|m| m.id == who && m.bot.is_some());
                self.act_at = is_bot.then(|| {
                    // A new round waits for the dice to land.
                    let settle = if g.bids.is_empty() { 1200 } else { 0 };
                    now + Duration::from_millis(settle + self.rng.random_range(1100..2600))
                });
                if is_bot {
                    self.deadline = None;
                } else if new_turn {
                    let secs = self.rules.turn_secs as u64;
                    self.deadline = (secs > 0).then(|| now + Duration::from_secs(secs));
                }
            }
            Phase::Reveal => {
                if self.turn_key != (g.round, 0, usize::MAX) {
                    self.turn_key = (g.round, 0, usize::MAX);
                    self.deadline = None;
                    let watched = self.waiting_for().next().is_some();
                    self.members.iter_mut().for_each(|m| m.ready = false);
                    self.act_at = Some(now + if watched { REVEAL } else { REVEAL_BOTS_ONLY });
                }
            }
            Phase::Over => {
                self.act_at = None;
                self.deadline = None;
            }
        }
    }

    /// Connected humans still in the game: the ones a reveal waits for.
    fn waiting_for(&self) -> impl Iterator<Item = &Member> {
        let alive: Vec<Id> = self.game.iter().flat_map(|g| &g.players).filter(|p| p.count > 0).map(|p| p.id).collect();
        self.members.iter().filter(move |m| m.link.is_some() && alive.contains(&m.id))
    }

    fn tick_reveal(&mut self, now: Moment) -> bool {
        if self.game.as_ref().is_none_or(|g| g.phase != Phase::Reveal) {
            return false;
        }
        let all_ready = self.waiting_for().next().is_some() && self.waiting_for().all(|m| m.ready);
        if all_ready || self.act_at.is_some_and(|t| now >= t) {
            self.game.as_mut().unwrap().next_round();
            self.schedule(now);
            return true;
        }
        false
    }

    /// Called several times a second. Returns true if anything changed.
    pub fn tick(&mut self, now: Moment) -> bool {
        let gone = |m: &Member| m.gone_since.is_some_and(|t| now >= t + GRACE);
        let before = self.members.len();
        let players: Vec<Id> = self.game.iter().flat_map(|g| &g.players).map(|p| p.id).collect();
        self.members.retain(|m| m.is_host || players.contains(&m.id) || !gone(m));
        let mut changed = self.members.len() != before;
        if changed {
            self.seat_waiting();
        }
        // With nobody watching, hold everything where it is.
        if self.game.is_some() && self.members.iter().all(|m| m.link.is_none()) {
            self.paused = true;
        }
        if !self.paused {
            changed |= self.tick_game(now);
        }
        if changed {
            self.broadcast(now);
        }
        changed
    }

    fn tick_game(&mut self, now: Moment) -> bool {
        let Some(g) = &self.game else { return false };
        if g.phase == Phase::Reveal {
            return self.tick_reveal(now);
        }
        if g.phase == Phase::Over {
            return false;
        }
        let who = g.current();
        let Some(m) = self.members.iter().find(|m| m.id == who) else { return false };
        let away = m.gone_since.is_some_and(|t| now >= t + GRACE);
        let late = self.deadline.is_some_and(|t| now >= t);
        let due = self.act_at.is_some_and(|t| now >= t);
        if !(due || away || late) {
            return false;
        }
        let style = m.bot.unwrap_or(STAND_IN);
        let mut view = g.view(Some(who));
        if m.bot.is_none() {
            // Never spend an absent player's cards.
            view.cards.clear();
        }
        let action = bot::decide(&view, style, self.rules.bot_level, &mut self.rng);
        let g = self.game.as_mut().unwrap();
        if let Err(e) = g.act(who, action) {
            // Unreachable as far as the tests know; make sure a game can't hang regardless.
            eprintln!("bot tried something illegal: {e}");
            let fallback = (1..=FACES).find_map(|f| g.min_bid(f).map(|qty| Action::Bid { qty, face: f, show: vec![] }));
            let _ = g.act(who, fallback.unwrap_or(Action::Call));
        }
        self.schedule(now);
        true
    }

    fn broadcast(&mut self, now: Moment) {
        let members: Vec<MemberView> = self
            .members
            .iter()
            .map(|m| MemberView {
                id: m.id,
                name: &m.name,
                color: m.color,
                bot: m.bot.is_some(),
                host: m.is_host,
                seated: m.seated,
                connected: m.bot.is_some() || m.link.is_some(),
                ready: m.ready,
            })
            .collect();
        let reveal = self.game.as_ref().is_some_and(|g| g.phase == Phase::Reveal);
        let until = if reveal { self.act_at } else { self.deadline };
        let remaining = until.map(|t| t.saturating_sub(now).as_millis() as u64);
        let mut stuck = vec![];
        for m in &self.members {
            let Some(l) = &m.link else { continue };
            let state = json(&Reply::State {
                you: m.id,
                host: m.is_host,
                members: &members,
                rules: &self.rules,
                game: self.game.as_ref().map(|g| g.view(Some(m.id))),
                remaining,
                paused: self.paused,
                chat: &self.chat,
                invite: m.is_host.then_some(&self.invite),
            });
            if l.tx.try_send(state).is_err() {
                stuck.push(m.id);
            }
        }
        // A client that can't keep up is dropped and will reconnect to a fresh state.
        for m in self.members.iter_mut().filter(|m| stuck.contains(&m.id)) {
            m.link = None;
            m.gone_since = Some(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use tokio::sync::mpsc::{channel, Receiver};

    struct Client {
        id: Id,
        serial: u64,
        token: String,
        rx: Receiver<String>,
    }
    impl Client {
        fn last(&mut self) -> Value {
            let mut last = Value::Null;
            while let Ok(s) = self.rx.try_recv() {
                last = serde_json::from_str(&s).unwrap();
            }
            last
        }
    }
    fn table() -> Table {
        Table::new("KEY".into(), Invite { password: "pw".into(), port: 1, lan: None }, [3; 32])
    }
    fn enter(t: &mut Table, h: Hello, now: Moment) -> Client {
        let (tx, rx) = channel(512);
        let (id, serial) = t.join(h, tx, now).unwrap();
        let mut c = Client { id, serial, token: String::new(), rx };
        let w: Value = serde_json::from_str(&c.rx.try_recv().unwrap()).unwrap();
        c.token = w["token"].as_str().unwrap().into();
        c
    }
    fn host(t: &mut Table, now: Moment) -> Client {
        enter(t, Hello { host_key: "KEY".into(), name: "Hal".into(), ..Default::default() }, now)
    }
    fn guest(t: &mut Table, name: &str, now: Moment) -> Client {
        enter(t, Hello { password: "PW ".into(), name: name.into(), ..Default::default() }, now)
    }
    fn send(t: &mut Table, c: &Client, r: Request, now: Moment) {
        t.handle(c.id, c.serial, r, now);
    }

    #[test]
    fn password_host_and_names() {
        let now = Moment::ZERO;
        let mut t = table();
        let (tx, _rx) = channel(8);
        let bad = Hello { password: "no".into(), name: "x".into(), ..Default::default() };
        assert!(t.join(bad, tx, now).is_err());
        let h = host(&mut t, now);
        let mut a = guest(&mut t, "Ann", now);
        let b = guest(&mut t, "ann\u{202e}\n", now);
        assert_eq!(t.members[2].name, "ann 2");
        send(&mut t, &a, Request::Start, now);
        assert!(t.game.is_none(), "guests can't start");
        assert!(a.last()["invite"].is_null(), "guests don't get the invite details");
        send(&mut t, &h, Request::Remove { id: b.id }, now);
        assert_eq!(t.members.len(), 2);
        let (tx, _rx) = channel(8);
        let back = Hello { token: b.token.clone(), name: "ann".into(), ..Default::default() };
        assert!(t.join(back, tx, now).is_err(), "a removed player's token is dead");
    }

    #[test]
    fn reconnecting_keeps_the_seat() {
        let now = Moment::ZERO;
        let mut t = table();
        let h = host(&mut t, now);
        let a = guest(&mut t, "Ann", now);
        send(&mut t, &h, Request::Start, now);
        t.drop_link(a.id, a.serial, now);
        let again = enter(&mut t, Hello { token: a.token.clone(), ..Default::default() }, now);
        assert_eq!((again.id, t.members.len()), (a.id, 2));
        t.drop_link(a.id, a.serial, now);
        assert!(t.members[1].link.is_some(), "a stale disconnect is ignored");
        send(&mut t, &a, Request::Leave, now);
        assert!(t.members[1].bot.is_none(), "a stale connection can't act");
    }

    #[test]
    fn a_whole_game_with_an_absent_player() {
        let mut now = Moment::ZERO;
        let mut t = table();
        let mut h = host(&mut t, now);
        let a = guest(&mut t, "Ann", now);
        for _ in 0..3 {
            send(&mut t, &h, Request::AddBot, now);
        }
        send(&mut t, &h, Request::Rules { rules: presets().pop().unwrap().rules }, now);
        send(&mut t, &h, Request::Start, now);
        t.drop_link(a.id, a.serial, now);
        // The host never moves either, so their turns time out.
        for _ in 0..200_000 {
            now += Duration::from_millis(500);
            t.tick(now);
            if t.game.as_ref().unwrap().phase == Phase::Over {
                break;
            }
        }
        assert_eq!(h.last()["game"]["phase"], "over");
        let late = guest(&mut t, "Zed", now);
        assert!(!t.members.last().unwrap().seated, "latecomers watch");
        send(&mut t, &h, Request::ToLobby, now);
        t.tick(now);
        assert!(t.members.iter().any(|m| m.id == late.id && m.seated));
        assert!(t.members.iter().all(|m| m.id != a.id), "long-gone players lose their seat");
    }

    #[test]
    fn leaving_mid_game_hands_over_to_a_bot() {
        let now = Moment::ZERO;
        let mut t = table();
        let h = host(&mut t, now);
        let a = guest(&mut t, "Ann", now);
        send(&mut t, &h, Request::Start, now);
        send(&mut t, &a, Request::Leave, now);
        assert!(t.members[1].bot.is_some());
        assert_eq!(t.members[1].name, "Ann");
        send(&mut t, &h, Request::ToLobby, now);
        assert_eq!(t.members.len(), 1);
    }

    #[test]
    fn an_empty_table_pauses() {
        let mut now = Moment::ZERO;
        let mut t = table();
        let h = host(&mut t, now);
        send(&mut t, &h, Request::AddBot, now);
        send(&mut t, &h, Request::Start, now);
        t.drop_link(h.id, h.serial, now);
        t.tick(now);
        now += Duration::from_secs(3600);
        let log = t.game.as_ref().unwrap().log.len();
        t.tick(now);
        assert_eq!(t.game.as_ref().unwrap().log.len(), log);
        host(&mut t, now);
        t.tick(now);
        assert_eq!(t.game.as_ref().unwrap().log.len(), log, "the clock restarts on return");
        assert!(!t.paused);
    }

    #[test]
    fn seats_are_limited() {
        let now = Moment::ZERO;
        let mut t = table();
        let h = host(&mut t, now);
        for _ in 0..9 {
            send(&mut t, &h, Request::AddBot, now);
        }
        assert_eq!(t.members.len(), MAX_PLAYERS);
        guest(&mut t, "Ann", now);
        assert!(!t.members[6].seated);
        let bot = t.members[1].id;
        send(&mut t, &h, Request::Remove { id: bot }, now);
        assert!(t.members[5].seated, "a watcher takes the free seat");
    }

    #[test]
    fn requests_parse() {
        for s in [
            r#"{"type":"act","action":{"type":"bid","qty":2,"face":3}}"#,
            r#"{"type":"act","action":{"type":"card","card":"peek","target":2}}"#,
            r#"{"type":"rules","rules":{"starting_dice":200,"twists":"always"}}"#,
        ] {
            serde_json::from_str::<Request>(s).unwrap();
        }
    }
}
