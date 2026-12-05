/* global d3 */
// Plan: future trips. A request ("Tokyo in April, the three of us, cheapest"), route options suggested by the AI
// (checked against real airports), links to check fares and book elsewhere, then the booking logged against the plan.
import { PRIORITIES, CABINS, bookingLinks, shortCity } from "./lib/plan.js";
import { MODE_INFO, niceDate } from "./lib/core.js";
import { visaFor, visaPlace } from "./lib/visa.js";

const STATE = { idea: ["", "Idea"], planned: ["rac", "Route chosen"], booked: ["ok", "Booked"], travelled: ["ok", "Travelled"] };
const hmText = s => { const m = String(s || "").match(/^(\d+):(\d{2})$/); return m ? `${+m[1]}h ${m[2]}m` : s || ""; };

export function createPlanner(el, d) {
  const { api, toast, esc, avatar, pName } = d;
  let plans = [], openId = null, busy = null;

  const byId = id => plans.find(p => p.id === id);
  const place = code => { const a = d.ap(code); return a ? shortCity(a.city) : code; };
  const who = p => `<span class="whos">${p.travellers.map(t => avatar(t, true)).join("")}</span>`;
  const dates = p => p.depart ? `${niceDate(p.depart)}${p.return ? ` → ${niceDate(p.return)}` : " · one way"}${p.flexible ? " · flexible" : ""}` : "Dates open";

  async function load() { plans = (await api("/api/plans")).plans; }
  async function render() {
    if (!d.me().features?.visas) { el.innerHTML = ""; return; }
    try { await load(); } catch (e) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
    if (openId && byId(openId)) renderPlan(byId(openId)); else { openId = null; renderList(); }
  }

  function renderList() {
    const card = p => {
      const [cls, label] = STATE[p.status.state];
      const ch = p.options?.[p.chosen];
      return `<article class="jcard pcard" data-open="${esc(p.id)}" tabindex="0">
        <div class="jtop"><span class="jmode">${esc(p.title)}</span><span class="chip ${cls}">${label}</span></div>
        <div class="jroute"><div><b>${esc(p.fromCode || "—")}</b><small>${esc(p.fromCode ? place(p.fromCode) : p.from)}</small></div><i>✈</i><div><b>${esc(p.toCode || "?")}</b><small>${esc(p.toCode ? place(p.toCode) : p.to)}</small></div></div>
        <div class="jmeta"><span>${esc(dates(p))}</span>${who(p)}<span>${esc(PRIORITIES[p.priority])}</span></div>
        <p class="muted pline">${ch ? `Chosen: <b>${esc(ch.title)}</b> · ${esc(hmText(ch.totalTime))}` : p.options?.length ? `${p.options.length} route options to compare` : "No routes suggested yet"}</p>
      </article>`;
    };
    el.innerHTML = `<div class="sec-head"><h2>Plan <em>· ${plans.length}</em></h2><p>Tell Wander where you want to go. It suggests the best ways to get there; you book elsewhere, and the trip is logged here when you travel.</p><button class="btn primary" type="button" data-new>+ New trip</button></div>
      ${plans.length ? `<div class="jlist">${plans.map(card).join("")}</div>` : `<div class="empty"><h2>No trips planned yet</h2><p>Start with a place and roughly when. Wander looks at the routes, the airlines that fly them today, your usual airlines and your family's visas, and suggests the best options.</p><p><button class="btn primary" type="button" data-new>+ Plan a trip</button></p></div>`}`;
  }

  /** A small map of an option's legs. */
  function optSvg(o) {
    const pts = o.legs.flatMap(l => [d.ap(l.from), d.ap(l.to)]).filter(Boolean);
    if (!pts.length) return "";
    const P = d3.geoNaturalEarth1().fitExtent([[14, 14], [138, 74]], { type: "MultiPoint", coordinates: pts.map(a => [a.lon, a.lat]) });
    if (P.scale() > 1800) P.scale(1800);
    const path = d3.geoPath(P);
    const arcs = o.legs.map(l => { const a = d.ap(l.from), b = d.ap(l.to); return `<path d="${path({ type: "LineString", coordinates: [[a.lon, a.lat], [b.lon, b.lat]] })}" class="po-arc ${l.mode}"/>`; }).join("");
    const dots = [...new Set(o.legs.flatMap(l => [l.from, l.to]))].map(c => { const a = d.ap(c), [x, y] = P([a.lon, a.lat]); return `<circle cx="${x}" cy="${y}" r="3"/><text x="${x + 5}" y="${y - 4}">${esc(c)}</text>`; }).join("");
    return `<svg viewBox="0 0 160 86" class="po-map" aria-hidden="true">${d.land ? `<path d="${path(d.land)}" class="po-land"/>` : ""}${arcs}${dots}</svg>`;
  }

  function visaChecks(p) {
    if (!p.toCc || !p.depart) return "";
    const home = d.ap(p.fromCode)?.cc;
    if (!home || home === p.toCc) return "";
    const country = d.countryName(p.toCc);
    const rows = p.travellers.map(t => {
      const r = visaFor(d.visas(), t, p.toCc, p.depart);
      if (r.visa) return `<span class="chip ok">🛂 ${esc(pName(t))}: ${esc(visaPlace(r.visa, d.countryName))} visa valid to ${esc(niceDate(r.visa.validUntil))}</span>`;
      if (r.has) return `<span class="chip wl">🛂 ${esc(pName(t))}: the saved visa ends ${esc(niceDate(r.latest.validUntil))}, before this trip</span>`;
      return `<span class="chip">🛂 ${esc(pName(t))}: no ${esc(country)} visa on file. Check whether one is needed</span>`;
    });
    return `<div class="jmeta pvisas">${rows.join("")}</div>`;
  }

  function renderPlan(p) {
    const [cls, label] = STATE[p.status.state];
    const ret = p.return && p.depart ? p.return : "";
    const opt = (o, i) => {
      const chosen = p.chosen === i;
      const air = o.legs.filter(l => l.mode === "air");
      const whole = air.length > 1 ? bookingLinks({ mode: "air", from: o.legs[0].from, to: o.legs.at(-1).to }, { depart: p.depart, ret })[0] : null;
      return `<article class="jcard popt${chosen ? " next" : ""}" data-opt="${i}">
        <div class="jtop"><span class="jmode">${esc(o.title)}</span>${o.bestFor ? `<span class="chip">${esc(PRIORITIES[o.bestFor])}</span>` : ""}${chosen ? '<span class="chip ok">Chosen</span>' : ""}</div>
        ${o.why ? `<p class="muted pwhy">${esc(o.why)}</p>` : ""}
        <div class="popt-body">${optSvg(o)}<div class="pfacts"><b class="mono">${esc(hmText(o.totalTime))}</b><small>door to door</small><b class="mono">${o.km.toLocaleString("en-IN")} km</b>${o.priceBand ? `<span class="pprice">${esc(o.priceBand)}</span>` : ""}</div></div>
        <ol class="plegs">${o.legs.map(l => `<li><span class="pl-mode">${l.mode === "air" ? "✈" : MODE_INFO[l.mode].icon}</span><div><b>${esc(l.from)} ${esc(l.fromCity)} → ${esc(l.to)} ${esc(l.toCity)}</b>
          <small>${[l.carriers.join(", "), hmText(l.duration), l.frequency].filter(Boolean).map(esc).join(" · ")}</small>${l.notes ? `<small class="pnote">${esc(l.notes)}</small>` : ""}
          <span class="plinks">${bookingLinks(l, { depart: p.depart, ret: o.legs.length === 1 ? ret : "" }).map(k => `<a href="${esc(k.href)}" target="_blank" rel="noopener">${esc(k.label)} ↗</a>`).join("")}</span></div></li>`).join("")}</ol>
        ${o.pros.length || o.cons.length ? `<div class="pproscons">${o.pros.map(x => `<span class="pro">+ ${esc(x)}</span>`).join("")}${o.cons.map(x => `<span class="con">− ${esc(x)}</span>`).join("")}</div>` : ""}
        <div class="row">${chosen ? "" : `<button class="btn small primary" type="button" data-choose="${i}">Choose this</button>`}${whole ? `<a class="btn small" href="${esc(whole.href)}" target="_blank" rel="noopener">Fares for the whole trip ↗</a>` : ""}</div>
      </article>`;
    };
    const journeys = p.status.journeys.map(id => d.flights().find(f => f.id === id)).filter(Boolean);
    el.innerHTML = `<div class="pback"><button class="btn small ghost" type="button" data-back>← All plans</button></div>
      <div class="sec-head"><h2>${esc(p.title)}</h2><span class="chip ${cls}">${label}</span><span class="vhead-btns"><button class="btn small ghost" type="button" data-edit>Edit</button><button class="btn small ghost danger" type="button" data-del>Delete</button></span></div>
      <div class="jmeta pinfo"><span><b>${esc(p.fromCode ? `${p.fromCode} ${place(p.fromCode)}` : p.from)}</b> → <b>${esc(p.toCode ? `${p.toCode} ${place(p.toCode)}` : p.to)}</b></span><span>${esc(dates(p))}</span>${who(p)}<span>${esc(PRIORITIES[p.priority])} · ${esc(CABINS[p.cabin])}</span><span>${p.modes.map(m => MODE_INFO[m].icon).join(" ")}</span></div>
      ${p.notes ? `<p class="muted">“${esc(p.notes)}”</p>` : ""}
      ${visaChecks(p)}
      <div class="padvise">${d.me().features?.ai ? `<button class="btn primary" type="button" data-advise>✦ ${p.options?.length ? "Suggest again" : "Suggest the best routes"}</button>
        ${p.options?.length ? '<input id="pExtra" placeholder="Refine, e.g. prefer evening flights, avoid Dubai" maxlength="300">' : ""}` : '<p class="muted">Turn on AI under ⚙ AI to get route suggestions.</p>'}
        <p class="vstatus" id="pStatus" role="status" hidden></p></div>
      ${p.summary ? `<div class="digest"><p>${esc(p.summary)}</p>${p.bestTime ? `<small>${esc(p.bestTime)}</small>` : ""}</div>` : ""}
      ${p.options?.length ? `<div class="jlist popts">${p.options.map(opt).join("")}</div>
        <p class="fine">Routes and price ranges are AI suggestions${p.sources?.length ? " informed by a live web search" : ""}, checked against real airports, from ${esc(niceDate((p.advisedAt || "").slice(0, 10)))}. Check live fares and times on the booking sites before you book.${p.sources?.length ? ` Sources: ${p.sources.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.site)}</a>`).join(", ")}.` : ""}</p>` : ""}
      ${p.tips?.length ? `<div class="card ptips"><h3>Tips</h3><ul>${p.tips.map(t => `<li>${esc(t)}</li>`).join("")}</ul></div>` : ""}
      <div class="card pbook"><h3>${journeys.length ? "Logged for this trip" : "Booked it?"}</h3>
        ${journeys.length ? `<ul class="pjourneys">${journeys.map(f => `<li><span class="mono">${esc(f.date)}</span> <b>${esc(f.from)} → ${esc(f.to)}</b> ${esc(f.flight || "")} <span class="chip ${f.date <= d.today ? "ok" : ""}">${f.date <= d.today ? "travelled" : "upcoming"}</span></li>`).join("")}</ul>` : ""}
        <p class="muted">Paste the booking confirmation (email or e-ticket text) and Wander logs the journeys to this trip, for ${esc(p.travellers.map(pName).join(", "))}. Or add one by hand with the trip set to “${esc(p.title)}”.</p>
        <textarea id="pPaste" rows="4" placeholder="Paste the confirmation email here"></textarea>
        <div class="row"><button class="btn" type="button" data-read>Read it</button><button class="btn ghost" type="button" data-manual>Add by hand</button><span class="muted" id="pReadNote"></span></div>
        <div class="parsed" id="pParsed"></div></div>`;
  }

  /** The plan form: new trip or edit. */
  function openForm(p = null) {
    const val = k => esc(p?.[k] ?? "");
    const people = d.people();
    d.openModal(`<div class="story visa-form"><p class="eyebrow">${p ? "Edit trip" : "New trip"}</p><h2 id="modalTitle">${p ? esc(p.title) : "Where to?"}</h2>
      <div class="fields">
        <div class="field wide"><label for="plTo">Where to</label><input id="plTo" list="apList" value="${val("to")}" placeholder="Tokyo, or London (LHR), or a country/region" maxlength="80"></div>
        <div class="field"><label for="plFrom">From</label><input id="plFrom" list="apList" value="${esc(p?.from ?? d.home() ?? "")}" placeholder="BOM" maxlength="80"></div>
        <div class="field"><label for="plDep">Leave</label><input type="date" id="plDep" value="${val("depart")}"></div>
        <div class="field"><label for="plRet">Return</label><input type="date" id="plRet" value="${val("return")}"></div>
        <div class="field"><span class="flabel">Dates</span><label class="check"><input type="checkbox" id="plFlex"${p?.flexible ? " checked" : ""}> Flexible by a few days</label></div>
        <div class="field wide"><span class="flabel">Who's going</span><div class="who-pick">${people.map(x => `<label><input type="checkbox" value="${esc(x.id)}"${(p?.travellers || ["me"]).includes(x.id) ? " checked" : ""}>${avatar(x.id, true)}${esc(x.name)}</label>`).join("")}</div></div>
        <div class="field"><label for="plPri">What matters most</label><select id="plPri">${Object.entries(PRIORITIES).map(([k, n]) => `<option value="${k}"${(p?.priority || "balanced") === k ? " selected" : ""}>${n}</option>`).join("")}</select></div>
        <div class="field"><label for="plCab">Cabin</label><select id="plCab">${Object.entries(CABINS).map(([k, n]) => `<option value="${k}"${(p?.cabin || "economy") === k ? " selected" : ""}>${n}</option>`).join("")}</select></div>
        <div class="field wide"><span class="flabel">Ways to travel</span><div class="who-pick">${["air", "train", "bus", "car", "ferry"].map(m => `<label><input type="checkbox" value="${m}" data-mode${(p?.modes || ["air"]).includes(m) ? " checked" : ""}> ${MODE_INFO[m].icon} ${MODE_INFO[m].label}</label>`).join("")}</div></div>
        <div class="field wide"><label for="plNotes">Anything else</label><input id="plNotes" value="${val("notes")}" maxlength="600" placeholder="e.g. travelling with a 5-year-old, want a stopover in Singapore, budget ₹1 lakh each"></div>
        ${p ? `<div class="field wide"><label for="plTitle">Name</label><input id="plTitle" value="${val("title")}" maxlength="60"></div>` : ""}
      </div>
      <p class="err" id="plErr" role="alert"></p>
      <div class="row"><button class="btn primary" type="button" id="plSave">${p ? "Save" : d.me().features?.ai ? "✦ Plan it" : "Save"}</button></div></div>`);
    document.getElementById("plSave").onclick = async () => {
      const q = s => document.querySelector(s);
      const body = {
        to: q("#plTo").value, from: q("#plFrom").value, depart: q("#plDep").value, return: q("#plRet").value, flexible: q("#plFlex").checked,
        travellers: [...document.querySelectorAll(".visa-form .who-pick input:not([data-mode]):checked")].map(i => i.value),
        modes: [...document.querySelectorAll(".visa-form [data-mode]:checked")].map(i => i.value),
        priority: q("#plPri").value, cabin: q("#plCab").value, notes: q("#plNotes").value, ...(p ? { title: q("#plTitle").value } : {}),
      };
      try {
        const saved = await api(p ? `/api/plans/${p.id}` : "/api/plans", { method: p ? "PUT" : "POST", body: JSON.stringify(body) });
        d.closeModal(); openId = saved.id; plans = [...plans.filter(x => x.id !== saved.id), saved]; renderPlan(saved);
        if (!p && d.me().features?.ai) advise(saved.id);
      } catch (e) { q("#plErr").textContent = e.message; }
    };
  }

  /** Ask for routes: a job on the server, polled every 2 s so a slow answer never times out. */
  async function advise(id, extra = "") {
    if (busy) return;
    const status = (t, k = "") => { const s = el.querySelector("#pStatus"); if (s) { s.hidden = !t; s.className = `vstatus ${k}`; s.textContent = t; } };
    const b = el.querySelector("[data-advise]"); if (b) b.disabled = true;
    busy = id; status("Looking at routes, airlines and connections…");
    try {
      const { job } = await api(`/api/plans/${id}/advise`, { method: "POST", body: JSON.stringify({ extra }) });
      const t0 = Date.now();
      for (;;) {
        await new Promise(r => setTimeout(r, 2000));
        const j = await api(`/api/plans/advise/${job}`);
        if (j.state === "done") { plans = [...plans.filter(x => x.id !== id), j.plan]; if (openId === id) renderPlan(j.plan); toast("Routes suggested"); break; }
        if (j.state === "failed") throw new Error(j.error);
        status(`Looking at routes, airlines and connections… ${j.seconds} s`);
        if (Date.now() - t0 > 200_000) throw new Error("That took too long. Try again.");
      }
    } catch (e) { status(e.message, "bad"); if (b) b.disabled = false; }
    busy = null;
  }

  el.addEventListener("click", async e => {
    const t = e.target;
    if (t.closest("[data-new]")) { openForm(); return; }
    const o = t.closest("[data-open]"); if (o) { openId = o.dataset.open; renderPlan(byId(openId)); window.scrollTo({ top: 0 }); return; }
    if (t.closest("[data-back]")) { openId = null; renderList(); return; }
    const p = byId(openId); if (!p) return;
    if (t.closest("[data-edit]")) openForm(p);
    if (t.closest("[data-advise]")) advise(p.id, el.querySelector("#pExtra")?.value || "");
    const c = t.closest("[data-choose]");
    if (c) { try { const s = await api(`/api/plans/${p.id}`, { method: "PUT", body: JSON.stringify({ chosen: +c.dataset.choose }) }); plans = [...plans.filter(x => x.id !== p.id), s]; renderPlan(s); toast("Route chosen. Book it, then paste the confirmation below."); } catch (err) { toast(err.message); } }
    const del = t.closest("[data-del]");
    if (del) {
      if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Tap again to delete"; return; }
      try { await api(`/api/plans/${p.id}`, { method: "DELETE" }); openId = null; await render(); toast("Plan deleted"); } catch (err) { toast(err.message); }
    }
    if (t.closest("[data-manual]")) d.addByHand(p);
    if (t.closest("[data-read]")) {
      const text = el.querySelector("#pPaste").value.trim(), note = el.querySelector("#pReadNote");
      if (!text) { note.textContent = "Paste the confirmation first."; return; }
      note.textContent = "Reading…";
      try {
        const { flights: rows } = await api("/api/ai/extract", { method: "POST", body: JSON.stringify({ text }) });
        const good = rows.filter(r => !r.error);
        note.textContent = rows.length ? `Found ${rows.length}. Check them, then add.` : "No journeys found in that.";
        el.querySelector("#pParsed").innerHTML = rows.map(r => `<div class="pc"><span class="mono">${esc(r.date || "no date")}</span><b class="mono">${esc(r.flight || "")}</b><span class="mono">${esc(r.from)} → ${esc(r.to)}</span>${r.error ? `<span class="tag warn" title="${esc(r.error)}">needs fixing</span>` : ""}</div>`).join("")
          + (good.length ? `<div class="row"><button class="btn primary" type="button" data-addbook>Add ${good.length} to this trip</button></div>` : "");
        el.querySelector("#pParsed").dataset.rows = JSON.stringify(good);
      } catch (err) { note.textContent = err.message; }
    }
    if (t.closest("[data-addbook]")) {
      try {
        const rows = JSON.parse(el.querySelector("#pParsed").dataset.rows || "[]");
        const r = await api(`/api/plans/${p.id}/bookings`, { method: "POST", body: JSON.stringify({ flights: rows }) });
        await d.reload(); plans = [...plans.filter(x => x.id !== p.id), r.plan]; renderPlan(r.plan); toast(`${r.added} journey${r.added > 1 ? "s" : ""} logged to ${p.title}`);
      } catch (err) { toast(err.message); }
    }
  });
  el.addEventListener("keydown", e => { const o = e.target.closest("[data-open]"); if (o && e.key === "Enter") o.click(); });

  return { render };
}
