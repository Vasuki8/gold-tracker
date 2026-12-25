"use strict";
/* Central bank gold tracker. Reads data/gold_tonnes.json, data/reserves_usd.json and
   data/changes.json (written daily by the scripts in spike/) and draws everything client-side:
   no build step, no libraries. The Funds panel is the exception: it loads GLD and CFTC data in
   the browser, straight from those sources (both allow it), so none of it is stored in the repo.
   Mine production: the USGS figures are in data/production_usgs.json (written monthly by
   spike/fetch_production.py); the history comes from Our World in Data, loaded by the browser. */

const DATA_URL = "data/gold_tonnes.json";
const RESERVES_URL = "data/reserves_usd.json";
const CHANGES_URL = "data/changes.json";
const PRODUCTION_URL = "data/production_usgs.json";
const JOURNAL_URL = "data/journal.json"; // the owner's trigger level and notes, edited by hand
const TIC_URL = "data/treasuries_tic.json"; // foreign official holdings of US Treasuries (monthly job)
const COFER_URL = "data/cofer_shares.json"; // currency shares of world FX reserves (monthly job)
const WGC_URL = "data/wgc_central_banks.json"; // WGC estimate of all central bank buying, typed in by hand
const CFTC_FILE = "data/cftc_gold.json"; // COMEX positions committed by the weekly job; the API below is the fallback
// Our World in Data: gold mine production in tonnes, by country, 1900 onward (USGS plus British
// Geological Survey figures). An indicator id: a new OWID dataset version may move it.
const OWID_PROD = "https://api.ourworldindata.org/v1/indicators/1131111";
const GLD_URL = "https://api.spdrgoldshares.com/api/v1/historical-archive?product=gld&exchange=NYSE&lang=en";
const CFTC_URL = `https://publicreporting.cftc.gov/resource/72hh-3qpy.json?${new URLSearchParams({
  $select: "report_date_as_yyyy_mm_dd,open_interest_all,m_money_positions_long_all,m_money_positions_short_all,"
    + "swap_positions_long_all,swap__positions_short_all,prod_merc_positions_long,prod_merc_positions_short",
  $where: "cftc_contract_market_code='088691'", // COMEX gold
  $order: "report_date_as_yyyy_mm_dd",
  $limit: "5000",
})}`;
const COVERAGE_MIN = 0.9; // a month counts once holders with 90% of the past year's activity have filed it
const STALE_MONTHS = 6; // nothing reported this long before the newest month: stale, left out of coverage
const BRIDGE_MONTHS = 3; // a change may span up to 3 missing months (dropped or unreported values)
const TOP_N = 15;
const BUY_T = 0.1; // a month with an increase of at least 0.1 t counts as a purchase
const BREADTH_T = 1; // a holder is "adding" when its 12-month change is at least +1 t ("reducing": -1 t)
// The holder whose swings move the headline most: Turkey carries the largest activity weight, and its
// figure also moves with gold Turkish banks place with the central bank and with swaps at home (−129 t
// in Mar 2026, rebuilt since). The page can be read with or without it (the switch under the
// headline, VIEW.x); it opens on whichever figure the owner's trigger is read against.
const SWING = { code: "TUR", name: "Turkey" };
const OZ_PER_TONNE = 32150.7466;
const CONTRACT_T = 100 / OZ_PER_TONNE; // one COMEX gold contract is 100 troy ounces
const DAY_MS = 86400000;

const NAMES = {
  ALB: "Albania", ARG: "Argentina", ARM: "Armenia", AUS: "Australia", AUT: "Austria", BEL: "Belgium",
  BGR: "Bulgaria", BLR: "Belarus", BOL: "Bolivia", BRA: "Brazil", CAN: "Canada", CHE: "Switzerland",
  CHL: "Chile", CHN: "China", COL: "Colombia", CRI: "Costa Rica", CYP: "Cyprus", CZE: "Czechia",
  DEU: "Germany", DNK: "Denmark", DOM: "Dominican Republic", ECU: "Ecuador", EGY: "Egypt", ESP: "Spain",
  EST: "Estonia", EZB: "ECB", FIN: "Finland", FRA: "France", GBR: "United Kingdom", GEO: "Georgia",
  GRC: "Greece", GTM: "Guatemala", HKG: "Hong Kong SAR", HND: "Honduras", HRV: "Croatia", HUN: "Hungary",
  IDN: "Indonesia", IND: "India", IRL: "Ireland", ISL: "Iceland", ITA: "Italy", JAM: "Jamaica",
  JOR: "Jordan", JPN: "Japan", KAZ: "Kazakhstan", KGZ: "Kyrgyz Republic", KHM: "Cambodia",
  KOR: "South Korea", KOS: "Kosovo", LKA: "Sri Lanka", LTU: "Lithuania", LUX: "Luxembourg", LVA: "Latvia",
  MAR: "Morocco", MDA: "Moldova", MEX: "Mexico", MKD: "North Macedonia", MLT: "Malta", MNG: "Mongolia",
  MUS: "Mauritius", MYS: "Malaysia", NIC: "Nicaragua", NLD: "Netherlands", NOR: "Norway",
  NZL: "New Zealand", PER: "Peru", PHL: "Philippines", POL: "Poland", PRT: "Portugal", PRY: "Paraguay",
  ROU: "Romania", RUS: "Russia", SAU: "Saudi Arabia", SGP: "Singapore", SLV: "El Salvador", SRB: "Serbia",
  SVK: "Slovakia", SVN: "Slovenia", SWE: "Sweden", THA: "Thailand", TUN: "Tunisia", TUR: "Turkey",
  UKR: "Ukraine", URY: "Uruguay", USA: "United States", WBG: "West Bank and Gaza", ZAF: "South Africa",
  AGO: "Angola", UZB: "Uzbekistan", GHA: "Ghana", G163: "Euro area",
};
const nameOf = (code) => NAMES[code] || code;

// IMF World Economic Outlook "advanced economies" (plus the ECB); everyone else is emerging/developing.
const ADVANCED = new Set(("AUS AUT BEL CAN CHE CYP CZE DEU DNK ESP EST EZB FIN FRA GBR GRC HKG HRV IRL ISL "
  + "ITA JPN KOR LTU LUX LVA MLT NLD NOR NZL PRT SGP SVK SVN SWE USA").split(" "));
const GROUPS = [
  { key: "emd", name: "Emerging and developing", cls: "" },
  { key: "adv", name: "Advanced economies", cls: "s2" },
];
const groupOf = (code) => (ADVANCED.has(code) ? "adv" : "emd");

// Holders of 20 t or more that are missing from IRFCL, for the coverage notes only (nothing here
// enters a total): [name, tonnes, month the figure refers to]. Typed in from Trading Economics'
// gold reserves table, read 2026-11-11; Lebanon's figure there is the oldest. Azerbaijan's is its
// state oil fund's (SOFAZ), not the central bank's. Venezuela and Iran aren't in that table either.
const NOT_REPORTING_READ = "2026-11-11";
const NOT_REPORTING = [
  ["Uzbekistan", 446, "2026-09"], ["Taiwan", 424, "2026-06"], ["Lebanon", 287, "2025-03"],
  ["Azerbaijan's oil fund", 178, "2026-09"], ["Iraq", 176, "2026-06"], ["Algeria", 174, "2026-06"],
  ["Libya", 147, "2026-03"], ["Qatar", 116, "2026-06"], ["Kuwait", 79, "2026-06"],
  ["the UAE", 74.5, "2026-06"], ["Pakistan", 65, "2026-09"], ["Ghana", 24, "2026-06"],
];
// "about 450 t": these come from another compilation and change, so they print rounded.
const about = (v) => {
  const step = v >= 1000 ? 100 : v >= 100 ? 10 : v >= 50 ? 5 : 1;
  return `about ${NF0.format(Math.round(v / step) * step)} t`;
};
const notReportingT = () => NOT_REPORTING.reduce((a, x) => a + x[1], 0);

// Fixed context markers for the history chart. Two more are found in the data (see buildModel).
// short names the line on the chart; text is the sentence in its tooltip.
const EVENTS = [
  { k: "2019-09", short: "Sales cap ends", text: "the cap on European central banks' gold sales (since 1999) expires." },
  { k: "2022-02", short: "Russia's reserves frozen", text: "sanctions freeze the Bank of Russia's reserves." },
];

/* ---------- Months and numbers ---------- */

const idx = (k) => { const [y, m] = k.split("-").map(Number); return y * 12 + m - 1; };
const yearOf = (i) => Math.floor(i / 12);
const asDate = (i) => new Date(Date.UTC(yearOf(i), i % 12, 1));
const SHORT = new Intl.DateTimeFormat("en", { month: "short", year: "numeric", timeZone: "UTC" });
const MONTH_ONLY = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
const MONTH_LONG = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" });
const mLabel = (i) => SHORT.format(asDate(i));
const mRange = (a, b) => (yearOf(a) === yearOf(b)
  ? `${MONTH_ONLY.format(asDate(a))} – ${mLabel(b)}` : `${mLabel(a)} – ${mLabel(b)}`);

