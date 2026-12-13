// Life OS API: one handler for every /api route. Runs on Vercel and in server.js locally.
const crypto = require("crypto");
const postgres = require("postgres");
const { understand } = require("./_understand");
const { rateFor } = require("./_fx");

const STREAMS = ["content_brand_ugc", "consultancy", "digital_products", "other"];
const MODES = ["Push", "Maintain", "Idea", "Park"];
const KINDS = ["cash", "debt", "asset", "income_expected"];
const EDITABLE = {
  debts: ["limit_lei", "apr_percent", "amount_due_lei", "due_date", "due_day", "minimum_lei", "notes"],
  payments: ["target_date", "item", "amount_lei", "note", "done"],
  projects: ["area", "project", "mode", "next_action", "progress", "outcome_2027", "calendar_tag", "last_reviewed"],
};
const NUMERIC = new Set(["due_day", "limit_lei", "apr_percent", "amount_due_lei", "minimum_lei", "amount_lei", "progress", "done"]);
const TZ = process.env.LIFEOS_TZ || "Europe/Bucharest";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS debts (id SERIAL PRIMARY KEY, account TEXT UNIQUE, type TEXT, limit_lei DOUBLE PRECISION,
  apr_percent DOUBLE PRECISION, amount_due_lei DOUBLE PRECISION, due_date TEXT, minimum_lei DOUBLE PRECISION, notes TEXT);
