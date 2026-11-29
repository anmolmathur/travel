/* global d3, topojson */
// Routes: one journey at a time. A numbered list on one side; on the other a globe that turns and zooms so the
// route's two ends sit clearly in view, with the arc drawn and a plane (or train, car…) flying it, and dials for
// distance, speed and elapsed time.
import { durMin, hm, niceDate, airlineName, planeName, legName, modeOf, isAir, MODE_INFO, statusOf } from "./lib/core.js";
import { GROUND_STYLE } from "./globe.js";

const GOLD = "#F6C667", GOLD_RGB = "246,198,103";
const PAGE = 12;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const pad2 = n => String(n).padStart(2, "0");
/** "Paris (Roissy-en-France, Val-d'Oise)" -> "Paris": airport data puts the suburb in brackets. */
const cityOf = a => String(a?.city || a?.code || "").replace(/\s*\(.*?\)\s*/g, " ").trim() || a?.code || "";
const dur = m => `${Math.floor(m / 60)}h ${pad2(Math.round(m % 60))}m`;
const PLANE = new Path2D("M8 0C8-.9 7-1.3 5.5-1.3H1.6L-2.4-7.4H-4.2L-2.2-1.3H-5.6L-7-3.4H-8.2L-7.4 0-8.2 3.4H-7L-5.6 1.3H-2.2L-4.2 7.4H-2.4L1.6 1.3H5.5C7 1.3 8 .9 8 0Z");

/** A small dial: a needle sweeping a 270° arc, with a value and a label underneath. */
const dial = (id, label) => `<div class="rdial" id="${id}"><svg viewBox="0 0 100 100" aria-hidden="true">
  <circle cx="50" cy="50" r="44" class="rd-ring"/>${Array.from({ length: 28 }, (_, i) => { const a = (-225 + i * 10) * Math.PI / 180, r1 = i % 3 ? 40 : 36; return `<line x1="${50 + r1 * Math.cos(a)}" y1="${50 + r1 * Math.sin(a)}" x2="${50 + 43 * Math.cos(a)}" y2="${50 + 43 * Math.sin(a)}" class="rd-tick"/>`; }).join("")}
  <line x1="50" y1="50" x2="50" y2="16" class="rd-needle"/><circle cx="50" cy="50" r="3" class="rd-hub"/></svg>
  <b class="rd-val">–</b><small>${label}</small></div>`;
function setDial(el, frac, text) {
  if (!el) return;
  el.querySelector(".rd-needle").setAttribute("transform", `rotate(${-135 + 270 * Math.max(0, Math.min(1, frac))} 50 50)`);
  el.querySelector(".rd-val").textContent = text;
}

/**
 * el: the panel. opts: { world110, world50, ref, ap(code), people: () => [...], person: () => id, onPerson(id),
 * list: () => journeys (already filtered for the person/year), pName(id) }
 */