const NF0 = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
const NF1 = new Intl.NumberFormat("en", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const MINUS = "−";
const mag = (v) => (Math.abs(v) >= 100 ? NF0 : NF1).format(Math.abs(v));
const isZero = (v) => /^0(\.0)?$/.test(mag(v));
// The unit keeps to its number (a no-break space), so a line never ends on "+95".
const tonnes = (v) => `${v < 0 && !isZero(v) ? MINUS : ""}${mag(v)}\u00a0t`;
const signed = (v) => `${isZero(v) ? "" : v > 0 ? "+" : MINUS}${mag(v)}\u00a0t`;
const pct = (v) => `${Math.round(v * 100) < 0 ? MINUS : ""}${Math.abs(Math.round(v * 100))}%`;
const pct1 = (v) => `${v < 0 ? MINUS : ""}${Math.abs(v * 100).toFixed(1)}%`;
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
const pts = (v) => `${v >= 0 ? "+" : MINUS}${Math.abs(v * 100).toFixed(1)} pts`;
const usd = (v) => `$${NF0.format(v)}`;
const usdMn = (mn) => (mn >= 1e6 ? `$${(mn / 1e6).toFixed(2)} tn` : mn >= 1e3 ? `$${NF0.format(mn / 1e3)} bn` : `$${NF0.format(mn)} M`);
const tickText = (v) => `${v < 0 ? MINUS : ""}${NF0.format(Math.abs(v))}`;
const tickSigned = (v) => `${v > 0 ? "+" : v < 0 ? MINUS : ""}${NF0.format(Math.abs(v))}`;
const pctTick = (v) => `${v < 0 ? MINUS : ""}${Math.abs(Math.round(v * 100))}%`;
const tnTick = (mn) => (mn === 0 ? "0" : `$${(mn / 1e6).toLocaleString("en", { maximumFractionDigits: 1 })} tn`);
const count = (v) => NF0.format(v);
const signedCount = (v) => `${v > 0 ? "+" : v < 0 ? MINUS : ""}${NF0.format(Math.abs(v))}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Days: daily and weekly series sit on the same month axis as everything else, as a fractional
// month index (15 Mar 2026 -> March 2026 + 14/31).
const DAY = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dayIdx = (t) => {
  const d = new Date(t), y = d.getUTCFullYear(), mo = d.getUTCMonth();
  return y * 12 + mo + (d.getUTCDate() - 1) / new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
};
// Up/down tone for text: gold/ice, and never color alone (always a sign or an arrow).
const tone = (v, eps = 0.05) => (v > eps ? "pos" : v < -eps ? "neg" : null);
const arrow = (v, eps = 0.05) => (v > eps ? "▲" : v < -eps ? "▼" : "●");

/* ---------- DOM helpers (text always goes in as text nodes, never as HTML) ---------- */

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}
const SVGNS = "http://www.w3.org/2000/svg";
function s(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, v);
  for (const k of kids.flat()) if (k !== null && k !== undefined) e.append(k);
  return e;
}
const $ = (id) => document.getElementById(id);
const sv = (v) => h("span", { class: tone(v) }, signed(v));
const delta = (v, text, eps = 0.05) => h("span", { class: tone(v, eps) }, `${arrow(v, eps)} ${text}`);
// replaceChildren() would turn a null into the text "null", so optional pieces are filtered out first.
const put = (id, ...kids) => $(id).replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));

// The view lives in the query string (?holder=POL&range=10&cmp=POL,CHN,IND&cmode=change), so a
// link reopens the same view. Defaults are left out; replaceState, so Back isn't flooded.
const params = new URLSearchParams(location.search);
function setParam(k, v) {
  if (v === null || v === undefined || v === "" || v === 0 || v === "0") params.delete(k); else params.set(k, v);
  const q = params.toString().replace(/%2C/gi, ","); // readable lists: cmp=POL,CHN
  history.replaceState(null, "", `${location.pathname}${q ? `?${q}` : ""}${location.hash}`);
}
// A segmented control: press the button matching `value`, call onPick(value) on clicks.
function wireSeg(id, value, onPick) {
  const box = $(id);
  const press = (v) => { for (const b of box.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === String(v))); };
  press(value);
  box.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    press(b.dataset.v);
    onPick(b.dataset.v);
  });
}

/* ---------- The gold model ---------- */

function buildModel(raw) {
  const holders = Object.entries(raw.countries).map(([code, rows]) => {
    const series = new Map(rows.map(([k, v]) => [idx(k), v]));
    const ms = [...series.keys()].sort((a, b) => a - b);
    return { code, name: nameOf(code), s: series, first: ms[0], last: ms.at(-1) };
  });
  const newest = Math.max(...holders.map((d) => d.last));
  const first = Math.min(...holders.map((d) => d.first));

  // Latest value at or before month i, looking back over at most BRIDGE_MONTHS gaps.
  const valueAt = (d, i) => {
    for (let j = i; j >= i - BRIDGE_MONTHS; j--) if (d.s.has(j)) return d.s.get(j);
    return undefined;
  };
  // Change attributed to month i: this month's value minus the previous available one.
  const change = (d, i) => {
    if (!d.s.has(i)) return undefined;
    for (let j = i - 1; j >= i - BRIDGE_MONTHS - 1; j--) if (d.s.has(j)) return d.s.get(i) - d.s.get(j);
    return undefined;
  };
  const sumOver = (d, a, b) => {
    let v = 0, any = false;
    for (let i = a; i <= b; i++) { const c = change(d, i); if (c !== undefined) { v += c; any = true; } }
    return any ? v : undefined;
  };

  for (const d of holders) {
    d.latest = d.s.get(d.last);
    d.stale = newest - d.last > STALE_MONTHS;
    d.activity = 0; // how much this holder moved over its own last 12 reported months
    for (let i = d.last - 11; i <= d.last; i++) d.activity += Math.abs(change(d, i) ?? 0);
  }
  const active = holders.filter((d) => !d.stale);
  const totalActivity = active.reduce((a, d) => a + d.activity, 0);

  const months = new Map();
  for (let i = first + 1; i <= newest; i++) {
    let net = 0, swing = 0;
    const contrib = [];
    const group = { adv: 0, emd: 0 };
    for (const d of holders) {
      const c = change(d, i);
      if (c === undefined) continue;
      net += c;
      if (d.code === SWING.code) swing = c;
      group[groupOf(d.code)] += c;
      if (Math.abs(c) >= 0.05) contrib.push({ d, c });
    }
    contrib.sort((a, b) => Math.abs(b.c) - Math.abs(a.c));
    const covered = active.reduce((a, d) => a + (d.s.has(i) ? d.activity : 0), 0);
    months.set(i, { i, net, swing, group, contrib, coverage: totalActivity ? covered / totalActivity : 1 });
  }
  let complete = newest;
  while (complete > first + 12 && months.get(complete).coverage < COVERAGE_MIN) complete--;

  const sumNet = (a, b) => { let t = 0; for (let i = a; i <= b; i++) t += months.get(i)?.net ?? 0; return t; };
  // The same months without SWING's changes: same window, same completeness rule, one holder fewer.
  const sumSwing = (a, b) => { let t = 0; for (let i = a; i <= b; i++) t += months.get(i)?.swing ?? 0; return t; };
  const rolling12 = [];
  const groupRolling = { adv: [], emd: [] };
  for (let i = first + 12; i <= complete; i++) {
    const v = sumNet(i - 11, i);
    rolling12.push({ i, v, x: v - sumSwing(i - 11, i) });
    for (const g of GROUPS) {
      let t = 0;
      for (let j = i - 11; j <= i; j++) t += months.get(j).group[g.key];
      groupRolling[g.key].push({ i, v: t });
    }
  }

  const win = { from: complete - 11, to: complete };
  const byCountry = holders.map((d) => { const v = sumOver(d, win.from, win.to); return v === undefined ? null : { d, v }; })
    .filter(Boolean);
  // Every 12-month figure on the page uses this one window, the 12 months to the last complete
  // month. Filings after it are kept apart (d.after), so a holder that reports early doesn't get
  // a different window from everyone else: Poland can't read +133 t in one table and +158 t in the next.
  for (const d of holders) {
    d.w12 = sumOver(d, win.from, win.to);
    d.p12 = sumOver(d, win.from - 12, win.to - 12);
    d.after = d.last > win.to ? sumOver(d, win.to + 1, d.last) : undefined;
  }

  const years = [];
  for (let y = yearOf(first + 1); y <= yearOf(complete); y++) {
    const a = Math.max(y * 12, first + 1), b = Math.min(y * 12 + 11, complete);
    if (a > b) continue;
    const per = holders.map((d) => ({ d, v: sumOver(d, a, b) }))
      .filter((x) => x.v !== undefined && Math.abs(x.v) >= 0.05).sort((p, q) => q.v - p.v);
    years.push({ i: y, a, b, v: sumNet(a, b), partial: b - a < 11, per });
  }

  // Momentum, each holder measured at its own latest month.
  const count = (d, a, b) => {
    let buys = 0, sells = 0;
    for (let i = a; i <= b; i++) {
      const c = change(d, i);
      if (c === undefined) continue;
      if (c >= BUY_T) buys++; else if (c <= -BUY_T) sells++;
    }
    return { buys, sells };
  };
  for (const d of holders) {
    let streak = 0;
    for (let i = d.last; i >= d.first; i--) { const c = change(d, i); if (c !== undefined && c >= BUY_T) streak++; else break; }
    d.streak = streak;
    ({ buys: d.buys12, sells: d.sells12 } = count(d, d.last - 11, d.last));
    d.lastBuy = undefined;
    for (let i = d.last; i >= d.first; i--) { const c = change(d, i); if (c !== undefined && c >= BUY_T) { d.lastBuy = i; break; } }
    const recent = count(d, d.last - 5, d.last), before = count(d, d.last - 17, d.last - 6);
    d.started = !d.stale && recent.buys > 0 && before.buys === 0 && d.first <= d.last - 17;
    d.stopped = !d.stale && recent.buys === 0 && before.buys >= 3;
    d.maxBuy = null; d.maxSell = null;
    for (const i of d.s.keys()) {
      const c = change(d, i);
      if (c === undefined) continue;
      if (!d.maxBuy || c > d.maxBuy.c) d.maxBuy = { i, c };
      if (!d.maxSell || c < d.maxSell.c) d.maxSell = { i, c };
    }
    d.peak = [...d.s.entries()].reduce((a, [i, v]) => (v >= a.v ? { i, v } : a), { i: d.first, v: -1 });
  }

  // World reported total, carrying each holder's last value forward.
  const worldTotal = new Map();
  const lastSeen = new Map();
  for (let i = first; i <= newest; i++) {
    let t = 0;
    for (const d of holders) {
      if (d.s.has(i)) lastSeen.set(d.code, d.s.get(i));
      t += lastSeen.get(d.code) ?? 0;
    }
    worldTotal.set(i, t);
  }

  // Data-found markers: when net buying took hold, and China's return to reported buying.
  const turnIdx = rolling12.findIndex((p, k) => p.v > 0 && rolling12.slice(k, k + 24).every((q) => q.v > 0));
  const marks = EVENTS.map((e) => ({ i: idx(e.k), short: e.short, text: `${mLabel(idx(e.k))}: ${e.text}` }));
  if (turnIdx >= 0) {
    const t = rolling12[turnIdx].i;
    marks.push({ i: t, short: "Buying takes hold", text: `${mLabel(t)}: the 12-month total turns positive for good.`, turn: true });
  }
  const chn = holders.find((d) => d.code === "CHN");
  if (chn) {
    const buys = [...chn.s.keys()].sort((a, b) => a - b).filter((i) => (change(chn, i) ?? 0) >= BUY_T);
    for (let k = buys.length - 1; k > 0; k--) {
      const gap = buys[k] - buys[k - 1];
      if (gap > 24) { marks.push({ i: buys[k], short: "China files again", text: `${mLabel(buys[k])}: China reports its first purchase in ${gap} months.` }); break; }
    }
  }
  marks.sort((a, b) => a.i - b.i);

  // Breadth and concentration at each complete month: how many holders added (or cut) at least
  // BREADTH_T over the 12 months to it, and how much of the gross buying the top two did.
  const breadth = [];
  for (let i = first + 12; i <= complete; i++) {
    let buyers = 0, sellers = 0, gross = 0;
    const pos = [];
    for (const d of holders) {
      const v = sumOver(d, i - 11, i);
      if (v === undefined) continue;
      if (v >= BREADTH_T) buyers++; else if (v <= -BREADTH_T) sellers++;
      if (v > 0) { gross += v; pos.push({ d, v }); }
    }
    pos.sort((a, b) => b.v - a.v);
    const top = pos.slice(0, 2);
    breadth.push({ i, buyers, sellers, gross, top, share: gross ? top.reduce((a, x) => a + x.v, 0) / gross : 0 });
  }

  return { raw, holders, newest, first, complete, months, rolling12, groupRolling, win, byCountry, years,
    worldTotal, marks, breadth, turn: turnIdx >= 0 ? rolling12[turnIdx].i : null, sumNet, sumSwing, valueAt, change,
    active: active.length };
}

/* ---------- The reserves model (US dollars) ---------- */

function buildReserves(rr, m) {
  if (!rr || !rr.price || !rr.countries) return null;
  const price = new Map(rr.price.map(([k, p, n]) => [idx(k), { p, n }]));
  const byCode = new Map(m.holders.map((d) => [d.code, d]));
  const list = [];
  for (const [code, rows] of Object.entries(rr.countries)) {
    const d = byCode.get(code);
    const s = new Map();
    for (const [k, g, t] of rows) {
      const i = idx(k), pr = price.get(i);
      if (t === null || !pr) continue;
      const tn = d ? d.s.get(i) : 0;
      if (tn === undefined) continue; // a gold holder with no volume this month
      if (tn > 0 && g === null) continue; // can't take out a gold value that isn't there
      const goldMkt = (tn * OZ_PER_TONNE * pr.p) / 1e6; // US$ millions at the month's implied price
      const totalAdj = t - (g || 0) + goldMkt;
      if (totalAdj <= 0 || goldMkt > totalAdj) continue;
      s.set(i, { goldMkt, totalAdj, share: goldMkt / totalAdj, rep: g, tn, price: pr.p });
    }
    if (s.size) {
      const ks = [...s.keys()];
      list.push({ code, name: nameOf(code), s, first: Math.min(...ks), last: Math.max(...ks) });
    }
  }
  if (!list.length) return null;
  const newest = Math.max(...list.map((x) => x.last));
  const active = list.filter((x) => newest - x.last <= STALE_MONTHS);
  const weight = new Map(active.map((x) => [x.code, x.s.get(x.last).totalAdj]));
  const totalW = [...weight.values()].reduce((a, b) => a + b, 0);
  const firstI = Math.min(...list.map((x) => x.first));
  const world = [];
  for (let i = firstI; i <= newest; i++) {
    let g = 0, t = 0, w = 0;
    const pr = price.get(i)?.p;
    for (const x of list) {
      let e = x.s.get(i);
      if (e) {
        w += weight.get(x.code) || 0; // coverage counts real reports only
      } else if (pr) {
        // A holder missing this month keeps its last non-gold reserves and gold tonnage for up to
        // BRIDGE_MONTHS, with the gold at this month's price; otherwise one gap (Oct 2025: a
        // gold-heavy holder missing) shows as a fake 4-point dip.
        let prev;
        for (let j = i - 1; j >= i - BRIDGE_MONTHS && !prev; j--) prev = x.s.get(j);
        if (!prev) continue;
        const goldMkt = (prev.tn * OZ_PER_TONNE * pr) / 1e6;
        e = { goldMkt, totalAdj: prev.totalAdj - prev.goldMkt + goldMkt };
      } else continue;
      g += e.goldMkt; t += e.totalAdj;
    }
    if (t > 0) world.push({ i, v: g / t, gold: g, total: t, coverage: totalW ? w / totalW : 0, price: pr });
  }
  // The world line starts once today's reporters cover 90% of reserves (China joins in 2015),
  // and ends at the latest month that is 90% reported.
  const start = world.findIndex((p) => p.coverage >= COVERAGE_MIN);
  let end = world.length - 1;
  while (end > start && world[end].coverage < COVERAGE_MIN) end--;
  const worldSeries = start < 0 ? [] : world.slice(start, end + 1);
  const complete = worldSeries.length ? worldSeries.at(-1).i : newest;

  for (const x of list) {
    const e = x.s.get(x.last);
    x.latest = e;
    x.revalued = e.tn >= 1 && e.rep !== null && Math.abs((e.rep * 1e6) / (e.tn * OZ_PER_TONNE) / e.price - 1) > 0.1;
  }
  return { list, byCode: new Map(list.map((x) => [x.code, x])), worldSeries, complete,
    price: rr.price.map(([k, p, n]) => ({ i: idx(k), v: p, n })) };
}

/* ---------- Chart plumbing ---------- */

function niceTicks(lo, hi, count) {
  if (lo === hi) { lo -= 1; hi += 1; }
  const raw = (hi - lo) / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = a; v <= b + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return { lo: a, hi: b, ticks };
}

// Renders on mount and again whenever the container's width changes. Redrawing into the same
// container (another holder, another range) retires the previous chart's observer first, or the
// old chart would keep redrawing itself on every resize.
function mountChart(container, draw) {
  container.chartObserver?.disconnect();
  container.replaceChildren();
  const tip = h("div", { class: "tt", hidden: true, "aria-hidden": "true" });
  container.append(tip);
  let lastW = 0;
  const render = () => {
    const w = Math.round(container.clientWidth);
    if (!w || w === lastW) return;
    lastW = w;
    container.querySelector("svg")?.remove();
    tip.hidden = true;
    container.prepend(draw(w, tip));
  };
  container.chartObserver = new ResizeObserver(() => requestAnimationFrame(render));
  container.chartObserver.observe(container);
  render();
}

function fillTip(tip, title, rows) {
  tip.replaceChildren(
    h("div", { class: "tt-title" }, title),
    ...rows.map((r) => (r === "sep" ? h("div", { class: "tt-sep" })
      : h("div", { class: `tt-row${r.note ? " tt-note" : ""}` }, // note: a sentence that may wrap
        r.key ? h("span", { class: `tt-key ${r.key}` }) : null,
        h("strong", {}, r.value),
        r.label ? h("span", { class: "tt-label" }, r.label) : null))),
  );
}

function placeTip(tip, container, x, y) {
  tip.hidden = false;
  const cw = container.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = x + 14;
  if (left + tw > cw) left = x - 14 - tw;
  if (left < 0) left = Math.max(0, Math.min(cw - tw, x - tw / 2));
  let top = y - th - 10;
  if (top < 0) top = y + 14;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

// Pointer and keyboard both move one "current item"; the pointer only has to be nearest.
function hoverLayer(svg, { positions, axis = "x", show, hide }) {
  svg.setAttribute("tabindex", "0");
  let cur = -1;
  const nearest = (p) => {
    let best = 0;
    for (let k = 1; k < positions.length; k++) if (Math.abs(positions[k] - p) < Math.abs(positions[best] - p)) best = k;
    return best;
  };
  const go = (k) => { cur = Math.max(0, Math.min(positions.length - 1, k)); show(cur); };
  svg.addEventListener("pointermove", (ev) => {
    const r = svg.getBoundingClientRect();
    go(nearest(axis === "x" ? ev.clientX - r.left : ev.clientY - r.top));
  });
  svg.addEventListener("pointerleave", () => { if (document.activeElement === svg) show(cur); else hide(); });
  svg.addEventListener("focus", () => go(cur < 0 ? (axis === "x" ? positions.length - 1 : 0) : cur));
  svg.addEventListener("blur", hide);
  svg.addEventListener("keydown", (ev) => {
    const back = axis === "x" ? ["ArrowLeft", "ArrowUp"] : ["ArrowUp", "ArrowLeft"];
    const fwd = axis === "x" ? ["ArrowRight", "ArrowDown"] : ["ArrowDown", "ArrowRight"];
    if (back.includes(ev.key)) go(cur - 1);
    else if (fwd.includes(ev.key)) go(cur + 1);
    else if (ev.key === "Home") go(0);
    else if (ev.key === "End") go(positions.length - 1);
    else if (ev.key === "Escape") { hide(); return; }
    else return;
    ev.preventDefault();
  });
}

function yGrid(svg, yt, Y, left, right, fmt = tickText) {
  for (const v of yt.ticks) {
    svg.append(
      s("line", { x1: left, x2: right, y1: Y(v), y2: Y(v), class: v === 0 ? "baseline" : "gridline" }),
      s("text", { x: left - 8, y: Y(v), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, fmt(v)),
    );
  }
}

function yearAxis(svg, x0, x1, X, y, centerOffset = 0) {
  if (x1 - x0 < 30) {
    // A year or two of daily data: label months (every 1, 3 or 6), with the year on January.
    const perMonth = Math.abs(X(1) - X(0));
    const every = [1, 3, 6, 12].find((n) => perMonth * n >= 44) || 12;
    for (let i = Math.ceil(x0); i <= x1; i++) {
      if (i % every) continue;
      svg.append(s("text", { x: X(i) + centerOffset, y: y + 18, class: "tick", "text-anchor": "middle" },
        i % 12 === 0 ? String(yearOf(i)) : MONTH_ONLY.format(asDate(i))));
    }
    return;
  }
  const years = [];
  for (let yr = yearOf(x0); yr <= yearOf(x1); yr++) if (yr * 12 >= x0 && yr * 12 <= x1) years.push(yr);
  if (!years.length) return;
  const perYear = Math.abs(X(12) - X(0));
  const every = [1, 2, 5, 10, 20, 50].find((n) => perYear * n >= 44) || 50; // 1900 onward on a phone: every 50
  let end = -Infinity;
  for (const yr of years) {
    if (yr % every) continue;
    const x = Math.min(X(yr * 12) + centerOffset, Number(svg.getAttribute("width")) - 18); // the last one stays inside
    if (x - end < 38) continue; // unless that would put it on top of its neighbour
    end = x;
    svg.append(s("text", { x, y: y + 18, class: "tick", "text-anchor": "middle" }, String(yr)));
  }
}

// Rounded 4px data end, square at the baseline.
function vbarPath(x, y0, y1, w, r = 4) {
  const ht = Math.abs(y1 - y0);
  if (ht < 0.5) return "";
  r = Math.min(r, w / 2, ht);
  const e = y1 < y0 ? r : -r;
  return `M${x},${y0}V${y1 + e}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + e}V${y0}Z`;
}
function hbarPath(x0, x1, y, ht, r = 4) {
  const w = Math.abs(x1 - x0);
  if (w < 0.5) return "";
  r = Math.min(r, ht / 2, w);
  const e = x1 > x0 ? -r : r;
  return `M${x0},${y}H${x1 + e}Q${x1},${y} ${x1},${y + r}V${y + ht - r}Q${x1},${y + ht} ${x1 + e},${y + ht}H${x0}Z`;
}

/* ---------- Chart types ---------- */

// height: a number, or a function of the chart's width (tall on a desktop, shorter on a phone).
const chartH = (height, W) => (typeof height === "function" ? height(W) : height);

function lineChart(container, opts) {
  const { points, label, height = 280, endLabel, tipRows, tipTitle = (p) => mLabel(p.i), fmtTick = tickText,
    cls = "", yMax, zero = true } = opts;
  mountChart(container, (W, tip) => {
    const narrow = W < 520;
    const H = chartH(height, W);
    const M = { t: 14, r: endLabel ? (narrow ? 60 : 72) : 16, b: 30, l: 52 };
    const pw = W - M.l - M.r, ph = H - M.t - M.b;
    const x0 = points[0].i, x1 = points.at(-1).i;
    const X = (i) => M.l + (x1 === x0 ? pw / 2 : ((i - x0) / (x1 - x0)) * pw);
    // zero: false lets a level series (a fund's tonnes) fill the height. Fine for a line, which is
    // read by its shape; bars always start at zero.
    const vs = points.map((p) => p.v);
    const nt = ph < 100 ? 2 : narrow ? 4 : 5;
    const yt = zero ? niceTicks(Math.min(0, ...vs), Math.max(0, ...vs, yMax ?? -Infinity), nt)
      : niceTicks(Math.min(...vs), Math.max(...vs), nt);
    const Y = (v) => M.t + ph - ((v - yt.lo) / (yt.hi - yt.lo)) * ph;
    const floor = Math.min(Math.max(0, yt.lo), yt.hi); // where the area under the line closes
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
    yGrid(svg, yt, Y, M.l, M.l + pw, fmtTick);
    yearAxis(svg, x0, x1, (i) => X(i), M.t + ph);
    const d = points.map((p, k) => `${k ? "L" : "M"}${X(p.i).toFixed(1)},${Y(p.v).toFixed(1)}`).join("");
    const last = points.at(-1);
    svg.append(s("path", { d: `${d}L${X(x1).toFixed(1)},${Y(floor)}L${X(x0).toFixed(1)},${Y(floor)}Z`, class: `area ${cls}` }),
      s("path", { d, class: `line ${cls}` }), s("circle", { cx: X(last.i), cy: Y(last.v), r: 4, class: `dot ${cls}` }));
    if (endLabel) {
      svg.append(s("text", { x: X(last.i) + 9, y: Y(last.v), class: "end-label", "dominant-baseline": "middle" }, endLabel(last)));
    }
    const cross = s("line", { y1: M.t, y2: M.t + ph, class: "cross", visibility: "hidden" });
    const hot = s("circle", { r: 4, class: `dot ${cls}`, visibility: "hidden" });
    svg.append(cross, hot);
    hoverLayer(svg, {
      positions: points.map((p) => X(p.i)),
      show(k) {
        const p = points[k], x = X(p.i), y = Y(p.v);
        cross.setAttribute("x1", x); cross.setAttribute("x2", x);
        hot.setAttribute("cx", x); hot.setAttribute("cy", y);
        cross.setAttribute("visibility", "visible"); hot.setAttribute("visibility", "visible");
        fillTip(tip, tipTitle(p), tipRows(p));
        placeTip(tip, container, x, y);
      },
      hide() { cross.setAttribute("visibility", "hidden"); hot.setAttribute("visibility", "hidden"); tip.hidden = true; },
    });
    return svg;
  });
}

// Two or three series on one axis, one shared crosshair; the tooltip lists every series. Every
// series has a point for every x (same i, same order); v === null is a gap (not reported).
const has = (v) => v !== null && v !== undefined;
function multiLineChart(container, { series, label, height = 280, fmt = signed, fmtTick = tickText, tipExtra,
  tipTitle = (p) => mLabel(p.i) }) {
  mountChart(container, (W, tip) => {
    const narrow = W < 520;
    const H = chartH(height, W);
    // Room on the right for the longest end label ("$12.33 tn").
    const longest = Math.max(...series.map((sr) => { const p = sr.points.findLast((q) => has(q.v)); return p ? fmt(p.v).length : 0; }));
    const M = { t: 14, r: Math.max(narrow ? 60 : 72, longest * 7.6 + 12), b: 30, l: 52 };
    const pw = W - M.l - M.r, ph = H - M.t - M.b;
    const base = series[0].points;
    const x0 = base[0].i, x1 = base.at(-1).i;
    const X = (i) => M.l + ((i - x0) / ((x1 - x0) || 1)) * pw;
    const vs = series.flatMap((sr) => sr.points.map((p) => p.v)).filter(has);
    const yt = niceTicks(Math.min(0, ...vs), Math.max(0, ...vs), narrow ? 4 : 5);
    const Y = (v) => M.t + ph - ((v - yt.lo) / (yt.hi - yt.lo)) * ph;
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
    yGrid(svg, yt, Y, M.l, M.l + pw, fmtTick);
    yearAxis(svg, x0, x1, (i) => X(i), M.t + ph);
    const ends = [];
    for (const sr of series) {
      let d = "", pen = false;
      for (const p of sr.points) {
        if (!has(p.v)) { pen = false; continue; }
        d += `${pen ? "L" : "M"}${X(p.i).toFixed(1)},${Y(p.v).toFixed(1)}`;
        pen = true;
      }
      svg.append(s("path", { d, class: `line ${sr.cls}` }));
      const last = sr.points.findLast((p) => has(p.v));
      if (!last) continue;
      svg.append(s("circle", { cx: X(last.i), cy: Y(last.v), r: 4, class: `dot ${sr.cls}` }));
      ends.push({ y: Y(last.v), text: fmt(last.v), x: X(last.i) });
    }
    // Direct end labels only when they don't collide; the legend and tooltip carry identity anyway.
    const clash = ends.some((a, k) => ends.some((b, j) => j > k && Math.abs(a.y - b.y) < 14 && Math.abs(a.x - b.x) < 70));
    if (!clash) for (const e of ends) svg.append(s("text", { x: e.x + 9, y: e.y, class: "end-label", "dominant-baseline": "middle" }, e.text));
    const cross = s("line", { y1: M.t, y2: M.t + ph, class: "cross", visibility: "hidden" });
    const hots = series.map((sr) => s("circle", { r: 4, class: `dot ${sr.cls}`, visibility: "hidden" }));
    svg.append(cross, ...hots);
    hoverLayer(svg, {
      positions: base.map((p) => X(p.i)),
      show(k) {
        const x = X(base[k].i);
        cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
        const ys = [];
        series.forEach((sr, j) => {
          const p = sr.points[k];
          if (!has(p.v)) { hots[j].setAttribute("visibility", "hidden"); return; }
          ys.push(Y(p.v));
          hots[j].setAttribute("cx", x); hots[j].setAttribute("cy", Y(p.v)); hots[j].setAttribute("visibility", "visible");
        });
        fillTip(tip, tipTitle(base[k]), [
          ...series.map((sr) => ({ value: has(sr.points[k].v) ? fmt(sr.points[k].v) : "–", label: sr.name, key: sr.cls || "line" })),
          ...(tipExtra ? tipExtra(k) : []),
        ]);
        placeTip(tip, container, x, ys.length ? Math.min(...ys) : M.t);
      },
      hide() {
        cross.setAttribute("visibility", "hidden"); hots.forEach((c) => c.setAttribute("visibility", "hidden"));
        tip.hidden = true;
      },
    });
    return svg;
  });
}

// rule: { t }, a dashed reference line (the level being tested). maxBar: how wide a bar may get.
function columnChart(container, { bars, label, height = 240, tipRows, tipTitle = (b) => mLabel(b.i), axis = "months", fmtTick = tickText, rule = null, maxBar = 24 }) {
  mountChart(container, (W, tip) => {
    const H = chartH(height, W);
    const M = { t: 14, r: 8, b: 30, l: 52 };
    const pw = W - M.l - M.r, ph = H - M.t - M.b;
    const band = pw / bars.length;
    const bw = Math.max(2, Math.min(maxBar, band * 0.8, band - 2)); // at least a 2px surface gap between bars
    const vs = [...bars.map((b) => b.v), ...(rule ? [rule.t] : [])];
    const yt = niceTicks(Math.min(0, ...vs), Math.max(0, ...vs), 4);
    const Y = (v) => M.t + ph - ((v - yt.lo) / (yt.hi - yt.lo)) * ph;
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
    yGrid(svg, yt, Y, M.l, M.l + pw, fmtTick);
    const bx = (k) => M.l + band * k;
    if (axis === "years") {
      const every = [1, 2, 5, 10].find((n) => band * n >= 40) || 10;
      bars.forEach((b, k) => {
        if (b.i % every === 0 || k === bars.length - 1 && bars.length < 4) {
          svg.append(s("text", { x: bx(k) + band / 2, y: M.t + ph + 18, class: "tick", "text-anchor": "middle" }, String(b.i)));
        }
      });
    } else if (axis === "labels") {
      const every = band >= 26 ? 1 : 2; // each bar carries its own label (calendar months)
      bars.forEach((b, k) => {
        if (k % every === 0) svg.append(s("text", { x: bx(k) + band / 2, y: M.t + ph + 18, class: "tick", "text-anchor": "middle" }, b.label));
      });
    } else {
      const i0 = bars[0].i;
      yearAxis(svg, i0, bars.at(-1).i, (i) => bx(i - i0), M.t + ph, band / 2);
    }
    const marks = bars.map((b, k) => {
      const p = s("path", {
        d: vbarPath(bx(k) + (band - bw) / 2, Y(0), Y(b.v), bw),
        class: `bar ${b.v >= 0 ? "buy" : "sell"}${b.faded ? " faded" : ""}`,
      });
      svg.append(p);
      return p;
    });
    svg.append(s("line", { x1: M.l, x2: M.l + pw, y1: Y(0), y2: Y(0), class: "baseline" }));
    if (rule) svg.append(s("line", { x1: M.l, x2: M.l + pw, y1: Y(rule.t), y2: Y(rule.t), class: "rule" }));
    let on = null;
    hoverLayer(svg, {
      positions: bars.map((_, k) => bx(k) + band / 2),
      show(k) {
        on?.classList.remove("on");
        on = marks[k]; on.classList.add("on");
        const b = bars[k];
        fillTip(tip, tipTitle(b), tipRows(b));
        placeTip(tip, container, bx(k) + band / 2, Math.min(Y(b.v), Y(0)));
      },
      hide() { on?.classList.remove("on"); on = null; tip.hidden = true; },
    });
    return svg;
  });
}

function hbarChart(container, { rows, label, tipRows, splitAt, fmt = signed, neutral = false, rowH = 30 }) {
  mountChart(container, (W, tip) => {
    const narrow = W < 520;
    const bh = rowH >= 30 ? 16 : 14, gap = splitAt ? 12 : 0;
    const longest = Math.max(...rows.map((r) => r.name.length));
    const labelW = Math.min(narrow ? Math.max(120, W * 0.4) : 240, Math.max(narrow ? 90 : 120, longest * 6.8 + 16)), valW = 62;
    const vs = rows.map((r) => r.v);
    const lo = Math.min(0, ...vs), hi = Math.max(0, ...vs);
    const left = labelW + (lo < 0 ? valW : 6), right = W - (hi > 0 ? valW : 6);
    const X = (v) => left + ((v - lo) / (hi - lo || 1)) * (right - left);
    const rowY = (k) => 4 + k * rowH + (splitAt && k >= splitAt ? gap : 0);
    const height = rowY(rows.length) + 4;
    const svg = s("svg", { width: W, height, viewBox: `0 0 ${W} ${height}`, role: "img", "aria-label": label });
    const fits = (t) => t.length * 6.8 <= labelW - 12; // rough width of 13px system-ui text
    const marks = rows.map((r, k) => {
      const y = rowY(k);
      const words = r.name.split(" ");
      if (fits(r.name) || words.length < 2) {
        svg.append(s("text", { x: labelW - 10, y: y + rowH / 2, class: "row-label", "text-anchor": "end", "dominant-baseline": "middle" }, r.name));
      } else {
        // Too long for the label column: break at the space nearest the middle, two lines.
        let cut = 1;
        for (let j = 1; j < words.length; j++) {
          if (Math.abs(words.slice(0, j).join(" ").length - r.name.length / 2) < Math.abs(words.slice(0, cut).join(" ").length - r.name.length / 2)) cut = j;
        }
        svg.append(s("text", { x: labelW - 10, y: y + rowH / 2, class: "row-label small", "text-anchor": "end" },
          s("tspan", { x: labelW - 10, dy: "-0.25em" }, words.slice(0, cut).join(" ")),
          s("tspan", { x: labelW - 10, dy: "1.15em" }, words.slice(cut).join(" "))));
      }
      const pos = r.v >= 0;
      const p = s("path", { d: hbarPath(X(0), X(r.v), y + (rowH - bh) / 2, bh), class: `bar ${neutral ? "neutral" : pos ? "buy" : "sell"}` });
      svg.append(p, s("text", {
        x: X(r.v) + (pos ? 6 : -6), y: y + rowH / 2, class: "value-label",
        "text-anchor": pos ? "start" : "end", "dominant-baseline": "middle",
      }, fmt(r.v)));
      return p;
    });
    svg.append(s("line", { x1: X(0), x2: X(0), y1: 2, y2: height - 2, class: "baseline" }));
    let on = null;
    hoverLayer(svg, {
      axis: "y",
      positions: rows.map((_, k) => rowY(k) + rowH / 2),
      show(k) {
        on?.classList.remove("on");
        on = marks[k]; on.classList.add("on");
        fillTip(tip, rows[k].name, tipRows(rows[k]));
        placeTip(tip, container, Math.max(X(rows[k].v), X(0)), rowY(k));
      },
      hide() { on?.classList.remove("on"); on = null; tip.hidden = true; },
    });
    return svg;
  });
}

function sparkline(values, w = 96, ht = 24, cls = "") {
  let lo = Math.min(...values), hi = Math.max(...values);
  // Never stretch less than 5% of the level (or 10 t) over the full height: a 0.2 t revision
  // on 1,040 t must look flat, not like a cliff.
  const minSpan = Math.max(0.05 * Math.max(Math.abs(hi), Math.abs(lo)), 10);
  if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  const X = (k) => 2 + (k / Math.max(1, values.length - 1)) * (w - 6);
  const Y = (v) => (hi === lo ? ht / 2 : 3 + (1 - (v - lo) / (hi - lo)) * (ht - 6));
  const d = values.map((v, k) => `${k ? "L" : "M"}${X(k).toFixed(1)},${Y(v).toFixed(1)}`).join("");
  return s("svg", { class: `spark ${cls}`, width: w, height: ht, viewBox: `0 0 ${w} ${ht}`, "aria-hidden": "true" },
    s("path", { d, class: "spark-line" }),
    s("circle", { cx: X(values.length - 1), cy: Y(values.at(-1)), r: 3, class: "spark-dot" }));
}

let tableSeq = 0;
function table(caption, head, rows, { scroll = false } = {}) {
  const id = `tbl-${++tableSeq}`;
  return h("div", { class: `table-wrap${scroll ? " scroll" : ""}`, tabindex: "0", role: "region", "aria-labelledby": id },
    h("table", {},
      h("caption", { id }, caption),
      h("thead", {}, h("tr", {}, head.map((c, k) => h("th", { scope: "col", class: k === 0 ? "l" : null }, c)))),
      h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c, k) => (k === 0
        ? h("th", { scope: "row", class: "l" }, c) : h("td", {}, c))))))));
}
const tableDetails = (summary, tbl) => h("details", { class: "data-table" }, h("summary", {}, summary), tbl, csvButton(tbl));

// A table as CSV. Numbers come out bare ("+1,234.5 t" -> 1234.5, "−3" -> -3) with the unit moved
// into the header, so the file opens as numbers in a spreadsheet; everything else stays text.
const NUM_CELL = /^([+−-]?)(\$?)([\d,]+(?:\.\d+)?)\s*(t|%|\/oz)?$/;
function tableCSV(tbl) {
  const rows = [...tbl.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent.replace(/\s+/g, " ").trim()));
  const [head, ...body] = rows;
  const units = head.map((_, j) => {
    const us = new Set();
    for (const r of body) { const mt = NUM_CELL.exec(r[j] || ""); if (mt) us.add(mt[2] ? "US$" : mt[4] || ""); }
    return us.size === 1 ? [...us][0] : null;
  });
  const keep = head.map((_, j) => body.some((r) => r[j])); // drop columns with no text (sparklines)
  const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const out = [head.map((t, j) => (units[j] ? `${t} (${units[j]})` : t))];
  for (const r of body) {
    out.push(r.map((v, j) => {
      const mt = units[j] !== null ? NUM_CELL.exec(v) : null;
      return mt ? `${mt[1] === "+" || !mt[1] ? "" : "-"}${mt[3].replace(/,/g, "")}` : v;
    }));
  }
  return out.map((r) => r.filter((_, j) => keep[j]).map(cell).join(",")).join("\r\n");
}
const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70);
function downloadCSV(tbl) {
  const name = `gold-${slug(tbl.caption?.textContent || "table")}.csv`;
  const url = URL.createObjectURL(new Blob(["﻿", tableCSV(tbl)], { type: "text/csv;charset=utf-8" }));
  const a = h("a", { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function csvButton(wrap) {
  return h("button", { type: "button", class: "csv-btn", onclick: () => downloadCSV(wrap.querySelector("table")) }, "Download CSV");
}

/* ---------- Sections ---------- */

// The next month to enter the totals and the fewest holders whose filings would get it there, in
// order of activity weight. Level's next-month block and the Quality tile share it.
function nextToComplete(m) {
  const active = m.holders.filter((d) => !d.stale);
  const totalA = active.reduce((a, d) => a + d.activity, 0);
  const next = m.complete < m.newest ? m.complete + 1 : null;
  const missing = next === null ? [] : active.filter((d) => !d.s.has(next)).sort((a, b) => b.activity - a.activity);
  const need = [];
  let cov = next === null ? 1 : m.months.get(next).coverage;
  for (const d of missing) { if (cov >= COVERAGE_MIN) break; cov += d.activity / totalA; need.push(d); }
  return { active, totalA, next, missing, need };
}

// Is the change on the 12 months before out of the ordinary? Measured against every year-on-year
// change of the 12-month total since net buying took hold (m.turn): bigger than three in four of
// them is unusual. key: "v" all holders, "x" without SWING. No pace: the last 3 months scaled to a
// year ("Speeding up" / "Slowing", until 2026-12-25) flipped every few months and said little about
// the next 12.
const UNUSUAL_Q = 0.75;
function yearChange(m, key) {
  const at = new Map(m.rolling12.map((p) => [p.i, p[key]]));
  const start = m.turn ?? m.rolling12[0].i;
  const past = m.rolling12.filter((p) => p.i - 12 >= start).map((p) => Math.abs(p[key] - at.get(p.i - 12))).sort((a, b) => a - b);
  const v = at.get(m.complete) - at.get(m.complete - 12);
  if (past.length < 24 || !Number.isFinite(v)) return null;
  const usual = past[Math.floor(UNUSUAL_Q * past.length)];
  const w = Math.abs(v) <= usual ? { icon: "●", text: "Ordinary change" }
    : v > 0 ? { icon: "▲", text: "Unusual rise" } : { icon: "▼", text: "Unusual fall" };
  return { v, usual, start, ...w };
}

function shareYearAgo(r) {
  const now = r.worldSeries.at(-1);
  const then = r.worldSeries.find((p) => p.i === now.i - 12);
  return { now, then };
}

function headline(m) {
  const c = m.complete;
  const r12 = m.sumNet(c - 11, c), prev12 = m.sumNet(c - 23, c - 12);
  const r3 = m.sumNet(c - 2, c);
  const buyers = m.byCountry.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  const sellers = m.byCountry.filter((x) => x.v < 0).sort((a, b) => a.v - b.v);
  const gross = buyers.reduce((a, x) => a + x.v, 0);
  const top2 = buyers.slice(0, 2);
  // x: the same figures without SWING (Turkey), whose swings can move the headline on their own.
  const x = { r12: r12 - m.sumSwing(c - 11, c), prev12: prev12 - m.sumSwing(c - 23, c - 12), r3: r3 - m.sumSwing(c - 2, c) };
  return { c, r12, prev12, r3, x, buyers, sellers, top2,
    share: gross ? top2.reduce((a, y) => a + y.v, 0) / gross : 0 };
}

// The daily IMF job runs at 06:23 UTC. A day counts as missed once its run is this many hours
// overdue with no row in data/fetch_log.csv (GitHub can start scheduled runs late).
const RUN_UTC_MIN = 6 * 60 + 23;
const RUN_GRACE_H = 3;
const STALE_CHECK_H = 30; // no check for this long: the tile turns red
const CHIP_DAYS = 7; // a failed or missing day keeps the chip red this long; Quality counts them all
const REVISIONS_MIN = 50; // figures tracked before the revisions tiles and chart are worth showing

// A failed run emails the owner; a run that never starts sends nothing, so the header chip shows it.
// The chip is about now: red while the last check failed or is overdue, and for CHIP_DAYS after a
// failed or missed day. Each run reads the whole IMF series, so the next one makes up for a gap, and
// a chip that stayed red for good would hide the next one. Quality keeps the full count.
function checksInfo(runs, now = Date.now()) {
  if (!runs?.length) return null;
  const passed = runs.filter((x) => x.result === "pass").length;
  const lastRun = runs.at(-1), lastT = Date.parse(lastRun.run_at_utc);
  const ran = new Set(runs.map((x) => x.run_at_utc.slice(0, 10)));
  const missed = [];
  for (let t = Date.parse(`${runs[0].run_at_utc.slice(0, 10)}T00:00:00Z`); t <= now; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (!ran.has(day) && t + (RUN_UTC_MIN + RUN_GRACE_H * 60) * 60000 <= now) missed.push(t);
  }
  const ageH = (now - lastT) / 3600000;
  const age = ageH < 1 ? "under an hour" : ageH < 48 ? `${Math.floor(ageH)} h` : `${Math.floor(ageH / 24)} days`;
  const since = now - CHIP_DAYS * DAY_MS;
  const newMissed = missed.filter((t) => t >= since).length;
  const newFailed = runs.filter((x) => x.result !== "pass" && Date.parse(x.run_at_utc) >= since).length;
  const ok = lastRun.result === "pass" && !newMissed && !newFailed && ageH <= STALE_CHECK_H;
  // The reason the chip is red, most urgent first, long and short: the colour never stands alone.
  const why = ok ? null : lastRun.result !== "pass" ? ["Last check failed", "Failed"]
    : ageH > STALE_CHECK_H ? [`No check for ${age}`, age]
    : newMissed ? [`${plural(newMissed, "day")} missed this week`, `${newMissed} d missed`]
    : [`${plural(newFailed, "check")} failed this week`, "Failed"];
  return { runs: runs.length, passed, lastT, result: lastRun.result, hhmm: lastRun.run_at_utc.slice(11, 16), missed, ageH, age, ok, why };
}

function renderHealth(c) {
  const el = $("health");
  if (!c) return;
  el.hidden = false;
  el.classList.toggle("bad", !c.ok);
  // On a phone the brand shares the row, so the words around the age go (.long in style.css).
  put("health-text", c.ok ? [h("span", { class: "long" }, "Checked "), c.age.replace("under an hour", "<1 h"), h("span", { class: "long" }, " ago")]
    : [h("span", { class: "long" }, c.why[0]), h("span", { class: "short" }, c.why[1])]);
  const label = `Daily IMF check: ${c.passed} of ${c.runs} passed; last run ${DAY.format(c.lastT)}, ${c.hhmm} UTC, ${c.result}; `
    + (c.missed.length ? `${plural(c.missed.length, "day")} with no run.` : "no day missed.");
  el.title = label;
  el.setAttribute("aria-label", label);
}

/* ---------- The view: what the reader has chosen ---------- */

// x: count without SWING (Turkey); line: the level the tester shows (starts at the owner's trigger);
// view: the 12-month total or calendar years; years: the range; sort and all: the racks.
const VIEW = { x: false, line: null, view: "total", years: 0, sort: "w", all: false };
const basisText = (x = VIEW.x) => (x ? `without ${SWING.name}` : "all holders");
// A month's net change, and the 12-month totals, on the basis in view.
const netOf = (mo) => (VIEW.x ? mo.net - mo.swing : mo.net);
const totals = (m) => { const k = headline(m); return VIEW.x ? { now: k.x.r12, was: k.x.prev12 } : { now: k.r12, was: k.prev12 }; };
const counted = (m) => (VIEW.x ? m.holders.filter((d) => d.code !== SWING.code) : m.holders);

const mFull = (i) => `${MONTH_LONG.format(asDate(i))} ${yearOf(i)}`;
const whole = (v) => { const r = Math.round(v); return `${r > 0 ? "+" : r < 0 ? MINUS : ""}${NF0.format(Math.abs(r))}\u00a0t`; };
const bare = (v) => `${NF0.format(Math.abs(Math.round(v)))}\u00a0t`;
const and = (a) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a.at(-1)}` : a[0] || "");
const WORDS = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const THE = new Set(["USA", "GBR", "NLD", "PHL", "DOM", "EZB", "KGZ"]);
const called = (d) => (THE.has(d.code) ? `the ${d.name}` : d.name);
const cap = (t) => t[0].toUpperCase() + t.slice(1);

