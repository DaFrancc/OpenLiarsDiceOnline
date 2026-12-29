"use strict";
{
/* ---------- Small helpers ---------- */
const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem("liars." + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("liars." + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const SOLO = window.LIARS_SOLO;

/** Build an element. Text always goes in as text, so names and chat can't inject markup. */
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "vars") for (const [n, x] of Object.entries(v)) e.style.setProperty("--" + n, x);
    else if (k.startsWith("on")) e[k] = v;
    else if (k === "class") e.className = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.flat(9).filter((k) => k != null && k !== false));
  return e;
}
/** Only for markup written in this file. */
function art(markup, cls, tag = "span") {
  const e = h(tag, { class: cls, "aria-hidden": "true" });
  e.innerHTML = markup;
  return e;
}
/** Rebuild a part of the page only when what it shows has changed, keeping keyboard focus. */
function paint(el, key, build) {
  key = JSON.stringify(key);
  if (el._key === key) return;
  el._key = key;
  const focus = el.contains(document.activeElement) && document.activeElement.id;
  el.replaceChildren(...[build()].flat(9).filter(Boolean));
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
}
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const FACES = ["one", "two", "three", "four", "five", "six"];
const faceName = (f, n = 2) => FACES[f - 1] + (n === 1 ? "" : f === 6 ? "es" : "s");

