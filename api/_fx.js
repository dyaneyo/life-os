// Lei per unit of a currency, from the National Bank of Romania's public reference rates.
// Rates are stored in the database, so each day is fetched at most once.
const LATEST = "https://www.bnr.ro/nbrfxrates.xml";
const YEAR = (y) => `https://www.bnr.ro/files/xml/years/nbrfxrates${y}.xml`;

function parseBNR(xml) {
  const out = []; // { date, currency, rate }
  for (const cube of xml.matchAll(/<Cube date="(\d{4}-\d\d-\d\d)">([\s\S]*?)<\/Cube>/g)) {
    for (const r of cube[2].matchAll(/<Rate currency="([A-Z]{3})"(?:\s+multiplier="(\d+)")?>([\d.]+)<\/Rate>/g)) {
      out.push({ date: cube[1], currency: r[1], rate: Number(r[3]) / Number(r[2] || 1) });
    }
  }
  return out;
}

async function load(tx, url) {
  const res = await fetch(url, { headers: { "User-Agent": "life-os" } });
  if (!res.ok) throw new Error(`BNR ${res.status}`);
  const rows = parseBNR(await res.text());
  for (const r of rows)
    await tx`INSERT INTO fx_rates (date, currency, rate) VALUES (${r.date}, ${r.currency}, ${r.rate}) ON CONFLICT DO NOTHING`;
  return rows;
}

// The rate for `date`, or the last one published before it (weekends and holidays have none).
async function rateFor(tx, currency, date) {
  currency = String(currency || "RON").toUpperCase();
  if (currency === "RON" || currency === "LEI") return { rate: 1, date };
  const find = async () => (await tx`SELECT date, rate FROM fx_rates WHERE currency = ${currency} AND date <= ${date}
    AND date >= ${shift(date, -7)} ORDER BY date DESC LIMIT 1`)[0];
  let hit = await find();
  if (hit) return hit;
  try {
    const latest = await load(tx, LATEST);
    const newest = latest.reduce((m, r) => (r.date > m ? r.date : m), "");
    if (!newest || newest > date) await load(tx, YEAR(date.slice(0, 4)));
  } catch (e) {
    console.error(e);
  }
  hit = await find();
  if (!hit) throw Object.assign(new Error(`No BNR rate found for ${currency} on ${date}. Add the rate to your note as lei per 1 ${currency}, e.g. "${currency} rate 4.40".`), { status: 400 });
  return hit;
}

function shift(iso, days) {
  const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

module.exports = { rateFor, parseBNR };