/* ---------- Level: the answer, what it is made of, what comes next ---------- */

// One ingot, end on: a trapezoid of width w and height ht standing on (x, y).
const ingot = (x, y, w, ht) => {
  const k = w * 0.13, f = (v) => v.toFixed(1);
  return `M${f(x)} ${f(y)}l${f(k)} ${f(-ht)}h${f(w - 2 * k)}l${f(k)} ${f(ht)}z`;
};

// The two biggest buyers and what everyone else nets out to; the three add up to the total.
function layers(m) {
  const { now } = totals(m);
  const top = counted(m).filter((d) => (d.w12 ?? 0) > 0).sort((a, b) => b.w12 - a.w12).slice(0, 2);
  return { now, top, rest: now - top.reduce((a, d) => a + d.w12, 0) };
}

function renderLevel(m, wgc) {
  const { now, top, rest } = layers(m), rule = triggerRule();
  $("level-label").textContent = `Net buying reported by central banks, 12 months to ${mFull(m.complete)}`;
  put("level-num", whole(now).replace(/\st$/, ""), h("span", {}, "t"));

  // The verdict: how far the total is from the line, and what is left of it without the two
  // biggest buyers. Without a trigger in journal.json there is no line, so only the second part.
  const names = and(top.map(called));
  let text = "";
  if (rule) {
    const gap = Math.round(now - rule.t), left = Math.round(rest - rule.t);
    if (gap >= 0) {
      text = `${bare(gap)} clear of your line.`;
      if (top.length === 2) text += left < 0 ? ` Without ${names} it would be ${bare(left)} under.` : ` It clears it without ${names} too.`;
    } else {
      const { cur } = triggerRuns(m, { ...rule, ex: VIEW.x });
      text = `${bare(gap)} under your line${cur ? `, below it since ${mFull(cur.from)}` : ""}.`;
      if (cur && !cur.counts) text += ` That is month ${cur.n} of the ${rule.months} it takes to count.`;
    }
  } else if (top.length === 2) text = `Without ${names} it would be ${whole(rest)}.`;
  $("verdict").textContent = text || "Nobody added gold.";

  const sw = m.holders.find((d) => d.code === SWING.code)?.w12;
  const other = whole(VIEW.x ? headline(m).r12 : headline(m).x.r12);
  put("basis-note", has(sw)
    ? `${VIEW.x ? `With ${SWING.name}'s ${signed(sw)} it is ${other}.` : `${SWING.name}'s part is ${signed(sw)}; without it, ${other}.`} `
      + `${SWING.name}'s swings can move the total on their own${rule ? `; your journal reads the line ${rule.ex ? rule.basis : "against all holders"}` : ""}.`
    : `${SWING.name} isn't in these figures.`);
  drawStack($("chart-stack"), { now, top, rest }, rule?.t ?? null);
  renderNext(m);
  renderWider(m, wgc);
}

// The 12 months as a stack of ingots, one per tonne: the biggest buyer at the bottom, the second,
// then everyone else, with the owner's line across it. When everyone else sold on balance, the
// ingots they took back off the top are hollow; a total below zero is a stack of hollow ones.
function drawStack(el, { now, top, rest }, line) {
  const solid = now < 0 ? 0 : Math.round(now), gross = now < 0 ? Math.round(-now) : Math.round(now - Math.min(0, rest));
  const a = Math.round(top[0]?.w12 ?? 0), b = a + Math.round(top[1]?.w12 ?? 0);
  const high = Math.max(gross, line ?? 0, 20), across = Math.max(20, Math.ceil(Math.sqrt(high)));
  const said = now < 0 ? `${bare(now)} sold on balance` : [...top.map((d) => `${d.name} ${whole(d.w12)}`), `everyone else ${whole(rest)}`].join(", ");
  let drawn = false;
  mountChart(el, (W) => {
    const narrow = W < 520, SW = W * (narrow ? 0.6 : 0.69), px = SW / across, py = px * 0.71, rows = Math.ceil(high / across);
    const M = narrow ? 14 : 18, base = M + rows * py, H = base + 8, Y = (t) => base - (t / across) * py;
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": `A stack of ingots, one for each tonne: ${said}.${line !== null ? ` Your line is at ${signed(line)}.` : ""}` });
    const paths = { a1: "", a2: "", b1: "", b2: "", c: "", out: "" };
    for (let k = 0; k < gross; k++) {
      const row = Math.floor(k / across), alt = (k * 7 + row * 5) % 11 < 5;
      const key = k >= solid ? "out" : k < a ? (alt ? "a1" : "a2") : k < b ? (alt ? "b1" : "b2") : "c";
      paths[key] += ingot((k % across) * px + px * 0.04, base - row * py - 1, px * 0.92, py * 0.82);
    }
    const g = s("g", { class: drawn ? null : "rise" });
    drawn = true;
    for (const [key, d] of Object.entries(paths)) if (d) g.append(s("path", { d, class: `ingot ${key}` }));
    svg.append(g, s("path", { d: `M0 ${base + 1}H${SW + 4}`, class: "stack-floor" }));

    // Labels stand beside their layer; the line's label stays on the line and the rest keep clear of it.
    const gap = narrow ? 21 : 27, x = SW + (narrow ? 12 : 20);
    const labels = now < 0 ? [{ v: now, t: "sold, net", at: -now / 2 }]
      : [...top.map((d, k) => ({ v: d.w12, t: d.name, at: k ? (a + Math.min(b, solid)) / 2 : Math.min(a, solid) / 2 })),
        { v: rest, t: W < 660 ? "others, net" : "everyone else, net", at: rest >= 0 ? (b + solid) / 2 : (solid + gross) / 2 }];
    for (const l of labels) l.y = Y(l.at);
    if (line !== null && line >= 0) {
      const ly = Y(line);
      svg.append(s("path", { d: `M0 ${ly}H${SW + 6}`, class: "stack-halo" }), s("path", { d: `M0 ${ly}H${SW + 6}`, class: "stack-line" }));
      const under = labels.filter((l) => l.y > ly), fits = Math.floor((base - ly) / gap);
      const low = under.sort((p, q) => q.y - p.y).slice(0, fits), up = labels.filter((l) => !low.includes(l));
      let y = ly; for (const l of low.sort((p, q) => p.y - q.y)) y = l.y = Math.max(l.y, y + gap);
      y = ly; for (const l of up.sort((p, q) => q.y - p.y)) y = l.y = Math.min(l.y, y - gap);
      labels.push({ v: line, t: "your line", y: ly, strong: true });
    } else {
      let y = Infinity; for (const l of labels.sort((p, q) => q.y - p.y)) y = l.y = Math.min(l.y, y - gap);
    }
    for (const l of labels) {
      const big = l.strong && !narrow;
      svg.append(s("text", { x, y: l.y, "dominant-baseline": "middle" },
        s("tspan", { class: `lvl${l.strong ? " strong" : ""}`, "font-size": big ? 25 : narrow ? 16 : 19 }, whole(l.v)),
        s("tspan", { class: "lvl-cap", dx: narrow ? 6 : 9, "font-size": narrow ? 13 : 14 }, l.t)));
    }
    return svg;
  });
}

// The month being filed now: how much of it is in, what it stands at, the month it pushes out of
// the 12, and where the total would land if the holders it waits on filed what they filed last.
function renderNext(m) {
  const { next, need } = nextToComplete(m);
  if (next === null) { put("next", h("h2", {}, "Nothing pending"), h("p", { class: "small" }, `Every month to ${mFull(m.newest)} is complete.`)); return; }
  const mo = m.months.get(next), out = m.months.get(next - 12), { now } = totals(m), month = MONTH_LONG.format(asDate(next));
  const again = need.reduce((a, d) => a + (VIEW.x && d.code === SWING.code ? 0 : m.change(d, d.last) ?? 0), 0);
  const then = now - netOf(out) + netOf(mo) + again, move = then - now, big = mo.contrib[0];
  let what = `It replaces ${signed(netOf(out))} from last ${month}.`;
  if (need.length) {
    const who = need.length > 3 ? `the ${need.length} holders it waits on` : and(need.map((d) => called(d)));
    what += ` If ${who} ${need.length === 1 ? "files" : "file"} the same as last time (${signed(again)}) and nobody else moves, the 12-month total `
      + `${Math.abs(move) < 5 ? "holds at" : move < 0 ? "drops to" : "rises to"} about ${whole(then)}`
      + (big && !(VIEW.x && big.d.code === SWING.code) && Math.sign(big.c) === Math.sign(move) && Math.abs(move) >= 5 && Math.abs(big.c) >= Math.abs(move) / 2 ? `; ${called(big.d)} alone filed ${signed(big.c)}` : "") + ".";
  }
  // Leaving Turkey out must not hide a big Turkish month that is already filed.
  const sw = mo.contrib.find((y) => y.d.code === SWING.code)?.c;
  if (VIEW.x && has(sw) && Math.abs(sw) >= 10) {
    const all = headline(m).r12 - out.net + mo.net + again;
    what += ` ${SWING.name} filed ${signed(sw)}: counting it, the total would go from ${whole(headline(m).r12)} to about ${whole(all)}.`;
  }
  put("next",
    h("h2", {}, `${month} so far: ${signed(netOf(mo))}, ${basisText()}`),
    h("div", { class: "filed", role: "img", "aria-label": `${pct(mo.coverage)} filed; the month counts at ${pct(COVERAGE_MIN)}` },
      h("i", { style: `width:${(mo.coverage * 100).toFixed(1)}%` }), h("b", { style: `left:${COVERAGE_MIN * 100}%` })),
    h("div", { class: "ends", "aria-hidden": "true" }, h("span", {}, `${pct(mo.coverage)} filed`), h("span", {}, `counts at ${pct(COVERAGE_MIN)}`)),
    h("p", { class: "small" }, what));
}

// The WGC's estimate of all buying against the filings read here, quarter by quarter and year by year.
function wgcCompare(m, wgc) {
  const qs = Object.entries(wgc?.quarterly || {}).filter(([q, v]) => /^\d{4}-Q[1-4]$/.test(q) && Number.isFinite(v?.[0]))
    .map(([q, [v, from]]) => ({ q, i: qIdx(q), v, from })).sort((a, b) => a.i - b.i);
  const ys = Object.entries(wgc?.annual || {}).filter(([y, v]) => /^\d{4}$/.test(y) && Number.isFinite(v?.[0]))
    .map(([y, [v, from]]) => ({ y: Number(y), v, from })).sort((a, b) => a.y - b.y);
  for (const x of qs) x.rep = x.i <= m.complete && x.i - 2 > m.first ? m.sumNet(x.i - 2, x.i) : null;
  for (const x of ys) { const yr = m.years.find((z) => z.i === x.y && !z.partial); x.rep = yr ? yr.v : null; }
  const both = qs.filter((x) => x.rep !== null), last4 = both.slice(-4), prev4 = both.slice(-8, -4);
  const sum = (a) => ({ est: a.reduce((t, x) => t + x.v, 0), rep: a.reduce((t, x) => t + x.rep, 0) });
  const now = last4.length === 4 ? sum(last4) : null, was = prev4.length === 4 ? sum(prev4) : null;
  // Percentage changes only mean something from a positive base.
  const chg = now && was && was.est > 0 && was.rep > 0 ? { est: now.est / was.est - 1, rep: now.rep / was.rep - 1 } : null;
  const pairs = ys.filter((x) => x.rep !== null).map((x, k, a) => (k && a[k - 1].y === x.y - 1 ? (x.v > a[k - 1].v) === (x.rep > a[k - 1].rep) : null)).filter((x) => x !== null);
  return { qs, ys, both, last4, now, was, chg, agree: pairs.length >= 5 ? { n: pairs.filter(Boolean).length, of: pairs.length } : null };
}
// The share not in the filings only means something when reported buying lies between zero and the
// estimate. Turkey's sales made it −70 t in Q1 2026 (a "222%" share) and 2017's filings beat the
// estimate (a "0%" that was really −27%): those show a dash.
const unfiledShare = (est, rep) => (est > 0 && rep >= 0 && rep <= est ? 1 - rep / est : null);
const unfiledText = (est, rep) => { const u = unfiledShare(est, rep); return u === null ? "–" : pct(u); };

function renderWider(m, wgc) {
  const c = wgcCompare(m, wgc);
  if (!c.now) { put("wider"); return; }
  const flat = (v) => Math.abs(v) < 0.005, dir = (v) => (flat(v) ? "unchanged" : `${v > 0 ? "up" : "down"} ${pct(Math.abs(v))}`);
  const split = c.chg && !flat(c.chg.est) && !flat(c.chg.rep) && (c.chg.est > 0) !== (c.chg.rep > 0);
  const u = unfiledShare(c.now.est, c.now.rep), u0 = c.was && unfiledShare(c.was.est, c.was.rep);
  const row = (label, v, d) => h("tr", {}, h("th", { scope: "row" }, label), h("td", {}, whole(v)), c.chg ? h("td", {}, dir(d)) : null);
  let note = `Four quarters to ${mFull(c.last4.at(-1).i)}${c.chg ? " against the four before" : ""}, all holders.`;
  if (u !== null && has(u0)) {
    note += ` The filings now cover ${pct(1 - u)} of the estimate, ${Math.round(u * 100) === Math.round(u0 * 100) ? "as before" : `${u < u0 ? "up" : "down"} from ${pct(1 - u0)}`}`
      + (split ? (c.chg.rep > 0 ? ", so they can rise without more buying." : ", so they can fall without less buying.") : ".");
  } else if (u !== null) note += ` The filings cover ${pct(1 - u)} of the estimate.`;
  put("wider", h("div", { class: "wider" },
    h("h2", {}, !c.chg ? "Against the wider estimate" : split ? "The wider estimate points the other way" : flat(c.chg.est) || flat(c.chg.rep) ? "Against the wider estimate" : "The wider estimate moved the same way"),
    h("table", {}, h("caption", {}, note), h("tbody", {},
      row("Filed with the IMF", c.now.rep, c.chg?.rep), row("Estimated in all by the World Gold Council", c.now.est, c.chg?.est)))));
}

/* ---------- History: the 12-month total since 2000, and the line tester ---------- */

function renderHistory(m, r, dragging = false) {
  const all = m.rolling12.map((p) => ({ i: p.i, v: VIEW.x ? p.x : p.v, o: VIEW.x ? p.v : p.x }));
  const pts = VIEW.years ? all.filter((p) => p.i > all.at(-1).i - VIEW.years * 12) : all;
  const since = m.turn ?? all[0].i, after = all.filter((p) => p.i >= since), before = all.filter((p) => p.i < since);
  const clean = m.turn !== null && after.every((p) => p.v > 0) && before.filter((p) => p.v < 0).length > before.length / 2;
  $("history-h").textContent = clean ? `Sellers until ${yearOf(m.turn)}, buyers ever since` : "Net buying since 2000";
  const rule = VIEW.line === null ? null : { t: VIEW.line, ex: VIEW.x, months: triggerRule()?.months ?? 1 };
  const isYear = VIEW.view === "year", part = m.years.at(-1);
  $("history-sub").textContent = isYear
    ? `Net reported buying in each calendar year, in tonnes, ${basisText()}.${part.partial ? ` ${part.i} is ${mRange(part.a, part.b)}.` : ""}`
    : `Net reported buying over each 12 months, in tonnes, ${basisText()}. The average since ${yearOf(since)} is ${whole(mean(after.map((p) => p.v)))}.${rule ? " Pale bands are the months it sat below the line." : ""}`;
  if (isYear) drawYears(m, rule); else drawHistory(m, r, pts, since, rule);
  renderTester(m, r, rule);
  if (dragging) return; // the slider only moves the line: leave the table (and its open state) alone

  const yearly = all.filter((p) => p.i % 12 === 11 || p.i === all.at(-1).i).reverse();
  const net = (y) => (VIEW.x ? y.v - m.sumSwing(y.a, y.b) : y.v);
  put("table-history", tableDetails("Show as a table", isYear
    ? table(`Net reported change per year, ${basisText()}, with the biggest buyers and sellers`, ["Year", "Net change", "Biggest buyers", "Biggest sellers"],
      m.years.slice().reverse().map((y) => [yearTitle(y), sv(net(y)),
        y.per.filter((q) => q.v > 0).slice(0, 3).map((q) => `${q.d.name} ${signed(q.v)}`).join(", ") || "–",
        y.per.filter((q) => q.v < 0).slice(-3).reverse().map((q) => `${q.d.name} ${signed(q.v)}`).join(", ") || "–"]), { scroll: true })
    : table("12-month net reported buying, at each December and the latest month", ["Month", cap(basisText()), cap(basisText(!VIEW.x))],
      yearly.map((p) => [mLabel(p.i), sv(p.v), sv(p.o)]), { scroll: true })));
}

const historyH = (W) => (W >= 760 ? 330 : W >= 520 ? 290 : 220);

function drawHistory(m, r, pts, since, rule) {
  const price = new Map((r?.price || []).map((p) => [p.i, p]));
  const runs = rule ? triggerRuns(m, rule).runs.filter((x) => x.to >= since) : [];
  // A note sits on the month it was written in, or on the last complete one until that month is.
  const notes = journalEntries().filter((e) => e.i >= pts[0].i).map((e) => ({ ...e, p: pts.findLast((q) => q.i <= e.i) }));
  mountChart($("chart-history"), (W, tip) => {
    const x0 = pts[0].i, x1 = pts.at(-1).i, wide = W >= 640;
    const M = { l: 50, r: 10 }, pw = W - M.l - M.r;
    const X = (i) => M.l + ((i - x0) / (x1 - x0)) * pw;

    // Event names stand above the plot, each on its own line down to it. A name sits left of its
    // line when it fits, and one row higher than any line it would otherwise cross.
    const ev = wide ? m.marks.filter((k) => k.i >= x0 && k.i <= x1).map((k) => {
      const text = `${k.short}, ${mLabel(k.i)}`, w = text.length * 6.7 + 8, x = X(k.i), left = x - w >= 0;
      return { ...k, text, x, left, a: left ? x - w : x, b: left ? x : x + w, row: 0 };
    }) : [];
    for (let pass = 0; pass < 12; pass++) {
      for (const e of ev) for (const f of ev) {
        if (e === f || e.b <= f.a || e.a >= f.b) continue;
        if (f.x > e.a && f.x < e.b && e.row <= f.row) e.row = f.row + 1; else if (e.row === f.row) e.row++;
      }
    }
    const rows = Math.max(0, ...ev.map((e) => e.row + 1));
    const top = rows ? rows * 22 + 6 : 12, ph = historyH(W), bot = top + ph;
    const strip = pts.some((p) => price.has(p.i)) ? { y: bot + 52, h: 48 } : null;
    const H = strip ? strip.y + strip.h + 6 : bot + 28;
    const yt = niceTicks(Math.min(0, ...pts.map((p) => p.v)), Math.max(0, ...pts.map((p) => p.v), rule?.t ?? 0), wide ? 6 : 4);
    const Y = (v) => top + ((yt.hi - v) / (yt.hi - yt.lo)) * ph, zero = Y(0);
    const last = pts.at(-1);
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": `12-month net reported central bank gold buying, ${basisText()}, ${mLabel(x0)} to ${mLabel(x1)}. Latest ${signed(last.v)}.${rule ? ` The line is at ${signed(rule.t)}.` : ""}` });

    for (const x of runs) {
      const a = Math.max(M.l, X(Math.max(x.from, since) - 0.5)), b = Math.min(M.l + pw, X(x.to + 0.5));
      if (b > a) svg.append(s("rect", { x: a, y: top, width: Math.max(b - a, 2), height: zero - top, class: "below" }));
    }
    for (const v of yt.ticks) {
      svg.append(s("line", { x1: M.l, x2: M.l + pw, y1: Y(v), y2: Y(v), class: v === 0 ? "baseline" : "gridline" }));
      if (!rule || Math.abs(Y(v) - Y(rule.t)) >= 15) svg.append(s("text", { x: M.l - 9, y: Y(v), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, tickSigned(v)));
    }
    yearAxis(svg, x0, x1, X, bot + 2);

    // Above zero solid gold, below it ice: one area drawn twice, each kept to its side of zero.
    const line = pts.map((p, k) => `${k ? "L" : "M"}${X(p.i).toFixed(1)} ${Y(p.v).toFixed(1)}`).join("");
    const area = `${line}L${X(x1).toFixed(1)} ${zero}L${X(x0).toFixed(1)} ${zero}Z`;
    svg.append(s("defs", {}, s("clipPath", { id: "clip-in" }, s("rect", { x: 0, y: 0, width: W, height: zero })),
      s("clipPath", { id: "clip-out" }, s("rect", { x: 0, y: zero, width: W, height: Math.max(0, H - zero) }))),
      s("g", { "clip-path": "url(#clip-out)" }, s("path", { d: area, class: "area sold" }), s("path", { d: line, class: "line sell thin" })),
      s("path", { d: area, class: "area solid", "clip-path": "url(#clip-in)" }));
    for (const e of ev) {
      const ly = top - 6 - e.row * 22;
      svg.append(s("line", { x1: e.x, x2: e.x, y1: ly - 14, y2: bot, class: "event" }),
        s("text", { x: e.x + (e.left ? -7 : 7), y: ly - 3, class: "event-label", "text-anchor": e.left ? "end" : "start" }, e.text));
    }
    if (rule) {
      const ly = Y(rule.t), text = rule.t === triggerRule()?.t ? "Your line" : "The line you are testing", w = text.length * 7.4 + 8;
      svg.append(s("line", { x1: M.l, x2: M.l + pw, y1: ly, y2: ly, class: "rule" }),
        s("text", { x: M.l - 9, y: ly, class: "tick strong", "text-anchor": "end", "dominant-baseline": "middle" }, tickSigned(rule.t)));
      // Named on the line only where the gold stays clear of the words.
      if (pts.filter((p) => X(p.i) <= M.l + w).every((p) => Y(p.v) > ly || Y(p.v) < ly - 26)) svg.append(s("text", { x: M.l, y: ly - 8, class: "rule-label" }, text));
    }
    // Notes hang a little above the line, clear of the dot that marks the latest month.
    for (const { p } of notes) {
      const x = X(p.i), y = Y(p.v) - 24;
      svg.append(s("line", { x1: x, x2: x, y1: y, y2: Y(p.v), class: "event" }), s("path", { d: `M${x},${y - 7}L${x + 6},${y}L${x},${y + 7}L${x - 6},${y}Z`, class: "flag" }));
    }
    // The gold price the filings imply, over exactly the same months, on its own scale below.
    let PY = null;
    if (strip) {
      const pp = pts.filter((p) => price.has(p.i)).map((p) => price.get(p.i)), hi = Math.max(...pp.map((p) => p.v));
      PY = (v) => strip.y + strip.h - (v / hi) * (strip.h - 4);
      svg.append(s("text", { x: M.l, y: strip.y - 6, class: "event-label" }, wide ? "Gold price implied by the filings, US$ an ounce" : "Implied gold price, US$/oz"),
        s("text", { x: M.l + pw, y: strip.y - 6, class: "end-label", "text-anchor": "end" }, usd(pp.at(-1).v)),
        s("line", { x1: M.l, x2: M.l + pw, y1: strip.y + strip.h, y2: strip.y + strip.h, class: "gridline" }),
        s("path", { d: pp.map((p, k) => `${k ? "L" : "M"}${X(p.i).toFixed(1)} ${PY(p.v).toFixed(1)}`).join(""), class: "line ink thin" }));
    }
    const cross = s("line", { y1: top, y2: strip ? strip.y + strip.h : bot, class: "cross", visibility: "hidden" });
    const hot = s("circle", { r: 5.5, cx: X(last.i), cy: Y(last.v), class: "dot solid" });
    svg.append(cross, hot);
    hoverLayer(svg, {
      positions: pts.map((p) => X(p.i)),
      show(k) {
        const p = pts[k], x = X(p.i);
        cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
        hot.setAttribute("cx", x); hot.setAttribute("cy", Y(p.v));
        const near = [...m.marks.filter((q) => q.i === p.i).map((q) => q.text), ...notes.filter((e) => e.p === p).map((e) => `${DAY.format(dayOf(e.date))}: ${e.text}`)];
        fillTip(tip, `12 months to ${mLabel(p.i)}`, [
          { value: signed(p.v), label: basisText(), key: p.v >= 0 ? "buy" : "sell" },
          { value: signed(p.o), label: basisText(!VIEW.x) },
          { value: signed(netOf(m.months.get(p.i))), label: "that month alone" },
          ...(price.has(p.i) ? [{ value: usd(price.get(p.i).v), label: `an ounce, from ${plural(price.get(p.i).n, "holder")}`, key: "ink" }] : []),
          ...near.flatMap((t) => ["sep", { value: "", label: t, note: true }])]);
        placeTip(tip, $("chart-history"), x, Y(p.v));
      },
      hide() { cross.setAttribute("visibility", "hidden"); hot.setAttribute("cx", X(last.i)); hot.setAttribute("cy", Y(last.v)); tip.hidden = true; },
    });
    return svg;
  });
}

function drawYears(m, rule) {
  const last = m.years.at(-1).i, ys = m.years.filter((y) => !VIEW.years || y.i > last - VIEW.years);
  const net = (y) => (VIEW.x ? y.v - m.sumSwing(y.a, y.b) : y.v);
  columnChart($("chart-history"), {
    bars: ys.map((y) => ({ i: y.i, v: net(y), faded: y.partial, y })),
    axis: "years", rule, maxBar: 44, fmtTick: tickSigned,
    height: (W) => historyH(W) + 60,
    label: `Net reported central bank gold buying per calendar year, ${basisText()}, ${ys[0].i} to ${last}.`,
    tipTitle: (b) => yearTitle(b.y),
    tipRows: (b) => [{ value: signed(b.v), label: basisText(), key: b.v >= 0 ? "buy" : "sell" }, "sep",
      ...b.y.per.filter((q) => q.v > 0).slice(0, 3).map((q) => ({ value: signed(q.v), label: q.d.name, key: "buy" })),
      ...b.y.per.filter((q) => q.v < 0).slice(-1).map((q) => ({ value: signed(q.v), label: q.d.name, key: "sell" }))],
  });
}

// What a line at another level would have done: how often the total dropped below it since net
// buying took hold, and where gold was a year after each drop.
function renderTester(m, r, rule) {
  const own = triggerRule();
  $("tester").hidden = !own || !rule;
  if (!own || !rule) return;
  $("line-out").textContent = whole(rule.t);
  $("line").setAttribute("aria-valuetext", `${whole(rule.t)} over 12 months`);
  $("line-reset").disabled = rule.t === own.t;
  const since = m.turn ?? m.rolling12[0].i, { runs, now } = triggerRuns(m, rule);
  // The run that net buying opened in was never a drop below the line, so it isn't a call.
  const times = runs.filter((x) => x.counts && x.from > since), later = new Map(afterCrossing(m, r, rule, times).map((x) => [x.from, x.chg]));
  const known = [...later.values()].filter(has), up = known.filter((v) => v > 0).length;
  const months = m.rolling12.filter((p) => p.i >= since), below = months.filter((p) => (VIEW.x ? p.x : p.v) < rule.t).length;
  const parts = [h("p", {}, "It would have called you back ", h("strong", {}, times.length ? (times.length === 1 ? "once" : `${times.length} times`) : "at no point"),
    ` since ${mFull(since)}`, below ? `, and sat below for ${below} of ${months.length} months.` : ".",
    known.length ? ` A year after ${known.length === 1 ? "it" : "each"}, gold was higher in ${up} of ${plural(known.length, "case")}.` : "")];
  if (times.length) {
    const shown = times.slice().reverse().slice(0, 5);
    parts.push(h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col", class: "l" }, "Below the line"), h("th", { scope: "col" }, "Lowest"), h("th", { scope: "col" }, "Gold, a year on"))),
      h("tbody", {}, shown.map((x) => h("tr", {}, h("th", { scope: "row", class: "l" }, x.to === now.i ? `Since ${mLabel(x.from)}` : x.from === x.to ? mLabel(x.from) : mRange(x.from, x.to)),
        h("td", {}, whole(x.low.v)), h("td", {}, has(later.get(x.from)) ? `${later.get(x.from) > 0 ? "+" : ""}${pct(later.get(x.from))}` : "too soon"))))));
    if (times.length > shown.length) parts.push(h("p", { class: "small" }, `${times.length - shown.length} earlier, listed under `, h("a", { href: "#journal" }, "past crossings"), "."));
  }
  put("tester-body", parts);
  put("tester-note", rule.t === own.t
    ? (triggerIsPlaceholder() ? `${whole(own.t)} is still the placeholder from launch, not a level you chose. ` : "")
      + "A level that fits a handful of past drops says little about the next one: decide first what you would do below it."
    : `To keep it, change "t" to ${rule.t} in data/journal.json${triggerIsPlaceholder() ? " and delete the \"placeholder\" line" : ""}. Your alerts follow that file, not this slider.`);
}

