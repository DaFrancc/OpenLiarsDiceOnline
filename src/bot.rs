//! Computer players. They only ever see a `GameView`, exactly like a human's browser.

use crate::game::{Action, GameView, Id};
use crate::rules::*;
use rand::Rng;

#[derive(Clone, Copy, Debug)]
pub struct Style {
    /// How readily they expect to get away with an unlikely bid.
    pub nerve: f64,
    /// How much they believe other people's bids.
    pub trust: f64,
    /// How much they enjoy spot-on calls and tricks.
    pub flair: f64,
}

pub const CAST: [(&str, Style); 8] = [
    ("Marlowe", Style { nerve: 0.3, trust: 0.10, flair: 0.2 }),
    ("Old Bess", Style { nerve: 0.1, trust: 0.16, flair: 0.1 }),
    ("Quill", Style { nerve: 0.5, trust: 0.08, flair: 0.4 }),
    ("Rook", Style { nerve: 0.7, trust: 0.04, flair: 0.3 }),
    ("Saffron", Style { nerve: 0.4, trust: 0.12, flair: 0.8 }),
    ("Tibbs", Style { nerve: 0.2, trust: 0.02, flair: 0.5 }),
    ("Vesper", Style { nerve: 0.8, trust: 0.10, flair: 0.6 }),
    ("Wick", Style { nerve: 0.5, trust: 0.14, flair: 0.2 }),
];
/// Used when a human runs out of time or drops out.
pub const STAND_IN: Style = Style { nerve: 0.1, trust: 0.1, flair: 0.0 };

/// (chance of at least `qty`, chance of exactly `qty`) given what this view shows.
/// `trust` nudges up the odds that someone who bid a face is holding it.
pub fn chance(v: &GameView, qty: u8, face: u8, trust: f64) -> (f64, f64) {
    estimate(v, qty, face, trust, true)
}

fn estimate(v: &GameView, qty: u8, face: u8, trust: f64, use_mine: bool) -> (f64, f64) {
    let hit = |f: u8| f == face || Some(f) == v.wild;
    let p = if v.wild.is_some_and(|w| w != face) { 2.0 } else { 1.0 } / FACES as f64;
    let mut known = 0usize;
    let mut dist = vec![1.0f64];
    for pl in &v.players {
        let mine = Some(pl.id) == v.me;
        let bids = v.bids.iter().filter(|b| b.by == pl.id && b.face == face).count();
        let p = if mine { p } else { (p + trust * bids.min(2) as f64).min(0.8) };
        for (i, d) in pl.dice.iter().enumerate() {
            let seen = if mine && !use_mine && !d.shown {
                None
            } else {
                d.face.or_else(|| {
                    v.peeks.iter().find(|k| k.target == pl.id && k.die == i).map(|k| k.face)
                })
            };
            match seen {
                Some(f) => known += hit(f) as usize,
                None => {
                    dist.push(0.0);
                    for k in (0..dist.len()).rev() {
                        dist[k] = dist[k] * (1.0 - p) + if k > 0 { dist[k - 1] * p } else { 0.0 };
                    }
                }
            }
        }
    }
    let need = qty as i32 - known as i32;
    let at_least = if need <= 0 { 1.0 } else { dist.iter().skip(need as usize).sum() };
    let exact = if need < 0 { 0.0 } else { dist.get(need as usize).copied().unwrap_or(0.0) };
    (at_least, exact)
}

