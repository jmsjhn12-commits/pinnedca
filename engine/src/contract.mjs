// Contract checks: what the token's code can do, each check with its reason.
// Our own reads: is the code the launchpad's usual template (masked bytecode fingerprint), is it a proxy,
// who owns it. A second opinion from GoPlus (free, no key, covers chain 4663): taxes, honeypot, mint, blacklist…
import { keccak256 } from "viem";

const ADDR = /^0x[0-9a-f]{40}$/;
const ZERO = /^0x0{40}$/, DEAD = "0x000000000000000000000000000000000000dead";
const SLOT_1967 = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const SLOT_BEACON = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
const SLOT_ADMIN = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
const REVERT = /revert|execution|invalid opcode|out of gas/i;

// true when the code contains a DELEGATECALL opcode (outside PUSH data): it can run another contract's code as its own
export function delegates(code) {
  const b = Buffer.from(code.slice(2), "hex");
  for (let i = 0; i < b.length; i++) {
    const op = b[i];
    if (op === 0xf4) return true;
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
  }
  return false;
}
const GOPLUS = "https://api.gopluslabs.io/api/v1/token_security/4663?contract_addresses=";
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";

// clone patterns: ERC-1167 and Solady LibClone; the implementation address follows the prefix
const CLONES = [/^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/, /^0x3d3d3d3d363d3d37363d73([0-9a-f]{40})5af43d3d93803e602a57fd5bf3$/];

// hash of the code with PUSH20..PUSH32 operands zeroed (per-token immutables) and the CBOR metadata tail removed
export function maskedHash(code) {
  let b = Buffer.from(code.slice(2), "hex");
  if (b.length > 2) { const meta = b.readUInt16BE(b.length - 2); if (meta + 2 < b.length && meta < 200) b = b.subarray(0, b.length - meta - 2); }
  const out = Buffer.from(b);
  for (let i = 0; i < out.length; i++) {
    const op = out[i];
    if (op >= 0x60 && op <= 0x7f) { const n = op - 0x5f; if (op >= 0x73) out.fill(0, i + 1, Math.min(out.length, i + 1 + n)); i += n; }
  }
  return keccak256(out);
}