function wireTester(m, r) {
  const own = triggerRule(), el = $("line");
  if (!own) return;
  if (own.t % 10) el.step = "1"; // the owner's level must be a stop on the slider
  if (own.t < 0) el.min = String(Math.floor(own.t / 10) * 10);
  if (own.t > 400) el.max = String(Math.ceil(own.t / 100) * 100 + 100);
  el.value = String(own.t);
  let queued = false;
  const go = () => { queued = false; VIEW.line = Number(el.value); renderHistory(m, r, true); };
  el.addEventListener("input", () => { if (!queued) { queued = true; requestAnimationFrame(go); } });
  $("line-reset").addEventListener("click", () => { el.value = String(own.t); VIEW.line = own.t; renderHistory(m, r, true); });
}

/* ---------- Who: what moved the total, and the racks ---------- */

function renderMoved(m) {
  const { now, was } = totals(m), diff = now - was, dir = Math.sign(diff);
  const by = counted(m).map((d) => ({ d, v: (d.w12 ?? 0) - (d.p12 ?? 0) })).filter((x) => Math.abs(x.v) >= 0.05).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
  const lead = by.find((x) => Math.sign(x.v) === dir) || by[0];
  if (!lead) { $("who-h").textContent = "Nobody moved the total"; $("who").hidden = true; return; }
  const n0 = now - (lead.d.w12 ?? 0), n1 = was - (lead.d.p12 ?? 0), left = n0 - n1, name = called(lead.d);
  const alone = Math.abs(diff) >= 10 && (Math.sign(left) !== dir || Math.abs(left) <= Math.abs(diff) / 4);
  $("who-h").textContent = Math.abs(diff) < 10 ? "The total barely moved in a year"
    : alone ? `${cap(name)} is why the total ${dir > 0 ? "rose" : "fell"}` : `${cap(name)} moved the total most`;
  const usual = yearChange(m, VIEW.x ? "x" : "v");
  $("who-sub").textContent = `Leave ${name} out and the 12 months come to ${whole(n0)}, against ${whole(n1)} a year earlier. `
    + (usual ? `The whole change, ${whole(diff)}, is ${usual.icon === "●" ? `ordinary: unusual starts at ${bare(usual.usual)}` : `unusual: three in four since ${yearOf(usual.start)} were under ${bare(usual.usual)}`}.` : "");

  // The bridge from a year ago to now: the biggest shifts one by one, the rest together.
  const big = by.filter((x) => Math.abs(x.v) >= Math.max(5, Math.abs(by[0].v) / 8)).slice(0, 6);
  const rest = diff - big.reduce((a, x) => a + x.v, 0);
  const steps = [...big.map((x) => ({ n: x.d.name, v: x.v })), ...(Math.abs(rest) >= 0.5 ? [{ n: "All others", v: rest }] : [])].sort((a, b) => b.v - a.v);
  let run = was, lo = Math.min(0, was, now), hi = Math.max(0, was, now);
  for (const x of steps) { x.a = run; run += x.v; x.b = run; lo = Math.min(lo, run); hi = Math.max(hi, run); }
  const row = (n, v, a, b, cls, sum) => h("div", { class: sum ? "sum" : null }, h("span", {}, n),
    h("span", { class: "track", "aria-hidden": "true" }, h("i", { class: cls, style: `left:${(((Math.min(a, b) - lo) / (hi - lo)) * 100).toFixed(2)}%;width:${((Math.abs(b - a) / (hi - lo)) * 100).toFixed(2)}%` })),
    h("span", {}, whole(v)));
  put("bridge", row("A year ago", was, 0, was, "was", true), steps.map((x) => row(x.n, x.v, x.a, x.b, x.v > 0 ? "in" : "out")), row("Now", now, 0, now, "now", true));

  // The holder behind it, month by month.
  const bars = [];
  for (let i = m.win.from; i <= m.win.to; i++) bars.push({ i, v: m.change(lead.d, i) ?? 0, label: MONTH_ONLY.format(asDate(i))[0] });
  $("mover-h").textContent = `${cap(name)}'s filings, month by month`;
  columnChart($("chart-mover"), { bars, axis: "labels", height: (W) => (W < 420 ? 126 : 158), maxBar: 40, label: `${lead.d.name}'s reported change each month, ${mRange(m.win.from, m.win.to)}, tonnes.`,
    tipRows: (b) => [{ value: signed(b.v), label: "reported change", key: b.v >= 0 ? "buy" : "sell" }] });
  let k = bars.length - 1; while (k > 0 && bars[k].v > bars[k - 1].v) k--;
  const text = [];
  if (bars.length - k >= 4) text.push(`${cap(name)}'s monthly figure has risen every month since ${MONTH_LONG.format(asDate(bars[k].i))}.`);
  if (lead.v > 0) text.push(`The filings can't show whether ${name} is buying more or reporting more of what it buys.`);
  const opp = by.find((x) => Math.sign(x.v) === -Math.sign(lead.v));
  if (opp && Math.abs(opp.v) >= 10) {
    let j = opp.d.last, n = 0; while ((m.change(opp.d, j) ?? 0) * Math.sign(opp.v) >= BUY_T) { n++; j--; }
    text.push(`${cap(called(opp.d))} went the other way${n >= 3 ? `: it has ${opp.v < 0 ? "sold" : "bought"} every month since ${n < 12 ? MONTH_LONG.format(asDate(j + 1)) : mFull(j + 1)}` : ` (${signed(opp.v)})`}.`);
  }
  // On a phone the chart goes (the racks below draw the same months), and with it its caption.
  put("mover-text", h("span", { class: "long" }, `Tonnes, ${mFull(m.win.from)} to ${mFull(m.win.to)}. `), text.join(" "));
}

const RACK_FULL = 20; // tonnes in a month that fill a rack's cell; more is drawn no bigger
// Rows before "Show all": the biggest buyers, and the last few places for the biggest sellers.
const RACK_ROWS = { wide: [10, 3], narrow: [5, 2] };

// One row per holder that moved 1 t or more over the 12 months, one ingot per month: solid came in,
// hollow went out, a dash is a month not filed yet. The area grows with the tonnes up to RACK_FULL.
function renderRacks(m, select) {
  const movers = m.holders.filter((d) => !d.stale && Math.abs(d.w12 ?? 0) >= BREADTH_T);
  const key = { w: (d) => d.w12, s: (d) => d.streak * 1000 + d.w12 / 1000, t: (d) => d.latest }[VIEW.sort];
  movers.sort((a, b) => key(b) - key(a));
  const b = m.breadth.at(-1), then = m.breadth.find((p) => p.i === b.i - 12), still = m.active - b.buyers - b.sellers;
  $("racks-sub").textContent = `Of ${m.active} active holders, ${b.buyers} added a tonne or more over the 12 months, ${b.sellers} cut and ${still} barely moved.`
    + (then ? ` A year ago it was ${then.buyers} and ${then.sellers}.` : "");
  const box = $("racks"), tip = h("div", { class: "tt", hidden: true, "aria-hidden": "true" });
  const to = Math.min(m.newest, m.complete + 2);
  let shape = null;
  const draw = () => {
    const w = box.clientWidth; if (!w) return;
    const narrow = w < 620; if (narrow === shape) return;
    shape = narrow;
    const from = narrow ? to - 8 : m.complete - 23, n = to - from + 1, C = 25, [top, end] = RACK_ROWS[narrow ? "narrow" : "wide"], limit = top + end;
    const is = Array.from({ length: n }, (_, k) => from + k), done = ((m.complete - from + 1) / n) * 100;
    const fit = { viewBox: `0 0 ${n * C} 26`, preserveAspectRatio: "none", "aria-hidden": "true" };
    const cell = (v, k) => { const a = Math.abs(v); if (a < BUY_T) return ""; const z = Math.min(24, Math.max(7, 24 * Math.sqrt(a / RACK_FULL))); return ingot(k * C + (C - z) / 2, 23, z, z * 0.68); };
    const nets = is.map((i) => netOf(m.months.get(i))), hi = Math.max(10, ...nets), lo = Math.min(0, ...nets), S = 60 / (hi - lo), z0 = 2 + hi * S;
    const bar = (test) => nets.map((v, k) => (test(v, is[k]) ? `M${k * C + 5} ${v >= 0 ? z0 - v * S : z0}h15v${Math.max(1, Math.abs(v) * S)}h-15z` : "")).join("");
    const non = (d, cls) => (d ? s("path", { d, class: cls, "vector-effect": "non-scaling-stroke" }) : null);
    const months = (kids, cls = "") => h("div", { class: `pending ${cls}`, style: `--done:${done.toFixed(3)}%` }, kids);
    const widths = narrow ? [31, 46, 23] : [18, 53, 8, 12, 9];
    const head = [["l", narrow ? (VIEW.x ? `Net, no ${SWING.name}` : "Net") : `Net, ${basisText()}`], null, ...(narrow ? [] : [["", "Streak"]]), ["", "12 months"], ...(narrow ? [] : [["", "Holds"]])];
    const sold = VIEW.sort === "w" ? movers.filter((d) => d.w12 < 0).slice(-end) : [];
    const list = VIEW.all || movers.length <= limit ? movers : [...movers.filter((d) => !sold.includes(d)).slice(0, limit - sold.length), ...sold];
    const picked = $("country-select").value;
    const rows = list.map((d) => {
      let gi = "", go = "", no = "";
      is.forEach((i, k) => { const c = m.change(d, i); if (c === undefined) no += `M${k * C + 9} 15h7`; else if (c > 0) gi += cell(c, k); else go += cell(c, k); });
      return h("tr", { "data-code": d.code, class: [d.code === picked ? "on" : "", d === sold[0] && list.length < movers.length ? "jump" : ""].join(" ").trim() || null },
        h("th", { scope: "row", class: "l" }, h("button", { type: "button", class: "rack-btn", "aria-pressed": String(d.code === picked), "aria-label": `${d.name}, ${signed(d.w12)} in 12 months. Show this holder`, onclick: () => select(d.code, true) }, d.name)),
        h("td", { class: "months" }, months(s("svg", fit, gi ? s("path", { d: gi, class: "bar-in" }) : null, non(go, "ingot out"), non(no, "dash")))),
        narrow ? null : h("td", { class: "dim" }, d.streak > 1 ? `${d.streak} mo` : "–"),
        h("td", { class: "w" }, signed(d.w12)), narrow ? null : h("td", { class: "dim" }, tonnes(d.latest)));
    });
    const tbl = h("table", { class: "racks" },
      h("caption", {}, narrow ? `One ingot a month, sized by tonnes up to ${RACK_FULL} t. Solid came in, hollow went out, a dash is not filed.`
        : `One ingot a month for each of the ${movers.length} holders that moved ${BREADTH_T} t or more. Solid came in, hollow went out, a dash is not filed; the bigger, the more tonnes, up to ${RACK_FULL} t.`),
      h("colgroup", {}, widths.map((p) => h("col", { style: `width:${p}%` }))),
      h("thead", {}, h("tr", {}, head.map((x) => (x ? h("th", { scope: "col", class: x[0] || null }, x[1])
        : h("th", { scope: "col", class: "months" }, months([
          s("svg", { ...fit, viewBox: `0 0 ${n * C} 64`, "aria-hidden": null, role: "img", "aria-label": `Net reported buying in each month, ${mRange(from, to)}` },
            non(`M0 ${z0}H${n * C}`, "dash"), non(bar((v, i) => v >= 0 && i <= m.complete), "bar-in"), non(bar((v, i) => v < 0 && i <= m.complete), "bar-out"), non(bar((_, i) => i > m.complete), "bar-pend")),
          h("div", { class: "initials" }, is.map((i) => h("span", { class: i % 12 === 0 ? "jan" : null }, MONTH_ONLY.format(asDate(i))[0])))])))))),
      h("tbody", {}, rows));
    const at = (ev) => {
      const td = ev.target.closest?.(".months"), tr = td?.closest("tr");
      if (!td) { tip.hidden = true; return; }
      const b0 = td.getBoundingClientRect(), box0 = box.getBoundingClientRect(), i = is[Math.max(0, Math.min(n - 1, Math.floor(((ev.clientX - b0.left) / b0.width) * n)))];
      const d = tr.dataset.code && m.holders.find((x) => x.code === tr.dataset.code), v = d ? m.change(d, i) : netOf(m.months.get(i));
      fillTip(tip, `${d ? d.name : "Net"}, ${mLabel(i)}`, [v === undefined ? { value: "Not filed", label: "" }
        : { value: signed(v), label: i > m.complete && !d ? `so far, ${pct(m.months.get(i).coverage)} filed` : d ? `holds ${tonnes(m.valueAt(d, i) ?? 0)}` : basisText(), key: v > 0 ? "buy" : v < 0 ? "sell" : null }]);
      placeTip(tip, box, ev.clientX - box0.left, b0.top - box0.top + 4);
    };
    tbl.addEventListener("pointermove", at);
    tbl.addEventListener("pointerleave", () => { tip.hidden = true; });
    const every = table(`Change in reported holdings, tonnes: 12 months to ${mLabel(m.complete)}, and by month`, ["Holder", "12 months", "12 months before", "Holds", "As of", ...is.toReversed().map(mLabel)],
      m.holders.filter((d) => !d.stale && (Math.abs(d.w12 ?? 0) >= 0.05 || Math.abs(d.p12 ?? 0) >= 0.05)).sort((a, b) => (b.w12 ?? 0) - (a.w12 ?? 0))
        .map((d) => [d.name, has(d.w12) ? signed(d.w12) : "–", has(d.p12) ? signed(d.p12) : "–", tonnes(d.latest), mLabel(d.last),
          ...is.toReversed().map((i) => { const c = m.change(d, i); return c === undefined ? "–" : signed(c); })]), { scroll: true });
    box.style.position = "relative";
    box.replaceChildren(tip, tbl, ...(movers.length > limit ? [h("button", { type: "button", class: "btn more-rows", onclick: () => { VIEW.all = !VIEW.all; shape = null; draw(); } },
      VIEW.all ? "Show fewer" : `Show all ${movers.length} holders`)] : []), tableDetails("Show all holders as a table", every));
  };
  box.rackObserver?.disconnect();
  box.rackObserver = new ResizeObserver(() => requestAnimationFrame(draw));
  box.rackObserver.observe(box);
  draw();
}

function yearTitle(y) { return y.partial ? `${y.i} (${mRange(y.a, y.b)}, so far)` : String(y.i); }

function contribRows(month, n = 3) {
  return month.contrib.slice(0, n).map(({ d, c }) => ({ value: signed(c), label: d.name, key: c >= 0 ? "buy" : "sell" }));
}

function renderMonthly(m) {
  const from = m.newest - 35;
  const bars = [];
  for (let i = from; i <= m.newest; i++) {
    const mo = m.months.get(i);
    bars.push({ i, v: mo.net, faded: i > m.complete, mo });
  }
  const pendingCount = m.newest - m.complete;
  $("monthly-sub").textContent = "The last 36 months, all holders together."
    + (pendingCount ? ` The last ${pendingCount === 1 ? "bar is" : `${pendingCount} bars are`} lighter: still being reported, not in the totals.` : "");
  columnChart($("chart-monthly"), {
    bars,
    height: (W) => (W >= 500 ? 210 : 190),
    label: `Column chart of monthly net reported central bank gold buying, ${mLabel(from)} to ${mLabel(m.newest)}.`,
    tipRows: (b) => [
      { value: signed(b.v), label: b.faded ? `so far (${pct(b.mo.coverage)} reported)` : "net, all holders", key: b.v >= 0 ? "buy" : "sell" },
      "sep",
      ...contribRows(b.mo),
    ],
  });
  const done = m.months.get(m.complete), next = nextToComplete(m).next;
  foldSummary("months", `${mLabel(m.complete)} ${signed(done.net)}, all holders`, next === null ? null : `; ${mLabel(next)} so far ${signed(m.months.get(next).net)}`);
  const sz = seasonality(m);
  $("season-note").textContent = sz
    ? `Seasonality, ${sz.y0} to ${sz.y1}: ${MONTH_LONG.format(asDate(sz.top.i))} is usually the strongest month (${signed(sz.top.v)} on average) and ${MONTH_LONG.format(asDate(sz.low.i))} the weakest (${signed(sz.low.v)}), so a quiet ${MONTH_LONG.format(asDate(sz.low.i))} is no signal by itself.`
    : "";
  $("table-monthly").replaceChildren(tableDetails("Show as a table",
    table("Monthly net reported change and the biggest movers", ["Month", "Net change", "Status", "Biggest moves"],
      bars.slice().reverse().map((b) => [mLabel(b.i), sv(b.v), b.faded ? `${pct(b.mo.coverage)} reported` : "complete",
        b.mo.contrib.slice(0, 3).map(({ d, c }) => `${d.name} ${signed(c)}`).join(", ")]), { scroll: true })));
}

// The average reported net change in each calendar month, over whole years since net buying took
// hold, so a month can be read against what that month usually brings.
function seasonality(m) {
  const start = m.turn ?? m.first + 12;
  const y0 = yearOf(start) + (start % 12 ? 1 : 0), y1 = yearOf(m.complete) - (m.complete % 12 === 11 ? 0 : 1);
  if (y1 - y0 < 4) return null;
  const season = Array.from({ length: 12 }, (_, k) => {
    let t = 0;
    for (let y = y0; y <= y1; y++) t += m.months.get(y * 12 + k).net;
    return { i: k, v: t / (y1 - y0 + 1) };
  });
  return { y0, y1, top: season.reduce((a, b) => (b.v > a.v ? b : a)), low: season.reduce((a, b) => (b.v < a.v ? b : a)) };
}

// Emerging and developing economies against advanced ones, 12 months at a time. The split has told
// one story since about 2010, so it is a closed tile.
function renderGroups(m) {
  const series = GROUPS.map((g) => ({ name: g.name, cls: g.cls, points: m.groupRolling[g.key] }));
  foldSummary("groups", `Emerging and developing ${whole(series[0].points.at(-1).v)}, advanced ${whole(series[1].points.at(-1).v)} over 12 months`);
  $("groups-legend").replaceChildren(...series.map((sr) => h("span", {}, h("i", { class: sr.cls, "aria-hidden": "true" }), sr.name)));
  multiLineChart($("chart-groups"), {
    series,
    height: 190,
    label: "Line chart of 12-month net reported gold buying by emerging and developing economies and by advanced economies.",
    tipExtra: (k) => [{ value: signed(series[0].points[k].v + series[1].points[k].v), label: "all holders" }],
  });
  const decs = series[0].points.map((p, k) => ({ p, k })).filter(({ p }) => p.i % 12 === 11 || p.i === series[0].points.at(-1).i).reverse();
  $("table-groups").replaceChildren(tableDetails("Show by group as a table",
    table("12-month net reported buying by group, at each December and the latest month", ["Month", ...series.map((sr) => sr.name)],
      decs.map(({ p, k }) => [mLabel(p.i), ...series.map((sr) => sv(sr.points[k].v))]), { scroll: true })));
}

function renderMomentum(m, select) {
  const live = m.holders.filter((d) => !d.stale);
  const streaks = live.filter((d) => d.streak >= 2).sort((a, b) => b.streak - a.streak || b.latest - a.latest).slice(0, 8);
  const started = live.filter((d) => d.started).sort((a, b) => b.latest - a.latest);
  const stopped = live.filter((d) => d.stopped).sort((a, b) => b.lastBuy - a.lastBuy); // most recently quiet first
  $("momentum-sub").textContent = `From each holder's own reports, up to its latest month; a purchase is a month up at least ${BUY_T} t.`;
  foldSummary("momentum", streaks[0] ? `${streaks[0].name} has bought ${streaks[0].streak} months running. ` : "Nobody is on a buying streak. ",
    `${cap(plural(started.length, "holder"))} started again, ${count(stopped.length)} stopped`);
  const nameBtn = (d) => h("button", { type: "button", class: "holder-btn", onclick: () => select(d.code, true) }, d.name);
  const card = (title, items, row, empty) => h("div", { class: "list-card" }, h("h3", {}, title),
    items.length ? h("ul", {}, items.map((d) => h("li", {}, nameBtn(d), h("span", { class: "v" }, row(d))))) : h("p", {}, empty));
  $("momentum-lists").replaceChildren(
    card("Longest buying streaks now", streaks, (d) => `${d.streak} months`, "No holder has bought two months running."),
    card("Started buying again", started, (d) => `since ${mLabel(d.lastBuy)}`, "Nobody has restarted after a year's pause."),
    card("Stopped buying", stopped, (d) => `last ${mLabel(d.lastBuy)}`, "No regular buyer has gone quiet for 6 months."),
  );
  const regular = live.filter((d) => d.buys12 >= 3).sort((a, b) => b.buys12 - a.buys12 || (b.w12 ?? 0) - (a.w12 ?? 0));
  $("momentum-table").replaceChildren(tableDetails(`Show regular buyers (${regular.length})`,
    table(`Regular buyers: purchases in at least 3 of their last 12 reported months (${regular.length} holders)`,
      ["Holder", "Buying months", "Selling months", "Current streak", `12 months to ${mLabel(m.complete)}`, "Last purchase"],
      regular.map((d) => [nameBtn(d), `${d.buys12} of 12`, String(d.sells12), d.streak ? plural(d.streak, "month") : "–",
        d.w12 === undefined ? "–" : sv(d.w12), d.lastBuy === undefined ? "–" : mLabel(d.lastBuy)]), { scroll: true })));
}

function renderShare(m, r) {
  const ws = r.worldSeries;
  const { now, then } = shareYearAgo(r);
  const low = ws.reduce((a, p) => (p.v < a.v ? p : a), ws[0]);
  let why = "", mostlyPrice = false;
  if (then && then.price && now.price) {
    const dPrice = now.price / then.price - 1;
    const tNow = m.worldTotal.get(now.i), tThen = m.worldTotal.get(then.i);
    const dTonnes = tNow && tThen ? tNow / tThen - 1 : 0;
    const both = `the gold price moved ${dPrice >= 0 ? "+" : MINUS}${pct(Math.abs(dPrice))} while reported holdings moved ${dTonnes >= 0 ? "+" : MINUS}${pct1(Math.abs(dTonnes))}`;
    mostlyPrice = Math.abs(dPrice) > 3 * Math.abs(dTonnes);
    why = mostlyPrice ? ` Most of that comes from the price: ${both}.` : ` Over those 12 months ${both}.`;
  }
  $("reserves-sub").textContent = `Gold valued at the market price, as a share of official reserve assets, all reporting holders together, from ${mLabel(ws[0].i)} (when China, the largest reserve holder, began reporting) to ${mLabel(now.i)}. `
    + `Low: ${pct1(low.v)} in ${mLabel(low.i)}. Now ${pct1(now.v)}` + (then ? `, ${now.v >= then.v ? "up" : "down"} from ${pct1(then.v)} a year earlier.${why}` : ".");
  // What new tonnes alone did: today's gold at the first month's price.
  const old = ws[0], atOld = now.price && old.price ? now.gold * (old.price / now.price) : null;
  const alone = atOld === null ? null : atOld / (now.total - now.gold + atOld);
  setFact("reserves", pct1(now.v), `of reported reserves are gold, ${mLabel(now.i)}`, ws, { gold: true, zero: true, from: `${yearOf(old.i)}, ${pct(old.v)}`, to: `${yearOf(now.i)}, ${pct(now.v)}` });
  foldSummary("reserves", then ? [delta(now.v - then.v, `${pts(now.v - then.v)} in a year`, 0.0005), ". "] : null,
    alone !== null && now.v > old.v ? `At the ${yearOf(old.i)} gold price it would be ${pct1(alone)}, against ${pct1(old.v)} then` : null);
  lineChart($("chart-share"), {
    points: ws,
    label: `Line chart of gold's share of reported official reserves, ${mLabel(ws[0].i)} to ${mLabel(now.i)}. Latest ${pct1(now.v)}.`,
    fmtTick: pctTick,
    endLabel: (p) => pct1(p.v),
    tipRows: (p) => [
      { value: pct1(p.v), label: "gold share", key: "line" },
      { value: usdMn(p.gold), label: "gold at market" },
      { value: usdMn(p.total), label: "all reserves" },
      ...(p.price ? [{ value: usd(p.price), label: "per ounce" }] : []),
    ],
  });
  $("table-share").replaceChildren(tableDetails("Show as a table",
    table("Gold share of reported official reserves", ["Month", "Gold share", "Gold at market", "All reserves", "Price per ounce"],
      ws.slice().reverse().map((p) => [mLabel(p.i), pct1(p.v), usdMn(p.gold), usdMn(p.total), p.price ? usd(p.price) : "–"]), { scroll: true })));

  renderMix(m, r);

  const top = m.holders.slice().sort((a, b) => b.latest - a.latest).slice(0, TOP_N)
    .map((d) => r.byCode.get(d.code)).filter(Boolean).sort((a, b) => b.latest.share - a.latest.share);
  hbarChart($("chart-share-holders"), {
    rows: top.map((x) => ({ name: x.name, v: x.latest.share, x })),
    fmt: pct,
    neutral: true,
    label: "Bar chart of gold as a percentage of each large holder's official reserves.",
    tipRows: (row) => [
      { value: pct1(row.v), label: `of reserves, ${mLabel(row.x.last)}`, key: "line" },
      { value: usdMn(row.x.latest.goldMkt), label: "gold at market" },
      { value: usdMn(row.x.latest.totalAdj), label: "all reserves" },
      ...(row.x.revalued ? ["sep", { value: "Revalued", label: "reports gold at a book price" }] : []),
    ],
  });
}

// Tiles open folded: a heading and this one line, the full section on a click.
function foldSummary(id, ...parts) {
  const el = $(`${id}-sum`);
  if (el) put(`${id}-sum`, ...parts);
}

// A link or a #hash to a tile opens it, so links in the text and shared links land on the content,
// not on a closed heading.
function openFold(id) {
  const fold = id && document.getElementById(id)?.querySelector(":scope > details.fold");
  if (fold && !fold.open) fold.open = true;
}

// Gold at market value next to everything else in reserves (foreign currency, SDRs, IMF
// position), both in US dollars, so "more gold" can be told apart from "less of the rest".
function renderMix(m, r) {
  const ws = r.worldSeries;
  const now = ws.at(-1), then = ws.find((p) => p.i === now.i - 12);
  const series = [
    { name: "Gold at market value", cls: "", points: ws.map((p) => ({ i: p.i, v: p.gold })) },
    { name: "Everything else", cls: "s2", points: ws.map((p) => ({ i: p.i, v: p.total - p.gold })) },
  ];
  const chg = (a, b) => `${a >= b ? "+" : MINUS}${pct1(Math.abs(a / b - 1))}`;
  $("mix-sub").textContent = `All reporting holders together, US dollars, ${mLabel(ws[0].i)} to ${mLabel(now.i)}. `
    + (then ? `Over the last 12 months gold's market value moved ${chg(now.gold, then.gold)} and everything else ${chg(now.total - now.gold, then.total - then.gold)}. ` : "")
    + "Everything else is mostly foreign-currency assets; its dollar value also moves with exchange rates, so a weaker dollar lifts it without anyone buying.";
  $("mix-legend").replaceChildren(...series.map((sr) => h("span", {}, h("i", { class: sr.cls, "aria-hidden": "true" }), sr.name)));
  multiLineChart($("chart-mix"), {
    series,
    fmt: usdMn,
    fmtTick: tnTick,
    label: `Line chart of gold at market value and all other official reserves, US dollars, ${mLabel(ws[0].i)} to ${mLabel(now.i)}.`,
    tipExtra: (k) => [{ value: pct1(ws[k].v), label: "gold share" }],
  });
  const decs = ws.filter((p) => p.i % 12 === 11 || p === now).reverse();
  $("table-mix").replaceChildren(tableDetails("Show as a table",
    table("Gold at market value and everything else in reported reserves, US$ millions", ["Month", "Gold at market (US$ M)", "Everything else (US$ M)", "Gold share"],
      decs.map((p) => [mLabel(p.i), NF0.format(p.gold), NF0.format(p.total - p.gold), pct1(p.v)]), { scroll: true })));
}

