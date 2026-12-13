"use strict";
let S = null;                       // server state
let calMonth = null;                // "YYYY-MM" shown in the payment calendar
let modeFilter = "All";

const STREAM_LABEL = {
  content_brand_ugc: "Content, brand, UGC",
  consultancy: "Consultancy",
  digital_products: "Digital products",
  other: "Other",
};
const STREAM_VAR = { content_brand_ugc: "--s1", consultancy: "--s2", digital_products: "--s3", other: "--s4" };
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => n == null || isNaN(n) ? "–" :
  Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const lei = (n, d = 0) => n == null ? "–" : `${fmt(n, d)} lei`;
const dec = (n) => (n != null && n % 1 !== 0 ? 2 : 0);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (ym) => `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const shortDate = (iso) => iso ? `${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]}` : "";
const addMonths = (ym, k) => { let y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + k; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return `${y}-${String(m + 1).padStart(2, "0")}`; };
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/api/login") { showLogin(); throw new Error("Sign in"); }
  if (!r.ok) throw new Error(j.error || "Something went wrong");
  return j;
}
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
async function load(next) {
  S = next || await api("/api/state");
  S.today = localToday();
  $("#login").hidden = true; $("#app").hidden = false;
  render();
}
function showLogin(msg = "") { $("#app").hidden = true; $("#login").hidden = false; $("#login-msg").textContent = msg; $("#login-form").password.focus(); }

// ---------- derived numbers ----------
const salary = () => parseFloat(S.targets.salary_net_monthly?.value) || 0;  // 0 = not set yet (comes from targets.csv)
const vsSalary = (t) => salary() ? `${Math.round((t / salary()) * 100)}%` : "–";
const stretch = () => salary() * (parseFloat(S.targets.stretch_multiple?.value) || 2);
const pushLimit = () => parseInt(S.targets.max_push_projects?.value) || 3;

function latestByAccount(asOf) {
  const out = {};
  for (const b of S.balances) if (!asOf || b.date <= asOf) out[b.account] = b; // ordered by date, id
  return out;
}
function incomeByMonth() {
  const m = {};
  for (const r of S.income) { (m[r.month] ??= {})[r.stream] = r.amount_lei; }
  return m;
}
function netWorthAt(asOf) {
  let cash = 0, debt = 0, asset = 0;
  for (const b of Object.values(latestByAccount(asOf))) {
    if (b.amount_lei == null) continue;
    if (b.kind === "cash") cash += b.amount_lei;
    else if (b.kind === "debt") debt += b.amount_lei;
    else if (b.kind === "asset") asset += b.amount_lei;
  }
  return { cash, debt, asset, net: cash + asset - debt };
}
function missingInputs() {
  const miss = [];
  const latest = latestByAccount();
  for (const b of Object.values(latest)) if (b.amount_lei == null) miss.push(b.account);
  for (const d of S.debts) {
    if (!latest[d.account]) miss.push(`${d.account} balance`);
    if (d.limit_lei == null && d.type === "credit_card") miss.push(`${d.account} limit`);
    if (d.apr_percent == null) miss.push(`${d.account} rate`);
  }
  return miss;
}
function nextPayment() {
  const open = S.payments.filter((p) => !p.done);
  return open.find((p) => p.target_date >= S.today) || null;
}

// ---------- render ----------
function render() {
  const empty = !S.projects.length && !S.debts.length && !S.balances.length;
  $("#empty").hidden = !empty || !$("#tab-files").hidden;
  renderFiles();
  $("#version").textContent = "Version " + (S.version || "?");
  $("#today").textContent = new Date(S.today).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  renderTiles();
  renderIncome();
  renderMoney();
  renderProjects();
}

function renderTiles() {
  const inc = incomeByMonth();
  const months = Object.keys(inc).sort();
  const last = months.at(-1);
  const total = last ? Object.values(inc[last]).reduce((a, b) => a + (b || 0), 0) : 0;
  const pct = salary() ? Math.min(100, (total / salary()) * 100) : 0;
  const np = nextPayment();
  const push = S.projects.filter((p) => p.mode === "Push").length;
  const npWhen = np ? (np.target_date === S.today ? "today" : `${shortDate(np.target_date)} · in ${daysBetween(S.today, np.target_date)} days`) : "";
  $("#tiles").innerHTML = `
    <button class="tile" data-go="income">
      <div class="label">Business income${last ? `, ${monthLabel(last)}` : ""}</div>
      <div class="value">${lei(total)}</div>
      <div class="sub">${salary() ? `of ${fmt(salary())} salary · ${vsSalary(total)}` : "Salary not set: upload targets.csv"}</div>
      <div class="meter"><i style="width:${pct}%"></i></div>
    </button>
    <button class="tile" data-go="money">
      <div class="label">Next payment</div>
      <div class="value">${np ? lei(np.amount_lei, dec(np.amount_lei)) : "None planned"}</div>
      <div class="sub">${np ? `${esc(np.item)} · ${npWhen}` : ""}</div>
    </button>
    <button class="tile" data-go="projects">
      <div class="label">Projects on Push</div>
      <div class="value">${push} <span class="sub">limit ${pushLimit()}</span></div>
      <div class="sub">${push > pushLimit() ? `${push - pushLimit()} over the limit` : "Within the limit"}</div>
    </button>`;
}

// ----- Income -----
function incomeMonths() {
  const have = Object.keys(incomeByMonth()).sort();
  const cur = S.today.slice(0, 7);
  let start = addMonths(cur, -2);
  if (have[0] && have[0] < start) start = have[0];
  let end = "2027-12";
  if (have.at(-1) && have.at(-1) > end) end = have.at(-1);
  const out = [];
  for (let m = start; m <= end; m = addMonths(m, 1)) out.push(m);
  return out;
}

function renderIncome() {
  const streams = S.streams;
  $("#income-legend").innerHTML =
    streams.map((s) => `<span><i style="background:var(${STREAM_VAR[s]})"></i>${STREAM_LABEL[s]}</span>`).join("") +
    (salary() ? `<span><i class="ref"></i>Salary ${fmt(salary())}</span><span><i class="ref dash"></i>2× salary ${fmt(stretch())}</span>` : "");

  // entry inputs
  const form = $("#income-form");
  if (!form.month.value) form.month.value = S.today.slice(0, 7);
  fillIncomeInputs();

  drawIncomeChart();
  renderIncomeTable();
}

function fillIncomeInputs() {
  const form = $("#income-form");
  const vals = incomeByMonth()[form.month.value] || {};
  $("#income-inputs").innerHTML = S.streams.map((s) =>
    `<label><span><span class="sw" style="background:var(${STREAM_VAR[s]})"></span>${STREAM_LABEL[s]}</span>
     <input name="${s}" inputmode="decimal" placeholder="0" value="${vals[s] ?? ""}"></label>`).join("");
}

function drawIncomeChart() {
  const el = $("#income-chart");
  const W = Math.max(320, el.clientWidth || 900), H = 320;
  const m = { l: 56, r: 92, t: 22, b: 30 };
  const months = incomeMonths();
  const inc = incomeByMonth();
  const totals = months.map((mo) => S.streams.reduce((a, s) => a + (inc[mo]?.[s] || 0), 0));
  const yMax = Math.max(5000, Math.ceil(Math.max(stretch() * 1.12, ...totals.map((t) => t * 1.1)) / 5000) * 5000);
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const band = pw / months.length;
  const bw = Math.min(26, band * 0.6);
  const x = (i) => m.l + band * i + band / 2;
  const y = (v) => m.t + ph - (v / yMax) * ph;

  let g = "";
  // resignation window
  const rw = (S.targets.resignation_window?.value || "").match(/(\d{4}-\d\d)\s*to\s*(\d{4}-\d\d)/);
  if (rw) {
    const i0 = months.indexOf(rw[1]), i1 = months.indexOf(rw[2]);
    if (i0 >= 0 && i1 >= 0) {
      g += `<rect x="${m.l + band * i0}" y="${m.t}" width="${band * (i1 - i0 + 1)}" height="${ph}" fill="${css("--accent-soft")}"/>`;
      g += `<text x="${m.l + band * i0 + 6}" y="${m.t + 14}" style="font-size:11px">Resign window</text>`;
    }
  }
  // grid + y labels
  const step = yMax > 40000 ? 10000 : 5000;
  for (let v = 0; v <= yMax; v += step) {
    g += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0 ? css("--line") : css("--grid")}"/>`;
    g += `<text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${v === 0 ? "0" : fmt(v / 1000) + "k"}</text>`;
  }
  // x labels
  months.forEach((mo, i) => {
    const jan = mo.endsWith("-01");
    if (i % Math.ceil(44 / band) === 0)
      g += `<text x="${x(i)}" y="${H - 10}" text-anchor="middle"${mo === S.today.slice(0, 7) ? ' style="fill:var(--text);font-weight:600"' : ""}>${MON[+mo.slice(5) - 1]}${(jan || i === 0) && band >= 30 ? " " + mo.slice(2, 4) : ""}</text>`;
  });
  // stacked bars: 2px surface gap between segments, rounded top end
  months.forEach((mo, i) => {
    let base = 0;
    const segs = S.streams.map((s) => [s, inc[mo]?.[s] || 0]).filter(([, v]) => v > 0);
    segs.forEach(([s, v], k) => {
      const y0 = y(base), y1 = y(base + v);
      const top = k === segs.length - 1;
      const h = Math.max(1, y0 - y1 - (k > 0 ? 2 : 0));
      const yy = y0 - (k > 0 ? 2 : 0) - h;
      const r = top ? Math.min(4, h, bw / 2) : 0;
      const x0 = x(i) - bw / 2;
      g += `<path fill="var(${STREAM_VAR[s]})" d="M${x0},${yy + h} V${yy + r} Q${x0},${yy} ${x0 + r},${yy} H${x0 + bw - r} Q${x0 + bw},${yy} ${x0 + bw},${yy + r} V${yy + h} Z"/>`;
      base += v;
    });
  });
  // reference lines, labelled at the right end
  const ref = css("--ref");
  if (salary()) {
  g += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(salary())}" y2="${y(salary())}" stroke="${ref}" stroke-width="2"/>`;
  g += `<text x="${m.l + pw + 8}" y="${y(salary()) + 4}" style="fill:var(--text)">Salary ${fmt(salary() / 1000)}k</text>`;
  g += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(stretch())}" y2="${y(stretch())}" stroke="${ref}" stroke-width="2" stroke-dasharray="6 5"/>`;
  g += `<text x="${m.l + pw + 8}" y="${y(stretch()) + 4}" style="fill:var(--text)">2× ${fmt(stretch() / 1000)}k</text>`;
  }
  if (!totals.some((t) => t > 0))
    g += `<text class="empty" x="${m.l + pw / 2}" y="${m.t + ph * 0.75}" text-anchor="middle">No business income entered yet. Add a month below.</text>`;
  // hover targets
  months.forEach((mo, i) => {
    g += `<rect class="hit" data-i="${i}" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ph}" fill="transparent"/>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Monthly business income by stream against salary">${g}</svg>`;

  el.querySelectorAll(".hit").forEach((r) => {
    r.addEventListener("mousemove", (e) => {
      const mo = months[+r.dataset.i], t = totals[+r.dataset.i];
      const rows = S.streams.map((s) => `<div class="r"><span><span class="sw" style="background:var(${STREAM_VAR[s]})"></span>${STREAM_LABEL[s]}</span><span>${fmt(inc[mo]?.[s] || 0)}</span></div>`).join("");
      showTip(e, `<b>${monthLabel(mo)}</b>${rows}<div class="r" style="margin-top:4px;border-top:1px solid var(--line);padding-top:4px"><span>Total</span><span>${lei(t)}</span></div><div class="r muted"><span>vs salary</span><span>${vsSalary(t)}</span></div>`);
      r.setAttribute("fill", "rgba(194,116,0,0.05)");
    });
    r.addEventListener("mouseleave", () => { hideTip(); r.setAttribute("fill", "transparent"); });
    r.addEventListener("click", () => { $("#income-form").month.value = months[+r.dataset.i]; fillIncomeInputs(); $("#income-form").scrollIntoView({ behavior: "smooth", block: "center" }); });
  });
}

function renderIncomeTable() {
  const inc = incomeByMonth();
  const months = Object.keys(inc).sort();
  $("#income-table").innerHTML = months.length ? `<table class="table compact"><tr><th>Month</th>${S.streams.map((s) => `<th class="num">${STREAM_LABEL[s]}</th>`).join("")}<th class="num">Total</th><th class="num">vs salary</th></tr>` +
    months.map((mo) => { const t = S.streams.reduce((a, s) => a + (inc[mo][s] || 0), 0);
      return `<tr><td>${monthLabel(mo)}</td>${S.streams.map((s) => `<td class="num">${fmt(inc[mo][s])}</td>`).join("")}<td class="num">${fmt(t)}</td><td class="num">${vsSalary(t)}</td></tr>`; }).join("") + "</table>"
    : `<p class="muted small">No months entered yet.</p>`;
}

// ----- Money -----
function renderMoney() {
  const nw = netWorthAt();
  const miss = missingInputs();
  const cards = S.debts.filter((d) => d.type === "credit_card").map((d) => latestByAccount()[d.account]?.amount_lei || 0).reduce((a, b) => a + b, 0);
  $("#money-stats").innerHTML = `
    <div class="stat"><div class="label">Cash</div><div class="value">${lei(nw.cash)}</div><div class="sub">latest entry per account</div></div>
    <div class="stat"><div class="label">Debt</div><div class="value">${lei(nw.debt)}</div><div class="sub">cards ${fmt(cards)}${miss.some((x) => /mortgage/i.test(x)) ? " · mortgage not entered" : ""}</div></div>
    <div class="stat"><div class="label">Net worth (known parts)</div><div class="value">${lei(nw.net)}</div><div class="sub">${miss.length ? "Missing: " + esc(miss.join(", ")) : "All inputs entered"}</div></div>`;
  renderCalendar();
  renderPaymentList();
  renderDebts();
  drawNetWorth();
  drawIng();
  renderBalances();
}

function renderCalendar() {
  calMonth ??= S.today.slice(0, 7);
  $("#cal-month").textContent = monthLabel(calMonth);
  const [y, mo] = calMonth.split("-").map(Number);
  const first = new Date(Date.UTC(y, mo - 1, 1));
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7; // Monday first
  let h = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="dow">${d}</div>`).join("");
  for (let i = 0; i < offset; i++) h += `<div class="day blank"></div>`;
  for (let d = 1; d <= days; d++) {
    const iso = `${calMonth}-${String(d).padStart(2, "0")}`;
    const pays = S.payments.filter((p) => p.target_date === iso);
    const dues = S.debts.filter((dd) => dd.due_date === iso);
    const chips = pays.map((p) => `<span class="chip ${p.done ? "done" : ""}" title="${esc(p.item)} · ${fmt(p.amount_lei, dec(p.amount_lei))}">${fmt(p.amount_lei)}</span>`).join("") +
      dues.map((dd) => `<span class="chip due" title="${esc(dd.account)} due ${fmt(dd.amount_due_lei, 2)}">${esc(dd.account.split(" ")[0])} due</span>`).join("");
    h += `<div class="day ${iso === S.today ? "today" : ""} ${chips ? "has" : ""}">${d}${chips}</div>`;
  }
  $("#calendar").innerHTML = h;
}
function renderPaymentList() {
  const list = S.payments.filter((p) => p.target_date.slice(0, 7) === calMonth);
  $("#payment-list").innerHTML = list.map((p) => {
    const d = daysBetween(S.today, p.target_date);
    const flag = p.done ? "" : d === 0 ? `<span class="flag now">today</span>` : d < 0 ? `<span class="flag">past, not marked done</span>` : `<span class="flag">in ${d} day${d === 1 ? "" : "s"}</span>`;
    return `<li class="${p.done ? "done" : ""}"><input type="checkbox" data-pay="${p.id}" ${p.done ? "checked" : ""} aria-label="Done">
      <span class="when">${shortDate(p.target_date)}</span>
      <span class="what">${esc(p.item)} ${flag}${p.note ? `<small>${esc(p.note)}</small>` : ""}</span>
      <span class="amt">${lei(p.amount_lei, dec(p.amount_lei))}</span></li>`;
  }).join("") || `<li class="muted">No payments planned this month.</li>`;
}

function renderDebts() {
  const latest = latestByAccount();
  const cell = (d, f, numeric = true, ph = "") =>
    `<input class="cell ${numeric ? "num" : ""}" data-t="debts" data-id="${d.id}" data-f="${f}" value="${d[f] ?? ""}" placeholder="${ph}" ${numeric ? 'inputmode="decimal"' : ""}>`;
  $("#debts").innerHTML = `<tr><th>Account</th><th class="num">Used / balance</th><th class="num">Limit</th><th class="num">Available</th><th class="num">Rate %</th><th class="num">Due now</th><th>Due date</th><th class="num">Minimum</th></tr>` +
    S.debts.map((d) => {
      const b = latest[d.account];
      const used = b?.amount_lei;
      const pct = d.limit_lei && used != null ? Math.min(100, (used / d.limit_lei) * 100) : null;
      return `<tr>
        <td><div>${esc(d.account)}</div>${d.notes ? `<div class="note" title="Click to expand">${esc(d.notes)}</div>` : ""}</td>
        <td class="num">${used != null ? fmt(used, dec(used)) : `<span class="missing">not entered</span>`}
          ${b ? `<div class="small muted">${shortDate(b.date)}</div>` : ""}${pct != null ? `<div class="bar" title="${Math.round(pct)}% of limit"><i style="width:${pct}%"></i></div>` : ""}</td>
        <td class="num">${cell(d, "limit_lei", true, "unknown")}</td>
        <td class="num">${d.limit_lei != null && used != null ? fmt(d.limit_lei - used, dec(d.limit_lei - used)) : "–"}</td>
        <td class="num">${cell(d, "apr_percent", true, "unknown")}</td>
        <td class="num">${cell(d, "amount_due_lei")}</td>
        <td>${`<input class="cell" type="date" data-t="debts" data-id="${d.id}" data-f="due_date" value="${d.due_date ?? ""}">`}${d.due_day ? `<div class="small muted">monthly, day ${d.due_day}</div>` : ""}</td>
        <td class="num">${cell(d, "minimum_lei")}</td></tr>`;
    }).join("");
}

function lineChart(el, pts, { H = 200, label = (v) => fmt(v), empty = "" } = {}) {
  const W = Math.max(280, el.clientWidth || 500);
  const m = { l: 56, r: 16, t: 14, b: 28 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  if (!pts.length) { el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}"><text class="empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">${empty}</text></svg>`; return; }
  const vs = pts.map((p) => p.v);
  let lo = Math.min(0, ...vs), hi = Math.max(0, ...vs);
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.1; lo = lo < 0 ? lo - pad : lo; hi += pad;
  const t0 = new Date(pts[0].d).getTime(), t1 = new Date(pts.at(-1).d).getTime();
  const x = (d) => pts.length === 1 ? m.l + pw / 2 : m.l + ((new Date(d).getTime() - t0) / (t1 - t0)) * pw;
  const y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
  let g = "";
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const v = lo + ((hi - lo) * i) / ticks;
    g += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(v)}" y2="${y(v)}" stroke="${css("--grid")}"/><text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${fmt(v / 1000)}k</text>`;
  }
  if (lo < 0) g += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(0)}" y2="${y(0)}" stroke="${css("--text-3")}"/>`;
  if (pts.length > 1) g += `<polyline fill="none" stroke="${css("--accent")}" stroke-width="2" points="${pts.map((p) => `${x(p.d)},${y(p.v)}`).join(" ")}"/>`;
  pts.forEach((p, i) => {
    g += `<circle cx="${x(p.d)}" cy="${y(p.v)}" r="4.5" fill="${css("--accent")}" stroke="#fff" stroke-width="2"/>`;
    g += `<circle class="hit" data-i="${i}" cx="${x(p.d)}" cy="${y(p.v)}" r="14" fill="transparent"/>`;
  });
  g += `<text x="${x(pts[0].d)}" y="${H - 8}" text-anchor="${pts.length === 1 ? "middle" : "start"}">${shortDate(pts[0].d)}</text>`;
  if (pts.length > 1) g += `<text x="${x(pts.at(-1).d)}" y="${H - 8}" text-anchor="end">${shortDate(pts.at(-1).d)}</text>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}">${g}</svg>`;
  el.querySelectorAll(".hit").forEach((c) => {
    c.addEventListener("mousemove", (e) => showTip(e, label(pts[+c.dataset.i])));
    c.addEventListener("mouseleave", hideTip);
  });
}

