// Provider-neutral pieces of Wander's AI features: request plumbing, JSON parsing, and the prompts.
// Each provider (gemini.js, providers.js) supplies a small "core": { provider, label, model, smartModel,
// generate({ parts, json, useSmart, temperature, system }), listModels() }. Parts are Gemini-shaped:
// { text } or { inlineData: { mimeType, data } }; other providers translate them. Keys never leave the server.

export const BUDGET_MS = 85_000; // every attempt for one request together stays under Cloudflare's 100-second limit

// 503, not 502: a 502 reads as "the proxy couldn't reach Wander", and some proxies swap in their own error page.
export const fail = (message, status = 503) => Object.assign(new Error(message), { status });
export const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Models sometimes wrap a requested array in an object ({"flights": [...]}); unwrap it. */
export const asArray = out => Array.isArray(out) ? out : out && typeof out === "object" ? (Object.values(out).find(Array.isArray) || []) : [];

/** fetch with a shared deadline, turning timeouts and network errors into readable messages. */
export async function requestWithin(fetchImpl, label, url, init, deadline = Date.now() + BUDGET_MS) {
  const left = deadline - Date.now();
  if (left < 1000) throw fail(`${label} took too long to answer. Try again in a minute.`, 504);
  try { return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(left) }); }
  catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw fail(`${label} took too long to answer. Try again, or pick a faster model in AI settings.`, 504);
    throw fail(`Couldn't reach ${label} (${e?.cause?.code || e?.message || "network error"}).`);
  }
}