function renderBoard(m, r, select) {
  const top = m.holders.slice().sort((a, b) => b.latest - a.latest).slice(0, TOP_N);
  const total = m.holders.filter((d) => !d.stale).reduce((a, d) => a + d.latest, 0);
  const [u1, u2] = NOT_REPORTING;
  $("board-sub").replaceChildren(`12 months to ${mLabel(m.complete)}, the last complete month; "Since then" adds what each holder filed after it. `
    + `Not in the IMF data: ${NOT_REPORTING.length} holders with ${about(notReportingT())} between them, the largest ${u1[0]} (${about(u1[1])}) and ${u2[0]} (${about(u2[1])}); `,
    h("a", { href: "#method" }, "How the numbers are made"), " lists them.");
  foldSummary("board", `${top.slice(0, 2).map((d) => `${d.name} ${tonnes(d.latest)}`).join(", ")}; the top ${top.length} in full`);
  const id = "board-caption";
  // The two change columns come straight after the name: on a phone only the first few columns fit.
  // The window header breaks onto two lines so both change columns fit a phone (the space before
  // the break keeps the CSV header readable: it is built from textContent).
  const head = ["Holder", ["12 months ", h("br"), `to ${mLabel(m.complete)}`], "Since then", "As of", "Gold", "Share", ...(r ? ["% of reserves"] : []), "3 years"];
  const rows = top.map((d, k) => {
    const spark = [];
    for (let i = d.last - 35; i <= d.last; i++) { const v = m.valueAt(d, i); if (v !== undefined) spark.push(v); }
    const rx = r?.byCode.get(d.code);
    return h("tr", { "data-code": d.code },
      h("th", { scope: "row", class: "l" },
        h("span", { class: "rank" }, `${k + 1}. `),
        h("button", { type: "button", class: "holder-btn", onclick: () => select(d.code, true) }, d.name)),
      h("td", {}, d.w12 === undefined ? "–" : sv(d.w12)),
      h("td", {}, d.after === undefined ? "–" : sv(d.after)),
      h("td", { class: d.last < m.newest - 2 ? "flag" : "muted" }, d.last < m.newest - 2 ? h("span", { class: "tag", title: "Reports later than most" }, "lag") : null, " ", mLabel(d.last)),
      h("td", {}, tonnes(d.latest)),
      h("td", {}, pct(d.latest / total)),
      r ? h("td", {}, rx ? pct(rx.latest.share) : "–") : null,
      h("td", {}, spark.length > 1 ? sparkline(spark, 84, 20) : "–"));
  });
  const wrap = h("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-labelledby": id },
    h("table", {},
      h("caption", { id }, "Largest reported gold holders. Select a name to see it in depth."),
      h("thead", {}, h("tr", {}, head.map((c, k) => h("th", { scope: "col", class: k === 0 ? "l" : null }, c)))),
      h("tbody", {}, rows)));
  $("board-table").replaceChildren(wrap, csvButton(wrap));
}

// One <dt>/<dd> pair in the holder view's stats grid.
function dstat(label, value, note) {
  return h("div", {}, h("dt", {}, label), h("dd", {}, value, note ? h("small", {}, note) : null));
}

// One row of the holder panel: what, how much, and when or against what.
const fact = (label, value, why) => h("div", {}, h("dt", {}, label), h("dd", {}, value), why ? h("dd", { class: "why" }, why) : null);

function renderCountry(m, r, code) {
  const d = m.holders.find((x) => x.code === code);
  if (!d) return;
  for (const tr of document.querySelectorAll("#board-table tbody tr, #racks tbody tr")) {
    tr.classList.toggle("on", tr.dataset.code === code);
    tr.querySelector(".rack-btn")?.setAttribute("aria-pressed", String(tr.dataset.code === code));
  }
  const ranked = m.holders.slice().sort((a, b) => b.latest - a.latest);
  const rank = ranked.indexOf(d) + 1;
  const world = m.worldTotal.get(d.last) || 0;
  const rx = r?.byCode.get(code);
  put("country-num", h("strong", {}, `${NF0.format(d.latest)} t`),
    h("span", {}, `${mLabel(d.last)}${d.stale ? ", no report since" : ""}; ${rank === 1 ? "the largest" : `${ordinal(rank)} largest`} of ${m.holders.length}`));
  put("country-stats",
    fact(`12 months to ${mLabel(m.complete)}`, d.w12 === undefined ? "–" : signed(d.w12), [has(d.p12) ? `${signed(d.p12)} the 12 months before` : null, has(d.after) ? `${signed(d.after)} filed since` : null].filter(Boolean).join("; ")),
    fact("Buying streak", d.streak ? plural(d.streak, "month") : "none",
      `${d.lastBuy !== undefined ? `last bought ${mLabel(d.lastBuy)}` : "no purchase on record"}; bought in ${d.buys12} and sold in ${d.sells12} of its last 12 months`),
    rx ? fact("Gold in its reserves", pct1(rx.latest.share), `${mLabel(rx.last)}, at the market price${rx.revalued ? " (its own books differ)" : ""}`) : null,
    minedStat(m, code),
  );
  put("country-more-stats",
    d.maxBuy && d.maxBuy.c > 0 ? fact("Biggest month in", signed(d.maxBuy.c), mLabel(d.maxBuy.i)) : null,
    d.maxSell && d.maxSell.c < 0 ? fact("Biggest month out", signed(d.maxSell.c), mLabel(d.maxSell.i)) : null,
    fact("Most it ever held", tonnes(d.peak.v), mLabel(d.peak.i)),
    world ? fact("Of all gold filed", pct1(d.latest / world)) : null,
  );

  const pts0 = [...d.s.entries()].sort((a, b) => a[0] - b[0]).map(([i, v]) => ({ i, v }));
  lineChart($("chart-country"), {
    points: pts0,
    height: 140,
    label: `Line chart of ${d.name}'s reported gold holdings, ${mLabel(pts0[0].i)} to ${mLabel(d.last)}.`,
    tipRows: (p) => {
      const c = m.change(d, p.i);
      const w = m.worldTotal.get(p.i);
      return [{ value: tonnes(p.v), label: "held", key: "line" },
        ...(c === undefined ? [] : [{ value: signed(c), label: "change" }]),
        ...(w ? [{ value: pct1(p.v / w), label: "of all reported gold" }] : [])];
    },
  });

  const yrs = [];
  for (let y = yearOf(d.first + 1); y <= yearOf(d.last); y++) {
    let v = 0, any = false;
    for (let i = y * 12; i <= y * 12 + 11; i++) { const c = m.change(d, i); if (c !== undefined) { v += c; any = true; } }
    if (any) yrs.push({ i: y, v, partial: y === yearOf(d.last) && d.last % 12 !== 11 });
  }
  if (yrs.length) {
    columnChart($("chart-country-years"), {
      bars: yrs.map((y) => ({ ...y, faded: y.partial })),
      axis: "years",
      height: 150,
      label: `Column chart of ${d.name}'s reported gold change per year.`,
      tipTitle: (b) => (b.partial ? `${b.i} (to ${mLabel(d.last)})` : String(b.i)),
      tipRows: (b) => [{ value: signed(b.v), label: "net change", key: b.v >= 0 ? "buy" : "sell" }],
    });
  } else {
    $("chart-country-years").replaceChildren(h("p", { class: "note" }, "Not enough data."));
  }

  if (rx && rx.s.size > 1) {
    const sp = [...rx.s.entries()].sort((a, b) => a[0] - b[0]).map(([i, e]) => ({ i, v: e.share, e }));
    $("country-share-h").textContent = `Gold as % of ${d.name}'s reserves`;
    lineChart($("chart-country-share"), {
      points: sp,
      height: 150,
      fmtTick: pctTick,
      endLabel: (p) => pct(p.v),
      label: `Line chart of gold's share of ${d.name}'s official reserves.`,
      tipRows: (p) => [{ value: pct1(p.v), label: "of reserves", key: "line" },
        { value: usdMn(p.e.goldMkt), label: "gold at market" }, { value: usdMn(p.e.totalAdj), label: "all reserves" }],
    });
  } else {
    $("country-share-h").textContent = "Gold as % of its reserves";
    $("chart-country-share").replaceChildren(h("p", { class: "note" }, `${d.name} doesn't report total reserves in this dataset.`));
  }

  $("table-country").replaceChildren(tableDetails("Show holdings as a table",
    table(`${d.name}: reported gold holdings by month, newest first`, ["Month", "Held", "Change", ...(rx ? ["% of reserves"] : [])],
      pts0.slice().reverse().map((p) => {
        const c = m.change(d, p.i);
        const e = rx?.s.get(p.i);
        return [mLabel(p.i), tonnes(p.v), c === undefined ? "–" : sv(c), ...(rx ? [e ? pct1(e.share) : "–"] : [])];
      }), { scroll: true })));
}

// ["2003-06", "2026-03"] -> "Jun 2003, Mar 2026"; a run of consecutive months -> "Mar 2026 – Sep 2026".
function monthList(keys) {
  const is = keys.map(idx).sort((a, b) => a - b);
  const consecutive = is.every((v, k) => k === 0 || v === is[k - 1] + 1);
  if (is.length > 1 && consecutive) return `${mLabel(is[0])} – ${mLabel(is.at(-1))}`;
  return is.length > 3 ? `${mLabel(is[0])} … ${mLabel(is.at(-1))}` : is.map(mLabel).join(", ");
}

// Method is reference text, read once: each topic is a closed entry, opened by the one a reader needs.
const topic = (title, ...kids) => h("details", { class: "note" }, h("summary", {}, title), ...kids.filter((k) => k !== null && k !== undefined));

function renderNotes(m, r) {
  const pending = [];
  for (let i = m.complete + 1; i <= m.newest; i++) pending.push(`${mLabel(i)}: ${pct(m.months.get(i).coverage)} reported`);
  const stale = m.holders.filter((d) => d.stale).sort((a, b) => b.latest - a.latest);
  const rejected = Object.entries(m.raw.rejected || {});
  const repaired = Object.entries(m.raw.repaired || {});
  const revalued = r ? r.list.filter((x) => x.revalued).sort((a, b) => b.latest.goldMkt - a.latest.goldMkt) : [];
  const priceNote = priceLinkText(m, r);
  const active = m.holders.filter((d) => !d.stale);
  const totalA = active.reduce((a, d) => a + d.activity, 0);
  const sw = m.holders.find((d) => d.code === SWING.code);
  const swRank = sw ? active.slice().sort((a, b) => b.activity - a.activity).indexOf(sw) + 1 : 0;
  const k = headline(m);
  const world = m.worldTotal.get(m.newest) || 0, missing = notReportingT();
  put("notes",
    topic("When a month counts",
      h("p", {}, `Countries report on different schedules: most file a month or two after it ends, some (the US among them) take longer. A month enters the totals once the holders responsible for ${pct(COVERAGE_MIN)} of the past year's reported buying and selling have filed it. Weighting by activity, not by size, means a large holder that never changes (such as the US) can't hold the totals back, while a busy trader (such as Turkey) can.`),
      pending.length ? h("p", {}, `Not counted yet: ${pending.join("; ")}.`) : null),
    topic(`Without ${SWING.name}`,
      h("p", {}, `${SWING.name}'s reported gold swings more than anyone's${sw && totalA ? ` (${pct(sw.activity / totalA)} of all reported buying and selling over the past year${swRank === 1 ? ", the most of any holder" : ""})` : ""}, and its figure also moves with gold that Turkish banks place with the central bank and with swaps at home, not only with purchases and sales${sw?.maxSell ? ` (its biggest one-month fall: ${signed(sw.maxSell.c)} in ${mLabel(sw.maxSell.i)})` : ""}. One holder can then move the headline on its own, so a switch under the headline takes ${SWING.name}'s changes out of the headline, the history, the bridge and the monthly net above the racks. Same window, same rule for when a month counts. The page opens on whichever figure your trigger is read against.`),
      h("p", {}, `12 months to ${mLabel(k.c)}: ${signed(k.r12)} with ${SWING.name}, ${signed(k.x.r12)} without (${signed(k.prev12)} and ${signed(k.x.prev12)} the 12 months before).`)),
    topic("What is covered",
      h("p", {}, `IMF IRFCL line 56, gold volume, for monetary authorities plus central government, so gold held by a finance ministry (the UK's Treasury, for example) counts. ${m.holders.length} holders, ${m.active} of them active (a filing in the last ${STALE_MONTHS} months), ${mLabel(m.first)} to ${mLabel(m.newest)}. The euro-area total is left out because its members and the ECB are already counted.`),
      h("p", {}, `Not in IRFCL, so not in any figure here: ${NOT_REPORTING.map(([n, t, k2]) => `${n} (${about(t)}, ${mLabel(idx(k2))})`).join(", ")}. Together ${about(missing)}${world ? `: added to the IMF's reporters, about ${pct(missing / (world + missing))} of the total` : ""}. Sizes as compiled by `,
        h("a", { href: "https://tradingeconomics.com/country-list/gold-reserves" }, "Trading Economics"), `, read ${DAY.format(dayOf(NOT_REPORTING_READ))}, each with the month it refers to; Azerbaijan's is its state oil fund's, which wouldn't count as official reserves anyway. Venezuela and Iran have no figure there.`),
      stale.length ? h("p", {}, `No report in the last ${STALE_MONTHS} months, shown at their last figure: ${stale.map((d) => `${d.name} (${mLabel(d.last)})`).join(", ")}.`) : null),
    topic("Repaired and removed reporting errors",
      h("p", {}, "A figure exactly 1,000 (or 1,000,000) times the holder's previous one is a unit slip, such as kilograms sent as tonnes: the fetch script divides it back and keeps it, and lists it here as repaired. It drops values that can only be mistakes: more gold than anyone holds; gold worth more than all of the holder's reserves at the market price (unless the holder's own valuation explains it, as the US's $42.22 an ounce does); or a single month far off two neighbours that agree. A change can span up to three missing months, so a dropped value doesn't hide the move around it."),
      repaired.length ? h("ul", {}, repaired.map(([code, items]) =>
        h("li", {}, `${nameOf(code)}: ${plural(items.length, "month")} (${monthList(items.map((x) => x[0]))}) repaired, reported as ${NF0.format(items[0][1])} t, used as ${NF1.format(items[0][2])} t`))) : null,
      rejected.length ? h("ul", {}, rejected.map(([code, items]) =>
        h("li", {}, `${nameOf(code)}: ${plural(items.length, "month")} (${monthList(items.map((x) => x[0]))}) removed, ${[...new Set(items.map((x) => x[2].split(" (")[0].split(" from ")[0]))].join("; ")}`))) : null),
    topic("Groups and momentum",
      h("p", {}, "Advanced economies follow the IMF World Economic Outlook list, with the ECB counted as advanced; every other holder is emerging or developing."),
      h("p", {}, `A purchase is a month with an increase of at least ${BUY_T} t. “Started buying again” means a purchase in a holder's last 6 reported months after none in the 12 before; “stopped” means none in the last 6 after at least 3 in the 12 before.`),
      h("p", {}, `Breadth counts holders whose reported gold changed by at least ${BREADTH_T} t over the 12 months to each month, each holder from its own figures. Concentration is the two biggest buyers' share of gross buying (every holder with a 12-month increase, added up); it is left out where gross buying is under 25 t, since then any two buyers are nearly all of it.`)),
    topic("Updates and alerts",
      h("p", {}, "When the daily job finds new or revised IMF figures, spike/changes.py compares them with the previous commit and records the difference in data/changes.json. It recomputes the headline gauge before and after, the same way this page does. If a month enters the totals, the 12-month total crosses your trigger (read as data/journal.json says) or one holder moves 20 t or more in a month (or a past month is revised by 10 t or more), it opens a GitHub issue assigned to the repo owner; GitHub sends the email.")),
    topic("Funds",
      h("p", {}, "The Funds panel is market data, not official reserves, and it comes from two other sources, loaded by your browser when the page opens: SPDR Gold Shares' historical archive (the GLD trust's tonnes of gold, daily) and the CFTC's Commitments of Traders report for COMEX gold (weekly). Neither is copied into this repo; the GLD archive's terms don't allow redistribution. If either source is down, only that chart is missing.")),
    topic("Mine production",
      h("p", {}, "Yearly mine output by country. The two latest years come from the USGS Mineral Commodity Summaries (the newest year is a USGS estimate); a monthly job, separate from the daily IMF job, fetches them and commits data/production_usgs.json when they change. Earlier years, back to 1900, come from Our World in Data, which combines USGS and British Geological Survey figures; your browser loads them, because the BGS keeps copyright in its figures. For the USGS years the page uses only the USGS figures, so smaller producers are grouped as “Other countries”. The share of mine output divides a calendar year's net reported central bank change by world mine production that year.")),
    topic("Gold's share of reserves",
      h("p", {}, "Countries value their gold differently, so the reported dollar values can't be used as they are. This page takes one price per month, the median dollars per ounce across all holders with at least 1 t (it tracks the market price), revalues every holder's gold at it, and replaces the reported gold value inside total reserves with that market value."),
      revalued.length ? h("p", {}, `Holders whose own value is more than 10% off that price, mostly because they use an old official price or historical cost: ${revalued.map((x) => x.name).join(", ")}. The US, for example, values its gold at the statutory $42.22 an ounce.`) : null,
      r ? h("p", {}, `The world line starts in ${mLabel(r.worldSeries[0].i)}, when today's reporters first cover ${pct(COVERAGE_MIN)} of reserves, and ends at ${mLabel(r.complete)}, the latest month that is ${pct(COVERAGE_MIN)} reported.`) : null),
    topic("Your trigger and journal",
      h("p", {}, `data/journal.json is the owner's file: a trigger level (12-month net reported buying, in tonnes) and dated notes. Two settings say how the level is read: "basis" against which figure ("without ${SWING.name}", or "all holders"), and "months" how many complete months in a row below the line count as crossing it. Either keeps one holder's one-month swing from tripping the line: in March 2026 ${SWING.name} alone took the 12-month net below +160 t for a single month. The history chart draws the level as a dashed line and each note as a diamond in its month; the Journal tile lists the notes with the total as it reads now for that time, and the periods below the line. The slider beside the chart only tries a level out: your alerts follow the file. Edit it on GitHub to change any of it.`)),
    priceNote ? topic("Buying and the price", h("p", {}, priceNote)) : null,
    topic("Revisions and who is late",
      h("p", {}, "Every figure that first appeared in data/changes.json is compared with the figure the IMF shows for that holder and month now; a difference of 0.05 t or more, or a withdrawn figure, counts as a revision. The delay a holder's figures usually take is the median gap between a month's end and the day its figure first arrived, so it needs a few filings per holder before it shows. “Filers needed” adds the missing holders in order of activity weight until the next month would reach 90%.")),
    topic("Treasuries and reserve currencies",
      h("p", {}, "Foreign official holdings of US Treasuries come from the US Treasury's TIC “Major Foreign Holders” tables (monthly, US$ billions, attributed to the custodian's country, so Belgium and Luxembourg stand in for others). Treasury bonds and notes are counted at market value (bills at face value), so the total falls when bond prices fall, with no selling at all. Gold added over the same months is shown in tonnes and in dollars, each month's net change at that month's implied price. Reserve currency shares come from the IMF's COFER: the share of foreign exchange reserves whose currency is reported, so gold is not in them. A monthly job fetches both (scripts: spike/fetch_tic.py, spike/fetch_cofer.py; logs: data/fetch_log_tic.csv, data/fetch_log_cofer.csv), separate from the daily gold job.")),
    topic("Reported against the World Gold Council's estimate",
      h("p", {}, "The WGC's Gold Demand Trends estimates total central bank buying each quarter, including purchases not reported by any country, from its own research and trade data. Its figures are typed into data/wgc_central_banks.json by hand from the report pages, each the latest revision found there. “Reported” is this page's sum of monthly net changes over the quarter. The share not in the IMF filings is this page's comparison, one minus reported over estimated, not a WGC figure. It is left as a dash when reported buying is negative or above the estimate (Turkey's sales made a quarter negative; 2017's filings beat the estimate), and it takes in anything the two count differently, Turkey's swings included, as well as holders that publish their gold but are missing from the file read here, such as Uzbekistan.")),
    topic("Reading the headline",
      h("p", {}, "The headline is a level, not a forecast. The line under “Who” says whether its change on the 12 months before is out of the ordinary: a rise or fall bigger than three in four of the year-on-year changes since net buying took hold is “unusual”, anything smaller is “ordinary”."),
      h("p", {}, "In the stack, the two biggest buyers stand at the bottom and everyone else is netted on top, so you can see whether the total would still clear your line without them. The bridge splits the change on a year earlier the same way: the biggest shifts one by one, the rest together."),
      h("p", {}, "A past drop below a line says little about the price or about the next drop: there are only a handful. Decide what you would do below the line before you pick the level."),
      h("p", {}, "Until 25 December 2026 the page said “Speeding up” or “Slowing”, from the last three months scaled to a year. The word changed in 71 of the 202 months after December 2009, and that pace was a worse guide to the next 12 months than the plain average of all the months before (out by 188 t on average against 88 t, tested from 2012), so it is gone from the page and the alerts."),
      h("p", {}, "A rise in the filings can mean more buying or more reporting: the IMF figures can't tell the two apart. The Unfiled section sets them against the World Gold Council's estimate, which can move the other way."),
      h("p", {}, `Gold amounts are in tonnes (1 t ≈ 32,151 fine troy ounces), money in US dollars.`)),
  );
  foldSummary("method", `${$("notes").children.length} topics; sources, scripts and run logs`);
}

/* ---------- Breadth and concentration ---------- */

function renderBreadth(m) {
  const b = m.breadth;
  const now = b.at(-1), then = b.find((p) => p.i === now.i - 12);
  const peak = b.reduce((a, p) => (p.buyers > a.buyers ? p : a), b[0]);
  $("breadth-sub").textContent = `Holders whose gold rose or fell by at least ${BREADTH_T} t over 12 months. ${mLabel(now.i)}: ${now.buyers} adding, ${now.sellers} cutting`
    + (then ? ` (${then.buyers} and ${then.sellers} a year earlier)` : "") + `; most adding at once: ${peak.buyers}, ${mLabel(peak.i)}.`;
  const series = [
    { name: "Adding gold", cls: "", points: b.map((p) => ({ i: p.i, v: p.buyers })) },
    { name: "Cutting gold", cls: "s2", points: b.map((p) => ({ i: p.i, v: p.sellers })) },
  ];
  foldSummary("breadth", `${now.buyers} adding, ${now.sellers} cutting; ${now.top.map((x) => x.d.name).join(" and ")} do ${pct(now.share)} of the buying`);
  $("breadth-legend").replaceChildren(...series.map((sr) => h("span", {}, h("i", { class: sr.cls, "aria-hidden": "true" }), sr.name)));
  multiLineChart($("chart-breadth"), {
    series,
    height: 170,
    fmt: count,
    fmtTick: count,
    label: `Line chart of how many holders added or cut at least ${BREADTH_T} t of gold over 12 months, ${mLabel(b[0].i)} to ${mLabel(now.i)}.`,
    tipExtra: (k) => [{ value: signedCount(b[k].buyers - b[k].sellers), label: "adding minus cutting" }],
  });

  $("concentration-sub").textContent = `Of all gross 12-month buying: ${pct(now.share)} in ${mLabel(now.i)} (${now.top.map((x) => x.d.name).join(" and ")}). The higher it is, the more rests on two holders.`;
  const cs = b.filter((p) => p.gross >= 25); // with almost no buying, any two buyers are "all of it"
  lineChart($("chart-concentration"), {
    points: cs.map((p) => ({ i: p.i, v: p.share, p })),
    height: 150,
    fmtTick: pctTick,
    yMax: 1,
    endLabel: (p) => pct(p.v),
    label: `Line chart of the two biggest buyers' share of gross reported gold buying over 12 months, ${mLabel(cs[0].i)} to ${mLabel(now.i)}. Latest ${pct(now.share)}.`,
    tipRows: (q) => [{ value: pct(q.v), label: "top two's share", key: "line" }, { value: signed(q.p.gross), label: "gross buying" }, "sep",
      ...q.p.top.map((x) => ({ value: signed(x.v), label: x.d.name, key: "buy" }))],
  });
  const decs = b.filter((p) => p.i % 12 === 11 || p === now).reverse();
  $("table-breadth").replaceChildren(tableDetails("Show as a table",
    table("Breadth and concentration of reported buying, at each December and the latest month",
      ["Month", "Adding", "Cutting", "Gross buying", "Top two share", "Top two"],
      decs.map((p) => [mLabel(p.i), count(p.buyers), count(p.sellers), signed(p.gross), pct(p.share), p.top.map((x) => x.d.name).join(", ") || "–"]),
      { scroll: true })));
}

/* ---------- Updates (data/changes.json, written by spike/changes.py) ---------- */

// Did this update take the 12-month total across the trigger? changes.py records both sides against
// the trigger as it stood that day (gauge.*.line, from 2026-12-25; older entries don't have it).
function crossed(e) {
  const a = e.gauge?.after?.line, b = e.gauge?.before?.line;
  if (!a || !b) return null;
  const now = a.below >= a.months, was = b.below >= b.months;
  return now === was ? null : now ? `below your trigger, ${signed(a.t)}` : `back above your trigger, ${signed(a.t)}`;
}