function drawNetWorth() {
  // Start once every account with a value has its first entry, so a partial snapshot doesn't look like a drop.
  const firsts = {};
  for (const b of S.balances) if (b.amount_lei != null && b.kind !== "income_expected") firsts[b.account] ??= b.date;
  const start = Object.values(firsts).sort().at(-1) || "";
  const dates = [...new Set(S.balances.filter((b) => b.amount_lei != null && b.date >= start).map((b) => b.date))].sort();
  const pts = dates.map((d) => ({ d, ...netWorthAt(d), v: netWorthAt(d).net }));
  lineChart($("#nw-chart"), pts, {
    empty: "No balances yet",
    label: (p) => `<b>${shortDate(p.d)}</b><div class="r"><span>Cash</span><span>${fmt(p.cash)}</span></div><div class="r"><span>Assets</span><span>${fmt(p.asset)}</span></div><div class="r"><span>Debt</span><span>−${fmt(p.debt)}</span></div><div class="r" style="border-top:1px solid var(--line);margin-top:4px;padding-top:4px"><span>Net</span><span>${lei(p.v)}</span></div>`,
  });
  const miss = missingInputs().filter((x) => /apartment|savings|mortgage/i.test(x));
  $("#nw-note").textContent = (dates.length < 2 ? "One date so far. Each balance you add becomes a point. " : "") +
    (miss.length ? `Not included yet: ${miss.join(", ")}.` : "");
}