export function createRoutes(el, opts) {
  const { world110, world50, ref, ap } = opts;
  const land110 = topojson.feature(world110, world110.objects.countries);
  const land50 = topojson.feature(world50, world50.objects.countries);
  const coast110 = topojson.mesh(world110, world110.objects.countries);
  const coast50 = topojson.mesh(world50, world50.objects.countries);
  const graticule = d3.geoGraticule10();
  let list = [], idx = 0, page = 0;
  let canvas, ctx, W = 0, H = 0, dpr = 1, ro = null;
  // view: rotation [λ, φ] and zoom; the plane's progress t (0-1) along the selected route
  let view = { rot: [-72, -30], k: 1 }, from = null, to = null, t0 = 0, raf = 0, prog = 0, flyStart = 0, drag = null, userRot = null;

  const legOf = f => {
    const a = ap(f.from), b = ap(f.to);
    if (!a || !b) return null;
    const mins = durMin(f), km = Math.round(f.distanceKm || d3.geoDistance([a.lon, a.lat], [b.lon, b.lat]) * 6371);
    return { f, a, b, mins, km, mode: modeOf(f), kmh: mins ? Math.round(km / (mins / 60)) : 0 };
  };

  /** Where to look so both ends are in view: the midpoint, nudged north so the arc sits low with room for labels. */
  function framing(leg) {
    const A = [leg.a.lon, leg.a.lat], B = [leg.b.lon, leg.b.lat];
    const mid = d3.geoInterpolate(A, B)(0.5), half = d3.geoDistance(A, B) / 2; // radians
    const tilt = Math.min(18, 6 + half * 180 / Math.PI * 0.35);
    const centre = [mid[0], Math.max(-70, Math.min(70, mid[1] + tilt))];
    // zoom so the farther end lands about 60% of the way to the rim (never closer than the whole globe)
    const far = Math.max(d3.geoDistance(A, centre), d3.geoDistance(B, centre));
    const k = Math.max(1, Math.min(14, 0.62 / Math.sin(Math.min(far, Math.PI / 2 - 0.05))));
    return { rot: [-centre[0], -centre[1]], k };
  }

  function proj(v = view) {
    const R = Math.min(W, H) * 0.44;
    return d3.geoOrthographic().clipAngle(90).precision(0.35).rotate(v.rot).scale(R * v.k).translate([W / 2, H / 2 + H * 0.04]);
  }

  function resize() {
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(2, devicePixelRatio || 1); W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    kick();
  }

  function draw(now) {
    raf = 0;
    if (!canvas || !W) return;
    const leg = legOf(list[idx] || {});
    // camera: glide from the previous view to the new framing
    if (from && to) {
      const t = Math.min(1, (now - t0) / (reduceMotion ? 1 : 1100)), e = ease(t);
      const rot = d3.geoInterpolate([-from.rot[0], -from.rot[1]], [-to.rot[0], -to.rot[1]])(e);
      // zoom out a little mid-way on long hops, so the turn reads as travel, not a jump
      const lift = Math.sin(Math.PI * e) * Math.min(0.5, d3.geoDistance([-from.rot[0], -from.rot[1]], [-to.rot[0], -to.rot[1]]) / 3);
      view = { rot: [-rot[0], -rot[1]], k: Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e) * (1 - lift) };
      if (t >= 1) { view = { ...to }; from = null; flyStart = now; }
    }
    if (userRot) view = { ...view, rot: userRot };
    const P = proj(), path = d3.geoPath(P, ctx);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // the globe: a dark sphere with a soft rim light, faint graticule, coastlines drawn as fine lines
    const [cx, cy] = P.translate(), R = P.scale();
    const glow = ctx.createRadialGradient(cx, cy, R * 0.85, cx, cy, R * 1.12);
    glow.addColorStop(0, "rgba(124,196,255,0.10)"); glow.addColorStop(1, "rgba(124,196,255,0)");
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(cx, cy, R * 1.12, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); path({ type: "Sphere" }); ctx.fillStyle = "#070B14"; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255,255,255,0.07)"; ctx.beginPath(); path(graticule); ctx.stroke();
    const detail = view.k > 2.2;
    ctx.beginPath(); path(detail ? land50 : land110); ctx.fillStyle = "rgba(255,255,255,0.035)"; ctx.fill();
    ctx.beginPath(); path(detail ? coast50 : coast110); ctx.strokeStyle = "rgba(235,240,250,0.42)"; ctx.lineWidth = 0.7; ctx.stroke();
    ctx.beginPath(); path({ type: "Sphere" }); ctx.strokeStyle = "rgba(255,255,255,0.22)"; ctx.lineWidth = 1; ctx.stroke();

    let animating = Boolean(from) || Boolean(drag);
    if (leg) {
      const A = [leg.a.lon, leg.a.lat], B = [leg.b.lon, leg.b.lat];
      const style = leg.mode === "air" ? { color: GOLD, rgb: GOLD_RGB, dash: [] } : GROUND_STYLE[leg.mode];
      const flyMs = reduceMotion ? 1 : Math.min(5200, 2200 + leg.km / 4);
      prog = from ? 0 : Math.min(1, (now - flyStart) / flyMs);
      if (prog < 1) animating = true;
      const e = ease(prog), at = d3.geoInterpolate(A, B);
      // the whole route faintly, then the flown part bright, then the vehicle at its head
      const line = n => ({ type: "LineString", coordinates: d3.range(0, n + 0.0001, n / 64).map(at) });
      ctx.setLineDash([2, 5]); ctx.strokeStyle = `rgba(${style.rgb},0.35)`; ctx.lineWidth = 1.2; ctx.beginPath(); path(line(1)); ctx.stroke();
      ctx.setLineDash(style.dash); ctx.strokeStyle = style.color; ctx.lineWidth = 2.2; ctx.shadowColor = `rgba(${style.rgb},0.6)`; ctx.shadowBlur = 10;
      if (e > 0.002) { ctx.beginPath(); path(line(e)); ctx.stroke(); }
      ctx.shadowBlur = 0; ctx.setLineDash([]);
      const head = P(at(e)), ahead = P(at(Math.min(1, e + 0.01))), behind = P(at(Math.max(0, e - 0.01)));
      const visible = p => d3.geoDistance(p, [-view.rot[0], -view.rot[1]]) < Math.PI / 2 - 0.01;
      for (const [pt, name, end] of [[A, cityOf(leg.a), prog > 0.999 ? 0.6 : 1], [B, cityOf(leg.b), prog > 0.999 ? 1 : 0.6]]) {
        if (!visible(pt)) continue;
        const [x, y] = P(pt);
        ctx.fillStyle = "#fff"; ctx.globalAlpha = end; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = `rgba(${style.rgb},0.8)`; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.stroke();
        ctx.font = "600 12px 'B612 Mono', ui-monospace, monospace"; ctx.letterSpacing = "1.5px";
        const label = String(name).toUpperCase(), w = ctx.measureText(label).width;
        // labels point away from the globe's centre so they never sit on the arc, but stay inside the frame
        let lx = x > cx ? x + 15 : x - 15 - w;
        if (lx + w > W - 10) lx = x - 15 - w;
        if (lx < 10) lx = Math.min(W - 10 - w, Math.max(10, x + 15));
        ctx.fillStyle = "rgba(7,11,20,0.75)"; ctx.fillRect(lx - 3, y - 9, w + 6, 17);
        ctx.fillStyle = "#EEF2F8"; ctx.fillText(label, lx, y + 4);
        ctx.globalAlpha = 1; ctx.letterSpacing = "0px";
      }
      if (visible(at(e)) && head && ahead && behind) {
        const ang = Math.atan2(ahead[1] - behind[1], ahead[0] - behind[0]);
        ctx.save(); ctx.translate(head[0], head[1]);
        if (leg.mode === "air") { ctx.rotate(ang); ctx.scale(1.15, 1.15); ctx.fillStyle = "#fff"; ctx.shadowColor = `rgba(${GOLD_RGB},0.9)`; ctx.shadowBlur = 12; ctx.fill(PLANE); }
        else { ctx.font = "18px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(MODE_INFO[leg.mode].icon, 0, 0); }
        ctx.restore();
      }
      // dials follow the plane
      setDial(el.querySelector("#rdKm"), e, `${Math.round(leg.km * e).toLocaleString("en-IN")}`);
      el.querySelector("#rdKm small").textContent = leg.mode === "air" ? "KM FLOWN" : "KM TRAVELLED";
      setDial(el.querySelector("#rdSpeed"), leg.kmh / 1000, leg.kmh ? `${leg.kmh}` : "–");
      setDial(el.querySelector("#rdTime"), e, hm(leg.mins * e));
    }
    if (animating) raf = requestAnimationFrame(draw);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };

  function select(i, { animate = true } = {}) {
    if (!list.length) return;
    idx = (i + list.length) % list.length; page = Math.floor(idx / PAGE); userRot = null;
    const leg = legOf(list[idx]);
    if (leg) { to = framing(leg); from = animate && W ? { ...view } : null; if (!from) { view = { ...to }; flyStart = performance.now(); } t0 = performance.now(); }
    renderSide(); kick();
  }

  function renderSide() {
    const leg = legOf(list[idx] || {});
    const head = el.querySelector(".rinfo"), tbl = el.querySelector(".rlist"), pager = el.querySelector(".rpager"), cap = el.querySelector(".rcap");
    if (!leg) { head.innerHTML = ""; tbl.innerHTML = ""; return; }
    const f = leg.f, air = isAir(f), up = statusOf(f) === "upcoming";
    const what = [legName(f), air ? airlineName(ref, f.airline) : f.operator, air && f.aircraft ? planeName(ref, f.aircraft) : ""].filter(Boolean).map(esc).join(" · ");
    head.innerHTML = `<p class="rroute">${esc(cityOf(leg.a))} <span>→</span> ${esc(cityOf(leg.b))}</p>
      <h2 class="rbig">${dur(leg.mins)}</h2>
      <p class="rsub">${what || esc(MODE_INFO[leg.mode].label)}${f.duration ? "" : " · time estimated"}</p>
      <p class="rbig2">${leg.km.toLocaleString("en-IN")} <small>km</small></p>
      <p class="rsub dim">${esc(niceDate(f.date))}${f.time ? ` · ${esc(f.time)}` : ""}${up ? " · upcoming" : ""} · ${esc(f.from)} → ${esc(f.to)}${f.seat ? ` · seat ${esc(f.seat)}` : ""}</p>`;
    const start = page * PAGE, rows = list.slice(start, start + PAGE).map((g, j) => {
      const l = legOf(g); const n = start + j;
      return `<tr class="${n === idx ? "on" : ""}" data-i="${n}" tabindex="0"><td class="mono">${pad2(n + 1)}</td><td>${esc(l ? cityOf(l.a) : g.from)} <span class="arr">→</span> ${esc(l ? cityOf(l.b) : g.to)}${isAir(g) ? "" : ` <span class="rmode">${MODE_INFO[modeOf(g)].icon}</span>`}</td><td class="mono r">${esc(g.date.slice(2).split("-").reverse().join("."))}</td><td class="mono r">${l ? dur(l.mins) : "–"}</td></tr>`;
    }).join("");
    tbl.innerHTML = `<thead><tr><th>No.</th><th>Route</th><th class="r">Date</th><th class="r">Time</th></tr></thead><tbody>${rows}</tbody>`;
    pager.querySelector(".rcount").textContent = `${pad2(idx + 1)} / ${pad2(list.length)}`;
    cap.innerHTML = `<span>FIG. ${pad2(idx + 1)} &nbsp; ${esc(cityOf(leg.a).toUpperCase())} TO ${esc(cityOf(leg.b).toUpperCase())}</span><span>${leg.mode === "air" ? "GREAT-CIRCLE ROUTE" : "STRAIGHT LINE · ROUTE APPROXIMATE"}</span>`;
  }

  function mount() {
    el.innerHTML = `<div class="routes">
      <div class="rside">
        <div class="rpeople" role="group" aria-label="Whose journeys"></div>
        <div class="rinfo" aria-live="polite"></div>
        <table class="rlist"></table>
        <div class="rpager"><button class="rnav" type="button" data-step="-1" aria-label="Previous journey">←</button><button class="rnav" type="button" data-step="1" aria-label="Next journey">→</button><span class="rcount mono"></span></div>
      </div>
      <div class="rstage"><canvas aria-label="Globe showing the selected route" role="img"></canvas>
        <i class="rc tl"></i><i class="rc tr"></i><i class="rc bl"></i><i class="rc br"></i>
        <div class="rdials left">${dial("rdKm", "KM FLOWN")}${dial("rdSpeed", "AVG KM/H")}</div>
        <div class="rdials right">${dial("rdTime", "ELAPSED H")}</div>
        <div class="rcap mono"></div>
      </div></div>`;
    canvas = el.querySelector("canvas"); ctx = canvas.getContext("2d");
    ro = new ResizeObserver(resize); ro.observe(canvas);
    el.onclick = e => {
      const r = e.target.closest("tr[data-i]"); if (r) { select(+r.dataset.i); return; }
      const s = e.target.closest("[data-step]"); if (s) { select(idx + Number(s.dataset.step)); return; }
      const p = e.target.closest("[data-person]"); if (p) opts.onPerson(p.dataset.person);
    };
    el.onkeydown = e => { const r = e.target.closest("tr[data-i]"); if (r && e.key === "Enter") select(+r.dataset.i); };
    // drag to look around; the next selection re-frames
    canvas.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY, rot: [...view.rot] }; canvas.setPointerCapture(e.pointerId); kick(); };
    canvas.onpointermove = e => {
      if (!drag) return;
      const s = 0.25 / view.k;
      userRot = [drag.rot[0] + (e.clientX - drag.x) * s, Math.max(-80, Math.min(80, drag.rot[1] - (e.clientY - drag.y) * s))]; kick();
    };
    canvas.onpointerup = canvas.onpointercancel = () => { if (drag) { view = { ...view, rot: userRot || view.rot }; drag = null; } };
    canvas.ondblclick = () => select(idx);
  }

  return {
    /** Show the journeys (newest first). Keeps the current journey selected if it's still in the list. */
    render() {
      if (!el.querySelector(".routes")) mount();
      const keep = list[idx]?.id;
      list = opts.list().filter(f => f.status !== "cancelled" && ap(f.from) && ap(f.to)).sort((a, b) => (b.date + (b.time || "")).localeCompare(a.date + (a.time || "")));
      el.querySelector(".rpeople").innerHTML = opts.people();
      if (!list.length) {
        el.querySelector(".rinfo").innerHTML = `<div class="empty"><h2>No journeys to show</h2><p>Add a flight, or pick someone else above.</p></div>`;
        el.querySelector(".rlist").innerHTML = ""; el.querySelector(".rcap").innerHTML = ""; el.querySelector(".rcount").textContent = "";
        ctx && ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      const i = keep ? list.findIndex(f => f.id === keep) : -1;
      select(i >= 0 ? i : 0, { animate: false });
      resize();
    },
    /** Arrow keys step through journeys while the screen is open. */
    key(e) {
      if (/input|textarea|select/i.test(document.activeElement?.tagName || "")) return;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); select(idx + 1); }
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); select(idx - 1); }
    },
    stop() { cancelAnimationFrame(raf); raf = 0; },
  };
}
