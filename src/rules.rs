//! House rules: everything the host can change in the lobby.

use serde::{Deserialize, Serialize};

pub const FACES: u8 = 6;
pub const MAX_PLAYERS: usize = 6;

/// How the wild face behaves.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Wild {
    Off,
    On,
    /// Wild until somebody bids on the wild face, then ordinary for the rest of the round.
    UntilBid,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum SpotOn {
    Off,
    /// A correct call wins a die back, up to the starting number.
    Regain,
    /// A correct call costs everyone else.
    OthersLose,
    /// A correct call just ends the round.
    Nothing,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Loss {
    One,
    /// Lose as many dice as the bid was off by (at least one).
    Difference,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum TwistRate {
    Off,
    Sometimes,
    Always,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum BotLevel {
    Easy,
    Normal,
    Sharp,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Card {
    /// Secretly see one hidden die of another player.
    Peek,
    /// Reroll all your hidden dice.
    Reroll,
    /// Set one of your hidden dice to any face.
    Loaded,
    /// The next time you would lose dice this round, you don't.
    Shield,
    /// Flip the direction of play, then take your turn.
    Reverse,
    /// Hand the current bid to the next player without raising it.
    Pass,
}
pub const ALL_CARDS: [Card; 6] = [
    Card::Peek,
    Card::Reroll,
    Card::Loaded,
    Card::Shield,
    Card::Reverse,
    Card::Pass,
];

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Twist {
    /// Nothing is wild.
    NoWilds,
    /// A random face from 2 to 6 is wild instead of ones.
    WildNumber,
    /// Losses (and spot-on rewards) count double.
    DoubleStakes,
    /// Everyone with two or more dice shows one.
    OpenDie,
    /// Nobody can see their own dice.
    Blind,
    /// The opening bid must be at least a third of all dice.
    HighOpen,
    /// Direction of play flips.
    Flip,
    /// Everyone draws a card.
    Gift,
}
pub const ALL_TWISTS: [Twist; 8] = [
    Twist::NoWilds,
    Twist::WildNumber,
    Twist::DoubleStakes,
    Twist::OpenDie,
    Twist::Blind,
    Twist::HighOpen,
    Twist::Flip,
    Twist::Gift,
];

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(default)]
pub struct Rules {
    pub starting_dice: u8,
    pub wild: Wild,
    /// Bids on the wild face need only half the quantity (Perudo style).
    pub halve_wild: bool,
    /// A raise may never drop to a lower number, even with more dice.
    pub climb: bool,
    pub spot_on: SpotOn,
    pub loss: Loss,
    /// Losses grow by one die every this many rounds. 0 is off.
    pub rising: u8,
    /// When someone first drops to one die, the next round has no wilds and one fixed face.
    pub last_stand: bool,
    /// While bidding you may show some dice and reroll the rest.
    pub push: bool,
    pub cards: u8,
    /// Draw a card whenever you lose dice and survive.
    pub underdog: bool,
    pub card_pool: Vec<Card>,
    pub twists: TwistRate,
    pub twist_pool: Vec<Twist>,
    pub turn_secs: u16,
    pub bot_level: BotLevel,
    /// Show each player the odds of the current bid.
    pub odds: bool,
}

impl Default for Rules {
    fn default() -> Self {
        Rules {
            starting_dice: 5,
            wild: Wild::On,
            halve_wild: false,
            climb: false,
            spot_on: SpotOn::Regain,
            loss: Loss::One,
            rising: 0,
            last_stand: false,
            push: false,
            cards: 0,
            underdog: false,
            card_pool: ALL_CARDS.to_vec(),
            twists: TwistRate::Off,
            twist_pool: ALL_TWISTS.to_vec(),
            turn_secs: 60,
            bot_level: BotLevel::Normal,
            odds: false,
        }
    }
}

fn dedup<T: PartialEq + Copy>(all: &[T], chosen: &[T]) -> Vec<T> {
    all.iter().copied().filter(|x| chosen.contains(x)).collect()
}

impl Rules {
    /// Clamp whatever a client sent into something playable.
    pub fn sanitize(mut self) -> Self {
        self.starting_dice = self.starting_dice.clamp(1, 8);
        self.cards = self.cards.min(3);
        self.rising = if self.rising == 0 { 0 } else { self.rising.clamp(2, 10) };
        self.turn_secs = if self.turn_secs == 0 { 0 } else { self.turn_secs.clamp(10, 180) };
        if self.wild != Wild::On {
            self.halve_wild = false;
        }
        self.card_pool = dedup(&ALL_CARDS, &self.card_pool);
        self.twist_pool = dedup(&ALL_TWISTS, &self.twist_pool);
        self
    }

    pub fn cards_in_play(&self) -> bool {
        (self.cards > 0 || self.underdog) && !self.card_pool.is_empty()
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    pub blurb: &'static str,
    pub rules: Rules,
}

pub fn presets() -> Vec<Preset> {
    let base = Rules::default();
    vec![
        Preset {
            id: "classic",
            name: "Classic",
            blurb: "Five dice, wild ones, lose one at a time.",
            rules: base.clone(),
        },
        Preset {
            id: "house",
            name: "House special",
            blurb: "Classic play with one trick card each and the odd surprise round.",
            rules: Rules {
                cards: 1,
                underdog: true,
                push: true,
                twists: TwistRate::Sometimes,
                ..base.clone()
            },
        },
        Preset {
            id: "perudo",
            name: "Perudo",
            blurb: "The South American game: half-price ones and last stands.",
            rules: Rules { halve_wild: true, last_stand: true, ..base.clone() },
        },
        Preset {
            id: "cutthroat",
            name: "Cutthroat",
            blurb: "Lose as many dice as you were wrong by. Over quickly.",
            rules: Rules {
                loss: Loss::Difference,
                spot_on: SpotOn::OthersLose,
                rising: 5,
                turn_secs: 30,
                ..base.clone()
            },
        },
        Preset {
            id: "showdown",
            name: "Showdown",
            blurb: "Push dice into the open and reroll the rest mid-bluff.",
            rules: Rules {
                push: true,
                starting_dice: 6,
                wild: Wild::UntilBid,
                ..base.clone()
            },
        },
        Preset {
            id: "mayhem",
            name: "Mayhem",
            blurb: "Trick cards, a twist every round, and no mercy.",
            rules: Rules {
                push: true,
                cards: 2,
                underdog: true,
                twists: TwistRate::Always,
                spot_on: SpotOn::OthersLose,
                rising: 6,
                ..base
            },
        },
    ]
}