/* ---------- The 3D table, with the flat drawings as a fallback ---------- */
let stage = null, pics = null;
function use3d(on) {
  if (on && !stage) {
    try { stage = LiarsStage($("#stage"), place); pics = stage.pictures(); }
    catch (e) { console.warn("No 3D here, using simple graphics:", e.message); stage = null; on = false; }
  }
  if (stage && !on) { stage.hide(); pics = null; }
  if (stage && on) pics ||= stage.pictures();
  root.toggleAttribute("data-gl", on);
}
const in3d = () => root.hasAttribute("data-gl");
/** Fit the table to the free part of the window. Returns true if it had to change shape. */
const fitTable = (el) => stage.layout(el.getBoundingClientRect(), root.dataset.layout === "desktop");
/** Keep names, bids and your dice buttons over the things they belong to. */
function place(at) {
  const set = (e, x, y) => { e.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`; };
  const box = $("#felt")?.getBoundingClientRect();
  if (!box || !game()) return;
  const placed = [], tags = [...document.querySelectorAll(".seat3")].filter((e) => at.seats[e.dataset.id]);
  // From the middle outwards; where two would overlap, the outer one drops down over its own cup.
  tags.sort((a, b) => Math.abs(at.seats[a.dataset.id].x - box.left - box.width / 2) - Math.abs(at.seats[b.dataset.id].x - box.left - box.width / 2));
  for (const e of tags) {
    const a = at.seats[e.dataset.id], w = (e._w ||= e.offsetWidth) / 2, t = (e._h ||= e.offsetHeight) / 2;
    const x = Math.min(Math.max(a.x - box.left, w + 4), box.width - w - 4); let y = Math.max(a.y - box.top - t - 2, t);
    for (const o of placed) if (Math.abs(o.x - x) < o.w + w && Math.abs(o.y - y) < o.t + t) y = o.y + o.t + t + 2;
    placed.push({ x, y, w, t });
    set(e, x, y);
  }
  set($("#centre"), at.centre.x - box.left, at.centre.y - box.top);
  const look = $("#look"), open = C.look, foot = Math.min(at.cup.foot - box.top, box.height - 6);
  look.style.width = open ? "auto" : at.cup.w + "px";
  look.style.height = open ? "44px" : Math.max(foot - (at.cup.top - box.top), 60) + "px";
  set(look, at.cup.x - box.left, open ? box.height - 28 : (foot + at.cup.top - box.top) / 2);
  document.querySelectorAll(".touch").forEach((e) => {
    const m = at.mine[e.dataset.i];
    if (m) { set(e, m.x - box.left, m.y - box.top); e.style.width = e.style.height = m.size + "px"; }
  });
}
const watchFelt = new ResizeObserver(() => { if (in3d() && screen === "game" && $("#felt") && fitTable($("#felt"))) drawGame(); });

/* ---------- Pictures ---------- */
const PIPS = { 1: [[50, 50]], 2: [[28, 28], [72, 72]], 3: [[26, 26], [50, 50], [74, 74]], 4: [[28, 28], [72, 28], [28, 72], [72, 72]],
  5: [[27, 27], [73, 27], [50, 50], [27, 73], [73, 73]], 6: [[28, 24], [72, 24], [28, 50], [72, 50], [28, 76], [72, 76]] };
function dieArt(face, wild) {
  if (!face) return `<svg viewBox="0 0 100 100"><rect x="3" y="7" width="94" height="92" rx="21" fill="#0f0c08"/><rect x="3" y="2" width="94" height="91" rx="21" fill="#3f2f1e"/><path d="M50 22 71 47 50 72 29 47Z" fill="none" stroke="#a98a55" stroke-width="7"/></svg>`;
  const pip = face === wild ? "#d42a2a" : "#1d150c";
  return `<svg viewBox="0 0 100 100"><rect x="3" y="7" width="94" height="92" rx="21" fill="#cfae7c"/><rect x="3" y="2" width="94" height="91" rx="21" fill="#fff3da"/>${
    PIPS[face].map(([x, y]) => `<circle cx="${x}" cy="${y - 2}" r="${face === 1 ? 15 : 9.5}" fill="${pip}"/>`).join("")}</svg>`;
}
function die(face, { wild, cls = "", i = 0, tag = "span", ...props } = {}) {
  const e = h(tag, { class: "die " + cls, vars: { i }, ...props });
  if (tag === "span") { e.setAttribute("role", "img"); e.setAttribute("aria-label", face ? FACES[face - 1] : "hidden die"); }
  if (pics && face) e.append(h("img", { src: pics.die[face + (face === wild ? "w" : "")], alt: "", draggable: "false" }));
  else e.innerHTML = dieArt(face, wild);
  return e;
}
const DYES = ["#a85a2a", "#34558c", "#8f2530", "#3b3633", "#6d4178", "#7d7c37", "#27797d", "#b8862f"];
const cupArt = (color) => `<svg viewBox="0 0 60 70"><path d="M8 6h44l6 58H2Z" fill="${DYES[color % DYES.length]}"/><path d="M38 6h14l6 58H42Z" fill="#0004"/><path d="M6 20h48l1 8H5Z" fill="#d9a441"/><ellipse cx="30" cy="7" rx="22" ry="5" fill="${DYES[color % DYES.length]}"/><ellipse cx="30" cy="7" rx="22" ry="5" fill="#fff3"/></svg>`;
/** Every player is known by the colour of their cup. */
const portrait = (color = 0) => pics ? h("span", { class: "face", "aria-hidden": "true" }, h("img", { src: pics.cup[color % DYES.length], alt: "", draggable: "false" })) : art(cupArt(color), "face");
const line = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  close: line(`<path d="M5 5l14 14M19 5 5 19"/>`), menu: line(`<path d="M4 7h16M4 12h16M4 17h16"/>`),
  rules: line(`<path d="M12 6C9 4 6 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1ZM12 6v14"/>`),
  talk: line(`<path d="M4 5h16v11H11l-5 4v-4H4Z"/>`),
  peek: line(`<path d="M2 12c5-8 15-8 20 0-5 8-15 8-20 0Z"/><circle cx="12" cy="12" r="3"/>`),
  reroll: line(`<path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/>`),
  loaded: line(`<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v5M12 16.5v.1"/>`),
  shield: line(`<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6Z"/>`),
  reverse: line(`<path d="M4 8h14l-4-4M20 16H6l4 4"/>`), pass: line(`<path d="M4 12h15M13 6l6 6-6 6"/>`),
  dice: line(`<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 8.5v.1M15.5 15.5v.1M12 12v.1"/>`),
  spot: line(`<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/>`), push: line(`<path d="M12 14V4M8 8l4-4 4 4M4 14v6h16v-6"/>`),
  twist: line(`<path d="M12 3l2.4 6.2L21 12l-6.6 2.8L12 21l-2.4-6.2L3 12l6.6-2.8Z"/>`), rising: line(`<path d="M3 20h5v-5h5v-5h5V5h3"/>`),
  climb: line(`<path d="M6 12l6-6 6 6M6 19l6-6 6 6"/>`), half: line(`<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M12 8h6.5M12 12h8.5M12 16h6.5"/>`), stand: line(`<path d="M6 21V4M6 5h12l-3 4 3 4H6"/>`),
  more: line(`<path d="M9 5l7 7-7 7"/>`), card: line(`<rect x="6" y="3" width="12" height="18" rx="2"/>`),
};
const POSTER = `<svg viewBox="0 0 640 420">
<path d="M0 330h640v90H0Z" fill="#6b3520"/><path d="M0 330h640v14H0Z" fill="#8a4a2c"/>
<g transform="translate(252 158) rotate(-8 60 100) scale(2.5)"><path d="M8 6h44l6 58H2Z" fill="#a4603a"/><path d="M38 6h14l6 58H42Z" fill="#7a4022"/><path d="M6 20h48l1 8H5Z" fill="#dfae4e"/><ellipse cx="30" cy="7" rx="22" ry="5" fill="#c27a4c"/></g>
<g transform="translate(150 296) rotate(-12 40 40) scale(.8)">${dieArt(1, 1)}</g><g transform="translate(420 300) rotate(14 40 40) scale(.8)">${dieArt(5)}</g><g transform="translate(505 312) rotate(-6 40 40) scale(.7)">${dieArt(3)}</g></svg>`
  .replace(/<svg viewBox="0 0 100 100">/g, "<g>").replace(/<\/svg>(?=<\/g>)/g, "</g>");

/* ---------- Words ---------- */
const CARDS = {
  peek: ["Peek", "Secretly see one hidden die of another player."],
  reroll: ["Reroll", "Roll all your hidden dice again."],
  loaded: ["Loaded die", "Set one of your hidden dice to any number."],
  shield: ["Shield", "The next time you'd lose dice this round, you don't."],
  reverse: ["Reverse", "Flip the direction of play, then take your turn."],
  pass: ["Pass", "Hand the bid to the next player without raising it."],
};
const TWISTS = {
  no_wilds: ["No wilds", "Nothing is wild this round."],
  wild_number: ["Wild number", "A random number is wild this round."],
  double_stakes: ["Double stakes", "Dice lost and won count double."],
  open_die: ["Open die", "Everyone shows one die."],
  blind: ["Blind round", "Nobody can see their own dice."],
  high_open: ["High opening", "The first bid must be at least a third of all dice."],
  flip: ["About turn", "Play goes the other way."],
  gift: ["Free card", "Everyone draws a card."],
};
const seconds = (s) => (s ? `${s} sec` : "Off");
const cardsOn = (r) => (r.cards > 0 || r.underdog) && r.card_pool.length > 0, twistsOn = (r) => r.twists !== "off" && r.twist_pool.length > 0;
/** What every game has: a big value over a small label. */
const BASICS = [
  { id: "dice", name: "Dice each", label: "dice each", value: (r) => r.starting_dice, text: "Everyone starts with this many. The last player with dice wins.", fields: [{ key: "starting_dice", name: "Dice each", kind: "step", min: 1, max: 8 }] },
  { id: "ones", name: "Ones", label: "ones", value: (r) => ({ off: "Plain", on: "Wild", until_bid: "Wild at first" })[r.wild], text: "Wild ones count as whatever number was bid. They can also stop being wild once someone bids on ones.",
    fields: [{ key: "wild", name: "Ones are wild", kind: "seg", options: [["off", "Never"], ["on", "Always"], ["until_bid", "Until someone bids ones"]] }] },
  { id: "loss", name: "Wrong calls", label: "per wrong call", value: (r) => (r.loss === "one" ? "1 die" : "1 or more"), text: "What it costs to call wrongly, or to get caught bluffing.",
    fields: [{ key: "loss", name: "You lose", kind: "seg", options: [["one", "One die"], ["difference", "As many as the bid was off by"]] }] },
  { id: "timer", name: "Turn timer", label: "per turn", value: (r) => (r.turn_secs ? seconds(r.turn_secs) : "No limit"), text: "If time runs out, a cautious move is made for you.",
    fields: [{ key: "turn_secs", name: "Time per turn", kind: "seg", options: [15, 30, 60, 0].map((s) => [s, s ? seconds(s) : "No limit"]) }] },
  { id: "bots", name: "Bot skill", label: "bots", value: (r) => ({ easy: "Easy", normal: "Normal", sharp: "Sharp" })[r.bot_level], text: "How well bots judge a bid.",
    fields: [{ key: "bot_level", name: "Bots play", kind: "seg", options: [["easy", "Easy"], ["normal", "Normal"], ["sharp", "Sharp"]] }] },
  { id: "odds", name: "Odds helper", label: "odds helper", value: (r) => (r.odds ? "On" : "Off"), text: "Shows each player how likely the current bid is, going by what they can see.", fields: [{ key: "odds", name: "Show the odds", kind: "switch" }] },
];
/** The optional rules. `turn` gives the change that switches one on or off. */
const EXTRAS = [
  { id: "climb", short: "No dropping to a lower number.", name: "Climbing bids", icon: "climb", on: (r) => r.climb, turn: (r, on) => ({ climb: on }),
    text: (r) => "On your turn you can raise the number, the quantity, or both. Neither can go down. Without this rule, adding dice lets you switch to any number."
      + (r.halve_wild ? " Half-price ones still let you switch to ones and back." : r.wild !== "off" ? " Ones are the lowest number, so you can only bid on them until someone bids higher." : "") },
  { id: "push", short: "Show dice as you bid, reroll the rest.", name: "Show and reroll", icon: "push", on: (r) => r.push, turn: (r, on) => ({ push: on }), text: () => "When you bid, you may show some of your dice to everyone and reroll the rest." },
  { id: "cards", short: "One-use tricks for your turn.", name: "Trick cards", icon: "card", on: cardsOn, value: (r) => [r.cards && `${r.cards} each`, r.underdog && (r.cards ? "+1 per loss" : "1 per loss")].filter(Boolean).join(", "),
    turn: (r, on) => (on ? { cards: 1, underdog: true, card_pool: r.card_pool.length ? r.card_pool : Object.keys(CARDS) } : { cards: 0, underdog: false }),
    text: (r) => `Play one card on your turn, before you bid or call.${r.underdog ? " You draw another each time you lose dice." : ""}`, list: (r) => [r.card_pool, CARDS],
    fields: [{ key: "cards", name: "Cards at the start", kind: "seg", options: [[0, "None"], [1, "1"], [2, "2"], [3, "3"]] }, { key: "underdog", name: "Draw a card each time you lose dice", kind: "switch" }, { key: "card_pool", name: "Cards in the deck", kind: "pool", options: CARDS }] },
  { id: "twists", short: "Surprise rules for one round.", name: "Round twists", icon: "twist", on: twistsOn, value: (r) => (r.twists === "always" ? "Every round" : "Some rounds"),
    turn: (r, on) => (on ? { twists: "sometimes", twist_pool: r.twist_pool.length ? r.twist_pool : Object.keys(TWISTS) } : { twists: "off" }),
    text: () => "A surprise rule that lasts one round.", list: (r) => [r.twist_pool, TWISTS],
    fields: [{ key: "twists", name: "How often", kind: "seg", options: [["off", "Never"], ["sometimes", "Some rounds"], ["always", "Every round"]] }, { key: "twist_pool", name: "Twists that can happen", kind: "pool", options: TWISTS }] },
  { id: "spot", short: "Call a bid exactly right.", name: "Spot on", icon: "spot", on: (r) => r.spot_on !== "off", value: (r) => ({ regain: "Win a die back", others_lose: "Others lose a die", nothing: "No reward" })[r.spot_on], turn: (r, on) => ({ spot_on: on ? "regain" : "off" }),
    text: (r) => `Call that a bid is exactly right. If you're wrong, you lose a die.${r.spot_on === "nothing" ? " If you're right, the round ends and nobody loses dice." : ""}`, fields: [{ key: "spot_on", name: "If you're right", kind: "seg", options: [["off", "Not allowed"], ["regain", "Win a die back"], ["others_lose", "Everyone else loses a die"], ["nothing", "Nothing happens"]] }] },
  { id: "rising", short: "Losses grow over time.", name: "Rising stakes", icon: "rising", on: (r) => r.rising > 0, value: (r) => `Every ${r.rising} rounds`, turn: (r, on) => ({ rising: on ? 5 : 0 }),
    text: () => "Losses keep growing by one die as the game goes on.", fields: [{ key: "rising", name: "Rounds between each rise", kind: "seg", options: [[0, "Off"], [3, "3"], [4, "4"], [5, "5"], [6, "6"], [8, "8"]] }] },
  { id: "half", short: "Bids on ones need half the dice.", name: "Half-price ones", icon: "half", on: (r) => r.halve_wild && r.wild === "on", needs: (r) => r.wild !== "on" && "Needs ones to be wild", turn: (r, on) => ({ halve_wild: on }),
    text: () => "A bid on ones needs only half as many dice. Going back takes double plus one." },
  { id: "stand", short: "No wilds when someone hits one die.", name: "Last stand", icon: "stand", on: (r) => r.last_stand, turn: (r, on) => ({ last_stand: on }),
    text: () => "When someone first drops to one die, the next round has no wilds and the first bid fixes the number." },
];
// The table settings aren't part of what makes a rule set.
const TABLE = ["turn_secs", "bot_level", "odds"];
const ruleSets = () => { const mine = store.get("mine"); return [...presets, ...(mine ? [{ id: "mine", name: "My rules", blurb: "The set you saved.", rules: { ...presets[0].rules, ...mine } }] : [])]; };
const withTable = (rules, r) => ({ ...rules, ...Object.fromEntries(TABLE.map((k) => [k, r[k]])) });
const ruleSet = (r) => ruleSets().find((p) => same(withTable(p.rules, r), r));
const setName = (r) => ruleSet(r)?.name || "Custom rules";
const extrasOn = (r) => EXTRAS.filter((x) => x.on(r));
/** The rules in one look. With `edit`, every part of it can be changed in place. */
function ruleBoard(r, edit) {
  const on = extrasOn(r), off = EXTRAS.filter((x) => !x.on(r));
  const basics = h("div", { class: "basics" }, BASICS.map((b) => h(edit ? "button" : "div", { class: "basic", id: edit && "b-" + b.id, onclick: edit && (() => editRule(b)) }, h("b", null, b.value(r)), h("span", null, b.label))));
  const face = (x, lit) => [art(ICON[x.icon], "badge"), h("span", { class: "what" }, h("b", null, x.name), lit && x.value && h("em", null, x.value(r)), h("span", { class: "why" }, (!lit && x.needs?.(r)) || x.short))];
  if (edit) return [basics, h("h3", { class: "tally" }, "Extra rules", h("span", null, `${on.length} of ${EXTRAS.length} on`)),
    h("div", { class: "extras" }, EXTRAS.map((x) => {
      const lit = !!x.on(r);
      return h("div", { class: "extra" + (lit ? " on" : "") },
        h("button", { class: "open", id: "x-" + x.id, onclick: () => editRule(x) }, face(x, lit), art(ICON.more, "more")),
        h("button", { class: "switch", id: "t-" + x.id, role: "switch", "aria-checked": String(lit), "aria-label": x.name, disabled: !!x.needs?.(r), onclick: () => setRules({ ...S.rules, ...x.turn(S.rules, !lit) }) }));
    }))];
  return [basics, h("h3", { class: "tally" }, "Extra rules", h("span", null, on.length ? `${on.length} on` : "None on")),
    on.length > 0 && h("div", { class: "extras" }, on.map((x) => { const list = x.list?.(r); return h("details", { class: "extra on" }, h("summary", { class: "open" }, face(x, true), art(ICON.more, "more")),
      h("div", { class: "full" }, h("p", null, x.text(r)), list && h("ul", { class: "rule-list" }, list[0].map((k) => h("li", null, h("b", null, list[1][k][0] + ": "), list[1][k][1]))))); })),
    off.length > 0 && h("p", { class: "unused" }, h("b", null, "Not in play: "), off.map((x) => x.name).join(", ")),
    h("details", { class: "howto" }, h("summary", null, "How a turn works"), h("ul", { class: "rule-list" }, howTo(r).map((t) => h("li", null, t))))];
}
function howTo(r) {
  return [
    "Raise the bid, or call the last bidder a liar.",
    r.climb ? "A raise can be a higher number, more dice, or both. Neither can go down." : "A raise is more dice showing any number, or the same number of dice showing a higher number.",
    r.halve_wild && "Switching to ones needs only half as many dice, rounded up. Switching back needs double plus one.",
    { off: "Nothing is wild.", on: "Ones are wild: they count as whatever number was bid.", until_bid: "Ones are wild until someone bids on ones. Then they're ordinary for the rest of the round." }[r.wild],
    r.loss === "one" ? "Call wrongly, or get caught bluffing, and you lose a die." : "Call wrongly, or get caught bluffing, and you lose as many dice as the bid was off by (at least one).",
    "The last player with dice wins.",
  ].filter(Boolean);
}

/* ---------- Sound ---------- */
let muted = store.get("muted") || false, audio;
addEventListener("pointerdown", () => {
  try { audio ||= new AudioContext(); if (audio.state === "suspended") audio.resume(); } catch { /* no sound here */ }
});
function tone(freq, at, len, type = "triangle", gain = 0.12) {
  if (muted || !audio || audio.state !== "running") return;
  const t = audio.currentTime + at, o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len);
}
const sound = {
  roll() { for (let i = 0; i < 9; i++) tone(180 + Math.random() * 500, i * 0.055 + Math.random() * 0.03, 0.05, "square", 0.04); },
  bid() { tone(260, 0, 0.07, "square", 0.05); },
  turn() { tone(523, 0, 0.14); tone(784, 0.11, 0.22); },
  call() { tone(196, 0, 0.25, "sawtooth", 0.08); tone(147, 0.14, 0.4, "sawtooth", 0.08); },
  good() { [523, 659, 784].forEach((f, i) => tone(f, 1.1 + i * 0.09, 0.22)); },
  bad() { [330, 262, 208].forEach((f, i) => tone(f, 1.1 + i * 0.12, 0.26)); },
  win() { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, 1.2 + i * 0.12, 0.3)); },
};

