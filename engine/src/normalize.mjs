// Ticker normalisation for duplicate detection.
// key  = the ticker as people read it on screen: NFKC, right-to-left overrides applied, no invisible chars,
//        no leading $, uppercase.  "  $pepe " -> "PEPE",  "‮TDSU" (shows as USDT) -> "USDT"
// skel = lookalike skeleton: key with Unicode confusables (UTS #39) mapped to Latin, separators removed and
//        decoy affixes stripped.  "PEPE2", "PEPE-NEW", "ΡΕΡΕ" (Greek), "ꓑEꓑE" (Lisu), "PEPE OFFICIAL" -> "PEPE"
import { CONFUSABLES } from "./confusables.mjs";

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;
const RLO = "‮", POP = /[‬⁩]/; // right-to-left override, and the marks that end it

// digits that stand in for letters; applied after decoy affixes are stripped so "PEPE1" -> "PEPE", "S0L" -> "SOL"
const DIGIT_LOOKALIKE = { "0": "O", "1": "I", "5": "S" };

const DECOY_SUFFIX = /(OFFICIAL|OFFICAL|REAL|NEW|LEGIT|TRUE|ORIGINAL|ORIG|THE|V\d{1,3}|\d{1,6})$/;
const DECOY_PREFIX = /^(OFFICIAL|REAL|NEW|THE|TRUE|ORIGINAL)/;

// What the screen shows: text after an RLO is drawn right to left until a pop mark (or the end).
function visualOrder(s) {
  let out = "", i = 0;
  while (i < s.length) {
    const at = s.indexOf(RLO, i);
    if (at < 0) { out += s.slice(i); break; }
    out += s.slice(i, at);
    const rest = s.slice(at + 1), end = rest.search(POP);
    const run = end < 0 ? rest : rest.slice(0, end);
    out += [...run].reverse().join("");
    i = at + 1 + run.length + (end < 0 ? 0 : 1);
  }
  return out;
}

// True when the symbol uses a right-to-left override: the text on screen is not the text stored.
export function bidiOverride(symbol) {
  return typeof symbol === "string" && symbol.includes(RLO);
}

export function tickerKey(symbol) {
  if (typeof symbol !== "string") return "";
  return visualOrder(symbol.normalize("NFKC")).replace(INVISIBLE, "").trim().replace(/^\$+/, "").toUpperCase();
}

export function skeleton(symbol) {
  let s = tickerKey(symbol);
  if (!s) return "";
  // map confusables (Lisu, Cherokee, Armenian, Cyrillic, Greek, stroked Latin, mathematical letters…)
  s = [...s].map((c) => CONFUSABLES[c] ?? c).join("").toUpperCase();
  // strip diacritics: É -> E
  s = s.normalize("NFD").replace(/\p{M}+/gu, "");
  // keep letters/digits of any script, drop separators and symbols
  s = s.replace(/[^\p{L}\p{N}]+/gu, "");
  const base = s;
  // strip decoy affixes repeatedly, but never down to nothing (a ticker that IS "NEW" stays "NEW")
  for (let i = 0; i < 3; i++) {
    const t = s.replace(DECOY_SUFFIX, "").replace(DECOY_PREFIX, "");
    if (t.length < 2 || t === s) break;
    s = t;
  }
  // digit lookalikes only inside a ticker that has letters ("S0L" -> "SOL"; "420" stays "420")
  if (/\p{L}/u.test(s)) s = [...s].map((c) => DIGIT_LOOKALIKE[c] ?? c).join("");
  return s || base;
}

// A spoof signal: Latin letters mixed with letters of another script that look Latin, or a ticker written
// entirely in Latin-looking letters of other scripts ("ՍЅᎠТ"), or one that uses a right-to-left override.
export function mixedScript(symbol) {
  if (bidiOverride(symbol)) return true;
  const k = tickerKey(symbol);
  let latin = 0, lookalike = 0, letters = 0;
  for (const c of k) {
    if (!/\p{L}/u.test(c)) continue;
    letters++;
    if (/\p{Script=Latin}/u.test(c) && c.charCodeAt(0) < 128) latin++;
    else if (CONFUSABLES[c]) lookalike++;
  }
  return lookalike > 0 && (latin > 0 || lookalike === letters);
}
