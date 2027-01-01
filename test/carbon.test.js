import { test } from "node:test";
import assert from "node:assert/strict";
import { co2Kg, fmtCo2, haul, treeYears } from "../public/lib/carbon.js";

test("flights use the DESNZ band and cabin, with 8% added to the distance", () => {
  assert.equal(haul(400), "domestic"); assert.equal(haul(1200), "short"); assert.equal(haul(7200), "long");
  assert.equal(co2Kg({ mode: "air", km: 1000 }), Math.round(1000 * 1.08 * 0.151));
  assert.equal(co2Kg({ mode: "air", km: 7200, cabin: "business" }), Math.round(7200 * 1.08 * 0.429));
  assert.ok(co2Kg({ mode: "air", km: 7200, cabin: "business" }) > 2.5 * co2Kg({ mode: "air", km: 7200 }));
  assert.equal(co2Kg({ mode: "air", km: 7200, cabin: "nonsense" }), co2Kg({ mode: "air", km: 7200 }));
});

test("trains, buses and ferries per person; a car is shared by everyone in it", () => {
  assert.equal(co2Kg({ mode: "train", km: 476 }), Math.round(476 * 0.035));
  assert.ok(co2Kg({ mode: "train", km: 476 }) < co2Kg({ mode: "air", km: 476 / 1.2 }) / 5);
  assert.equal(co2Kg({ mode: "car", km: 300, people: 3 }), Math.round(300 * 0.166 / 3));
  assert.equal(co2Kg({ mode: "car", km: 300, people: 0 }), Math.round(300 * 0.166));
  assert.equal(co2Kg({ mode: "bus", km: 0 }), 0);
});

test("formatting", () => {
  assert.equal(fmtCo2(312), "312 kg"); assert.equal(fmtCo2(4260), "4.3 t"); assert.equal(fmtCo2(38200), "38 t"); assert.equal(fmtCo2(-5), "0 kg");
  assert.equal(treeYears(210), 10);
});