/* ---------- Talking to the table: a server, or the engine running in this page ---------- */
let presets = [], S = null, net = null;
function receive(text) {
  const m = JSON.parse(text);
  if (m.type === "welcome") { presets = m.presets; store.set("token", m.token); }
  else if (m.type === "state") update(m);
  else if (m.type === "error") toast(m.text);
  else if (m.type === "bye") net.bye(m.text);
}
const send = (m) => net.send(m);
const act = (action) => { C.sent = true; send({ type: "act", action }); };

function server() {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has("host")) store.set("host", hash.get("host"));
  const password = hash.get("join") || "";
  if (hash.size) history.replaceState(null, "", location.pathname);
  const who = { name: store.get("name") || "", password };
  let ws, tries = 0, over = false;

  function connect(quiet) {
    over = false;
    let joined = false;
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => ws.send(JSON.stringify({ token: store.get("token") || "", host_key: store.get("host") || "", ...who }));
    ws.onmessage = (e) => { tries = 0; if (!e.data.startsWith('{"type":"bye"')) joined = true; else if (quiet && !joined) { over = true; welcome(who); return; } receive(e.data); };
    ws.onclose = () => {
      if (over) return;
      if (S) toast("Connection lost. Trying to get back in…", 60000);
      else if (!quiet) return welcome(who, "Couldn't reach the table. Is the host's server running?");
      setTimeout(() => connect(quiet), Math.min(500 * 2 ** tries++, 8000));
    };
  }
  net = {
    send: (m) => ws.readyState === 1 && ws.send(JSON.stringify(m)),
    bye(text) { over = true; S = null; welcome(who, text); },
    join(name, pw) { who.name = name; who.password = pw; store.set("name", name); connect(false); },
  };
  // Come straight back in after a refresh; otherwise ask for a name.
  if (store.get("token") || (store.get("host") && who.name)) connect(true); else welcome(who);
}

