// Outbound requests to addresses that come from users (websites, logo URLs, metadata links).
// The private-address check runs inside the socket's own DNS lookup, so the connection goes to exactly the
// address that was checked: a hostname that answers "public" to a first lookup and "127.0.0.1" to the next
// (DNS rebinding) can't slip through. Redirects are never followed here; callers follow them hop by hop.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import { isIP } from "node:net";

export function privateAddress(ip) {
  const v = String(ip).toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(v) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return privateAddress(mapped[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
    if (hex) { const n = parseInt(hex[1], 16), m = parseInt(hex[2], 16); return privateAddress(`${n >> 8}.${n & 255}.${m >> 8}.${m & 255}`); }
    return /^(::1?$|fc|fd|fe[89ab]|ff|64:ff9b|2001:db8|::)/.test(v);
  }
  if (isIP(v) !== 4) return true;
  return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.1[89]\.|22[4-9]\.|2[3-5]\d\.|255\.)/.test(v);
}

// a drop-in for the socket's lookup that refuses private answers
export function publicLookup(hostname, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return callback(err);
    if (!addrs?.length || addrs.some((a) => privateAddress(a.address))) return callback(Object.assign(new Error("host resolves to a private address"), { code: "EPRIVATE" }));
    if (options?.all) return callback(null, addrs);
    callback(null, addrs[0].address, addrs[0].family);
  });
}

// fetch-shaped: resolves to { ok, status, headers.get, body.getReader, text, json }; the body is capped
export function safeFetch(url, { headers = {}, signal, maxBytes = 8 * 1024 * 1024, method = "GET" } = {}) {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") return Promise.reject(new Error("only http(s) urls"));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && privateAddress(host)) return Promise.reject(new Error("private address"));
  const lib = u.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers: { "user-agent": "PinnedCA/1.0", ...headers }, lookup: publicLookup, signal }, (res) => {
      const parts = []; let n = 0;
      res.on("data", (c) => { n += c.length; if (n > maxBytes) { res.destroy(); reject(new Error("response too large")); } else parts.push(c); });
      res.on("error", reject);
      res.on("end", () => {
        const body = Buffer.concat(parts);
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: { get: (k) => { const v = res.headers[String(k).toLowerCase()]; return v == null ? null : Array.isArray(v) ? v.join(", ") : String(v); } },
          body: { getReader: () => { let done = false; return { read: async () => (done ? { done: true } : ((done = true), { done: false, value: body })), cancel: async () => {} }; } },
          text: async () => body.toString("utf8"),
          json: async () => JSON.parse(body.toString("utf8")),
        });
      });
    });
    req.on("error", reject);
    req.end();
  });
}
