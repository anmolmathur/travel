// Flight operations shared by the REST API and the MCP endpoint.
import { createHash } from "node:crypto";
import {
  normalize, validate, toDoc, newId, statusOf, computeStats, computeFlags, buildTrips, fromOpenFlightsCSV,
  toOpenFlightsCSV, flightsAsText, todayISO, airlineName, countryName, hm, travellersOf, cleanTravellers, forPerson, slug,
  isAir, modeOf, MODE_INFO,
} from "../public/lib/core.js";
import { cleanPnr, cleanRail } from "../public/lib/rail.js";
import { cleanVisa, visaStatus, parseVisaMrz, tidyRead, byRecent, visaPlace, VISA_ZONES, VISA_ENTRIES } from "../public/lib/visa.js";
import { buildXlsx } from "./xlsx.js";
import { preparePdf } from "./pdf.js";
import { randomBytes } from "node:crypto";
import { createAI, PROVIDERS } from "./ai.js";
import { createSearch } from "./search.js";
import { createConfirmTkt } from "./confirmtkt.js";
import { cleanPlan, tidyOptions, planStatus, resolvePlace, shortCity } from "../public/lib/plan.js";

export class InputError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

export function createService({ db, ref, aiEnv = {}, makeAI = createAI, searchEnv = "", makeSearch = createSearch, lookupProvider, defaultPeople = "", chanceProvider = createConfirmTkt(), pdfPrep = preparePdf }) {
  const all = () => db.list().map(f => normalize(f, ref));
  const today = () => todayISO();

  /* ---------- AI provider ---------- */
  // Settings saved from the app (kv "ai") win over the GEMINI_* environment. A saved provider with no key of its own
  // borrows the environment key when it's the same provider, so switching models doesn't mean re-entering the key.
  function aiConfig() {
    const saved = db.kvGet("ai");
    if (saved?.provider) {
      const envKey = saved.provider === (aiEnv.provider || "gemini") ? aiEnv.apiKey : "";
      return { ...saved, apiKey: saved.apiKey || envKey || "", keyFromEnv: !saved.apiKey && Boolean(envKey), source: "settings" };
    }
    return { provider: "gemini", ...aiEnv, keyFromEnv: Boolean(aiEnv.apiKey), source: aiEnv.apiKey ? "env" : "none" };
  }
  let aiCache = { key: "", client: null };
  function ai() {
    const { provider, apiKey, model, smartModel, baseUrl } = aiConfig();
    const key = JSON.stringify([provider, apiKey, model, smartModel, baseUrl]);
    if (aiCache.key !== key) aiCache = { key, client: makeAI({ provider, apiKey, model, smartModel, baseUrl }) };
    return aiCache.client;
  }
  /** What the settings screen shows. The key itself never leaves the server: only whether one is set and its last 4 characters. */
  function aiSettings() {
    const c = aiConfig();
    return {
      provider: c.provider, model: c.model || "", smartModel: c.smartModel || "", baseUrl: c.baseUrl || "", source: c.source,
      keySet: Boolean(c.apiKey), keyHint: c.apiKey ? `…${String(c.apiKey).slice(-4)}` : "", keyFromEnv: c.keyFromEnv,
      envKey: Boolean(aiEnv.apiKey), envProvider: aiEnv.provider || "gemini", providers: PROVIDERS,
    };
  }
  const cleanStr = (v, n = 200) => String(v ?? "").trim().slice(0, n);
  function setAISettings(input = {}) {
    if (input.reset) { db.kvPut("ai", null); return aiSettings(); }
    const provider = cleanStr(input.provider, 20);
    if (!PROVIDERS[provider]) throw new InputError(`Provider must be one of ${Object.keys(PROVIDERS).join(", ")}.`);
    const prev = db.kvGet("ai");
    const baseUrl = PROVIDERS[provider].baseUrl ? cleanStr(input.baseUrl, 300) : "";
    if (baseUrl && !/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new InputError("Base URL must start with http:// or https://.");
    // A blank key keeps the saved one (same provider only); clearKey removes it.
    const typed = cleanStr(input.apiKey, 400);
    const apiKey = input.clearKey ? "" : typed || (prev?.provider === provider ? prev.apiKey || "" : "");
    const next = { provider, apiKey, model: cleanStr(input.model, 120), smartModel: cleanStr(input.smartModel, 120), baseUrl };
    if (provider === "openai" && !next.model) throw new InputError("Choose a model: load the list with your key, or type one.");
    db.kvPut("ai", next);
    return aiSettings();
  }
  /* ---------- web search (SearXNG) ---------- */
  // A URL saved from AI settings wins over SEARXNG_URL. Empty means off: the app's links then open Google instead.
  const searchUrl = () => { const s = db.kvGet("search"); return s && typeof s.url === "string" ? s.url : searchEnv || ""; };
  let searchCache = { url: null, client: null };
  function search() { const url = searchUrl(); if (searchCache.url !== url) searchCache = { url, client: makeSearch({ url }) }; return searchCache.client; }
  function searchSettings() { const s = db.kvGet("search"); return { url: searchUrl(), source: s && typeof s.url === "string" ? "settings" : searchEnv ? "env" : "none", envUrl: Boolean(searchEnv) }; }
  function setSearchSettings(input = {}) {
    if (input.reset) { db.kvPut("search", null); return searchSettings(); }
    const url = cleanStr(input.url, 300).replace(/\/+$/, "");
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new InputError("The SearXNG address must start with http:// or https://, e.g. http://searxng:8080.");
    db.kvPut("search", { url });
    return searchSettings();
  }
  async function webSearch(q, url) {
    const s = url ? makeSearch({ url: cleanStr(url, 300) }) : search();
    if (!s) throw new InputError("Web search is off. Add your SearXNG address in AI settings.", 503);
    return s.search(q);
  }
  /** The AI reads the search snippets (only those) and answers in a sentence or two, naming its sources. */
  async function aiDigest({ question, results } = {}) {
    const gemini = needAI();
    const q = cleanStr(question, 200), rs = (Array.isArray(results) ? results : []).slice(0, 8).map(r => ({ site: cleanStr(r?.site, 80), title: cleanStr(r?.title, 200), snippet: cleanStr(r?.snippet, 400), published: cleanStr(r?.published, 25) }));
    if (!q || !rs.length) throw new InputError("Nothing to summarise.");
    return { answer: await gemini.digest({ question: q, results: rs, now: new Date().toISOString() }) };
  }

  /** Models the given (or saved) key can use, for the settings screen's pickers. Also proves the key works. */
  async function aiModels(input = {}) {
    const provider = cleanStr(input.provider, 20) || aiConfig().provider;
    if (!PROVIDERS[provider]) throw new InputError("Unknown provider.");
    const c = aiConfig();
    const apiKey = cleanStr(input.apiKey, 400) || (c.provider === provider ? c.apiKey : provider === (aiEnv.provider || "gemini") ? aiEnv.apiKey : "");
    const client = makeAI({ provider, apiKey, baseUrl: cleanStr(input.baseUrl, 300) || (c.provider === provider ? c.baseUrl : ""), model: "probe" });
    if (!client) throw new InputError("Enter an API key first.");
    return { provider, models: await client.listModels() };
  }

  /* ---------- visas ---------- */
  // Owner-only data (the routes enforce it). Photos are kept apart and only sent when asked for.
  const knownCountries = new Set(Object.keys(ref.countries));
  const ccOf = code => ref.ap.get(code)?.cc;
  const PHOTO = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
  const MAX_PHOTO = 6 * 1024 * 1024;
  const withStatus = v => ({ ...v, status: visaStatus(v, { legs: forPerson(all(), v.person), ccOf, today: today() }) });
  const visas = () => db.visas.list().map(withStatus).sort(byRecent);
  /** Every visa as a spreadsheet, newest first, with full numbers (for filling in forms). Owner only. */
  function visasXlsx() {
    const names = Object.fromEntries(people().map(p => [p.id, p.name]));
    const STATE = { valid: "Valid", expiring: "Expiring soon", upcoming: "Not valid yet", expired: "Expired" };
    const columns = [
      { header: "Person", width: 14 }, { header: "Country", width: 18 }, { header: "Type", width: 12 }, { header: "Class / category", width: 18 },
      { header: "Entries", width: 15 }, { header: "Visa number", width: 18 }, { header: "Issued", type: "date", width: 13 },
      { header: "Valid from", type: "date", width: 13 }, { header: "Valid until", type: "date", width: 13 }, { header: "Stay per visit (days)", type: "number", width: 12 },
      { header: "Issued at", width: 16 }, { header: "Name on visa", width: 24 }, { header: "Passport number", width: 16 }, { header: "Passport expires", type: "date", width: 15 },
      { header: "Status", width: 14 }, { header: "Days left", type: "number", width: 10 }, { header: "Entries used", type: "number", width: 11 }, { header: "Notes", width: 40 },
    ];
    const rows = visas().map(v => [
      names[v.person] || v.person, visaPlace(v, c => ref.countries[c]?.[0] || c), v.kind, v.category, VISA_ENTRIES[v.entries] || "", v.number,
      v.issued, v.validFrom, v.validUntil, v.maxStay || "", v.issuedAt, v.name, v.passportNo, v.passportExpiry,
      STATE[v.status.state], Math.max(0, v.status.daysLeft), v.status.used, v.notes,
    ]);
    return buildXlsx({ sheet: "Visas", columns, rows });
  }
  function checkVisa(input) {
    const { visa, error } = cleanVisa(input, { known: knownCountries, people: new Set(people().map(p => p.id)) });
    if (error) throw new InputError(error);
    return visa;
  }
  function storePhoto(id, photo) {
    const m = PHOTO.exec(String(photo));
    if (!m) throw new InputError("The photo must be a JPEG, PNG or WebP image.");
    const data = Buffer.from(m[2], "base64");
    if (data.length > MAX_PHOTO) throw new InputError("That photo is too large (over 6 MB).", 413);
    db.visas.setPhoto(id, m[1], data);
  }
  function createVisa(input = {}) {
    const visa = checkVisa(input), now = new Date().toISOString();
    const id = "v_" + randomBytes(6).toString("hex");
    if (input.photo) storePhoto(id, input.photo);
    return withStatus(db.visas.put(id, { ...visa, hasPhoto: Boolean(input.photo), createdAt: now, updatedAt: now }));
  }
  function updateVisa(id, input = {}) {
    const old = db.visas.get(id); if (!old) throw new InputError("No visa with that id.", 404);
    const visa = checkVisa({ ...old, ...input });
    let hasPhoto = Boolean(old.hasPhoto);
    if (input.photo) { storePhoto(id, input.photo); hasPhoto = true; }
    else if (input.photo === null) { db.visas.dropPhoto(id); hasPhoto = false; }
    return withStatus(db.visas.put(id, { ...visa, hasPhoto, createdAt: old.createdAt, updatedAt: new Date().toISOString() }));
  }
  function removeVisa(id) { if (!db.visas.del(id)) throw new InputError("No visa with that id.", 404); return { deleted: id }; }
  function visaPhoto(id) { const p = db.visas.photo(id); if (!p) throw new InputError("No photo saved for this visa.", 404); return p; }

  /** Read a photographed visa page. Nothing is saved: the app shows the fields for the owner to check first. */
  async function aiVisa({ image, budgetMs } = {}) {
    const gemini = needAI();
    const m = /^data:(image\/(?:png|jpeg|webp|gif|heic));base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ""));
    if (!m) throw new InputError("Send a photo of the visa page.");
    const t0 = Date.now(), kb = Math.round(m[2].length * 0.75 / 1024);
    let out;
    // Logged without any of the visa's contents: only size, time, model and outcome.
    try { out = await gemini.visa({ image: { mimeType: m[1], data: m[2] }, today: today(), zones: Object.keys(VISA_ZONES), budgetMs }); }
    catch (e) { console.warn(`Visa read failed after ${((Date.now() - t0) / 1000).toFixed(1)} s (${gemini.provider} ${gemini.model}, ${kb} KB image): ${e.status || ""} ${e.message}`); throw e; }
    console.log(`Visa read in ${((Date.now() - t0) / 1000).toFixed(1)} s (${gemini.provider} ${gemini.model}, ${kb} KB image).`);
    const r = Array.isArray(out) ? out[0] || {} : out || {};
    if (r.error) throw new InputError(`That doesn't look like a visa (${String(r.error).slice(0, 120)}). Photograph the visa page itself, flat and in good light.`, 422);
    const mrz = r.mrz ? parseVisaMrz(Array.isArray(r.mrz) ? r.mrz.join("\n") : r.mrz) : null;
    const { visa, filled } = tidyRead(r, { mrz, names: ref.countries, people: people(), visas: db.visas.list() });
    const checks = [];
    // The MRZ carries check digits: when they hold and disagree with the printed expiry the AI read, the MRZ wins.
    const printed = tidyRead({ validUntil: r.validUntil }).visa.validUntil;
    if (mrz?.validUntilOk && printed && printed !== mrz.validUntil) checks.push(`Expiry read as ${printed}; the machine-readable lines say ${mrz.validUntil}, which was used.`);
    if (mrz && !mrz.validUntilOk) checks.push("The machine-readable lines didn't pass their check digit, so check the expiry date by eye.");
    if (r.country && !visa.country) checks.push(`Couldn't match "${String(r.country).slice(0, 40)}" to a country. Pick it from the list.`);
    if (!visa.validUntil) checks.push("The expiry date couldn't be read. Enter it from the visa.");
    return { visa, filled, mrz: mrz ? { ok: mrz.validUntilOk && mrz.numberOk, issuer: mrz.issuer, number: mrz.number, validUntil: mrz.validUntil } : null, checks };
  }

  /**
   * Reading a visa can take longer than a proxy will hold a request open (Cloudflare: 100 s; phones give up sooner),
   * so it runs as a job: start it, then ask for the result every few seconds. Jobs live in memory for 10 minutes.
   */
  const jobs = new Map();
  const VISA_JOB_MS = 150_000;
  function startVisaRead(body = {}) {
    needAI(); // fail at once, not on the first poll, when AI is off
    // Read again from a visa's saved photo (the "Read photo again" button), so nothing is uploaded twice.
    if (body.visaId) {
      const p = db.visas.photo(String(body.visaId));
      if (!p) throw new InputError("This visa has no saved photo to read. Take a new one.", 404);
      body = { image: `data:${p.mime};base64,${p.data.toString("base64")}` };
    }
    if (!/^data:image\//.test(String(body.image || ""))) throw new InputError("Send a photo of the visa page.");
    for (const [k, j] of jobs) if (Date.now() - j.started > 600_000) jobs.delete(k);
    const id = randomBytes(9).toString("hex"), job = { state: "working", started: Date.now() };
    jobs.set(id, job);
    aiVisa({ image: body.image, budgetMs: VISA_JOB_MS })
      .then(result => Object.assign(job, { state: "done", result, finished: Date.now() }))
      .catch(e => Object.assign(job, { state: "failed", error: e.status ? e.message : "Something went wrong reading the photo.", status: e.status || 500, finished: Date.now() }));
    return { job: id };
  }
  function runJob(task) {
    for (const [k, j] of jobs) if (Date.now() - j.started > 600_000) jobs.delete(k);
    const id = randomBytes(9).toString("hex"), job = { state: "working", started: Date.now() };
    jobs.set(id, job);
    task().then(result => Object.assign(job, { state: "done", result, finished: Date.now() }))
      .catch(e => Object.assign(job, { state: "failed", error: e.status ? e.message : "Something went wrong.", status: e.status || 500, finished: Date.now() }));
    return { job: id };
  }
  function startPlanAdvice(id, { extra = "" } = {}) {
    needAI();
    if (!db.plans.get(id)) throw new InputError("No plan with that id.", 404);
    return runJob(() => advisePlan(id, { extra: String(extra || "").slice(0, 300), budgetMs: VISA_JOB_MS }).then(plan => ({ plan })));
  }
  function visaReadJob(id) { return jobStatus(id, "That read has expired. Take the photo again."); }
  function jobStatus(id, expired = "That request has expired. Try again.") {
    const j = jobs.get(String(id));
    if (!j) throw new InputError(expired, 404);
    const seconds = Math.round(((j.finished || Date.now()) - j.started) / 1000);
    if (j.state === "done") return { state: "done", seconds, ...j.result };
    if (j.state === "failed") return { state: "failed", seconds, error: j.error, status: j.status };
    return { state: "working", seconds };
  }

  /* ---------- trip plans ---------- */
  // Owner-only (future travel is private). A plan is a request ("Tokyo in April, the three of us, cheapest"),
  // the route options suggested for it, the one chosen, and the journeys later logged against it (trip = its title).
  const withPlanStatus = p => ({ ...p, status: planStatus(p, all(), today()) });
  function plans() {
    const key = p => (p.depart || "9999") + p.createdAt;
    return db.plans.list().map(withPlanStatus).sort((a, b) => {
      const done = x => (x.status.state === "travelled" ? 1 : 0);
      return done(a) - done(b) || key(a).localeCompare(key(b));
    });
  }
  function checkPlan(input) {
    const { plan, error } = cleanPlan(input, { people: new Set(people().map(p => p.id)), ref });
    if (error) throw new InputError(error);
    return plan;
  }
  function createPlan(input = {}) {
    const p = checkPlan({ from: homeAirport() || "", ...input }), now = new Date().toISOString();
    if (db.plans.list().some(x => x.title === p.title)) p.title = `${p.title} (${now.slice(5, 10)})`;
    const id = "p_" + randomBytes(6).toString("hex");
    return withPlanStatus(db.plans.put(id, { ...p, options: [], chosen: -1, createdAt: now, updatedAt: now }));
  }
  function updatePlan(id, input = {}) {
    const old = db.plans.get(id); if (!old) throw new InputError("No plan with that id.", 404);
    const p = checkPlan({ ...old, ...input });
    // a new destination or origin makes the old options wrong
    const moved = p.toCode !== old.toCode || p.fromCode !== old.fromCode || p.to !== old.to;
    const rest = moved ? { options: [], chosen: -1, summary: "", tips: [], bestTime: "", sources: [], advisedAt: "" } : {};
    // renaming a plan carries its logged journeys along (they're linked by trip name)
    if (p.title !== old.title) for (const f of all().filter(f => f.trip === old.title)) db.put(f.id, { ...db.get(f.id), trip: p.title });
    const chosen = input.chosen !== undefined ? Math.max(-1, Math.min((old.options || []).length - 1, Number(input.chosen))) : old.chosen;
    return withPlanStatus(db.plans.put(id, { ...old, ...p, ...rest, chosen: moved ? -1 : chosen, updatedAt: new Date().toISOString() }));
  }
  function removePlan(id) { if (!db.plans.del(id)) throw new InputError("No plan with that id.", 404); return { deleted: id }; }

  /** Ask the AI (with web search snippets when SearXNG is set up) for ways to make the trip, then check its answer. */
  async function advisePlan(id, { extra = "", budgetMs } = {}) {
    const plan = db.plans.get(id); if (!plan) throw new InputError("No plan with that id.", 404);
    const gemini = needAI();
    const usedAirports = new Set(all().flatMap(f => [f.from, f.to]));
    const from = resolvePlace(plan.from, ref, usedAirports), to = resolvePlace(plan.to, ref, usedAirports);
    const fromName = from?.city || plan.from, toName = to?.city || plan.to;
    const flown = forPerson(all(), "me").filter(f => statusOf(f, today()) === "flown");
    const st = computeStats(flown, ref);
    const topAirlines = [...st.carriers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => airlineName(ref, c));
    const names = Object.fromEntries(people().map(p => [p.id, p.name]));
    const history = `${st.n} flights logged; most flown airlines: ${topAirlines.join(", ") || "none yet"}; home airport ${st.home || "unknown"}.`;
    const request = {
      from: plan.from, to: plan.to, depart: plan.depart || "flexible", return: plan.return || (plan.depart ? "one way" : "flexible"),
      flexibleDates: plan.flexible, travellers: plan.travellers.map(t => names[t] || t), cabin: plan.cabin, priority: plan.priority,
      modes: plan.modes, notes: [plan.notes, extra].filter(Boolean).join(" ").slice(0, 800),
    };
    const places = { [plan.from]: from ? [from.code, ...from.others] : "unknown, choose", [plan.to]: to ? [to.code, ...to.others] : "unknown, choose the nearest major airport" };
    // live context: what the web says about this route today (only the place names are searched, nothing personal)
    let snippets = [];
    if (search()) {
      const qs = [`flights from ${fromName} to ${toName} airlines direct`, `${fromName} to ${toName} best way to travel`];
      const got = await Promise.allSettled(qs.map(q => search().search(q)));
      snippets = got.flatMap(g => (g.status === "fulfilled" ? g.value.results.slice(0, 5) : [])).map(r => ({ site: r.site, title: r.title, snippet: r.snippet, url: r.url }));
    }
    const out = await gemini.plan({ request, today: today(), home: st.home ? `${st.home} (${shortCity(ref.ap.get(st.home)?.city)})` : plan.from, history, places, search: snippets, budgetMs });
    const options = tidyOptions(out.options, ref);
    if (!options.length) throw new InputError("The AI's routes didn't check out (unknown airports or broken connections). Try again, or add detail in the notes.", 422);
    const str = (v, n) => String(v ?? "").trim().slice(0, n);
    const next = {
      ...db.plans.get(id), options, chosen: -1, summary: str(out.summary, 600), bestTime: str(out.bestTime, 200),
      tips: (Array.isArray(out.tips) ? out.tips : []).map(t => str(t, 240)).filter(Boolean).slice(0, 6),
      sources: snippets.slice(0, 6).map(r => ({ title: str(r.title, 120), url: r.url, site: r.site })),
      advisedAt: new Date().toISOString(), adviceModel: `${gemini.provider} ${gemini.model}`,
    };
    return withPlanStatus(db.plans.put(id, next));
  }

  /** Journeys from a pasted booking confirmation (already read and checked by the owner), logged against the plan. */
  function addPlanBookings(id, rows = []) {
    const plan = db.plans.get(id); if (!plan) throw new InputError("No plan with that id.", 404);
    if (!Array.isArray(rows) || !rows.length) throw new InputError("Nothing to add.");
    const made = rows.slice(0, 20).map(r => create({ ...r, trip: plan.title, travellers: r.travellers || plan.travellers }, "manual"));
    return { added: made.length, ids: made.map(f => f.id), plan: withPlanStatus(db.plans.get(id)) };
  }

  /* ---------- people ---------- */
  // "me" is always the owner. Seeded from WANDER_PEOPLE ("me:Anmol,kruti:Kruti") the first time.
  function people() {
    const saved = db.kvGet("people");
    if (saved) return saved;
    const seeded = String(defaultPeople).split(",").map(x => x.trim()).filter(Boolean).map(x => { const [id, ...n] = x.split(":"); return { id: slug(id), name: (n.join(":") || id).trim() }; });
    const list = seeded.some(p => p.id === "me") ? seeded : [{ id: "me", name: "Me" }, ...seeded];
    db.kvPut("people", list);
    return list;
  }
  function setPeople(list) {
    if (!Array.isArray(list)) throw new InputError("Send a list of people.");
    const out = [], ids = new Set();
    for (const p of list) {
      const id = slug(p.id || p.name), name = String(p.name || "").trim().slice(0, 40);
      if (!id || !name) throw new InputError("Every person needs a name.");
      if (ids.has(id)) throw new InputError(`"${name}" is listed twice.`);
      ids.add(id); out.push({ id, name });
    }
    if (!ids.has("me")) throw new InputError("The owner (me) can't be removed.");
    const inUse = new Set(all().flatMap(travellersOf));
    const gone = people().filter(p => !ids.has(p.id) && inUse.has(p.id));
    if (gone.length) throw new InputError(`${gone.map(p => p.name).join(", ")} still ${gone.length > 1 ? "have" : "has"} flights. Reassign them first.`);
    const withVisas = people().filter(p => !ids.has(p.id) && db.visas.list().some(v => v.person === p.id));
    if (withVisas.length) throw new InputError(`${withVisas.map(p => p.name).join(", ")} still ${withVisas.length > 1 ? "have" : "has"} visas saved. Delete those first.`);
    db.kvPut("people", out);
    return out;
  }
  function checkTravellers(list) {
    if (list === undefined) return undefined;
    const known = new Set(people().map(p => p.id));
    const unknown = list.filter(id => !known.has(id));
    if (unknown.length) throw new InputError(`Unknown traveller "${unknown[0]}". Add them under People first.`);
    return list;
  }
  /** Set, add or remove travellers on many flights at once (e.g. everyone on a trip). */
  function setTravellers(ids, { travellers, add, remove } = {}) {
    if (!Array.isArray(ids) || !ids.length) throw new InputError("Send the flight ids.");
    const set = checkTravellers(cleanTravellers(travellers)), plus = checkTravellers(cleanTravellers(add)) || [], minus = new Set(cleanTravellers(remove) || []);
    const changed = [];
    for (const id of ids) {
      const f = db.get(id); if (!f) continue;
      let next = set ?? [...travellersOf(f)];
      next = [...new Set([...next, ...plus])].filter(x => !minus.has(x));
      db.put(id, { ...f, travellers: next }); changed.push(id);
    }
    return { updated: changed.length, ids: changed };
  }

  function create(input, source = "manual") {
    const f = normalize(input, ref);
    const err = validate(f, ref); if (err) throw new InputError(err);
    const doc = toDoc(f, ref, { source, createdAt: new Date().toISOString(), travellers: checkTravellers(cleanTravellers(input.travellers)) ?? ["me"] }, today());
    return db.put(newId(doc), doc);
  }
  function replace(id, input) {
    const old = db.get(id); if (!old) throw new InputError("No flight with that id.", 404);
    const moved = ["from", "to", "mode"].some(k => k in input && String(input[k] ?? "").toUpperCase() !== String(old[k] ?? "").toUpperCase());
    // A ground leg's stored distance belongs to its old ends: recompute it when the ends or the mode change.
    const f = normalize(moved && Number(input.distanceKm) === Number(old.distanceKm) ? { ...input, distanceKm: undefined } : { ...input }, ref);
    const err = validate(f, ref); if (err) throw new InputError(err);
    const doc = toDoc(f, ref, { source: old.source || "manual", createdAt: old.createdAt, reviewed: input.reviewed ?? old.reviewed,
      travellers: checkTravellers(cleanTravellers(input.travellers)) ?? travellersOf(old) }, today());
    if (input.status === "cancelled" || (input.status === undefined && old.status === "cancelled")) doc.status = "cancelled";
    return db.put(id, doc);
  }
  function patch(id, fields) {
    const old = db.get(id); if (!old) throw new InputError("No flight with that id.", 404);
    const allowed = ["status", "reviewed", "note", "trip", "seat", "seatType", "cabin", "reason", "aircraft", "registration", "time", "duration"];
    const next = { ...old };
    for (const k of allowed) if (k in fields) next[k] = fields[k];
    if ("travellers" in fields) next.travellers = checkTravellers(cleanTravellers(fields.travellers)) ?? ["me"];
    // Quick updates from the Journeys screen: PNR, and a train's status, chart, platform and berths.
    if ("pnr" in fields) { const p = cleanPnr(fields.pnr); if (p) next.pnr = p; else delete next.pnr; }
    if ("rail" in fields) {
      if (modeOf(old) !== "train") throw new InputError("Ticket details are only for train journeys.");
      const r = cleanRail({ ...fields.rail, updatedAt: new Date().toISOString() }); if (r) next.rail = r; else delete next.rail;
    }
    if (next.status === "flown" || next.status === "upcoming") next.status = next.date > today() ? "upcoming" : "flown";
    if (fields.status === "cancelled") next.cancelledAt = new Date().toISOString();
    const err = validate(normalize(next, ref), ref); if (err) throw new InputError(err);
    return db.put(id, next);
  }
  /**
   * Fetch the confirmation chance for a train ticket's PNR from ConfirmTkt and keep it on the ticket (rail.prediction).
   * Asked again within two minutes, the saved reading is returned without another request.
   */
  async function trainChance(id, { force = false } = {}) {
    const f = db.get(id); if (!f) throw new InputError("No journey with that id.", 404);
    if (modeOf(f) !== "train") throw new InputError("Confirmation chance is for train tickets.");
    const pnr = cleanPnr(f.pnr);
    if (!/^\d{10}$/.test(pnr || "")) throw new InputError("Add the 10-digit PNR to this ticket first.");
    const prev = f.rail?.prediction;
    if (!force && prev?.at && Date.now() - Date.parse(prev.at) < 120_000) return { flight: f, reading: prev, cached: true };
    let r;
    try { r = await chanceProvider.lookup(pnr); }
    catch (e) { console.warn(`ConfirmTkt lookup failed: ${e.upstream ? `HTTP ${e.upstream}` : e.message}`); throw e; }
    if (r.chance == null && !r.label && !r.currentStatus && !r.bookingStatus) {
      console.warn(`ConfirmTkt page read nothing useful (${r.size} bytes, method ${r.method}). Run: node server/cli.js confirmtkt <PNR> to see the page's layout.`);
      throw new InputError("ConfirmTkt's page didn't show a confirmation chance for this PNR (it may be confirmed, cancelled, or the page changed). Open ConfirmTkt to check.", 422);
    }
    const reading = { chance: r.chance, label: r.label, bookingStatus: r.bookingStatus, currentStatus: r.currentStatus, chart: r.chart, at: r.checkedAt, source: "ConfirmTkt" };
    const doc = db.put(id, { ...f, rail: cleanRail({ ...(f.rail || {}), prediction: reading }) });
    return { flight: doc, reading: doc.rail.prediction, cached: false };
  }

  /** Swap one airport for another on every matching flight (or only the given ids), e.g. HKT picked by mistake for HKG. */
  function replaceAirport(oldCode, newCode, ids) {
    const from = String(oldCode || "").trim().toUpperCase(), to = String(newCode || "").trim().toUpperCase();
    if (!ref.ap.get(to)) throw new InputError(`Unknown airport "${to}". Use a 3-letter IATA code.`);
    if (from === to) throw new InputError("That's the same airport.");
    const only = Array.isArray(ids) && ids.length ? new Set(ids) : null;
    const hits = all().filter(f => (f.from === from || f.to === from) && (!only || only.has(f.id)));
    if (!hits.length) throw new InputError(`No flights use ${from}.`, 404);
    const swap = f => ({ ...f, from: f.from === from ? to : f.from, to: f.to === from ? to : f.to, distanceKm: undefined });
    const bad = hits.find(f => { const n = swap(f); return n.from === n.to; });
    if (bad) throw new InputError(`That would make ${fnPrettyRoute(bad)} start and end at ${to}.`);
    for (const f of hits) replace(f.id, swap(f));
    return { replaced: hits.length, ids: hits.map(f => f.id), from, to };
  }
  const fnPrettyRoute = f => `${f.flight || "the flight"} ${f.from}→${f.to} on ${f.date}`;

  function remove(id) { if (!db.del(id)) throw new InputError("No flight with that id.", 404); return { deleted: id }; }

  function importCSV(text) {
    const { flights, error } = fromOpenFlightsCSV(text);
    if (error) throw new InputError(error);
    const known = people(), newIds = [...new Set(flights.flatMap(f => f.travellers || []))].filter(id => !known.some(p => p.id === id));
    if (newIds.length) db.kvPut("people", [...known, ...newIds.map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) }))]);
    const keyOf = f => `${f.date}|${f.from}|${f.to}|${f.flight}${isAir(f) ? "" : "|" + modeOf(f)}`;
    const existing = new Set(all().map(keyOf));
    const entries = []; let skipped = 0; const bad = [];
    flights.forEach((raw, i) => {
      const f = normalize(raw, ref);
      if (f.duration && !/^\d{1,2}:\d{2}$/.test(f.duration)) f.duration = "";
      const err = validate(f, ref);
      if (err) { bad.push({ row: i + 2, error: err }); return; }
      const key = keyOf(f);
      if (existing.has(key)) { skipped++; return; }
      existing.add(key);
      const doc = toDoc(f, ref, { source: "import", createdAt: new Date().toISOString(), travellers: f.travellers ?? ["me"] }, today());
      entries.push([newId(doc), doc]);
    });
    db.putMany(entries);
    return { added: entries.length, skipped, failed: bad.length, errors: bad.slice(0, 20) };
  }

  function query({ year, from, to, airport, airline, status, traveller, mode, q, limit = 50 } = {}) {
    let list = traveller ? (traveller === "unassigned" ? all().filter(f => !travellersOf(f).length) : forPerson(all(), slug(traveller))) : all();
    if (year) list = list.filter(f => f.date.startsWith(String(year)));
    if (from) list = list.filter(f => f.from === String(from).toUpperCase());
    if (to) list = list.filter(f => f.to === String(to).toUpperCase());
    if (airport) { const a = String(airport).toUpperCase(); list = list.filter(f => f.from === a || f.to === a); }
    if (airline) list = list.filter(f => f.airline === String(airline).toUpperCase());
    if (status) list = list.filter(f => statusOf(f, today()) === status);
    if (mode) list = list.filter(f => modeOf(f) === String(mode).toLowerCase());
    if (q) { const t = String(q).toLowerCase(); list = list.filter(f => JSON.stringify(f).toLowerCase().includes(t)); }
    return list.sort((a, b) => b.date.localeCompare(a.date)).slice(0, Math.min(500, Number(limit) || 50));
  }

  function summaryText(list) {
    const flown = list.filter(f => statusOf(f, today()) === "flown");
    const s = computeStats(flown, ref);
    const top = (m, n, fmt) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(fmt).join(", ");
    return [
      `Flights flown: ${s.n}; distance ${Math.round(s.km)} km (${(s.km / 40075).toFixed(2)}x around Earth); time in air ${hm(s.min)} h:mm.`,
      `Airports: ${s.airports.size}; countries: ${s.countries.size}; airlines: ${s.carriers.size}; aircraft types: ${s.planes.size}.`,
      `Home base: ${s.home || "-"}. Upcoming flights: ${list.filter(f => statusOf(f, today()) === "upcoming").length}. Marked not flown: ${list.filter(f => f.status === "cancelled").length}.`,
      `Top airlines: ${top(s.carriers, 6, ([c, n]) => `${airlineName(ref, c)} ${n}`)}.`,
      `Countries: ${[...s.countries.keys()].map(c => countryName(ref, c)).join(", ")}.`,
      `Flights by year: ${[...s.years.entries()].sort().map(([y, v]) => `${y}:${v.n}`).join(" ")}.`,
      s.ground.n ? `On the ground (not counted as flights): ${Object.entries(s.ground.by).map(([m, g]) => `${MODE_INFO[m].label.toLowerCase()} ${g.n} legs, ${Math.round(g.km)} km`).join("; ")}.` : "",
    ].filter(Boolean).join("\n");
  }

  function stats(year, person = "me") {
    const list = forPerson(all(), person).filter(f => !year || f.date.startsWith(String(year)));
    const flown = list.filter(f => statusOf(f, today()) === "flown");
    const s = computeStats(flown, ref);
    return {
      flights: s.n, km: Math.round(s.km), minutesInAir: s.min, airports: s.airports.size, countries: s.countries.size,
      airlines: s.carriers.size, aircraftTypes: s.planes.size, home: s.home, upcoming: list.filter(f => statusOf(f, today()) === "upcoming").length,
      notFlown: list.filter(f => f.status === "cancelled").length,
      longest: s.longest && { id: s.longest.id, route: `${s.longest.from}-${s.longest.to}`, km: s.longest.distanceKm },
      topRoutes: [...s.routes.values()].sort((a, b) => b.n - a.n).slice(0, 5).map(r => ({ route: r.a.join("-"), flights: r.n })),
      byYear: Object.fromEntries([...s.years.entries()].sort().map(([y, v]) => [y, { flights: v.n, km: Math.round(v.km) }])),
    };
  }

  const reviewQueue = () => computeFlags(all(), today()).groups.map(g => ({
    severity: g.sev, kind: g.kind, title: g.title, message: g.msg, suggestedNotFlown: g.suggest || null,
    flights: g.items.map(f => ({ id: f.id, date: f.date, flight: f.flight, route: `${f.from}-${f.to}` })),
  }));

  /* ---------- AI ---------- */
  function needAI() { const g = ai(); if (!g) throw new InputError("AI features are off. Add an API key in AI settings (or set GEMINI_API_KEY on the server).", 503); return g; }

  async function aiStatus() {
    const gemini = ai();
    if (!gemini) return { configured: false, error: "No AI key is set. Add one in AI settings, or set GEMINI_API_KEY on the server." };
    return gemini.status();
  }

  /** Smart add as a polled job: reading a PDF can take longer than a proxy waits for one request. */
  function startExtract(body = {}) {
    needAI();
    if (!body.text && !body.image) throw new InputError("Send booking text or an image.");
    return runJob(() => aiExtract({ text: body.text, image: body.image, budgetMs: VISA_JOB_MS }).then(flights => ({ flights })));
  }
  function extractJob(id) { return jobStatus(id, "That read has expired. Try again."); }

  async function aiExtract({ text, image, budgetMs }) {
    const gemini = needAI();
    if (!text && !image) throw new InputError("Send booking text or an image.");
    let img = null;
    if (image) {
      const m = /^data:(image\/(?:png|jpeg|webp|gif|heic)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(image);
      if (!m) throw new InputError("Send a PDF, or a PNG, JPEG, WebP, GIF or HEIC image.");
      img = { mimeType: m[1], data: m[2] };
    }
    if (img?.mimeType === "application/pdf") {
      // Unlock owner-password PDFs (AI services refuse them) and pass the PDF's own words along too.
      const pdf = await pdfPrep(img.data);
      if (pdf.text) text = [text, `TEXT OF THE ATTACHED PDF:\n${pdf.text}`].filter(Boolean).join("\n\n");
      if (pdf.encrypted && !pdf.unlocked) {
        if (!pdf.text) throw new InputError("That PDF is locked, so it can't be read. Open it, take a screenshot of the ticket and add that instead, or paste the ticket text.");
        img = null; // the words are enough; a locked file would only make the AI refuse the request
      } else img.data = pdf.data;
    }
    const rows = await gemini.extract({ text, image: img, today: today(), ...(budgetMs ? { budgetMs } : {}) });
    return rows.map(r => {
      const f = normalize({ ...r, flight: String(r.flight || "") }, ref);
      if (f.duration && !/^\d{1,2}:\d{2}$/.test(f.duration)) f.duration = "";
      return { ...f, error: validate(f, ref) || null };
    });
  }

  async function aiAsk(question) {
    const gemini = needAI();
    if (!question || !String(question).trim()) throw new InputError("Ask a question.");
    const list = all();
    const names = people().map(p => `${p.id} = ${p.name}`).join(", ");
    return gemini.ask({ question: `${question}\n(Travellers column ids: ${names}. "me" is the owner asking. Unless the question names someone else, count only flights that include "me".)`, table: flightsAsText(list, ref, today()), summary: summaryText(forPerson(list, "me")), today: today() });
  }

  async function aiStory(year) {
    const gemini = needAI();
    const list = forPerson(all(), "me").filter(f => f.date.startsWith(String(year)) && statusOf(f, today()) !== "cancelled");
    if (!list.length) throw new InputError(`No flights in ${year}.`);
    const sig = createHash("sha1").update(list.map(f => f.id + f.status).sort().join(",")).digest("hex");
    const cached = db.kvGet(`story:${year}`);
    if (cached && cached.sig === sig) return cached.value;
    const value = await gemini.story({ year, table: flightsAsText(list, ref, today()), summary: summaryText(list) });
    db.kvPut(`story:${year}`, { sig, value });
    return value;
  }

  // The family shares one home: the owner's most-used airport.
  const homeAirport = () => computeStats(forPerson(all(), "me").filter(f => statusOf(f, today()) === "flown"), ref).home;
  function trips(person = "me") {
    const list = forPerson(all(), person);
    const s = { home: homeAirport() || computeStats(list.filter(f => statusOf(f, today()) === "flown"), ref).home };
    const ts = buildTrips(list, ref, s.home, today());
    const names = db.kvGet("tripNames") || {};
    return { home: s.home, person, trips: ts.map(t => ({ ...t, flights: t.flights.map(f => f.id), travellers: [...new Set(t.flights.flatMap(travellersOf))], ai: names[t.id + ":" + t.codes.join("")] || null })) };
  }

  async function aiNameTrips(person = "me") {
    const gemini = needAI();
    const { trips: ts } = trips(person);
    const names = db.kvGet("tripNames") || {};
    const todo = ts.filter(t => !names[t.id + ":" + t.codes.join("")]).slice(0, 40);
    if (!todo.length) return { named: 0 };
    const out = await gemini.nameTrips(todo.map(t => ({ id: t.id, when: t.when, days: t.days, places: t.codes.map(c => { const a = ref.ap.get(c); return `${a?.city || c}, ${countryName(ref, a?.cc)}`; }) })));
    for (const [i, o] of out.entries()) {
      const t = todo.find(x => x.id === o.id) || (out.length === todo.length ? todo[i] : null);
      if (t && o.name) names[t.id + ":" + t.codes.join("")] = { name: String(o.name).slice(0, 60), summary: String(o.summary || "").slice(0, 160) };
    }
    db.kvPut("tripNames", names);
    return { named: out.length };
  }

  async function aiWhereNext() {
    const gemini = needAI();
    const flown = forPerson(all(), "me").filter(f => statusOf(f, today()) === "flown");
    const s = computeStats(flown, ref);
    const key = `next:${s.home}:${s.countries.size}:${flown.length}`;
    const cached = db.kvGet("whereNext");
    if (cached && cached.key === key) return cached.value;
    const value = (await gemini.whereNext({
      home: `${s.home} (${ref.ap.get(s.home)?.city || ""})`, today: today(),
      visited: [...s.countries.keys()].map(c => countryName(ref, c)),
      topRoutes: [...s.routes.values()].sort((a, b) => b.n - a.n).slice(0, 8).map(r => r.a.join("-")),
    })).map(x => ({ ...x, iata: x.iata || x.IATA || x.code || x.airport || "" })).filter(x => x && x.city);
    if (!value.length) throw new InputError("Gemini didn't return any destinations. Try again.", 503);
    db.kvPut("whereNext", { key, value });
    return value;
  }

  async function lookup(flight, date) {
    if (!lookupProvider) throw new InputError("Flight lookup is off. Set AERODATABOX_API_KEY on the server to turn it on.", 503);
    if (!/^[A-Z0-9]{2}\d{1,4}[A-Z]?$/i.test(String(flight || "").replace(/\s+/g, ""))) throw new InputError("Flight number looks wrong. Use a form like 6E5297.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new InputError("Date must be YYYY-MM-DD.");
    return lookupProvider(String(flight).replace(/\s+/g, "").toUpperCase(), date);
  }

  return {
    all, create, replace, patch, remove, trainChance, replaceAirport, people, setPeople, setTravellers, importCSV, query, stats, reviewQueue, trips,
    exportCSV: () => toOpenFlightsCSV(all(), ref, today()),
    aiStatus, aiExtract, startExtract, extractJob, aiAsk, aiStory, aiNameTrips, aiWhereNext, lookup, aiSettings, setAISettings, aiModels,
    searchSettings, setSearchSettings, webSearch, aiDigest,
    plans, createPlan, updatePlan, removePlan, advisePlan, startPlanAdvice, addPlanBookings, jobStatus,
    visas, visasXlsx, createVisa, updateVisa, removeVisa, visaPhoto, aiVisa, startVisaRead, visaReadJob,
    get features() { return { ai: Boolean(ai()), lookup: Boolean(lookupProvider), search: Boolean(search()) }; },
  };
}