async function solo() {
  const bytes = Uint8Array.from(atob(SOLO.wasm), (c) => c.charCodeAt(0));
  const { instance: { exports: x } } = await WebAssembly.instantiate(bytes, {});
  let clock = 0, last = performance.now();
  const write = (s) => { const b = new TextEncoder().encode(s), at = x.buffer(b.length); new Uint8Array(x.memory.buffer, at, b.length).set(b); }; // asking for room can replace memory.buffer
  const drain = () => { for (let n; (n = x.receive());) { const at = x.message(); receive(new TextDecoder().decode(new Uint8Array(x.memory.buffer, at, n))); } };
  net = { send(m) { write(JSON.stringify(m)); x.send(clock); drain(); }, bye() {} };
  write("You");
  x.start(Math.random(), clock);
  drain();
  const rules = store.get("solo") || { ...presets.find((p) => p.id === "house").rules, turn_secs: 0 };
  send({ type: "rules", rules });
  for (let i = 0; i < 3; i++) send({ type: "add_bot" });
  send({ type: "start" });
  setInterval(() => {
    const now = performance.now();
    clock += Math.min(now - last, 300); // a hidden tab pauses instead of racing ahead
    last = now;
    x.tick(clock);
    drain();
  }, 100);
}

/* ---------- Layout ---------- */
function layout() {
  const wide = innerWidth >= 940 && innerHeight >= 600 && innerWidth > innerHeight;
  root.dataset.layout = wide ? "desktop" : "mobile";
}
layout();
addEventListener("resize", () => {
  layout();
  if (in3d() && $(".poster")) fitTable($(".poster"));
});

let toastTimer;
function toast(text, ms = 3200) {
  const t = $("#toast");
  t.textContent = text; t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), ms);
}
const dialog = $("#dialog");
dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };
let refreshDialog = null;
dialog.onclose = () => { refreshDialog = null; };
/** `build` runs again whenever the state changes, so open dialogs stay current. */
function openDialog(title, build) {
  const body = h("div", { class: "stack" });
  dialog.replaceChildren(h("header", null, h("h2", { id: "dialog-title" }, title),
    h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => dialog.close() }, art(ICON.close))), body);
  refreshDialog = () => build(body);
  refreshDialog();
  if (!dialog.open) dialog.showModal();
}
const pressed = (on) => ({ "aria-pressed": String(!!on) });

/* ---------- Welcome ---------- */
function welcome(who, error) {
  screen = null;
  if (dialog.open) dialog.close();
  $("#toast").classList.remove("on");
  const hosting = !!store.get("host") && !error;
  const name = h("input", { type: "text", id: "name", maxlength: 16, autocomplete: "nickname", value: who.name, placeholder: "What should we call you?" });
  const pw = h("input", { type: "text", id: "password", autocomplete: "off", autocapitalize: "none", spellcheck: "false", value: who.password, placeholder: "Ask the host" });
  $("#app").replaceChildren(h("main", { class: "welcome" }, in3d() ? h("div", { class: "poster" }) : art(POSTER, "poster", "div"),
    h("form", { onsubmit(e) {
      e.preventDefault();
      if (!name.value.trim()) return name.focus();
      net.join(name.value.trim(), pw.value.trim());
    } },
      h("h1", null, "Liar's dice"),
      error && h("p", { class: "error", role: "alert" }, error),
      h("label", { for: "name" }, "Your name"), name,
      !hosting && [h("label", { for: "password" }, "Table password"), pw],
      h("button", { class: "btn gold big" }, hosting ? "Open the table" : "Sit down"))));
  root.dataset.screen = "welcome";
  if (in3d()) { stage.hero(); fitTable($(".poster")); }
}

/* ---------- State updates ---------- */
let screen = null, endsAt = null, span = 1, fx = {};
const C = { qty: 1, face: 2, show: new Set(), key: "", sent: false, look: false };
/** Your dice stay under your cup. Press to lift it, press again to cover them; hold to take just a quick look. */
function lookAt(on) {
  const g = game(), mine = me();
  if (!g || g.phase !== "bidding" || !mine?.dice.length) return;
  if (on && mine.dice.every((d) => d.face == null || d.shown)) return toast("Nobody can look at their own dice this round");
  if (C.look === on) return;
  C.look = on;
  if (!on) C.show.clear();
  drawGame();
}
function lookButton(e) {
  e.addEventListener("pointerdown", (ev) => {
    if (ev.button) return;
    const open = !C.look, since = performance.now();
    lookAt(open);
    if (!open || !C.look) return;
    const up = () => { removeEventListener("pointerup", up); removeEventListener("pointercancel", up); if (performance.now() - since > 500) lookAt(false); };
    addEventListener("pointerup", up); addEventListener("pointercancel", up);
  });
  e.addEventListener("click", (ev) => { if (!ev.detail) lookAt(!C.look); }); // keyboard and screen readers
  e.addEventListener("contextmenu", (ev) => ev.preventDefault());
  return e;
}
const game = () => S.game;
const member = (id) => S.members.find((m) => m.id === id);
const me = () => game()?.players.find((p) => p.id === S.you);
const nameOf = (id) => (id === S.you ? "You" : game()?.players.find((p) => p.id === id)?.name ?? member(id)?.name ?? "Someone");

function update(next) {
  const before = S?.game, g = next.game;
  if (!S) $("#toast").classList.remove("on");
  else if ($("#toast").textContent.startsWith("Connection lost")) $("#toast").classList.remove("on");
  S = next;
  C.sent = false;
  endsAt = S.remaining == null ? null : performance.now() + S.remaining;
  fx = {};
  const held = (x) => JSON.stringify(x?.players.find((p) => p.id === S.you)?.dice);
  if (!g || g.phase !== "bidding" || before?.round !== g.round || held(before) !== held(g) || (g.bids.length > before.bids.length && g.bids.at(-1).by === S.you)) C.look = false;
  if (g) {
    const key = `${g.round}/${g.turn}/${g.bids.length}/${g.phase}`;
    if (!before || before.round !== g.round || (before.phase === "over" && g.phase !== "over")) { fx.roll = true; sound.roll(); }
    else if (g.bids.length > before.bids.length) { fx.bid = true; sound.bid(); }
    if (g.outcome && !before?.outcome) {
      fx.reveal = true;
      sound.call();
      const mine = g.outcome.changes.find((c) => c.id === S.you)?.delta ?? 0;
      if (g.winner === S.you) sound.win(); else if (mine < 0) sound.bad(); else if (mine > 0 || g.outcome.caller === S.you) sound.good();
    }
    if (key !== C.key) {
      C.key = key;
      C.show.clear();
      span = Math.max(S.remaining || 1, 1);
      if (g.turn === S.you && g.phase === "bidding") {
        if (before) sound.turn();
        const last = g.bids.at(-1), legal = (f) => g.min_bids[f - 1] != null;
        C.face = last && legal(last.face) ? last.face : legal(C.face) ? C.face : [1, 2, 3, 4, 5, 6].find(legal) ?? 1;
        C.qty = g.min_bids[C.face - 1] ?? 1;
      }
    }
    if (g.log.at(-1) !== before?.log.at(-1)) $("#live").textContent = g.log.at(-1);
  } else C.key = "";
  render();
  fx = {};
}

function render() {
  const want = game() ? "game" : "lobby";
  if (screen !== want) {
    screen = root.dataset.screen = want;
    if (stage) stage.hide();
    if (dialog.open) dialog.close();
    (want === "game" ? gameFrame : lobbyFrame)();
    $("#app").scrollTop = 0;
  }
  (want === "game" ? drawGame : drawLobby)();
  refreshDialog?.();
}

