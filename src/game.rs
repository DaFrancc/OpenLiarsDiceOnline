//! The game itself: a pure state machine with no networking or clocks.

use crate::rules::*;
use rand::{rngs::StdRng, seq::IndexedRandom, Rng, SeedableRng};
use serde::{Deserialize, Serialize};

pub type Id = u32;
const HAND_LIMIT: usize = 5;
const LOG_LIMIT: usize = 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Die {
    pub face: u8,
    /// Face up for everyone.
    pub shown: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bid {
    pub qty: u8,
    pub face: u8,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlacedBid {
    pub by: Id,
    pub qty: u8,
    pub face: u8,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    Bid {
        qty: u8,
        face: u8,
        /// Dice to push into the open; the other hidden dice are rerolled.
        #[serde(default)]
        show: Vec<usize>,
    },
    Call,
    Spot,
    Card {
        card: Card,
        #[serde(default)]
        target: Option<Id>,
        #[serde(default)]
        die: Option<usize>,
        #[serde(default)]
        face: Option<u8>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Bidding,
    Reveal,
    Over,
}

#[derive(Clone, Debug, Serialize)]
pub struct Change {
    pub id: Id,
    pub delta: i8,
    pub shielded: bool,
    pub out: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Outcome {
    pub spot: bool,
    pub caller: Id,
    pub bidder: Id,
    pub bid: Bid,
    pub actual: u8,
    /// Whether the caller was right.
    pub correct: bool,
    pub changes: Vec<Change>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Peeked {
    pub target: Id,
    pub die: usize,
    pub face: u8,
}

#[derive(Clone, Debug)]
pub struct Player {
    pub id: Id,
    pub name: String,
    /// Dice this player will roll next round. During a reveal `dice` still holds the old roll.
    pub count: u8,
    pub dice: Vec<Die>,
    pub cards: Vec<Card>,
    pub shield: bool,
    peeks: Vec<Peeked>,
    stood: bool,
}

pub struct Game {
    pub rules: Rules,
    pub players: Vec<Player>,
    pub round: u32,
    pub phase: Phase,
    pub turn: usize,
    pub clockwise: bool,
    pub bids: Vec<PlacedBid>,
    pub outcome: Option<Outcome>,
    pub winner: Option<Id>,
    pub log: Vec<String>,
    pub twist: Option<Twist>,
    pub last_stand: bool,
    wild: Option<u8>,
    wild_broken: bool,
    used_card: bool,
    next_starter: usize,
    next_last_stand: bool,
    rng: StdRng,
}

/// What one viewer may know. Bots decide from this too, so they cannot cheat.
#[derive(Clone, Debug, Serialize)]
pub struct GameView {
    pub me: Option<Id>,
    pub round: u32,
    pub phase: Phase,
    pub turn: Id,
    pub clockwise: bool,
    pub bids: Vec<PlacedBid>,
    pub total: u8,
    pub wild: Option<u8>,
    pub wild_broken: bool,
    pub last_stand: bool,
    pub twist: Option<Twist>,
    /// Dice lost for an ordinary wrong call this round.
    pub stake: u8,
    pub players: Vec<PlayerView>,
    pub cards: Vec<Card>,
    pub used_card: bool,
    pub can_pass: bool,
    pub peeks: Vec<Peeked>,
    /// Lowest legal quantity for faces 1 to 6.
    pub min_bids: [Option<u8>; FACES as usize],
    pub can_call: bool,
    pub can_spot: bool,
    /// Whether a right spot-on call wins anything.
    pub spot_pays: bool,
    pub can_push: bool,
    pub outcome: Option<Outcome>,
    pub winner: Option<Id>,
    pub log: Vec<String>,
    /// Chance the current bid is true, when the odds helper is on.
    pub odds: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayerView {
    pub id: Id,
    pub name: String,
    pub count: u8,
    pub cards: usize,
    pub shield: bool,
    pub dice: Vec<DieView>,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct DieView {
    pub face: Option<u8>,
    pub shown: bool,
}

fn plural(n: u8, word: &str) -> String {
    match (n, word) {
        (1, _) => format!("1 {word}"),
        (_, "die") => format!("{n} dice"),
        _ => format!("{n} {word}s"),
    }
}

const FACE_NAMES: [&str; 6] = ["one", "two", "three", "four", "five", "six"];
pub fn bid_text(qty: u8, face: u8) -> String {
    let name = FACE_NAMES[face as usize - 1];
    let suffix = match (qty, face) {
        (1, _) => "",
        (_, 6) => "es",
        _ => "s",
    };
    format!("{qty} {name}{suffix}")
}

impl Game {
    pub fn new(rules: Rules, people: Vec<(Id, String)>, seed: [u8; 32]) -> Self {
        assert!((2..=MAX_PLAYERS).contains(&people.len()));
        let mut rng = StdRng::from_seed(seed);
        let rules = rules.sanitize();
        let mut players: Vec<Player> = people
            .into_iter()
            .map(|(id, name)| Player {
                id,
                name,
                count: rules.starting_dice,
                dice: vec![],
                cards: vec![],
                shield: false,
                peeks: vec![],
                stood: false,
            })
            .collect();
        for p in &mut players {
            for _ in 0..rules.cards {
                p.cards.extend(rules.card_pool.choose(&mut rng));
            }
        }
        let next_starter = rng.random_range(0..players.len());
        let mut g = Game {
            rules,
            players,
            round: 0,
            phase: Phase::Reveal,
            turn: 0,
            clockwise: true,
            bids: vec![],
            outcome: None,
            winner: None,
            log: vec![],
            twist: None,
            last_stand: false,
            wild: None,
            wild_broken: false,
            used_card: false,
            next_starter,
            next_last_stand: false,
            rng,
        };
        g.next_round();
        g
    }

    fn say(&mut self, s: String) {
        self.log.push(s);
        if self.log.len() > LOG_LIMIT {
            self.log.remove(0);
        }
    }

    fn index(&self, id: Id) -> Option<usize> {
        self.players.iter().position(|p| p.id == id)
    }

    pub fn alive(&self) -> usize {
        self.players.iter().filter(|p| p.count > 0).count()
    }

    pub fn current(&self) -> Id {
        self.players[self.turn].id
    }

    /// Dice on the table this round.
    pub fn total(&self) -> u8 {
        self.players.iter().map(|p| p.dice.len() as u8).sum()
    }

    fn after(&self, i: usize) -> usize {
        let n = self.players.len();
        let step = if self.clockwise { 1 } else { n - 1 };
        let mut j = (i + step) % n;
        while self.players[j].count == 0 && j != i {
            j = (j + step) % n;
        }
        j
    }

    /// The wild face, if there is one right now.
    pub fn wild(&self) -> Option<u8> {
        self.wild.filter(|_| !self.wild_broken)
    }

    fn stake(&self) -> u8 {
        match self.rules.rising {
            0 => 1,
            n => 1 + ((self.round - 1) / n as u32).min(20) as u8,
        }
    }

    fn multiplier(&self) -> u8 {
        if self.twist == Some(Twist::DoubleStakes) { 2 } else { 1 }
    }

    pub fn next_round(&mut self) {
        if self.phase != Phase::Reveal {
            return;
        }
        self.round += 1;
        self.phase = Phase::Bidding;
        self.outcome = None;
        self.bids.clear();
        self.used_card = false;
        self.wild_broken = false;
        self.last_stand = std::mem::take(&mut self.next_last_stand);
        self.wild = (self.rules.wild != Wild::Off && !self.last_stand).then_some(1);
        self.turn = self.next_starter;
        for p in &mut self.players {
            p.shield = false;
            p.peeks.clear();
            p.dice = (0..p.count)
                .map(|_| Die { face: self.rng.random_range(1..=FACES), shown: false })
                .collect();
        }
        self.say(format!("— Round {} —", self.round));
        if self.last_stand {
            self.say("Last stand: no wilds, and the first bid fixes the face.".into());
        }
        self.twist = self.pick_twist();
        if let Some(t) = self.twist {
            self.apply_twist(t);
        }
    }

    fn pick_twist(&mut self) -> Option<Twist> {
        let go = match self.rules.twists {
            TwistRate::Off => false,
            TwistRate::Sometimes => self.round > 1 && self.rng.random_bool(0.4),
            TwistRate::Always => true,
        };
        if !go || self.last_stand {
            return None;
        }
        let previous = self.twist;
        let options: Vec<Twist> = self
            .rules
            .twist_pool
            .iter()
            .copied()
            .filter(|t| match t {
                Twist::NoWilds => self.wild.is_some(),
                Twist::OpenDie => self.players.iter().any(|p| p.count > 1),
                Twist::Gift => self.rules.cards_in_play(),
                _ => true,
            })
            .collect();
        // Avoid the same twist twice running when there is a choice.
        let fresh: Vec<Twist> = options.iter().copied().filter(|t| Some(*t) != previous).collect();
        let from = if fresh.is_empty() { options } else { fresh };
        from.choose(&mut self.rng).copied()
    }

    fn apply_twist(&mut self, t: Twist) {
        let text = match t {
            Twist::NoWilds => {
                self.wild = None;
                "nothing is wild".to_string()
            }
            Twist::WildNumber => {
                let w = self.rng.random_range(2..=FACES);
                self.wild = Some(w);
                format!("{} are wild", bid_text(2, w).split_once(' ').unwrap().1)
            }
            Twist::DoubleStakes => "losses count double".into(),
            Twist::OpenDie => {
                for p in self.players.iter_mut().filter(|p| p.dice.len() > 1) {
                    p.dice[0].shown = true;
                }
                "everyone shows a die".into()
            }
            Twist::Blind => "nobody can see their own dice".into(),
            Twist::HighOpen => format!("the opening bid must be at least {}", self.min_open()),
            Twist::Flip => {
                self.clockwise = !self.clockwise;
                "play goes the other way".into()
            }
            Twist::Gift => {
                for i in 0..self.players.len() {
                    if self.players[i].count > 0 {
                        self.draw(i);
                    }
                }
                "everyone draws a card".into()
            }
        };
        self.say(format!("Twist: {text}."));
    }

    fn draw(&mut self, i: usize) {
        if self.players[i].cards.len() < HAND_LIMIT {
            if let Some(c) = self.rules.card_pool.choose(&mut self.rng) {
                self.players[i].cards.push(*c);
            }
        }
    }

    fn min_open(&self) -> u8 {
        if self.twist == Some(Twist::HighOpen) { self.total().div_ceil(3).max(1) } else { 1 }
    }

    /// Lowest legal quantity for a bid on `face`, or None if that face can't be bid.
    pub fn min_bid(&self, face: u8) -> Option<u8> {
        if !(1..=FACES).contains(&face) {
            return None;
        }
        let min = match self.bids.last() {
            None => self.min_open(),
            Some(b) if self.last_stand => {
                if face != b.face {
                    return None;
                }
                b.qty + 1
            }
            Some(b) => match self.wild().filter(|_| self.rules.halve_wild) {
                Some(w) if b.face != w && face == w => b.qty.div_ceil(2),
                Some(w) if b.face == w && face != w => b.qty * 2 + 1,
                _ if face > b.face => b.qty,
                _ if face < b.face && self.rules.climb => return None,
                _ => b.qty + 1,
            },
        };
        (min <= self.total()).then_some(min)
    }

    fn can_raise(&self) -> bool {
        (1..=FACES).any(|f| self.min_bid(f).is_some())
    }

    /// Passing back to the bidder forces them to raise themselves, so a raise must exist.
    fn can_pass(&self) -> bool {
        self.bids.last().is_some_and(|b| {
            b.by != self.current()
                && (self.players[self.after(self.turn)].id != b.by || self.can_raise())
        })
    }

    fn matches(&self, face: u8, wanted: u8) -> bool {
        face == wanted || Some(face) == self.wild()
    }

    pub fn count_of(&self, face: u8) -> u8 {
        self.players
            .iter()
            .flat_map(|p| &p.dice)
            .filter(|d| self.matches(d.face, face))
            .count() as u8
    }

    fn end_turn(&mut self) {
        self.turn = self.after(self.turn);
        self.used_card = false;
    }

    pub fn act(&mut self, id: Id, action: Action) -> Result<(), String> {
        if self.phase != Phase::Bidding {
            return Err("The round is already over.".into());
        }
        if self.current() != id {
            return Err("It isn't your turn.".into());
        }
        let me = self.turn;
        match action {
            Action::Bid { qty, face, show } => self.bid(me, qty, face, show),
            Action::Call => self.settle(me, false),
            Action::Spot => self.settle(me, true),
            Action::Card { card, target, die, face } => self.play(me, card, target, die, face),
        }
    }

    fn bid(&mut self, me: usize, qty: u8, face: u8, mut show: Vec<usize>) -> Result<(), String> {
        let min = self.min_bid(face).ok_or("You can't bid on that number now.")?;
        if qty < min {
            return Err(format!("That bid is too low. You need at least {}.", bid_text(min, face)));
        }
        if qty > self.total() {
            return Err(format!("There are only {} dice on the table.", self.total()));
        }
        show.sort_unstable();
        show.dedup();
        if !show.is_empty() {
            if !self.rules.push {
                return Err("Showing dice isn't in tonight's rules.".into());
            }
            let dice = &self.players[me].dice;
            if show.iter().any(|&i| dice.get(i).is_none_or(|d| d.shown)) {
                return Err("You can only show dice that are still hidden.".into());
            }
            if dice.iter().filter(|d| !d.shown).count() <= show.len() {
                return Err("Keep at least one die hidden.".into());
            }
        }
        let name = self.players[me].name.clone();
        self.bids.push(PlacedBid { by: self.players[me].id, qty, face });
        self.say(format!("{name} bids {}.", bid_text(qty, face)));
        if self.rules.wild == Wild::UntilBid && self.wild() == Some(face) {
            self.wild_broken = true;
            self.say(format!("{name} bid on the wild number, so it isn't wild any more."));
        }
        if !show.is_empty() {
            for &i in &show {
                self.players[me].dice[i].shown = true;
            }
            self.reroll_hidden(me);
            self.say(format!("{name} shows {} and rerolls the rest.", plural(show.len() as u8, "die")));
        }
        self.end_turn();
        Ok(())
    }

    fn reroll_hidden(&mut self, i: usize) {
        for d in self.players[i].dice.iter_mut().filter(|d| !d.shown) {
            d.face = self.rng.random_range(1..=FACES);
        }
        self.forget_peeks(i);
    }

    /// What others peeked at is no longer true once those dice change.
    fn forget_peeks(&mut self, i: usize) {
        let id = self.players[i].id;
        for p in &mut self.players {
            p.peeks.retain(|k| k.target != id);
        }
    }

    fn play(
        &mut self,
        me: usize,
        card: Card,
        target: Option<Id>,
        die: Option<usize>,
        face: Option<u8>,
    ) -> Result<(), String> {
        let slot = self.players[me]
            .cards
            .iter()
            .position(|c| *c == card)
            .ok_or("You don't have that card.")?;
        if self.used_card {
            return Err("One card per turn.".into());
        }
        let name = self.players[me].name.clone();
        let my_id = self.players[me].id;
        // Check everything before spending the card.
        let text = match card {
            Card::Peek => {
                let t = target.and_then(|t| self.index(t)).ok_or("Pick someone to peek at.")?;
                if t == me {
                    return Err("Pick someone else to peek at.".into());
                }
                let known: Vec<usize> = self.players[me]
                    .peeks
                    .iter()
                    .filter(|k| k.target == self.players[t].id)
                    .map(|k| k.die)
                    .collect();
                let options: Vec<usize> = (0..self.players[t].dice.len())
                    .filter(|i| !self.players[t].dice[*i].shown && !known.contains(i))
                    .collect();
                let die = *options.choose(&mut self.rng).ok_or("Nothing left to peek at there.")?;
                let face = self.players[t].dice[die].face;
                let target = self.players[t].id;
                self.players[me].peeks.push(Peeked { target, die, face });
                format!("{name} peeks at one of {}'s dice.", self.players[t].name)
            }
            Card::Reroll => {
                if self.players[me].dice.iter().all(|d| d.shown) {
                    return Err("You have no hidden dice to reroll.".into());
                }
                self.reroll_hidden(me);
                format!("{name} rerolls their hidden dice.")
            }
            Card::Loaded => {
                let i = die.ok_or("Pick one of your dice.")?;
                let f = face.filter(|f| (1..=FACES).contains(f)).ok_or("Pick a number.")?;
                let d = self.players[me].dice.get_mut(i).ok_or("Pick one of your dice.")?;
                if d.shown {
                    return Err("That die is already in the open.".into());
                }
                d.face = f;
                self.players.iter_mut().for_each(|p| p.peeks.retain(|k| k.target != my_id || k.die != i));
                format!("{name} slips in a loaded die.")
            }
            Card::Shield => {
                if self.players[me].shield {
                    return Err("You're already shielded.".into());
                }
                self.players[me].shield = true;
                format!("{name} raises a shield.")
            }
            Card::Reverse => {
                self.clockwise = !self.clockwise;
                format!("{name} reverses the direction of play.")
            }
            Card::Pass => {
                if !self.can_pass() {
                    return Err("You can't pass right now.".into());
                }
                format!("{name} passes.")
            }
        };
        self.players[me].cards.remove(slot);
        self.used_card = true;
        self.say(text);
        if card == Card::Pass {
            self.end_turn();
        }
        Ok(())
    }

    fn lose(&mut self, i: usize, amount: u8) -> Change {
        let id = self.players[i].id;
        if self.players[i].shield {
            self.players[i].shield = false;
            return Change { id, delta: 0, shielded: true, out: false };
        }
        let p = &mut self.players[i];
        let lost = amount.min(p.count);
        p.count -= lost;
        let count = p.count;
        if count == 1 && !p.stood {
            p.stood = true;
            self.next_last_stand = true;
        }
        if count > 0 && self.rules.underdog {
            self.draw(i);
        }
        Change { id, delta: -(lost as i8), shielded: false, out: count == 0 }
    }

    fn settle(&mut self, me: usize, spot: bool) -> Result<(), String> {
        if spot && self.rules.spot_on == SpotOn::Off {
            return Err("Spot on isn't in tonight's rules.".into());
        }
        let b = self.bids.last().ok_or("There's no bid to challenge yet.")?.clone();
        let caller = self.players[me].id;
        if b.by == caller {
            return Err("That's your own bid. You have to raise it.".into());
        }
        let bidder = self.index(b.by).expect("bidder is playing");
        let actual = self.count_of(b.face);
        let (stake, mult) = (self.stake(), self.multiplier());
        let correct = if spot { actual == b.qty } else { actual < b.qty };

        let name = self.players[me].name.clone();
        let bid = bid_text(b.qty, b.face);
        let call = if spot { format!("calls {bid} spot on") } else { format!("calls liar on {bid}") };
        let are = if actual == 1 { "is" } else { "are" };
        self.say(format!("{name} {call}. There {are} {actual}."));

        let mut changes = vec![];
        if spot && correct {
            match self.rules.spot_on {
                SpotOn::Nothing => self.say("Nobody loses dice.".into()),
                SpotOn::OthersLose => {
                    for i in 0..self.players.len() {
                        if i != me && self.players[i].count > 0 {
                            changes.push(self.lose(i, stake * mult));
                        }
                    }
                }
                _ => {
                    let p = &mut self.players[me];
                    let gain = mult.min(self.rules.starting_dice - p.count);
                    p.count += gain;
                    changes.push(Change { id: caller, delta: gain as i8, shielded: false, out: false });
                }
            }
            self.next_starter = me;
        } else {
            let loser = if spot || !correct { me } else { bidder };
            let base = match self.rules.loss {
                Loss::Difference if !spot => actual.abs_diff(b.qty).max(1),
                _ => 1,
            };
            changes.push(self.lose(loser, (base + stake - 1).saturating_mul(mult)));
            self.next_starter = loser;
        }

        for c in &changes {
            let who = self.players[self.index(c.id).unwrap()].name.clone();
            if c.shielded {
                self.say(format!("{who}'s shield takes the hit."));
            } else if c.out {
                self.say(format!("{who} is out of dice."));
            } else if c.delta < 0 {
                self.say(format!("{who} loses {}.", plural(-c.delta as u8, "die")));
            } else if c.delta > 0 {
                self.say(format!("{who} wins back {}.", plural(c.delta as u8, "die")));
            }
        }
        if self.players[self.next_starter].count == 0 {
            self.next_starter = self.after(self.next_starter);
        }
        self.next_last_stand &= self.rules.last_stand && self.alive() > 2;
        self.outcome = Some(Outcome {
            spot,
            caller,
            bidder: b.by,
            bid: Bid { qty: b.qty, face: b.face },
            actual,
            correct,
            changes,
        });
        self.phase = Phase::Reveal;
        if self.alive() == 1 {
            let w = self.players.iter().find(|p| p.count > 0).unwrap();
            let (id, name) = (w.id, w.name.clone());
            self.winner = Some(id);
            self.phase = Phase::Over;
            self.say(format!("{name} wins the game!"));
        }
        Ok(())
    }

    pub fn view(&self, viewer: Option<Id>) -> GameView {
        let me = viewer.and_then(|v| self.index(v));
        let open = self.phase != Phase::Bidding;
        let my_turn = !open && me == Some(self.turn);
        let blind = self.twist == Some(Twist::Blind);
        let others_bid = self.bids.last().is_some_and(|b| Some(b.by) != viewer);
        let mut v = GameView {
            me: me.map(|i| self.players[i].id),
            round: self.round,
            phase: self.phase,
            turn: self.current(),
            clockwise: self.clockwise,
            bids: self.bids.clone(),
            total: self.total(),
            wild: self.wild(),
            wild_broken: self.wild_broken,
            last_stand: self.last_stand,
            twist: self.twist,
            stake: self.stake() * self.multiplier(),
            players: self
                .players
                .iter()
                .enumerate()
                .map(|(i, p)| PlayerView {
                    id: p.id,
                    name: p.name.clone(),
                    count: p.count,
                    cards: p.cards.len(),
                    shield: p.shield,
                    dice: p
                        .dice
                        .iter()
                        .map(|d| DieView {
                            face: (open || d.shown || (me == Some(i) && !blind)).then_some(d.face),
                            shown: d.shown,
                        })
                        .collect(),
                })
                .collect(),
            cards: me.map(|i| self.players[i].cards.clone()).unwrap_or_default(),
            used_card: self.used_card,
            can_pass: my_turn && self.can_pass(),
            peeks: me.map(|i| self.players[i].peeks.clone()).unwrap_or_default(),
            min_bids: std::array::from_fn(|i| self.min_bid(i as u8 + 1).filter(|_| my_turn)),
            can_call: my_turn && others_bid,
            can_spot: my_turn && others_bid && self.rules.spot_on != SpotOn::Off,
            spot_pays: self.rules.spot_on != SpotOn::Nothing,
            can_push: my_turn
                && self.rules.push
                && self.players[self.turn].dice.iter().filter(|d| !d.shown).count() > 1,
            outcome: self.outcome.clone(),
            winner: self.winner,
            log: self.log.clone(),
            odds: None,
        };
        if self.rules.odds && !open && me.is_some() {
            v.odds = self.bids.last().map(|b| crate::bot::chance(&v, b.qty, b.face, 0.0).0);
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(rules: Rules, hands: &[&[u8]]) -> Game {
        let people = (0..hands.len()).map(|i| (i as Id, format!("P{i}"))).collect();
        let mut g = Game::new(rules, people, [7; 32]);
        g.turn = 0;
        g.clockwise = true;
        for (p, h) in g.players.iter_mut().zip(hands) {
            p.dice = h.iter().map(|f| Die { face: *f, shown: false }).collect();
            p.count = h.len() as u8;
        }
        g
    }
    fn bid(qty: u8, face: u8) -> Action {
        Action::Bid { qty, face, show: vec![] }
    }
    fn card(card: Card) -> Action {
        Action::Card { card, target: None, die: None, face: None }
    }
    fn deltas(g: &Game) -> Vec<(Id, i8)> {
        g.outcome.as_ref().unwrap().changes.iter().map(|c| (c.id, c.delta)).collect()
    }

    #[test]
    fn raises_must_go_up() {
        let mut g = game(Rules::default(), &[&[2, 3, 4], &[2, 3, 4]]);
        assert!(g.act(1, bid(1, 2)).is_err(), "not their turn");
        assert!(g.act(0, Action::Call).is_err(), "nothing to call");
        g.act(0, bid(2, 4)).unwrap();
        assert!(g.act(1, bid(2, 4)).is_err());
        assert!(g.act(1, bid(2, 3)).is_err());
        assert!(g.act(1, bid(7, 5)).is_err(), "more than all dice");
        assert!(g.act(1, bid(3, 0)).is_err());
        assert!(g.act(1, bid(3, 7)).is_err());
        g.act(1, bid(2, 5)).unwrap();
        g.act(0, bid(3, 1)).unwrap();
    }

    #[test]
    fn climbing_bids_never_drop() {
        let r = Rules { climb: true, ..Rules::default() };
        let mut g = game(r, &[&[2; 4], &[3; 4]]);
        g.act(0, bid(2, 3)).unwrap();
        assert_eq!([1, 2, 3, 4, 6].map(|f| g.min_bid(f)), [None, None, Some(3), Some(2), Some(2)]);
        assert!(g.act(1, bid(5, 2)).is_err(), "a lower number, even with more dice");
        g.act(1, bid(4, 5)).unwrap(); // both at once
        g.act(0, bid(4, 6)).unwrap(); // only the number
        g.act(1, bid(8, 6)).unwrap(); // only the quantity
        assert!(!g.can_raise());
        g.act(0, Action::Call).unwrap();

        // Half-price ones are their own way down and back up.
        let r = Rules { climb: true, halve_wild: true, ..Rules::default() };
        let mut g = game(r, &[&[2; 5], &[3; 5]]);
        g.act(0, bid(4, 5)).unwrap();
        assert_eq!([1, 4, 5].map(|f| g.min_bid(f)), [Some(2), None, Some(5)]);
        g.act(1, bid(2, 1)).unwrap();
        assert_eq!(g.min_bid(2), Some(5));
    }

    #[test]
    fn wild_ones_count_and_loser_starts() {
        let mut g = game(Rules::default(), &[&[4, 1, 2], &[4, 1, 6]]);
        g.act(0, bid(4, 4)).unwrap();
        g.act(1, Action::Call).unwrap();
        assert_eq!(g.outcome.as_ref().unwrap().actual, 4);
        assert_eq!(deltas(&g), [(1, -1)]);
        g.next_round();
        assert_eq!((g.current(), g.players[1].dice.len(), g.players[0].dice.len()), (1, 2, 3));
    }

    #[test]
    fn bids_on_the_wild_face_count_only_itself_and_off_means_off() {
        let mut g = game(Rules::default(), &[&[1, 1, 2], &[4, 1, 6]]);
        assert_eq!((g.count_of(1), g.count_of(4)), (3, 4));
        g.wild = None;
        assert_eq!((g.count_of(1), g.count_of(4)), (3, 1));
    }

    #[test]
    fn until_bid_breaks_wilds() {
        let r = Rules { wild: Wild::UntilBid, ..Rules::default() };
        let mut g = game(r, &[&[1, 1, 2], &[4, 1, 6]]);
        g.act(0, bid(1, 1)).unwrap();
        assert_eq!((g.wild(), g.count_of(4)), (None, 1));
    }

    #[test]
    fn halved_ones() {
        let r = Rules { halve_wild: true, ..Rules::default() };
        let mut g = game(r, &[&[2; 5], &[3; 5]]);
        g.act(0, bid(5, 4)).unwrap();
        assert_eq!(g.min_bid(1), Some(3));
        assert_eq!(g.min_bid(5), Some(5));
        g.act(1, bid(3, 1)).unwrap();
        assert_eq!(g.min_bid(1), Some(4));
        assert_eq!(g.min_bid(2), Some(7));
        g.act(0, bid(5, 1)).unwrap();
        assert_eq!(g.min_bid(6), None, "eleven of ten dice");
    }

    #[test]
    fn spot_on_variants() {
        let mut g = game(Rules::default(), &[&[4, 2, 2], &[4, 3, 6]]);
        g.act(0, bid(2, 4)).unwrap();
        g.act(1, Action::Spot).unwrap();
        assert_eq!(deltas(&g), [(1, 1)]);

        let r = Rules { spot_on: SpotOn::OthersLose, ..Rules::default() };
        let mut g = game(r, &[&[4, 2], &[4, 3], &[5]]);
        g.act(0, bid(2, 4)).unwrap();
        g.act(1, Action::Spot).unwrap();
        assert_eq!(deltas(&g), [(0, -1), (2, -1)]);
        assert!(g.outcome.as_ref().unwrap().changes[1].out);

        let mut g = game(Rules::default(), &[&[4, 2, 2], &[4, 3, 6]]);
        g.act(0, bid(1, 4)).unwrap();
        g.act(1, Action::Spot).unwrap();
        assert_eq!(deltas(&g), [(1, -1)]);

        let r = Rules { spot_on: SpotOn::Nothing, ..Rules::default() };
        let mut g = game(r.clone(), &[&[4, 2, 2], &[4, 3, 6]]);
        g.act(0, bid(2, 4)).unwrap();
        g.act(1, Action::Spot).unwrap();
        assert_eq!((deltas(&g), g.phase), (vec![], Phase::Reveal));
        g.next_round();
        assert_eq!((g.current(), g.players[0].count, g.players[1].count), (1, 3, 3));
        let mut g = game(r, &[&[4, 2, 2], &[4, 3, 6]]);
        g.act(0, bid(1, 4)).unwrap();
        g.act(1, Action::Spot).unwrap();
        assert_eq!(deltas(&g), [(1, -1)], "a wrong call still costs a die");

        let r = Rules { spot_on: SpotOn::Off, ..Rules::default() };
        let mut g = game(r, &[&[4], &[4]]);
        g.act(0, bid(1, 4)).unwrap();
        assert!(g.act(1, Action::Spot).is_err());
    }

    #[test]
    fn a_full_hand_cannot_grow() {
        let mut g = game(Rules::default(), &[&[4, 2, 2, 2, 2], &[4, 3, 6, 6, 6]]);
        g.act(0, bid(2, 4)).unwrap();
        g.act(1, Action::Spot).unwrap();
        assert_eq!(g.players[1].count, 5);
    }

    #[test]
    fn difference_rising_and_double() {
        let r = Rules { loss: Loss::Difference, rising: 2, ..Rules::default() };
        let mut g = game(r, &[&[2; 8], &[3; 5]]);
        g.act(0, bid(4, 6)).unwrap();
        g.act(1, Action::Call).unwrap();
        assert_eq!(deltas(&g), [(0, -4)]);

        let r = Rules { rising: 2, ..Rules::default() };
        let mut g = game(r, &[&[2; 5], &[3; 5]]);
        g.round = 5; // stake 3
        g.twist = Some(Twist::DoubleStakes);
        g.act(0, bid(4, 6)).unwrap();
        g.act(1, Action::Call).unwrap();
        assert_eq!(deltas(&g), [(0, -5)], "capped at what they have");
        assert_eq!((g.phase, g.winner), (Phase::Over, Some(1)));
    }

    #[test]
    fn last_stand_locks_the_face() {
        let r = Rules { last_stand: true, ..Rules::default() };
        let mut g = game(r, &[&[2, 2], &[3, 3], &[5, 5]]);
        g.act(0, bid(4, 6)).unwrap();
        g.act(1, Action::Call).unwrap();
        g.next_round();
        assert!(g.last_stand);
        assert_eq!((g.current(), g.wild()), (0, None));
        g.act(0, bid(1, 3)).unwrap();
        assert_eq!((g.min_bid(3), g.min_bid(4)), (Some(2), None));
        g.act(1, Action::Call).unwrap();
        g.next_round();
    }

    #[test]
    fn no_last_stand_heads_up() {
        let r = Rules { last_stand: true, ..Rules::default() };
        let mut g = game(r, &[&[2, 2], &[3, 3]]);
        g.act(0, bid(4, 6)).unwrap();
        g.act(1, Action::Call).unwrap();
        g.next_round();
        assert!(!g.last_stand);
    }

    #[test]
    fn push_shows_and_rerolls() {
        let r = Rules { push: true, ..Rules::default() };
        let mut g = game(r, &[&[5, 5, 2], &[3, 3]]);
        let push = |show: &[usize]| Action::Bid { qty: 2, face: 5, show: show.to_vec() };
        assert!(g.act(0, push(&[0, 1, 2])).is_err());
        assert!(g.act(0, push(&[9])).is_err());
        assert!(g.bids.is_empty());
        g.act(0, push(&[0, 1])).unwrap();
        let seen: Vec<_> = g.view(Some(1)).players[0].dice.iter().map(|d| d.face).collect();
        assert_eq!(seen, [Some(5), Some(5), None]);
        let mut g = game(Rules::default(), &[&[5, 5, 2], &[3, 3]]);
        assert!(g.act(0, push(&[0])).is_err());
    }

    #[test]
    fn cards() {
        let mut g = game(Rules { cards: 1, ..Rules::default() }, &[&[2, 2], &[3], &[4, 4]]);
        g.players[0].cards = vec![Card::Peek, Card::Shield, Card::Loaded];
        g.players[1].cards = vec![Card::Pass];
        g.players[2].cards = vec![Card::Reverse];
        let peek = |t| Action::Card { card: Card::Peek, target: Some(t), die: None, face: None };
        assert!(g.act(0, peek(0)).is_err());
        assert!(g.act(0, card(Card::Pass)).is_err());
        assert_eq!(g.players[0].cards.len(), 3, "failed plays keep the card");
        g.act(0, peek(1)).unwrap();
        assert_eq!(g.view(Some(0)).peeks[0].face, 3);
        assert!(g.view(Some(2)).peeks.is_empty());
        assert!(g.act(0, card(Card::Shield)).is_err(), "one per turn");
        g.act(0, bid(5, 6)).unwrap();
        g.act(1, card(Card::Pass)).unwrap();
        assert_eq!(g.current(), 2);
        g.act(2, card(Card::Reverse)).unwrap();
        g.act(2, bid(5, 1).clone()).unwrap_err();
        g.players[0].shield = true;
        g.act(2, Action::Call).unwrap();
        assert!(g.outcome.as_ref().unwrap().changes[0].shielded);
        assert_eq!(g.players[0].count, 2);

        let mut g = game(Rules::default(), &[&[2, 2], &[3]]);
        g.players[0].cards = vec![Card::Loaded];
        g.players[1].peeks = vec![Peeked { target: 0, die: 1, face: 2 }];
        g.act(0, Action::Card { card: Card::Loaded, target: None, die: Some(1), face: Some(6) }).unwrap();
        assert_eq!(g.players[0].dice[1].face, 6);
        assert!(g.players[1].peeks.is_empty());
    }

    #[test]
    fn passing_back_forces_a_raise_only_if_one_exists() {
        let mut g = game(Rules::default(), &[&[2, 2], &[3]]);
        g.players[1].cards = vec![Card::Pass, Card::Pass];
        g.act(0, bid(2, 6)).unwrap();
        g.act(1, card(Card::Pass)).unwrap();
        assert!(g.act(0, Action::Call).is_err());
        assert!(!g.view(Some(0)).can_call);
        g.act(0, bid(3, 6)).unwrap();
        assert!(g.act(1, card(Card::Pass)).is_err());
    }

    #[test]
    fn views_never_leak() {
        let g = game(Rules::default(), &[&[2, 2], &[3], &[4]]);
        for viewer in [None, Some(0), Some(1), Some(99)] {
            for p in g.view(viewer).players {
                assert!(p.dice.iter().all(|d| d.face.is_some() == (Some(p.id) == viewer)));
            }
        }
        let mut g = game(Rules::default(), &[&[2, 2], &[3]]);
        g.twist = Some(Twist::Blind);
        assert!(g.view(Some(0)).players[0].dice.iter().all(|d| d.face.is_none()));
    }

    #[test]
    fn high_open() {
        let mut g = game(Rules::default(), &[&[2; 5], &[3; 5]]);
        g.twist = Some(Twist::HighOpen);
        assert!(g.act(0, bid(3, 6)).is_err());
        g.act(0, bid(4, 2)).unwrap();
    }
}