function renderUpdates(changes) {
  const list = (changes || []).slice().reverse();
  if (!list.length) {
    $("updates-sub").textContent = "The daily job records each change it finds in the IMF figures here. None recorded yet.";
    foldSummary("updates", "None recorded yet");
    put("updates-list");
    return;
  }
  const dayStr = (e) => DAY.format(Date.parse(`${e.date}T00:00:00Z`));
  foldSummary("updates", `${plural(list.length, "update")} since ${dayStr(list.at(-1))}, the latest on ${dayStr(list[0])}`);
  $("updates-sub").textContent = `Each time the daily job finds new or revised IMF figures, it records what changed. ${plural(list.length, "update")} since ${DAY.format(Date.parse(`${list.at(-1).date}T00:00:00Z`))}. `
    + "It also opens a GitHub issue, which GitHub emails, when a month enters the totals, the 12-month total crosses your trigger, or a holder moves 20 t or more in a month.";
  const item = (x) => {
    const when = mLabel(idx(x.month));
    if (x.kind === "revised") return h("li", {}, h("span", {}, `${nameOf(x.code)} · ${when}`), h("span", { class: "v" }, `revised ${tonnes(x.was)} → ${tonnes(x.t)}`));
    if (x.kind === "gone") return h("li", {}, h("span", {}, `${nameOf(x.code)} · ${when}`), h("span", { class: "v" }, `withdrawn (was ${tonnes(x.was)})`));
    return h("li", {}, h("span", {}, `${nameOf(x.code)} · ${when}`),
      h("span", { class: "v" }, has(x.move) ? sv(x.move) : "first figure", ` · holds ${tonnes(x.t)}`));
  };
  const card = (e) => {
    const a = e.gauge.after, b = e.gauge.before;
    const shown = e.items.filter((x) => x.kind !== "new" || (has(x.move) && Math.abs(x.move) >= 0.05) || !has(x.move));
    const quiet = e.items.length - shown.length;
    const top = shown.slice(0, 8);
    return h("article", { class: "list-card update" },
      h("h3", {}, DAY.format(Date.parse(`${e.date}T00:00:00Z`))),
      h("p", { class: "update-tags" },
        h("span", { class: "tag" }, plural(e.counts.new, "new figure")),
        e.counts.revised ? h("span", { class: "tag" }, `${e.counts.revised} revised`) : null,
        e.counts.gone ? h("span", { class: "tag" }, `${e.counts.gone} withdrawn`) : null,
        a && b && idx(a.complete) > idx(b.complete) ? h("span", { class: "tag accent" }, `${mLabel(idx(a.complete))} now in the totals`) : null,
        crossed(e) ? h("span", { class: "tag accent" }, crossed(e)) : null),
      a && b ? h("p", { class: "update-gauge" },
        ...(Math.abs(a.r12 - b.r12) < 0.05 ? ["12-month net unchanged at ", sv(a.r12)] : [`12-month net ${signed(b.r12)} → `, sv(a.r12)]),
        ` · totals through ${mLabel(idx(a.complete))}`) : null,
      top.length ? h("ul", {}, top.map(item)) : null,
      shown.length > top.length || quiet ? h("p", { class: "update-more" },
        [shown.length > top.length ? `${plural(shown.length - top.length, "more change")}` : null,
          quiet ? `${plural(quiet, "new figure")} with no change` : null].filter(Boolean).join(" · ")) : null);
  };
  // A day on which nothing moved (every new figure equal to the holder's last, nothing revised or
  // withdrawn, the gauge as it was) says the same thing as the next such day: a run of them is one line.
  const quiet = (e) => e.items.every((x) => x.kind === "new" && has(x.move) && Math.abs(x.move) < 0.05)
    && e.gauge?.after && e.gauge?.before && e.gauge.after.complete === e.gauge.before.complete
    && !crossed(e) && Math.abs(e.gauge.after.r12 - e.gauge.before.r12) < 0.05;
  const groups = [];
  for (const e of list) {
    const g = groups.at(-1);
    if (quiet(e) && g?.quiet) g.entries.push(e); else groups.push({ quiet: quiet(e), entries: [e] });
  }
  const quietCard = (g) => {
    const es = g.entries, a = es[0].gauge.after; // newest first
    const names = [...new Set(es.flatMap((e) => e.items.map((x) => nameOf(x.code))))];
    const when = es.length === 1 ? dayStr(es[0]) : `${dayStr(es.at(-1))} – ${dayStr(es[0])}`;
    const who = names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    return h("article", { class: "list-card update quiet" },
      h("h3", {}, when),
      h("p", { class: "update-gauge" }, `${es.length === 1 ? "Nothing moved" : `${plural(es.length, "update")}, nothing moved`}: ${who} filed the same figure as before. 12-month net unchanged at `, sv(a.r12)));
  };
  const cards = groups.map((g) => (g.quiet ? quietCard(g) : card(g.entries[0])));
  const recent = cards.slice(0, 4), older = cards.slice(4);
  put("updates-list", h("div", { class: "split updates" }, recent),
    older.length ? h("details", { class: "data-table" }, h("summary", {}, `Older updates (${older.length})`), h("div", { class: "split updates" }, older)) : null);
}

/* ---------- Compare holders ---------- */

const CMP_CLS = ["", "s2", "s3"]; // three validated series colors; a fourth fails the colorblind check
function setupCompare(m) {
  const sels = ["cmp-a", "cmp-b", "cmp-c"].map($);
  const ranked = m.holders.slice().sort((a, b) => b.latest - a.latest);
  sels.forEach((sel, k) => {
    if (k) sel.append(h("option", { value: "" }, "None"));
    for (const d of ranked) sel.append(h("option", { value: d.code }, d.name));
  });
  const known = new Set(m.holders.map((d) => d.code));
  const asked = (params.get("cmp") || "").split(",").filter((c) => known.has(c));
  const codes = asked.length ? asked : m.byCountry.slice().sort((a, b) => b.v - a.v).slice(0, 3).map((x) => x.d.code);
  sels.forEach((sel, k) => { sel.value = codes[k] || (k ? "" : ranked[0].code); });
  let mode = params.get("cmode") === "change" ? "change" : "held";
  let years = [0, 5, 10].includes(Number(params.get("crange"))) ? Number(params.get("crange")) : 0;
  const pick = () => [...new Set(sels.map((x) => x.value).filter(Boolean))];
  const draw = () => renderCompare(m, pick(), mode, years);
  const changed = () => { draw(); setParam("cmp", pick().join(",")); };
  for (const sel of sels) sel.addEventListener("change", changed);
  wireSeg("cmp-mode", mode, (v) => { mode = v; draw(); setParam("cmode", v === "change" ? v : null); });
  wireSeg("cmp-range", years, (v) => { years = Number(v); draw(); setParam("crange", v); });
  draw();
  // Put this holder first, keep the other two.
  return (code) => {
    const others = pick().filter((c) => c !== code).slice(0, 2);
    sels.forEach((sel, k) => { sel.value = k ? others[k - 1] || "" : code; });
    changed();
  };
}

function renderCompare(m, codes, mode, years) {
  const ds = codes.map((c) => m.holders.find((d) => d.code === c)).filter(Boolean);
  const lastI = Math.max(...ds.map((d) => d.last));
  const firstI = Math.max(Math.min(...ds.map((d) => d.first)), years ? lastI - years * 12 + 1 : -Infinity);
  const series = ds.map((d, k) => {
    const points = [];
    let base;
    for (let i = firstI; i <= lastI; i++) {
      let v = i > d.last ? null : m.valueAt(d, i) ?? null;
      if (has(v) && mode === "change") { base ??= v; v -= base; }
      points.push({ i, v });
    }
    return { name: d.name, cls: CMP_CLS[k], points, d };
  });
  const lags = ds.filter((d) => d.last < lastI);
  $("cmp-sub").textContent = (mode === "change"
    ? `Change in reported holdings since ${mLabel(firstI)} (or each holder's first report after it), in tonnes.`
    : `Reported holdings in tonnes, ${mLabel(firstI)} to ${mLabel(lastI)}.`)
    + (lags.length ? ` ${lags.map((d) => `${d.name} has reported to ${mLabel(d.last)}`).join("; ")}, so its line ends earlier.` : "");
  $("cmp-legend").replaceChildren(...series.map((sr) => h("span", {}, h("i", { class: sr.cls, "aria-hidden": "true" }), sr.name)));
  foldSummary("compare", `${ds.map((d) => d.name).join(", ")}${mode === "change" ? ", change" : ""} since ${yearOf(firstI)}`);
  const fmt = mode === "change" ? signed : tonnes;
  multiLineChart($("chart-compare"), {
    series,
    height: (W) => (W >= 800 ? 260 : 220),
    fmt,
    label: `Line chart comparing ${ds.map((d) => d.name).join(", ")}: ${mode === "change" ? "change in" : ""} reported gold holdings, ${mLabel(firstI)} to ${mLabel(lastI)}.`,
  });
  const rows = series[0].points.map((p, k) => ({ p, k })).filter(({ p }) => p.i % 12 === 11 || p.i === lastI).reverse();
  $("table-compare").replaceChildren(tableDetails("Show as a table",
    table(`${ds.map((d) => d.name).join(", ")}: ${mode === "change" ? `change since ${mLabel(firstI)}` : "reported holdings"}, at each December and the latest month`,
      ["Month", ...series.map((sr) => sr.name)],
      rows.map(({ p, k }) => [mLabel(p.i), ...series.map((sr) => (has(sr.points[k].v) ? fmt(sr.points[k].v) : "–"))]), { scroll: true })));
}

/* ---------- Funds: GLD holdings and COMEX futures, loaded in the browser ---------- */

// Just enough of a zip reader for an .xlsx file: the central directory, then each entry inflated
// with the browser's own DecompressionStream ("deflate-raw").
function zipEntries(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder();
  let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip file");
  const n = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out = new Map();
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("damaged zip directory");
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const at = dv.getUint32(p + 42, true);
    out.set(dec.decode(u8.subarray(p + 46, p + 46 + nl)), () => {
      const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
      const data = u8.subarray(start, start + size);
      if (method === 0) return Promise.resolve(dec.decode(data));
      if (method !== 8) throw new Error(`unsupported zip method ${method}`);
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    });
    p += 46 + nl + xl + cl;
  }
  return out;
}
const xmlText = (x) => x.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const MON = Object.fromEntries("jan feb mar apr may jun jul aug sep oct nov dec".split(" ").map((x, k) => [x, k]));
function parseDay(x) {
  const t = String(x ?? "").trim();
  const mt = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(t);
  if (mt && mt[2].toLowerCase() in MON) return Date.UTC(Number(mt[3]), MON[mt[2].toLowerCase()], Number(mt[1]));
  const n = Number(t); // an Excel date serial, in case the archive switches to real dates
  return /^\d{5}(\.\d+)?$/.test(t) && n > 30000 && n < 80000 ? Math.round((n - 25569) * DAY_MS) : null;
}

// The GLD archive: a sheet with one row per trading day; the columns are found by their header
// ("Date", "Tonnes of Gold"), not by position. -> [{t, v}] in tonnes, oldest first.
async function readGLD(buf) {
  const zip = zipEntries(buf);
  const shared = zip.has("xl/sharedStrings.xml")
    ? [...(await zip.get("xl/sharedStrings.xml")()).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((x) => xmlText(x[1])) : [];
  for (const [name, read] of zip) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const xml = await read();
    let cols = null;
    const rows = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = {};
      for (const c of row[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const [, col, attrs, inner = ""] = c;
        let v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (/\bt="s"/.test(attrs) && v !== undefined) v = shared[Number(v)];
        else if (/\bt="inlineStr"/.test(attrs)) v = xmlText(inner);
        if (v !== undefined) cells[col] = v;
      }
      if (!cols) {
        const e = Object.entries(cells);
        const date = e.find(([, t]) => /^date$/i.test(String(t).trim()));
        const tn = e.find(([, t]) => /^tonnes/i.test(String(t).trim()));
        if (date && tn) cols = { date: date[0], t: tn[0] };
        continue;
      }
      const t = parseDay(cells[cols.date]), v = Number(cells[cols.t]);
      if (t !== null && Number.isFinite(v) && v > 0) rows.push({ t, v });
    }
    if (rows.length > 100) return rows.sort((a, b) => a.t - b.t);
  }
  throw new Error("no sheet with a Date and a Tonnes column");
}

function readCFTC(rows) {
  const num = (x) => Number(x);
  return rows.map((r) => ({
    t: Date.parse(`${String(r.report_date_as_yyyy_mm_dd).slice(0, 10)}T00:00:00Z`),
    oi: num(r.open_interest_all),
    mm: num(r.m_money_positions_long_all) - num(r.m_money_positions_short_all),
    sd: num(r.swap_positions_long_all) - num(r.swap__positions_short_all),
    pm: num(r.prod_merc_positions_long) - num(r.prod_merc_positions_short),
  })).filter((w) => Number.isFinite(w.t) && [w.oi, w.mm, w.sd, w.pm].every(Number.isFinite)).sort((a, b) => a.t - b.t);
}

// The latest row at or before time t (rows sorted by t).
function rowAt(rows, t) {
  let lo = 0, hi = rows.length - 1, best = null;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (rows[mid].t <= t) { best = rows[mid]; lo = mid + 1; } else hi = mid - 1; }
  return best;
}
// One point per week (the week's last row), for long ranges.
function weekly(rows) {
  const out = [];
  for (const r of rows) {
    const wk = Math.floor((r.t / DAY_MS + 3) / 7); // weeks from Monday
    if (out.length && out.at(-1).wk === wk) out[out.length - 1] = { ...r, wk }; else out.push({ ...r, wk });
  }
  return out;
}
const sinceYears = (rows, years) => (years ? rows.filter((r) => r.t > rows.at(-1).t - years * 365.25 * DAY_MS) : rows);

function renderGLD(rows, years) {
  const last = rows.at(-1);
  const back = (days) => rowAt(rows, last.t - days * DAY_MS);
  const m1 = back(30), y1 = back(365), ytd = rowAt(rows, Date.UTC(new Date(last.t).getUTCFullYear(), 0, 1) - 1);
  const peak = rows.reduce((a, r) => (r.v >= a.v ? r : a), rows[0]);
  put("gld-stats",
    dstat("Holds", tonnes(last.v), DAY.format(last.t)),
    m1 ? dstat("1 month", sv(last.v - m1.v), `since ${DAY.format(m1.t)}`) : null,
    ytd ? dstat("This year", sv(last.v - ytd.v), `since ${DAY.format(ytd.t)}`) : null,
    y1 ? dstat("12 months", sv(last.v - y1.v), `since ${DAY.format(y1.t)}`) : null,
    dstat("Peak", tonnes(peak.v), DAY.format(peak.t)));
  const shown = years === 1 ? sinceYears(rows, 1) : weekly(sinceYears(rows, years));
  const step = years === 1 ? "previous day" : "previous week";
  lineChart($("chart-gld"), {
    points: shown.map((r, k) => ({ i: dayIdx(r.t), v: r.v, t: r.t, prev: shown[k - 1]?.v })),
    height: 240,
    zero: years === 0, // the full history starts near zero anyway; 1Y and 5Y zoom in
    endLabel: (p) => tonnes(p.v),
    tipTitle: (p) => DAY.format(p.t),
    label: `Line chart of gold held by the SPDR Gold Trust, ${DAY.format(shown[0].t)} to ${DAY.format(last.t)}. Latest ${tonnes(last.v)}.`,
    tipRows: (p) => [{ value: tonnes(p.v), label: "in the trust", key: "line" },
      ...(has(p.prev) ? [{ value: signed(p.v - p.prev), label: `vs ${step}` }] : [])],
  });
  $("gld-note").textContent = "The largest gold ETF. Its holdings rise when investors buy shares faster than they sell them, and fall the other way: a daily read of Western investment demand. "
    + "Source: SPDR Gold Shares historical archive, fetched by your browser.";
}

function renderCFTC(weeks, years) {
  const last = weeks.at(-1);
  const toT = (c) => c * CONTRACT_T;
  const prev4 = rowAt(weeks, last.t - 28 * DAY_MS);
  const lower = weeks.filter((w) => w.mm < last.mm).length / weeks.length;
  put("cftc-stats",
    dstat("Managed money, net long", tonnes(toT(last.mm)), `${NF0.format(last.mm)} contracts · ${DAY.format(last.t)}`),
    prev4 ? dstat("4 weeks", sv(toT(last.mm - prev4.mm)), `since ${DAY.format(prev4.t)}`) : null,
    dstat("Versus history", `Higher than ${pct(lower)}`, `of weeks since ${yearOf(dayIdx(weeks[0].t))}`),
    dstat("Share of open interest", pct1(last.mm / last.oi), `${NF0.format(last.oi)} contracts open`));
  const shown = sinceYears(weeks, years);
  const series = [
    { name: "Managed money (funds)", cls: "", key: "mm" },
    { name: "Swap dealers (banks)", cls: "s2", key: "sd" },
    { name: "Producers and merchants", cls: "s3", key: "pm" },
  ].map((sr) => ({ ...sr, points: shown.map((w) => ({ i: dayIdx(w.t), v: toT(w[sr.key]), t: w.t })) }));
  $("cftc-legend").replaceChildren(...series.map((sr) => h("span", {}, h("i", { class: sr.cls, "aria-hidden": "true" }), sr.name)));
  multiLineChart($("chart-cftc"), {
    series,
    height: 260,
    tipTitle: (p) => `Week to ${DAY.format(p.t)}`,
    label: `Line chart of net COMEX gold futures positions in tonnes by trader type, ${DAY.format(shown[0].t)} to ${DAY.format(last.t)}.`,
  });
  $("cftc-note").textContent = "Net position = long minus short contracts, converted at 100 troy ounces a contract. Funds (managed money) are usually net long and their swings are the speculative bet; "
    + "banks and producers mostly sit on the other side. Source: CFTC Commitments of Traders, disaggregated futures only, weekly (Tuesday positions, published Friday)"
    + (weeks.fromRepo ? "; from this repo's weekly job (data/cftc_gold.json), which also opens an alert when the funds' position moves a lot." : "; loaded by your browser from the CFTC's API.");
  // The last report of each month, for the table.
  return shown.filter((w, k, a) => k === a.length - 1 || new Date(w.t).getUTCMonth() !== new Date(a[k + 1].t).getUTCMonth()).reverse();
}

