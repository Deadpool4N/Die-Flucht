// Mikrotransaktionen für „Die Flucht 3D“ – VORBEREITET, STANDARDMÄSSIG AUS.
// Pfad im GitHub-Projekt: api/pay.js. Läuft nur, wenn in Vercel BEIDE Werte gesetzt sind: MT_ENABLED=1 und STRIPE_SECRET_KEY (den trägst du selbst dort ein).
// Kartendaten gehen NIE durch das Spiel oder diesen Server: Bezahlt wird auf der fertigen Stripe-Checkout-Seite.
// Preise und Münzmengen stehen nur hier auf dem Server. Der Spieler kann sie nicht ändern.
const DB_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const DB_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ON = process.env.MT_ENABLED === "1" && !!process.env.STRIPE_SECRET_KEY;
const SK = process.env.STRIPE_SECRET_KEY || "";
const SITE = process.env.SITE_URL || "https://die-flucht.vercel.app";
const PACKS = {                                   // id → Münzen, Preis in Cent (EUR). Hier anpassen, wenn es soweit ist.
  p500: { coins: 500, cents: 99, label: "500 Münzen" },
  p1500: { coins: 1500, cents: 299, label: "1.500 Münzen" },
  p4000: { coins: 4000, cents: 699, label: "4.000 Münzen" },
};
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };   // gleiche Funktion wie in ops.js
async function db(cmds) {
  const r = await fetch(DB_URL + "/pipeline", { method: "POST", headers: { Authorization: "Bearer " + DB_TOKEN, "content-type": "application/json" }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error("db " + r.status);
  return (await r.json()).map((x) => { if (x && x.error) throw new Error(x.error); return x ? x.result : null; });
}
const stripe = async (path, form) => {
  const r = await fetch("https://api.stripe.com/v1/" + path, { method: form ? "POST" : "GET", headers: { Authorization: "Bearer " + SK, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) }, body: form ? new URLSearchParams(form).toString() : undefined });
  return r.json();
};
export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  const send = (o, c = 200) => res.status(c).json(o);
  if (req.method !== "POST") return send({ error: "method" }, 405);
  if (!ON) return send({ ok: false, error: "disabled" });                 // Schalter AUS: es passiert nichts
  if (!DB_URL || !DB_TOKEN) return send({ error: "nodb" }, 503);
  let b = req.body; if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b.a !== "string") return send({ error: "bad" }, 400);
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const tag = String(b.tag || "").toUpperCase(), sec = String(b.sec || "").slice(0, 40);
  try {
    const [cnt] = await db([["INCR", "df:rlpay:" + hash(ip || "x")]]);
    if (cnt === 1) await db([["EXPIRE", "df:rlpay:" + hash(ip || "x"), 3600]]);
    if (cnt > 40) return send({ error: "limit" }, 429);
    if (!/^[A-HJ-NP-Z2-9]{4}$/.test(tag) || sec.length < 8) return send({ error: "bad" }, 400);
    const [th] = await db([["HGET", "df:tags", tag]]);                       // nur ein angemeldeter Account darf kaufen
    if (!th || th !== hash(sec + "|" + tag) + hash(tag + "|" + sec)) return send({ error: "auth" }, 403);
    if (b.a === "packs") return send({ ok: true, packs: Object.entries(PACKS).map(([id, p]) => ({ id, coins: p.coins, cents: p.cents, label: p.label })) });
    if (b.a === "checkout") {
      const p = PACKS[String(b.pack)]; if (!p) return send({ error: "bad" }, 400);
      if (b.adult !== true) return send({ ok: false, error: "consent" });  // Zustimmung (Eltern/Erwachsene) muss bestätigt sein
      const s = await stripe("checkout/sessions", {
        mode: "payment", "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "eur",
        "line_items[0][price_data][unit_amount]": String(p.cents), "line_items[0][price_data][product_data][name]": p.label,
        "metadata[tag]": tag, "metadata[pack]": String(b.pack),
        success_url: SITE + "/?paid={CHECKOUT_SESSION_ID}", cancel_url: SITE + "/?paid=cancel",
      });
      if (!s || !s.url) return send({ ok: false, error: "stripe" }, 502);
      return send({ ok: true, url: s.url });
    }
    if (b.a === "claim") {                                                  // nach der Zahlung: Münzen genau EINMAL gutschreiben
      const id = String(b.session || "");
      if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(id)) return send({ error: "bad" }, 400);
      const s = await stripe("checkout/sessions/" + id);
      if (!s || s.payment_status !== "paid" || !s.metadata || s.metadata.tag !== tag) return send({ ok: false, error: "unpaid" });
      const p = PACKS[s.metadata.pack]; if (!p || s.amount_total !== p.cents || s.currency !== "eur") return send({ ok: false, error: "mismatch" });
      const [first] = await db([["HSETNX", "df:paid", id, tag + "|" + Date.now()]]);
      if (+first !== 1) return send({ ok: true, coins: 0, already: true });
      return send({ ok: true, coins: p.coins });
    }
    return send({ error: "bad" }, 400);
  } catch (e) { return send({ error: "server" }, 500); }
}