export function parseJSON(text, label = "The AI") {
  const clean = String(text).trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try { return JSON.parse(clean); } catch { /* fall through */ }
  const a = clean.search(/[\[{]/), b = Math.max(clean.lastIndexOf("]"), clean.lastIndexOf("}"));
  if (a >= 0 && b > a) { try { return JSON.parse(clean.slice(a, b + 1)); } catch { /* fall through */ } }
  throw fail(`${label}'s answer wasn't in the expected format. Try again.`);
}

/** Wraps a provider core with Wander's features (extract, ask, story, trip names, where next) and a health check. */
export function withPrompts(core) {
  const generate = opts => core.generate(opts);
  async function status() {
    const out = { configured: true, provider: core.provider, model: core.model, smartModel: core.smartModel };
    try {
      out.available = (await core.listModels()).slice(0, 200);
      const reply = await generate({ parts: [{ text: 'Reply with the JSON {"ok":true}' }], temperature: 0 });
      out.fast = reply?.ok === true ? "ok" : `unexpected reply: ${JSON.stringify(reply).slice(0, 80)}`;
      const t0 = Date.now();
      const r2 = await generate({ parts: [{ text: "Say OK." }], json: false, useSmart: true, temperature: 0 });
      out.smart = `ok (${Date.now() - t0} ms): ${String(r2).slice(0, 40)}`;
    } catch (e) { out.error = e.message; }
    out.model = core.model; out.smartModel = core.smartModel;
    return out;
  }
  return {
    get provider() { return core.provider; },
    get model() { return core.model; },
    get smartModel() { return core.smartModel; },
    listModels: () => core.listModels(),
    status,
    /** Pull flight segments out of booking text and/or a ticket image or PDF. */
    async extract({ text, image, today, budgetMs }) {
      const parts = [{ text: `You extract travel segments (flights, and any train, car, bus or ferry legs) from travel bookings, e-tickets, itineraries and boarding passes: airline tickets, train tickets (e.g. IRCTC e-tickets, Eurail, Trenitalia), bus tickets (e.g. redBus), ferry tickets, and car rentals, cab or chauffeur bookings and self-drive road trips.
Today is ${today}.
Return a JSON array. Each item:
{"mode":"air|train|car|bus|ferry","date":"YYYY-MM-DD","time":"HH:MM local departure or empty","from":"IATA airport code","to":"IATA airport code",
 "pnr":"booking reference / PNR (10 digits for Indian Railways) or empty",
 "rail":"train legs only, else omit. Indian Railways: {\"trainName\":\"\",\"cls\":\"1A|2A|3A|3E|EC|CC|SL|2S\",\"quota\":\"GN|TQ|PT|LD|SS\",\"fromStn\":\"station code e.g. BCT\",\"toStn\":\"station code e.g. NDLS\",\"arr\":\"HH:MM\",\"status\":\"CNF|RAC n|WL n\",\"passengers\":[{\"coach\":\"B4\",\"berth\":\"34\",\"berthType\":\"LB|MB|UB|SL|SU|WS|MS|AS\",\"status\":\"CNF\"}]}; any other country: {\"intl\":true,\"trainName\":\"e.g. AVLO, Frecciarossa\",\"fare\":\"fare or class as printed, e.g. Básica, 2nd class\",\"fromName\":\"departure station name, e.g. Madrid Puerta de Atocha\",\"toName\":\"arrival station name\",\"arr\":\"HH:MM\",\"passengers\":[{\"coach\":\"8\",\"berth\":\"seat, e.g. 10D\"}]}",
 "operator":"for train/car/bus/ferry legs, the operator (e.g. Trenitalia), else empty",
 "flight":"airline IATA code + number, no space, e.g. 6E5297","seat":"e.g. 27C or empty","seatType":"window|middle|aisle or empty",
 "cabin":"economy|premium|business|first","aircraft":"IATA aircraft type code like 32N or 77W if stated, else empty",
 "duration":"H:MM if stated, else empty","note":"booking reference / PNR if present, else empty"}
Rules: one item per segment, including connections and return legs. Several passengers' tickets for the same train, flight or bus
(same date, route and number) are ONE segment: put every seat in "seat" separated by ", " (e.g. "8/10D, 8/10C" for coach/seat). Convert city names to that city's main airport code;
for train, car, bus and ferry legs use the main airport code of each end city. For those legs "flight" is the train or service number, or empty.
A car rental or cab booking is one car leg from the pick-up city to the drop-off city (skip it if both are the same city and no other destination is given).
If a year is missing, use the next occurrence on or after today for bookings, else the most recent past date.
Never invent segments. If there are none, return [].
${text ? `\nBOOKING TEXT:\n"""\n${String(text).slice(0, 20000)}\n"""` : ""}` }];
      if (image) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
      return asArray(await generate({ parts, temperature: 0.1, ...(budgetMs ? { budgetMs } : {}) }));
    },

    /** Read the details off a photographed visa page (sticker, stamp or printed e-visa). */
    async visa({ image, today, zones = [], budgetMs }) {
      const parts = [{ text: `You read a photographed visa from a passport page, or a printed e-visa, and copy its details exactly.
Today is ${today}. Return one JSON object:
{"country":"ISO 3166-1 alpha-2 code of the country the visa lets you enter${zones.length ? `, or ${zones.join(" / ")} for a Schengen (uniform) visa` : ""}",
 "kind":"Tourist|Business|Visit|Transit|Student|Work|Employment|Conference|Medical|Residence|e-Visa|Visa on arrival|Other",
 "category":"the visa class or type code as printed, e.g. B1/B2, C, Standard Visitor, or empty",
 "entries":"single|double|multiple (MULT, M or a number over 2 means multiple)",
 "number":"the visa or foil/control number as printed, or empty",
 "issued":"YYYY-MM-DD date of issue, or empty","validFrom":"YYYY-MM-DD first day of validity, or empty","validUntil":"YYYY-MM-DD last day of validity",
 "maxStay":"maximum days per stay or duration of stay as a whole number, or 0 if not printed",
 "issuedAt":"place / post / embassy of issue, or empty","name":"the holder's name as printed",
 "passportNo":"the passport number printed on the visa, or empty","passportExpiry":"YYYY-MM-DD passport expiry if printed (e-visas often show it), else empty",
 "validFor":"the territory the visa is valid for as printed (e.g. ETATS SCHENGEN, ALL COUNTRIES), or empty",
 "mrz":"the two machine-readable lines at the bottom (characters A-Z, 0-9 and <), copied exactly, separated by a newline; empty if none",
 "notes":"anything else printed that matters (annotations, remarks, conditions), max 200 characters"}
Rules: fill every field you can read. Dates on visas are usually day first (DD-MM-YYYY or 12 MAR 2026); convert carefully.
"Duration of stay" or "No. of days" is maxStay. Never guess a value you cannot read: leave it empty.
If the image is not a visa, return {"error":"what the image shows instead"}.` }, { inlineData: { mimeType: image.mimeType, data: image.data } }];
      return generate({ parts, temperature: 0, quick: true, ...(budgetMs ? { budgetMs } : {}) });
    },

    /** Ways to make a future trip: route options with legs between real airports, for the owner to check and book. */
    async plan({ request, today, home, history, places, search, budgetMs }) {
      const out = await generate({
        temperature: 0.3, ...(budgetMs ? { budgetMs } : {}),
        system: "You are a careful travel planner for an Indian family. You suggest how to get somewhere, not live fares: never invent flight numbers, exact departure times or exact prices. Name airlines or trains only when you are confident they serve that route. Use the web search snippets when given; prefer them over memory for which airlines fly a route now. Prices are rough ranges in Indian rupees per person and must be described as estimates.",
        parts: [{ text: `Today is ${today}. Plan this trip and return JSON only.
REQUEST: ${JSON.stringify(request)}
HOME: ${home}
THE TRAVELLER'S HISTORY: ${history}
KNOWN AIRPORTS FOR THE PLACES NAMED: ${JSON.stringify(places)}
${search?.length ? `WEB SEARCH SNIPPETS (may be out of date):\n${search.map((r, i) => `${i + 1}. [${r.site}] ${r.title}: ${r.snippet}`).join("\n")}` : "No web search results."}

Return:
{"summary":"2-3 sentences: the best way to make this trip and why",
 "options":[{"title":"short name, e.g. Direct on Air India","why":"one sentence","bestFor":"balanced|cheapest|fastest|comfort",
   "legs":[{"mode":"air|train|bus|car|ferry","from":"IATA airport code","to":"IATA airport code (for ground legs, the nearest airport code of each city)",
     "carriers":["airlines or trains that serve it"],"duration":"H:MM typical","frequency":"e.g. 3 daily, or daily","notes":"terminal change, overnight, visa transit, etc."}],
   "totalTime":"H:MM door to door, including connections","priceBand":"e.g. ₹18,000–26,000 pp economy (estimate)","pros":["..."],"cons":["..."]}],
 "tips":["3-6 practical tips: when to book, best days, baggage, visas or transit visas, airport transfers"],
 "bestTime":"one line on the best time to go, if relevant"}
Rules: 2-4 options, the most sensible first, covering the request's priority (${request.priority}) and allowed modes (${request.modes.join(", ")}).
Include ground legs (train/bus/car/ferry) only if those modes are allowed. Each leg starts where the previous one ended. Use only real IATA codes.
If the place is ambiguous, plan for the most likely one and say so in the summary.` }],
      });
      return out && typeof out === "object" && !Array.isArray(out) ? out : { options: asArray(out) };
    },

    /** A short answer from web-search snippets (e.g. a train's running status), with sources. */
    async digest({ question, results, now }) {
      const text = await generate({
        json: false, temperature: 0.1,
        system: "You read web search result snippets for a traveller and answer their question in one to three short sentences. Use only what the snippets say; never guess. Name the site(s) you relied on in brackets. If the snippets show a time, say how old the information is. If the snippets don't answer the question, say so plainly and suggest opening the most relevant result.",
        parts: [{ text: `Now: ${now}\nQUESTION: ${question}\n\nSEARCH RESULTS:\n${results.map((r, i) => `${i + 1}. [${r.site}] ${r.title}${r.published ? ` (${r.published})` : ""}\n${r.snippet}`).join("\n")}` }],
      });
      return String(text).trim();
    },

    /** Answer a free-form question about the logbook. */
    async ask({ question, table, summary, today }) {
      const text = await generate({
        json: false, useSmart: true, temperature: 0.3,
        system: "You are Wander, a friendly analyst for one person's travel logbook. Answer only from the data given. Rows whose flight column starts with TRAIN, CAR, BUS or FERRY are ground journeys, not flights: leave them out of flight counts unless asked, but count the places they reach. Be concise: 1-4 short paragraphs or a short list. Use km. If the data can't answer, say so. Cancelled flights were not flown and must be excluded unless asked about.",
        parts: [{ text: `Today is ${today}.\nSUMMARY:\n${summary}\n\nFLIGHTS (date | flight | from | to | airline | distance | duration | aircraft | seat | cabin | status):\n${table}\n\nQUESTION: ${String(question).slice(0, 1000)}` }],
      });
      return text.trim();
    },

    /** A short, warm year-in-review. */
    async story({ year, table, summary }) {
      return generate({
        useSmart: true, temperature: 0.7,
        system: "You write short, vivid, factual travel recaps. No clichés like 'jet-setter' or 'wanderlust'. Never invent places or events not in the data.",
        parts: [{ text: `Write a year-in-review for ${year} from this flight log.
Return JSON: {"title":"4-7 word title","story":"90-140 words, second person, specific to the routes and places","highlights":["3-5 short factual highlights, each under 12 words"]}
SUMMARY:\n${summary}\n\nFLIGHTS:\n${table}` }],
      });
    },

    /** Evocative names for trips. Input: [{id, when, places, days, flights}] */
    async nameTrips(trips) {
      const out = await generate({
        temperature: 0.6,
        parts: [{ text: `Give each trip a short evocative name (2-5 words, no dates, no emoji) and a one-line summary (max 16 words), based only on the places.
Return JSON: [{"id":"...","name":"...","summary":"..."}] in the same order.
TRIPS:\n${JSON.stringify(trips)}` }],
      });
      return asArray(out);
    },

    /** Suggest new destinations reachable from home. */
    async whereNext({ home, visited, topRoutes, today }) {
      const out = await generate({
        useSmart: true, temperature: 0.8,
        parts: [{ text: `Home airport: ${home}. Today: ${today}.
Countries already visited: ${visited.join(", ")}.
Most-flown routes: ${topRoutes.join(", ")}.
Suggest 6 destinations this traveller hasn't been to, mixing easy short-haul and one or two ambitious long-haul picks.
Prefer places with direct or one-stop flights from home. Return JSON:
[{"iata":"airport code","city":"...","country":"...","why":"max 20 words, specific","bestMonths":"e.g. Oct–Mar","flightTime":"approx, e.g. 3h direct"}]` }],
      });
      return asArray(out);
    },
  };
}