// ----- monthly debt payments: installments per card + fixed monthly debts -----
const SERIES_COLORS = ["--s1", "--s2", "--s3", "--s4"];
let mpOff = new Set(JSON.parse(localStorage.getItem("lifeos.mpOff") || "[]"));  // display preference only
const ymOf = (iso) => (iso || S.today).slice(0, 7);

function debtSeries() {
  const plansAll = S.ing_installments.map((p) => ({ ...p, account: p.account || "ING credit card" }));
  const cards = [...new Set(plansAll.map((p) => p.account))].sort();
  const out = [];
  for (const acc of cards) {
    const plans = plansAll.filter((p) => p.account === acc);
    const debt = S.debts.find((d) => d.account === acc);
    const first = ymOf(debt?.due_date || (/^ing/i.test(acc) && S.ing_projection[0]?.statement_due) || S.today);
    const months = Math.max(...plans.map((p) => p.of_total - p.installment_number)) + 1;
    const by = {};
    for (let i = 0; i < months; i++) {
      const t = plans.filter((p) => p.installment_number + i <= p.of_total).reduce((a, p) => a + p.installment_lei, 0);
      if (t > 0) by[addMonths(first, i)] = Math.round(t * 100) / 100;
    }
    out.push({ key: acc, label: acc, kind: "installments", by, plans, first });
  }
  // Mortgages and loans with a monthly amount and no installment plans: a fixed payment every month.
  for (const d of S.debts) {
    if (cards.includes(d.account) || d.type === "credit_card" || !d.amount_due_lei) continue;
    out.push({ key: d.account, label: d.account, kind: "fixed", amount: d.amount_due_lei, by: {} });
  }
  // fixed series run across the whole horizon
  const allMonths = out.flatMap((s) => Object.keys(s.by)).sort();
  const start = allMonths[0] || ymOf(S.today);
  let end = allMonths.at(-1) || addMonths(start, 11);
  if (end < addMonths(start, 11)) end = addMonths(start, 11);
  for (const s of out.filter((x) => x.kind === "fixed")) for (let m = start; m <= end; m = addMonths(m, 1)) s.by[m] = s.amount;
  out.forEach((s, i) => (s.color = SERIES_COLORS[i % SERIES_COLORS.length]));
  const months = []; for (let m = start; m <= end; m = addMonths(m, 1)) months.push(m);
  return { series: out, months };
}

