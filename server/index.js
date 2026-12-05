import { createServer } from "node:http";
import { readFileSync, existsSync, statSync, createReadStream } from "node:fs";
import { join, extname, normalize as normPath, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRef } from "../public/lib/core.js";
import { openDb } from "./db.js";
import { createAuth } from "./auth.js";
import { createAeroDataBox } from "./lookup.js";
import { createService, InputError } from "./service.js";
import { createConfirmTkt } from "./confirmtkt.js";
import { handleMcp } from "./mcp.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8" };
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://pics.avs.io https://flagcdn.com", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join("; ");

/** The build's git commit when the image sets one, else a fingerprint of the app's own files. */
function appVersion(env) {
  if (env.WANDER_VERSION && env.WANDER_VERSION !== "dev") return env.WANDER_VERSION.slice(0, 7);
  const h = createHash("sha1");
  for (const f of ["index.html", "app.js", "app.css", "globe.js", "sw.js", ...readdirSync(join(PUBLIC, "lib")).map(x => "lib/" + x)]) {
    try { h.update(readFileSync(join(PUBLIC, f))); } catch { /* missing file: skip */ }
  }
  return "files-" + h.digest("hex").slice(0, 7);
}

export function buildApp(env = process.env) {
  const version = appVersion(env);
  const ref = createRef(JSON.parse(readFileSync(join(PUBLIC, "data", "ref.json"), "utf8")));
  const db = openDb(env.WANDER_DB || join(ROOT, "data", "wander.db"));
  const aiEnv = { provider: "gemini", apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || "gemini-flash-latest", smartModel: env.GEMINI_MODEL_SMART || env.GEMINI_MODEL || "gemini-flash-latest" };
  const lookupProvider = createAeroDataBox({ apiKey: env.AERODATABOX_API_KEY });
  const service = createService({ db, ref, aiEnv, searchEnv: env.SEARXNG_URL || "", lookupProvider, defaultPeople: env.WANDER_PEOPLE || "",
    // CONFIRMTKT_BASE only points tests at a stand-in; unset, it's www.confirmtkt.com.
    chanceProvider: createConfirmTkt({ base: env.CONFIRMTKT_BASE || undefined }) });
  const auth = createAuth({
    password: env.WANDER_PASSWORD, apiToken: env.WANDER_API_TOKEN, secret: env.SESSION_SECRET,
    publicRead: env.PUBLIC_READ === "true", secureCookie: env.COOKIE_SECURE !== "false",
  });

  const send = (res, status, body, headers = {}) => {
    const isStr = typeof body === "string";
    res.writeHead(status, { "content-type": isStr ? "text/plain; charset=utf-8" : "application/json", "cache-control": "no-store", ...headers });
    res.end(isStr ? body : JSON.stringify(body));
  };
  const readBody = (req, limit) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(new InputError("That upload is too large.", 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
  const readJSON = async (req, limit = 256 * 1024) => {
    const t = await readBody(req, limit);
    try { return t ? JSON.parse(t) : {}; } catch { throw new InputError("The request body isn't valid JSON."); }
  };

  function serveStatic(req, res, path) {
    let p = decodeURIComponent(path);
    if (p === "/" || !extname(p)) p = "/index.html";
    const file = normPath(join(PUBLIC, p));
    if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, "Not found");
    const ext = extname(file), st = statSync(file);
    const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "") && [".js", ".css", ".json", ".html", ".svg"].includes(ext);
    // The app's own files are revalidated on every load (a cheap 304 when unchanged), so a deploy never leaves the
    // browser or a CDN running old JavaScript against a new page. Only the pinned third-party libraries are cached.
    const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${gz ? "-gz" : ""}"`;
    const headers = {
      "content-type": TYPES[ext] || "application/octet-stream",
      "cache-control": p.startsWith("/vendor/") ? "public, max-age=604800" : "no-cache",
      etag, vary: "accept-encoding",
      "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
    };
    if ((req.headers["if-none-match"] || "").split(/,\s*/).includes(etag)) { res.writeHead(304, headers); return res.end(); }
    if (gz) headers["content-encoding"] = "gzip";
    res.writeHead(200, headers);
    const stream = createReadStream(file);
    (gz ? stream.pipe(createGzip()) : stream).pipe(res);
  }

  async function api(req, res, url) {
    const path = url.pathname, method = req.method;
    const who = auth.who(req);
    const canRead = Boolean(who), canWrite = who === "owner" || who === "agent";
    const needRead = () => { if (!canRead) throw new InputError("Sign in to see this logbook.", 401); };
    const needWrite = () => { if (!canWrite) throw new InputError(who ? "This view is read-only. Sign in to make changes." : "Sign in first.", 401); };

    if (path === "/api/me") return send(res, 200, { who, canRead, canWrite, authEnabled: auth.enabled, version, features: { ...service.features, visas: who === "owner" } });
    if (path === "/api/login" && method === "POST") {
      const { password } = await readJSON(req, 4096);
      const r = auth.tryLogin(req, password);
      if (r.retryAfter) return send(res, 429, { error: `Too many attempts. Try again in ${r.retryAfter} seconds.` });
      if (!r.ok) return send(res, 401, { error: "That password isn't right." });
      return send(res, 200, { ok: true }, { "set-cookie": r.cookie });
    }
    if (path === "/api/logout" && method === "POST") return send(res, 200, { ok: true }, { "set-cookie": auth.clearCookie() });

    const m = path.match(/^\/api\/flights\/([A-Za-z0-9_\-.~:@+]{1,200})$/);
    if (path === "/api/flights" && method === "GET") { needRead(); return send(res, 200, { flights: service.all() }); }
    if (path === "/api/flights" && method === "POST") { needWrite(); return send(res, 201, service.create(await readJSON(req), who === "agent" ? "agent" : "manual")); }
    if (m && method === "PUT") { needWrite(); return send(res, 200, service.replace(m[1], await readJSON(req))); }
    if (m && method === "PATCH") { needWrite(); return send(res, 200, service.patch(m[1], await readJSON(req))); }
    if (m && method === "DELETE") { needWrite(); return send(res, 200, service.remove(m[1])); }
    const cm = path.match(/^\/api\/flights\/([A-Za-z0-9_\-.~:@+]{1,200})\/chance$/);
    if (cm && method === "POST") { needWrite(); return send(res, 200, await service.trainChance(cm[1], { force: url.searchParams.get("force") === "1" })); }
    if (path === "/api/airports/replace" && method === "POST") { needWrite(); const b = await readJSON(req); return send(res, 200, service.replaceAirport(b.from, b.to, b.ids)); }
    if (path === "/api/import" && method === "POST") { needWrite(); return send(res, 200, service.importCSV(await readBody(req, 5 * 1024 * 1024))); }
    if (path === "/api/export.csv") {
      needRead();
      return send(res, 200, service.exportCSV(), { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="wander-flights-${new Date().toISOString().slice(0, 10)}.csv"` });
    }
    if (path === "/api/stats") { needRead(); return send(res, 200, service.stats(url.searchParams.get("year") || undefined, url.searchParams.get("person") || "me")); }
    if (path === "/api/trips") { needRead(); return send(res, 200, service.trips(url.searchParams.get("person") || "me")); }
    if (path === "/api/people" && method === "GET") { needRead(); return send(res, 200, { people: service.people() }); }
    if (path === "/api/people" && method === "PUT") { needWrite(); return send(res, 200, { people: service.setPeople((await readJSON(req)).people) }); }
    if (path === "/api/flights/travellers" && method === "POST") { needWrite(); const b = await readJSON(req); return send(res, 200, service.setTravellers(b.ids, b)); }
    if (path === "/api/review") { needRead(); return send(res, 200, service.reviewQueue()); }
    if (path === "/api/lookup") { needWrite(); return send(res, 200, { results: await service.lookup(url.searchParams.get("flight"), url.searchParams.get("date")) }); }

    // AI settings hold an API key: only the signed-in owner may read or change them (not agents, not public viewers).
    const needOwner = () => { if (who !== "owner") throw new InputError("Only the owner can change AI settings. Sign in first.", 401); };
    if (path === "/api/ai/settings" && method === "GET") { needOwner(); return send(res, 200, service.aiSettings()); }
    if (path === "/api/ai/settings" && method === "PUT") { needOwner(); return send(res, 200, service.setAISettings(await readJSON(req, 8192))); }
    if (path === "/api/ai/models" && method === "POST") { needOwner(); return send(res, 200, await service.aiModels(await readJSON(req, 8192))); }
    // Visas hold passport details: the signed-in owner only. Not agents (MCP), not public viewers.
    const needVisaOwner = () => { if (who !== "owner") throw new InputError("Only the owner can see this. Sign in first.", 401); };
    const vm = path.match(/^\/api\/visas\/(v_[a-f0-9]{12})(\/photo)?$/);
    // Trip plans are future travel: the signed-in owner only.
    const pm = path.match(/^\/api\/plans\/(p_[a-f0-9]{12})(\/advise|\/bookings)?$/);
    if (path === "/api/plans" && method === "GET") { needVisaOwner(); return send(res, 200, { plans: service.plans() }); }
    if (path === "/api/plans" && method === "POST") { needVisaOwner(); return send(res, 201, service.createPlan(await readJSON(req, 16 * 1024))); }
    if (pm && !pm[2] && method === "PUT") { needVisaOwner(); return send(res, 200, service.updatePlan(pm[1], await readJSON(req, 16 * 1024))); }
    if (pm && !pm[2] && method === "DELETE") { needVisaOwner(); return send(res, 200, service.removePlan(pm[1])); }
    if (pm && pm[2] === "/advise" && method === "POST") { needVisaOwner(); return send(res, 202, service.startPlanAdvice(pm[1], await readJSON(req, 4096))); }
    if (pm && pm[2] === "/bookings" && method === "POST") { needVisaOwner(); return send(res, 201, service.addPlanBookings(pm[1], (await readJSON(req, 256 * 1024)).flights)); }
    const pj = path.match(/^\/api\/plans\/advise\/([a-f0-9]{18})$/);
    if (pj && method === "GET") { needVisaOwner(); return send(res, 200, service.jobStatus(pj[1], "That plan request has expired. Ask again.")); }
    if (path === "/api/visas" && method === "GET") { needVisaOwner(); return send(res, 200, { visas: service.visas() }); }
    if (path === "/api/visas/export.xlsx" && method === "GET") {
      needVisaOwner(); const file = service.visasXlsx();
      res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-length": file.length, "cache-control": "no-store",
        "content-disposition": `attachment; filename="wander-visas-${new Date().toISOString().slice(0, 10)}.xlsx"`, "x-content-type-options": "nosniff" });
      return res.end(file);
    }
    if (path === "/api/visas" && method === "POST") { needVisaOwner(); return send(res, 201, service.createVisa(await readJSON(req, 10 * 1024 * 1024))); }
    if (path === "/api/visas/read" && method === "POST") { needVisaOwner(); return send(res, 200, await service.aiVisa(await readJSON(req, 12 * 1024 * 1024))); }
    // The app starts a read and polls for it, so no single request has to outlast a proxy's timeout.
    if (path === "/api/visas/read/start" && method === "POST") { needVisaOwner(); return send(res, 202, service.startVisaRead(await readJSON(req, 12 * 1024 * 1024))); }
    const rj = path.match(/^\/api\/visas\/read\/([a-f0-9]{18})$/);
    if (rj && method === "GET") { needVisaOwner(); return send(res, 200, service.visaReadJob(rj[1])); }
    if (vm && vm[2] && method === "GET") {
      needVisaOwner(); const p = service.visaPhoto(vm[1]);
      res.writeHead(200, { "content-type": p.mime, "content-length": p.data.length, "cache-control": "private, no-cache", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" });
      return res.end(p.data);
    }
    if (vm && !vm[2] && method === "PUT") { needVisaOwner(); return send(res, 200, service.updateVisa(vm[1], await readJSON(req, 10 * 1024 * 1024))); }
    if (vm && !vm[2] && method === "DELETE") { needVisaOwner(); return send(res, 200, service.removeVisa(vm[1])); }
    if (path === "/api/search/settings" && method === "GET") { needOwner(); return send(res, 200, service.searchSettings()); }
    if (path === "/api/search/settings" && method === "PUT") { needOwner(); return send(res, 200, service.setSearchSettings(await readJSON(req, 4096))); }
    if (path === "/api/search" && method === "GET") { needWrite(); return send(res, 200, await service.webSearch(url.searchParams.get("q"))); }
    if (path === "/api/search/test" && method === "POST") { needOwner(); const b = await readJSON(req, 4096); return send(res, 200, await service.webSearch("indian railways", b.url)); }
    if (path === "/api/ai/digest" && method === "POST") { needWrite(); return send(res, 200, await service.aiDigest(await readJSON(req, 64 * 1024))); }
    if (path === "/api/ai/status") { if (who !== "owner" && who !== "agent") throw new InputError("Sign in first.", 401); return send(res, 200, await service.aiStatus()); }
    // Smart add starts a read and polls for it (PDFs can take longer than a proxy waits for one request).
    if (path === "/api/ai/extract/start" && method === "POST") { needWrite(); return send(res, 202, service.startExtract(await readJSON(req, 12 * 1024 * 1024))); }
    const xj = path.match(/^\/api\/ai\/extract\/([a-f0-9]{18})$/);
    if (xj && method === "GET") { needWrite(); return send(res, 200, service.extractJob(xj[1])); }
    if (path === "/api/ai/extract" && method === "POST") { needWrite(); return send(res, 200, { flights: await service.aiExtract(await readJSON(req, 12 * 1024 * 1024)) }); }
    if (path === "/api/ai/ask" && method === "POST") { needRead(); if (who === "public") throw new InputError("Sign in to ask questions.", 401); return send(res, 200, { answer: await service.aiAsk((await readJSON(req)).question) }); }
    if (path === "/api/ai/story" && method === "POST") { needRead(); if (who === "public") throw new InputError("Sign in to write a recap.", 401); return send(res, 200, await service.aiStory((await readJSON(req)).year)); }
    if (path === "/api/ai/trips" && method === "POST") { needWrite(); return send(res, 200, await service.aiNameTrips((await readJSON(req)).person || "me")); }
    if (path === "/api/ai/next" && method === "POST") { needRead(); if (who === "public") throw new InputError("Sign in for suggestions.", 401); return send(res, 200, { ideas: await service.aiWhereNext() }); }
    return send(res, 404, { error: "Unknown endpoint." });
  }

  async function mcp(req, res, pathToken) {
    const who = auth.who(req, pathToken);
    if (who !== "owner" && who !== "agent") return send(res, 401, { error: "Send WANDER_API_TOKEN as a bearer token." }, { "www-authenticate": "Bearer" });
    if (req.method === "GET") return send(res, 405, { error: "This MCP server answers POST requests only." }, { allow: "POST" });
    if (req.method === "DELETE") return send(res, 200, { ok: true });
    if (req.method !== "POST") return send(res, 405, { error: "Use POST." });
    const body = await readJSON(req, 1024 * 1024);
    const batch = Array.isArray(body) ? body : [body];
    const out = [];
    for (const msg of batch) { const r = await handleMcp(msg, { service, canWrite: true }); if (r) out.push(r); }
    if (!out.length) { res.writeHead(202); return res.end(); }
    return send(res, 200, Array.isArray(body) ? out : out[0]);
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
      if (url.pathname === "/healthz") return send(res, 200, { ok: true, version });
      if (url.pathname.startsWith("/api/")) return await api(req, res, url);
      const mm = url.pathname.match(/^\/mcp(?:\/([A-Za-z0-9_\-]{16,200}))?\/?$/);
      if (mm) return await mcp(req, res, mm[1]);
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
      return serveStatic(req, res, url.pathname);
    } catch (e) {
      const status = e.status || 500;
      const known = Boolean(e.status); // errors raised on purpose carry a status and a readable message
      if (status >= 500 || status === 429) console.error(`${req.method} ${url.pathname} -> ${status}:`, known ? e.message : e);
      if (!res.headersSent) send(res, status, { error: known ? e.message : "Something went wrong on the server." });
    }
  };
  return { handler, service, db };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const { handler } = buildApp();
  if (!process.env.WANDER_PASSWORD) console.warn("WANDER_PASSWORD is not set: anyone who can reach this server can edit the logbook.");
  const server = createServer(handler);
  // Keep idle connections open longer than the proxy in front (cloudflared keeps them 90 s). With Node's 5-second
  // default, the proxy can reuse a socket at the moment Node closes it, and the visitor sees a bare 502.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  server.listen(port, () => console.log(`Wander listening on :${port}`));
  // A stray rejection should be logged, not take the whole server down mid-request.
  process.on("unhandledRejection", e => console.error("Unhandled rejection:", e));
}