pub fn decide(v: &GameView, style: Style, level: BotLevel, rng: &mut impl Rng) -> Action {
    let me = v.me.expect("bots play from their own seat");
    let noise = match level {
        BotLevel::Easy => 0.45,
        BotLevel::Normal => 0.10,
        BotLevel::Sharp => 0.02,
    };
    let trust = if level == BotLevel::Easy { 0.0 } else { style.trust };
    let mut jitter = || (rng.random::<f64>() - 0.5) * noise;

    // The best raise: likely to be true, or likely to be believed.
    let mut raise: Option<(f64, u8, u8)> = None;
    for face in 1..=FACES {
        let Some(min) = v.min_bids[face as usize - 1] else { continue };
        let expected = (v.total as f64 * if v.wild.is_some_and(|w| w != face) { 2.0 } else { 1.0 } / 6.0) as u8;
        for qty in min..=(min + 2).max(expected).min(v.total) {
            let truth = chance(v, qty, face, trust).0;
            let looks = estimate(v, qty, face, 0.05, false).0;
            let doubted = 1.0 / (1.0 + ((looks - 0.42 + style.nerve * 0.2) * 9.0).exp());
            // Low openers are safe but dull; reward putting pressure on.
            let pressure = 0.05 * (qty as f64 / expected.max(1) as f64).min(1.2);
            let value = 1.0 - (1.0 - truth) * doubted.max(0.15) + pressure + jitter();
            if raise.is_none_or(|r| value > r.0) {
                raise = Some((value, qty, face));
            }
        }
    }
    let (truth, exact) = match v.bids.last() {
        Some(b) if v.can_call => chance(v, b.qty, b.face, trust),
        _ => (1.0, 0.0),
    };
    let call = if v.can_call { 1.0 - truth + 0.12 + jitter() } else { f64::MIN };
    let spot = if v.can_spot { exact * if v.spot_pays { 1.15 + style.flair * 0.7 } else { 1.0 } + jitter() } else { f64::MIN };
    let best = raise.map_or(f64::MIN, |r| r.0);

    if !v.used_card && !v.cards.is_empty() {
        if let Some(a) = trick(v, me, style, best.max(call).max(spot), raise.map(|r| r.2), rng) {
            return a;
        }
    }
    if v.can_spot && spot > call && spot > best {
        return Action::Spot;
    }
    match raise {
        Some((value, qty, face)) if value >= call => {
            Action::Bid { qty, face, show: push(v, me, face, style, rng) }
        }
        _ => Action::Call,
    }
}

/// Show the good dice and reroll the rest, now and then.
fn push(v: &GameView, me: Id, face: u8, style: Style, rng: &mut impl Rng) -> Vec<usize> {
    if !v.can_push || !rng.random_bool(0.15 + style.flair * 0.3) {
        return vec![];
    }
    let dice = &v.players.iter().find(|p| p.id == me).unwrap().dice;
    let hidden = || dice.iter().enumerate().filter(|(_, d)| !d.shown);
    let good: Vec<usize> = hidden()
        .filter(|(_, d)| d.face.is_some_and(|f| f == face || Some(f) == v.wild))
        .map(|(i, _)| i)
        .collect();
    if hidden().count() >= good.len() + 2 { good } else { vec![] }
}

