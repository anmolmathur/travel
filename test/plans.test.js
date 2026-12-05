import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRef } from "../public/lib/core.js";
import { resolvePlace, cleanPlan, tidyOptions, bookingLinks, planStatus } from "../public/lib/plan.js";
import { createService } from "../server/service.js";
import { openDb } from "../server/db.js";
import { buildApp } from "../server/index.js";

const ref = createRef(JSON.parse(readFileSync(new URL("../public/data/ref.json", import.meta.url), "utf8")));

test("places resolve to airports: codes, city names, 'City (CODE)'", () => {
  assert.equal(resolvePlace("lhr", ref).code, "LHR");
  const london = resolvePlace("London", ref);
  assert.equal(london.city, "London"); assert.ok(london.others.length >= 2, "London has several airports");
  assert.equal(resolvePlace("Tokyo (HND)", ref).code, "HND");
  assert.equal(resolvePlace("Paris", ref).cc, "FR");
  assert.equal(resolvePlace("Narnia", ref), null);
});

test("a trip request is tidied, and its title made from the place and year", () => {
  const { plan } = cleanPlan({ from: "BOM", to: "Tokyo", depart: "2027-04-02", return: "2027-04-12", travellers: ["me", "kruti", "me"], priority: "cheapest", modes: ["air", "rocket"] }, { people: new Set(["me", "kruti"]), ref });
  assert.deepEqual([plan.title, plan.fromCode, plan.travellers, plan.modes, plan.priority], ["Tokyo 2027", "BOM", ["me", "kruti"], ["air"], "cheapest"]);
  assert.match(cleanPlan({ from: "BOM" }, { ref }).error, /Where do you want to go/);
  assert.match(cleanPlan({ from: "BOM", to: "DEL", depart: "2027-04-10", return: "2027-04-01" }, { ref }).error, /before the departure/);
  assert.match(cleanPlan({ from: "BOM", to: "DEL", travellers: ["bob"] }, { people: new Set(["me"]), ref }).error, /People/);
});

test("AI options are checked: real airports, connected legs; distances and times filled in", () => {
  const opts = tidyOptions([
    { title: "Via Singapore", legs: [{ mode: "air", from: "BOM", to: "SIN", carriers: ["Singapore Airlines"], duration: "5:35" }, { mode: "air", from: "SIN", to: "HND" }], priceBand: "₹45,000–60,000 pp (estimate)", pros: ["Good connection"] },
    { title: "Broken", legs: [{ mode: "air", from: "BOM", to: "SIN" }, { mode: "air", from: "DXB", to: "HND" }] },
    { title: "Made-up airport", legs: [{ mode: "air", from: "BOM", to: "ZZQ" }] },
    { title: "Direct", legs: [{ mode: "air", from: "bom", to: "nrt", duration: "9:30" }] },
  ], ref);
  assert.deepEqual(opts.map(o => o.title), ["Via Singapore", "Direct"]);
  const [via] = opts;
  assert.equal(via.legs[0].fromCity, "Mumbai"); assert.ok(via.legs[1].km > 5000);
  assert.match(via.legs[1].duration, /^\d+:\d{2}$/, "a missing duration is estimated");
  assert.ok(via.km > via.legs[0].km);
  assert.match(via.totalTime, /^\d+:\d{2}$/);
});

test("booking links carry the route and dates", () => {
  const [g, s] = bookingLinks({ mode: "air", from: "BOM", to: "NRT" }, { depart: "2027-04-02", ret: "2027-04-12" });
  assert.match(decodeURIComponent(g.href), /Flights from BOM to NRT on 2027-04-02 returning 2027-04-12/);
  assert.equal(s.href, "https://www.skyscanner.co.in/transport/flights/bom/nrt/270402/270412/");
  assert.equal(bookingLinks({ mode: "train", fromCity: "Mumbai", toCity: "Delhi" })[0].label, "IRCTC");
  assert.equal(bookingLinks({ mode: "bus", fromCity: "Mumbai", toCity: "Pune" })[0].href, "https://www.redbus.in/bus-tickets/mumbai-to-pune");
});

test("a plan's status follows the journeys logged against it", () => {
  const p = { title: "Tokyo 2027", chosen: -1, options: [] };
  assert.equal(planStatus(p, [], "2027-01-01").state, "idea");
  assert.equal(planStatus({ ...p, chosen: 0, options: [{}] }, [], "2027-01-01").state, "planned");
  const fl = [{ id: "a", trip: "Tokyo 2027", date: "2027-04-02" }, { id: "b", trip: "Tokyo 2027", date: "2027-04-12" }, { id: "c", trip: "Other", date: "2027-04-02" }];
  assert.deepEqual(planStatus(p, fl, "2027-03-01"), { state: "booked", journeys: ["a", "b"] });
  assert.equal(planStatus(p, fl, "2027-04-20").state, "travelled");
  assert.equal(planStatus(p, [{ ...fl[0], status: "cancelled" }], "2027-04-20").state, "idea");
});