function drawMonthly() {
  const { series, months } = debtSeries();
  $("#mp-series").innerHTML = series.map((s) => `<button class="${mpOff.has(s.key) ? "" : "on"}" data-series="${esc(s.key)}" aria-pressed="${!mpOff.has(s.key)}">
      <span class="sw" style="background:var(${s.color})"></span>${esc(s.label)}${s.kind === "fixed" ? ` <span class="muted">(fixed ${fmt(s.amount)})</span>` : ""}</button>`).join("");
  const on = series.filter((s) => !mpOff.has(s.key));
  const el = $("#mp-chart");
  if (!series.length) { el.innerHTML = `<p class="muted small">No installment plans or monthly debts yet.</p>`; $("#mp-table").innerHTML = ""; $("#mp-note").textContent = ""; return; }
  const totals = months.map((m) => on.reduce((a, s) => a + (s.by[m] || 0), 0));

  // chart: stacked bars, 2px surface gap between layers, total above
  const W = Math.max(320, el.clientWidth || 900), H = 280;
  const mg = { l: 48, r: 12, t: 22, b: 30 };
  const pw = W - mg.l - mg.r, ph = H - mg.t - mg.b;
  const yMax = Math.max(1000, Math.ceil(Math.max(...totals, 1) * 1.12 / 1000) * 1000);
  const step = yMax > 12000 ? 4000 : yMax > 6000 ? 2000 : 1000;
  const band = pw / months.length, bw = Math.max(4, Math.min(28, band * 0.62));
  const x = (i) => mg.l + band * i + band / 2, y = (v) => mg.t + ph - (v / yMax) * ph;
  const every = Math.ceil(48 / band);
  let g = "";
  for (let v = 0; v <= yMax; v += step) g += `<line x1="${mg.l}" x2="${mg.l + pw}" y1="${y(v)}" y2="${y(v)}" stroke="${css(v ? "--grid" : "--line")}"/><text x="${mg.l - 8}" y="${y(v) + 4}" text-anchor="end">${v ? fmt(v / 1000) + "k" : "0"}</text>`;
  months.forEach((m, i) => {
    let base = 0;
    const segs = on.map((s) => [s, s.by[m] || 0]).filter(([, v]) => v > 0);
    segs.forEach(([s, v], k) => {
      const y0 = y(base) - (k ? 2 : 0), y1 = y(base + v), h = Math.max(1, y0 - y1), top = k === segs.length - 1, r = top ? Math.min(4, h, bw / 2) : 0, x0 = x(i) - bw / 2;
      g += `<path fill="var(${s.color})" d="M${x0},${y0} V${y0 - h + r} Q${x0},${y0 - h} ${x0 + r},${y0 - h} H${x0 + bw - r} Q${x0 + bw},${y0 - h} ${x0 + bw},${y0 - h + r} V${y0} Z"/>`;
      base += v;
    });
    if (i % every === 0) {
      if (totals[i]) g += `<text x="${x(i)}" y="${y(totals[i]) - 6}" text-anchor="middle" style="fill:var(--text);font-size:11px">${fmt(totals[i] / 1000, 1)}k</text>`;
      g += `<text x="${x(i)}" y="${H - 10}" text-anchor="middle">${MON[+m.slice(5) - 1]}${m.endsWith("-01") || i === 0 ? " " + m.slice(2, 4) : ""}</text>`;
    }
    g += `<rect class="hit" data-i="${i}" x="${mg.l + band * i}" y="${mg.t}" width="${band}" height="${ph}" fill="transparent"/>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Debt payments per month">${g}</svg>`;
  el.querySelectorAll(".hit").forEach((r) => {
    r.addEventListener("mousemove", (e) => {
      const i = +r.dataset.i, m = months[i];
      showTip(e, `<b>${monthLabel(m)}</b>` + on.map((s) => `<div class="r"><span><span class="sw" style="background:var(${s.color})"></span>${esc(s.label)}</span><span>${fmt(s.by[m] || 0, 2)}</span></div>`).join("") +
        `<div class="r" style="border-top:1px solid var(--line);margin-top:4px;padding-top:4px"><span>Total</span><span>${lei(totals[i], 2)}</span></div>`);
      r.setAttribute("fill", "rgba(194,116,0,0.05)");
    });
    r.addEventListener("mouseleave", () => { hideTip(); r.setAttribute("fill", "transparent"); });
  });

  // table
  const grand = totals.reduce((a, b) => a + b, 0);
  const colTotal = (s) => months.reduce((a, m) => a + (s.by[m] || 0), 0);
  $("#mp-table").innerHTML = `<thead><tr><th>Month</th>${on.map((s) => `<th class="num" title="${esc(s.label)}"><span class="sw" style="background:var(${s.color})"></span>${esc(s.label.split(" ")[0])}</th>`).join("")}<th class="num">Total</th></tr></thead><tbody>` +
    months.map((m, i) => `<tr><td style="white-space:nowrap">${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}</td>${on.map((s) => `<td class="num">${s.by[m] ? fmt(s.by[m], 2) : "–"}</td>`).join("")}<td class="num"><b>${fmt(totals[i], 2)}</b></td></tr>`).join("") +
    `</tbody><tfoot><tr><td><b>Total</b></td>${on.map((s) => `<td class="num"><b>${fmt(colTotal(s), 2)}</b></td>`).join("")}<td class="num"><b>${fmt(grand, 2)}</b></td></tr></tfoot>`;
  const fixed = series.filter((s) => s.kind === "fixed").map((s) => s.label);
  $("#mp-note").textContent = `${monthLabel(months[0])} to ${monthLabel(months.at(-1))}: ${lei(grand)} for the selected debts. ` +
    `Installments come from the plans; new purchases in installments are not included.` + (fixed.length ? ` ${fixed.join(", ")}: same amount every month, from the Debts table.` : "");
}

let instCard = null;  // which card's plans are listed
function drawIng() {
  drawMonthly();
  const plansAll = S.ing_installments.map((p) => ({ ...p, account: p.account || "ING credit card" }));
  const cards = [...new Set(plansAll.map((p) => p.account))].sort();
  if (!cards.includes(instCard)) instCard = cards[0] || null;
  $("#inst-cards").innerHTML = cards.length > 1 ? cards.map((c) => `<button class="${c === instCard ? "on" : ""}" data-card="${esc(c)}">${esc(c)}</button>`).join("") : "";
  const plans = plansAll.filter((p) => p.account === instCard);
  if (!plans.length) { $("#inst-summary").textContent = "No installment plans yet. Upload a CSV in Files or describe them in the box above."; $("#ing-plans").innerHTML = ""; return; }
  const monthly = plans.reduce((a, p) => a + p.installment_lei, 0), still = plans.reduce((a, p) => a + p.future_total_lei, 0);
  $("#inst-summary").textContent = `${plans.length} plans · ${lei(monthly, 2)} on the next bill · ${lei(still)} still to pay after it.`;
  $("#ing-plans").innerHTML = `<tr><th>Purchase</th><th>Date</th><th class="num">Monthly</th><th class="num">Paid</th><th class="num">Still to pay</th></tr>` +
    [...plans].sort((a, b) => b.future_total_lei - a.future_total_lei).map((p) => `<tr><td title="${esc(p.note || "")}">${esc(p.origin || "")}</td><td class="muted small">${shortDate(p.start_date)} ${p.start_date.slice(2, 4)}</td><td class="num">${fmt(p.installment_lei, 2)}</td><td class="num">${p.installment_number}/${p.of_total}</td><td class="num">${fmt(p.future_total_lei, 2)}</td></tr>`).join("") +
    `<tr><td><b>Total</b></td><td></td><td class="num"><b>${fmt(monthly, 2)}</b></td><td></td><td class="num"><b>${fmt(still, 2)}</b></td></tr>`;
}

function renderBalances() {
  const latest = latestByAccount();
  const order = { cash: 0, debt: 1, asset: 2, income_expected: 3 };
  const kindLabel = { cash: "cash", debt: "debt", asset: "asset", income_expected: "monthly in" };
  const accs = Object.values(latest).sort((a, b) => order[a.kind] - order[b.kind] || a.account.localeCompare(b.account));
  $("#balances").innerHTML = `<tr><th>Account</th><th>Kind</th><th class="num">Latest</th><th>Date</th><th class="num">Entries</th></tr>` +
    accs.map((b) => `<tr><td>${esc(b.account)}</td><td class="muted small">${kindLabel[b.kind] || b.kind}</td>
      <td class="num">${b.amount_lei == null ? `<span class="missing">not entered</span>` : fmt(b.amount_lei, dec(b.amount_lei))}${b.currency && b.currency !== "RON" && b.amount_original != null ? `<div class="small muted" title="BNR rate ${b.fx_rate}">${fmt(b.amount_original, dec(b.amount_original))} ${esc(b.currency)}</div>` : ""}</td>
      <td class="muted small">${b.amount_lei == null ? "" : shortDate(b.date)}</td>
      <td class="num muted small">${S.balances.filter((x) => x.account === b.account && x.amount_lei != null).length}</td></tr>`).join("");
}

// ----- quick entry: plain words → account, amount, date -----
const FILLER = new Set(["balance", "is", "at", "the", "value", "of", "on", "lei", "ron", "now", "my", "today", "yesterday", "was", "used", "account", "worth", "about", "approx"]);
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function parseAmount(text) {
  const m = text.match(/(-?\d[\d.,\s]*\d|\d)\s*(k)?\b/i);
  if (!m) return [null, null];
  let raw = m[1].replace(/\s/g, "");
  if (raw.includes(",") && raw.includes(".")) {
    const decSep = raw.lastIndexOf(",") > raw.lastIndexOf(".") ? "," : ".";
    raw = raw.split(decSep === "," ? "." : ",").join("").replace(",", ".");
  } else if (raw.includes(",") || raw.includes(".")) {
    const sep = raw.includes(",") ? "," : ".";
    const parts = raw.split(sep);
    raw = parts.slice(1).every((p) => p.length === 3) && parts[0].replace("-", "").length <= 3 ? parts.join("") : raw.replace(",", ".");
  }
  let v = parseFloat(raw);
  if (isNaN(v)) return [null, null];
  if (m[2]) v *= 1000;
  return [v, [m.index, m.index + m[0].length]];
}
function parseDate(text) {
  const t = text.toLowerCase(), iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (t.includes("yesterday")) { const d = new Date(); d.setDate(d.getDate() - 1); return [iso(d), "yesterday"]; }
  let m = t.match(/\b(20\d\d-\d\d-\d\d)\b/); if (m) return [m[1], m[0]];
  m = t.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  if (m) { const now = new Date(); const d = new Date(now.getFullYear(), MONTHS[m[2]] - 1, +m[1]); if (d > now) d.setFullYear(d.getFullYear() - 1); return [iso(d), m[0]]; }
  return [localToday(), null];
}
function parseQuick(text) {
  const [date, dateTxt] = parseDate(text);
  let rest = dateTxt ? text.replace(new RegExp(dateTxt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ") : text;
  const [amount, span] = parseAmount(rest);
  const namePart = span ? rest.slice(0, span[0]) + " " + rest.slice(span[1]) : rest;
  const words = (namePart.toLowerCase().match(/[a-z]+/g) || []).filter((w) => !FILLER.has(w));
  const accounts = {};
  for (const b of S.balances) accounts[b.account] = b.kind;
  for (const d of S.debts) accounts[d.account] ??= "debt";
  const scored = [];
  for (const [acc, kind] of Object.entries(accounts)) {
    const aw = acc.toLowerCase().match(/[a-z]+/g) || [];
    let sc = words.filter((w) => aw.some((a) => a === w || (w.length >= 3 && a.startsWith(w)))).length;
    if (words.includes("card") && aw.includes("card")) sc += 0.5;
    if (sc) scored.push([sc, acc, kind]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  const best = scored.filter((x) => x[0] === scored[0]?.[0]);
  const r = { text, amount, date, accounts: Object.entries(accounts).map(([account, kind]) => ({ account, kind })), candidates: best.map((x) => x[1]) };
  if (best.length === 1) { r.account = best[0][1]; r.kind = best[0][2]; }
  else if (!best.length && words.length) {
    r.account = (namePart.match(/[A-Za-z]+/g) || []).filter((w) => !FILLER.has(w.toLowerCase())).map((w) => w.length > 3 ? w[0].toUpperCase() + w.slice(1) : w.toUpperCase()).join(" ");
    r.kind = words.some((w) => ["card", "loan", "mortgage", "credit"].includes(w)) ? "debt" : "cash";
  }
  return r;
}

// ----- notes: Claude reads the sentence, you confirm -----
async function understandNote(text) {
  const box = $("#quick-preview");
  box.hidden = false;
  box.innerHTML = `<span class="muted">Reading…</span>`;
  let r;
  try { r = await api("/api/understand", { text, today: S.today }); }
  catch (err) {
    if (/ANTHROPIC_API_KEY/.test(err.message)) {   // no key yet: fall back to the simple one-number entry
      quickParse(text);
      box.insertAdjacentHTML("beforeend", `<span class="small muted">Simple mode. To understand full sentences: ${esc(err.message)}</span>`);
      return;
    }
    box.innerHTML = `<span>${esc(err.message)}</span> <button class="ghost" id="qc">Close</button>`;
    $("#qc").onclick = () => (box.hidden = true);
    return;
  }
  const qs = r.questions.length ? `<div class="questions">${r.questions.map((q) => `<div>? ${esc(q)}</div>`).join("")}</div>` : "";
  box.innerHTML = `<div class="proposals">
      ${r.actions.length ? `<div class="small muted">Understood. Untick anything wrong, then save.</div>
        <ul>${r.actions.map((a, i) => `<li><label><input type="checkbox" data-i="${i}" checked> ${esc(a.summary)}</label></li>`).join("")}</ul>`
        : `<div class="muted">Nothing to save from that.</div>`}
      ${qs}
      <div class="row-form">${r.actions.length ? `<button class="primary" id="qs">Save</button>` : ""} <button class="ghost" id="qc">${r.actions.length ? "Cancel" : "Close"}</button></div>
    </div>`;
  $("#qc").onclick = () => (box.hidden = true);
  if (!r.actions.length) return;
  $("#qs").onclick = async () => {
    const chosen = [...box.querySelectorAll("input[data-i]:checked")].map((c) => r.actions[+c.dataset.i]);
    if (!chosen.length) { box.hidden = true; return; }
    $("#qs").disabled = true;
    try {
      const res = await api("/api/apply", { actions: chosen, today: S.today });
      $("#quick-text").value = "";
      load(res.state);
      box.hidden = false;
      box.innerHTML = `<span>Saved ${res.applied.length} change${res.applied.length === 1 ? "" : "s"}.</span>`;
      setTimeout(() => (box.hidden = true), 2500);
    } catch (err) { $("#qs").disabled = false; box.insertAdjacentHTML("beforeend", `<div class="small">${esc(err.message)}</div>`); }
  };
}

// ----- quick entry (simple mode) -----
async function quickParse(text) {
  const r = parseQuick(text);
  const box = $("#quick-preview");
  const accs = r.accounts.map((a) => a.account);
  const isNew = r.account && !accs.includes(r.account);
  const opts = (r.account ? "" : `<option value="">Which account?</option>`) +
    accs.map((a) => `<option ${a === r.account ? "selected" : ""}>${esc(a)}</option>`).join("") +
    (isNew ? `<option selected value="${esc(r.account)}">${esc(r.account)} (new)</option>` : "") +
    `<option value="__new">New account…</option>`;
  box.hidden = false;
  box.innerHTML = `
    <select id="qa">${opts}</select>
    <input id="qn" placeholder="Account name" hidden>
    <select id="qk">${S.kinds.map((k) => `<option ${k === (r.kind || "cash") ? "selected" : ""} value="${k}">${k === "income_expected" ? "monthly in" : k}</option>`).join("")}</select>
    <input id="qv" class="amt" inputmode="decimal" value="${r.amount ?? ""}" placeholder="Amount">
    <input id="qd" type="date" value="${r.date}">
    <button class="primary" id="qs">Save</button> <button class="ghost" id="qc">Cancel</button>
    ${r.candidates.length > 1 ? `<span class="small muted">Matches more than one account. Pick one.</span>` : ""}`;
  const kindOf = Object.fromEntries(r.accounts.map((a) => [a.account, a.kind]));
  $("#qa").onchange = (e) => {
    $("#qn").hidden = e.target.value !== "__new";
    if (kindOf[e.target.value]) $("#qk").value = kindOf[e.target.value];
  };
  $("#qc").onclick = () => { box.hidden = true; };
  $("#qs").onclick = async () => {
    const account = $("#qa").value === "__new" ? $("#qn").value.trim() : $("#qa").value;
    const amount = parseFloat(String($("#qv").value).replace(/,/g, ""));
    if (!account || isNaN(amount)) { box.querySelector(".err")?.remove(); box.insertAdjacentHTML("beforeend", `<span class="small err">Account and amount are needed.</span>`); return; }
    const next = await api("/api/balance", { account, kind: $("#qk").value, amount, date: $("#qd").value, note: r.text });
    box.hidden = true; $("#quick-text").value = "";
    load(next);
  };
}

// ----- Projects -----
function renderProjects() {
  const push = S.projects.filter((p) => p.mode === "Push");
  const lim = pushLimit();
  const w = $("#push-warning");
  w.hidden = push.length <= lim;
  w.innerHTML = `<span class="icon" aria-hidden="true">!</span><span><b>${push.length} projects on Push. The limit is ${lim}.</b> Move ${push.length - lim} to Maintain, Idea or Park.</span>`;

  const counts = Object.fromEntries(S.modes.map((m) => [m, S.projects.filter((p) => p.mode === m).length]));
  $("#mode-filter").innerHTML = ["All", ...S.modes].map((m) => `<button class="${m === modeFilter ? "on" : ""}" data-mode="${m}">${m} ${m === "All" ? S.projects.length : counts[m]}</button>`).join("");

  const rank = Object.fromEntries(S.modes.map((m, i) => [m, i]));
  const list = S.projects.filter((p) => modeFilter === "All" || p.mode === modeFilter)
    .sort((a, b) => (rank[a.mode] ?? 9) - (rank[b.mode] ?? 9) || a.area.localeCompare(b.area) || a.id - b.id);
  const inp = (p, f) => `<textarea class="cell" rows="${Math.max(1, Math.ceil(String(p[f] ?? "").length / 34))}" data-t="projects" data-id="${p.id}" data-f="${f}">${esc(p[f] ?? "")}</textarea>`;
  $("#projects").innerHTML = `<tr><th>Area</th><th>Project</th><th>Mode</th><th>Next action</th><th>Progress</th><th>2027 outcome</th><th>Tag</th><th>Reviewed</th></tr>` +
    list.map((p) => `<tr class="mode-${p.mode}">
      <td class="muted small">${esc(p.area)}</td>
      <td style="min-width:220px">${esc(p.project)}</td>
      <td><select class="cell mode-${p.mode}" data-t="projects" data-id="${p.id}" data-f="mode">${S.modes.map((m) => `<option ${m === p.mode ? "selected" : ""}>${m}</option>`).join("")}</select></td>
      <td style="min-width:240px">${inp(p, "next_action")}</td>
      <td><div class="prog"><input class="cell num" data-t="projects" data-id="${p.id}" data-f="progress" value="${p.progress ?? ""}" placeholder="–" inputmode="numeric" aria-label="Progress %"><div class="bar"><i style="width:${Math.min(100, p.progress || 0)}%"></i></div></div></td>
      <td style="min-width:160px">${inp(p, "outcome_2027")}</td>
      <td class="tag">${esc(p.calendar_tag)}</td>
      <td class="muted small" style="white-space:nowrap">${p.last_reviewed ? shortDate(p.last_reviewed) : "–"}</td></tr>`).join("");
  const sel = $("#project-form").mode;
  if (!sel.options.length) sel.innerHTML = S.modes.map((m) => `<option ${m === "Idea" ? "selected" : ""}>${m}</option>`).join("");
}

// ---------- tooltip ----------
function showTip(e, html) {
  const t = $("#tip"); t.innerHTML = html; t.hidden = false;
  const r = t.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
  t.style.left = x + "px"; t.style.top = y + "px";
}
function hideTip() { $("#tip").hidden = true; }

// ---------- events ----------
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((s) => (s.hidden = s.id !== `tab-${name}`));
  history.replaceState(null, "", `#${name}`);
  render(); // charts need the visible width
}
document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]"); if (tab) return showTab(tab.dataset.tab);
  const go = e.target.closest("[data-go]"); if (go) return showTab(go.dataset.go);
  const ser = e.target.closest("[data-series]");
  if (ser) { const k = ser.dataset.series; mpOff.has(k) ? mpOff.delete(k) : mpOff.add(k); localStorage.setItem("lifeos.mpOff", JSON.stringify([...mpOff])); return drawMonthly(); }
  const card = e.target.closest("[data-card]"); if (card) { instCard = card.dataset.card; return drawIng(); }
  const mf = e.target.closest("[data-mode]"); if (mf) { modeFilter = mf.dataset.mode; return renderProjects(); }
  if (e.target.classList.contains("note")) e.target.classList.toggle("open");
});
document.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.dataset.pay) return load(await api("/api/update", { table: "payments", id: +el.dataset.pay, field: "done", value: el.checked ? 1 : 0 }));
  if (el.dataset.t) {
    try { load(await api("/api/update", { table: el.dataset.t, id: +el.dataset.id, field: el.dataset.f, value: el.value })); }
    catch (err) { el.style.borderColor = "var(--s4)"; el.title = "Not saved: " + err.message; }
  }
});
$("#quick").addEventListener("submit", (e) => { e.preventDefault(); const t = $("#quick-text").value.trim(); if (t) understandNote(t); });
$("#quick-text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#quick").requestSubmit(); } });
$("#income-form").month.addEventListener("change", fillIncomeInputs);
$("#income-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target; let next;
  for (const s of S.streams) {
    const raw = f[s].value.trim().replace(/,/g, "");
    next = await api("/api/income", { month: f.month.value, stream: s, amount: raw === "" ? null : raw });
  }
  $("#income-saved").textContent = `Saved ${monthLabel(f.month.value)}.`;
  setTimeout(() => ($("#income-saved").textContent = ""), 2500);
  load(next);
});
$("#income-table-toggle").addEventListener("click", (e) => {
  const t = $("#income-table"); t.hidden = !t.hidden;
  e.target.textContent = t.hidden ? "Show as table" : "Hide table";
});
$("#cal-prev").addEventListener("click", () => { calMonth = addMonths(calMonth, -1); renderCalendar(); renderPaymentList(); });
$("#cal-next").addEventListener("click", () => { calMonth = addMonths(calMonth, 1); renderCalendar(); renderPaymentList(); });
$("#payment-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  load(await api("/api/payment", { target_date: f.target_date.value, item: f.item.value, amount: f.amount.value.replace(/,/g, "") }));
  f.reset();
});
$("#project-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  load(await api("/api/project", Object.fromEntries(new FormData(f))));
  f.reset();
});
let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(render, 150); });

