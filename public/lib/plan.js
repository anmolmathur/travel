// Trip planning: a request for a future journey, the route options suggested for it, booking links, and its status
// once journeys are logged against it. Shared by the server and the browser.
import { hav, estDur, MODE_INFO, MODES } from "./core.js";

export const PRIORITIES = { balanced: "Balanced", cheapest: "Cheapest", fastest: "Fastest", comfort: "Most comfortable" };
export const CABINS = { economy: "Economy", premium: "Premium economy", business: "Business", first: "First" };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const date = v => (ISO.test(str(v, 10)) ? str(v, 10) : "");

// Major hubs, so a city's main airport is picked first (Tokyo: NRT/HND before smaller fields).
const HUBS = ("LHR CDG JFK NRT HND DXB SIN BKK HKG FRA AMS IST DOH LAX ORD SFO SYD MEL YYZ ICN PEK PVG KUL DEL BOM BLR MAA CCU HYD COK GOI AMD PNQ " +
  "MAD BCN FCO MXP ZRH VIE MUC CPH ARN OSL HEL DUB BRU LIS ATH CAI JNB CPT NBO AUH MCT RUH JED BAH KWI TLV EWR IAD MIA ATL DFW SEA BOS YVR MEX GRU EZE " +
  "SCL LIM BOG CMB KTM DAC MLE SGN HAN MNL CGK DPS AKL PER BNE TPE KIX CTS LGW STN ORY EDI MAN GVA NCE PRG BUD WAW").split(" ");

/** "Paris (Roissy-en-France, Val-d'Oise)" -> "Paris". */
export const shortCity = c => String(c || "").replace(/\s*\(.*?\)\s*/g, " ").trim();

/**
 * Find a place the owner typed: an airport code, or a city with airports. Returns { code, city, cc, others } where
 * others are the city's other airports (London: LHR, LGW, STN…), or null when nothing matches.
 */
export function resolvePlace(text, ref, prefer = null) {
  const t = str(text, 80);
  if (!t) return null;
  const up = t.toUpperCase();
  const byCode = ref.ap.get(up);
  if (/^[A-Z]{3}$/.test(up) && byCode) return { code: up, city: shortCity(byCode.city), cc: byCode.cc, others: [] };
  // "Tokyo", "Tokyo, Japan", "Tokyo (NRT)"
  const code = up.match(/\(([A-Z]{3})\)/)?.[1];
  if (code && ref.ap.get(code)) { const a = ref.ap.get(code); return { code, city: shortCity(a.city), cc: a.cc, others: [] }; }
  const [cityPart, countryPart] = t.split(",").map(x => x.replace(/\(.*?\)/g, "").trim().toLowerCase());
  let hits = [...ref.ap.values()].filter(a => shortCity(a.city).toLowerCase() === cityPart || a.name.toLowerCase() === cityPart);
  if (countryPart) { const inC = hits.filter(a => (ref.countries[a.cc]?.[0] || "").toLowerCase() === countryPart || a.cc.toLowerCase() === countryPart); if (inC.length) hits = inC; }
  if (!hits.length) return null;
  // Several places share a name (London UK and London, Ontario). Rank: airports the owner has used, then the
  // country where the name has the most airports, then well-known hubs, then "International", then the shorter name.
  const perCc = hits.reduce((m, a) => m.set(a.cc, (m.get(a.cc) || 0) + 1), new Map());
  const hub = c => { const i = HUBS.indexOf(c); return i < 0 ? 999 : i; };
  const used = c => (prefer && prefer.has(c) ? 0 : 1);
  hits.sort((a, b) => used(a.code) - used(b.code) || perCc.get(b.cc) - perCc.get(a.cc) || hub(a.code) - hub(b.code)
    || Number(/international/i.test(b.name)) - Number(/international/i.test(a.name)) || a.name.length - b.name.length);
  hits = hits.filter(a => a.cc === hits[0].cc);
  return { code: hits[0].code, city: shortCity(hits[0].city), cc: hits[0].cc, others: hits.slice(1, 6).map(a => a.code) };
}

/** Tidy a trip request from the form or the API. Returns { plan } or { error }. */
export function cleanPlan(input = {}, { people, ref } = {}) {
  const travellers = (Array.isArray(input.travellers) ? input.travellers : ["me"]).map(x => str(x, 32)).filter(Boolean);
  const modes = (Array.isArray(input.modes) ? input.modes : ["air"]).filter(m => MODES.includes(m));
  const p = {
    title: str(input.title, 60), from: str(input.from, 80), to: str(input.to, 80),
    depart: date(input.depart), return: date(input.return), flexible: Boolean(input.flexible),
    travellers: [...new Set(travellers)], priority: PRIORITIES[input.priority] ? input.priority : "balanced",
    cabin: CABINS[input.cabin] ? input.cabin : "economy", modes: modes.length ? modes : ["air"], notes: str(input.notes, 600),
  };
  if (!p.to) return { error: "Where do you want to go?" };
  if (!p.from) return { error: "Where are you starting from?" };
  if (p.return && p.depart && p.return < p.depart) return { error: "The return date is before the departure." };
  if (people && p.travellers.some(t => !people.has(t))) return { error: "Pick travellers from People." };
  if (!p.travellers.length) p.travellers = ["me"];
  if (ref) {
    const a = resolvePlace(p.from, ref), b = resolvePlace(p.to, ref);
    p.fromCode = a?.code || ""; p.toCode = b?.code || "";
    p.toCc = b?.cc || "";
  }
  if (!p.title) p.title = `${shortCity(ref && p.toCode ? ref.ap.get(p.toCode).city : p.to)}${p.depart ? ` ${p.depart.slice(0, 4)}` : ""}`;
  return { plan: p };
}

