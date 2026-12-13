// Turn a free-text note ("ING credit: limit 35000, used 14281.65, paid 9143.89 today...") into proposed changes.
// Nothing is saved here: the page shows the proposals and the user confirms.
const Anthropic = require("@anthropic-ai/sdk");

// Every field is a string and "" means "not given": the schema then has no union types,
// which keeps it inside the structured-output limits. The server converts numbers.
const num = { type: "string" }, int = { type: "string" }, str = { type: "string" };
const en = (vals) => ({ type: "string", enum: ["", ...vals] });

const ACTION_FIELDS = {
  type: { type: "string", enum: ["set_balance", "update_debt", "add_debt_account", "record_payment", "plan_payment", "mark_payment_done", "set_installment", "add_income", "add_project", "update_project"] },
  summary: { type: "string" },
  account: str, kind: en(["cash", "debt", "asset", "income_expected"]), amount: num, currency: str, fx_rate: num, date: str,
  limit_lei: num, apr_percent: num, amount_due_lei: num, minimum_lei: num, due_day: int, due_date: str,
  payment_id: int, item: str, from_account: str, plan_id: str, installment_number: int, of_total: int,
  month: str, stream: en(["content_brand_ugc", "consultancy", "digital_products", "other"]),
  project_id: int, project: str, area: str, mode: en(["Push", "Maintain", "Idea", "Park"]), next_action: str, outcome_2027: str,
  note: str,
};
const SCHEMA = {
  type: "object",
  properties: {
    actions: {
      type: "array",
      items: { type: "object", properties: ACTION_FIELDS, required: Object.keys(ACTION_FIELDS), additionalProperties: false },
    },
    questions: { type: "array", items: { type: "string" } },
  },
  required: ["actions", "questions"],
  additionalProperties: false,
};

const SYSTEM = `You turn short, messy notes from one person into changes for her personal finance and projects dashboard.
Notes may mix English and Romanian (e.g. "limita creditului" = credit limit, "suma utilizata" = amount used, "sold" = balance, "rata" = installment, "scadenta" = due date, "plata minima" = minimum payment, "dobanda" = interest). Amounts are in lei unless stated.

Every field is a string. Put numbers as plain digits with a dot for decimals ("14281.65"). Use "" for every field that does not apply.

Action types:
- set_balance: a current balance of an account. account, kind (cash | debt | asset | income_expected), amount, currency, date. For a credit card, the amount used is a debt balance. Investments are assets.
  currency: the ISO code of the amount as stated ("RON" for lei/ron, "EUR", "USD", "GBP"...). Give amount in that currency; the dashboard converts it to lei. fx_rate only if the note states an exchange rate (lei per unit).
  One account per currency: when an account holds several currencies, use "<name>" for lei and "<name> EUR", "<name> USD" for the others (e.g. "Revolut", "Revolut EUR").
- update_debt: terms of an existing debt account. account plus any of limit_lei, apr_percent, amount_due_lei, minimum_lei, due_date (next due date), due_day (day of month it is usually due).
- add_debt_account: a debt account not in the list yet, with the same fields as update_debt.
- record_payment: money already paid or moved. item (short), amount, date, from_account, account (what it paid). If it matches an open planned payment, use mark_payment_done with payment_id instead.
- plan_payment: a future payment. item, amount, date.
- mark_payment_done: payment_id of an open planned payment that the note says was paid.
- set_installment: one installment plan on a credit card ("rata 2 din 3, 1500" = installment 2 of 3, 1500 per month). account, installment_number, of_total, amount (the monthly installment), plan_id if it matches a known plan (match by account, merchant, monthly amount and of_total). One action per plan.
- add_income: business income. month (YYYY-MM), stream, amount.
- add_project / update_project: project (name), project_id for updates, area, mode, next_action, outcome_2027.

Rules:
- Use the existing account names exactly when the note refers to one ("ING Credit" -> "ING credit card"). Match loosely; ask only if two accounts fit equally.
- Record what the note states. Do not compute new balances, interest or totals yourself, with one exception: when a card's limit and the amount still available on it are both given, the used balance is limit minus available; record that as set_balance (kind debt) and say "limit X − available Y" in the summary.
- Extra facts with no field (investment return, deposits, rate of return) go into note on the related action, word for word.
- Dates: "today" is given below. Write dates as YYYY-MM-DD. If the note gives no date for a balance, use today.
- summary: one short plain line in English describing the change, with the numbers, e.g. "ING credit card: limit 35,000".
- questions: only for real ambiguities that block a change. Keep them short. Empty list if none.
- Never invent numbers that are not in the note.
- If a known installment plan is not mentioned in a note that lists all installments, ask whether it is finished; do not remove it.`;

function context(s) {
  const latest = {};
  for (const b of s.balances) latest[b.account] = b;
  return JSON.stringify({
    today: s.today,
    accounts: Object.values(latest).map((b) => ({ account: b.account, kind: b.kind, currency: b.currency || "RON", latest: b.amount_original ?? b.amount_lei, date: b.date })),
    debts: s.debts.map((d) => ({ account: d.account, limit_lei: d.limit_lei, apr_percent: d.apr_percent, amount_due_lei: d.amount_due_lei, due_date: d.due_date, due_day: d.due_day, minimum_lei: d.minimum_lei })),
    open_payments: s.payments.filter((p) => !p.done).map((p) => ({ payment_id: p.id, date: p.target_date, item: p.item, amount: p.amount_lei })),
    installment_plans: (s.ing_installments || []).map((p) => ({ plan_id: p.plan_id, account: p.account || "ING credit card", merchant: p.origin, monthly: p.installment_lei, installment_number: p.installment_number, of_total: p.of_total, original: p.original_amount_lei })),
    projects: s.projects.map((p) => ({ project_id: p.id, project: p.project, mode: p.mode })),
  });
}

// "" means "not given" in the schema; turn it back into null for the server.
function clean(out) {
  for (const a of out.actions) for (const k of Object.keys(a)) if (a[k] === "") a[k] = null;
  return out;
}

let client;
async function understand(text, s) {
  if (process.env.LIFEOS_FAKE_AI) return clean(JSON.parse(process.env.LIFEOS_FAKE_AI)); // local tests only
  if (!process.env.ANTHROPIC_API_KEY) {
    const e = new Error("Add ANTHROPIC_API_KEY in Vercel → Settings → Environment Variables, then redeploy.");
    e.status = 503; throw e;
  }
  client ??= new Anthropic();
  let response;
  try {
    response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: `Dashboard data:\n${context(s)}\n\nNote:\n${text}` }],
    });
  } catch (err) {
    console.error(err);
    const e = new Error(
      err instanceof Anthropic.AuthenticationError ? "The Anthropic API key was refused. Check ANTHROPIC_API_KEY in Vercel." :
      err instanceof Anthropic.RateLimitError ? "Too many requests right now. Try again in a minute." :
      err instanceof Anthropic.APIConnectionError ? "Could not reach Claude. Try again." :
      `Claude could not read that note (${err.status || "error"}: ${String(err.error?.error?.message || err.message || "").slice(0, 300)})`);
    e.status = 502; throw e;
  }
  if (response.stop_reason === "refusal") { const e = new Error("Claude declined to read that note."); e.status = 422; throw e; }
  if (response.stop_reason === "max_tokens") { const e = new Error("That note is too long to read in one go. Split it in parts."); e.status = 422; throw e; }
  const textBlock = response.content.find((b) => b.type === "text");
  try {
    return clean(JSON.parse(textBlock.text));
  }
  catch { const e = new Error("Claude's answer could not be read. Try again."); e.status = 502; throw e; }
}

module.exports = { understand };
