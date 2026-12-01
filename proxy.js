// Web-Proxy für den Browser im Spiel („Die Flucht 3D“). Pfad im GitHub-Projekt: api/proxy.js (neben api/ops.js)
// Holt eine Webseite für das Spiel, entfernt die Einbett-Sperre, schaltet Skripte ab und leitet Links/Formulare wieder durch den Proxy.
// Grenzen: Seiten, die ohne JavaScript nicht gehen (YouTube, Google-Suche, Anmeldungen), bleiben leer oder zeigen nur Text.
import dns from "node:dns/promises";
import net from "node:net";

const MAX_BYTES = 3 * 1024 * 1024;
const UA = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  return s === "::1" || s === "::" || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe80") || s.startsWith("::ffff:") || s.startsWith("ff");
}
async function safeUrl(raw) {                       // nur http/https, keine internen Adressen
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  if (u.port && !["80", "443"].includes(u.port)) return null;
  const h = u.hostname.replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return null;
  if (net.isIP(h)) return privateIp(h) ? null : u;
  try {
    const addrs = await dns.lookup(h, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
  } catch { return null; }
  return u;
}
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const px = (u) => "/api/proxy?u=" + encodeURIComponent(u);
const abs = (v, base) => { try { return new URL(v.trim(), base).href; } catch { return null; } };

function rewrite(html, base) {
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  html = html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "").replace(/<script\b[^>]*\/?>/gi, "");
  html = html.replace(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi, "$1");
  html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(content-security-policy|x-frame-options)[^>]*>/gi, "");
  html = html.replace(/<(iframe|object)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/<\/?(iframe|frame|object|embed|base)\b[^>]*>/gi, "");
  html = html.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, (m) => {
    const c = /content\s*=\s*["']?\s*\d*\s*;\s*url=([^"'>]+)/i.exec(m); const t = c && abs(c[1], base);
    return t ? `<meta http-equiv="refresh" content="0;url=${esc(px(t))}">` : "";
  });
  // Formulare: Ziel-Adresse als verstecktes Feld, damit GET-Formulare funktionieren
  html = html.replace(/<form\b([^>]*)>/gi, (m, attrs) => {
    const a = /\baction\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const target = abs(a ? (a[2] ?? a[3] ?? a[4]) : "", base) || base;
    const method = ((/\bmethod\s*=\s*["']?(\w+)/i.exec(attrs) || [])[1] || "get").toLowerCase();
    const clean = attrs.replace(/\b(action|method|target)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    if (method === "post") return `<form${clean} method="post" action="${esc(px(target))}">`;
    return `<form${clean} method="get" action="/api/proxy"><input type="hidden" name="__pu" value="${esc(target)}">`;
  });
  // Links über den Proxy, alles andere (Bilder, Stile) direkt mit absoluter Adresse
  html = html.replace(/<a\b([^>]*)>/gi, (m, attrs) => {
    const h = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!h) return m;
    const raw = (h[2] ?? h[3] ?? h[4] ?? "").replace(/&amp;/g, "&");
    if (/^(#|javascript:|mailto:|tel:|data:)/i.test(raw.trim())) return `<a${attrs.replace(h[0], "")}>`;
    const t = abs(raw, base);
    const clean = attrs.replace(h[0], "").replace(/\btarget\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    return t ? `<a${clean} href="${esc(px(t))}">` : `<a${clean}>`;
  });
  html = html.replace(/\b(src|poster|data-src)\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, k, q, a, b) => {
    const t = abs((a ?? b ?? "").replace(/&amp;/g, "&"), base); return t && /^https?:/.test(t) ? `${k}="${esc(t)}"` : m;
  });
  html = html.replace(/<link\b([^>]*?)\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, pre, q, a, b) => {
    const t = abs((a ?? b ?? "").replace(/&amp;/g, "&"), base); return t ? `<link${pre}href="${esc(t)}"` : m;
  });
  html = html.replace(/<img\b/gi, '<img loading="lazy" decoding="async"');
  html = html.replace(/\bsrcset\s*=\s*("[^"]*"|'[^']*')/gi, "");
  const head = `<meta name="referrer" content="no-referrer"><base target="_self">`;
  return /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (m) => m + head) : head + html;
}
const send = (res, code, type, body) => { res.statusCode = code; res.setHeader("content-type", type); res.end(body); };
const page = (title, msg) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:24px;color:#202124"><h2>${esc(title)}</h2><p>${esc(msg)}</p>`;


// ===== Suche: holt Ergebnislisten von Suchmaschinen-Seiten (ohne JavaScript) und gibt sie als JSON zurück =====
const strip = (h) => String(h || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/\s+/g, " ").trim();
function bingUrl(h) {                                  // Bing verpackt Links manchmal: bing.com/ck/a?...&u=a1<base64>
  try {
    const u = new URL(h.replace(/&amp;/g, "&"));
    if (/bing\.com$/.test(u.hostname) && u.pathname.startsWith("/ck/a")) {
      const p = u.searchParams.get("u") || "";
      if (p.startsWith("a1")) { const d = Buffer.from(p.slice(2).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); if (/^https?:\/\//.test(d)) return d; }
      return null;
    }
    return u.href;
  } catch { return null; }
}
function parseBing(html) {
  const out = [];
  for (const m of html.matchAll(/<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)) {
    const a = /<h2[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(m[1]); if (!a) continue;
    const u = bingUrl(a[1]); if (!u) continue;
    const d = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(m[1]);
    out.push({ t: strip(a[2]), u, d: strip(d && d[1]).slice(0, 300) });
  }
  return out;
}
function parseMojeek(html) {
  const out = [];
  for (const m of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const a = /<a\b[^>]*class="[^"]*\btitle\b[^"]*"[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(m[1]) || /<a\b[^>]*href="(https?:[^"]+)"[^>]*class="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(m[1]); if (!a) continue;
    const d = /<p\b[^>]*class="[^"]*\bs\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(m[1]);
    out.push({ t: strip(a[2]), u: a[1].replace(/&amp;/g, "&"), d: strip(d && d[1]).slice(0, 300) });
  }
  return out;
}
function parseDdg(html) {
  const out = [];
  for (const m of html.matchAll(/<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*class="[^"]*result__a|$)/gi)) {
    let u = m[1].replace(/&amp;/g, "&"); const g = /[?&]uddg=([^&]+)/.exec(u); if (g) u = decodeURIComponent(g[1]); if (u.startsWith("//")) u = "https:" + u; if (!/^https?:/.test(u)) continue;
    const d = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(a|td|div)>/i.exec(m[3]);
    out.push({ t: strip(m[2]), u, d: strip(d && d[1]).slice(0, 300) });
  }
  return out;
}
const ENGINES = [
  ["Bing", (q) => "https://www.bing.com/search?q=" + encodeURIComponent(q) + "&setlang=de&cc=DE&count=15", parseBing],
  ["Mojeek", (q) => "https://www.mojeek.com/search?q=" + encodeURIComponent(q) + "&lb=de", parseMojeek],
  ["DuckDuckGo", (q) => "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q) + "&kl=de-de", parseDdg],
];
async function webSearch(q) {                              // alle Suchmaschinen gleichzeitig fragen, die erste mit Treffern (in Reihenfolge) gewinnt
  const tried = [];
  const jobs = ENGINES.map(async ([name, mk, parse]) => {
    try {
      const r = await fetch(mk(q), { signal: AbortSignal.timeout(5000), redirect: "follow", headers: { "user-agent": UA, "accept": "text/html,*/*;q=0.8", "accept-language": "de-DE,de;q=0.9,en;q=0.6" } });
      const html = await r.text();
      const res = parse(html).filter((x) => x.t && x.u).slice(0, 15);
      tried.push(name + ":" + r.status + ":" + res.length);
      return { src: name, results: res };
    } catch (e) { tried.push(name + ":" + (e && e.name || "err")); return { src: name, results: [] }; }
  });
  for (const j of jobs) { const r = await j; if (r.results.length) return { ...r, tried }; }
  return { src: "", results: [], tried };
}

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");   // (Suchergebnisse unten setzen eigenes kurzes Caching)
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "sandbox allow-forms allow-popups");   // ohne Skripte, eigene (leere) Herkunft → kann nichts aus dem Spiel auslesen
  const q = req.query || {};
  if (q.s) {
    const ref0 = req.headers.referer || req.headers.origin || "";
    if (ref0 && req.headers.host && !ref0.includes(req.headers.host)) return send(res, 403, "application/json", "{}");
    const out = await webSearch(String(q.s).slice(0, 200));
    if (out.results.length) res.setHeader("cache-control", "public, s-maxage=300");
    return send(res, 200, "application/json; charset=utf-8", JSON.stringify(out));
  }
  if (q.ping) return send(res, 200, "text/plain", "ok");
  if (req.method !== "GET" && req.method !== "POST") { res.statusCode = 405; return res.end(); }
  const ref = req.headers.referer || req.headers.origin || "";
  if (ref && req.headers.host && !ref.includes(req.headers.host)) return send(res, 403, "text/html; charset=utf-8", page("Nicht erlaubt", "Der Proxy ist nur für das Spiel gedacht."));
  let target = q.u ? String(q.u) : "";
  let body;
  if (req.method === "GET" && q.__pu) {              // Formular (GET): Felder an die Zieladresse hängen
    try { const t = new URL(String(q.__pu)); const sp = new URLSearchParams(); for (const k of Object.keys(q)) if (k !== "__pu" && k !== "u") [].concat(q[k]).forEach((v) => sp.append(k, v)); t.search = sp.toString(); target = t.href; } catch { target = ""; }
  }
  if (req.method === "POST") { const b = req.body; body = typeof b === "string" ? b : b && typeof b === "object" ? new URLSearchParams(b).toString() : undefined; }
  let url = await safeUrl(target);
  if (!url) return send(res, 400, "text/html; charset=utf-8", page("Adresse nicht möglich", "Diese Adresse darf der Browser im Spiel nicht öffnen."));
  try {
    let r, method = req.method;
    for (let i = 0; i < 6; i++) {
      r = await fetch(url.href, { method, body: method === "POST" ? body : undefined, redirect: "manual", signal: AbortSignal.timeout(6000), headers: { "user-agent": UA, "accept": "text/html,application/xhtml+xml,*/*;q=0.8", "accept-language": "de-DE,de;q=0.9,en;q=0.7", ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}) } });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
        const nu = await safeUrl(new URL(r.headers.get("location"), url).href);
        if (!nu) return send(res, 400, "text/html; charset=utf-8", page("Weiterleitung blockiert", "Das Ziel darf nicht geöffnet werden."));
        url = nu; if (r.status !== 307 && r.status !== 308) method = "GET"; continue;
      }
      break;
    }
    const ct = r.headers.get("content-type") || "application/octet-stream";
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) return send(res, 413, "text/html; charset=utf-8", page("Zu groß", "Diese Datei ist für den Browser im Spiel zu groß."));
    if (/text\/html|application\/xhtml/i.test(ct)) {
      let charset = (/charset=([\w-]+)/i.exec(ct) || [])[1] || (/<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString("latin1")) || [])[1] || "utf-8";
      let txt; try { txt = new TextDecoder(charset).decode(buf); } catch { txt = buf.toString("utf8"); }
      const vis = txt.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "").replace(/<style\b[\s\S]*?<\/style\s*>/gi, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (vis.length < 200 && /<script\b/i.test(txt)) {          // fast nur Skripte → ohne JavaScript leer: sofort Hinweis statt endlos laden
        const link = esc(url.href);
        return send(res, 200, "text/html; charset=utf-8", `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;text-align:center;padding:40px 20px;color:#202124"><div style="font-size:54px">⚡</div><h2>Diese Seite braucht JavaScript</h2><p style="color:#5f6368">Sie funktioniert nur in einem richtigen Browser.</p><p><a target="_blank" rel="noopener" href="${link}" style="display:inline-block;background:#4285f4;color:#fff;text-decoration:none;font-weight:700;padding:14px 26px;border-radius:18px">Extern öffnen ↗</a></p>`);
      }
      return send(res, r.status === 404 ? 404 : 200, "text/html; charset=utf-8", rewrite(txt, url.href));
    }
    return send(res, 200, ct, buf);
  } catch (e) {
    return send(res, 502, "text/html; charset=utf-8", page("Seite nicht erreichbar", "Die Seite hat nicht geantwortet (" + (e && e.name || "Fehler") + ")."));
  }
}