// ----- Files: upload CSVs or a zip -----
async function unzip(buf) {
  const v = new DataView(buf), out = [];
  let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("Not a zip file");
  const count = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/") || name.includes("__MACOSX") || !/\.csv$/i.test(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = new Blob([new Uint8Array(buf, start, csize)]);
    let text;
    if (method === 0) text = await data.text();
    else if (method === 8) text = await new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    else continue;
    out.push({ name: name.split("/").pop(), text });
  }
  return out;
}
async function uploadFiles(fileList) {
  const res = $("#import-results");
  res.innerHTML = `<li class="muted">Reading…</li>`;
  try {
    const files = [];
    for (const f of fileList) {
      if (/\.zip$/i.test(f.name)) files.push(...await unzip(await f.arrayBuffer()));
      else if (/\.csv$/i.test(f.name) || f.type === "text/csv") files.push({ name: f.name, text: await f.text() });
    }
    if (!files.length) { res.innerHTML = `<li class="muted">No CSV files found.</li>`; return; }
    const r = await api("/api/import", { files, replace: $("#replace").checked });
    res.innerHTML = r.results.map((x) => `<li><span class="what">${esc(x.file)}</span><span class="${x.status === "imported" ? "ok" : "muted"} small">${x.status === "imported" ? `imported ${x.rows} rows` : esc(x.reason)}</span></li>`).join("");
    $("#replace").checked = false;
    load(r.state);
  } catch (err) { res.innerHTML = `<li>${esc(err.message)}</li>`; }
}
const KIND_LABEL = { debts: "Debts", cash_snapshot: "Cash snapshot", payments: "Payments", ing_installments: "Installments", ing_projection: "ING projection", income: "Income", targets: "Targets", projects: "Projects" };
function renderFiles() {
  $("#imports").innerHTML = S.imports.length ? `<tr><th>Data</th><th>File</th><th class="num">Rows</th><th>When</th></tr>` +
    S.imports.map((i) => `<tr><td>${KIND_LABEL[i.kind] || i.kind}</td><td class="muted small">${esc(i.file_name)}</td><td class="num">${i.rows}</td><td class="muted small">${new Date(i.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td></tr>`).join("")
    : `<tr><td class="muted small">Nothing yet.</td></tr>`;
}
$("#file-input").addEventListener("change", (e) => { uploadFiles(e.target.files); e.target.value = ""; });
const drop = $("#drop");
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => uploadFiles(e.dataTransfer.files));
$("#logout").addEventListener("click", async () => { await api("/api/logout", {}); showLogin(); });
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("/api/login", { password: e.target.password.value }); e.target.reset(); await load(); route(); }
  catch (err) { $("#login-msg").textContent = err.message; }
});

function route() { const t = location.hash.slice(1); if (["income", "money", "projects", "files"].includes(t)) showTab(t); }
load().then(route).catch((e) => showLogin(e.message === "Sign in" ? "" : e.message));