/* ---------- Lobby ---------- */
function lobbyFrame() {
  $("#app").replaceChildren(h("main", { class: "lobby" },
    h("header", null, h("h1", null, "Liar's dice"), h("button", { class: "icon-btn", id: "lobby-menu", "aria-label": "Menu", onclick: menu }, art(ICON.menu))),
    h("div", { class: "cols" },
      h("div", { class: "left" }, h("section", { id: "roster" }), h("section", { id: "invite" }), h("section", { id: "lobby-chat" })),
      h("div", null, h("section", { id: "rules" }))),
    h("div", { class: "start-bar", id: "start" })));
}
function copyRow(text, label) {
  return h("div", { class: "copy" }, h("code", null, text), h("button", { class: "btn", "aria-label": `Copy ${label}`, onclick: async () => {
    try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Select the text to copy it"); }
  } }, "Copy"));
}
let publicAddress = store.get("address") || "";
function drawLobby() {
  const seated = S.members.filter((m) => m.seated), waiting = S.members.filter((m) => !m.seated);
  paint($("#roster"), [S.members, S.host], () => [
    h("h2", null, "At the table"),
    h("div", { class: "roster" },
      seated.map((m) => h("div", { class: "chair" + (m.connected ? "" : " away") }, portrait(m.color),
        h("span", { class: "name" }, m.id === S.you && !SOLO ? `${m.name} (you)` : m.name),
        h("span", { class: "note" }, !m.connected ? "Reconnecting" : m.host && !SOLO ? "Host" : m.bot ? "Bot" : ""),
        S.host && m.id !== S.you && h("button", { class: "kick", id: "kick" + m.id, "aria-label": `Remove ${m.name}`, onclick: () => send({ type: "remove", id: m.id }) }, art(ICON.close)))),
      Array.from({ length: 6 - seated.length }, (_, i) => S.host
        ? h("button", { class: "chair empty", id: "add" + i, onclick: () => send({ type: "add_bot" }) }, "Add a bot")
        : h("div", { class: "chair empty" }, h("span", null, "Empty")))),
    waiting.length > 0 && h("p", { class: "soft small" }, `Watching: ${waiting.map((m) => m.name).join(", ")}`),
  ]);
  const inv = !SOLO && S.invite;
  paint($("#invite"), [inv, publicAddress], () => {
    if (!inv) return null;
    const suffix = inv.password ? `/#join=${encodeURIComponent(inv.password)}` : "";
    const addr = publicAddress.trim().replace(/\/+$/, "");
    const link = addr && (/^https?:/.test(addr) ? addr : `http://${addr}${/:\d+$/.test(addr) ? "" : ":" + inv.port}`) + suffix;
    return [h("h2", null, "Invite people"), h("div", { class: "invite" },
      inv.lan && [h("label", null, "On your home network"), copyRow(inv.lan + suffix, "home network link")],
      h("label", { for: "address" }, "Over the internet"),
      h("input", { type: "text", id: "address", value: publicAddress, placeholder: "Your public IP address or domain", autocomplete: "off",
        onchange: (e) => { publicAddress = e.target.value; store.set("address", publicAddress); drawLobby(); } }),
      link ? copyRow(link, "internet link") : h("p", { class: "small soft" }, `Forward TCP port ${inv.port} to this computer on your router, then enter your public address to get a link.`),
      inv.password && h("p", { class: "small soft" }, `These links include the table password, ${inv.password}.`))];
  });
  if (!SOLO) drawChat($("#lobby-chat"));
  paint($("#rules"), [S.rules, S.host, store.get("mine")], () => (S.host ? ruleForm() : [h("h2", null, setName(S.rules)), ruleBoard(S.rules)]));
  paint($("#start"), [S.host, seated.length], () => (S.host
    ? h("button", { class: "btn gold big wide", id: "go", disabled: seated.length < 2, onclick: () => send({ type: "start" }) }, seated.length < 2 ? "Add a bot or invite someone" : `Start with ${seated.length} players`)
    : h("p", { class: "status" }, "Waiting for the host to start…")));
}
const same = (a, b) => JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(a).sort());
function setRules(rules) {
  if (SOLO) store.set("solo", rules);
  send({ type: "rules", rules });
}
function field(f) {
  const v = S.rules[f.key], id = "f-" + f.key, set = (value) => setRules({ ...S.rules, [f.key]: value });
  const label = h("div", { id: id + "-l" }, h("label", null, f.name)), named = { "aria-labelledby": id + "-l" };
  if (f.kind === "switch") return h("div", { class: "rule" }, label, h("button", { class: "switch", id, role: "switch", "aria-checked": String(v), ...named, onclick: () => set(!v) }));
  if (f.kind === "step") return h("div", { class: "rule" }, label, h("div", { class: "step", role: "group", ...named },
    h("button", { id: id + "-", "aria-label": "Fewer", disabled: v <= f.min, onclick: () => set(v - 1) }, "−"), h("output", null, v),
    h("button", { id: id + "+", "aria-label": "More", disabled: v >= f.max, onclick: () => set(v + 1) }, "+")));
  if (f.kind === "seg") return h("div", { class: "rule tall" }, label, h("div", { class: "seg", role: "group", ...named },
    f.options.map(([val, text]) => h("button", { id: `${id}-${val}`, ...pressed(v === val), onclick: () => set(val) }, text))));
  return h("div", { class: "rule tall" }, label, h("div", { class: "chips", role: "group", ...named },
    Object.entries(f.options).map(([val, [name, help]]) => h("button", { id: `${id}-${val}`, ...pressed(v.includes(val)),
      onclick: () => set(v.includes(val) ? v.filter((x) => x !== val) : [...v, val]) }, name, h("span", null, help)))));
}
/** One rule's own settings. */
function editRule(rule) {
  openDialog(rule.name, (b) => {
    if (!S.host || game()) return dialog.close();
    paint(b, S.rules, () => [h("p", null, typeof rule.text === "string" ? rule.text : rule.text(S.rules)), (rule.fields || []).map(field), h("button", { class: "btn gold big", id: "rule-done", onclick: () => dialog.close() }, "Done")]);
  });
}
function ruleForm() {
  const r = S.rules, chosen = ruleSet(r);
  return [h("h2", null, "House rules"),
    h("div", { class: "presets", role: "group", "aria-label": "Rule sets" }, ruleSets().map((p) => h("button", { class: "preset", id: "p-" + p.id, ...pressed(p === chosen || (chosen && p.id === chosen.id)), onclick: () => setRules(withTable(p.rules, r)) }, p.name)),
      !chosen && h("span", { class: "preset custom" }, "Custom rules")),
    h("p", { class: "blurb" }, chosen ? chosen.blurb : "Your own mix."),
    ruleBoard(r, true),
    !chosen && h("button", { class: "btn wide", id: "save-rules", onclick: () => { store.set("mine", S.rules); toast("Saved as My rules"); drawLobby(); } }, store.get("mine") ? "Replace My rules with these" : "Save these as My rules")];
}

/* ---------- Game ---------- */
function gameFrame() {
  $("#app").replaceChildren(h("main", { class: "game" },
    h("header", { class: "bar" }, h("div", { class: "title" }, h("h1", { id: "round" }), h("button", { class: "set-name", id: "b-set", onclick: showRules })),
      !SOLO && h("button", { class: "icon-btn", id: "b-talk", "aria-label": "Log and chat", onclick: talk }, art(ICON.talk)),
      SOLO && h("button", { class: "icon-btn", id: "b-talk", "aria-label": "Log", onclick: talk }, art(ICON.talk)),
      h("button", { class: "icon-btn", id: "b-rules", "aria-label": "Rules", onclick: showRules }, art(ICON.rules)),
      h("button", { class: "icon-btn", id: "b-menu", "aria-label": "Menu", onclick: menu }, art(ICON.menu))),
    h("div", { class: "felt", id: "felt" }, h("div", { id: "seats", class: "seats" }), h("div", { class: "centre", id: "centre" }), h("div", { class: "mine", id: "mine" }), lookButton(h("button", { class: "look", id: "look" }, h("span")))),
    h("aside", { class: "side" + (SOLO ? " quiet" : "") }, h("section", { class: "panel" }, h("h2", null, "What happened"), h("div", { class: "scroll", id: "log" })),
      !SOLO && h("section", { class: "panel", id: "side-chat" })),
    h("section", { class: "controls", id: "controls", "aria-label": "Your move" })));
  watchFelt.disconnect();
  watchFelt.observe($("#felt"));
}

/** Where the wild number shows in red pips; after a reveal that still helps reading the count. */
const counts = (f, bid, wild) => f === bid.face || f === wild;

