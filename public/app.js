/* global d3, topojson */
import {
  createRef, computeStats, computeFlags, statusOf, durMin, hm, estDur, hav, fnPretty, niceDate, airlineName, planeName, countryName,
  validate, DEFUNCT, CABINS, REASONS, MONTHS, todayISO, dayDiff, MODES, MODE_INFO, modeOf, isAir, legName, legKm,
} from "./lib/core.js";
import { RAIL_CLASSES, RAIL_QUOTAS, BERTH_TYPES, STATIONS, parseIrctc, statusKind, legLinks } from "./lib/rail.js";
import { resolvePlace } from "./lib/plan.js";
import { co2Kg, fmtCo2 } from "./lib/carbon.js";
import { VISA_ZONES, VISA_ENTRIES, VISA_KINDS, visaStatus, visaFor, visaPlace, maskNo, byRecent } from "./lib/visa.js";
import { createGlobe, GROUND_STYLE } from "./globe.js";
import { createRoutes } from "./routes.js";
import { createPlanner } from "./planner.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => Math.round(n).toLocaleString("en-US");
const TODAY = todayISO();
const INKS = ["#FF6F91", "#7CC4FF", "#F6C667", "#5FD6A8", "#A18CFF", "#FF8A5B"];

let REF, LAND = null, globe, routesView = null, planner = null, me = { canWrite: false, features: {} };
let VISAS = [];
let flights = [], tripData = { trips: [], home: null }, FLAGS = new Map(), GROUPS = [], PEOPLE = [{ id: "me", name: "Me" }];
const ui = { person: (() => { try { return localStorage.getItem("wander.person") || "me"; } catch { return "me"; } })(), tab: "overview", year: "all", airline: "all", showCancelled: false, q: "", status: "all", sort: "date", dir: -1, limit: 80, sel: null, editing: null, confirmDel: null, trip: null, replaying: false };

