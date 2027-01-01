// Carbon: an estimate of each traveller's greenhouse-gas share of a journey, in kg CO2e (carbon dioxide equivalent).
// Factors are the UK government's (DESNZ) 2024 conversion factors for business travel, per passenger-km. Flights include
// the radiative-forcing uplift (high-altitude effects beyond CO2) and, as DESNZ advises, 8% on top of the great-circle
// distance for real routings. It is an estimate: aircraft, load factor and fuel all vary. Pure; shared by every screen.

// Flights by haul and cabin. DESNZ has no separate first-class factor for short haul, so it uses business there.
const AIR = {
  domestic: { economy: 0.246, premium: 0.246, business: 0.246, first: 0.246 }, // under 500 km
  short: { economy: 0.151, premium: 0.227, business: 0.227, first: 0.227 }, // under 3,700 km
  long: { economy: 0.148, premium: 0.237, business: 0.429, first: 0.592 },
};
const GROUND = { train: 0.035, bus: 0.027, ferry: 0.019 }; // per passenger-km
const CAR = 0.166; // per car-km (an average car, fuel unknown), shared by everyone in it
export const TREE_KG_YEAR = 21; // what one mature tree takes up in a year, roughly

/** Which flight band a distance falls in. */
export const haul = km => (km < 500 ? "domestic" : km < 3700 ? "short" : "long");

/**
 * One traveller's share of a journey, in kg CO2e (rounded). leg: { mode, km, cabin, people }.
 * km is the distance Wander shows (great circle for flights; ground legs already include their winding).
 */
export function co2Kg({ mode = "air", km = 0, cabin = "economy", people = 1 } = {}) {
  const d = Math.max(0, Number(km) || 0);
  if (!d) return 0;
  if (mode === "air") { const band = AIR[haul(d)]; return Math.round(d * 1.08 * (band[cabin] ?? band.economy)); }
  if (mode === "car") return Math.round((d * CAR) / Math.max(1, Number(people) || 1));
  return Math.round(d * (GROUND[mode] ?? GROUND.train));
}

/** 312 -> "312 kg", 4260 -> "4.3 t", 38200 -> "38 t". */
export function fmtCo2(kg) {
  const n = Math.max(0, Math.round(kg || 0));
  if (n < 1000) return `${n} kg`;
  const t = n / 1000;
  return `${t < 10 ? t.toFixed(1) : Math.round(t).toLocaleString("en-IN")} t`;
}

/** How many trees would take a year to absorb it. */
export const treeYears = kg => Math.max(0, Math.round((kg || 0) / TREE_KG_YEAR));