test("advice: the AI is asked with the request and history, its answer checked and saved", async () => {
  const db = openDb(":memory:");
  let asked;
  const fake = { provider: "fake", model: "m", plan: async a => { asked = a; return { summary: "Fly direct.", tips: ["Book 6 weeks ahead"], options: [{ title: "Direct", legs: [{ mode: "air", from: "BOM", to: "NRT", carriers: ["Air India"], duration: "9:40" }], priceBand: "₹40,000–55,000 pp (estimate)" }, { title: "Bad", legs: [{ from: "XXX", to: "NRT" }] }] }; } };
  const svc = createService({ db, ref, makeAI: () => fake, aiEnv: { apiKey: "k" }, defaultPeople: "me:Anmol,kruti:Kruti" });
  svc.create({ date: "2025-01-05", from: "BOM", to: "DEL", flight: "AI101" });
  const p = svc.createPlan({ to: "Tokyo", depart: "2027-04-02", travellers: ["me", "kruti"], notes: "travelling with a child" });
  assert.equal(p.from, "BOM", "starts from home by default");
  const done = await svc.advisePlan(p.id);
  assert.deepEqual(asked.request.travellers, ["Anmol", "Kruti"]); assert.match(asked.history, /Air India/); assert.ok(asked.places.Tokyo.includes("NRT") || asked.places.Tokyo.includes("HND"));
  assert.deepEqual(done.options.map(o => o.title), ["Direct"]); assert.equal(done.summary, "Fly direct."); assert.equal(done.status.state, "idea");
  const chose = svc.updatePlan(p.id, { chosen: 0 }); assert.equal(chose.status.state, "planned");
  // log the booking: the journeys carry the plan's title, so the plan becomes booked
  const r = svc.addPlanBookings(p.id, [{ date: "2027-04-02", from: "BOM", to: "NRT", flight: "AI306" }]);
  assert.equal(r.plan.status.state, "booked"); assert.deepEqual(svc.all().find(f => f.id === r.ids[0]).travellers, ["me", "kruti"]);
  // renaming the plan carries the journey along
  const renamed = svc.updatePlan(p.id, { title: "Japan spring" });
  assert.equal(renamed.status.state, "booked"); assert.equal(svc.all().find(f => f.id === r.ids[0]).trip, "Japan spring");
  // a new destination clears the options
  assert.equal(svc.updatePlan(p.id, { to: "Seoul" }).options.length, 0);
  const empty = createService({ db, ref, makeAI: () => ({ ...fake, plan: async () => ({ options: [{ legs: [{ from: "QQQ", to: "NRT" }] }] }) }), aiEnv: { apiKey: "k" } });
  await assert.rejects(empty.advisePlan(p.id), /didn't check out/);
});

test("plans over the API: owner only, advice as a job", async () => {
  const token = "t".repeat(24);
  const { handler } = buildApp({ WANDER_DB: ":memory:", COOKIE_SECURE: "false", WANDER_PASSWORD: "pw", WANDER_API_TOKEN: token, PUBLIC_READ: "true" });
  const srv = createServer(handler); await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const cookie = (await fetch(`${base}/api/login`, { method: "POST", body: JSON.stringify({ password: "pw" }) })).headers.get("set-cookie").split(";")[0];
    assert.equal((await fetch(`${base}/api/plans`)).status, 401);
    assert.equal((await fetch(`${base}/api/plans`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
    const made = await fetch(`${base}/api/plans`, { method: "POST", headers: { cookie }, body: JSON.stringify({ from: "BOM", to: "London", depart: "2027-05-01" }) });
    assert.equal(made.status, 201);
    const p = await made.json();
    assert.match(p.id, /^p_[a-f0-9]{12}$/); assert.equal(p.title, "London 2027"); assert.equal(p.toCc, "GB");
    // no AI key here: asking for advice says so at once
    const adv = await fetch(`${base}/api/plans/${p.id}/advise`, { method: "POST", headers: { cookie }, body: "{}" });
    assert.equal(adv.status, 503); assert.match((await adv.json()).error, /AI features are off/);
    assert.equal((await (await fetch(`${base}/api/plans`, { headers: { cookie } })).json()).plans.length, 1);
    assert.equal((await fetch(`${base}/api/plans/${p.id}`, { method: "DELETE", headers: { cookie } })).status, 200);
  } finally { srv.close(); }
});

test("shared place names pick the likely one: London UK, not Ontario; airports already flown win", () => {
  assert.equal(resolvePlace("London", ref).cc, "GB");
  assert.equal(resolvePlace("London", ref).code, "LHR");
  assert.equal(resolvePlace("London, Canada", ref).cc, "CA");
  assert.equal(resolvePlace("Paris", ref).code, "CDG");
  assert.equal(resolvePlace("London", ref, new Set(["LGW"])).code, "LGW");
  assert.ok(["NRT", "HND"].includes(resolvePlace("Tokyo", ref).code));
});