/* ---------------- helpers ---------------- */
async function api(path, opts = {}) {
  let res;
  try { res = await fetch(path, { credentials: "same-origin", ...opts, headers: { ...(opts.body && typeof opts.body === "string" && !opts.raw ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } }); }
  catch { throw new Error(navigator.onLine === false || (opts.method && opts.method !== "GET") ? "You're offline, so this wasn't saved. Try again when you have signal." : "Couldn't reach Wander. Check your connection."); }
  if (!opts.method || opts.method === "GET") offlineBanner(res.headers.get("x-wander-offline") ? res.headers.get("x-wander-saved") : null);
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (res.status === 401 && path !== "/api/login") { showLogin(); }
  if (!res.ok) {
    const gateway = [502, 503, 504, 520, 521, 522, 523, 524].includes(res.status);
    const msg = data?.error || (gateway ? `The connection to the Wander server dropped before it answered (HTTP ${res.status}). Try again in a moment; if it keeps happening, check the server logs.` : `Request failed (${res.status})`);
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data;
}
/**
 * Pull down from the top to refresh. Only in the installed app (home screen): there the browser offers no
 * pull-to-refresh of its own, while in a normal tab the browser's own gesture already does this.
 */
function pullToRefresh() {
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (!installed || !("ontouchstart" in window)) return;
  const ind = document.createElement("div"); ind.className = "ptr"; ind.setAttribute("aria-hidden", "true");
  ind.innerHTML = '<span class="ptr-spin"></span><b>Pull to refresh</b>'; document.body.append(ind);
  const label = ind.querySelector("b"), FULL = 72;
  let start = null, pull = 0, busy = false;
  const show = d => { ind.style.transform = `translate(-50%, ${Math.round(d - 56)}px)`; ind.style.opacity = String(Math.min(1, d / 40)); };
  const reset = () => { ind.classList.remove("ready", "busy"); show(0); pull = 0; };
  addEventListener("touchstart", e => {
    const t = e.target;
    start = !busy && e.touches.length === 1 && window.scrollY <= 0 && !t.closest?.(".modal, .drawer, input, textarea, select, .hero:fullscreen, .pseudo-fs")
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  addEventListener("touchmove", e => {
    if (!start) return;
    const dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y;
    if (window.scrollY > 0 || dy < 0 || Math.abs(dx) > Math.abs(dy)) { start = null; reset(); return; } // a scroll or a sideways globe drag
    pull = Math.min(FULL * 1.5, dy * 0.5); show(pull);
    const ready = pull >= FULL; ind.classList.toggle("ready", ready); label.textContent = ready ? "Release to refresh" : "Pull to refresh";
  }, { passive: true });
  addEventListener("touchend", () => {
    if (!start) return;
    start = null;
    if (pull < FULL) { reset(); return; }
    busy = true; ind.classList.add("busy"); label.textContent = "Refreshing…"; show(FULL);
    // A full reload picks up new data and any newly deployed version of the app; offline it comes from the saved copy.
    setTimeout(() => location.reload(), 150);
  }, { passive: true });
  addEventListener("touchcancel", () => { start = null; if (!busy) reset(); }, { passive: true });
}
/** Shown while the service worker answers from the copy saved on this device. */
function offlineBanner(savedAt) {
  let b = $("#offline");
  if (!savedAt) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement("div"); b.id = "offline"; b.className = "offline"; b.setAttribute("role", "status"); document.body.prepend(b); }
  b.textContent = `Offline: showing what was saved on this device ${new Date(savedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.`;
}
function toast(msg, undo, label = "Undo", ms = 5200) {
  const t = $("#toast"); t.innerHTML = `<span>${esc(msg)}</span>`;
  if (undo) { const b = document.createElement("button"); b.textContent = label; b.onclick = () => { t.hidden = true; undo(); }; t.appendChild(b); }
  t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
const ap = c => REF.ap.get(c);
const flag = (cc, w = 40) => cc ? `<img src="https://flagcdn.com/w80/${esc(cc.toLowerCase())}.png" alt="" width="${w}" loading="lazy" data-fb="flag">` : "";
const logo = code => `<span class="logo-box"><img src="https://pics.avs.io/120/48/${esc(code)}.png" alt="${esc(code)}" loading="lazy" data-fb="logo" data-code="${esc(code)}"></span>`;
document.addEventListener("error", e => {
  const img = e.target; if (!(img instanceof HTMLImageElement) || !img.dataset.fb) return;
  if (img.dataset.fb === "logo") { const box = img.parentElement; box.classList.add("txt"); box.textContent = img.dataset.code; }
  else img.remove();
}, true);
const fmtLat = v => `${Math.abs(v).toFixed(2)}°${v >= 0 ? "N" : "S"}`, fmtLon = v => `${Math.abs(v).toFixed(2)}°${v >= 0 ? "E" : "W"}`;

/* ---------------- data views ---------------- */
/* ---------------- people ---------------- */
const whoOf = f => (Array.isArray(f.travellers) ? f.travellers : ["me"]);
const inView = f => (ui.person === "all" ? whoOf(f).length > 0 : whoOf(f).includes(ui.person));
const pColor = id => INKS[Math.max(0, PEOPLE.findIndex(p => p.id === id)) % INKS.length];
const pName = id => PEOPLE.find(p => p.id === id)?.name || id;
const initials = n => String(n).trim().split(/\s+/).map(w => w[0] || "").join("").slice(0, 2).toUpperCase();
const avatar = (id, sm) => `<span class="av${sm ? " sm" : ""}" style="--pc:${pColor(id)}" title="${esc(pName(id))}">${esc(initials(pName(id)))}</span>`;
const defaultWho = () => (ui.person === "all" || !PEOPLE.some(p => p.id === ui.person) ? ["me"] : [ui.person]);
const tripsUrl = () => `/api/trips?person=${encodeURIComponent(ui.person)}`;
const peopleChips = () => PEOPLE.length < 2 ? "" : PEOPLE.map(p => `<button type="button" class="pchip" data-person="${esc(p.id)}" aria-pressed="${ui.person === p.id}" style="--pc:${pColor(p.id)}">${avatar(p.id)}${esc(p.name)}</button>`).join("")
  + `<button type="button" class="pchip" data-person="all" aria-pressed="${ui.person === "all"}"><span class="av fam"></span>Family</button>`;
function renderPeople() {
  const el = $("#people");
  if (PEOPLE.length < 2) { el.innerHTML = ""; return; }
  el.innerHTML = PEOPLE.map(p => `<button type="button" class="pchip" data-person="${esc(p.id)}" aria-pressed="${ui.person === p.id}" style="--pc:${pColor(p.id)}">${avatar(p.id)}${esc(p.name)}</button>`).join("")
    + `<button type="button" class="pchip" data-person="all" aria-pressed="${ui.person === "all"}"><span class="av fam"></span>Family</button>`;
}
async function setPerson(pid) {
  ui.person = pid; ui.trip = null; try { localStorage.setItem("wander.person", pid); } catch { /* private mode */ }
  globe.setHighlight(null); $("#focus").hidden = true;
  tripData = await api(tripsUrl()); renderPeople(); render(); focusVisible();
}
function renderWhoPick(selected) {
  $("#iWho").innerHTML = PEOPLE.map(p => `<label style="--pc:${pColor(p.id)}"><input type="checkbox" value="${esc(p.id)}"${selected.includes(p.id) ? " checked" : ""}>${avatar(p.id, true)}${esc(p.name)}</label>`).join("");
}
function openPeople() {
  const rows = () => $$(".people-list .prow").map(r => ({ id: r.dataset.id || "", name: r.querySelector("input").value.trim() }));
  const row = p => `<div class="prow" data-id="${esc(p.id)}">${avatar(p.id)}<input value="${esc(p.name)}" maxlength="40" aria-label="Name">${p.id === "me" ? '<span class="muted">you</span>' : '<button class="btn small ghost danger" type="button" data-rm>Remove</button>'}</div>`;
  openModal(`<div class="story"><p class="eyebrow">People</p><h2 id="modalTitle">Who travels with you</h2>
    <p class="muted">Flights can belong to any of these people. Switch between their maps from the buttons above the stats.</p>
    <div class="people-list">${PEOPLE.map(row).join("")}</div>
    <div class="inline"><input id="newPerson" placeholder="Add someone, e.g. Kruti" maxlength="40" style="height:36px;border-radius:10px;border:1px solid var(--line-2);background:var(--bg-2);padding:0 12px;flex:1"><button class="btn" type="button" id="addPerson">Add</button></div>
    <p class="err" id="peopleErr"></p><div class="row"><button class="btn primary" type="button" id="savePeople">Save</button></div></div>`);
  const list = $(".people-list");
  list.onclick = e => { if (e.target.closest("[data-rm]")) e.target.closest(".prow").remove(); };
  $("#addPerson").onclick = () => { const n = $("#newPerson").value.trim(); if (!n) return; list.insertAdjacentHTML("beforeend", `<div class="prow" data-id=""><span class="av">${esc(initials(n))}</span><input value="${esc(n)}" maxlength="40" aria-label="Name"><button class="btn small ghost danger" type="button" data-rm>Remove</button></div>`); $("#newPerson").value = ""; };
  $("#savePeople").onclick = async () => {
    try {
      const { people } = await api("/api/people", { method: "PUT", body: JSON.stringify({ people: rows().map(r => ({ id: r.id || r.name, name: r.name })) }) });
      PEOPLE = people; if (!PEOPLE.some(p => p.id === ui.person)) ui.person = "me";
      $("#modal").hidden = true; renderPeople(); await reload(); toast("People saved");
    } catch (e) { $("#peopleErr").textContent = e.message; }
  };
}

/* ---------------- AI settings ---------------- */
async function openAISettings() {
  let s;
  let ws = { url: "" };
  try { [s, ws] = await Promise.all([api("/api/ai/settings"), api("/api/search/settings").catch(() => ({ url: "" }))]); } catch (e) { toast(e.message); return; }
  const P = s.providers;
  openModal(`<div class="story ai-set"><p class="eyebrow">AI settings</p><h2 id="modalTitle">Model and API key</h2>
    <p class="muted">Smart add, Ask, trip names, year in review and Where next use this. Bring your own key from any provider below; it's stored on this server and never sent to the browser.</p>
    <div class="fields">
      <div class="field wide"><label for="aiProv">Provider</label><select id="aiProv">${Object.entries(P).map(([k, p]) => `<option value="${k}"${k === s.provider ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div>
      <div class="field wide"><label for="aiKey">API key</label><input id="aiKey" type="password" autocomplete="off" spellcheck="false"><span class="hint" id="aiKeyHint"></span></div>
      <div class="field wide" id="aiBaseRow"><label for="aiBase">Base URL (optional)</label><input id="aiBase" placeholder="https://api.openai.com/v1" value="${esc(s.baseUrl)}" spellcheck="false"><span class="hint">For OpenRouter, Groq, a local Ollama (http://host:11434/v1) or any other OpenAI-compatible server.</span></div>
      <div class="field"><label for="aiModel">Model</label><input id="aiModel" list="aiModels" value="${esc(s.model)}" spellcheck="false"><span class="hint">Smart add and trip names</span></div>
      <div class="field"><label for="aiSmart">Model for questions</label><input id="aiSmart" list="aiModels" value="${esc(s.smartModel)}" spellcheck="false"><span class="hint">Ask, year in review, Where next. Blank: same as Model.</span></div>
    </div>
    <datalist id="aiModels"></datalist>
    <div class="row"><button class="btn" type="button" id="aiLoad">Load models</button><span class="muted" id="aiListNote"></span></div>
    <p class="err" id="aiErr" role="alert"></p><p class="ok-msg" id="aiOk" role="status"></p>
    <div class="row"><button class="btn primary" type="button" id="aiSave">Save</button><button class="btn" type="button" id="aiTest">Test</button>
      ${s.source === "settings" && s.envKey ? '<button class="btn ghost" type="button" id="aiReset">Use the server’s .env settings</button>' : ""}</div>
    <hr class="sep"><p class="eyebrow">Web search</p><h3>SearXNG</h3>
    <p class="muted">With your own SearXNG, links like Live running status, Coach position and Flight status show their results inside Wander instead of opening Google. On the same Docker network it's usually <span class="mono">http://searxng:8080</span>.</p>
    <div class="fields"><div class="field wide"><label for="srUrl">SearXNG address</label><input id="srUrl" value="${esc(ws.url || "")}" placeholder="http://searxng:8080" spellcheck="false"></div></div>
    <p class="err" id="srErr" role="alert"></p><p class="ok-msg" id="srOk" role="status"></p>
    <div class="row"><button class="btn primary" type="button" id="srSave">Save</button><button class="btn" type="button" id="srTest">Test</button></div>
    <p class="muted mono small">Wander version ${esc(me.version || "unknown")}</p></div>`);
  const prov = () => $("#aiProv").value;
  const sync = () => {
    const k = prov(), p = P[k], same = k === s.provider;
    $("#aiBaseRow").hidden = !p.baseUrl;
    $("#aiKey").placeholder = same && s.keySet ? `Saved (${s.keyHint}). Leave blank to keep it.` : k === s.envProvider && s.envKey ? "Blank: use the server’s GEMINI_API_KEY" : p.keyHint;
    $("#aiKeyHint").innerHTML = `${same && s.keyFromEnv ? "Using the key from the server’s .env. " : ""}<a href="${esc(p.keyUrl)}" target="_blank" rel="noopener">Get a key from ${esc(p.label)}</a>`;
    if (!same) { $("#aiModel").value = p.defaultModel || ""; $("#aiSmart").value = ""; }
    $("#aiModel").placeholder = p.defaultModel || "Load models, or type one";
    $("#aiModels").innerHTML = ""; $("#aiListNote").textContent = "";
  };
  $("#aiProv").onchange = sync; sync();
  const vals = () => ({ provider: prov(), apiKey: $("#aiKey").value.trim(), baseUrl: $("#aiBase").value.trim(), model: $("#aiModel").value.trim(), smartModel: $("#aiSmart").value.trim() });
  const note = (ok, msg) => { $("#aiErr").textContent = ok ? "" : msg; $("#aiOk").textContent = ok ? msg : ""; };
  const busy = (b, on, label) => { b.disabled = on; if (label) b.textContent = label; };
  $("#aiLoad").onclick = async e => {
    busy(e.target, true, "Loading…");
    try {
      const { models } = await api("/api/ai/models", { method: "POST", body: JSON.stringify(vals()) });
      $("#aiModels").innerHTML = models.map(m => `<option value="${esc(m)}">`).join("");
      $("#aiListNote").textContent = `${models.length} models available with this key. Pick one in the Model fields.`;
      note(true, "The key works.");
    } catch (err) { note(false, err.message); }
    busy(e.target, false, "Load models");
  };
  const save = async () => { s = await api("/api/ai/settings", { method: "PUT", body: JSON.stringify(vals()) }); $("#aiKey").value = ""; sync(); await refreshFeatures(); };
  $("#aiSave").onclick = async e => {
    busy(e.target, true);
    try { await save(); note(true, `Saved: ${P[s.provider].label}, ${s.model || "default model"}.`); toast("AI settings saved"); }
    catch (err) { note(false, err.message); }
    busy(e.target, false);
  };
  $("#aiTest").onclick = async e => {
    busy(e.target, true, "Testing…"); note(true, "");
    try {
      await save();
      const r = await api("/api/ai/status");
      if (r.error) note(false, r.error); else note(true, `Working. ${r.model}: ${r.fast}; ${r.smartModel}: ${r.smart}.`);
    } catch (err) { note(false, err.message); }
    busy(e.target, false, "Test");
  };
  const srNote = (ok, msg) => { $("#srErr").textContent = ok ? "" : msg; $("#srOk").textContent = ok ? msg : ""; };
  $("#srTest").onclick = async e => {
    busy(e.target, true, "Testing…");
    try { const r = await api("/api/search/test", { method: "POST", body: JSON.stringify({ url: $("#srUrl").value.trim() }) }); srNote(true, `Working: ${r.results.length} results for "${r.query}".`); }
    catch (err) { srNote(false, err.message); }
    busy(e.target, false, "Test");
  };
  $("#srSave").onclick = async e => {
    busy(e.target, true);
    try { ws = await api("/api/search/settings", { method: "PUT", body: JSON.stringify({ url: $("#srUrl").value.trim() }) }); await refreshFeatures(); srNote(true, ws.url ? "Saved. Search links now open inside Wander." : "Saved. Search is off; links open Google."); }
    catch (err) { srNote(false, err.message); }
    busy(e.target, false);
  };
  const rs = $("#aiReset"); if (rs) rs.onclick = async () => { try { s = await api("/api/ai/settings", { method: "PUT", body: JSON.stringify({ reset: true }) }); await refreshFeatures(); $("#modal").hidden = true; toast("Back to the server’s .env settings"); } catch (err) { note(false, err.message); } };
}
async function refreshFeatures() {
  try { me = await api("/api/me"); document.body.classList.toggle("ai", !!me.features?.ai); } catch { /* keep the old flags */ }
}

function visible(ignoreYear = false) {
  return flights.filter(f => inView(f) && (ignoreYear || ui.year === "all" || f.date.startsWith(ui.year)) && (ui.airline === "all" || f.airline === ui.airline) && (ui.showCancelled || statusOf(f) !== "cancelled"));
}
const flown = list => list.filter(f => statusOf(f) === "flown");

/* ---------------- boot ---------------- */
async function boot() {
  wire();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* offline copy is a bonus */ });
    // On a slow connection the page may start from the copy saved on this device. When a newer version of the app
    // finishes downloading behind it, offer to switch, so a deploy never leaves the phone running old code.
    navigator.serviceWorker.addEventListener("message", e => { if (e.data?.type === "updated") toast("A newer version of Wander has downloaded.", () => location.reload(), "Reload", 60000); });
  }
  // Show errors instead of failing silently: a button that does nothing should at least say why.
  const shown = new Set();
  const report = msg => { msg = String(msg || "Unknown error").slice(0, 160); if (shown.has(msg)) return; shown.add(msg); toast(`Something went wrong: ${msg}`, () => location.reload(), "Reload", 12000); };
  window.addEventListener("error", e => { if (e.message) report(e.message); });
  window.addEventListener("unhandledrejection", e => report(e.reason?.message || e.reason));
  window.addEventListener("online", () => reload().catch(() => {}));
  pullToRefresh();
  // Coming back to the app after a while (switching apps, unlocking the phone) fetches the latest data quietly.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 60_000 && REF) reload().catch(() => {});
  });
  me = await api("/api/me").catch(() => ({ canRead: false }));
  if (!me.canRead) { showLogin(); return; }
  document.body.classList.toggle("readonly", !me.canWrite);
  document.body.classList.toggle("ai", !!me.features?.ai);
  document.body.classList.toggle("lookup", !!me.features?.lookup);
  document.body.classList.toggle("visas", !!me.features?.visas);
  $("#signBtn").hidden = !(me.authEnabled && me.who === "owner");
  const [ref, w110, w50] = await Promise.all(["/data/ref.json", "/data/countries-110m.json", "/data/countries-50m.json"].map(u => fetch(u).then(r => r.json())));
  REF = createRef(ref); LAND = topojson.feature(w110, w110.objects.countries).features.map(f => ({ f, b: d3.geoBounds(f) }));
  globe = createGlobe($("#globe"), {
    world110: w110, world50: w50,
    onAirport: code => showAirport(code),
    onRoute: r => { ui.q = `${r.a.code} ${r.b.code}`; $("#q").value = ui.q; go("logbook"); renderTable(); },
    onHover: h => tip(h),
    onWheelHint: () => { const z = $("#zoomHint"); z.hidden = false; clearTimeout(z.t); z.t = setTimeout(() => (z.hidden = true), 1400); },
    isFree: () => isFullscreen(),
  });
  routesView = createRoutes($("#p-routes"), {
    world110: w110, world50: w50, ref: REF, ap,
    list: () => visible(true), people: peopleChips, // Routes has its own year filter
    // one coloured line per traveller (their avatar colour); none when there's only one person in the logbook
    travellers: f => (PEOPLE.length < 2 ? [] : whoOf(f).map(id => ({ id, name: pName(id), color: pColor(id) }))),
    onPerson: pid => { if (pid !== ui.person) setPerson(pid); },
  });
  planner = createPlanner($("#p-plan"), {
    api, toast, esc, avatar, pName, ap, today: TODAY, land: topojson.feature(w110, w110.objects.countries),
    me: () => me, people: () => PEOPLE, flights: () => flights, visas: () => VISAS, home: () => tripData.home,
    countryName: c => countryName(REF, c), openModal, closeModal: () => ($("#modal").hidden = true), reload,
    // "Add by hand": the Add form, with the trip and travellers filled in so the journey links to the plan
    addByHand: p => { resetForm(); go("add"); $("#iTrip").value = p.title; renderWhoPick(p.travellers); if (p.depart) $("#iDate").value = p.depart; if (p.fromCode) $("#iFrom").value = p.fromCode; if (p.toCode) $("#iTo").value = p.toCode; formHints(); },
  });
  fillLists();
  await reload();
  resetForm();
  // On the move: open straight to Journeys when something leaves within a day or is under way.
  go(location.hash ? location.hash.slice(1) : nextJourney() ? "journeys" : "overview", true);
}
async function reload() {
  const [{ flights: fs }, { people }] = await Promise.all([api("/api/flights"), api("/api/people")]);
  PEOPLE = people; if (ui.person !== "all" && !PEOPLE.some(p => p.id === ui.person)) ui.person = "me";
  flights = fs; tripData = await api(tripsUrl());
  if (me.features?.visas) VISAS = (await api("/api/visas").catch(() => ({ visas: VISAS }))).visas;
  fillFilters(); renderPeople(); render();
}

/* ---------------- render all ---------------- */
function render() {
  ({ groups: GROUPS, flags: FLAGS } = computeFlags(flights));
  const c = $("#rvCount"); c.hidden = !GROUPS.length; c.textContent = GROUPS.length;
  drawGlobeData(); hero(); years();
  const t = ui.tab;
  if (t === "overview") renderOverview();
  if (t === "trips") renderTrips();
  if (t === "journeys") renderJourneys();
  if (t === "routes") routesView?.render(); else routesView?.stop();
  if (t === "plan") planner?.render();
  if (t === "insights") renderInsights();
  if (t === "logbook") renderTable();
  if (t === "review") renderReview();
  if (t === "visas") renderVisas();
  visaCount();
}

function drawGlobeData() {
  const list = visible().filter(f => statusOf(f) !== "cancelled");
  const routes = new Map(), counts = new Map();
  for (const f of list) {
    const up = statusOf(f) === "upcoming", mode = modeOf(f), key = [f.from, f.to].sort().join("-") + (up ? "u" : "") + mode;
    const r = routes.get(key) || { a: ap(f.from), b: ap(f.to), n: 0, up, mode, ids: [], first: f.date, km: f.distanceKm || 0 };
    r.n++; r.ids.push(f.id); if (f.date < r.first) r.first = f.date; routes.set(key, r);
    for (const c of [f.from, f.to]) { const x = counts.get(c) || { n: 0, ids: [] }; x.n++; x.ids.push(f.id); counts.set(c, x); }
  }
  const s = computeStats(flown(list), REF);
  const visitedIds = new Set(flown(list).flatMap(f => [ap(f.from)?.cc, ap(f.to)?.cc]).filter(Boolean).map(cc => REF.countries[cc]?.[1]));
  globe.setData({
    routes: [...routes.values()].filter(r => r.a && r.b).sort((a, b) => a.n - b.n),
    airports: [...counts.entries()].map(([c, x]) => ({ a: ap(c), n: x.n, ids: x.ids })).filter(d => d.a),
    visited: visitedIds, home: tripData.home || s.home,
  });
  const modes = MODES.filter(m => m !== "air" && list.some(f => modeOf(f) === m));
  const lg = $("#legend"); lg.hidden = !modes.length;
  lg.innerHTML = modes.map(m => `<span><i style="background:repeating-linear-gradient(90deg,${GROUND_STYLE[m].color} 0 ${GROUND_STYLE[m].dash[0]}px,transparent 0 ${GROUND_STYLE[m].dash[0] + GROUND_STYLE[m].dash[1]}px)"></i>${MODE_INFO[m].label}</span>`).join("");
  if (!drawGlobeData.done && s.home) { drawGlobeData.done = true; const h = ap(s.home); globe.focusPoints([[h.lon, h.lat]], 10); }
}

function countUp(el, to, dur = 1400) {
  const from = +el.dataset.v || 0; el.dataset.v = to;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = now => { const t = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - t, 3); el.textContent = fmt(from + (to - from) * e); if (t < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function hero() {
  const list = visible(), fl = flown(list), s = computeStats(fl, REF);
  countUp($("#heroKm"), s.km);
  const days = s.min / 1440;
  const who = PEOPLE.length < 2 || ui.person === "me" ? "" : ui.person === "all" ? "Family · " : `${pName(ui.person)} · `;
  $("#heroEyebrow").textContent = who + (ui.year === "all" ? (s.first ? `Since ${MONTHS[+s.first.date.slice(5, 7) - 1]} ${s.first.date.slice(0, 4)}` : "Flights") : `In ${ui.year}`);
  const land = Object.entries(s.ground.by).sort((a, b) => b[1].km - a[1].km).map(([m]) => MODE_INFO[m].label.toLowerCase());
  const byLand = land.length ? `, plus <b>${fmt(s.ground.km)} km</b> by ${land.length > 1 ? land.slice(0, -1).join(", ") + " & " + land.at(-1) : land[0]}` : "";
  $("#heroSub").innerHTML = s.n ? `<b>${(s.km / 40075).toFixed(1)}×</b> around the Earth, and <b>${days >= 1 ? days.toFixed(1) + " days" : hm(s.min) + " hours"}</b> in the air${byLand}.` : "Nothing flown in this view yet.";
  const up = list.filter(f => statusOf(f) === "upcoming" && isAir(f)).length;
  $("#heroStats").innerHTML = [["Flights", s.n], ["Airports", s.airports.size], ["Countries", s.countries.size], [up ? "Upcoming" : "Airlines", up || s.carriers.size]]
    .map(([k, v]) => `<div class="stat"><b>${fmt(v)}</b><span>${k}</span></div>`).join("");
}
function years() {
  const base = flights.filter(f => isAir(f) && (ui.airline === "all" || f.airline === ui.airline) && statusOf(f) !== "cancelled");
  const ys = base.map(f => +f.date.slice(0, 4)); if (!ys.length) { $("#years").innerHTML = ""; return; }
  const range = d3.range(Math.min(...ys), Math.max(...ys, +TODAY.slice(0, 4)) + 1);
  const cnt = new Map(range.map(y => [y, { f: 0, u: 0 }]));
  base.forEach(f => { const c = cnt.get(+f.date.slice(0, 4)); statusOf(f) === "upcoming" ? c.u++ : c.f++; });
  const max = Math.max(1, ...[...cnt.values()].map(c => c.f + c.u));
  $("#years").classList.toggle("filtered", ui.year !== "all");
  $("#yAll").setAttribute("aria-pressed", String(ui.year === "all"));
  $("#years").innerHTML = range.map(y => {
    const c = cnt.get(y), hf = c.f / max * 52, hu = c.u / max * 52;
    return `<button type="button" class="yr${ui.year === String(y) ? " on" : ""}" data-y="${y}" title="${y}: ${c.f} flown${c.u ? `, ${c.u} upcoming` : ""}">
      ${c.u ? `<i class="up" style="height:${hu}px"></i>` : ""}<i style="height:${Math.max(hf, c.f ? 3 : 2)}px;${c.f ? "" : "opacity:.25"}"></i><span>${String(y).slice(2)}</span></button>`;
  }).join("");
}
function setYear(y) { ui.year = y; ui.trip = null; globe.setHighlight(null); $("#focus").hidden = true; render(); focusVisible(); }
function focusVisible() {
  const pts = [...new Set(flown(visible()).flatMap(f => [f.from, f.to]))].map(ap).filter(Boolean).map(a => [a.lon, a.lat]);
  if (pts.length) globe.focusPoints(pts);
}

/* ---------------- globe tooltip & airport card ---------------- */
function tip(h) {
  const t = $("#tip");
  if (!h) { t.hidden = true; return; }
  if (h.kind === "airport") { const d = h.data; t.innerHTML = `<b>${d.a.code}</b> ${esc(d.a.city || "")}<br>${esc(d.a.name)}<br>${d.n} visit${d.n > 1 ? "s" : ""}`; }
  else { const r = h.data; t.innerHTML = `<b>${r.a.code} ⇄ ${r.b.code}</b><br>${esc(r.a.city)} – ${esc(r.b.city)}<br>${r.mode === "air" ? "" : MODE_INFO[r.mode].icon + " "}${r.n} ${r.mode === "air" ? "flight" : MODE_INFO[r.mode].label.toLowerCase() + " journey"}${r.n > 1 ? "s" : ""} · ${fmt(r.mode === "air" ? hav(r.a, r.b) : r.km)} km${r.up ? " · upcoming" : ""}`; }
  t.hidden = false;
  const wrap = $("#globeWrap").getBoundingClientRect();
  t.style.left = Math.min(h.x + 14, wrap.width - t.offsetWidth - 6) + "px"; t.style.top = Math.max(6, h.y - t.offsetHeight - 10) + "px";
}
function showAirport(code) {
  const a = ap(code), fs = flown(visible()).filter(f => f.from === code || f.to === code).sort((x, y) => x.date.localeCompare(y.date));
  const partners = new Map(); fs.forEach(f => { const o = f.from === code ? f.to : f.from; partners.set(o, (partners.get(o) || 0) + 1); });
  const top = [...partners.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([c, n]) => `${c} ×${n}`).join(", ");
  const el = $("#focus"); el.hidden = false;
  el.innerHTML = `<button class="btn ghost small x" type="button" aria-label="Close">✕</button>
    <p class="eyebrow">${flag(a.cc, 18)} ${esc(countryName(REF, a.cc))}</p><h3>${code} · ${esc(a.city || "")}</h3><div class="muted">${esc(a.name)}</div>
    <dl><dt>Visits</dt><dd class="mono">${fs.length}</dd><dt>First</dt><dd>${fs[0] ? niceDate(fs[0].date) : "—"}</dd><dt>Latest</dt><dd>${fs.length ? niceDate(fs.at(-1).date) : "—"}</dd><dt>Most with</dt><dd class="mono">${top || "—"}</dd><dt>Position</dt><dd class="mono">${fmtLat(a.lat)} ${fmtLon(a.lon)}</dd></dl>
    <div class="row"><button class="btn small" type="button" data-show="${code}">Show flights</button>${me.canWrite ? `<button class="btn small ghost" type="button" data-wrong>Wrong airport?</button>` : ""}</div>
    <form class="fix" hidden><label class="muted" for="fixTo">Replace ${code} with</label><div class="inline"><input id="fixTo" list="apList" placeholder="e.g. HKG" maxlength="40" autocomplete="off"><button class="btn small primary" type="submit">Replace in ${flights.filter(f => f.from === code || f.to === code).length} flights</button></div><span class="hint" id="fixHint"></span></form>`;
  el.querySelector(".x").onclick = () => { el.hidden = true; globe.setHighlight(null); };
  const wrong = el.querySelector("[data-wrong]"), fix = el.querySelector(".fix");
  if (wrong) wrong.onclick = () => { fix.hidden = false; fix.querySelector("input").focus(); };
  if (fix) {
    fix.querySelector("input").oninput = e => { const c = e.target.value.trim().slice(0, 3).toUpperCase(), b = ap(c); $("#fixHint").textContent = c.length === 3 ? (b ? `${b.city || b.name}, ${countryName(REF, b.cc)}` : "Unknown airport code") : ""; };
    fix.onsubmit = async e => {
      e.preventDefault();
      const to = fix.querySelector("input").value.trim().slice(0, 3).toUpperCase();
      try {
        const r = await api("/api/airports/replace", { method: "POST", body: JSON.stringify({ from: code, to }) });
        el.hidden = true; await reload();
        toast(`Replaced ${code} with ${to} on ${r.replaced} flight${r.replaced > 1 ? "s" : ""}`, async () => { await api("/api/airports/replace", { method: "POST", body: JSON.stringify({ from: to, to: code, ids: r.ids }) }); await reload(); });
      } catch (err) { $("#fixHint").textContent = err.message; }
    };
  }
  el.querySelector("[data-show]").onclick = () => { ui.q = code; $("#q").value = code; go("logbook"); renderTable(); };
  globe.setHighlight(new Set(fs.map(f => f.id)));
}

/* ---------------- overview ---------------- */
function meter(obj, keys, colors, labels) {
  const tot = keys.reduce((a, k) => a + (obj[k] || 0), 0) || 1, ks = keys.filter(k => obj[k]);
  return `<div class="meter">${ks.map(k => `<i style="width:${(obj[k] / tot * 100).toFixed(2)}%;background:${colors[keys.indexOf(k)]}" title="${labels[keys.indexOf(k)]}: ${obj[k]}"></i>`).join("")}</div>
  <div class="mkey">${ks.map(k => `<span><i style="background:${colors[keys.indexOf(k)]}"></i>${labels[keys.indexOf(k)]} <b>${Math.round(obj[k] / tot * 100)}%</b></span>`).join("")}</div>`;
}
const C5 = ["#FF6F91", "#7CC4FF", "#F6C667", "#A18CFF", "#3A4A6B"];
function miniArc(a, b) {
  if (!a || !b) return "";
  return `<svg class="arc" viewBox="0 0 120 60" aria-hidden="true"><defs><linearGradient id="ga${a.code}${b.code}" x1="0" x2="1"><stop offset="0" stop-color="#FF8A5B"/><stop offset="1" stop-color="#FF4D8D"/></linearGradient></defs><path d="M10 52 Q60 -8 110 52" fill="none" stroke="url(#ga${a.code}${b.code})" stroke-width="2.5" stroke-linecap="round"/><circle cx="10" cy="52" r="3.5" fill="#EEF2F8"/><circle cx="110" cy="52" r="3.5" fill="#EEF2F8"/></svg>`;
}
function renderOverview() {
  const el = $("#p-overview"), list = visible(), fl = flown(list), s = computeStats(fl, REF);
  if (!s.n) { el.innerHTML = emptyState(); return; }
  const countries = [...s.countries.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const visits = new Map(); fl.filter(isAir).forEach(f => new Set([ap(f.from)?.cc, ap(f.to)?.cc]).forEach(cc => cc && visits.set(cc, (visits.get(cc) || 0) + 1)));
  const homeCC = ap(s.home)?.cc;
  const stamps = countries.map(([cc, d], i) => `<div class="stamp${i % 3 === 2 ? " sq" : ""}" style="--ink-c:${INKS[i % INKS.length]};--rot:${((i * 37) % 13) - 6}deg">
      ${flag(cc)}<b>${esc(countryName(REF, cc))}</b><span>${MONTHS[+d.slice(5, 7) - 1].toUpperCase()} ${d.slice(0, 4)}</span><small>${cc === homeCC ? "home" : visits.get(cc) ? `${visits.get(cc)} flight${visits.get(cc) === 1 ? "" : "s"}` : "overland"}</small></div>`).join("");
  const rec = (label, big, sub, arc) => `<div class="card rec"><h3>${label}</h3><div class="big">${big}</div><p>${sub}</p>${arc || ""}</div>`;
  const R = f => f ? `<span class="mono">${f.from}→${f.to}</span>` : "—";
  const als = [...s.carriers.entries()].sort((a, b) => b[1] - a[1]);
  el.innerHTML = `
  <div class="sec"><div class="sec-head"><h2>Passport <em>· ${s.countries.size} countries</em></h2><p>Stamped in the order you first arrived.</p></div><div class="stamps">${stamps}</div></div>

  <div class="sec"><div class="sec-head"><h2>Records</h2></div><div class="records">
    ${rec("Longest flight", `${fmt(s.longest.distanceKm)} <small class="muted">km</small>`, `${R(s.longest)} · ${fnPretty(s.longest)} · ${niceDate(s.longest.date)}`, miniArc(ap(s.longest.from), ap(s.longest.to)))}
    ${rec("Shortest flight", `${fmt(s.shortest.distanceKm)} <small class="muted">km</small>`, `${R(s.shortest)} · ${fnPretty(s.shortest)} · ${niceDate(s.shortest.date)}`)}
    ${rec("Furthest from home", s.far ? `<span class="mono">${s.far.a.code}</span> ${esc(s.far.a.city)}` : "—", s.far ? `${fmt(s.far.k)} km from ${s.home}` : "")}
    ${rec("Home base", `<span class="mono">${s.home}</span> ${esc(ap(s.home)?.city || "")}`, `${Math.round((s.homeShare || 0) * 100)}% of your flights start or end here`)}
    ${rec("Northernmost", `<span class="mono">${s.north.code}</span> ${esc(s.north.city)}`, fmtLat(s.north.lat))}
    ${rec("Southernmost", `<span class="mono">${s.south.code}</span> ${esc(s.south.city)}`, fmtLat(s.south.lat))}
    ${rec("Easternmost", `<span class="mono">${s.east.code}</span> ${esc(s.east.city)}`, fmtLon(s.east.lon))}
    ${rec("Westernmost", `<span class="mono">${s.west.code}</span> ${esc(s.west.city)}`, fmtLon(s.west.lon))}
  </div></div>

  <div class="sec"><div class="sec-head"><h2>Airlines <em>· ${s.carriers.size}</em></h2></div><div class="airlines">
    ${als.map(([c, n]) => `<div class="al">${logo(c)}<div><b>${esc(airlineName(REF, c))}</b><small>${DEFUNCT[c] ? `<span class="tag gone" title="${esc(DEFUNCT[c])}">${/Merged/.test(DEFUNCT[c]) ? "merged" : "defunct"} ${DEFUNCT[c].slice(-4)}</span>` : `${Math.round(n / s.n * 100)}% of flights`}</small></div><span class="n">${n}</span></div>`).join("")}
  </div></div>

  <div class="sec ai-only"><div class="sec-head"><h2>Where next <em>· ideas from AI</em></h2><p>Places you haven't been, reachable from ${esc(s.home)}.</p><button class="btn" type="button" id="nextBtn">Suggest destinations</button></div><div id="ideas"></div></div>

  <div class="sec"><div class="sec-head"><h2>The numbers</h2><p>The same figures OpenFlights shows, and a few more.</p></div><div class="grid">
    <div class="card"><h3>Unique</h3><dl class="kv"><dt>Airports</dt><dd>${s.airports.size}</dd><dt>Airlines</dt><dd>${s.carriers.size}</dd><dt>Countries</dt><dd>${s.countries.size}</dd><dt>Aircraft types</dt><dd>${s.planes.size}</dd><dt>Routes</dt><dd>${s.routes.size}</dd></dl></div>
    <div class="card"><h3>Distance</h3><dl class="kv"><dt>Total flown</dt><dd>${fmt(s.km)} km</dd><dt>Around the world</dt><dd>${(s.km / 40075).toFixed(2)}×</dd><dt>To the Moon</dt><dd>${(s.km / 384400).toFixed(3)}×</dd><dt>To Mars</dt><dd>${(s.km / 56e6).toFixed(4)}×</dd><dt>Average flight</dt><dd>${fmt(s.km / s.n)} km <small>· ${hm(s.min / s.n)}</small></dd></dl></div>
    <div class="card"><h3>Seat & cabin</h3>${meter(s.seat, ["window", "middle", "aisle", "unknown"], C5.slice(0, 3).concat(C5[4]), ["Window", "Middle", "Aisle", "Not recorded"])}${meter(s.cabin, CABINS, C5, ["Economy", "Premium", "Business", "First"])}</div>
    <div class="card"><h3>Reason & reach</h3>${meter(s.reason, REASONS, C5, ["Leisure", "Business", "Crew", "Other"])}${meter({ d: s.dom, i: s.intl }, ["d", "i"], C5, ["Domestic", "International"])}</div>
    ${s.ground.n ? `<div class="card"><h3>On the ground</h3><dl class="kv">${Object.entries(s.ground.by).sort((a, b) => b[1].n - a[1].n).map(([m, g]) => `<dt>${MODE_INFO[m].icon} ${MODE_INFO[m].label}</dt><dd>${g.n} · ${fmt(g.km)} km <small>· ${hm(g.min)}</small></dd>`).join("")}<dt>Share of distance</dt><dd>${Math.round(s.ground.km / (s.ground.km + s.km) * 100)}%</dd></dl><p class="muted small">Not counted in the flight figures above. Road and rail distances are estimates unless you enter them.</p></div>` : ""}
  </div></div>`;
  const nb = $("#nextBtn"); if (nb) nb.onclick = whereNext;
}
async function whereNext() {
  const b = $("#nextBtn"), box = $("#ideas"); b.disabled = true; b.textContent = "Thinking…";
  try {
    const { ideas } = await api("/api/ai/next", { method: "POST", body: "{}" });
    box.innerHTML = `<div class="ideas">${ideas.map(i => `<div class="idea"><span class="tag ai">${esc(i.iata)}</span><h3>${esc(i.city)}</h3><p>${esc(i.why)}</p><div class="meta"><span>${esc(i.country)}</span><span>✈ ${esc(i.flightTime || "")}</span><span>Best: ${esc(i.bestMonths || "")}</span></div></div>`).join("")}</div>`;
    b.textContent = "Suggest again";
  } catch (e) { box.innerHTML = `<div class="empty-ai">${esc(e.message)}</div>`; b.textContent = "Try again"; }
  b.disabled = false;
}
function emptyState() {
  return `<div class="empty"><h2>No flights here yet</h2><p>${me.canWrite ? "Add one, paste a booking into Smart add, or import an OpenFlights CSV from the Logbook." : "Nothing to show for this filter."}</p></div>`;
}

/* ---------------- journeys: the next trains and flights, for use on the way ---------------- */
const depTime = f => new Date(`${f.date}T${f.time || "00:00"}:00`);
function arrTime(f) {
  if (f.rail?.arr) { const d = new Date(`${f.date}T${f.rail.arr}:00`); d.setDate(d.getDate() + (f.rail.arrDay || 0)); return d; }
  return new Date(depTime(f).getTime() + durMin(f) * 60000);
}
const liveLegs = () => flights.filter(f => inView(f) && statusOf(f) !== "cancelled");
/** A leg leaving within 24 hours, or under way now. */
function nextJourney() {
  const now = Date.now();
  return liveLegs().find(f => f.time && depTime(f) - now < 864e5 && arrTime(f) > now - 36e5);
}
function untilText(f) {
  const now = Date.now(), dep = depTime(f), arr = arrTime(f), d = dayDiff(TODAY, f.date);
  const day = d === 0 ? "Today" : d === 1 ? "Tomorrow" : d === -1 ? "Yesterday" : niceDate(f.date);
  if (!f.time) return day;
  if (now >= dep && now < arr) return `${day} · ${f.time} · <b class="live">under way, arrives ${arr.toTimeString().slice(0, 5)}</b>`;
  if (now >= arr) return `${day} · ${f.time} · arrived`;
  const m = Math.round((dep - now) / 60000), h = Math.floor(m / 60);
  return `${day} · ${f.time} · <b>in ${h >= 48 ? `${Math.round(h / 24)} days` : h ? `${h} h ${m % 60} m` : `${m} min`}</b>`;
}
function renderJourneys() {
  const el = $("#p-journeys"), now = Date.now();
  const list = liveLegs().filter(f => arrTime(f) > now - 2 * 864e5).sort((a, b) => depTime(a) - depTime(b)).slice(0, 20);
  if (!list.length) { el.innerHTML = `<div class="empty"><h2>No journeys coming up</h2><p>Add a flight or train with a future date and it appears here as a ticket, with your PNR, coach and berth, and quick links for status.</p></div>`; return; }
  const stnName = (code, apc) => STATIONS[code]?.[0] || ap(apc)?.city || "";
  const card = f => {
    const mode = modeOf(f), r = f.rail || {}, intl = mode === "train" && intlRail(f), train = mode === "train" && !intl;
    const head = mode === "train" ? `🚆 ${esc([intl && f.operator, f.flight].filter(Boolean).join(" ") || "Train")}` : isAir(f) ? `✈ ${esc(fnPretty(f) || "Flight")}` : `${MODE_INFO[mode].icon} ${esc(legName(f))}`;
    const from = train && r.fromStn ? r.fromStn : f.from, to = train && r.toStn ? r.toStn : f.to;
    const kind = statusKind(r.status);
    const pax = (r.passengers || []).map((p, i) => `<div class="jp">${avatar(p.who || whoOf(f)[i] || "me", true)}<span>${esc(pName(p.who || whoOf(f)[i] || "me"))}</span>
      <b class="berth">${esc(intl ? [p.coach && `Coach ${p.coach}`, p.berth && `Seat ${p.berth}`].filter(Boolean).join(" · ") || "—" : [p.coach, p.berth].filter(Boolean).join(" · ") || "—")}</b><small>${esc(BERTH_TYPES[p.berthType] || "")}</small>${p.status ? `<span class="chip ${statusKind(p.status)}">${esc(p.status)}</span>` : ""}</div>`).join("");
    const links = legLinks({ ...f, mode, rail: intl ? { ...r, intl: true } : f.rail }).map(l => l.q && me.features?.search
      ? `<button class="btn small ghost" type="button" data-search="${esc(l.q)}" data-label="${esc(l.label)}">🔎 ${esc(l.label)}</button>`
      : `<a class="btn small${l.official ? "" : " ghost"}" href="${esc(l.href)}" ${/^https?:/.test(l.href) ? 'target="_blank" rel="noopener"' : ""} title="${esc(l.note || (l.official ? "Official Indian Railways site" : ""))}"${l.copy ? ` data-copy="${esc(l.copy)}"` : ""}>${esc(l.label)}</a>`).join("");
    return `<article class="jcard${nextJourney() === f ? " next" : ""}" data-id="${esc(f.id)}">
      <div class="jtop"><span class="jmode">${head}</span><span class="jwhen">${untilText(f)}</span></div>
      ${r.trainName ? `<h3>${esc(r.trainName)}</h3>` : ""}
      <div class="jroute"><div><b>${esc(from)}</b><small>${esc(intl ? r.fromName || ap(f.from)?.city || "" : stnName(from, f.from))}</small><span>${esc(f.time || "")}</span></div><i>${isAir(f) ? "✈" : MODE_INFO[mode].icon}</i>
        <div><b>${esc(to)}</b><small>${esc(intl ? r.toName || ap(f.to)?.city || "" : stnName(to, f.to))}</small><span>${esc(r.arr ? r.arr + (r.arrDay ? ` +${r.arrDay}` : "") : "")}</span></div></div>
      <div class="jmeta">${r.status ? `<span class="chip ${kind}">${esc(r.status)}</span>` : ""}${r.cls ? `<span>${esc(r.cls)} · ${esc(RAIL_CLASSES[r.cls])}</span>` : ""}${r.fare ? `<span>${esc(r.fare)}</span>` : ""}${r.quota && r.quota !== "GN" ? `<span>${esc(RAIL_QUOTAS[r.quota])}</span>` : ""}
        ${train ? `<span>${r.chart ? "Chart prepared" : "Chart not prepared yet"}</span>` : ""}${r.platform ? `<span>Platform <b>${esc(r.platform)}</b></span>` : ""}${!train && !intl && f.seat ? `<span>Seat <b>${esc(f.seat)}</b></span>` : ""}
        ${r.updatedAt ? `<span class="muted">updated ${esc(new Date(r.updatedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</span>` : ""}</div>
      ${train && f.pnr ? chanceBlock(r.prediction) : ""}
      ${visaChips(f)}
      ${f.pnr ? `<div class="jpnr">${train ? "PNR" : "Booking ref"} <b class="mono">${esc(f.pnr)}</b><button class="btn small ghost" type="button" data-copy="${esc(f.pnr)}">Copy</button></div>` : ""}
      ${pax ? `<div class="jpax">${pax}</div>` : ""}
      ${links ? `<div class="jlinks">${links}</div>` : ""}
      <div class="row owner-only">${train ? '<button class="btn small" type="button" data-upd>Update status</button>' : ""}${train && f.pnr ? '<button class="btn small" type="button" data-chance title="Asks ConfirmTkt (sends only the PNR)">📊 Confirmation chance</button>' : ""}<button class="btn small ghost" type="button" data-edit>Edit</button></div>
    </article>`;
  };
  el.innerHTML = `<div class="sec-head"><h2>Journeys</h2><p>Your next trains and flights. Tickets are saved on this device too, so they open without signal.</p></div><div class="jlist">${list.map(card).join("")}</div>`;
  el.onclick = async e => {
    const c = e.target.closest("[data-copy]");
    if (c) { if (c.tagName === "A") { try { await navigator.clipboard.writeText(c.dataset.copy); toast(`PNR ${c.dataset.copy} copied: paste it on the page that opens`); } catch { /* opening the link is enough */ } return; }
      try { await navigator.clipboard.writeText(c.dataset.copy); toast("Copied"); } catch { toast(c.dataset.copy); } return; }
    const card = e.target.closest(".jcard"), f = card && flights.find(x => x.id === card.dataset.id); if (!f) return;
    if (e.target.closest("[data-edit]")) { loadForm(f); go("add"); }
    if (e.target.closest("[data-upd]")) openRailUpdate(f);
    const cb = e.target.closest("[data-chance]");
    if (cb) {
      cb.disabled = true; cb.textContent = "Asking ConfirmTkt…";
      try {
        const { flight: doc, cached } = await api(`/api/flights/${encodeURIComponent(f.id)}/chance`, { method: "POST", body: "{}" });
        Object.assign(f, doc); renderJourneys();
        toast(cached ? "Checked under 2 minutes ago, so that reading is shown" : "Confirmation chance updated from ConfirmTkt");
      } catch (err) {
        cb.disabled = false; cb.textContent = "📊 Confirmation chance";
        toast(err.message, () => window.open(`https://www.confirmtkt.com/pnr-status/${encodeURIComponent(f.pnr)}`, "_blank", "noopener"), "Open ConfirmTkt", 12000);
      }
    }
    const sb = e.target.closest("[data-search]");
    if (sb) openSearch(sb.dataset.search, `${sb.dataset.label} · ${legName(f)}`);
  };
}
/** ConfirmTkt's latest reading for a train ticket: the chance as a bar, its label, its statuses and how old it is. */
function chanceBlock(p) {
  if (!p) return "";
  const n = Number.isFinite(p.chance) ? p.chance : null;
  const kind = n == null ? "" : n >= 80 ? "ok" : n >= 50 ? "rac" : "wl";
  const ago = (() => { const m = Math.round((Date.now() - Date.parse(p.at)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : niceDate(p.at.slice(0, 10)); })();
  return `<div class="jchance">
    <div class="jchance-top"><span>Confirmation chance</span>${n != null ? `<b class="chip ${kind}">${n}%</b>` : p.label ? `<b class="chip">${esc(p.label)}</b>` : ""}</div>
    ${n != null ? `<div class="vbar"><i style="width:${n}%"></i></div>` : ""}
    <small>${[p.label && n != null ? esc(p.label) : "", p.currentStatus ? `Now ${esc(p.currentStatus)}` : "", p.bookingStatus ? `booked ${esc(p.bookingStatus)}` : "", p.chart ? `chart ${esc(p.chart)}` : ""].filter(Boolean).join(" · ")}${p.at ? ` · ConfirmTkt, ${ago}` : ""}</small>
  </div>`;
}
/** Web search through the server's SearXNG, shown in place; the AI can boil the snippets down to an answer. */
async function openSearch(q, title) {
  const google = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  openModal(`<div class="story search"><p class="eyebrow">Web search</p><h2 id="modalTitle">${esc(title)}</h2><p class="muted mono small">${esc(q)}</p>
    <div class="digest" id="sAns" hidden></div><div id="sRes"><p class="muted">Searching…</p></div>
    <div class="row">${me.features?.ai ? '<button class="btn" type="button" id="sAi" disabled><span class="spark">✦</span> Summarise with AI</button>' : ""}<a class="btn ghost" href="${esc(google)}" target="_blank" rel="noopener">Search on Google</a></div></div>`);
  let found;
  try { found = await api(`/api/search?q=${encodeURIComponent(q)}`); }
  catch (e) { if ($("#sRes")) $("#sRes").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const box = $("#sRes"); if (!box) return; // closed meanwhile
  box.innerHTML = (found.answers.length ? `<div class="sanswer">${found.answers.map(a => `<p>${esc(a)}</p>`).join("")}</div>` : "") +
    (found.results.length ? `<ol class="sres">${found.results.map(r => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener"><b>${esc(r.title)}</b></a><small>${esc(r.site)}${r.published ? ` · ${esc(r.published.slice(0, 10))}` : ""}</small>${r.snippet ? `<p>${esc(r.snippet)}</p>` : ""}</li>`).join("")}</ol>` : '<p class="muted">No results. Try Google below.</p>');
  const ai = $("#sAi"); if (!ai || !found.results.length) return;
  ai.disabled = false;
  ai.onclick = async () => {
    ai.disabled = true; ai.textContent = "Reading the results…";
    const out = $("#sAns");
    try { const { answer } = await api("/api/ai/digest", { method: "POST", body: JSON.stringify({ question: title, results: found.results }) }); out.hidden = false; out.innerHTML = `<p>${esc(answer)}</p><small>From the search snippets below, which can be out of date. Open a result to check.</small>`; ai.remove(); }
    catch (e) { out.hidden = false; out.innerHTML = `<p class="err">${esc(e.message)}</p>`; ai.disabled = false; ai.innerHTML = '<span class="spark">✦</span> Try again'; }
  };
}

/** Quick update while travelling: booking status, chart, platform and each person's coach and berth. */
function openRailUpdate(f) {
  const r = f.rail || {}, who = whoOf(f);
  const pax = who.map((id, i) => ({ who: id, ...((r.passengers || []).find(p => p.who === id) || (r.passengers || [])[i] || {}) }));
  openModal(`<div class="story"><p class="eyebrow">${esc(f.flight || "Train")} · ${esc(niceDate(f.date))}</p><h2 id="modalTitle">Update this ticket</h2>
    <p class="muted">After the chart is prepared, copy the coach and berth from the PNR status page or the SMS.</p>
    <div class="fields">
      <div class="field"><label for="uStatus">Booking status</label><input id="uStatus" value="${esc(r.status || "")}" placeholder="CNF, RAC 12, WL 34" autocapitalize="characters"></div>
      <div class="field"><label for="uPlatform">Platform</label><input id="uPlatform" value="${esc(r.platform || "")}" maxlength="6"></div>
      <div class="field"><span class="flabel">Chart</span><label class="check"><input type="checkbox" id="uChart"${r.chart ? " checked" : ""}> Chart prepared</label></div>
    </div>
    <div class="pax">${pax.map(p => `<div class="paxrow" data-who="${esc(p.who)}">${avatar(p.who, true)}<span class="pn">${esc(pName(p.who))}</span>
      <input data-k="coach" value="${esc(p.coach || "")}" placeholder="Coach" maxlength="5" autocapitalize="characters"><input data-k="berth" value="${esc(p.berth || "")}" placeholder="Berth" maxlength="4" inputmode="numeric">
      <select data-k="berthType"><option value="">Type</option>${Object.entries(BERTH_TYPES).map(([c, n]) => `<option value="${c}"${p.berthType === c ? " selected" : ""}>${c} · ${n}</option>`).join("")}</select>
      <input data-k="status" value="${esc(p.status || "")}" placeholder="Status" maxlength="20" autocapitalize="characters"></div>`).join("")}</div>
    <p class="err" id="uErr"></p><div class="row"><button class="btn primary" type="button" id="uSave">Save</button></div></div>`);
  $("#uSave").onclick = async () => {
    const passengers = $$("#modalBody .paxrow").map(row => ({ who: row.dataset.who, ...Object.fromEntries([...row.querySelectorAll("[data-k]")].map(i => [i.dataset.k, i.value])) }));
    const rail = { ...r, status: $("#uStatus").value, platform: $("#uPlatform").value, chart: $("#uChart").checked, passengers };
    try {
      const doc = await api(`/api/flights/${encodeURIComponent(f.id)}`, { method: "PATCH", body: JSON.stringify({ rail }) });
      Object.assign(f, doc); $("#modal").hidden = true; renderJourneys(); toast("Ticket updated");
    } catch (e) { $("#uErr").textContent = e.message; }
  };
}

/* ---------------- visas: what's in the passport, and what each one still allows ---------------- */
const ccOfAp = code => ap(code)?.cc;
const vStatus = v => visaStatus(v, { legs: flights.filter(f => whoOf(f).includes(v.person)), ccOf: ccOfAp, today: TODAY });
const vPlace = v => visaPlace(v, c => countryName(REF, c));
const vFlag = v => (VISA_ZONES[v.country] ? '<span class="vflag eu" aria-hidden="true">★</span>' : flag(v.country, 34));
const STATE = { valid: ["ok", "Valid"], expiring: ["rac", "Expiring soon"], upcoming: ["", "Not valid yet"], expired: ["wl", "Expired"] };
/** Visas that need a look: expiring soon, or a stay or entry problem. Shown as the count on the tab. */
function visaCount() {
  const c = $("#vsCount"); if (!c) return;
  const n = me.features?.visas ? VISAS.filter(v => { const s = vStatus(v); return s.state === "expiring" || s.warnings.some(w => w.kind === "bad"); }).length : 0;
  c.hidden = !n; c.textContent = n;
}
/** On an upcoming journey into a country, say whether each traveller's visa (if one is saved) covers the date. */
function visaChips(f) {
  if (!VISAS.length || statusOf(f) !== "upcoming") return "";
  const a = ccOfAp(f.from), b = ccOfAp(f.to); if (!a || !b || a === b) return "";
  const chips = whoOf(f).map(p => {
    const r = visaFor(VISAS, p, b, f.date); if (!r.has) return "";
    const who = PEOPLE.length > 1 ? `${esc(pName(p))}: ` : "";
    return r.visa ? `<span class="chip ok" title="${esc(vPlace(r.visa))} visa valid until ${esc(niceDate(r.visa.validUntil))}">🛂 ${who}visa valid to ${esc(niceDate(r.visa.validUntil))}</span>`
      : `<span class="chip wl" title="The saved ${esc(vPlace(r.latest))} visa ended ${esc(niceDate(r.latest.validUntil))}">🛂 ${who}no valid visa on this date</span>`;
  }).join("");
  return chips ? `<div class="jmeta">${chips}</div>` : "";
}
function renderVisas() {
  const el = $("#p-visas");
  el.onclick = onVisasClick;
  const head = `<div class="sec-head"><h2>Visas <em>· ${VISAS.length}</em></h2><p>What each visa allows, and what's used. Entries and stays come from your logged journeys.</p><span class="vhead-btns">${VISAS.length ? `<a class="btn" href="/api/visas/export.xlsx" download title="Every visa with full details, for filling in forms">⬇ Excel</a>` : ""}<button class="btn primary" type="button" data-vadd>📷 Add a visa</button></span></div>`;
  if (!VISAS.length) {
    el.innerHTML = head + `<div class="empty"><h2>No visas yet</h2><p>Photograph the visa page in your passport and Wander reads the country, dates, entries and stay limit for you to check. Or type them in.</p><p><button class="btn primary" type="button" data-vadd>📷 Photograph a visa</button></p></div>`;
    return;
  }
  // Newest first (by issue date); expired visas sit in their own fold below, also newest first.
  const rows = [...VISAS].sort(byRecent).map(v => ({ v, s: vStatus(v) }));
  const live = rows.filter(r => r.s.state !== "expired"), old = rows.filter(r => r.s.state === "expired");
  const card = ({ v, s }) => {
    const [cls, label] = STATE[s.state];
    const pct = s.span ? Math.round((s.elapsed / s.span) * 100) : 0;
    const big = s.state === "expired" ? `<b>${esc(niceDate(v.validUntil))}</b><span>expired</span>` : s.state === "upcoming" ? `<b>${esc(niceDate(v.validFrom))}</b><span>valid from</span>` : `<b>${fmt(s.daysLeft)}</b><span>day${s.daysLeft === 1 ? "" : "s"} left</span>`;
    const entries = s.allowed ? `<span>Entries <b>${s.used} of ${s.allowed}</b> used${s.planned ? ` · ${s.planned} planned` : ""}</span>` : `<span>Entries used <b>${s.used}</b>${s.planned ? ` · ${s.planned} planned` : ""}</span>`;
    const stays = s.stays.map(x => `<li><span class="mono">${esc(x.in ? niceDate(x.in) : "?")} → ${esc(x.out ? niceDate(x.out) : x.planned ? "?" : "now")}</span><b>${x.days ? `${x.days} d` : ""}</b>${x.over ? '<span class="chip wl">over limit</span>' : ""}${x.planned ? '<span class="chip">planned</span>' : x.open && x.in ? '<span class="chip ok">there now</span>' : ""}</li>`).join("");
    const warn = s.warnings.map(w => `<p class="vwarn ${w.kind}">${esc(w.text)}</p>`).join("");
    const sub = [v.kind, v.category, VISA_ENTRIES[v.entries]].filter(Boolean).map(esc).join(" · ");
    return `<article class="vcard ${s.state}" data-vid="${esc(v.id)}">
      <div class="vtop">${vFlag(v)}<div class="vname"><h3>${esc(vPlace(v))}</h3><small>${sub || "Visa"}</small></div><span class="vwho">${avatar(v.person, true)}${esc(pName(v.person))}</span></div>
      <div class="vdays">${big}<span class="chip ${cls}">${label}</span></div>
      ${v.validFrom ? `<div class="vbar" role="img" aria-label="${pct}% of the validity has passed"><i style="width:${pct}%"></i></div>` : ""}
      <p class="vdates mono">${v.validFrom ? `${esc(niceDate(v.validFrom))} → ` : "until "}${esc(niceDate(v.validUntil))}</p>
      <div class="jmeta">${entries}${v.maxStay ? `<span>Stay up to <b>${v.maxStay} days</b> per visit</span>` : ""}${s.days180 !== null ? `<span>Schengen days in last 180: <b>${s.days180} / 90</b></span>` : ""}</div>
      ${warn}
      ${stays ? `<details class="vstays"><summary>Visits on this visa (${s.stays.length})</summary><ul>${stays}</ul></details>` : ""}
      ${v.number || v.passportNo ? `<div class="vnums">${v.number ? `<span>Visa no. <button type="button" class="reveal mono" data-reveal="${esc(v.number)}">${esc(maskNo(v.number))}</button></span>` : ""}${v.passportNo ? `<span>Passport <button type="button" class="reveal mono" data-reveal="${esc(v.passportNo)}">${esc(maskNo(v.passportNo))}</button></span>` : ""}</div>` : ""}
      ${v.notes ? `<p class="muted vnotes">${esc(v.notes)}</p>` : ""}
      <div class="row">${v.hasPhoto ? '<button class="btn small" type="button" data-vphoto>View visa page</button>' : ""}${v.hasPhoto && me.features?.ai ? '<button class="btn small" type="button" data-vsync title="Read the saved photo again and refill the form">✦ Read photo again</button>' : ""}<button class="btn small ghost" type="button" data-vedit>Edit</button><button class="btn small ghost danger" type="button" data-vdel>Delete</button></div>
    </article>`;
  };
  el.innerHTML = head + `<div class="jlist">${live.map(card).join("")}</div>` +
    (old.length ? `<details class="vold"><summary>Expired visas (${old.length})</summary><div class="jlist">${old.map(card).join("")}</div></details>` : "");
}
/** One click handler for the Visas screen, set on every render (the empty screen included). */
async function onVisasClick(e) {
  if (e.target.closest("[data-vadd]")) { openVisaForm(); return; }
  const rv = e.target.closest("[data-reveal]");
  if (rv) { const shown = rv.textContent === rv.dataset.reveal; rv.textContent = shown ? maskNo(rv.dataset.reveal) : rv.dataset.reveal; if (!shown) { try { await navigator.clipboard.writeText(rv.dataset.reveal); toast("Shown and copied"); } catch { /* shown is enough */ } } return; }
  const c = e.target.closest("[data-vid]"), v = c && VISAS.find(x => x.id === c.dataset.vid); if (!v) return;
  if (e.target.closest("[data-vphoto]")) openModal(`<div class="story"><p class="eyebrow">${esc(pName(v.person))}</p><h2 id="modalTitle">${esc(vPlace(v))} visa</h2><img class="vphoto" src="/api/visas/${esc(v.id)}/photo" alt="Photo of the ${esc(vPlace(v))} visa page"><p class="muted">Kept on your Wander server, and on this device for offline use until you sign out.</p></div>`);
  if (e.target.closest("[data-vedit]")) openVisaForm(v);
  if (e.target.closest("[data-vsync]")) openVisaForm(v, { autoRead: true });
  const del = e.target.closest("[data-vdel]");
  if (del) {
    if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Tap again to delete"; setTimeout(() => { if (del.isConnected) { delete del.dataset.sure; del.textContent = "Delete"; } }, 4000); return; }
    try { await api(`/api/visas/${encodeURIComponent(v.id)}`, { method: "DELETE" }); VISAS = VISAS.filter(x => x.id !== v.id); renderVisas(); visaCount(); toast("Visa deleted"); }
    catch (err) { toast(err.message); }
  }
}
/**
 * Read a visa photo on the server. The read runs as a job that this polls every 2 seconds, so a slow AI answer never
 * holds one request open long enough for Cloudflare or the phone to cut it off. A brief network drop is retried.
 */
/** Start a slow server job and poll it every 2 s, so no single request has to outlast a proxy's timeout. */
async function pollJob(startPath, body, statusPath, onTick, tooLong) {
  const { job } = await api(startPath, { method: "POST", body: JSON.stringify(body) });
  const t0 = Date.now();
  let misses = 0;
  while (Date.now() - t0 < 200_000) {
    await new Promise(r => setTimeout(r, 2000));
    let j;
    try { j = await api(statusPath + job); misses = 0; }
    catch (e) { if (e.status === 404 || ++misses > 4) throw e; continue; }
    if (j.state === "done") return j;
    if (j.state === "failed") throw Object.assign(new Error(j.error), { status: j.status });
    onTick?.(j.seconds);
  }
  throw new Error(tooLong);
}
async function readVisaPhoto(source, onTick) {
  return pollJob("/api/visas/read/start", source, "/api/visas/read/", onTick, "Reading the photo took too long. Try again, or fill the fields in yourself.");
}
/** Add or edit a visa: photograph the page, let the AI fill the form, check it, save. */
function openVisaForm(v = null, { autoRead = false } = {}) {
  let photo = null; // a new photo (data URL) to save, if any
  const saved = Boolean(v?.hasPhoto); // editing a visa whose photo is already on the server
  const val = k => esc(v?.[k] ?? "");
  const countries = Object.entries(REF.countries).map(([c, [n]]) => [c, n]).sort((a, b) => a[1].localeCompare(b[1]));
  const opts = sel => `<option value="">Choose…</option>${Object.entries(VISA_ZONES).map(([c, z]) => `<option value="${c}"${sel === c ? " selected" : ""}>${esc(z.name)}</option>`).join("")}<option disabled>──────────</option>${countries.map(([c, n]) => `<option value="${c}"${sel === c ? " selected" : ""}>${esc(n)}</option>`).join("")}`;
  const aiNote = me.features?.ai ? "The photo is sent to your AI provider (set under ⚙ AI) to read the text. Nothing is saved until you press Save." : "AI is off, so fill the fields in yourself. Turn it on under ⚙ AI to read photos.";
  openModal(`<div class="story visa-form"><p class="eyebrow">${v ? "Edit visa" : "New visa"}</p><h2 id="modalTitle">${v ? `${esc(vPlace(v))} visa` : "Add a visa"}</h2>
    <div class="vcap">
      <button class="btn primary" type="button" id="vCamBtn">📷 Take a photo</button>
      <button class="btn" type="button" id="vPickBtn">Choose an image</button>
      ${me.features?.ai ? '<button class="btn" type="button" id="vRead" disabled><span class="spark">✦</span> Read the photo</button>' : ""}
      <input type="file" id="vCam" class="vfile" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true">
      <input type="file" id="vPick" class="vfile" accept="image/*" tabindex="-1" aria-hidden="true">
    </div>
    <p class="vstatus" id="vStatus" role="status" hidden></p>
    <p class="muted small">Lay the passport flat in good light, with the whole visa in the frame, including the two lines of &lt;&lt;&lt; at the bottom. ${aiNote}</p>
    <div class="vprev" id="vPrev" hidden><img id="vImg" alt="The visa photo"></div>
    <div id="vChecks"></div>
    <div class="fields">
      <div class="field"><label for="vPerson">Whose visa</label><select id="vPerson">${PEOPLE.map(p => `<option value="${esc(p.id)}"${(v?.person || defaultWho()[0]) === p.id ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div>
      <div class="field"><label for="vCountry">Country</label><select id="vCountry">${opts(v?.country || "")}</select></div>
      <div class="field"><label for="vKind">Type</label><input id="vKind" list="vKinds" value="${val("kind")}" placeholder="Tourist"><datalist id="vKinds">${VISA_KINDS.map(k => `<option value="${esc(k)}">`).join("")}</datalist></div>
      <div class="field"><label for="vCat">Class / category</label><input id="vCat" value="${val("category")}" placeholder="B1/B2, C, Standard Visitor" maxlength="40"></div>
      <div class="field"><label for="vEntries">Entries</label><select id="vEntries"><option value="">Not stated</option>${Object.entries(VISA_ENTRIES).map(([k, n]) => `<option value="${k}"${v?.entries === k ? " selected" : ""}>${n}</option>`).join("")}</select></div>
      <div class="field"><label for="vStay">Stay per visit (days)</label><input id="vStay" inputmode="numeric" value="${v?.maxStay || ""}" placeholder="e.g. 90"></div>
      <div class="field"><label for="vIssued">Issued</label><input type="date" id="vIssued" value="${val("issued")}"></div>
      <div class="field"><label for="vFrom">Valid from</label><input type="date" id="vFrom" value="${val("validFrom")}"></div>
      <div class="field"><label for="vUntil">Valid until</label><input type="date" id="vUntil" value="${val("validUntil")}" required></div>
      <div class="field"><label for="vNumber">Visa number</label><input id="vNumber" value="${val("number")}" autocapitalize="characters" spellcheck="false" maxlength="30"></div>
      <div class="field"><label for="vIssuedAt">Issued at</label><input id="vIssuedAt" value="${val("issuedAt")}" placeholder="Mumbai" maxlength="60"></div>
      <div class="field"><label for="vName">Name on visa</label><input id="vName" value="${val("name")}" maxlength="80"></div>
      <div class="field"><label for="vPassport">Passport number</label><input id="vPassport" value="${val("passportNo")}" autocapitalize="characters" spellcheck="false" maxlength="20"></div>
      <div class="field"><label for="vPassExp">Passport expires</label><input type="date" id="vPassExp" value="${val("passportExpiry")}"></div>
      <div class="field wide"><label for="vNotes">Notes</label><input id="vNotes" value="${val("notes")}" maxlength="500" placeholder="Annotations, conditions"></div>
    </div>
    <label class="check" id="vKeepRow"${saved ? "" : " hidden"}><input type="checkbox" id="vKeep" checked> Keep this photo with the visa in Wander</label>
    <p class="err" id="vErr" role="alert"></p>
    <div class="row"><button class="btn primary" type="button" id="vSave">Save visa</button></div></div>`);
  // Progress and problems show right under the buttons, where the eye is, not at the foot of a long form.
  const status = (text, kind = "") => { const el = $("#vStatus"); if (!el) return; el.hidden = !text; el.className = `vstatus ${kind}`; el.textContent = text || ""; };
  const take = async input => {
    const file = input.files && input.files[0];
    input.value = ""; // so choosing the same photo again still fires
    if (!file) return;
    // iPhones sometimes report no type for a camera photo; accept anything that looks like an image.
    if (file.type && !/^image\//.test(file.type)) { status("That file isn't an image. Take a photo or choose a JPEG or PNG.", "bad"); return; }
    status("Preparing the photo…");
    try { photo = await shrink(file, 2200); }
    catch (err) { photo = null; status(err.message || "This photo couldn't be opened. Try again, or choose it from your photos.", "bad"); return; }
    $("#vImg").src = photo; $("#vPrev").hidden = false; $("#vKeepRow").hidden = false;
    const r = $("#vRead");
    if (r) { r.disabled = false; status("Photo ready. Reading it now…"); r.click(); }
    else status("Photo ready. Fill in the fields below (AI is off, so it can't be read automatically).", "ok");
  };
  $("#vCam").onchange = e => take(e.target);
  $("#vPick").onchange = e => take(e.target);
  $("#vCamBtn").onclick = () => $("#vCam").click();
  $("#vPickBtn").onclick = () => $("#vPick").click();
  if ($("#vRead")) $("#vRead").onclick = async () => {
    const b = $("#vRead"); if (!photo && !saved) { status("Take or choose a photo first.", "bad"); return; }
    b.disabled = true; b.textContent = "Reading the visa…"; $("#vChecks").innerHTML = ""; status("Reading the visa… this can take up to a minute.");
    try {
      const { visa: r, mrz, checks } = await readVisaPhoto(photo ? { image: photo } : { visaId: v.id }, sec => status(`Reading the visa… ${sec} s (usually 10–40 s)`));
      // Fill every field the photo gave (the server has already tidied codes, dates and numbers), and mark them.
      const FIELDS = { person: "#vPerson", country: "#vCountry", kind: "#vKind", category: "#vCat", entries: "#vEntries", maxStay: "#vStay", issued: "#vIssued", validFrom: "#vFrom",
        validUntil: "#vUntil", number: "#vNumber", issuedAt: "#vIssuedAt", name: "#vName", passportNo: "#vPassport", passportExpiry: "#vPassExp", notes: "#vNotes" };
      $$(".visa-form .field.auto").forEach(x => x.classList.toggle("auto", false));
      let n = 0;
      for (const [k, sel] of Object.entries(FIELDS)) {
        const el = $(sel), x = r[k];
        if (x === undefined || x === null || x === "" || x === 0) continue;
        if (el.tagName === "SELECT" && !el.querySelector(`option[value="${CSS.escape(String(x))}"]`)) continue;
        el.value = x; el.closest(".field")?.classList.add("auto"); n++;
      }
      const missing = ["country", "validUntil"].filter(k => !r[k]).map(k => ({ country: "the country", validUntil: "the expiry date" })[k]);
      $("#vChecks").innerHTML = `<p class="vwarn info">Filled ${n} of ${Object.keys(FIELDS).length} fields from the photo (marked ✦). Check each against the visa before saving.${mrz?.ok ? " The machine-readable lines passed their check digits." : ""}</p>` + (checks || []).map(c => `<p class="vwarn warn">${esc(c)}</p>`).join("");
      status(missing.length ? `Filled ${n} fields. Still needed: ${missing.join(" and ")}.` : `Filled ${n} fields from the photo. Check them, then Save.`, missing.length ? "bad" : "ok");
      b.innerHTML = '<span class="spark">✦</span> Read again';
    } catch (err) { status(err.message, "bad"); $("#vChecks").innerHTML = ""; b.innerHTML = '<span class="spark">✦</span> Try again'; }
    b.disabled = false;
  };
  if (saved) {
    $("#vImg").src = `/api/visas/${encodeURIComponent(v.id)}/photo`; $("#vPrev").hidden = false;
    const r = $("#vRead"); if (r) r.disabled = false;
    if (autoRead && r) { status("Reading the saved photo…"); r.click(); }
  }
  $("#vSave").onclick = async () => {
    const body = {
      person: $("#vPerson").value, country: $("#vCountry").value, kind: $("#vKind").value, category: $("#vCat").value, entries: $("#vEntries").value,
      maxStay: $("#vStay").value, issued: $("#vIssued").value, validFrom: $("#vFrom").value, validUntil: $("#vUntil").value, number: $("#vNumber").value,
      issuedAt: $("#vIssuedAt").value, name: $("#vName").value, passportNo: $("#vPassport").value, passportExpiry: $("#vPassExp").value, notes: $("#vNotes").value,
    };
    // Keep ticked: store a new photo if one was taken (the saved one stays otherwise). Unticked: drop any saved photo.
    if ($("#vKeep").checked) {
      if (photo) {
        if (!/^data:image\/(jpeg|png|webp);/.test(photo)) { $("#vErr").textContent = "This photo's format can't be stored. Untick “Keep this photo”, or choose a JPEG."; return; }
        body.photo = photo;
      }
    } else if (saved) body.photo = null;
    const b = $("#vSave"); b.disabled = true;
    try {
      const saved = await api(v ? `/api/visas/${encodeURIComponent(v.id)}` : "/api/visas", { method: v ? "PUT" : "POST", body: JSON.stringify(body) });
      VISAS = [...VISAS.filter(x => x.id !== saved.id), saved];
      $("#modal").hidden = true; if (ui.tab !== "visas") go("visas"); else renderVisas(); visaCount(); toast(v ? "Visa updated" : "Visa saved");
    } catch (err) { $("#vErr").textContent = err.message; b.disabled = false; }
  };
}

/* ---------------- trips ---------------- */
function tripSvg(t) {
  const pts = t.flights.map(id => flights.find(f => f.id === id)).filter(Boolean).flatMap(f => [ap(f.from), ap(f.to)]).filter(Boolean);
  const P = d3.geoNaturalEarth1().fitExtent([[10, 10], [122, 74]], { type: "MultiPoint", coordinates: pts.map(p => [p.lon, p.lat]) });
  if (P.scale() > 2400) P.scale(2400);
  const path = d3.geoPath(P);
  const legs = t.flights.map(id => flights.find(f => f.id === id)).filter(Boolean);
  const arcs = legs.map(f => { const a = ap(f.from), b = ap(f.to); return `<path d="${path({ type: "LineString", coordinates: [[a.lon, a.lat], [b.lon, b.lat]] })}" fill="none" stroke="${statusOf(f) === "upcoming" ? "#7CC4FF" : "url(#tg)"}" stroke-width="1.8" stroke-linecap="round"${statusOf(f) === "upcoming" ? ' stroke-dasharray="3 3"' : ""}/>`; }).join("");
  const dots = [...new Map(pts.map(p => [p.code, p])).values()].map(p => { const [x, y] = P([p.lon, p.lat]); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${p.code === tripData.home ? 3.2 : 2.4}" fill="${p.code === tripData.home ? "#F6C667" : "#EEF2F8"}"/>`; }).join("");
  const lons = pts.map(p => p.lon), lats = pts.map(p => p.lat), pad = 25;
  const box = [Math.min(...lons) - pad, Math.min(...lats) - pad, Math.max(...lons) + pad, Math.max(...lats) + pad];
  const near = (LAND || []).filter(({ b: [[x0, y0], [x1, y1]] }) => x1 >= box[0] && x0 <= box[2] && y1 >= box[1] && y0 <= box[3] && x1 - x0 < 300);
  const land = near.length ? `<path d="${near.map(({ f }) => path(f)).join("")}" fill="#1A2743" stroke="#26365A" stroke-width=".4"/>` : "";
  return `<svg class="mini" viewBox="0 0 132 84" aria-hidden="true"><defs><linearGradient id="tg" x1="0" x2="1"><stop offset="0" stop-color="#FF8A5B"/><stop offset="1" stop-color="#FF4D8D"/></linearGradient><clipPath id="mc"><rect width="132" height="84" rx="10"/></clipPath></defs><g clip-path="url(#mc)">${land}${arcs}${dots}</g></svg>`;
}
function renderTrips() {
  const el = $("#p-trips");
  const base = tripData.trips.filter(t => (ui.year === "all" || t.start.startsWith(ui.year)) && (ui.airline === "all" || t.flights.some(id => flights.find(f => f.id === id)?.airline === ui.airline)));
  if (!ui.tripKind) ui.tripKind = base.filter(t => t.international).length >= 5 ? "abroad" : "all";
  const ts = base.filter(t => ui.tripKind === "all" || (ui.tripKind === "abroad") === t.international);
  if (!ts.length) { el.innerHTML = emptyState(); return; }
  const unnamed = tripData.trips.filter(t => !t.ai).length;
  const byYear = d3.group(ts, t => t.start.slice(0, 4));
  const nAb = base.filter(t => t.international).length;
  el.innerHTML = `<div class="sec-head"><h2>Trips <em>· ${ts.length}</em></h2><p>Flights stitched into journeys: each trip leaves ${esc(tripData.home || "home")} and ends when you land back.</p>
    <div class="seg" role="group" aria-label="Trip type">${[["abroad", `Abroad ${nAb}`], ["domestic", `Domestic ${base.length - nAb}`], ["all", "All"]].map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${ui.tripKind === k}">${l}</button>`).join("")}</div>
    ${me.features?.ai && me.canWrite && unnamed ? `<button class="btn" id="nameBtn" type="button"><span class="spark">✦</span> Name ${unnamed > 40 ? "40" : unnamed} trips with AI</button>` : ""}</div>
  <div class="tl">${[...byYear].map(([y, list]) => {
    const km = list.reduce((a, t) => a + t.km, 0), abroad = list.filter(t => t.international).length;
    return `<div class="tl-year"><h3>${y}</h3><span class="meta">${list.length} trip${list.length > 1 ? "s" : ""} · ${abroad} abroad · ${fmt(km)} km</span>${me.features?.ai ? `<button class="btn small" type="button" data-story="${y}"><span class="spark">✦</span> ${y} in review</button>` : ""}</div>` +
    list.map(t => {
      const legs = t.flights.map(id => flights.find(f => f.id === id)).filter(Boolean);
      const hop = f => isAir(f) ? "<i>→</i>" : `<i class="gm" title="${esc(legName(f))}">${MODE_INFO[modeOf(f)].icon}</i>`;
      // Two airports of one city (Malpensa and Linate) join up: a train from Linate continues a flight into Malpensa.
      const joined = (a, b) => a === b || (ap(a) && ap(b) && hav(ap(a), ap(b)) < 80);
      const chain = legs.map((f, i) => `${i === 0 ? `<b>${f.from}</b>` : f.from !== legs[i - 1].to ? `${joined(f.from, legs[i - 1].to) ? "<i>·</i>" : '<i title="Leg not logged">⋯</i>'}<b>${f.from}</b>` : ""}${hop(f)}<b>${f.to}</b>`).join("");
      const nAir = legs.filter(isAir).length, byMode = MODES.filter(m => m !== "air").map(m => [m, legs.filter(f => modeOf(f) === m).length]).filter(([, n]) => n);
      const legCount = [nAir ? `${nAir} flight${nAir > 1 ? "s" : ""}` : "", ...byMode.map(([m, n]) => `${n} ${MODE_INFO[m].label.toLowerCase()}${n > 1 && m !== "ferry" ? "s" : ""}`)].filter(Boolean).join(" · ");
      return `<article class="trip${ui.trip === t.id ? " picked" : ""}" data-trip="${esc(t.id)}" tabindex="0">
        ${tripSvg(t)}
        <div><div class="when">${t.when.toUpperCase()} · ${t.days} DAY${t.days > 1 ? "S" : ""}${t.upcoming ? ' · <span class="tag up">upcoming</span>' : ""}</div>
          <h4>${esc(t.ai?.name || t.name)}</h4>${t.ai?.summary ? `<p class="sum">${esc(t.ai.summary)}</p>` : ""}<div class="chain">${chain}</div>
        ${me.canWrite && PEOPLE.length > 1 ? `<div class="who-row"><span class="muted">Who went</span>${PEOPLE.map(p => `<button type="button" class="who-tog" data-who="${esc(p.id)}" data-tripid="${esc(t.id)}" aria-pressed="${legs.every(f => whoOf(f).includes(p.id))}" style="--pc:${pColor(p.id)}">${avatar(p.id, true)}${esc(p.name)}</button>`).join("")}</div>` : ""}</div>
        <div class="side"><span class="km">${fmt(t.km)} <small class="muted">km</small></span><span class="flags">${t.countries.filter(c => c !== ap(tripData.home)?.cc).slice(0, 5).map(c => flag(c, 20)).join("")}</span><span class="muted">${legCount}</span></div>
      </article>`;
    }).join("");
  }).join("")}</div>`;
  const nb = $("#nameBtn"); if (nb) nb.onclick = async () => {
    nb.disabled = true; nb.textContent = "Naming…";
    try { await api("/api/ai/trips", { method: "POST", body: JSON.stringify({ person: ui.person }) }); tripData = await api(tripsUrl()); renderTrips(); toast("Trips named"); }
    catch (e) { toast(e.message); nb.disabled = false; nb.textContent = "Try again"; }
  };
}
function selectTrip(id) {
  const t = tripData.trips.find(x => x.id === id); if (!t) return;
  ui.trip = ui.trip === id ? null : id;
  $$(".trip").forEach(a => a.classList.toggle("picked", a.dataset.trip === ui.trip));
  if (!ui.trip) { globe.setHighlight(null); return; }
  globe.setHighlight(new Set(t.flights));
  const pts = t.flights.map(i => flights.find(f => f.id === i)).filter(Boolean).flatMap(f => [ap(f.from), ap(f.to)]).map(a => [a.lon, a.lat]);
  globe.focusPoints(pts);
  $(".hero").scrollIntoView({ behavior: "smooth", block: "start" });
}
async function story(year) {
  openModal(`<div class="story"><p class="eyebrow">${year} in review</p><h2>Writing your year…</h2><p class="muted">The AI is reading ${flights.filter(f => f.date.startsWith(year) && statusOf(f) !== "cancelled").length} flights.</p></div>`);
  try {
    const s = await api("/api/ai/story", { method: "POST", body: JSON.stringify({ year }) });
    openModal(`<div class="story"><p class="eyebrow"><span class="spark">✦</span> ${year} in review</p><h2>${esc(s.title)}</h2><p>${esc(s.story)}</p><ul>${(s.highlights || []).map(h => `<li>${esc(h)}</li>`).join("")}</ul></div>`);
  } catch (e) { openModal(`<div class="story"><h2>Couldn't write it</h2><p>${esc(e.message)}</p></div>`); }
}
function openModal(html) { $("#modalBody").innerHTML = html; $("#modal").hidden = false; }

/* ---------------- insights ---------------- */
function bars(vals, labels, { w = 560, h = 170, hi = -1, color = "url(#bg1)", label = "" } = {}) {
  const pad = { t: 20, b: 22 }, n = vals.length, bw = w / n, max = Math.max(...vals, 1), sc = v => v / max * (h - pad.t - pad.b);
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><defs><linearGradient id="bg1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FF8A5B"/><stop offset="1" stop-color="#FF4D8D"/></linearGradient><linearGradient id="bg2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9FD6FF"/><stop offset="1" stop-color="#5E8BFF"/></linearGradient></defs>
    <line class="gl" x1="0" x2="${w}" y1="${h - pad.b}" y2="${h - pad.b}"/>
    ${vals.map((v, i) => { const x = i * bw + bw * .16, bwid = bw * .68, bh = sc(v);
      return `<rect x="${x}" y="${h - pad.b - bh}" width="${bwid}" height="${bh}" rx="3" fill="${color}" opacity="${hi < 0 || hi === i ? 1 : .45}"><title>${labels[i]}: ${v}</title></rect>` +
        (v ? `<text class="v" x="${x + bwid / 2}" y="${h - pad.b - bh - 6}" text-anchor="middle">${v}</text>` : "") + `<text x="${x + bwid / 2}" y="${h - 6}" text-anchor="middle">${labels[i]}</text>`; }).join("")}</svg>`;
}
function hbars(rows) {
  const max = Math.max(1, ...rows.map(r => r.n));
  return `<div class="hbars">${rows.map(r => `<div class="hbar"><span class="t" title="${esc(r.title || "")}">${r.label}</span><span class="b"><i style="width:${(r.n / max * 100).toFixed(1)}%"></i></span><span class="n">${r.n}</span></div>`).join("")}</div>`;
}
function heatmap(fl) {
  const ys = [...new Set(fl.map(f => f.date.slice(0, 4)))].sort(); if (!ys.length) return "";
  const years = d3.range(+ys[0], +ys.at(-1) + 1).map(String);
  const c = new Map(); fl.forEach(f => { const k = f.date.slice(0, 7); c.set(k, (c.get(k) || 0) + 1); });
  const max = Math.max(1, ...c.values());
  const color = v => v ? d3.interpolateRgb("#3B2A55", "#FF6F91")(Math.sqrt(v / max)) : "";
  return `<div class="heat" style="grid-template-columns:3.2em repeat(12,minmax(0,1fr))"><span></span>${MONTHS.map(m => `<span class="ml">${m[0]}</span>`).join("")}
    ${years.map(y => `<span class="lbl">${y}</span>${MONTHS.map((m, i) => { const k = `${y}-${String(i + 1).padStart(2, "0")}`, v = c.get(k) || 0; return `<span class="c" style="${v ? `background:${color(v)}` : ""}" title="${m} ${y}: ${v} flight${v === 1 ? "" : "s"}"></span>`; }).join("")}`).join("")}</div>`;
}
function renderInsights() {
  const el = $("#p-insights"), fl = flown(visible()), s = computeStats(fl, REF);
  if (!fl.length) { el.innerHTML = emptyState(); return; }
  const yrs = [...s.years.keys()].sort(), yearsAll = d3.range(+yrs[0], +yrs.at(-1) + 1).map(String);
  const peakM = s.months.indexOf(Math.max(...s.months)), peakD = s.dows.indexOf(Math.max(...s.dows));
  const busiest = [...s.years.entries()].sort((a, b) => b[1].n - a[1].n)[0];
  // each traveller's share, the same estimate as on Routes (DESNZ 2024 factors by mode, haul and cabin)
  const co2 = fl.reduce((n, f) => n + co2Kg({ mode: modeOf(f), km: f.distanceKm, cabin: f.cabin, people: (f.travellers || []).length || 1 }), 0);
  el.innerHTML = `
  <div class="lead">
    <div><b>${fmt(s.km / Math.max(1, s.years.size))}</b><span>km in an average year</span></div>
    <div><b>${busiest[0]}</b><span>busiest year · ${busiest[1].n} flights</span></div>
    <div><b>${MONTHS[peakM]}</b><span>month you fly most</span></div>
    <div><b>${fmt(s.min / 60)} h</b><span>in the air</span></div>
    <div><b>${fmtCo2(co2)}</b><span>CO₂e, estimated per person</span></div>
  </div>
  <div class="grid">
    <div class="card span2"><h3>Flights by year</h3>${bars(yearsAll.map(y => s.years.get(y)?.n || 0), yearsAll.map(y => "’" + y.slice(2)), { label: "Flights per year" })}</div>
    <div class="card"><h3>Every month you've flown</h3>${heatmap(fl)}<p class="muted" style="margin-top:10px">Brighter squares mean more flights that month.</p></div>
    <div class="card"><h3>Top routes</h3>${hbars([...s.routes.values()].sort((a, b) => b.n - a.n).slice(0, 10).map(r => ({ label: `<span class="mono">${r.a[0]} ⇄ ${r.a[1]}</span>`, n: r.n })))}</div>
    <div class="card"><h3>Top airports</h3>${hbars([...s.airports.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([c, n]) => ({ label: `<span class="mono">${c}</span> ${esc(ap(c)?.city || "")}`, n })))}</div>
    <div class="card"><h3>Aircraft</h3>${meter(s.fam, ["Airbus", "Boeing", "Regional", "Other", "Unknown"], C5, ["Airbus", "Boeing", "Regional", "Other", "Not recorded"])}${hbars([...s.planes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => ({ label: `<span class="mono">${esc(c)}</span> ${esc(planeName(REF, c).replace(/^(Airbus|Boeing) /, ""))}`, title: planeName(REF, c), n })))}</div>
    <div class="card"><h3>Month</h3>${bars(s.months, MONTHS.map(m => m[0]), { w: 320, h: 150, hi: peakM, label: "Flights by month" })}<h3 style="margin-top:14px">Weekday</h3>${bars(s.dows, ["M", "T", "W", "T", "F", "S", "S"], { w: 320, h: 130, hi: peakD, color: "url(#bg2)", label: "Flights by weekday" })}</div>
    <div class="card"><h3>Haul</h3>${meter({ a: s.bands[0], b: s.bands[1], c: s.bands[2], d: s.bands[3] }, ["a", "b", "c", "d"], C5, ["< 800 km", "800–2,500", "2,500–5,000", "> 5,000"])}
      <dl class="kv"><dt>Domestic</dt><dd>${s.dom}</dd><dt>International</dt><dd>${s.intl}</dd><dt>Longest gap</dt><dd>${s.gap ? s.gap.d + " days" : "—"}</dd><dt>First flight logged</dt><dd>${s.first ? niceDate(s.first.date) : "—"}</dd><dt>Days since last flight</dt><dd>${s.last ? Math.max(0, dayDiff(s.last.date, TODAY)) : "—"}</dd></dl></div>
    <div class="card span2"><h3>New airports each year</h3>${bars(yearsAll.map(y => s.newAp.get(y) || 0), yearsAll.map(y => "’" + y.slice(2)), { h: 140, color: "url(#bg2)", label: "First-time airports per year" })}</div>
  </div>`;
}

/* ---------------- logbook ---------------- */
function sortVal(f, k) { switch (k) { case "route": return f.from + f.to; case "dur": return durMin(f); case "airline": return airlineName(REF, f.airline); case "status": return statusOf(f); case "who": return whoOf(f).join(","); default: return f[k] ?? ""; } }
function renderTable() {
  const terms = ui.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let list = (ui.status === "cancelled" ? flights.filter(f => statusOf(f) === "cancelled" && (inView(f) || !whoOf(f).length)) : ui.status === "unassigned" ? flights.filter(f => !whoOf(f).length) : visible()).filter(f => {
    if (ui.status === "flagged" && !FLAGS.has(f.id)) return false;
    if (!["all", "flagged", "cancelled", "unassigned"].includes(ui.status) && statusOf(f) !== ui.status) return false;
    if (!terms.length) return true;
    const hay = [f.date, f.flight, fnPretty(f), modeOf(f), MODE_INFO[modeOf(f)].label, f.operator, f.from, f.to, ap(f.from)?.city, ap(f.to)?.city, airlineName(REF, f.airline), f.aircraft, planeName(REF, f.aircraft), f.seat, f.trip, f.note, f.registration].join(" ").toLowerCase();
    return terms.every(t => hay.includes(t));
  });
  list.sort((a, b) => { const x = sortVal(a, ui.sort), y = sortVal(b, ui.sort); return (x > y ? 1 : x < y ? -1 : 0) * ui.dir || b.date.localeCompare(a.date); });
  const shown = list.slice(0, ui.limit);
  $("#tbody").innerHTML = shown.length ? shown.map(f => {
    const st = statusOf(f), fl = FLAGS.get(f.id);
    return `<tr data-id="${esc(f.id)}" class="${st === "cancelled" ? "cx" : ""}${ui.sel === f.id ? " picked" : ""}">
      <td class="mono">${f.date}</td><td class="mono">${isAir(f) ? esc(fnPretty(f)) : `<span class="gm" title="${MODE_INFO[modeOf(f)].label}">${MODE_INFO[modeOf(f)].icon}</span> ${esc(f.flight || MODE_INFO[modeOf(f)].label)}`}</td><td class="route"><b>${f.from}</b><i>${isAir(f) ? "→" : MODE_INFO[modeOf(f)].icon}</i><b>${f.to}</b></td>
      <td>${isAir(f) ? `<span class="al-cell"><img src="https://pics.avs.io/120/48/${esc(f.airline)}.png" alt="" loading="lazy" data-fb="img">${esc(airlineName(REF, f.airline))}</span>` : `<span class="muted">${esc(f.operator || MODE_INFO[modeOf(f)].label)}</span>`}</td>
      <td class="r mono">${fmt(f.distanceKm || 0)}</td><td class="r mono">${hm(durMin(f))}</td><td class="mono" title="${esc(planeName(REF, f.aircraft))}">${esc(f.aircraft || "")}</td><td class="mono">${esc(f.seat || "")}</td>
      <td><span class="whos">${whoOf(f).map(id => avatar(id, true)).join("") || '<span class="tag warn">unassigned</span>'}</span></td>
      <td class="st">${st === "cancelled" ? `<span class="tag warn">${isAir(f) ? "not flown" : "not taken"}</span>` : st === "upcoming" ? '<span class="tag up">upcoming</span>' : `<span class="tag ok">${isAir(f) ? "flown" : "travelled"}</span>`}${fl ? `<span class="dot" title="${esc(fl[0].msg)}"></span>` : ""}</td>
      <td class="act owner-only">${st === "cancelled" ? '<button class="btn small" data-a="restore" type="button">Restore</button>' : `<button class="btn small" data-a="cancel" type="button" title="Booked but not taken">${isAir(f) ? "Not flown" : "Not taken"}</button>`}
        <button class="btn small ghost" data-a="edit" type="button">Edit</button>${ui.confirmDel === f.id ? '<button class="btn small danger" data-a="del2" type="button">Confirm</button>' : '<button class="btn small ghost danger" data-a="del" type="button" aria-label="Delete">✕</button>'}</td></tr>`;
  }).join("") : `<tr><td colspan="11" style="text-align:center;padding:30px;color:var(--ink-3)">No flights match.</td></tr>`;
  $("#more").innerHTML = list.length > ui.limit ? `<button class="btn" id="moreBtn" type="button">Show ${Math.min(100, list.length - ui.limit)} more</button>` : `<span class="muted">${list.length} flight${list.length === 1 ? "" : "s"}</span>`;
  const mb = $("#moreBtn"); if (mb) mb.onclick = () => { ui.limit += 100; renderTable(); };
  $$("th[data-k]").forEach(th => { th.textContent = th.textContent.replace(/ [▲▼]$/, ""); if (th.dataset.k === ui.sort) th.textContent += ui.dir > 0 ? " ▲" : " ▼"; });
}
async function act(id, a) {
  const f = flights.find(x => x.id === id); if (!f) return;
  const patch = async body => { const doc = await api(`/api/flights/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }); Object.assign(f, doc); };
  try {
    if (a === "cancel") { await patch({ status: "cancelled" }); toast(`${legName(f) || f.from + "→" + f.to} marked not ${isAir(f) ? "flown" : "taken"}`, () => act(id, "restore")); }
    else if (a === "restore") { await patch({ status: "flown" }); toast("Flight restored"); }
    else if (a === "keep") { await patch({ reviewed: true }); toast("Kept as flown", () => patch({ reviewed: false }).then(render)); }
    else if (a === "edit") { loadForm(f); go("add"); return; }
    else if (a === "del") { ui.confirmDel = id; renderTable(); return; }
    else if (a === "del2") {
      await api(`/api/flights/${encodeURIComponent(id)}`, { method: "DELETE" }); flights = flights.filter(x => x.id !== id); ui.confirmDel = null;
      const { id: _i, ...doc } = f; toast("Flight deleted", async () => { await api("/api/flights", { method: "POST", body: JSON.stringify(doc) }); reload(); });
    }
    tripData = await api(tripsUrl()); render();
  } catch (e) { toast(e.message); }
}

/* ---------------- review ---------------- */
function renderReview() {
  const el = $("#p-review");
  if (!GROUPS.length) { el.innerHTML = `<div class="empty"><h2>All clear</h2><p>Duplicates, codeshares logged twice and itineraries that don't connect will show up here.</p></div>`; return; }
  const sevName = { high: "Likely error", med: "Check this", low: "Worth a look" };
  el.innerHTML = `<div class="sec-head"><h2>Review <em>· ${GROUPS.length}</em></h2></div>
  <p class="intro">Wander checks each person's flights for ones that probably didn't happen: codeshares logged under two flight numbers, rebooked tickets whose original was never removed, and days where the flights can't form one journey. Mark those as <b>not flown</b>: they stay in the log but leave every statistic. Flights that aren't assigned to anyone wait here until you say who flew them.</p>
  <div class="rv">${GROUPS.map(g => {
    const others = PEOPLE.filter(p => p.id !== "me");
    const assign = g.kind === "unassigned" ? `<div class="assign owner-only" data-ids="${esc(g.items.map(f => f.id).join(","))}">
      ${PEOPLE.map(p => `<button class="btn small" type="button" data-assign="${esc(p.id)}">${avatar(p.id, true)} ${esc(p.name)}</button>`).join("")}
      ${others.length > 1 ? `<button class="btn small" type="button" data-assign="${esc(others.map(p => p.id).join(","))}">${esc(others.map(p => p.name).join(" & "))}</button>` : ""}
      ${PEOPLE.length > 1 ? `<button class="btn small" type="button" data-assign="${esc(PEOPLE.map(p => p.id).join(","))}">Everyone</button>` : ""}
      <button class="btn small ghost" type="button" data-assign-cancel>None of us flew these</button></div>` : "";
    return `<div class="rvg ${g.sev === "high" ? "high" : g.sev === "low" ? "low" : ""}"><p class="eyebrow">${sevName[g.sev]}${g.person && PEOPLE.length > 1 ? `<span class="person-tag">${esc(pName(g.person))}</span>` : ""}</p><h4>${esc(g.title)}</h4><p>${esc(g.msg)}</p>${assign}
    ${g.items.map(f => `<div class="rvrow" data-id="${esc(f.id)}"><span class="mono">${f.date}</span><b class="mono">${esc(legName(f))}</b><span class="mono">${f.from} → ${f.to}</span><span>${esc(isAir(f) ? airlineName(REF, f.airline) : f.operator || "")}</span>
      <span class="sp">${g.suggest === f.id ? '<span class="tag warn">suggested</span>' : ""}<span class="owner-only"><button class="btn small" data-a="cancel" type="button">Not flown</button>${g.kind === "unassigned" ? "" : ' <button class="btn small ghost" data-a="keep" type="button">Flown</button>'}</span></span></div>`).join("")}</div>`;
  }).join("")}</div>`;
}

/* ---------------- add / edit ---------------- */
function fillLists() {
  $("#apList").innerHTML = [...REF.ap.values()].map(a => `<option value="${a.code}">${esc(a.city || "")} · ${esc(a.name)} (${a.cc})</option>`).join("");
  $("#acList").innerHTML = Object.entries(REF.planes).map(([c, n]) => `<option value="${esc(c)}">${esc(n)}</option>`).join("");
  $("#iCls").innerHTML = `<option value="">Not recorded</option>` + Object.entries(RAIL_CLASSES).map(([c, n]) => `<option value="${c}">${c} · ${esc(n)}</option>`).join("");
  $("#iQuota").innerHTML = `<option value="">Not recorded</option>` + Object.entries(RAIL_QUOTAS).map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join("");
}
/* Train tickets: one coach/berth row per traveller ticked in "Who travelled". */
function paxVals() {
  return $$("#iPax .paxrow").map(r => ({ who: r.dataset.who, coach: r.querySelector("[data-k=coach]").value, berth: r.querySelector("[data-k=berth]").value, berthType: r.querySelector("[data-k=berthType]").value, status: r.querySelector("[data-k=status]").value }))
    .filter(p => p.coach || p.berth || p.berthType || p.status);
}
/** A train outside India: marked on the leg, or (older legs) one that starts outside India. */
function intlRail(f) { return Boolean(f.rail?.intl) || Boolean(f.from && ap(f.from) && ap(f.from).cc !== "IN"); }
function renderPax(values) {
  const keep = values || Object.fromEntries(paxVals().map(p => [p.who, p]));
  const intl = $("#iRailway").value === "intl";
  const who = $$("#iWho input:checked").map(i => i.value);
  const types = `<option value="">Type</option>` + Object.entries(BERTH_TYPES).map(([c, n]) => `<option value="${c}">${c} · ${n}</option>`).join("");
  $("#iPax").innerHTML = who.map(id => { const p = keep[id] || {};
    return `<div class="paxrow" data-who="${esc(id)}">${avatar(id, true)}<span class="pn">${esc(pName(id))}</span>
      <input data-k="coach" placeholder="Coach B4" value="${esc(p.coach || "")}" maxlength="5" autocapitalize="characters" aria-label="Coach for ${esc(pName(id))}">
      <input data-k="berth" placeholder="${intl ? "Seat 10D" : "Berth 34"}" value="${esc(p.berth || "")}" maxlength="4"${intl ? "" : ' inputmode="numeric"'} aria-label="Berth for ${esc(pName(id))}">
      <select data-k="berthType" aria-label="Berth type for ${esc(pName(id))}">${types}</select>
      <input data-k="status" class="in-only" placeholder="CNF / WL 12" value="${esc(p.status || "")}" maxlength="20" autocapitalize="characters" aria-label="Status for ${esc(pName(id))}"></div>`; }).join("") || '<span class="muted">Tick who travelled above.</span>';
  $$("#iPax .paxrow").forEach(r => { r.querySelector("[data-k=berthType]").value = keep[r.dataset.who]?.berthType || ""; });
}
function readSms() {
  const r = parseIrctc($("#smsText").value, TODAY), note = $("#smsNote");
  if (!r.pnr && !r.train) { note.textContent = "Couldn't find a PNR or train number in that. Paste the whole SMS."; return; }
  const set = (id, v) => { if (v !== undefined && v !== "") $(id).value = v; };
  set("#iDate", r.date); set("#iTime", r.time); set("#iFlight", r.train); set("#iPnr", r.pnr); set("#iCls", r.cls); set("#iQuota", r.quota);
  set("#iFromStn", r.fromStn); set("#iToStn", r.toStn); set("#iFrom", r.from); set("#iTo", r.to);
  if (r.chart) $("#iChart").checked = true;
  const pax = r.passengers || [];
  const all = pax.length && pax.every(p => p.status === "CNF") ? "CNF" : pax[0]?.status || "";
  set("#iRailStatus", all);
  // Hand berths to the ticked travellers in order (the owner first), ticking more people if the SMS has more berths.
  let who = $$("#iWho input:checked").map(i => i.value);
  const want = Math.max(pax.length, r.party || 0);
  if (want > who.length) { const extra = PEOPLE.map(p => p.id).filter(id => !who.includes(id)); who = [...who, ...extra].slice(0, want); renderWhoPick(who); }
  renderPax(Object.fromEntries(who.map((id, i) => [id, pax[i] || {}])));
  const missing = [!r.from && r.fromStn && `from ${r.fromStn}`, !r.to && r.toStn && `to ${r.toStn}`].filter(Boolean);
  note.textContent = `Filled from the SMS: PNR ${r.pnr || "?"}, train ${r.train || "?"}${pax.length ? `, ${pax.length} berth${pax.length > 1 ? "s" : ""}` : ""}.` + (missing.length ? ` Pick the city airport for ${missing.join(" and ")}.` : "");
  formHints();
}
function fillFilters() {
  const al = new Map(); flights.forEach(f => f.airline && al.set(f.airline, (al.get(f.airline) || 0) + 1));
  $("#fAirline").innerHTML = `<option value="all">All airlines</option>` + [...al.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `<option value="${esc(c)}">${esc(airlineName(REF, c))} (${n})</option>`).join("");
  $("#fAirline").value = al.has(ui.airline) ? ui.airline : "all";
}
function formVals() {
  const v = id => $(id).value.trim();
  const mode = v("#iMode") || "air", ground = mode !== "air";
  const intl = $("#iRailway").value === "intl";
  const rail = mode !== "train" ? undefined : intl
    ? { intl: true, trainName: v("#iTrainName"), fare: v("#iFare"), fromName: v("#iFromStn"), toName: v("#iToStn"), arr: v("#iArr"), arrDay: v("#iArrDay"), platform: v("#iPlatform"),
      passengers: paxVals().map(({ status, ...p }) => p) }
    : { trainName: v("#iTrainName"), cls: v("#iCls"), quota: v("#iQuota"), fromStn: v("#iFromStn"), toStn: v("#iToStn"), arr: v("#iArr"), arrDay: v("#iArrDay"),
      platform: v("#iPlatform"), status: v("#iRailStatus"), chart: $("#iChart").checked, passengers: paxVals() };
  // A train's duration from its departure and arrival times, when they're known and no duration was typed.
  let duration = v("#iDur");
  if (!duration && mode === "train" && /^\d\d:\d\d$/.test(v("#iTime")) && /^\d\d:\d\d$/.test(v("#iArr"))) {
    const mins = s => +s.slice(0, 2) * 60 + +s.slice(3);
    let d = mins(v("#iArr")) - mins(v("#iTime")) + (+v("#iArrDay") || 0) * 1440;
    if (d <= 0 && !+v("#iArrDay")) d += 1440;
    if (d > 0 && d < 4 * 1440) duration = `${Math.floor(d / 60)}:${String(d % 60).padStart(2, "0")}`;
  }
  return { mode, operator: ground ? v("#iOperator") : "", distanceKm: ground && +v("#iDist") > 0 ? +v("#iDist") : undefined, pnr: v("#iPnr"), rail,
    date: v("#iDate"), time: v("#iTime"), flight: v("#iFlight").replace(/\s+/g, "").toUpperCase(), from: v("#iFrom").slice(0, 3).toUpperCase(), to: v("#iTo").slice(0, 3).toUpperCase(),
    duration, aircraft: v("#iAircraft").toUpperCase(), seat: v("#iSeat").toUpperCase(), seatType: v("#iSeatType"), cabin: v("#iCabin"), reason: v("#iReason"),
    registration: v("#iReg").toUpperCase(), trip: v("#iTrip"), note: v("#iNote"), travellers: $$("#iWho input:checked").map(i => i.value) };
}
function setFormMode(mode) {
  const ground = mode !== "air", m = MODE_INFO[mode];
  $("#form").classList.toggle("ground", ground);
  MODES.forEach(x => $("#form").classList.toggle(`mode-${x}`, x === mode));
  const india = mode === "train" && $("#iRailway").value !== "intl";
  $("#form").classList.toggle("rail-intl", mode === "train" && !india);
  $("#lPnr").textContent = india ? "PNR" : mode === "air" ? "PNR / booking ref" : "Booking ref";
  $("#iPnr").placeholder = india ? "10 digits" : "6-character code";
  $("#iFromStn").placeholder = india ? "BCT" : "Madrid Puerta de Atocha"; $("#iToStn").placeholder = india ? "NDLS" : "Sevilla Santa Justa";
  $("#iFromStn").autocapitalize = $("#iToStn").autocapitalize = india ? "characters" : "words";
  $("#iTrainName").placeholder = india ? "Mumbai Rajdhani" : "AVLO, Frecciarossa, Shinkansen Nozomi…";
  $("#lPax").textContent = india ? "Coach and berth" : "Coach and seat";
  if (mode === "train" && !$("#iPax").children.length) renderPax();
  $$("#iModes button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
  $("#iMode").value = mode;
  $("#lFlight").textContent = ground ? (mode === "car" ? "Reference (optional)" : `${m.label} number (optional)`) : "Flight number";
  $("#iFlight").placeholder = ground ? (mode === "train" ? (india ? "12951" : "02156") : "") : "6E 5297";
  $("#lWho").textContent = ground ? "Who travelled" : "Who flew";
  if (!ui.editing) { $("#formTitle").textContent = ground ? `Log a ${m.label.toLowerCase()} journey` : "Log a flight"; $("#saveBtn").textContent = ground ? "Save journey" : "Save flight"; }
  formHints();
}
function formHints() {
  const f = formVals(), a = ap(f.from), b = ap(f.to), ground = f.mode !== "air";
  const place = x => ground ? `${x.city || x.name}, ${countryName(REF, x.cc)} (city anchor)` : `${x.city || x.name}, ${countryName(REF, x.cc)}`;
  $("#hFrom").textContent = f.from ? (a ? place(a) : "Unknown airport code") : ground ? "Type a city: its airport code stands in for it" : "";
  $("#hTo").textContent = f.to ? (b ? place(b) : "Unknown airport code") : "";
  const code = f.flight.slice(0, 2);
  let fh = !ground && f.flight.length >= 3 ? (REF.airlines[code] ? airlineName(REF, code) : "Airline code not recognised") : "";
  const prev = !ground && f.flight.length >= 3 && flights.filter(x => x.flight === f.flight).sort((x, y) => y.date.localeCompare(x.date))[0];
  if (prev) fh += ` · flown before: ${prev.from}→${prev.to}`;
  $("#hFlight").textContent = fh;
  if (prev && !f.from && !f.to && !ui.editing) { $("#iFrom").value = prev.from; $("#iTo").value = prev.to; if (!f.aircraft && prev.aircraft) $("#iAircraft").value = prev.aircraft; if (!f.duration && prev.duration) $("#iDur").value = prev.duration; return formHints(); }
  const km = a && b ? (f.distanceKm || legKm(a, b, f.mode)) : 0;
  $("#hDur").textContent = a && b ? `${ground && !f.distanceKm ? "≈ " : ""}${fmt(km)} km · ${f.duration && !$("#iDur").value.trim() ? `${f.duration} from the times` : `about ${hm(estDur(km, f.mode))}`}` : "";
  const intl = $("#iRailway").value === "intl";
  const stn = (id, apt) => {
    if (intl) {
      if (!$(id).value.trim()) return "";
      const p = stationPlace($(id).value), a = ap(apt);
      return a ? `On the map as ${a.city || a.name} (${apt})` : p ? `Near ${p.city} (${p.code}) for the map` : "Pick the city in From / To below for the map";
    }
    const c = $(id).value.trim().toUpperCase(); return c ? (STATIONS[c] ? `${STATIONS[c][0]} (${STATIONS[c][1]})` : "Not an Indian station code. For a train abroad, choose Another country under Railway") : ""; };
  $("#hFromStn").textContent = stn("#iFromStn", f.from); $("#hToStn").textContent = stn("#iToStn", f.to);
  const pnr = $("#iPnr").value.replace(/\s/g, "");
  $("#hPnr").textContent = f.mode === "train" && !intl && pnr && !/^\d{10}$/.test(pnr) ? "An Indian Railways PNR has 10 digits (a train abroad: choose Another country under Railway)" : "";
  $("#hDist").textContent = ground && a && b && !f.distanceKm ? `Blank: estimated as ${fmt(legKm(a, b, f.mode))} km (straight line + 20%)` : "";
  $("#hAircraft").textContent = f.aircraft ? planeName(REF, f.aircraft) : "";
}
/** "Madrid Puerta de Atocha" -> Madrid's airport: tries the whole name, then shorter starts of it ("Madrid Puerta", "Madrid"). */
function stationPlace(name) {
  const words = String(name || "").replace(/[.,()]/g, " ").trim().split(/\s+/).filter(Boolean);
  for (let n = Math.min(words.length, 4); n >= 1; n--) { const p = resolvePlace(words.slice(0, n).join(" "), REF); if (p && (n > 1 || words[0].length > 3)) return p; }
  return null;
}
function resetForm() { $("#form").reset(); ui.editing = null; $("#formErr").textContent = ""; $("#iDate").value = TODAY; $("#iPax").innerHTML = ""; $("#smsNote").textContent = "Read on this device. Nothing is sent anywhere, and it works offline."; renderWhoPick(defaultWho()); setFormMode("air"); }
function loadForm(f) {
  resetForm(); ui.editing = f.id || null;
  if (f.id) { $("#formTitle").textContent = `Edit ${legName(f) || "flight"} · ${f.date}`; $("#saveBtn").textContent = "Save changes"; }
  const set = (id, v) => ($(id).value = v || "");
  const mode = modeOf(f); set("#iOperator", f.operator); set("#iDist", mode !== "air" && f.distanceKm ? f.distanceKm : "");
  set("#iDate", f.date); set("#iTime", f.time); set("#iFlight", fnPretty(f)); set("#iFrom", f.from); set("#iTo", f.to); set("#iDur", f.duration); set("#iAircraft", f.aircraft); set("#iSeat", f.seat);
  set("#iSeatType", f.seatType); set("#iCabin", f.cabin || "economy"); set("#iReason", f.reason || "leisure"); set("#iReg", f.registration); set("#iTrip", f.trip); set("#iNote", f.note);
  set("#iPnr", f.pnr); const r = f.rail || {}, intl = mode === "train" && intlRail(f);
  $("#iRailway").value = intl ? "intl" : "in"; set("#iFare", r.fare);
  set("#iTrainName", r.trainName); set("#iCls", r.cls); set("#iQuota", r.quota); set("#iFromStn", intl ? r.fromName || r.fromStn : r.fromStn); set("#iToStn", intl ? r.toName || r.toStn : r.toStn); set("#iArr", r.arr); $("#iArrDay").value = String(r.arrDay || 0);
  set("#iPlatform", r.platform); set("#iRailStatus", r.status); $("#iChart").checked = !!r.chart;
  renderWhoPick(Array.isArray(f.travellers) ? f.travellers : defaultWho());
  renderPax(Object.fromEntries((r.passengers || []).map((p, i) => [p.who || (f.travellers || ["me"])[i], p])));
  setFormMode(mode);
}
async function saveForm(e) {
  e.preventDefault();
  const f = formVals(), err = validate(f, REF) || (f.travellers.length ? "" : f.mode === "air" ? "Choose who flew." : "Choose who travelled."); $("#formErr").textContent = err; if (err) return;
  const btn = $("#saveBtn"); btn.disabled = true;
  try {
    if (ui.editing) { const old = flights.find(x => x.id === ui.editing); await api(`/api/flights/${encodeURIComponent(ui.editing)}`, { method: "PUT", body: JSON.stringify({ ...f, status: old?.status === "cancelled" ? "cancelled" : undefined, reviewed: old?.reviewed }) }); toast("Changes saved"); }
    else { const doc = await api("/api/flights", { method: "POST", body: JSON.stringify(f) }); ui.sel = doc.id; toast(`${f.rail?.fromStn && f.rail?.toStn ? `${f.rail.fromStn}→${f.rail.toStn}` : `${f.from}→${f.to}`} added`); }
    resetForm(); await reload();
  } catch (e2) { $("#formErr").textContent = e2.message; }
  btn.disabled = false;
}
async function lookup() {
  const f = formVals(); const b = $("#lookupBtn");
  if (!f.flight || !f.date) { $("#formErr").textContent = "Enter a flight number and date first."; return; }
  b.disabled = true; b.textContent = "…";
  try {
    const { results } = await api(`/api/lookup?flight=${encodeURIComponent(f.flight)}&date=${f.date}`);
    const r = results[0];
    if (!r) $("#formErr").textContent = "No schedule found for that flight on that date.";
    else { $("#iFrom").value = r.from; $("#iTo").value = r.to; if (r.time) $("#iTime").value = r.time; if (r.duration) $("#iDur").value = r.duration; if (r.registration) $("#iReg").value = r.registration; $("#formErr").textContent = ""; $("#formSub").textContent = `Found: ${r.airline} · ${r.aircraftModel || "aircraft not listed"}${r.status ? ` · ${r.status}` : ""}`; formHints(); }
  } catch (e) { $("#formErr").textContent = e.message; }
  b.disabled = false; b.textContent = "Look up";
}

/* ---------------- smart add ---------------- */
let smartImage = null, parsed = [];
/**
 * Downscale a photo to a JPEG data URL. Decodes through an <img> first: on iPhones that is the most reliable path
 * (it handles HEIC and the camera's rotation), then createImageBitmap, then the file as it is.
 */
async function shrink(file, max = 1800) {
  const draw = (src, w, h) => {
    const s = Math.min(1, max / Math.max(w, h)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    const out = c.toDataURL("image/jpeg", 0.88);
    if (!out.startsWith("data:image/jpeg")) throw new Error("This phone couldn't convert the photo.");
    return out;
  };
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; });
    if (img.naturalWidth) return draw(img, img.naturalWidth, img.naturalHeight);
  } catch { /* try the next way */ } finally { URL.revokeObjectURL(url); }
  try { const bmp = await createImageBitmap(file); return draw(bmp, bmp.width, bmp.height); } catch { /* try the next way */ }
  const raw = await new Promise((ok, bad) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => bad(new Error("This photo couldn't be read. Try again, or choose it from your photos.")); fr.readAsDataURL(file); });
  if (!/^data:image\//.test(raw)) throw new Error("That file couldn't be opened as an image.");
  return raw;
}
async function smartGo() {
  const text = $("#smartText").value.trim(), st = $("#smartStatus");
  if (!text && !smartImage) { st.textContent = "Paste booking text, or add a PDF or image first."; return; }
  st.textContent = "Reading your booking…"; $("#smartGo").disabled = true;
  try {
    const { flights: rows } = await pollJob("/api/ai/extract/start", { text, image: smartImage }, "/api/ai/extract/", sec => { st.textContent = `Reading your booking… ${sec} s (PDFs can take up to a minute)`; }, "Reading the booking took too long. Try again, or paste the ticket text.");
    parsed = rows; st.textContent = rows.length ? `Found ${rows.length} ${rows.length > 1 ? "journeys" : "journey"}${legKinds(rows)}. Check them, then add.` : "No flights, trains, buses, ferries or drives found in that.";
  } catch (e) { st.textContent = e.message; }
  $("#smartGo").disabled = false; renderParsed();
}
/** " (1 flight, 2 trains)" when a booking mixes modes; "" when every leg is a flight. */
function legKinds(rows) {
  const n = rows.reduce((m, r) => m.set(modeOf(r), (m.get(modeOf(r)) || 0) + 1), new Map());
  if (n.size === 1 && n.has("air")) return "";
  const word = { air: "flight", train: "train", bus: "bus", car: "drive", ferry: "ferry" };
  const plural = (w, c) => c > 1 ? (w === "bus" ? "buses" : w === "ferry" ? "ferries" : w + "s") : w;
  return ` (${[...n].map(([m, c]) => `${c} ${plural(word[m] || m, c)}`).join(", ")})`;
}
function renderParsed() {
  const ok = parsed.filter(r => !r.error).length;
  $("#parsed").innerHTML = parsed.map((r, i) => `<div class="pc" data-i="${i}"><span class="mono">${esc(r.date || "no date")}</span><b class="mono">${esc(legName(r))}</b><span class="mono">${esc(r.from)} ${isAir(r) ? "→" : MODE_INFO[modeOf(r)]?.icon || "→"} ${esc(r.to)}</span>${r.seat ? `<span class="mono">${esc(r.seat)}</span>` : ""}${r.note ? `<span class="muted mono">${esc(r.note)}</span>` : ""}
    ${r.error ? `<span class="tag warn" title="${esc(r.error)}">needs fixing</span>` : ""}<span class="sp"><button class="btn small" data-p="edit" type="button">Edit</button>${r.error ? "" : '<button class="btn small primary" data-p="add" type="button">Add</button>'}</span></div>`).join("")
    + (ok > 1 ? `<div class="row"><button class="btn primary" id="addAll" type="button">Add all ${ok}</button></div>` : "");
  const aa = $("#addAll"); if (aa) aa.onclick = async () => { aa.disabled = true; for (let i = parsed.length - 1; i >= 0; i--) if (!parsed[i].error) await addParsed(i, true); toast("Journeys added"); await reload(); };
}
async function addParsed(i, quiet) {
  const r = parsed[i];
  try { await api("/api/flights", { method: "POST", body: JSON.stringify({ ...r, travellers: defaultWho() }) }); parsed.splice(i, 1); renderParsed(); if (!quiet) { toast(`${r.from}→${r.to} added`); await reload(); } }
  catch (e) { toast(e.message); }
}

/* ---------------- ask ---------------- */
const SUGGEST = ["How many times have I flown to Delhi?", "Which airline did I fly most in 2023?", "What was my longest trip abroad?", "Which months do I travel most, and why might that be?", "How many new countries did I visit after 2020?"];
function openAsk() {
  $("#drawer").hidden = false; $("#askInput").focus();
  $("#suggest").innerHTML = SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join("");
  if (!$("#chat").children.length) $("#chat").innerHTML = `<div class="msg ai">Ask anything about your ${flights.length} flights: counts, records, patterns, comparisons between years.</div>`;
}
async function ask(q) {
  if (!q.trim()) return;
  const chat = $("#chat");
  chat.insertAdjacentHTML("beforeend", `<div class="msg me">${esc(q)}</div><div class="msg ai wait">Thinking…</div>`);
  chat.scrollTop = chat.scrollHeight; $("#askInput").value = "";
  const w = chat.lastElementChild;
  try { const { answer } = await api("/api/ai/ask", { method: "POST", body: JSON.stringify({ question: q }) }); w.classList.remove("wait"); w.textContent = answer; }
  catch (e) { w.classList.remove("wait"); w.textContent = e.message; }
  chat.scrollTop = chat.scrollHeight;
}

/* ---------------- replay ---------------- */
async function replay() {
  if (ui.replaying) { ui.replaying = false; return; }
  const ys = [...new Set(flown(visible(true)).map(f => f.date.slice(0, 4)))].sort(); if (!ys.length) return;
  ui.replaying = true; const btn = $("#replayBtn span"); btn.textContent = "Stop";
  const prevYear = ui.year; ui.year = "all"; render();
  const all = flown(visible()); focusVisible();
  for (const y of ys) {
    if (!ui.replaying) break;
    globe.setCutoff(`${y}-12-31`, `${y}-01-01`);
    const upto = all.filter(f => f.date <= `${y}-12-31`), s = computeStats(upto, REF);
    $("#heroEyebrow").textContent = `Up to ${y}`; countUp($("#heroKm"), s.km, 700);
    $$(".yr").forEach(b => b.classList.toggle("on", b.dataset.y === y)); $("#years").classList.add("filtered");
    await new Promise(r => setTimeout(r, 1300));
  }
  globe.setCutoff(null); ui.replaying = false; btn.textContent = "Replay the years"; ui.year = prevYear; render();
}

/* ---------------- routing & wiring ---------------- */
function go(tab, initial) {
  if (!["overview", "routes", "journeys", "plan", "trips", "insights", "logbook", "visas", "review", "add"].includes(tab)) tab = "overview";
  if ((tab === "add" && !me.canWrite) || ((tab === "visas" || tab === "plan") && !me.features?.visas)) tab = "overview";
  ui.tab = tab; document.body.dataset.tab = tab;
  $$(".nav a").forEach(a => a.toggleAttribute("aria-current", a.dataset.tab === tab)); $$(".nav a[aria-current]").forEach(a => a.setAttribute("aria-current", "page"));
  $$(".panel").forEach(p => (p.hidden = p.id !== "p-" + tab));
  if (location.hash !== "#" + tab) history.replaceState(null, "", "#" + tab);
  if (!initial || REF) render();
}
function isFullscreen() { return document.fullscreenElement === $("#hero") || $("#hero").classList.contains("pseudo-fs"); }
async function toggleFullscreen() {
  const hero = $("#hero");
  if (document.fullscreenElement) { await document.exitFullscreen().catch(() => {}); return; }
  if (hero.classList.contains("pseudo-fs")) { hero.classList.remove("pseudo-fs"); document.body.style.overflow = ""; return; }
  try { await hero.requestFullscreen(); }
  catch { hero.classList.add("pseudo-fs"); document.body.style.overflow = "hidden"; } // iPhone Safari has no element full screen
}
function showLogin() { $("#login").hidden = false; $("#pw").focus(); }

function wire() {
  window.addEventListener("hashchange", () => go(location.hash.slice(1)));
  $("#loginForm").addEventListener("submit", async e => {
    e.preventDefault(); $("#loginErr").textContent = "";
    try { await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("#pw").value }) }); location.reload(); }
    catch (err) { $("#loginErr").textContent = err.message; }
  });
  $("#signBtn").onclick = async () => { navigator.serviceWorker?.controller?.postMessage("clear"); await api("/api/logout", { method: "POST", body: "{}" }); location.reload(); };
  $("#yAll").onclick = () => setYear("all");
  $("#years").onclick = e => { const b = e.target.closest("[data-y]"); if (b) setYear(ui.year === b.dataset.y ? "all" : b.dataset.y); };
  $("#fAirline").onchange = e => { ui.airline = e.target.value; render(); focusVisible(); };
  $("#fCancelled").onchange = e => { ui.showCancelled = e.target.checked; render(); };
  $$(".seg button").forEach(b => b.onclick = () => {
    $$(".seg button").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    $("#globeWrap").classList.toggle("flat", b.dataset.view === "flat"); requestAnimationFrame(() => { globe.setMode(b.dataset.view); focusVisible(); });
  });
  $("#replayBtn").onclick = replay;
  $("#fsBtn").onclick = toggleFullscreen;
  $("#zIn").onclick = () => globe.zoomBy(1.5);
  $("#zOut").onclick = () => globe.zoomBy(1 / 1.5);
  $("#zFit").onclick = () => focusVisible();
  $("#scrollCue").onclick = e => { e.preventDefault(); window.scrollTo({ top: $("#hero").offsetHeight, behavior: "smooth" }); };
  document.addEventListener("keydown", e => { if (ui.tab === "routes" && $("#modal").hidden) routesView?.key(e); });
  document.addEventListener("keydown", e => { if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !/input|textarea|select/i.test(document.activeElement?.tagName || "")) toggleFullscreen(); });
  document.addEventListener("fullscreenchange", () => $("#hero").classList.toggle("is-fs", isFullscreen()));
  const setBar = () => document.documentElement.style.setProperty("--bar-h", $(".bar").offsetHeight + "px");
  new ResizeObserver(setBar).observe($(".bar")); setBar();
  $("#addBtn").onclick = () => { resetForm(); go("add"); $("#iFlight").focus(); };
  $("#aiBtn").onclick = openAISettings;
  $("#askBtn").onclick = openAsk; $("#drawerClose").onclick = () => ($("#drawer").hidden = true);
  $("#askForm").addEventListener("submit", e => { e.preventDefault(); ask($("#askInput").value); });
  $("#suggest").onclick = e => { const b = e.target.closest("button"); if (b) ask(b.textContent); };
  $("#modalX").onclick = () => ($("#modal").hidden = true);
  $("#modal").onclick = e => { if (e.target.id === "modal") $("#modal").hidden = true; };
  document.addEventListener("keydown", e => { if (e.key === "Escape") { $("#modal").hidden = true; $("#drawer").hidden = true; } });
  let qt; $("#q").oninput = e => { clearTimeout(qt); qt = setTimeout(() => { ui.q = e.target.value; ui.limit = 80; renderTable(); }, 120); };
  $("#fStatus").onchange = e => { ui.status = e.target.value; ui.limit = 80; renderTable(); };
  $$("th[data-k]").forEach(th => th.onclick = () => { const k = th.dataset.k; ui.dir = ui.sort === k ? -ui.dir : (["date", "distanceKm", "dur"].includes(k) ? -1 : 1); ui.sort = k; renderTable(); });
  $("#tbody").onclick = e => {
    const tr = e.target.closest("tr[data-id]"); if (!tr) return;
    const b = e.target.closest("button[data-a]"); if (b) { act(tr.dataset.id, b.dataset.a); return; }
    ui.confirmDel = null; ui.sel = ui.sel === tr.dataset.id ? null : tr.dataset.id;
    const f = flights.find(x => x.id === ui.sel);
    globe.setHighlight(f ? new Set([f.id]) : null);
    if (f) { globe.focusPoints([[ap(f.from).lon, ap(f.from).lat], [ap(f.to).lon, ap(f.to).lat]]); $(".hero").scrollIntoView({ behavior: "smooth" }); }
    renderTable();
  };
  $("#people").onclick = e => { const b = e.target.closest("[data-person]"); if (b && b.dataset.person !== ui.person) setPerson(b.dataset.person); };
  $("#peopleBtn").onclick = openPeople;
  $("#p-review").onclick = async e => {
    const box = e.target.closest(".assign");
    if (box) {
      const ids = box.dataset.ids.split(","), b = e.target.closest("button"); if (!b) return;
      b.disabled = true;
      try {
        if (b.hasAttribute("data-assign-cancel")) { for (const id of ids) await api(`/api/flights/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) }); toast(`${ids.length} flight${ids.length > 1 ? "s" : ""} marked not flown`); }
        else { const who = b.dataset.assign.split(","); await api("/api/flights/travellers", { method: "POST", body: JSON.stringify({ ids, travellers: who }) }); toast(`Assigned to ${who.map(pName).join(" & ")}`, async () => { await api("/api/flights/travellers", { method: "POST", body: JSON.stringify({ ids, travellers: [] }) }); await reload(); }); }
        await reload();
      } catch (err) { toast(err.message); b.disabled = false; }
      return;
    }
    const b = e.target.closest("button[data-a]"), r = e.target.closest("[data-id]"); if (b && r) act(r.dataset.id, b.dataset.a);
  };
  $("#p-trips").onclick = async e => {
    const wb = e.target.closest("[data-who]");
    if (wb) {
      const t = tripData.trips.find(x => x.id === wb.dataset.tripid); if (!t) return;
      const on = wb.getAttribute("aria-pressed") === "true", pid = wb.dataset.who;
      try { await api("/api/flights/travellers", { method: "POST", body: JSON.stringify({ ids: t.flights, [on ? "remove" : "add"]: [pid] }) }); await reload(); toast(`${pName(pid)} ${on ? "removed from" : "added to"} this trip`); }
      catch (err) { toast(err.message); }
      return;
    }
    const kb = e.target.closest("[data-kind]"); if (kb) { ui.tripKind = kb.dataset.kind; renderTrips(); return; } const s = e.target.closest("[data-story]"); if (s) { story(s.dataset.story); return; } const t = e.target.closest("[data-trip]"); if (t) selectTrip(t.dataset.trip); };
  $("#p-trips").onkeydown = e => { if (e.key === "Enter") { const t = e.target.closest("[data-trip]"); if (t) selectTrip(t.dataset.trip); } };
  $("#form").addEventListener("submit", saveForm);
  ["#iFlight", "#iFrom", "#iTo", "#iAircraft", "#iDur", "#iDist", "#iPnr", "#iTime", "#iArr", "#iArrDay"].forEach(id => $(id).addEventListener("input", formHints));
  // A known station code fills in its city's airport, unless one was already chosen.
  [["#iFromStn", "#iFrom"], ["#iToStn", "#iTo"]].forEach(([stn, apt]) => $(stn).addEventListener("input", () => {
    const code = $("#iRailway").value === "intl" ? stationPlace($(stn).value)?.code : STATIONS[$(stn).value.trim().toUpperCase()]?.[1];
    if (code && (!$(apt).value || $(apt).dataset.auto === "1")) { $(apt).value = code; $(apt).dataset.auto = "1"; }
    formHints();
  }));
  ["#iFrom", "#iTo"].forEach(id => $(id).addEventListener("input", () => { $(id).dataset.auto = ""; }));
  $("#iWho").addEventListener("change", () => { if ($("#iMode").value === "train") renderPax(); });
  $("#iRailway").addEventListener("change", () => { renderPax(); setFormMode($("#iMode").value); });
  $("#smsGo").onclick = readSms;
  $$("#iModes button").forEach(b => (b.onclick = () => setFormMode(b.dataset.mode)));
  $("#resetBtn").onclick = resetForm; $("#lookupBtn").onclick = lookup;
  $("#importBtn").onclick = () => $("#importFile").click();
  $("#importFile").onchange = async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    try { const r = await api("/api/import", { method: "POST", body: await f.text(), raw: true, headers: { "content-type": "text/csv" } }); toast(`Imported ${r.added}${r.skipped ? `, skipped ${r.skipped} duplicates` : ""}${r.failed ? `, ${r.failed} couldn't be read` : ""}.`); await reload(); }
    catch (err) { toast(err.message); }
  };
  // An image is shrunk before upload; a PDF (e-tickets, booking confirmations) goes as it is, up to 8 MB.
  const isPdf = f => f && (f.type === "application/pdf" || /\.pdf$/i.test(f.name || ""));
  const drop = $("#drop"), pick = async f => {
    $("#smartStatus").textContent = "";
    if (!f || !(isPdf(f) || /^image\//.test(f.type) || !f.type)) { $("#smartStatus").textContent = "Choose a PDF or an image."; return; }
    try {
      if (isPdf(f)) {
        if (f.size > 8 * 1024 * 1024) { $("#smartStatus").textContent = "That PDF is over 8 MB. Try a smaller file or a screenshot."; return; }
        const url = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => bad(new Error("That PDF couldn't be read.")); r.readAsDataURL(f); });
        smartImage = String(url).replace(/^data:[^;]*;/, "data:application/pdf;"); // some phones label PDFs octet-stream
      } else smartImage = await shrink(f);
    } catch (e) { $("#smartStatus").textContent = e.message; return; }
    drop.classList.add("on"); $("#dropText").textContent = `${isPdf(f) ? "PDF" : "Image"} ready: ${f.name}. Click to replace.`;
  };
  $("#smartImg").onchange = e => pick(e.target.files[0]);
  drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("on"); });
  drop.addEventListener("dragleave", () => { if (!smartImage) drop.classList.remove("on"); });
  drop.addEventListener("drop", e => { e.preventDefault(); pick(e.dataTransfer.files[0]); });
  drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#smartImg").click(); } });
  $("#smartGo").onclick = smartGo;
  $("#parsed").onclick = e => {
    const b = e.target.closest("button[data-p]"), c = e.target.closest("[data-i]"); if (!b || !c) return;
    const i = +c.dataset.i; if (b.dataset.p === "add") addParsed(i); else { loadForm({ ...parsed[i], id: null }); parsed.splice(i, 1); renderParsed(); $("#iDate").focus(); }
  };
}

boot();