function drawGame() {
  const g = game(), mine = me(), open = g.phase !== "bidding", bid = g.bids.at(-1);
  $("#round").textContent = `Round ${g.round}`;
  paint($("#b-set"), S.rules, () => { const n = extrasOn(S.rules).length; return [h("span", null, setName(S.rules)), n > 0 && h("b", null, plural(n, "extra rule"))]; });

  // Opponents in turn order, starting from whoever sits to your left.
  const at = Math.max(g.players.findIndex((p) => p.id === S.you), 0);
  const others = [...g.players.slice(at), ...g.players.slice(0, at)].filter((p) => p.id !== S.you);
  if (in3d()) return drawTable(g, mine, open, bid, others);
  const seats = $("#seats");
  seats.classList.toggle("many", others.length > 2);
  const status = Object.fromEntries(S.members.map((m) => [m.id, [m.connected, m.color, m.bot]]));
  paint(seats, [others, g.turn, g.bids, g.phase, g.outcome, g.peeks, status], () => others.map((p, i) => {
    const angle = others.length === 1 ? 270 : 172 + (196 * i) / (others.length - 1), rad = (angle * Math.PI) / 180;
    const last = g.bids.findLast((b) => b.by === p.id), shout = g.outcome?.caller === p.id;
    const [connected, color] = status[p.id] || [true, 0];
    return h("div", { class: ["seat", !open && g.turn === p.id && "turn", p.count === 0 && !p.dice.length && "out"].filter(Boolean).join(" "),
      vars: { x: 50 + 41 * Math.cos(rad) + "%", y: 50 + 36 * Math.sin(rad) + "%" } },
      portrait(color),
      h("div", { class: "top" }, h("span", { class: "who name" }, p.name),
        (p.shield || p.cards > 0 || !connected) && h("span", { class: "marks" },
          !connected && "away", p.shield && h("span", { title: "Shielded", "aria-label": "Shielded" }, art(ICON.shield)),
          p.cards > 0 && h("span", { title: plural(p.cards, "card"), "aria-label": plural(p.cards, "card") }, art(ICON.card), String(p.cards))),
        shout ? h("span", { class: "say shout" }, g.outcome.spot ? "Spot on!" : "Liar!")
          : last && h("span", { class: "say" + (last === bid ? " last" : "") }, String(last.qty), die(last.face, { wild: g.wild }))),
      h("div", { class: "dice" }, p.dice.length ? p.dice.map((d, j) => {
        const peek = d.face == null && g.peeks.find((k) => k.target === p.id && k.die === j);
        const cls = peek ? "peeked" : open ? (counts(d.face, g.outcome.bid, g.wild) ? "hit" : "miss") + (fx.reveal && !d.shown ? " flip" : "") : fx.roll ? "roll" : "";
        return die(peek ? peek.face : d.face, { wild: g.wild, cls, i: j });
      }) : h("span", { class: "small soft" }, "Out of dice")));
  }));

  paint($("#centre"), [g.bids, g.phase, g.outcome, g.winner, g.turn, g.wild, g.wild_broken, g.twist, g.clockwise, g.stake, g.odds, g.last_stand], () => centre(g, bid, open));

  const pushing = g.can_push && !open;
  const color = member(S.you)?.color;
  const covered = !open && !C.look, tilt = (i, who) => ((Math.imul(i + 1, 7919) ^ Math.imul(who + g.round * 31, 104729)) >>> 3) % 50 - 25 + "deg";
  paint($("#mine"), [mine?.dice, pushing, [...C.show], g.wild, g.phase, g.outcome, color, mine?.shield, C.look], () => mine && [
    open || !mine.dice.length ? portrait(color) : lookButton(h("button", { class: "lift", id: "lift", ...pressed(C.look), "aria-label": C.look ? "Cover your dice" : "Look at your dice" }, portrait(color))),
    covered && mine.dice.some((d) => !d.shown) ? h("div", { class: "dice" }, mine.dice.filter((d) => d.shown).map((d, i) => die(d.face, { wild: g.wild, cls: "shown", i })), h("span", { class: "soft" }, "Press your cup to look")) :
    h("div", { class: "dice" + (mine.dice.length > 5 ? " lots" : "") }, mine.dice.length ? mine.dice.map((d, i) => {
      const cls = (open ? (counts(d.face, g.outcome.bid, g.wild) ? "hit" : "miss") : fx.roll ? "roll" : "") + (d.shown ? " shown" : "");
      const turned = { vars: { i, tilt: tilt(i, S.you) } };
      if (!pushing || d.shown) return die(d.face, { wild: g.wild, cls, i, ...turned });
      return die(d.face, { wild: g.wild, cls, i, ...turned, tag: "button", id: "my" + i, "aria-label": `Show ${d.face ? FACES[d.face - 1] : "hidden die"}`, ...pressed(C.show.has(i)),
        onclick: () => pickDie(i) });
    }) : h("span", { class: "soft" }, "You're out of dice"))]);

  drawControls(g, mine, open);
  drawLog($("#log"));
  if (!SOLO) drawChat($("#side-chat"));
}

/** The same information as the flat table, laid over the 3D one. */
function drawTable(g, mine, open, bid, others) {
  drawControls(g, mine, open);
  fitTable($("#felt"));
  const status = Object.fromEntries(S.members.map((m) => [m.id, [m.connected, m.color]]));
  $("#seats").classList.toggle("count", open);
  paint($("#seats"), [others, g.turn, g.bids, g.phase, g.outcome, g.peeks, status], () => others.map((p) => {
    const last = g.bids.findLast((b) => b.by === p.id), shout = g.outcome?.caller === p.id, peeks = g.peeks.filter((k) => k.target === p.id);
    const change = g.outcome?.changes.find((c) => c.id === p.id);
    return h("div", { class: "seat3", "data-id": p.id },
    shout ? h("div", { class: "bubble say shout" }, g.outcome.spot ? "Spot on!" : "Liar!")
      : last && (!open || g.outcome.bidder === p.id) && h("div", { class: "bubble say" + (last === bid ? " last" : "") }, String(last.qty), die(last.face, { wild: g.wild })),
    h("div", { class: "tag" + (!open && g.turn === p.id ? " turn" : "") + (p.count === 0 && !p.dice.length ? " out" : "") },
      h("span", { class: "who name" }, p.name),
      (!open || change?.delta) && h("span", { class: "marks" }, open ? null : p.dice.length ? plural(p.dice.length, "die", "dice") : "out",
        change?.delta ? h("b", { class: "later" }, (change.delta > 0 ? "+" : "−") + Math.abs(change.delta)) : null,
        !open && p.cards > 0 && h("span", { title: plural(p.cards, "card"), "aria-label": plural(p.cards, "card") }, art(ICON.card), String(p.cards)),
        !open && p.shield && h("span", { title: "Shielded", "aria-label": "Shielded" }, art(ICON.shield)),
        status[p.id]?.[0] === false && "away"),
  !open && p.dice.some((d) => d.face != null && d.shown) && h("span", { class: "marks" }, p.dice.filter((d) => d.shown && d.face != null).map((d) => die(d.face, { wild: g.wild }))),
      peeks.length > 0 && h("span", { class: "marks" }, art(ICON.peek), peeks.map((k) => die(k.face, { wild: g.wild })))));
  }));
  paint($("#centre"), [g.bids, g.phase, g.outcome, g.winner, g.turn, g.wild, g.wild_broken, g.twist, g.clockwise, g.stake, g.odds, g.last_stand], () => centre(g, bid, open));
  const pushing = g.can_push && !open;
  const look = $("#look");
  look.hidden = open || !mine?.dice.length;
  look.firstChild.textContent = C.look ? "Cover your dice" : "Press to look";
  look.setAttribute("aria-pressed", C.look);
  $("#centre").classList.toggle("plate", C.look && !open); // your tipped cup is behind the bid now
  paint($("#mine"), [mine?.dice, pushing, [...C.show], C.look, open], () => mine && (C.look || open) && mine.dice.map((d, i) => pushing && !d.shown
    ? h("button", { class: "touch", id: "my" + i, "data-i": i, "aria-label": `Show ${d.face ? FACES[d.face - 1] : "hidden die"}`, ...pressed(C.show.has(i)), onclick: () => pickDie(i) })
    : h("span", { class: "sr" }, d.face ? `Your die: ${FACES[d.face - 1]}` : "Your hidden die")));
  stage.show({ g, me: S.you, picked: C.show, fx, look: C.look, most: Math.max(S.rules.starting_dice, ...g.players.map((p) => p.dice.length)), colors: Object.fromEntries(S.members.map((m) => [m.id, m.color])) });
  drawLog($("#log"));
  if (!SOLO) drawChat($("#side-chat"));
}
function pickDie(i) {
  if (C.show.has(i)) C.show.delete(i);
  else if (C.show.size < me().dice.filter((x) => !x.shown).length - 1) C.show.add(i);
  else toast("Keep at least one die hidden");
  drawGame();
}

