// Packs the page and the WebAssembly engine into one HTML file that needs no server.
// Usage: node tools/build-solo.mjs <liars.wasm> <out.html>
import { readFileSync, writeFileSync } from "node:fs";
const [wasm, out] = process.argv.slice(2);
const web = (f) => readFileSync(new URL("../web/" + f, import.meta.url));
const b64 = (b) => b.toString("base64");
const css = web("style.css").toString().replace(/url\((fonts\/[^)]+)\)/g, (_, f) => `url(data:font/woff2;base64,${b64(web(f))})`);
const swap = (html, from, to) => { if (!html.includes(from)) throw new Error("missing " + from); return html.replace(from, () => to); };
let html = web("index.html").toString();
html = swap(html, "</title>", `</title>
<meta name="claude:search" content="Liar's dice, the bluffing dice game also known as Perudo, Dudo or Pirate's Dice. Sit at a realistic 3D board in green velvet and polished wood, with leather dice cups and computer players, on a phone or a computer: bid, call liar, call spot on, play trick cards. House rules and presets can be changed between games.">`);
html = swap(html, '<link rel="icon" href="icon.svg">\n', "");
html = swap(html, '<link rel="stylesheet" href="style.css">', `<style>\n${css}</style>`);
const inline = (f) => { const js = web(f).toString(); if (/<\/script/i.test(js)) throw new Error(f + " would close its own tag"); return `<script>\n${js}</script>`; };
html = swap(html, '<script src="vendor/three.js?v=188"></script>', inline("vendor/three.js"));
html = swap(html, '<script src="scene.js"></script>', inline("scene.js"));
html = swap(html, '<script src="app.js"></script>', `<script>window.LIARS_SOLO = { wasm: "${b64(readFileSync(wasm))}" };</script>\n${inline("app.js")}`);
writeFileSync(out, html);
console.log(out, html.length);