fn trick(
    v: &GameView,
    me: Id,
    style: Style,
    comfort: f64,
    favourite: Option<u8>,
    rng: &mut impl Rng,
) -> Option<Action> {
    let play = |card, target, die, face| Some(Action::Card { card, target, die, face });
    let has = |c| v.cards.contains(&c);
    let whim = |rng: &mut dyn rand::RngCore, base: f64| rng.random_bool((base + style.flair * 0.3).min(1.0));
    let dice = &v.players.iter().find(|p| p.id == me)?.dice;
    let tight = comfort < 0.8;

    if tight && v.can_pass && has(Card::Pass) && whim(rng, 0.5) {
        return play(Card::Pass, None, None, None);
    }
    if tight && has(Card::Shield) && !v.players.iter().any(|p| p.id == me && p.shield) {
        return play(Card::Shield, None, None, None);
    }
    if tight && has(Card::Peek) {
        let hidden = |id: Id| {
            v.players.iter().any(|p| {
                p.id == id
                    && p.dice.iter().enumerate().any(|(i, d)| {
                        d.face.is_none() && !v.peeks.iter().any(|k| k.target == id && k.die == i)
                    })
            })
        };
        if let Some(b) = v.bids.last().filter(|b| b.by != me && hidden(b.by)) {
            return play(Card::Peek, Some(b.by), None, None);
        }
    }
    let wanted = v.bids.last().map(|b| b.face).or(favourite)?;
    let poor = |d: &crate::game::DieView| {
        !d.shown && d.face.is_some_and(|f| f != wanted && Some(f) != v.wild)
    };
    if has(Card::Loaded) && whim(rng, 0.2) {
        if let Some(i) = dice.iter().position(poor) {
            return play(Card::Loaded, None, Some(i), Some(wanted));
        }
    }
    if tight && has(Card::Reroll) && dice.iter().filter(|d| poor(d)).count() * 3 > dice.len() * 2 {
        return play(Card::Reroll, None, None, None);
    }
    if has(Card::Reverse) && whim(rng, 0.0) {
        return play(Card::Reverse, None, None, None);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::{Game, Phase};
    use rand::{rngs::StdRng, SeedableRng};

    fn random_rules(r: &mut StdRng) -> Rules {
        let pick = |r: &mut StdRng| r.random_range(0..3);
        Rules {
            starting_dice: r.random_range(1..=8),
            wild: [Wild::Off, Wild::On, Wild::UntilBid][pick(r)],
            halve_wild: r.random(),
            climb: r.random(),
            spot_on: [SpotOn::Off, SpotOn::Regain, SpotOn::OthersLose, SpotOn::Nothing][r.random_range(0..4)],
            loss: if r.random() { Loss::One } else { Loss::Difference },
            rising: [0, 3, 5][pick(r)],
            last_stand: r.random(),
            push: r.random(),
            cards: r.random_range(0..=3),
            underdog: r.random(),
            twists: [TwistRate::Off, TwistRate::Sometimes, TwistRate::Always][pick(r)],
            bot_level: [BotLevel::Easy, BotLevel::Normal, BotLevel::Sharp][pick(r)],
            odds: true,
            card_pool: ALL_CARDS.iter().copied().filter(|_| r.random_bool(0.7)).collect(),
            twist_pool: ALL_TWISTS.iter().copied().filter(|_| r.random_bool(0.7)).collect(),
            turn_secs: 0,
        }
    }

    /// Every rule combination must be finishable, and bots must never try an illegal move.
    #[test]
    fn bots_finish_games_under_any_rules() {
        let mut longest = 0;
        for seed in 0..1500u64 {
            let mut r = StdRng::seed_from_u64(seed);
            let rules = random_rules(&mut r);
            let n = r.random_range(2..=6);
            let people = (0..n).map(|i| (i, CAST[i as usize].0.to_string())).collect();
            let mut g = Game::new(rules.clone(), people, r.random());
            let mut steps = 0;
            while g.phase != Phase::Over {
                if g.phase == Phase::Reveal {
                    g.next_round();
                }
                let id = g.current();
                let v = g.view(Some(id));
                assert!(v.can_call || v.min_bids.iter().any(|m| m.is_some()), "stuck: {rules:?}");
                let a = decide(&v, CAST[id as usize].1, rules.bot_level, &mut r);
                g.act(id, a.clone()).unwrap_or_else(|e| panic!("seed {seed}: {a:?}: {e}"));
                steps += 1;
                assert!(steps < 20_000, "seed {seed} never ends: {rules:?}");
            }
            longest = longest.max(g.round);
            assert_eq!(g.alive(), 1);
        }
        println!("longest game: {longest} rounds");
    }

    #[test]
    fn odds_are_right() {
        let g = Game::new(Rules::default(), vec![(0, "a".into()), (1, "b".into())], [1; 32]);
        let mut v = g.view(Some(0));
        for d in &mut v.players[0].dice {
            d.face = Some(4);
        }
        assert_eq!(chance(&v, 5, 4, 0.0).0, 1.0);
        let want = 1.0 - (2.0f64 / 3.0).powi(5);
        assert!((chance(&v, 6, 4, 0.0).0 - want).abs() < 1e-9);
        assert!((chance(&v, 5, 4, 0.0).1 - (1.0 - want)).abs() < 1e-9);
        assert_eq!(chance(&v, 11, 4, 0.0).0, 0.0);
    }

    /// Sharp bots should beat easy ones clearly, or the setting means nothing.
    #[test]
    fn sharper_bots_win_more() {
        let mut r = StdRng::seed_from_u64(5);
        let (mut wins, mut bids, mut rounds) = (0, 0, 0);
        for _ in 0..600 {
            let mut g = Game::new(Rules::default(), vec![(0, "a".into()), (1, "b".into())], r.random());
            while g.phase != Phase::Over {
                g.next_round();
                let id = g.current();
                let level = if id == 0 { BotLevel::Sharp } else { BotLevel::Easy };
                let a = decide(&g.view(Some(id)), CAST[0].1, level, &mut r);
                bids += matches!(a, Action::Bid { .. }) as u32;
                g.act(id, a).unwrap();
            }
            rounds += g.round;
            wins += (g.winner == Some(0)) as u32;
        }
        println!("sharp won {wins} of 600, {:.1} bids a round", bids as f64 / rounds as f64);
        assert!(wins > 330, "sharp won only {wins} of 600");
    }
}