function centre(g, bid, open, part = open && in3d() ? "count" : "") {
  const facts = h("div", { class: "facts" },
    h("span", null, plural(g.total, "die", "dice") + " in play"),
    g.wild ? h("span", null, die(g.wild, { wild: g.wild }), "wild") : (g.wild_broken || g.twist !== "no_wilds") && h("span", null, g.wild_broken ? "Ones no longer wild" : "No wilds"),
    g.stake > 1 && h("span", null, `Losses cost ${g.stake}`),
    h("span", { "aria-label": g.clockwise ? "Play goes clockwise" : "Play goes anticlockwise" }, "Turns go", art(line(g.clockwise ? `<path d="M4 12h15M13 6l6 6-6 6"/>` : `<path d="M20 12H5M11 6l-6 6 6 6"/>`).replace("<svg", '<svg class="arrow"'))));
  if (open) {
    const o = g.outcome, caller = nameOf(o.caller), bidder = nameOf(o.bidder), you = o.bidder === S.you;
    const head = g.winner != null ? (g.winner === S.you ? "You win!" : `${nameOf(g.winner)} wins!`)
      : o.spot ? (o.correct ? "Spot on!" : "Not spot on") : o.correct ? `${bidder} ${you ? "were" : "was"} bluffing` : `${bidder} ${you ? "were" : "was"} telling the truth`;
    const what = !o.changes.length ? ["Nobody loses dice."] : o.changes.map((c) => {
      const n = nameOf(c.id), s = c.id === S.you ? "" : "s";
      if (c.shielded) return `${c.id === S.you ? "Your" : n + "’s"} shield holds.`;
      if (c.delta < 0) return `${n} lose${s} ${plural(-c.delta, "die", "dice")}${c.out ? ` and ${s ? "is" : "are"} out` : ""}.`;
      return c.delta > 0 ? `${n} win${s} back ${plural(c.delta, "die", "dice")}.` : `${n} already ha${s ? "s" : "ve"} a full hand.`;
    });
    const told = what.length > 2 ? `Everyone else loses ${plural(-Math.min(...o.changes.map((c) => c.delta)), "die", "dice")}.` : what.join(" ");
    // Over the 3D table there is only room for the count; the panel below tells the story.
    if (part === "story") return h("div", { class: "verdict story" }, h("h2", null, head), h("p", null, told));
    if (part === "count") return [h("p", { class: "small" }, "There " + (o.actual === 1 ? "is" : "are")), h("div", { class: "verdict" }, h("div", { class: "bid" }, String(o.actual), die(o.bid.face, { wild: g.wild })))];
    return [h("p", { class: "small" }, o.spot ? `${caller} called ${o.bid.qty} ${faceName(o.bid.face, o.bid.qty)} spot on` : `${caller} called liar on ${o.bid.qty} ${faceName(o.bid.face, o.bid.qty)}`),
      h("div", { class: "verdict" }, h("div", { class: "bid" }, String(o.actual), die(o.bid.face, { wild: g.wild })), h("h2", null, head),
        h("p", null, told))];
  }
  const twist = g.last_stand ? "Last stand: no wilds, and the first bid fixes the number"
    : g.twist && (g.twist === "wild_number" ? `${faceName(g.wild).replace(/^./, (c) => c.toUpperCase())} are wild this round` : TWISTS[g.twist][1].replace(/\.$/, ""));
  return [twist && h("p", { class: "twist" }, twist),
    bid ? [h("p", { class: "small" }, `${nameOf(bid.by)} bid`), h("div", { class: "bid" + (fx.bid ? " new" : "") }, String(bid.qty), die(bid.face, { wild: g.wild }))]
      : h("h2", null, g.turn === S.you ? "You open the bidding" : `${nameOf(g.turn)} opens`),
    facts, g.odds != null && h("p", { class: "small" }, `${Math.round(g.odds * 100)}% likely, from what you can see`)];
}

function drawControls(g, mine, open) {
  const my = g.turn === S.you && !open, waiting = member(S.you)?.ready;
  const el = $("#controls");
  el.classList.toggle("lean", !(S.rules.cards || S.rules.underdog)); // steady height, so the table doesn't jump
  paint(el, [open, my, g.min_bids, g.cards, g.used_card, g.can_pass, g.can_call, g.can_spot, C.qty, C.face, C.show.size, C.look, g.turn, g.phase, waiting, S.host, mine?.count, S.paused, g.total, g.wild], () => {
    const timer = [h("div", { class: "timer", id: "timer" }, h("i")), open && in3d() && centre(g, null, true, "story")];
    if (g.phase === "over") return [timer, h("p", { class: "status" }, g.winner === S.you ? "The table is yours." : "Good game."),
      S.host ? [h("button", { class: "btn gold big", id: "again", onclick: () => send({ type: "start" }) }, "Play again"),
        h("button", { class: "btn", id: "to-lobby", onclick: () => send({ type: "to_lobby" }) }, "Change players or rules")]
        : h("p", { class: "status soft" }, "Waiting for the host to deal again…")];
    const alive = mine?.count > 0;
    const humansLeft = g.players.some((p) => p.count > 0 && member(p.id)?.bot === false);
    const newGame = !humansLeft && S.host && h("button", { class: "btn gold big", id: "new-game", onclick: () => { send({ type: "to_lobby" }); send({ type: "start" }); } }, "Skip to a new game");
    if (open) return [timer, h("p", { class: "status" }, alive ? "Next round when everyone's ready" : "Next round starts soon"),
      alive && h("button", { class: "btn gold big", id: "ready", disabled: waiting, onclick: () => send({ type: "ready" }) }, waiting ? "Waiting for the others…" : "Next round"), !alive && newGame];
    if (!mine) return [timer, h("p", { class: "status" }, "You're watching. You'll get a seat next game if there's room.")];
    if (!alive) return [timer, h("p", { class: "status" }, "You're out of dice. Stick around for the finish."), newGame];

    const min = g.min_bids[C.face - 1];
    const status = !my ? `${nameOf(g.turn)} ${member(g.turn)?.connected === false ? "is away. A bot will step in soon." : "is thinking…"}`
      : C.show.size ? `Show ${plural(C.show.size, "die", "dice")} and reroll the rest`
      : g.bids.at(-1)?.by === S.you ? "Your bid came back. You have to raise it."
      : g.can_push && C.look ? "Your turn. Tap any dice you want to show." : g.can_push && !mine.dice.every((d) => d.face == null) ? "Your turn. Lift your cup to show dice." : "Your turn";
    return [timer, h("p", { class: "status" + (my ? "" : " soft") }, status),
      g.cards.length > 0 && h("div", { class: "hand" }, g.cards.map((c, i) => h("button", { class: "trick", id: "card" + i,
        disabled: !my || g.used_card || (c === "pass" && !g.can_pass), onclick: () => cardDialog(c) }, art(ICON[c]), CARDS[c][0]))),
      h("div", { class: "play" }, h("div", { class: "composer" },
        h("div", { class: "faces", role: "group", "aria-label": "Number to bid on" }, [1, 2, 3, 4, 5, 6].map((f) => {
          const b = h("button", { id: "face" + f, disabled: g.min_bids[f - 1] == null, "aria-label": faceName(f), ...pressed(my && f === C.face),
            onclick: () => { C.face = f; C.qty = g.min_bids[f - 1]; drawGame(); } });
          b.append(die(f, { wild: g.wild }));
          return b;
        }))),
      h("div", { class: "row" },
        h("div", { class: "step" },
          h("button", { id: "less", "aria-label": "Fewer dice", disabled: !my || min == null || C.qty <= min, onclick: () => nudge(-1) }, "−"),
          h("output", { "aria-label": "Quantity" }, my ? C.qty : "–"),
          h("button", { id: "more", "aria-label": "More dice", disabled: !my || C.qty >= g.total, onclick: () => nudge(1) }, "+")),
        h("button", { class: "btn gold big grow", id: "bid", disabled: !my || min == null, onclick: placeBid },
          my && min != null ? ["Bid ", String(C.qty), die(C.face, { wild: g.wild })] : "Bid")),
      h("div", { class: "row" },
        h("button", { class: "btn bone grow", id: "liar", disabled: !g.can_call, onclick: () => act({ type: "call" }) }, "Liar!"),
        S.rules.spot_on !== "off" && h("button", { class: "btn grow", id: "spot", disabled: !g.can_spot, onclick: () => act({ type: "spot" }) }, "Spot on")))];
  });
  tickTimer();
}
function nudge(by) {
  const g = game(), min = g.min_bids[C.face - 1];
  if (min == null) return;
  C.qty = Math.min(Math.max(C.qty + by, min), g.total);
  drawGame();
}
function placeBid() {
  if (!C.sent) act({ type: "bid", qty: C.qty, face: C.face, show: [...C.show] });
}
function tickTimer() {
  const t = $("#timer");
  if (!t) return;
  const left = endsAt == null ? 0 : Math.max(endsAt - performance.now(), 0);
  t.firstChild.style.transform = `scaleX(${endsAt == null ? 0 : left / span})`;
  t.classList.toggle("low", left < 6000 && game()?.phase === "bidding");
}
setInterval(tickTimer, 100);