const hm = m => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, "0")}`;
const toMin = s => { const m = String(s || "").match(/^(\d{1,3}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : 0; };

/**
 * Check and complete the AI's route options: every leg must join real airports (codes Wander knows), each next leg
 * starts where the last ended; distances and missing durations are filled in. Options that don't hold together are
 * dropped rather than shown wrong.
 */
export function tidyOptions(raw, ref) {
  const out = [];
  for (const o of (Array.isArray(raw) ? raw : []).slice(0, 5)) {
    const legs = [];
    let ok = Array.isArray(o?.legs) && o.legs.length > 0 && o.legs.length <= 6;
    for (const l of ok ? o.legs : []) {
      const mode = MODES.includes(l?.mode) ? l.mode : "air";
      const from = str(l?.from, 3).toUpperCase(), to = str(l?.to, 3).toUpperCase();
      const a = ref.ap.get(from), b = ref.ap.get(to);
      if (!a || !b || from === to) { ok = false; break; }
      if (legs.length && legs[legs.length - 1].to !== from && shortCity(legs[legs.length - 1].toCity) !== shortCity(a.city)) { ok = false; break; }
      const km = Math.round(hav(a, b) * (mode === "air" ? 1 : 1.2));
      const dur = toMin(l?.duration) || estDur(km, mode);
      legs.push({
        mode, from, to, fromCity: shortCity(a.city), toCity: shortCity(b.city), km, duration: hm(dur),
        carriers: (Array.isArray(l?.carriers) ? l.carriers : []).map(c => str(c, 40)).filter(Boolean).slice(0, 4),
        frequency: str(l?.frequency, 80), notes: str(l?.notes, 200),
      });
    }
    if (!ok || !legs.length) continue;
    const legMin = legs.reduce((n, l) => n + toMin(l.duration), 0);
    out.push({
      title: str(o.title, 60) || legs.map(l => l.from).concat(legs.at(-1).to).join(" → "),
      why: str(o.why, 300), legs, km: legs.reduce((n, l) => n + l.km, 0),
      totalTime: toMin(o.totalTime) >= legMin ? str(o.totalTime, 8) : hm(legMin + Math.max(0, legs.length - 1) * 120),
      priceBand: str(o.priceBand, 80), pros: (o.pros || []).map(x => str(x, 120)).filter(Boolean).slice(0, 4),
      cons: (o.cons || []).map(x => str(x, 120)).filter(Boolean).slice(0, 4), bestFor: PRIORITIES[o.bestFor] ? o.bestFor : "",
    });
  }
  return out;
}

const yymmdd = d => d.slice(2).replace(/-/g, "");
const slug = s => shortCity(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** Where to check fares and book: Google Flights and Skyscanner for flights, IRCTC for Indian trains, redBus for buses. */
export function bookingLinks(leg, { depart, ret } = {}) {
  const on = depart || "";
  if (leg.mode === "air") {
    const q = `Flights from ${leg.from} to ${leg.to}${on ? ` on ${on}` : ""}${ret ? ` returning ${ret}` : ""}`;
    return [
      { label: "Google Flights", href: `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}&curr=INR&gl=IN&hl=en` },
      { label: "Skyscanner", href: `https://www.skyscanner.co.in/transport/flights/${leg.from.toLowerCase()}/${leg.to.toLowerCase()}/${on ? yymmdd(on) + "/" : ""}${ret && on ? yymmdd(ret) + "/" : ""}` },
    ];
  }
  if (leg.mode === "train") return [
    { label: "IRCTC", href: "https://www.irctc.co.in/nget/train-search" },
    { label: "Trains between", href: `https://www.google.com/search?q=${encodeURIComponent(`trains from ${leg.fromCity} to ${leg.toCity}`)}` },
  ];
  if (leg.mode === "bus") return [{ label: "redBus", href: `https://www.redbus.in/bus-tickets/${slug(leg.fromCity)}-to-${slug(leg.toCity)}` }];
  return [{ label: "Search", href: `https://www.google.com/search?q=${encodeURIComponent(`${MODE_INFO[leg.mode].label} ${leg.fromCity} to ${leg.toCity}`)}` }];
}

/**
 * Where a plan stands, from the journeys logged against it (journeys whose trip is the plan's title):
 * "idea" (nothing chosen), "planned" (an option chosen), "booked" (journeys logged, some still ahead),
 * "travelled" (all logged journeys done). Cancelled journeys don't count.
 */
export function planStatus(plan, flights, today) {
  const mine = flights.filter(f => f.trip && f.trip === plan.title && f.status !== "cancelled");
  if (mine.length) return { state: mine.every(f => f.date <= today) ? "travelled" : "booked", journeys: mine.map(f => f.id) };
  return { state: plan.chosen >= 0 && plan.options?.[plan.chosen] ? "planned" : "idea", journeys: [] };
}
