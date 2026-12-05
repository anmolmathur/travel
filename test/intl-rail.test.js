import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanRail, legLinks } from "../public/lib/rail.js";
import { createService } from "../server/service.js";
import { openDb } from "../server/db.js";
import { createRef, normalize, validate } from "../public/lib/core.js";

const ref = createRef(JSON.parse(readFileSync(new URL("../public/data/ref.json", import.meta.url), "utf8")));
// A made-up sample leg, shaped like a Spanish high-speed train ticket.
const leg = { mode: "train", date: "2027-04-04", time: "15:00", from: "MAD", to: "SVQ", flight: "02156", operator: "Renfe", pnr: "ABC123",
  rail: { intl: true, trainName: "AVLO", fare: "Básica", fromName: "Madrid Puerta de Atocha", toName: "Sevilla Santa Justa", arr: "17:55",
    passengers: [{ coach: "8", berth: "10D" }, { coach: "8", berth: "10C" }] } };

test("a train abroad keeps station names and fare class, and no Indian fields", () => {
  const r = cleanRail({ ...leg.rail, cls: "Básica", quota: "XX" });
  assert.equal(r.intl, true); assert.equal(r.fromName, "Madrid Puerta de Atocha"); assert.equal(r.fare, "Básica");
  assert.equal(r.cls, undefined); assert.equal(r.quota, undefined);
  const f = normalize(leg, ref);
  assert.equal(validate(f, ref), ""); assert.equal(f.rail.toName, "Sevilla Santa Justa"); assert.equal(f.pnr, "ABC123");
});

test("a train abroad gets no Indian Railways links (no PNR enquiry, 139, ConfirmTkt or NTES)", () => {
  const links = legLinks(leg).map(l => l.label + " " + (l.href || ""));
  assert.ok(links.length > 0);
  assert.ok(links.every(l => !/indianrail|confirmtkt|139|NTES/i.test(l)), links.join("\n"));
  assert.ok(legLinks({ ...leg, rail: undefined, pnr: "1234567890" }).some(l => /confirmtkt/.test(l.href || "")));
});

test("Smart add runs as a polled job, so a slow PDF read can't hit a proxy timeout", async () => {
  let release;
  const svc = createService({ db: openDb(":memory:"), ref, aiEnv: { apiKey: "k" },
    makeAI: () => ({ extract: () => new Promise(r => { release = () => r([leg]); }) }) });
  const { job } = svc.startExtract({ text: "made-up ticket text" });
  assert.equal(svc.extractJob(job).state, "working");
  release(); await new Promise(r => setTimeout(r, 10));
  const done = svc.extractJob(job);
  assert.equal(done.state, "done"); assert.equal(done.flights[0].rail.intl, true); assert.equal(done.flights[0].error, null);
  assert.throws(() => svc.startExtract({}), /Send booking text/);
  assert.throws(() => svc.extractJob("0".repeat(18)), /expired/);
});