/** Alone at the table your name is "You", so the sentences about you need the matching verb. */
const VERBS = { is: "are", passes: "pass", plays: "play" };
const aboutYou = (t) => !SOLO || !t.startsWith("You") ? t
  : t.replace(/^You's/, "Your").replace(/(^You| and) (\w+s)\b/g, (_, a, v) => `${a} ${VERBS[v] || v.slice(0, -1)}`);
function drawLog(el) {
  if (!el) return;
  const log = game()?.log || [];
  paint(el, log, () => h("ol", { class: "log" }, log.map((t) => h("li", { class: t.startsWith("—") ? "round" : "" }, aboutYou(t).replace(/^— | —$/g, "")))));
  if (el._seen !== el._key) { el._seen = el._key; el.scrollTop = el.scrollHeight; }
}
function drawChat(el) {
  if (!el) return;
  if (!el.firstChild) {
    const box = h("div", { class: "scroll chat" });
    const input = h("input", { type: "text", maxlength: 200, "aria-label": "Message", placeholder: "Say something", autocomplete: "off" });
    el.append(h("h2", null, "Chat"), box, h("div", { class: "chat" }, h("form", { onsubmit(e) {
      e.preventDefault();
      if (input.value.trim()) send({ type: "chat", text: input.value });
      input.value = "";
    } }, input, h("button", { class: "btn" }, "Send"))));
    el._box = box;
  }
  paint(el._box, S.chat, () => (S.chat.length ? S.chat.map((c) => h("p", null, h("b", null, c.name + " "), c.text)) : h("p", { class: "soft small" }, "Trash talk goes here.")));
  if (el._seen !== el._box._key) { el._seen = el._box._key; el._box.scrollTop = el._box.scrollHeight; }
}

/* ---------- Dialogs ---------- */
function showRules() {
  openDialog(setName(S.rules), (b) => paint(b, S.rules, () => ruleBoard(S.rules)));
}
function talk() {
  openDialog(SOLO ? "What happened" : "Log and chat", (b) => {
    if (!b.firstChild) b.append(h("div", { class: "scroll", id: "talk-log" }), SOLO ? "" : h("div", { id: "talk-chat" }));
    drawLog($("#talk-log"));
    if (!SOLO) drawChat($("#talk-chat"));
  });
  $("#talk-chat")?.scrollIntoView({ block: "end" });
  if (SOLO) dialog.scrollTop = dialog.scrollHeight;
}
/** A button that asks once more before doing something you can't take back. */
function sure(text, ask, go) {
  let armed = false;
  return h("button", { class: "btn", onclick(e) { if (armed) return go(); armed = true; e.currentTarget.textContent = ask; e.currentTarget.classList.add("bone"); } }, text);
}
function menu() {
  openDialog("Menu", (b) => paint(b, [muted, in3d(), S.host, !!game(), S.members.map((m) => [m.id, m.name, m.bot])], () => [
    h("button", { class: "btn", id: "m-sound", onclick: () => { muted = !muted; store.set("muted", muted); refreshDialog(); } }, muted ? "Turn sound on" : "Turn sound off"),
    h("button", { class: "btn", id: "m-3d", onclick: () => { const on = !in3d(); store.set("flat", !on); use3d(on); screen = null; render(); if (on && !in3d()) toast("3D isn't available on this device"); } }, in3d() ? "Use simple graphics" : "Use the 3D table"),
    game() && S.host && sure("Change players or rules", "End this game?", () => send({ type: "to_lobby" })),
    game() && S.host && S.members.filter((m) => !m.bot && m.id !== S.you).map((m) => sure(`Remove ${m.name}`, `Remove ${m.name} and let a bot take over?`, () => send({ type: "remove", id: m.id }))),
    !S.host && sure("Leave the table", "Leave for good?", () => { store.set("token", null); send({ type: "leave" }); }),
  ]));
}
function cardDialog(card) {
  const g = game(), pick = { target: null, die: null, face: null }, round = `${g.round}/${g.bids.length}`;
  openDialog(CARDS[card][0], (b) => {
    const now = game();
    if (now.turn !== S.you || now.phase !== "bidding" || round !== `${now.round}/${now.bids.length}`) return dialog.close();
    paint(b, pick, () => {
      const choose = (k, v, label, ...kids) => h("button", { id: `pick-${k}-${v}`, "aria-label": label, ...pressed(pick[k] === v), onclick: () => { pick[k] = v; refreshDialog(); } }, kids);
      const ready = card === "peek" ? pick.target != null : card === "loaded" ? pick.die != null && pick.face != null : true;
      return [h("p", null, CARDS[card][1]),
        card === "peek" && h("div", { class: "pick" }, now.players.filter((p) => p.id !== S.you && p.dice.some((d) => !d.shown)).map((p) => choose("target", p.id, p.name, portrait(member(p.id)?.color), p.name))),
        card === "loaded" && [h("label", null, "Which die?"), h("div", { class: "pick" }, me().dice.map((d, i) => !d.shown && choose("die", i, `Die ${i + 1}, ${d.face ? FACES[d.face - 1] : "hidden"}`, die(d.face, { wild: now.wild })))),
          h("label", null, "Turn it into"), h("div", { class: "pick" }, [1, 2, 3, 4, 5, 6].map((f) => choose("face", f, FACES[f - 1], die(f, { wild: now.wild }))))],
        h("button", { class: "btn gold big", id: "play-card", disabled: !ready, onclick: () => { act({ type: "card", card, ...pick }); dialog.close(); } }, "Play this card")];
    });
  });
}

/* ---------- Keyboard ---------- */
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || dialog.open || /^(INPUT|TEXTAREA)$/.test(e.target.tagName) || !S?.game) return;
  const click = (id) => { const b = document.getElementById(id); if (b && !b.disabled) { b.click(); e.preventDefault(); } };
  if (e.key === " " && e.target.tagName !== "BUTTON") { lookAt(!C.look); e.preventDefault(); }
  else if (/^[1-6]$/.test(e.key)) click("face" + e.key);
  else if (e.key === "ArrowUp" || e.key === "ArrowRight") click("more");
  else if (e.key === "ArrowDown" || e.key === "ArrowLeft") click("less");
  else if (e.key === "Enter" && e.target.tagName !== "BUTTON") click($("#ready") ? "ready" : "bid");
  else if (e.key.toLowerCase() === "l") click("liar");
  else if (e.key.toLowerCase() === "s") click("spot");
});

use3d(!store.get("flat"));
if (SOLO) solo().catch((e) => { $("#app").textContent = "This browser couldn't start the game: " + e.message; });
else server();
}