async function loadFunds() {
  let gld = null, cftc = null, years = [0, 5, 1].includes(Number(params.get("frange"))) ? Number(params.get("frange")) : 0;
  const fail = (id, what, err) => { $(id).replaceChildren(h("p", { class: "note error" }, `Couldn't load ${what} (${err.message || err}). The rest of the page doesn't depend on it.`)); };
  const drawFutures = () => {
    if (!cftc) return;
    const rows = renderCFTC(cftc, years);
    const gAt = (t) => (gld ? rowAt(gld, t) : null);
    $("table-funds").replaceChildren(tableDetails("Show month ends as a table",
      table("Month-end GLD holdings and net COMEX futures positions, tonnes", ["Week to", "GLD holdings", "Managed money", "Swap dealers", "Producers and merchants"],
        rows.map((w) => [DAY.format(w.t), gAt(w.t) ? tonnes(gAt(w.t).v) : "–", signed(w.mm * CONTRACT_T), signed(w.sd * CONTRACT_T), signed(w.pm * CONTRACT_T)]),
        { scroll: true })));
  };
  const draw = () => { if (gld) renderGLD(gld, years); drawFutures(); };
  wireSeg("funds-range", years, (v) => { years = Number(v); draw(); setParam("frange", v); });
  const [g, c] = await Promise.allSettled([
    (async () => {
      if (typeof DecompressionStream === "undefined") throw new Error("this browser can't unzip the archive");
      const res = await fetch(GLD_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return readGLD(await res.arrayBuffer());
    })(),
    (async () => {
      // The weekly job commits the CFTC data; the live API is the fallback when the file is missing or stale.
      try {
        const f = await getJSON(CFTC_FILE);
        const col = Object.fromEntries(f.columns.map((c, k) => [c, k]));
        const w = f.weeks.map((r) => ({ t: Date.parse(`${r[col.date]}T00:00:00Z`), oi: r[col.open_interest],
          mm: r[col.mm_long] - r[col.mm_short], sd: r[col.swap_long] - r[col.swap_short], pm: r[col.prod_long] - r[col.prod_short] }));
        if (w.length >= 100 && Date.now() - w.at(-1).t < 21 * DAY_MS) return Object.assign(w, { fromRepo: true });
      } catch { /* fall through to the live API */ }
      const res = await fetch(CFTC_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const w = readCFTC(await res.json());
      if (w.length < 100) throw new Error(`only ${w.length} weeks`);
      return w;
    })(),
  ]);
  if (g.status === "fulfilled") gld = g.value; else { fail("chart-gld", "the GLD archive from spdrgoldshares.com", g.reason); put("gld-stats"); }
  if (c.status === "fulfilled") cftc = c.value; else { fail("chart-cftc", "CFTC data from publicreporting.cftc.gov", c.reason); put("cftc-stats"); }
  $("funds-sub").textContent = "Market data, not central banks: what investors and traders hold. The GLD archive is loaded by your browser straight from the source each time the page opens (its terms don't allow storing it here); "
    + "the CFTC positions come from this repo's weekly job, with the CFTC's API as the fallback.";
  draw();
  const gl = gld?.at(-1), gm = gl && rowAt(gld, gl.t - 30 * DAY_MS), cw = cftc?.at(-1);
  const miss = (what) => h("span", { class: "bad-text" }, `${what} didn't load`);
  const held = gl ? [`GLD holds ${tonnes(gl.v)}`, gm ? [" (", sv(gl.v - gm.v), " in a month)"] : null] : null;
  if (cw) {
    const mm = weekly(cftc).map((w) => ({ i: dayIdx(w.t), v: w.mm * CONTRACT_T })), ago = rowAt(cftc, cw.t - 364 * DAY_MS), was = ago && ago.mm * CONTRACT_T;
    setFact("funds", tonnes(Math.abs(cw.mm * CONTRACT_T)), `net ${cw.mm >= 0 ? "long" : "short"} by funds in COMEX gold futures, ${DAY.format(cw.t)}`, mm, { zero: true, from: `${yearOf(mm[0].i)}, ${tonnes(mm[0].v)}`, to: `${yearOf(mm.at(-1).i)}, ${tonnes(mm.at(-1).v)}` });
    foldSummary("funds", `The middle of the range since ${yearOf(mm[0].i)} is ${tonnes(median(mm.map((p) => p.v)))}${has(was) ? `; a year ago it was ${tonnes(was)}` : ""}. `, held || miss("GLD"));
  } else {
    const gw = gl ? weekly(gld).map((w) => ({ i: dayIdx(w.t), v: w.v })) : [];
    setFact("funds", gl ? tonnes(gl.v) : "–", gl ? "of gold in the SPDR Gold Trust (GLD)" : "", gw, gl ? { from: String(yearOf(gw[0].i)), to: String(yearOf(gw.at(-1).i)) } : {});
    foldSummary("funds", gl ? null : [miss("GLD"), "; "], miss("CFTC data"));
  }
}

/* ---------- Mine production ---------- */

// Years -> { y, world, est, by: Map(code -> {v, est}), other }. The USGS file covers the two
// latest years and replaces Our World in Data for those whole years, so a year never mixes the
// two sources (OWID's latest year is an earlier USGS estimate anyway).
function buildProduction(usgs, owid) {
  const years = new Map();
  const yearRow = (y) => years.get(y) || years.set(y, { y, world: null, est: false, by: new Map(), other: null }).get(y);
  const names = new Map();
  if (owid) {
    const ents = new Map(owid.meta.dimensions.entities.values.map((e) => [e.id, e]));
    owid.data.values.forEach((v, k) => {
      const e = ents.get(owid.data.entities[k]);
      if (!e?.code || typeof v !== "number") return;
      names.set(e.code, e.name);
      const yr = yearRow(owid.data.years[k]);
      if (e.code === "OWID_WRL") yr.world = v; else yr.by.set(e.code, { v });
    });
  }
  if (usgs?.production) {
    for (const [y] of usgs.production.WLD || []) years.delete(y);
    for (const [code, rows] of Object.entries(usgs.production)) {
      for (const [y, v, e] of rows) {
        const yr = yearRow(y), est = e === "est";
        if (code === "WLD") { yr.world = v; yr.est = est; } else if (code === "OTH") yr.other = v; else yr.by.set(code, { v, est });
      }
    }
  }
  const list = [...years.values()].filter((yr) => yr.world > 0).sort((a, b) => a.y - b.y);
  if (!list.length) return null;
  return { list, byYear: new Map(list.map((yr) => [yr.y, yr])), latest: list.at(-1), edition: usgs?.edition,
    usgsYears: (usgs?.production?.WLD || []).map(([y]) => y), owid: Boolean(owid),
    name: (code) => NAMES[code] || names.get(code) || code };
}

let WGC = null; // the World Gold Council file, set in main(); the supply tile reads a year from it
let PROD = null; // mine production, once loaded (see loadProduction)
const prodTitle = (yr) => `${yr.y}${yr.est ? " (USGS estimate)" : ""}`;
const mined = (v) => `${NF0.format(v)} t`; // USGS rounds output to tens of tonnes
const producers = (yr) => [...yr.by.entries()].map(([code, x]) => ({ code, ...x })).sort((a, b) => b.v - a.v);

// A holder's reported change over calendar year y: null when it isn't in the IMF data at all.
function cbYear(m, code, y) {
  const d = m.holders.find((x) => x.code === code);
  if (!d) return null;
  let v = 0, any = false;
  for (let i = y * 12; i <= y * 12 + 11; i++) { const c = m.change(d, i); if (c !== undefined) { v += c; any = true; } }
  return { d, v: any ? v : undefined };
}

// For the holder in view: what its country mines, in the latest year that lists it.
function minedStat(m, code) {
  const yr = PROD?.list.findLast((x) => x.by.has(code));
  const v = yr?.by.get(code).v;
  if (!v || v < 1) return null;
  const rank = [...yr.by.values()].filter((x) => x.v > v).length + 1;
  return fact(`Mined at home in ${yr.y}`, mined(v), `${rank === 1 ? "the largest" : `${ordinal(rank)} largest`} producer${yr.by.get(code).est ? ", USGS estimate" : ""}`);
}

function renderSupply(m, p, owidErr) {
  const latest = p.latest;
  const cbOf = new Map(m.years.filter((y) => !y.partial).map((y) => [y.i, y]));
  const share = p.list.filter((yr) => cbOf.has(yr.y)).map((yr) => ({ i: yr.y, v: cbOf.get(yr.y).v / yr.world, cb: cbOf.get(yr.y).v, yr }));
  const lastS = share.at(-1);
  const peak = share.reduce((a, x) => (x.v > a.v ? x : a), share[0]);
  const back10 = p.byYear.get(latest.y - 10);
  const tops = producers(latest);
  const growth = back10 ? latest.world / back10.world - 1 : null;

  const low = share.reduce((a, x) => (x.v < a.v ? x : a), share[0]);
  $("supply-sub").textContent = "Gold mined each year, worldwide and by country, next to what central banks reported adding. Mine output changes slowly"
    + (share.length >= 5 ? `; reported central bank buying has not. It has ranged from ${low.v < 0 ? `net selling of ${pct(-low.v)}` : pct(low.v)} of it (${low.i}) to net buying of ${pct(peak.v)} (${peak.i}).` : ".");
  put("supply-stats",
    dstat(`Mined worldwide, ${latest.y}`, mined(latest.world), latest.est ? "USGS estimate" : "USGS"),
    back10 ? dstat(`Versus ${back10.y}`, delta(growth, `${pct(Math.abs(growth))}`, 0.005), `${mined(back10.world)} then`) : null,
    lastS ? dstat(`Central banks, ${lastS.i}`, sv(lastS.cb), `reported net, ${pct(lastS.v)} of mine output`) : null,
    share.length >= 5 ? dstat("Highest share", pct(peak.v), `${peak.i}: ${signed(peak.cb)} of ${mined(peak.yr.world)}`) : null,
    tops[0] ? dstat("Largest producer", p.name(tops[0].code), `${mined(tops[0].v)}, ${pct(tops[0].v / latest.world)} of the world's`) : null);

  // The WGC's estimate of all buying that year, where there is one: the filings are only part of it.
  const est = lastS && WGC?.annual?.[lastS.i]?.[0];
  setFact("supply", lastS ? pct(lastS.v) : mined(latest.world), lastS ? `filed ${lastS.v < 0 ? "selling" : "buying"}, as a share of the gold mined in ${lastS.i}` : `mined worldwide in ${latest.y}`, [],
    lastS ? { pic: mineIngots(lastS.v, Number.isFinite(est) ? est / lastS.yr.world : null) } : {});
  foldSummary("supply", lastS ? `${whole(lastS.cb)} filed, ${mined(lastS.yr.world)} mined.${Number.isFinite(est) ? ` By the World Gold Council's estimate it was ${pct(est / lastS.yr.world)}: the dark ingots` : ""}` : null);

  if (share.length) {
    $("supply-share-sub").textContent = `Net reported central bank buying in each calendar year divided by world mine production that year, ${share[0].i} to ${lastS.i}. `
      + "Below zero, central banks were net sellers. Reported buying only: the World Gold Council's estimate of all central bank buying (over 1,000 t a year in 2022–24) would be about a third of mine output."
      + (cbOf.has(latest.y + 1) ? ` Years after ${latest.y} wait for the USGS figures.` : "");
    columnChart($("chart-supply-share"), {
      bars: share.map((x) => ({ i: x.i, v: x.v, x })),
      axis: "years",
      height: 220,
      fmtTick: pctTick,
      label: `Column chart of reported central bank net gold buying as a share of world mine production, ${share[0].i} to ${lastS.i}. Latest ${pct(lastS.v)}.`,
      tipTitle: (b) => prodTitle(b.x.yr),
      tipRows: (b) => [
        { value: pct1(b.v), label: "of mine output", key: b.v >= 0 ? "buy" : "sell" },
        "sep",
        { value: signed(b.x.cb), label: "central banks, net reported" },
        { value: mined(b.x.yr.world), label: "mined worldwide" },
      ],
    });
  }

  const wp = p.list.map((yr) => ({ i: yr.y * 12, v: yr.world, yr }));
  $("supply-world-sub").textContent = `Tonnes a year, ${wp[0].yr.y} to ${latest.y}. The tooltip names the largest producers each year.`;
  lineChart($("chart-supply-world"), {
    points: wp,
    height: 220,
    endLabel: (q) => mined(q.v),
    tipTitle: (q) => prodTitle(q.yr),
    label: `Line chart of world gold mine production per year, ${wp[0].yr.y} to ${latest.y}. Latest ${mined(latest.world)}.`,
    tipRows: (q) => [{ value: mined(q.v), label: "mined worldwide", key: "line" },
      ...producers(q.yr).slice(0, 3).map((x) => ({ value: mined(x.v), label: p.name(x.code) }))],
  });

  // Largest producers, and what their own central bank reported doing that year.
  const cbLine = (code) => {
    const cb = cbYear(m, code, latest.y);
    if (!cb) return { value: "–", label: "central bank not in the IMF data" };
    if (cb.v === undefined) return { value: "–", label: `central bank, no ${latest.y} report` };
    return { value: signed(cb.v), label: `central bank, ${latest.y}`, key: { pos: "buy", neg: "sell" }[tone(cb.v)] };
  };
  // "Other countries" stays out of the chart (one 1,000 t bar would flatten every country) and
  // goes in the table.
  const rows = tops.slice(0, 15).map((x) => ({ name: p.name(x.code), v: x.v, x }));
  $("producers-h").textContent = `Largest producers in ${latest.y}`;
  $("producers-sub").textContent = `Tonnes mined${latest.est ? " (USGS estimates)" : ""}`
    + (latest.other ? `; all other countries together mined ${mined(latest.other)} (${pct(latest.other / latest.world)} of the world's).` : ".")
    + " Hover a bar for what that country's central bank reported in the same year: some buy local mine output (Kazakhstan's has first refusal on it), most don't.";
  hbarChart($("chart-producers"), {
    rows,
    neutral: true,
    fmt: mined,
    label: `Bar chart of gold mine production by country in ${latest.y}. Largest: ${rows[0].name}, ${mined(rows[0].v)}.`,
    tipRows: (r) => [{ value: mined(r.v), label: "mined" }, { value: pct1(r.v / latest.world), label: "of world output" },
      "sep", cbLine(r.x.code)],
  });
  if (latest.other) rows.push({ name: "Other countries", v: latest.other, x: null }); // table only
  $("table-producers").replaceChildren(tableDetails("Show producers as a table",
    table(`Largest gold producers in ${latest.y} and their central banks' reported change that year`,
      ["Producer", `Mined ${latest.y}`, "Share of world", back10 ? `Change since ${back10.y}` : "Change", `Central bank ${latest.y}`, "Central bank vs mined"],
      [...rows.map((r) => {
        const old = r.x ? back10?.by.get(r.x.code)?.v : back10?.other;
        const cb = r.x ? cbYear(m, r.x.code, latest.y) : null;
        const cbv = cb?.v;
        return [r.name, mined(r.v), pct1(r.v / latest.world), old === undefined || old === null ? "–" : sv(r.v - old),
          !r.x ? "–" : !cb ? "not in IMF data" : cbv === undefined ? "–" : sv(cbv),
          cbv === undefined ? "–" : pct(cbv / r.v)];
      }), ["World", mined(latest.world), "100.0%", back10 ? sv(latest.world - back10.world) : "–", lastS?.i === latest.y ? sv(lastS.cb) : "–",
        lastS?.i === latest.y ? pct(lastS.v) : "–"]])));

  const owidNote = owidErr ? ` Our World in Data didn't load (${owidErr.message || owidErr}), so only the USGS years are shown.` : "";
  $("supply-note").classList.toggle("error", Boolean(owidErr));
  $("supply-note").replaceChildren(h("span", {},
    `Mine output only: recycled gold, roughly a quarter of yearly supply, is not in these figures. Sources: USGS Mineral Commodity Summaries ${p.edition ?? ""} for ${p.usgsYears.join(" and ") || "the latest years"} (in this repo); `
    + `earlier years from Our World in Data (USGS and British Geological Survey figures), loaded by your browser. The World Gold Council's supply figures run higher, as it estimates more small-scale mining.${owidNote}`));
  $("table-supply").replaceChildren(tableDetails("Show years as a table",
    table("World gold mine production and reported central bank net buying per year", ["Year", "Mined worldwide", "Central banks, net reported", "Share of mine output"],
      p.list.slice().reverse().map((yr) => {
        const cb = cbOf.get(yr.y);
        return [prodTitle(yr), tonnes(yr.world), cb ? sv(cb.v) : "–", cb ? pct1(cb.v / yr.world) : "–"];
      }), { scroll: true })));
}

async function loadProduction(m, r) {
  const owidJSON = async (kind) => {
    const res = await fetch(`${OWID_PROD}.${kind}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const [u, o] = await Promise.allSettled([
    getJSON(PRODUCTION_URL),
    Promise.all([owidJSON("data"), owidJSON("metadata")]).then(([data, meta]) => {
      if (!data.values?.length || !meta.dimensions?.entities?.values) throw new Error("unexpected format");
      return { data, meta };
    }),
  ]);
  const p = buildProduction(u.status === "fulfilled" ? u.value : null, o.status === "fulfilled" ? o.value : null);
  if (!p) {
    put("supply-stats");
    const sub = $("supply-sub");
    sub.textContent = `Couldn't load mine production (${PRODUCTION_URL}: ${u.reason?.message || "no data"}; Our World in Data: ${o.reason?.message || "no data"}). The rest of the page doesn't depend on it.`;
    sub.classList.add("error");
    setFact("supply", "–", "");
    foldSummary("supply", h("span", { class: "bad-text" }, "Couldn't load mine production"));
    return;
  }
  PROD = p;
  renderSupply(m, p, o.status === "rejected" ? o.reason : null);
  const sel = $("country-select");
  if (sel.value) renderCountry(m, r, sel.value); // adds "Mined in …" to the holder in view
}

/* ---------- Boot ---------- */

/* ---------- Your trigger and journal (data/journal.json, edited by hand) ---------- */

let JOURNAL = null; // set in main() before anything draws
const JOURNAL_EDIT = "https://github.com/Vasuki8/gold-tracker/edit/main/data/journal.json";
const dayOf = (iso) => Date.parse(`${iso}T00:00:00Z`);
const journalEntries = () => (JOURNAL?.entries || []).filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date || "") && e.text)
  .map((e) => ({ ...e, i: idx(e.date.slice(0, 7)) })).sort((a, b) => a.date.localeCompare(b.date));

// journal.json's trigger.placeholder is true until the owner sets a level of their own; until then
// the page says so wherever the level appears, so a starting value isn't read as a decision.
const triggerIsPlaceholder = () => JOURNAL?.trigger?.placeholder === true;

// How the trigger is read, from journal.json: trigger.basis "without Turkey" reads it against the
// 12-month net without SWING (anything else, or no basis, against all holders), and trigger.months is
// how many complete months in a row below the line count as crossing it (default 1). Turkey alone
// took the 12-month net to +155 t in Mar 2026, below a +160 t line, for one month (+230 t without it).
function triggerRule() {
  const tr = JOURNAL?.trigger;
  if (!Number.isFinite(tr?.t)) return null;
  const ex = String(tr.basis || "").trim().toLowerCase() === `without ${SWING.name.toLowerCase()}`;
  const months = Number.isInteger(tr.months) && tr.months >= 1 ? tr.months : 1;
  return { t: tr.t, ex, months, basis: ex ? `without ${SWING.name}` : "all holders" };
}

// The trigger's series and its runs below the line, oldest first. A run counts as a crossing once it
// lasts rule.months; `cur` is the run the latest month is in, if any.
function triggerRuns(m, rule) {
  const pts = m.rolling12.map((p) => ({ i: p.i, v: rule.ex ? p.x : p.v }));
  const runs = [];
  for (const p of pts) {
    if (p.v >= rule.t) continue;
    const last = runs.at(-1);
    if (last && last.to === p.i - 1) { last.to = p.i; if (p.v < last.low.v) last.low = p; } else runs.push({ from: p.i, to: p.i, low: p });
  }
  for (const x of runs) { x.n = x.to - x.from + 1; x.counts = x.n >= rule.months; }
  const now = pts.at(-1);
  const cur = runs.length && runs.at(-1).to === now.i ? runs.at(-1) : null;
  return { pts, runs, now, cur };
}

// Gold's implied price a year after the 12-month total went below the line, each earlier time. The
// run the data opens in (net selling since before 2000) never crossed the line, so it isn't a case.
function afterCrossing(m, r, rule, runs) {
  const price = new Map((r?.price || []).map((p) => [p.i, p.v]));
  return runs.filter((x) => x.counts && x.from > m.rolling12[0].i).map((x) => {
    const at = x.from + rule.months - 1, a = price.get(at), b = price.get(at + 12);
    return { from: x.from, chg: a && b ? b / a - 1 : null };
  });
}

function renderJournal(m, j, r) {
  const sec = $("journal");
  const rule = triggerRule();
  if (!j || !rule) { sec.hidden = true; return; }
  const t = rule.t;
  const { pts: all, runs, now, cur } = triggerRuns(m, rule);
  const lastRun = cur ? runs.at(-2) : runs.at(-1);
  const since = m.turn ?? all[0].i;
  const recent = all.filter((p) => p.i >= since);
  const belowRecent = recent.filter((p) => p.v < t).length;
  const basis = `12-month net reported buying, ${rule.basis}`;
  const counting = rule.months > 1 ? `; ${rule.months} complete months in a row below it count as crossing it` : "";
  $("journal-sub").textContent = `Your line: ${signed(t)} of ${basis}${counting}${j.trigger.set ? `, set ${DAY.format(dayOf(j.trigger.set))}` : ""}${triggerIsPlaceholder() ? " (a placeholder)" : ""}. ${j.trigger.why || ""}`;
  const nowText = !cur ? `${tonnes(now.v - t)} above the line`
    : cur.counts ? `below the line since ${mLabel(cur.from)}` : `below it ${cur.n} of the ${rule.months} months that count`;
  put("journal-stats",
    dstat("Your trigger", signed(t), `${triggerIsPlaceholder() ? "placeholder · " : ""}${basis}`),
    dstat("Gauge now", signed(now.v), `${rule.ex ? `without ${SWING.name} · ` : ""}${nowText}`),
    dstat("Last time below", lastRun ? (lastRun.from === lastRun.to ? mLabel(lastRun.from) : mRange(lastRun.from, lastRun.to)) : "never", lastRun ? `${plural(lastRun.n, "month")}, low ${signed(lastRun.low.v)}${lastRun.counts ? "" : ", too short to count"}` : `since ${mLabel(all[0].i)}`),
    dstat("Months below the line", `${belowRecent} of ${recent.length}`, `since ${mLabel(since)}`));
  const r12 = new Map(m.rolling12.map((p) => [p.i, p]));
  const entries = journalEntries().reverse();
  foldSummary("journal", `Trigger ${signed(t)}${triggerIsPlaceholder() ? " (placeholder)" : ""}, read ${rule.basis}: `,
    cur ? `▼ ${nowText}` : `▲ ${tonnes(now.v - t)} above`,
    `. ${cap(plural(entries.length, "entry", "entries"))}, and what followed each earlier drop`);
  put("journal-list", entries.length ? h("ul", { class: "journal" }, entries.map((e) => {
    const at = Math.min(e.i, m.complete); // the gauge as the data reads now, at the latest complete month then
    return h("li", {},
      h("p", { class: "journal-when" }, DAY.format(dayOf(e.date)), r12.has(at) ? h("span", { class: "muted" }, ` · 12-month net to ${mLabel(at)}: ${signed(r12.get(at).v)} (${signed(r12.get(at).x)} without ${SWING.name})`) : null),
      h("p", {}, e.text));
  })) : h("p", { class: "note" }, "No entries yet."));
  $("journal-note").replaceChildren("To change the trigger or add an entry, edit ", h("a", { href: JOURNAL_EDIT }, "data/journal.json"),
    ` on GitHub: a date and a sentence per entry. "basis" picks the figure the line is read against ("without ${SWING.name}" or "all holders"), "months" how many months in a row below it count. `,
    triggerIsPlaceholder() ? "Once you set your own level, delete its line \"placeholder\": true." : null);
  const after = afterCrossing(m, r, rule, runs), known = after.filter((x) => x.chg !== null), up = known.filter((x) => x.chg > 0).length;
  if (known.length) $("journal-note").prepend(`The line is a prompt to look again, not a price signal: a year after the ${plural(known.length, "earlier drop")} below it, gold was higher ${up} of ${plural(known.length, "time")}. `);
  const later = new Map(after.map((x) => [x.from, x.chg]));
  const cols = ["From", "To", "Months", "Lowest", "Gold a year later", ...(rule.months > 1 ? ["Counts"] : [])];
  put("table-journal", runs.length ? tableDetails("Show the periods below the line as a table",
    table(`Periods when the 12-month net ${rule.basis} was below your trigger (${signed(t)})`, cols,
      runs.slice().reverse().map((x) => [mLabel(x.from), x.to === now.i ? `${mLabel(x.to)} (now)` : mLabel(x.to), count(x.n), sv(x.low.v), has(later.get(x.from)) ? `${later.get(x.from) > 0 ? "+" : ""}${pct(later.get(x.from))}` : "–",
        ...(rule.months > 1 ? [x.counts ? "yes" : "too short"] : [])]))) : null);
}

/* ---------- Buying and the price (one finding, told in Method) ---------- */

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
function pearson(xs, ys) {
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let k = 0; k < xs.length; k++) { const dx = xs[k] - mx, dy = ys[k] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}
const rho2 = (v) => `${v >= 0 ? "+" : MINUS}${Math.abs(v).toFixed(2)}`;

// Does reported buying follow the price? Each complete month since net buying took hold: the
// implied price's move that month against the month's net reported change. The answer has been
// "no" for as long as the data runs, so it is a sentence in Method, not a section of charts.
function priceLink(m, r) {
  const price = new Map((r?.price || []).map((p) => [p.i, p.v]));
  if (!price.size) return null;
  const start = Math.max(m.turn ?? m.first + 12, Math.min(...price.keys()) + 1);
  const pts = [];
  for (let i = start; i <= m.complete; i++) {
    if (!price.has(i) || !price.has(i - 1)) continue;
    pts.push({ x: price.get(i) / price.get(i - 1) - 1, y: m.months.get(i).net });
  }
  if (pts.length < 24) return null;
  const rho = pearson(pts.map((p) => p.x), pts.map((p) => p.y));
  const avg = (test) => { const inb = pts.filter((p) => test(p.x)); return { n: inb.length, v: mean(inb.map((p) => p.y)) }; };
  return { start, n: pts.length, rho, fell: avg((x) => x <= -0.03), rose: avg((x) => x >= 0.03) };
}

function priceLinkText(m, r) {
  const k = priceLink(m, r);
  if (!k) return null;
  const strength = Math.abs(k.rho) < 0.15 ? "essentially none" : Math.abs(k.rho) < 0.3 ? "weak" : "noticeable";
  const sharp = k.fell.n >= 5 && k.rose.n >= 5
    ? (Math.abs(k.fell.v - k.rose.v) < 5
      ? ` Average buying was about the same in months the price fell more than 3% (${signed(k.fell.v)}, ${plural(k.fell.n, "month")}) as in months it rose more than 3% (${signed(k.rose.v)}, ${plural(k.rose.n, "month")}).`
      : ` In months the price fell more than 3% the average was ${signed(k.fell.v)} (${plural(k.fell.n, "month")}); in months it rose more than 3%, ${signed(k.rose.v)} (${plural(k.rose.n, "month")}).`)
    : "";
  const lead = Math.abs(k.rho) < 0.3 ? "Reported buying doesn't follow the gold price." : `Reported buying has tended to move ${k.rho > 0 ? "with" : "against"} the gold price.`;
  return `${lead} The correlation between a month's net reported change and the implied price's move that month is ${rho2(k.rho)} (Pearson, ${plural(k.n, "month")}, ${mLabel(k.start)} to ${mLabel(m.complete)}): ${strength}.${sharp}`;
}

/* ---------- Data quality: revisions and the reporting calendar (data/changes.json) ---------- */

const monthEnd = (key) => { const i = idx(key) + 1; return Date.UTC(yearOf(i), i % 12, 1) - DAY_MS; };
const median = (a) => { if (!a.length) return undefined; const q = a.slice().sort((x, y) => x - y), k = q.length >> 1; return q.length % 2 ? q[k] : (q[k - 1] + q[k]) / 2; };
const emptyChart = (el, text) => { el.chartObserver?.disconnect(); el.replaceChildren(text ? h("p", { class: "note" }, text) : null); };

function renderQuality(m, changes, log) {
  const entries = (changes || []).filter((e) => e.date).slice().sort((a, b) => a.date.localeCompare(b.date));
  const byCode = new Map(m.holders.map((d) => [d.code, d]));
  // Every figure that arrived since the log began, against what the IMF shows for it now; every
  // revision the job recorded; and how long after month end each holder's figures tend to arrive.
  const firstPrint = new Map(), events = [], lags = new Map();
  for (const e of entries) {
    for (const x of e.items || []) {
      if (x.kind === "new") {
        const key = `${x.code}|${x.month}`;
        if (!firstPrint.has(key)) firstPrint.set(key, { code: x.code, month: x.month, t: x.t, date: e.date });
        const lag = Math.round((dayOf(e.date) - monthEnd(x.month)) / DAY_MS);
        if (lag >= 0 && lag < 400) lags.set(x.code, [...(lags.get(x.code) || []), lag]);
      } else if (x.kind === "revised") events.push({ code: x.code, month: x.month, was: x.was, t: x.t, date: e.date });
    }
  }
  const drift = [...firstPrint.values()].map((f) => {
    const now = byCode.get(f.code)?.s.get(idx(f.month));
    return { ...f, now, d: now === undefined ? undefined : now - f.t };
  });
  const revised = drift.filter((x) => x.d === undefined || Math.abs(x.d) >= 0.05);
  const sized = revised.filter((x) => x.d !== undefined).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const sizes = sized.map((x) => Math.abs(x.d));
  const since = entries[0]?.date;
  // Too few figures to say anything about revisions: one line, no tiles or chart of zeros.
  const enough = drift.length >= REVISIONS_MIN;
  $("revisions-body").hidden = !enough;
  if (!enough) {
    $("revisions-sub").textContent = entries.length
      ? `Measuring since ${DAY.format(dayOf(since))}: ${plural(drift.length, "figure")} tracked so far, ${revised.length} revised or withdrawn. The tiles and chart appear once ${REVISIONS_MIN} figures have been tracked.`
      : "The daily job hasn't recorded an update yet, so there is nothing to compare. This fills in as figures arrive and get revised.";
  }
  if (enough) $("revisions-sub").textContent = entries.length
    ? `Every figure that arrived since ${DAY.format(dayOf(since))} is compared with what the IMF shows for it now: ${plural(drift.length, "figure")} tracked, ${revised.length} later revised or withdrawn. `
      + (sizes.length ? `Typical revision ${tonnes(median(sizes))}; largest ${sv(sized[0].d).textContent} (${nameOf(sized[0].code)}, ${mLabel(idx(sized[0].month))}). ` : "")
      + "Revisions say how far to trust the newest month before it has settled."
    : "The daily job hasn't recorded an update yet, so there is nothing to compare. This fills in as figures arrive and get revised.";
  put("revisions-stats",
    dstat("Figures tracked", count(drift.length), since ? `since ${DAY.format(dayOf(since))}` : "none yet"),
    dstat("Revised since first print", drift.length ? `${count(revised.length)} (${pct(revised.length / drift.length)})` : "–", "by 0.05 t or more, or withdrawn"),
    dstat("Typical revision", sizes.length ? tonnes(median(sizes)) : "–", "median size"),
    dstat("Revision events", count(events.length), "older figures included"));
  const top = sized.slice(0, 10).map((x) => ({ name: `${nameOf(x.code)} · ${mLabel(idx(x.month))}`, v: x.d, x }));
  if (top.length) {
    hbarChart($("chart-revisions"), { rows: top, label: "Bar chart of the largest revisions since first print, tonnes.",
      tipRows: (q) => [{ value: sv(q.v).textContent, label: "since first print", key: q.v >= 0 ? "buy" : "sell" },
        { value: tonnes(q.x.t), label: `first print, ${DAY.format(dayOf(q.x.date))}` }, { value: tonnes(q.x.now), label: "now" }] });
  } else emptyChart($("chart-revisions"), "None of these figures has been revised since.");
  put("table-revisions", events.length ? tableDetails("Show revision events as a table",
    table("Revisions recorded by the daily job", ["Recorded", "Holder", "Month", "Was", "Now", "Change"],
      events.slice().reverse().map((x) => [DAY.format(dayOf(x.date)), nameOf(x.code), mLabel(idx(x.month)), tonnes(x.was), tonnes(x.t), sv(x.t - x.was)]), { scroll: true })) : null); // put(), not replaceChildren(): a bare null would print as "null"

  // The calendar: who still has to file for the next month to count, and how late each usually is.
  const { active, totalA, next, missing, need } = nextToComplete(m);
  const c = checksInfo(log);
  put("checks-stats", c ? [
    dstat("Daily checks", `${c.passed} of ${c.runs} passed`, "runs logged in data/fetch_log.csv"),
    dstat("Last run", `${c.age} ago`, `${DAY.format(c.lastT)}, ${c.hhmm} UTC, ${c.result}`),
    dstat("Days with no run", count(c.missed.length), c.missed.length ? c.missed.slice(-3).map((t) => DAY.format(t)).join(", ") : `due daily at 06:23 UTC, ${RUN_GRACE_H} h grace`),
  ] : dstat("Daily checks", "–", "no run log found"));
  foldSummary("quality",
    next === null ? `Every month to ${mLabel(m.newest)} is complete` : `${mLabel(next)} is ${pct(m.months.get(next).coverage)} reported${need.length ? `, waiting on ${need.slice(0, 2).map((d) => d.name).join(" and ")}${need.length > 2 ? " and others" : ""}` : ""}`,
    c ? ["; daily checks ", h("span", { class: c.ok ? null : "bad-text" }, `${c.passed} of ${c.runs} passed`)] : null);
  const typical = (code) => median(lags.get(code) || []);
  const allLags = [...lags.values()].flat();
  const behind = active.filter((d) => m.newest - d.last >= 2).length;
  $("calendar-sub").textContent = next === null
    ? `Every month up to ${mLabel(m.newest)} is complete.`
    : `${mLabel(next)} is ${pct(m.months.get(next).coverage)} reported by activity weight and needs ${pct(COVERAGE_MIN)} to enter the totals. `
      + (need.length ? `${need.map((d) => d.name).join(", ")} ${need.length === 1 ? "alone would" : "together would"} take it over the line; ` : "")
      + `${plural(missing.length, "active holder")} still to file. Weights are each holder's buying and selling over its own last 12 months, so the US (which never changes) weighs nothing and Turkey weighs a lot.`;
  put("calendar-stats",
    dstat("Next month to complete", next === null ? "–" : mLabel(next), next === null ? "all months complete" : `${pct(m.months.get(next).coverage)} reported`),
    dstat("Filers needed", next === null ? "–" : count(need.length), need.length ? need.slice(0, 3).map((d) => d.name).join(", ") : "the line is reached"),
    dstat("Holders 2+ months behind", count(behind), `of ${active.length} active`),
    dstat("Typical delay", allLags.length ? `${Math.round(median(allLags))} days` : "learning",
      allLags.length ? `after month end · ${plural(allLags.length, "filing")} seen${allLags.length < 10 ? ", too few to trust yet" : ""}` : "measured as filings arrive"));
  if (missing.length) {
    // Holders with no activity weight can't move the month over the line, so they stay in the table only.
    hbarChart($("chart-calendar"), { rows: missing.filter((d) => d.activity / totalA >= 0.0005).slice(0, 12).map((d) => ({ name: d.name, v: d.activity / totalA, d })), neutral: true, fmt: pct1,
      label: `Bar chart of the activity weight of holders that have not yet reported ${mLabel(next)}.`,
      tipRows: (q) => [{ value: pct1(q.v), label: "share of activity weight" }, { value: mLabel(q.d.last), label: "latest report" },
        ...(typical(q.d.code) !== undefined ? [{ value: `${Math.round(typical(q.d.code))} days`, label: "usual delay after month end" }] : [])] });
  } else emptyChart($("chart-calendar"));
  $("table-calendar").replaceChildren(tableDetails("Show every active holder as a table",
    table(`Active holders (reported within ${STALE_MONTHS} months of ${mLabel(m.newest)}), by activity weight`,
      ["Holder", "Latest month", "Months behind", "Weight", ...(next === null ? [] : [`Filed ${MONTH_ONLY.format(asDate(next))}?`]), "Usual delay"],
      active.slice().sort((a, b) => b.activity - a.activity).map((d) => [d.name, mLabel(d.last), count(m.newest - d.last), pct1(d.activity / totalA),
        ...(next === null ? [] : [d.s.has(next) ? "yes" : "–"]), typical(d.code) !== undefined ? `${Math.round(typical(d.code))} days` : "–"]), { scroll: true })));
}

/* ---------- Gold against the dollar: US Treasuries (TIC) and reserve currencies (COFER) ---------- */

const bn = (v) => usdMn(v * 1000); // TIC values are US$ billions
const bnTick = (v) => (v === 0 ? "0" : `$${(v / 1000).toLocaleString("en", { maximumFractionDigits: 1 })} tn`);
const signedBn = (v) => `${isZero(v) ? "" : v > 0 ? "+" : MINUS}$${NF0.format(Math.abs(v))} bn`;
const qIdx = (q) => Number(q.slice(0, 4)) * 12 + Number(q.slice(-1)) * 3 - 1; // "2026-Q2" -> its last month
const qName = (q) => q.replace("-", " ");

function renderDollar(m, r, tic, cofer) {
  const sec = $("dollar");
  const tm = (tic?.months || []).filter((x) => Number.isFinite(x[1])).map(([k, off, tot]) => ({ i: idx(k), v: off, tot }));
  const cq = (cofer?.quarters || []).filter((x) => Number.isFinite(x[1]?.USD)).map(([q, d]) => ({ q, i: qIdx(q), ...d }));
  if (tm.length < 24 && cq.length < 8) { sec.hidden = true; return; }
  const stats = [];
  // Gold reported over the same months, in tonnes and in dollars: each month's net change at that
  // month's implied price, so it reads against a dollar figure like the Treasury holdings.
  const priceAt = new Map((r?.price || []).map((p) => [p.i, p.v]));
  const goldBn = (from, to) => {
    let v = 0;
    for (let i = from; i <= to; i++) {
      if (!priceAt.has(i)) return null;
      v += (m.months.get(i)?.net ?? 0) * OZ_PER_TONNE * priceAt.get(i) / 1e9;
    }
    return v;
  };
  const goldOver = (from, to) => {
    if (to > m.complete || from < m.first) return null;
    const usdV = goldBn(from, to);
    return `${signed(m.sumNet(from, to))}${usdV === null ? "" : ` (${signedBn(usdV)})`}`;
  };
  const to12 = (i) => (i <= m.complete ? goldBn(i - 11, i) : null);
  if (tm.length >= 24) {
    const last = tm.at(-1), ago = tm.find((p) => p.i === last.i - 12), peak = tm.reduce((a, p) => (p.v >= a.v ? p : a), tm[0]);
    const freeze = tm.find((p) => p.i === idx("2022-02"));
    const d12 = ago ? last.v - ago.v : null;
    const g12 = goldOver(last.i - 11, last.i), gFreeze = freeze ? goldOver(freeze.i + 1, last.i) : null;
    // The peak is in the chart's caption below, so it takes no tile of its own.
    stats.push(dstat("US Treasuries, foreign official", bn(last.v), `${mLabel(last.i)} · ${pct(last.v / last.tot)} of all foreign-held`),
      d12 !== null ? dstat("12 months", h("span", { class: tone(d12, 0.5) }, `${arrow(d12, 0.5)} ${signedBn(d12)}`), g12 ? `gold reported ${g12} over the same months` : null) : null,
      freeze ? dstat("Since Feb 2022", h("span", { class: tone(last.v - freeze.v, 0.5) }, `${arrow(last.v - freeze.v, 0.5)} ${signedBn(last.v - freeze.v)}`), `at market value, so partly lower bond prices${gFreeze ? `; gold reported ${gFreeze}` : ""}`) : null);
    $("treasuries-sub").textContent = `What foreign central banks, finance ministries and sovereign funds hold in US Treasury securities, ${mLabel(tm[0].i)} to ${mLabel(last.i)} (US Treasury TIC data, attributed by custodian country). `
      + `Peak ${bn(peak.v)} in ${mLabel(peak.i)}; ${bn(last.v)} now. TIC counts Treasury bonds and notes at market value, so part of the fall since Russia's reserves were frozen in Feb 2022 is the 2022 drop in bond prices, not selling. Gold reported over the same months is in tonnes and, at each month's price, in dollars.`;
    lineChart($("chart-treasuries"), {
      points: tm, height: 240, fmtTick: bnTick, endLabel: (p) => bn(p.v),
      label: `Line chart of foreign official holdings of US Treasury securities, ${mLabel(tm[0].i)} to ${mLabel(last.i)}. Latest ${bn(last.v)}.`,
      tipRows: (p) => [{ value: bn(p.v), label: "foreign official", key: "line" }, { value: bn(p.tot), label: "all foreign holders" }, { value: pct(p.v / p.tot), label: "official share" }],
    });
    const byI = new Map(tm.map((p) => [p.i, p.v]));
    const chg = tm.filter((p) => byI.has(p.i - 12)).map((p) => ({ i: p.i, v: p.v - byI.get(p.i - 12) }));
    columnChart($("chart-treasuries-change"), {
      bars: chg, height: 200, fmtTick: tickText,
      label: `Column chart of the 12-month change in foreign official holdings of US Treasuries, US$ billions, ${mLabel(chg[0].i)} to ${mLabel(chg.at(-1).i)}.`,
      tipRows: (b) => [{ value: signedBn(b.v), label: "12-month change", key: b.v >= 0 ? "buy" : "sell" },
        ...(goldOver(b.i - 11, b.i) ? [{ value: goldOver(b.i - 11, b.i), label: "gold reported, same 12 months" }] : [])],
    });
  } else $("treasuries-block").hidden = true;
  // The table's gold column keeps tonnes only; its dollars are in the tiles and the tooltips.
  const goldT = (from, to) => (to <= m.complete && from >= m.first ? signed(m.sumNet(from, to)) : null);
  if (cq.length >= 8) {
    const last = cq.at(-1), first = cq[0];
    // One quarter-on-year move is noise beside the 27-year one, so only the long view gets a tile.
    stats.push(dstat("US dollar share of FX reserves", pct1(last.USD / 100), `${qName(last.q)} · IMF COFER`),
      dstat(`Since ${qName(first.q)}`, pts((last.USD - first.USD) / 100), `from ${pct1(first.USD / 100)} · euro ${pct1(last.EUR / 100)}, renminbi ${pct1((last.CNY || 0) / 100)}`));
    if (r?.worldSeries?.length) {
      const g = r.worldSeries.at(-1);
      stats.push(dstat("Gold share of total reserves", pct1(g.v), `${mLabel(g.i)} · this page; COFER counts currencies only`));
    }
    $("cofer-sub").textContent = `Which currencies the world's foreign exchange reserves are held in, ${qName(first.q)} to ${qName(last.q)} (IMF COFER, shares of the reserves whose currency is reported; gold is not part of it). `
      + `The dollar: ${pct1(first.USD / 100)} then, ${pct1(last.USD / 100)} now. The euro took ${pts((last.EUR - first.EUR) / 100)} of that; the rest went to smaller currencies. `
      + "Gold sits outside COFER, so this chart can't show the move into it; the gold-in-reserves tile does.";
    const series = [
      { name: "US dollar", cls: "", key: "USD" },
      { name: "Euro", cls: "s2", key: "EUR" },
      { name: "All other currencies", cls: "s3", key: null },
    ].map((sr) => ({ ...sr, points: cq.map((p) => ({ i: p.i, v: (sr.key ? p[sr.key] : 100 - p.USD - p.EUR) / 100, q: p.q })) }));
    $("cofer-legend").replaceChildren(...series.map((sr) => h("span", {}, h("i", { class: sr.cls, "aria-hidden": "true" }), sr.name)));
    multiLineChart($("chart-cofer"), {
      series, height: 260, fmt: pct1, fmtTick: pctTick,
      tipTitle: (p) => qName(p.q),
      label: `Line chart of the US dollar, euro and other currencies' shares of world foreign exchange reserves, ${qName(first.q)} to ${qName(last.q)}.`,
      tipExtra: (k) => [{ value: pct1((cq[k].CNY || 0) / 100), label: "of which renminbi" },
        ...(Number.isFinite(cq[k].allocated) ? [{ value: bn(cq[k].allocated), label: "allocated reserves" }] : [])],
    });
  } else $("cofer-block").hidden = true;
  put("dollar-stats", stats);
  const tl = tm.at(-1), tAgo = tl && tm.find((p) => p.i === tl.i - 12), cl = cq.at(-1);
  const share = cq.length >= 8 ? `the dollar is ${pct(cl.USD / 100)} of currency reserves, from ${pct(cq[0].USD / 100)} in ${yearOf(cq[0].i)}` : null;
  if (tm.length >= 24) {
    const gb = to12(tl.i);
    setFact("dollar", bn(tl.v), `of US Treasuries with foreign officials, ${mLabel(tl.i)}`, tm, { zero: true, from: `${yearOf(tm[0].i)}, ${bn(tm[0].v)}`, to: `${yearOf(tl.i)}, ${bn(tl.v)}` });
    foldSummary("dollar", tAgo ? `${arrow(tl.v - tAgo.v, 0.5)} ${signedBn(tl.v - tAgo.v)} in a year, partly bond prices${has(gb) ? `; gold filed, ${signedBn(gb)}` : ""}. ` : null, share && cap(share));
  } else {
    setFact("dollar", pct1(cl.USD / 100), `of the world's currency reserves are in US dollars, ${qName(cl.q)}`, cq.map((p) => ({ i: p.i, v: p.USD })), { zero: true, from: `${yearOf(cq[0].i)}, ${pct(cq[0].USD / 100)}`, to: `${yearOf(cl.i)}, ${pct(cl.USD / 100)}` });
    foldSummary("dollar", "Treasury holdings didn't load");
  }
  const years = [...new Set([...tm.map((p) => yearOf(p.i)), ...cq.map((p) => yearOf(p.i))])].sort((a, b) => b - a);
  const byI = new Map(tm.map((p) => [p.i, p.v]));
  const rows = years.map((y) => {
    const t = tm.findLast((p) => yearOf(p.i) === y), c = cq.findLast((p) => yearOf(p.i) === y);
    return [String(y), t ? `${MONTH_ONLY.format(asDate(t.i))}: ${bn(t.v)}` : "–", t && byI.has(t.i - 12) ? signedBn(t.v - byI.get(t.i - 12)) : "–",
      c ? pct1(c.USD / 100) : "–", c ? pct1(c.EUR / 100) : "–", c && c.CNY != null ? pct1(c.CNY / 100) : "–", (t && goldT(t.i - 11, t.i)) || "–"];
  });
  $("table-dollar").replaceChildren(tableDetails("Show year ends as a table",
    table("Foreign official US Treasury holdings, reserve currency shares and reported gold buying, at each year's latest figure",
      ["Year", "Treasuries, foreign official", "12-month change", "US dollar share", "Euro share", "Renminbi share", "Gold reported, 12 months"], rows, { scroll: true })));
}

/* ---------- Unfiled: the World Gold Council's estimate against the filings ---------- */

// "The filings miss six tonnes in ten", from the share of the estimate that is in no filing.
function missText(u) {
  const n = Math.round(u * 10);
  if (n <= 0) return "The filings catch nearly all of the buying";
  if (n >= 10) return "The filings miss nearly all of the buying";
  return `The filings miss ${n === 5 ? "half of what is bought" : `${WORDS[n]} ${n === 1 ? "tonne" : "tonnes"} in ten`}`;
}

function renderUnfiled(m, wgc) {
  const c = wgcCompare(m, wgc);
  if (!c.qs.length && !c.ys.length) {
    $("unreported").hidden = true;
    for (const a of document.querySelectorAll('.nav a[href="#unreported"]')) a.hidden = true;
    return;
  }
  const u = c.now && unfiledShare(c.now.est, c.now.rep), when = c.now ? mFull(c.last4.at(-1).i) : "";
  $("unreported-h").textContent = has(u) && c.now ? missText(u) : "The filings are not the whole story";
  const sw = c.now ? m.sumSwing(c.last4[0].i - 2, c.last4.at(-1).i) : 0;
  $("unreported-sub").textContent = c.now
    ? `In the four quarters to ${when} the World Gold Council estimates central banks bought ${whole(c.now.est)}. The filings read here show ${whole(c.now.rep)}`
      + `, ${SWING.name}'s ${whole(sw)} included. The gap is this page's comparison, not a Council figure.`
    : "The World Gold Council estimates all central bank buying, including purchases no country reports.";

  // One ingot per tonne of the estimate, filled from the left with what was filed.
  const showWall = c.now && has(u);
  $("chart-wall").hidden = $("wall-key").hidden = !showWall;
  if (showWall) {
    const all = Math.round(c.now.est), filed = Math.round(c.now.rep);
    mountChart($("chart-wall"), (W) => {
      const rows = W < 620 ? 22 : 16, cols = Math.ceil(all / rows), px = W / cols, py = px * 0.71, H = rows * py + 2;
      let gold = "", dark = "";
      for (let k = 0; k < all; k++) {
        const d = ingot(Math.floor(k / rows) * px + px * 0.05, H - 1 - (k % rows) * py, px * 0.9, py * 0.8);
        if (k < filed) gold += d; else dark += d;
      }
      return s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${all} ingots, one for each tonne central banks are estimated to have bought: ${filed} are in the filings, ${all - filed} are not.` },
        s("path", { d: dark, class: "ingot night" }), s("path", { d: gold, class: "ingot b1" }));
    });
    put("wall-key", h("span", {}, h("strong", {}, bare(filed)), "filed with the IMF"), h("span", {}, h("strong", {}, bare(all - filed)), "estimated, but not in the filings"));
  }
  renderQuarters(m, wgc, c);
}

function renderQuarters(m, wgc, c) {
  const { qs, ys } = c;
  $("quarters-legend").replaceChildren(h("span", {}, h("i", { class: "est", "aria-hidden": "true" }), "Estimated in all"),
    h("span", {}, h("i", { class: "box", "aria-hidden": "true" }), "Filed with the IMF"), h("span", {}, h("i", { class: "sell", "aria-hidden": "true" }), "Filed, net selling"));
  if (qs.length >= 4) {
    mountChart($("chart-quarters"), (W, tip) => {
      const H = W >= 500 ? 230 : 200, M = { t: 10, r: 6, b: 30, l: 50 }, pw = W - M.l - M.r, ph = H - M.t - M.b, band = pw / qs.length, bw = Math.min(44, band * 0.74);
      const vs = qs.flatMap((x) => [x.v, x.rep ?? 0]), yt = niceTicks(Math.min(0, ...vs), Math.max(0, ...vs), 4), Y = (v) => M.t + ph - ((v - yt.lo) / (yt.hi - yt.lo)) * ph;
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Column chart of quarterly central bank gold buying, the World Gold Council's estimate and the part filed with the IMF, ${qName(qs[0].q)} to ${qName(qs.at(-1).q)}.` });
      yGrid(svg, yt, Y, M.l, M.l + pw, tickSigned);
      qs.forEach((x, k) => {
        const cx = M.l + band * (k + 0.5), a = cx - bw / 2, b = cx - bw * 0.32, y = Number(x.q.slice(0, 4));
        svg.append(s("path", { d: vbarPath(a, Y(0), Y(x.v), bw, 2), class: "est" }));
        if (x.rep) svg.append(s("path", { d: vbarPath(b, Y(0), Y(x.rep), bw * 0.64, 2), class: `bar ${x.rep >= 0 ? "buy" : "sell"}` }));
        if (x.q.endsWith("Q1") || (k === 0 && !qs.slice(1, 3).some((q) => q.q.endsWith("Q1")))) svg.append(s("text", { x: a, y: H - 10, class: "tick" }, String(y)));
      });
      svg.append(s("line", { x1: M.l, x2: M.l + pw, y1: Y(0), y2: Y(0), class: "baseline" }));
      hoverLayer(svg, {
        positions: qs.map((_, k) => M.l + band * (k + 0.5)),
        show(k) {
          const x = qs[k];
          fillTip(tip, qName(x.q), [{ value: signed(x.v), label: "estimated in all", key: "est" },
            x.rep === null ? { value: "–", label: "quarter not complete in the filings" } : { value: signed(x.rep), label: "filed", key: x.rep >= 0 ? "buy" : "sell" },
            ...(x.rep === null ? [] : [{ value: unfiledText(x.v, x.rep), label: "not in the filings" }])]);
          placeTip(tip, $("chart-quarters"), M.l + band * (k + 0.5), Y(Math.max(x.v, x.rep ?? 0)));
        },
        hide() { tip.hidden = true; },
      });
      return svg;
    });
  } else emptyChart($("chart-quarters"));

  const last = c.both.at(-1);
  foldSummary("quarters", last ? `${qName(last.q)}: ${whole(last.v)} estimated, ${whole(last.rep)} filed` : null,
    c.agree ? `${last ? ". " : ""}The two moved the same way in ${c.agree.n} of ${c.agree.of} years` : null);
  put("quarters-text",
    c.agree ? h("p", {}, `Year to year the estimate and the filings moved the same way in ${c.agree.n} of ${c.agree.of} years, so neither stands in for the other.`) : null,
    h("p", {}, "A share is given only where the filings lie between zero and the estimate. Net selling in a quarter, or filings above the estimate, would make it meaningless: those show a dash in the table."),
    h("p", {}, "The gap is not all secret buying. It takes in anything the two count differently, and holders that publish their gold but aren't in the IMF file, such as Uzbekistan."),
    h("p", {}, `The Council revises past quarters, sometimes by a lot. Its figures are typed in by hand from Gold Demand Trends${wgc?.entered ? `, last on ${DAY.format(dayOf(wgc.entered))}` : ""}: `,
      h("a", { href: "https://github.com/Vasuki8/gold-tracker/edit/main/data/wgc_central_banks.json" }, "edit the file"), " after each quarterly report."));
  const row = (x, name) => [name, signed(x.v), x.rep === null ? "–" : signed(x.rep), x.rep === null ? "–" : unfiledText(x.v, x.rep), x.from];
  const cols = ["WGC estimate", "Filed", "Not in the filings", "WGC figure from"];
  put("table-unreported",
    qs.length ? tableDetails("Show quarters as a table", table("Quarterly central bank buying: WGC estimate vs filed with the IMF, tonnes", ["Quarter", ...cols], qs.slice().reverse().map((x) => row(x, qName(x.q))), { scroll: true })) : null,
    ys.length ? tableDetails("Show years as a table", table("Yearly central bank buying: WGC estimate vs filed with the IMF, tonnes", ["Year", ...cols], ys.slice().reverse().map((x) => row(x, String(x.y))))) : null);
}

/* ---------- Context: one number and one line each, the full section inside ---------- */

// The tile's face: its number, what the number is, and the series behind it from first to last (or
// a picture of its own).
function setFact(id, num, what, points = [], { from = "", to = "", gold = false, zero = false, pic = null } = {}) {
  $(`${id}-num`).textContent = num;
  $(`${id}-what`).textContent = what;
  if (pic) { put(`${id}-pic`, pic); return; }
  if (points.length < 2) { put(`${id}-pic`); return; }
  const W = 300, H = 58, vs = points.map((p) => p.v), lo = Math.min(...vs, zero ? 0 : Infinity), hi = Math.max(...vs), x0 = points[0].i, x1 = points.at(-1).i;
  const X = (i) => ((i - x0) / (x1 - x0)) * W, Y = (v) => H - 3 - ((v - lo) / (hi - lo || 1)) * (H - 6);
  put(`${id}-pic`, s("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", "aria-hidden": "true" },
    zero && lo < 0 ? s("path", { d: `M0 ${Y(0)}H${W}`, class: "gridline", "vector-effect": "non-scaling-stroke" }) : null,
    s("path", { d: points.map((p, k) => `${k ? "L" : "M"}${X(p.i).toFixed(1)} ${Y(p.v).toFixed(1)}`).join(""), class: `spk${gold ? " gold" : ""}`, "vector-effect": "non-scaling-stroke" })),
  h("span", { class: "ends" }, h("span", {}, from), h("span", {}, to)));
}

// A year's mine output as 100 ingots: what central banks filed buying, what the World Gold Council
// estimates on top of that, and the rest.
function mineIngots(share, est) {
  const paths = { b1: "", out: "", night: "", steel: "" };
  const filed = Math.round(Math.abs(share) * 100), all = Math.max(filed, Math.round((est ?? 0) * 100));
  for (let k = 0; k < 100; k++) paths[k < filed ? (share < 0 ? "out" : "b1") : k < all ? "night" : "steel"] += ingot(Math.floor(k / 5) * 15 + 0.7, 57 - (k % 5) * 11.4, 13.6, 9.4);
  return s("svg", { viewBox: "0 0 300 58", role: "img", "aria-label": `Of 100 ingots mined, ${filed} are ${share < 0 ? "sales" : "purchases"} filed by central banks${all > filed ? ` and ${all - filed} more are estimated` : ""}` },
    Object.entries(paths).map(([key, d]) => (d ? s("path", { d, class: `ingot ${key}` }) : null)));
}

/* ---------- Record: what changed, the daily check, the journal ---------- */

// The last few updates that moved something, one line each; the full log is a tile below.
function renderLately(changes) {
  const rows = [];
  for (const e of (changes || []).filter((x) => x.date).slice().reverse()) {
    const a = e.gauge?.after, b = e.gauge?.before;
    const moves = (e.items || []).map((x) => ({ x, v: x.kind === "revised" ? x.t - x.was : x.kind === "gone" ? -x.was : x.move }))
      .filter((y) => has(y.v) && Math.abs(y.v) >= 0.05).sort((p, q) => Math.abs(q.v) - Math.abs(p.v));
    const bits = [];
    if (a && b && idx(a.complete) > idx(b.complete)) bits.push(`${mLabel(idx(a.complete))} entered the totals: ${whole(a.r12)} over 12 months, all holders`);
    if (crossed(e)) bits.push(crossed(e));
    if (moves.length) {
      bits.push(moves.slice(0, 2).map(({ x, v }) => `${nameOf(x.code)} ${x.kind === "revised" ? "revised by " : x.kind === "gone" ? "withdrew a figure, " : ""}${signed(v)} for ${MONTH_ONLY.format(asDate(idx(x.month)))}`).join(", ")
        + (moves.length > 2 ? ` and ${moves.length - 2} more` : ""));
    }
    if (bits.length) rows.push([e.date, cap(bits.join(". "))]);
    if (rows.length === 5) break;
  }
  const DM = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
  put("lately", rows.length ? rows.map(([d, t]) => h("li", {}, h("time", { datetime: d }, DM.format(dayOf(d))), h("span", {}, t))) : h("li", {}, h("span", {}, "–"), h("span", {}, "No change recorded yet.")));
}

const CHECK_SHOWN = 60; // days in the row of ingots

// One ingot per day: solid when the job ran and passed, hollow when it never ran or failed.
function renderCheck(log, now = Date.now()) {
  const c = checksInfo(log, now);
  if (!c) { put("check-days"); $("check-text").textContent = "No run log found, so there is nothing to show."; return; }
  const good = new Set(log.filter((x) => x.result === "pass").map((x) => x.run_at_utc.slice(0, 10)));
  const ran = new Set(log.map((x) => x.run_at_utc.slice(0, 10)));
  const start = dayOf(log[0].run_at_utc.slice(0, 10)), days = [];
  for (let t = start; t <= now; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (ran.has(day)) days.push({ t, ok: good.has(day) }); else if (c.missed.includes(t)) days.push({ t, ok: false });
  }
  const shown = days.slice(-CHECK_SHOWN), across = 20, rows = Math.ceil(shown.length / across);
  let gold = "", out = "";
  shown.forEach((d, k) => { const p = ingot((k % across) * 17 + 1, Math.floor(k / across) * 15 + 12, 14, 9.5); if (d.ok) gold += p; else out += p; });
  const bad = days.filter((d) => !d.ok);
  put("check-days", s("svg", { viewBox: `0 0 ${across * 17} ${rows * 15}`, role: "img", "aria-label": `${days.length} days, ${bad.length} of them without a check that passed` },
    gold ? s("path", { d: gold, class: "ingot b1" }) : null, out ? s("path", { d: out, class: "ingot out" }) : null));
  const failed = c.runs - c.passed, names = c.missed.slice(-3).map((t) => DAY.format(t));
  $("check-text").textContent = `Checked on ${days.length - bad.length} of ${plural(days.length, "day")} since ${DAY.format(start)}${shown.length < days.length ? ` (the last ${shown.length} shown)` : ""}; `
    + `${failed ? `${failed} of ${c.runs} runs failed` : `all ${plural(c.runs, "run")} passed`}. `
    + (c.missed.length ? `No run on ${and(names)}${c.missed.length > names.length ? ` and ${plural(c.missed.length - names.length, "earlier day")}` : ""}. Each run reads the full series, so the next one catches up. ` : "")
    + `Last check ${c.age} ago.`;
}

function renderJournalLatest(m, j) {
  $("journal-latest").hidden = !j;
  if (!j) return;
  const e = journalEntries().at(-1);
  if (!e) { put("journal-last", h("p", { class: "sub" }, "No entries yet. Write down what you decided and why, so the next crossing has something to be read against.")); return; }
  const p = m.rolling12.at(-1);
  put("journal-last", h("div", {}, h("p", { class: "small" }, `${DAY.format(dayOf(e.date))}. The total is now ${whole(p.v)}, all holders (${whole(p.x)} without ${SWING.name}).`), h("p", {}, e.text)));
}

/* ---------- The header: mark the section in view ---------- */

// The section being read is the last one whose top has passed the upper third of the window; at the
// bottom of the page it is the last one. A click marks its target at once and holds it until the
// reader scrolls by hand, since a short last section can't reach the top.
function scrollSpy() {
  const links = [...document.querySelectorAll(".nav a")].filter((a) => !a.hidden);
  const bands = links.map((a) => document.getElementById(a.getAttribute("href").slice(1)));
  let held = false, queued = false;
  const mark = (k) => links.forEach((a, j) => (j === k ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
  const update = () => {
    queued = false;
    if (held) return;
    const end = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    mark(end && scrollY > 0 ? bands.length - 1 : Math.max(0, bands.findLastIndex((b) => b.getBoundingClientRect().top <= innerHeight / 3)));
  };
  const soon = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  addEventListener("scroll", soon, { passive: true });
  addEventListener("resize", soon);
  links.forEach((a, k) => a.addEventListener("click", () => { mark(k); held = true; }));
  for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(type, (ev) => { if (!ev.target.closest?.(".nav")) held = false; }, { passive: true });
  update();
}

/* ---------- Loading ---------- */

async function getJSON(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// data/fetch_log.csv -> [{run_at_utc, result, ...}]; the daily job's own record of its runs.
async function getLog(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const [head, ...rows] = (await res.text()).trim().split(/\r?\n/);
  const keys = head.split(",");
  return rows.filter(Boolean).map((line) => Object.fromEntries(line.split(",").map((v, k) => [keys[k], v])));
}

async function main() {
  // Before anything draws: on a phone the line tester starts closed.
  if (!matchMedia("(min-width: 721px)").matches) for (const d of document.querySelectorAll("details[data-open-wide]")) d.open = false;
  let raw, rr = null, log = null, changes = null, journal = null, tic = null, cofer = null, wgc = null;
  try {
    [raw, rr, log, changes, journal, tic, cofer, wgc] = await Promise.all([getJSON(DATA_URL), getJSON(RESERVES_URL).catch(() => null),
      getLog("data/fetch_log.csv").catch(() => null), getJSON(CHANGES_URL).catch(() => null), getJSON(JOURNAL_URL).catch(() => null),
      getJSON(TIC_URL).catch(() => null), getJSON(COFER_URL).catch(() => null), getJSON(WGC_URL).catch(() => null)]);
  } catch (err) {
    const f = $("status");
    f.textContent = `Couldn't load ${DATA_URL} (${err.message}). If you opened this file directly, serve the folder over HTTP instead.`;
    f.classList.add("error");
    return;
  }
  $("status").hidden = true;
  $("main").hidden = false; // before drawing: charts measure their containers
  const m = buildModel(raw);
  const r = buildReserves(rr, m);
  JOURNAL = journal;
  WGC = wgc;

  // The view opens as a link asks (?basis=, ?view=, ?range=), else on the figure the trigger is read against.
  const own = triggerRule(), opens = own ? own.ex : false;
  VIEW.x = params.get("basis") === "without" ? true : params.get("basis") === "all" ? false : opens;
  VIEW.line = own ? own.t : null;
  VIEW.view = params.get("view") === "year" || location.hash === "#years" ? "year" : "total";
  VIEW.years = [5, 10].includes(Number(params.get("range"))) ? Number(params.get("range")) : 0;

  const sel = $("country-select");
  for (const d of m.holders.slice().sort((a, b) => b.latest - a.latest)) {
    // A stale holder's figure can be years old (Croatia's is from 2001): its month goes in the label.
    sel.append(h("option", { value: d.code }, `${d.name}${d.stale ? `, ${mLabel(d.last)}` : ""}`));
  }
  const topBuyer = m.byCountry.slice().sort((a, b) => b.v - a.v)[0];
  const defaultHolder = topBuyer ? topBuyer.d.code : m.holders[0].code;
  const motion = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  const select = (code, scroll) => {
    sel.value = code;
    renderCountry(m, r, code);
    setParam("holder", code === defaultHolder ? null : code);
    // On a wide screen the holder panel sits beside the racks, so only scroll when it is out of view.
    if (scroll) $("country").scrollIntoView({ behavior: motion(), block: "nearest" });
  };
  sel.addEventListener("change", () => select(sel.value, false));
  const asked = params.get("holder");
  sel.value = m.holders.some((d) => d.code === asked) ? asked : defaultHolder;

  // Everything the basis switch redraws: the level, the history, what moved the total, the racks.
  const drawBasis = () => { renderLevel(m, wgc); renderHistory(m, r); renderMoved(m); renderRacks(m, select); };
  drawBasis();
  wireSeg("basis", VIEW.x ? "x" : "v", (v) => { VIEW.x = v === "x"; drawBasis(); setParam("basis", VIEW.x === opens ? null : VIEW.x ? "without" : "all"); });
  wireSeg("trend-view", VIEW.view, (v) => { VIEW.view = v; renderHistory(m, r); setParam("view", v === "year" ? v : null); });
  wireSeg("trend-range", VIEW.years, (v) => { VIEW.years = Number(v); renderHistory(m, r); setParam("range", v); });
  wireSeg("racks-sort", VIEW.sort, (v) => { VIEW.sort = v; renderRacks(m, select); });
  wireTester(m, r);

  renderHealth(checksInfo(log));
  renderJournal(m, journal, r);
  renderJournalLatest(m, journal);
  renderUnfiled(m, wgc);
  renderMonthly(m);
  renderLately(changes);
  renderCheck(log);
  renderUpdates(changes);
  renderQuality(m, changes, log);
  renderGroups(m);
  renderMomentum(m, select);
  renderBreadth(m);
  if (r && r.worldSeries.length) renderShare(m, r);
  else $("reserves").hidden = true;
  renderDollar(m, r, tic, cofer);
  renderBoard(m, r, select);
  select(sel.value, false);
  const compareWith = setupCompare(m);
  $("country-compare").addEventListener("click", () => {
    compareWith(sel.value);
    openFold("compare");
    $("compare").scrollIntoView({ behavior: motion(), block: "start" });
  });
  renderNotes(m, r);
  scrollSpy();
  // Any in-page link to a closed tile opens it, and so does a #tile in a shared link or typed in the
  // address bar.
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest?.('a[href^="#"]');
    if (a) openFold(a.getAttribute("href").slice(1));
  });
  addEventListener("hashchange", () => openFold(location.hash.slice(1)));
  // A shared link with #section: the page was empty when the browser tried to jump there.
  const target = location.hash && $(location.hash.slice(1));
  if (target) { openFold(target.id); target.scrollIntoView(); }
  const jumpedTo = scrollY;
  // These two last, and not awaited: other sources must never hold up the IMF sections. Their tiles
  // grow a little when they land, so a reader who jumped below them and hasn't scrolled is put back.
  Promise.allSettled([loadProduction(m, r), loadFunds()]).then(() => {
    if (target && Math.abs(scrollY - jumpedTo) < 2) target.scrollIntoView();
  });
}

main();