const short = (a) => (a && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

export function makeContracts({ db, rpc, log = () => {}, fetchImpl = fetch }) {
  db.exec(`CREATE TABLE IF NOT EXISTS templates (launchpad TEXT NOT NULL, hash TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (launchpad, hash));
    CREATE TABLE IF NOT EXISTS codeinfo (address TEXT PRIMARY KEY, hash TEXT, impl TEXT, size INTEGER, at INTEGER NOT NULL);`);
  if (!db.prepare("PRAGMA table_info(codeinfo)").all().some((c) => c.name === "deleg")) db.exec("ALTER TABLE codeinfo ADD COLUMN deleg INTEGER");
  const tok = db.prepare("SELECT address, launchpad, creator, sender FROM tokens WHERE address = ?");
  // same rule as deployer.mjs: the launch event's creator, else the launch transaction's sender
  const launchesBy = db.prepare("SELECT (SELECT COUNT(*) FROM tokens INDEXED BY tokens_creator WHERE creator = ?1) + (SELECT COUNT(*) FROM tokens INDEXED BY tokens_sender WHERE sender = ?1 AND creator IS NULL) n");
  const bump = db.prepare("INSERT INTO templates (launchpad, hash, n) VALUES (?, ?, 1) ON CONFLICT(launchpad, hash) DO UPDATE SET n = n + 1");
  const variants = db.prepare("SELECT hash, n FROM templates WHERE launchpad = ? ORDER BY n DESC");
  const total = db.prepare("SELECT SUM(n) n FROM templates WHERE launchpad = ?");
  const seen = db.prepare("SELECT * FROM codeinfo WHERE address = ?");
  const putSeen = db.prepare("INSERT OR REPLACE INTO codeinfo (address, hash, impl, size, at, deleg) VALUES (?, ?, ?, ?, ?, ?)");
  const sample = db.prepare("SELECT address FROM tokens WHERE launchpad = ? AND meta = 1 ORDER BY RANDOM() LIMIT 12");
  // launchpads ship new token versions (Doppler: one implementation per front end such as Bankr), so also learn from recent launches
  const recent = db.prepare("SELECT address FROM tokens WHERE launchpad = ? AND meta = 1 ORDER BY block DESC LIMIT 24");

  // the code fingerprint of one address (clones are fingerprinted by their implementation)
  async function fingerprint(address) {
    const hit = seen.get(address);
    if (hit && hit.deleg != null) return hit;
    const code = String(await rpc.call("eth_getCode", [address, "latest"]) || "0x").toLowerCase();
    if (code === "0x") return null;
    let impl = null, hash;
    for (const re of CLONES) { const m = re.exec(code); if (m) impl = "0x" + m[1]; }
    if (impl) { const inner = await fingerprint(impl); hash = inner ? "clone:" + inner.hash : "clone:?"; }
    else hash = maskedHash(code);
    const row = { address, hash, impl, size: (code.length - 2) / 2, at: Date.now(), deleg: !impl && delegates(code) ? 1 : 0 };
    putSeen.run(row.address, row.hash, row.impl, row.size, row.at, row.deleg);
    return row;
  }

  // learn each launchpad's templates from a random dozen plus its latest launches, again once a day.
  // A launchpad can have several templates (one per token version); each one seen on 3+ tokens and 5%+ of the sample counts.
  const learning = new Map();
  async function template(launchpad) {
    const prev = learning.get(launchpad);
    if (!prev || Date.now() - prev.at > 86_400_000) {
      const fresh = (total.get(launchpad)?.n || 0) < 8;
      learning.set(launchpad, { at: Date.now(), p: (async () => {
        const rows = [...(fresh ? sample.all(launchpad) : []), ...recent.all(launchpad)];
        for (const r of new Map(rows.map((x) => [x.address, x])).values()) { const f = await fingerprint(r.address).catch(() => null); if (f) bump.run(launchpad, f.hash); }
      })().catch((e) => log("template learn", launchpad, e.message)) });
    }
    await learning.get(launchpad).p;
    const n = total.get(launchpad)?.n || 0;
    const list = variants.all(launchpad).filter((v) => v.n >= 3 && v.n / n >= 0.05).map((v) => ({ hash: v.hash, share: v.n / n, n }));
    return list.length ? { hash: list[0].hash, share: list[0].share, n, variants: list } : null;
  }

  const wordAddr = (w) => (w && w.length >= 66 ? "0x" + w.slice(-40) : null);
  async function ownerOf(address) {
    const r = await rpc.call("eth_call", [{ to: address, data: "0x8da5cb5b" }, "latest"]).catch((e) => { if (REVERT.test(String(e?.message))) return null; throw e; });
    return r && r.length >= 66 ? wordAddr(r).toLowerCase() : null;
  }

  // GoPlus second opinion, cached 30 minutes, at most ~1 call/second overall
  const gp = new Map(); let gpLast = 0;
  async function goplus(address) {
    const hit = gp.get(address);
    if (hit && Date.now() - hit.at < 1_800_000) return hit.v;
    const wait = gpLast + 1100 - Date.now();
    if (wait > 20_000) return null; // busy: answer without the second opinion rather than queue forever
    gpLast = Math.max(Date.now(), gpLast + 1100);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const r = await fetchImpl(GOPLUS + address, { signal: AbortSignal.timeout(15_000) });
      const j = r.ok ? await r.json() : null;
      const v = j?.result?.[address] || null;
      if (gp.size > 2000) gp.clear();
      gp.set(address, { at: Date.now(), v });
      return v;
    } catch { return null; }
  }

  const flag = (v) => (v === "1" ? true : v === "0" ? false : null);
  const taxPct = (v) => (v === "" || v == null ? null : Math.round(Number(v) * 1000) / 10);

  const memo = new Map();
  async function check(address) {
    const a = String(address || "").toLowerCase();
    if (!ADDR.test(a)) return null;
    const hit = memo.get(a);
    if (hit && Date.now() - hit.at < 600_000) return hit.v;
    const t = tok.get(a);
    if (!t) return null; // only indexed tokens: arbitrary addresses would fill the queue and the table
    const ERR = Symbol("rpc");
    const slot = (k) => rpc.call("eth_getStorageAt", [a, k, "latest"]).catch(() => ERR);
    const [fp, owner, implSlot, beaconSlot, adminSlot, g] = await Promise.all([
      fingerprint(a).catch(() => ERR), ownerOf(a).catch(() => ERR), slot(SLOT_1967), slot(SLOT_BEACON), slot(SLOT_ADMIN), goplus(a),
    ]);
    const unread = [fp, owner, implSlot, beaconSlot, adminSlot].some((x) => x === ERR);
    const tpl = t && t.launchpad !== "registry" ? await template(t.launchpad).catch(() => null) : null;
    const checks = [];
    const add = (id, status, title, why) => checks.push({ id, status, title, why });

    // 1. template
    if (fp === ERR) add("code", "info", "Code not read", "The node didn't answer; try again in a minute.");
    else if (!fp) {
      add("code", "bad", "No contract code", "There is no contract at this address, so it cannot be a token.");
      return { address: a, checks, at: Date.now(), bad: 1, warn: 0 };
    }
    const match = fp && fp !== ERR && tpl ? tpl.variants.find((v) => v.hash === fp.hash) : null;
    const standard = !!match;
    if (fp === ERR) { /* already said */ }
    else if (standard) add("code", "ok", "Standard launchpad code", `Same code as ${Math.round(match.share * 100)}% of the ${tpl.n} sampled tokens from this launchpad: no extra functions were added to this one.`);
    else if (tpl) add("code", "warn", "Different code from its launchpad", "Most tokens from this launchpad share one template; this one does not. Custom code can hide extra powers. Read the contract before buying.");
    else add("code", "info", "Code not compared", t?.launchpad === "registry" ? "Issuer-listed token: not a launchpad template." : "Not enough tokens from this launchpad to learn its template yet.");

    // 2. proxy / upgradeable
    const set = (w) => { const x = w !== ERR ? wordAddr(w) : null; return x && !ZERO.test(x) ? x : null; };
    const impl1967 = set(implSlot), beacon = set(beaconSlot), admin = set(adminSlot);
    const live = fp && fp !== ERR;
    if (beacon) add("proxy", "warn", "Upgradeable (beacon proxy)", `Its code comes from the beacon at ${beacon}. Whoever controls that beacon can change what the token does.`);
    else if (impl1967) add("proxy", "warn", "Upgradeable (proxy)", `The code can be replaced: its EIP-1967 implementation slot points to ${impl1967}${admin ? `, upgrades by ${admin}` : ""}. Whoever controls upgrades can change what the token does.`);
    else if (live && fp.impl) add("proxy", "info", standard ? "Shared clone" : "Clone", standard ? `A minimal clone of ${fp.impl}, an implementation many tokens of this launchpad share. Clones of this kind cannot be upgraded.` : `A minimal clone of ${fp.impl}. Clones of this kind cannot be upgraded, but that implementation is not one this launchpad's tokens usually use.`);
    else if ([implSlot, beaconSlot].includes(ERR) || !live) add("proxy", "info", "Upgradeability not read", "The node didn't answer for the proxy slots; try again in a minute.");
    else if (fp.deleg) add("proxy", standard ? "info" : "warn", "Runs other contracts' code", `No standard proxy slot is set, but the code contains DELEGATECALL: it can execute another contract's code as its own.${standard ? " This is part of the launchpad's shared template." : " Read how that target is chosen."}`);
    else add("proxy", "ok", "Not upgradeable", "No proxy slot, no clone pattern and no DELEGATECALL: the code you see is the code that runs.");

    // 3. owner
    if (owner === ERR) add("owner", "info", "Owner not read", "The node didn't answer; try again in a minute.");
    else if (owner == null) add("owner", "ok", "No owner function", "owner() does not exist, so no single address has owner powers through it.");
    else if (ZERO.test(owner) || owner === DEAD) add("owner", "ok", "Ownership renounced", `owner() returns ${owner}.`);
    else add("owner", live && fp.impl ? "info" : "warn", "Has an owner", `owner() returns ${owner}.${live && fp.impl ? " For clones this is usually the launchpad's shared admin." : " That address may hold special powers; see the checks below."}`);

    // 4. GoPlus second opinion
    if (g) {
      const src = "Source: GoPlus.";
      const hp = flag(g.is_honeypot), cs = flag(g.cannot_sell_all);
      if (hp) add("honeypot", "bad", "Honeypot per GoPlus", `GoPlus simulated a sell and it failed or was blocked. ${src}`);
      else if (hp === false) add("honeypot", "ok", "Sells work per GoPlus", `GoPlus simulated a buy and a sell.${cs ? " Selling the whole balance is blocked." : ""} ${src}`);
      const bt = taxPct(g.buy_tax), st = taxPct(g.sell_tax);
      if (bt != null || st != null) add("tax", (st ?? 0) > 10 || (bt ?? 0) > 10 ? "bad" : (st ?? 0) > 0 || (bt ?? 0) > 0 ? "warn" : "ok", `Tax: buy ${bt ?? "?"}% · sell ${st ?? "?"}%`, `${flag(g.slippage_modifiable) ? "The tax can be changed by the owner. " : ""}${src}`);
      const powers = [["is_mintable", "can mint new tokens"], ["owner_change_balance", "owner can change balances"], ["hidden_owner", "has a hidden owner"],
        ["is_blacklisted", "can blacklist wallets"], ["transfer_pausable", "transfers can be paused"], ["can_take_back_ownership", "ownership can be taken back"],
        ["selfdestruct", "can self-destruct"], ["personal_slippage_modifiable", "can set a tax per wallet"]].filter(([k]) => flag(g[k])).map(([, t]) => t);
      // powers that come with the launchpad's own shared template apply to every token from it: report, but do not alarm
      if (powers.length && standard) add("powers", "info", "Launchpad template powers", `${powers.join("; ")}. These come with the launchpad's shared code and apply to every token launched there, not something this creator added. ${src}`);
      else add("powers", powers.length ? "bad" : "ok", powers.length ? "Special powers found" : "No special powers found", powers.length ? `${powers.join("; ")}. ${src}` : `No mint, blacklist, pause, hidden owner or balance-changing functions. ${src}`);
      // contracts (pools, launchpad curves, lockers) hold supply for everyone: count wallets only
      const holders = (g.holders || []).filter((h) => h.address.toLowerCase() !== POOL_MANAGER && h.address.toLowerCase() !== DEAD && !ZERO.test(h.address.toLowerCase()) && String(h.is_contract) !== "1");
      const top10 = holders.slice(0, 10).reduce((s, h) => s + Number(h.percent || 0), 0) * 100;
      if (g.holders) add("holders", top10 > 50 ? "bad" : top10 > 25 ? "warn" : "ok", `Top 10 wallets hold ${Math.round(top10 * 10) / 10}%`, `Pools, launchpad curves and burn addresses excluded. ${src}`);
      const same = Number(g.honeypot_with_same_creator || 0);
      // GoPlus's "creator" is often the launchpad factory or a shared launcher: then the count covers everyone who launched through it
      const gc = String(g.creator_address || "").toLowerCase();
      const own = String(t?.creator || t?.sender || "").toLowerCase();
      const shared = !gc || (own && gc !== own) || (launchesBy.get(gc)?.n || 0) > 50 || (own && (launchesBy.get(own)?.n || 0) > 50);
      if (same > 0 && t?.launchpad !== "registry") add("creator", shared ? "info" : "warn", shared ? `Launcher shared with ${same} GoPlus-flagged honeypot${same > 1 ? "s" : ""}` : `${same} honeypot${same > 1 ? "s" : ""} from the same creator`, shared ? `GoPlus counts ${same} honeypot${same > 1 ? "s" : ""} from ${short(gc) || "the creator address"}, which is a launchpad factory or shared launcher used by many people. It says nothing about this token's own creator. ${src}` : `GoPlus counts ${same} other token${same > 1 ? "s" : ""} from this creator address that it marks as honeypots. ${src}`);
    } else add("goplus", "info", "Second opinion unavailable", "GoPlus had no data for this contract yet (new tokens take a few minutes).");

    const v = { address: a, checks, at: Date.now(), partial: unread, bad: checks.filter((c) => c.status === "bad").length, warn: checks.filter((c) => c.status === "warn").length };
    if (memo.size > 1000) memo.clear();
    if (!unread) memo.set(a, { at: Date.now(), v }); // an answer with gaps is not kept
    return v;
  }

  return { check, fingerprint, template };
}