CREATE TABLE IF NOT EXISTS balances (id SERIAL PRIMARY KEY, date TEXT, account TEXT, kind TEXT,
  amount_lei DOUBLE PRECISION, note TEXT, source TEXT DEFAULT 'manual', entered_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS payments (id SERIAL PRIMARY KEY, target_date TEXT, item TEXT, amount_lei DOUBLE PRECISION,
  note TEXT, done INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS ing_installments (plan_id TEXT PRIMARY KEY, origin TEXT, original_amount_lei DOUBLE PRECISION,
  start_date TEXT, installment_lei DOUBLE PRECISION, installment_number INTEGER, of_total INTEGER, future_total_lei DOUBLE PRECISION);
CREATE TABLE IF NOT EXISTS ing_projection (statement_due TEXT PRIMARY KEY, installments_lei DOUBLE PRECISION, note TEXT);
CREATE TABLE IF NOT EXISTS income (id SERIAL PRIMARY KEY, month TEXT, stream TEXT, amount_lei DOUBLE PRECISION, note TEXT,
  UNIQUE (month, stream));
CREATE TABLE IF NOT EXISTS targets (metric TEXT PRIMARY KEY, value TEXT, unit TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS projects (id SERIAL PRIMARY KEY, area TEXT, project TEXT, mode TEXT, next_action TEXT,
  progress DOUBLE PRECISION, outcome_2027 TEXT, calendar_tag TEXT, last_reviewed TEXT);
ALTER TABLE debts ADD COLUMN IF NOT EXISTS due_day INTEGER;
CREATE TABLE IF NOT EXISTS imports (kind TEXT PRIMARY KEY, file_name TEXT, rows INTEGER, at TIMESTAMPTZ DEFAULT now());
ALTER TABLE imports DROP CONSTRAINT IF EXISTS imports_pkey;
CREATE UNIQUE INDEX IF NOT EXISTS imports_kind_file ON imports (kind, file_name);
ALTER TABLE balances ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'RON';
ALTER TABLE balances ADD COLUMN IF NOT EXISTS amount_original DOUBLE PRECISION;
ALTER TABLE balances ADD COLUMN IF NOT EXISTS fx_rate DOUBLE PRECISION;
CREATE TABLE IF NOT EXISTS fx_rates (date TEXT, currency TEXT, rate DOUBLE PRECISION, PRIMARY KEY (date, currency));
ALTER TABLE ing_installments ADD COLUMN IF NOT EXISTS account TEXT DEFAULT 'ING credit card';
ALTER TABLE ing_installments ADD COLUMN IF NOT EXISTS note TEXT DEFAULT '';
`;

let sql, ready;
function db() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw httpError(503, "No database connected. In Vercel: Storage → create a Postgres (Neon) database → connect it to this project, then redeploy.");
  if (!sql) {
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    sql = postgres(url, { ssl: local ? false : "require", max: 1, idle_timeout: 20, onnotice: () => {} });
    ready = sql.unsafe(SCHEMA).then(() => true);
  }
  return ready.then(() => sql);
}

function httpError(code, msg) { const e = new Error(msg); e.status = code; return e; }
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const num = (v) => { if (v == null) return null; const s = String(v).trim().replace(/,/g, ""); if (s === "") return null; const n = Number(s); if (isNaN(n)) throw httpError(400, `Not a number: ${v}`); return n; };
const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s || "");

// ---------- auth: one password, signed cookie ----------
function secret() {
  const pw = process.env.APP_PASSWORD;
  if (!pw) throw httpError(503, "APP_PASSWORD is not set. Add it in Vercel → Settings → Environment Variables, then redeploy.");
  return crypto.createHash("sha256").update("lifeos|" + (process.env.SESSION_SECRET || "") + "|" + pw).digest();
}
function sign(exp) { return crypto.createHmac("sha256", secret()).update(String(exp)).digest("hex"); }
function authed(req) {
  const m = (req.headers.cookie || "").match(/(?:^|;\s*)lifeos=(\d+)\.([a-f0-9]{64})/);
  if (!m || +m[1] < Date.now()) return false;
  const a = Buffer.from(sign(m[1])), b = Buffer.from(m[2]);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function cookie(req, value, maxAge) {
  const secure = (req.headers["x-forwarded-proto"] || "").includes("https") ? "; Secure" : "";
  return `lifeos=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

// ---------- CSV ----------
function parseCSV(text) {
  const rows = []; let row = [], f = "", q = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  const clean = rows.filter((r) => r.some((x) => x.trim() !== ""));
  if (!clean.length) return [];
  const head = clean[0].map((h) => h.trim());
  return clean.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

// Which file is which, by its columns.
const KINDS_BY_HEADER = [
  ["debts", ["account", "type", "limit_lei", "balance_or_used_lei", "apr_percent"]],
  ["cash_snapshot", ["date", "account", "kind", "amount_lei"]],
  ["payments", ["target_date", "item", "amount_lei"]],
  ["ing_installments", ["plan_id", "installment_lei", "of_total"]],
  ["ing_projection", ["statement_due", "installments_lei"]],
  ["income", ["month", "stream", "amount_lei"]],
  ["targets", ["metric", "value"]],
  ["projects", ["area", "project", "mode", "next_action"]],
];
function detect(rows, text) {
  const head = (text.replace(/^﻿/, "").split(/\r?\n/)[0] || "").split(",").map((h) => h.trim().replace(/"/g, ""));
  for (const [k, cols] of KINDS_BY_HEADER) if (cols.every((c) => head.includes(c))) return k;
  return null;
}

async function importFile(tx, kind, rows, replace) {
  const prior = await tx`SELECT 1 FROM imports WHERE kind = ${kind}`;
  if (prior.length && !replace && !["income", "ing_installments"].includes(kind)) return { status: "skipped", reason: "already imported (tick Replace to overwrite)" };
  let n = 0;
  if (kind === "debts") {
    if (replace) { await tx`DELETE FROM debts`; await tx`DELETE FROM balances WHERE source = 'statement'`; }
    for (const r of rows) {
      await tx`INSERT INTO debts (account, type, limit_lei, apr_percent, amount_due_lei, due_date, minimum_lei, notes)
        VALUES (${r.account}, ${r.type}, ${num(r.limit_lei)}, ${num(r.apr_percent)}, ${num(r.amount_due_lei)},
                ${r.due_date || null}, ${num(r.minimum_lei)}, ${r.notes || ""})
        ON CONFLICT (account) DO UPDATE SET type = excluded.type, limit_lei = excluded.limit_lei, apr_percent = excluded.apr_percent,
          amount_due_lei = excluded.amount_due_lei, due_date = excluded.due_date, minimum_lei = excluded.minimum_lei, notes = excluded.notes`;
      if (num(r.balance_or_used_lei) != null)
        await tx`INSERT INTO balances (date, account, kind, amount_lei, note, source)
          VALUES (${r.as_of || today()}, ${r.account}, 'debt', ${num(r.balance_or_used_lei)}, 'from statement', 'statement')`;
      n++;
    }
  } else if (kind === "cash_snapshot") {
    if (replace) await tx`DELETE FROM balances WHERE source = 'snapshot'`;
    for (const r of rows) {
      if (!KINDS.includes(r.kind)) continue;
      await tx`INSERT INTO balances (date, account, kind, amount_lei, note, source)
        VALUES (${r.date || today()}, ${r.account}, ${r.kind}, ${num(r.amount_lei)}, ${r.note || ""}, 'snapshot')`;
      n++;
    }
  } else if (kind === "payments") {
    if (replace) await tx`DELETE FROM payments`;
    for (const r of rows) {
      await tx`INSERT INTO payments (target_date, item, amount_lei, note) VALUES (${r.target_date}, ${r.item}, ${num(r.amount_lei)}, ${r.note || ""})`;
      n++;
    }
  } else if (kind === "ing_installments") {
    const account = (r) => r.account || "ING credit card";
    if (replace) for (const acc of new Set(rows.map(account))) await tx`DELETE FROM ing_installments WHERE account = ${acc}`;
    for (const r of rows) {
      await tx`INSERT INTO ing_installments (plan_id, origin, original_amount_lei, start_date, installment_lei, installment_number, of_total, future_total_lei, account, note)
        VALUES (${r.plan_id}, ${r.origin}, ${num(r.original_amount_lei)}, ${r.start_date}, ${num(r.installment_lei)}, ${num(r.installment_number)},
                ${num(r.of_total)}, ${num(r.future_total_lei)}, ${account(r)}, ${r.note || ""})
        ON CONFLICT (plan_id) DO UPDATE SET installment_number = excluded.installment_number, of_total = excluded.of_total,
          installment_lei = excluded.installment_lei, future_total_lei = excluded.future_total_lei, account = excluded.account, note = excluded.note`;
      n++;
    }
  } else if (kind === "ing_projection") {
    if (replace) await tx`DELETE FROM ing_projection`;
    for (const r of rows) {
      await tx`INSERT INTO ing_projection VALUES (${r.statement_due}, ${num(r.installments_lei)}, ${r.note || ""})
        ON CONFLICT (statement_due) DO UPDATE SET installments_lei = excluded.installments_lei, note = excluded.note`;
      n++;
    }
  } else if (kind === "income") {
    for (const r of rows) {
      if (num(r.amount_lei) == null || !STREAMS.includes(r.stream)) continue;
      await tx`INSERT INTO income (month, stream, amount_lei, note) VALUES (${r.month}, ${r.stream}, ${num(r.amount_lei)}, ${r.note || ""})
        ON CONFLICT (month, stream) DO UPDATE SET amount_lei = excluded.amount_lei`;
      n++;
    }
  } else if (kind === "targets") {
    for (const r of rows) {
      await tx`INSERT INTO targets VALUES (${r.metric}, ${r.value}, ${r.unit || ""}, ${r.note || ""})
        ON CONFLICT (metric) DO UPDATE SET value = excluded.value, unit = excluded.unit, note = excluded.note`;
      n++;
    }
  } else if (kind === "projects") {
    if (replace) await tx`DELETE FROM projects`;
    for (const r of rows) {
      await tx`INSERT INTO projects (area, project, mode, next_action, progress, outcome_2027, calendar_tag, last_reviewed)
        VALUES (${r.area}, ${r.project}, ${MODES.includes(r.mode) ? r.mode : "Idea"}, ${r.next_action || ""}, ${num(r.progress)},
                ${r.outcome_2027 || ""}, ${r.calendar_tag || ""}, ${r.last_reviewed || null})`;
      n++;
    }
  }
  return { status: "imported", rows: n };
}

// ---------- state ----------
async function state(sql) {
  const [debts, balances, payments, inst, proj, income, targets, projects, imports] = await Promise.all([
    sql`SELECT * FROM debts ORDER BY id`,
    sql`SELECT id, date, account, kind, amount_lei, note, source, currency, amount_original, fx_rate FROM balances ORDER BY date, id`,
    sql`SELECT * FROM payments ORDER BY target_date, id`,
    sql`SELECT * FROM ing_installments ORDER BY account, start_date`,
    sql`SELECT * FROM ing_projection ORDER BY statement_due`,
    sql`SELECT * FROM income ORDER BY month, stream`,
    sql`SELECT * FROM targets`,
    sql`SELECT * FROM projects ORDER BY id`,
    sql`SELECT kind, file_name, rows, at FROM imports ORDER BY at`,
  ]);
  return {
    today: today(), version: (process.env.VERCEL_GIT_COMMIT_SHA || "local").slice(0, 7), debts, balances, payments, ing_installments: inst, ing_projection: proj, income,
    targets: Object.fromEntries(targets.map((t) => [t.metric, t])), projects, imports,
    streams: STREAMS, modes: MODES, kinds: KINDS,
  };
}

// ---------- apply one confirmed change ----------
async function applyAction(tx, a, day) {
  const str = (v) => (v == null ? null : String(v).trim() || null);
  const date = isDate(a.date) ? a.date : day;
  const need = (v, what) => { if (v == null) throw httpError(400, `${what} missing in: ${a.summary || a.type}`); return v; };
  switch (a.type) {
    case "set_balance": {
      const kind = KINDS.includes(a.kind) ? a.kind : "cash";
      const amount = need(num(a.amount), "Amount");
      const cur = (str(a.currency) || "RON").toUpperCase().replace("LEI", "RON");
      // Foreign money is converted at the rate in the note, else the BNR rate for that day.
      const fx = cur === "RON" ? { rate: 1 } : num(a.fx_rate) ? { rate: num(a.fx_rate) } : await rateFor(tx, cur, date);
      await tx`INSERT INTO balances (date, account, kind, amount_lei, note, source, currency, amount_original, fx_rate)
        VALUES (${date}, ${need(str(a.account), "Account")}, ${kind}, ${Math.round(amount * fx.rate * 100) / 100}, ${str(a.note) || ""}, 'note',
                ${cur}, ${amount}, ${fx.rate})`;
      break;
    }
    case "update_debt":
    case "add_debt_account": {
      const acc = need(str(a.account), "Account");
      const type = /card|credit|card/i.test(acc) ? "credit_card" : /mortgage|ipotec/i.test(acc) ? "mortgage" : "loan";
      const dueDay = a.due_day == null ? null : Math.round(num(a.due_day));
      await tx`INSERT INTO debts (account, type, limit_lei, apr_percent, amount_due_lei, due_date, due_day, minimum_lei, notes)
        VALUES (${acc}, ${type}, ${num(a.limit_lei)}, ${num(a.apr_percent)}, ${num(a.amount_due_lei)}, ${isDate(a.due_date) ? a.due_date : null},
                ${dueDay}, ${num(a.minimum_lei)}, ${str(a.note) || ""})
        ON CONFLICT (account) DO UPDATE SET
          limit_lei = COALESCE(excluded.limit_lei, debts.limit_lei),
          apr_percent = COALESCE(excluded.apr_percent, debts.apr_percent),
          amount_due_lei = COALESCE(excluded.amount_due_lei, debts.amount_due_lei),
          due_date = COALESCE(excluded.due_date, debts.due_date),
          due_day = COALESCE(excluded.due_day, debts.due_day),
          minimum_lei = COALESCE(excluded.minimum_lei, debts.minimum_lei)`;
      break;
    }
    case "record_payment":
    case "plan_payment": {
      const note = [str(a.from_account) && `from ${str(a.from_account)}`, str(a.account) && `for ${str(a.account)}`, str(a.note)].filter(Boolean).join(", ");
      await tx`INSERT INTO payments (target_date, item, amount_lei, note, done)
        VALUES (${date}, ${need(str(a.item), "What")}, ${num(a.amount)}, ${note}, ${a.type === "record_payment" ? 1 : 0})`;
      break;
    }
    case "mark_payment_done":
      await tx`UPDATE payments SET done = 1 WHERE id = ${Number(need(a.payment_id, "Payment"))}`;
      break;
    case "set_installment": {
      const n = Math.round(need(num(a.installment_number), "Installment number"));
      const of = Math.round(need(num(a.of_total), "Number of installments"));
      const monthly = need(num(a.amount), "Monthly amount");
      const future = Math.round((of - n) * monthly * 100) / 100;
      const acc = str(a.account) || "ING credit card";
      let id = str(a.plan_id);
      if (!id) {  // match a known plan on the same card by monthly amount and length
        const m = await tx`SELECT plan_id FROM ing_installments WHERE account = ${acc} AND of_total = ${of} AND abs(installment_lei - ${monthly}) < 0.01 ORDER BY start_date`;
        id = m[0]?.plan_id || null;
      }
      if (id) await tx`UPDATE ing_installments SET installment_number = ${n}, of_total = ${of}, installment_lei = ${monthly}, future_total_lei = ${future} WHERE plan_id = ${id}`;
      else await tx`INSERT INTO ing_installments (plan_id, origin, original_amount_lei, start_date, installment_lei, installment_number, of_total, future_total_lei, account, note)
        VALUES (${"note-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)}, 'note', ${Math.round(of * monthly * 100) / 100},
        ${day}, ${monthly}, ${n}, ${of}, ${future}, ${acc}, ${str(a.note) || ""})`;
      break;
    }
    case "add_income": {
      if (!STREAMS.includes(a.stream) || !/^\d{4}-\d\d$/.test(a.month || "")) throw httpError(400, `Month or stream missing in: ${a.summary}`);
      await tx`INSERT INTO income (month, stream, amount_lei, note) VALUES (${a.month}, ${a.stream}, ${need(num(a.amount), "Amount")}, ${str(a.note) || ""})
        ON CONFLICT (month, stream) DO UPDATE SET amount_lei = excluded.amount_lei`;
      break;
    }
    case "add_project":
      await tx`INSERT INTO projects (area, project, mode, next_action, outcome_2027, last_reviewed)
        VALUES (${str(a.area) || ""}, ${need(str(a.project), "Project")}, ${MODES.includes(a.mode) ? a.mode : "Idea"}, ${str(a.next_action) || ""}, ${str(a.outcome_2027) || ""}, ${day})`;
      break;
    case "update_project":
      await tx`UPDATE projects SET
        mode = COALESCE(${MODES.includes(a.mode) ? a.mode : null}, mode),
        next_action = COALESCE(${str(a.next_action)}, next_action),
        outcome_2027 = COALESCE(${str(a.outcome_2027)}, outcome_2027),
        area = COALESCE(${str(a.area)}, area),
        last_reviewed = ${day}
        WHERE id = ${Number(need(a.project_id, "Project"))}`;
      break;
    default:
      throw httpError(400, "Unknown change type");
  }
  return a.summary || a.type;
}

// ---------- routes ----------
async function route(req, path, b) {
  if (path === "login" && req.method === "POST") {
    const pw = Buffer.from(String(b.password || "")), real = Buffer.from(process.env.APP_PASSWORD || "");
    secret(); // throws a clear message if APP_PASSWORD is missing
    const ok = pw.length === real.length && crypto.timingSafeEqual(pw, real);
    if (!ok) { await new Promise((r) => setTimeout(r, 800)); throw httpError(401, "Wrong password"); }
    const exp = Date.now() + 30 * 864e5;
    return { body: { ok: true }, headers: { "Set-Cookie": cookie(req, `${exp}.${sign(exp)}`, 30 * 86400) } };
  }
  if (path === "logout") return { body: { ok: true }, headers: { "Set-Cookie": cookie(req, "", 0) } };
  if (!authed(req)) throw httpError(401, "Sign in");

  const sql = await db();
  if (path === "state") return { body: await state(sql) };
  if (path === "export") {
    const s = await state(sql);
    return { body: s, headers: { "Content-Disposition": `attachment; filename="life-os-backup-${today()}.json"` } };
  }
  if (req.method !== "POST") throw httpError(405, "POST only");

  if (path === "import") {
    const results = [];
    await sql.begin(async (tx) => {
      for (const f of b.files || []) {
        const rows = parseCSV(f.text || "");
        const kind = detect(rows, f.text || "");
        if (!kind) { results.push({ file: f.name, status: "skipped", reason: "columns not recognised" }); continue; }
        const r = await importFile(tx, kind, rows, !!b.replace);
        if (r.status === "imported")
          await tx`INSERT INTO imports (kind, file_name, rows) VALUES (${kind}, ${f.name}, ${r.rows})
            ON CONFLICT (kind, file_name) DO UPDATE SET file_name = excluded.file_name, rows = excluded.rows, at = now()`;
        results.push({ file: f.name, kind, ...r });
      }
    });
    return { body: { results, state: await state(sql) } };
  }
  if (path === "understand") {
    const text = String(b.text || "").trim();
    if (!text) throw httpError(400, "Type something first");
    if (text.length > 4000) throw httpError(400, "That note is too long. Split it in parts.");
    const s = await state(sql);
    if (b.today && isDate(b.today)) s.today = b.today;
    return { body: await understand(text, s) };
  }
  if (path === "apply") {
    const done = [];
    await sql.begin(async (tx) => { for (const a of b.actions || []) done.push(await applyAction(tx, a, isDate(b.today) ? b.today : today())); });
    return { body: { applied: done, state: await state(sql) } };
  }
  if (path === "balance") {
    const account = String(b.account || "").trim();
    if (!account) throw httpError(400, "Account is needed");
    if (!KINDS.includes(b.kind)) throw httpError(400, "Unknown kind");
    if (!isDate(b.date)) throw httpError(400, "Date is needed");
    const amt = num(b.amount); if (amt == null) throw httpError(400, "Amount is needed");
    await sql`INSERT INTO balances (date, account, kind, amount_lei, note, source) VALUES (${b.date}, ${account}, ${b.kind}, ${amt}, ${b.note || ""}, 'manual')`;
    return { body: await state(sql) };
  }
  if (path === "balance/delete") {
    await sql`DELETE FROM balances WHERE id = ${Number(b.id)}`;
    return { body: await state(sql) };
  }
  if (path === "income") {
    if (!STREAMS.includes(b.stream) || !/^\d{4}-\d\d$/.test(b.month || "")) throw httpError(400, "Month or stream");
    const amt = num(b.amount);
    if (amt == null) await sql`DELETE FROM income WHERE month = ${b.month} AND stream = ${b.stream}`;
    else await sql`INSERT INTO income (month, stream, amount_lei, note) VALUES (${b.month}, ${b.stream}, ${amt}, ${b.note || ""})
      ON CONFLICT (month, stream) DO UPDATE SET amount_lei = excluded.amount_lei`;
    return { body: await state(sql) };
  }
  if (path === "update") {
    const { table, field } = b;
    if (!(EDITABLE[table] || []).includes(field)) throw httpError(400, "Field not editable");
    let val = b.value;
    if (NUMERIC.has(field)) val = num(val);
    if (field === "mode" && !MODES.includes(val)) throw httpError(400, "Unknown mode");
    if (val === "") val = null;
    await sql`UPDATE ${sql(table)} SET ${sql(field)} = ${val} WHERE id = ${Number(b.id)}`;
    if (table === "projects" && field !== "last_reviewed") await sql`UPDATE projects SET last_reviewed = ${today()} WHERE id = ${Number(b.id)}`;
    return { body: await state(sql) };
  }
  if (path === "project") {
    if (!String(b.project || "").trim()) throw httpError(400, "Project name is needed");
    await sql`INSERT INTO projects (area, project, mode, next_action, calendar_tag, last_reviewed)
      VALUES (${b.area || ""}, ${b.project.trim()}, ${MODES.includes(b.mode) ? b.mode : "Idea"}, ${b.next_action || ""}, ${b.calendar_tag || ""}, ${today()})`;
    return { body: await state(sql) };
  }
  if (path === "payment") {
    if (!isDate(b.target_date) || !String(b.item || "").trim()) throw httpError(400, "Date and item are needed");
    await sql`INSERT INTO payments (target_date, item, amount_lei, note) VALUES (${b.target_date}, ${b.item.trim()}, ${num(b.amount)}, ${b.note || ""})`;
    return { body: await state(sql) };
  }
  throw httpError(404, "Unknown route");
}

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const chunks = []; for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString("utf8");
  return s ? JSON.parse(s) : {};
}

async function handler(req, res) {
  const url = new URL(req.url, "http://x");
  const path = (url.searchParams.get("route") || url.pathname.replace(/^\/api\/?/, "")).replace(/^\/|\/$/g, "");
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = req.method === "POST" ? await readBody(req) : {};
    const out = await route(req, path, body);
    for (const [k, v] of Object.entries(out.headers || {})) res.setHeader(k, v);
    res.statusCode = 200; res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(out.body));
  } catch (e) {
    res.statusCode = e.status || 500; res.setHeader("Content-Type", "application/json");
    if (!e.status) console.error(e);
    res.end(JSON.stringify({ error: e.status ? e.message : "Server error" }));
  }
}

module.exports = { handler, parseCSV };
