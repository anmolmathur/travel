import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createOpenAI, createAnthropic } from "../server/providers.js";
import { createGemini } from "../server/gemini.js";
import { createService } from "../server/service.js";
import { openDb } from "../server/db.js";
import { createRef } from "../public/lib/core.js";

const ref = createRef(JSON.parse(readFileSync(new URL("../public/data/ref.json", import.meta.url), "utf8")));
const PDF = { mimeType: "application/pdf", data: Buffer.from("%PDF-1.4 fake e-ticket").toString("base64") };
const answer = '[{"date":"2027-04-02","from":"BOM","to":"NRT","flight":"AI306"}]';

test("each AI provider receives a PDF in the form it reads", async () => {
  let body;
  const capture = reply => async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => reply }; };
  // Gemini: inline data, as for images
  await createGemini({ apiKey: "k", model: "m", fetchImpl: capture({ candidates: [{ content: { parts: [{ text: answer }] } }] }) }).extract({ image: PDF, today: "2027-01-01" });
  assert.deepEqual(body.contents[0].parts[1], { inlineData: PDF });
  // OpenAI-compatible: a file part
  await createOpenAI({ apiKey: "k", model: "m", fetchImpl: capture({ choices: [{ message: { content: answer } }] }) }).extract({ image: PDF, today: "2027-01-01" });
  const file = body.messages.at(-1).content.find(c => c.type !== "text");
  assert.deepEqual(file, { type: "file", file: { filename: "booking.pdf", file_data: `data:application/pdf;base64,${PDF.data}` } });
  // Anthropic: a document block
  await createAnthropic({ apiKey: "k", model: "claude-x", fetchImpl: capture({ content: [{ type: "text", text: answer }], stop_reason: "end_turn" }) }).extract({ image: PDF, today: "2027-01-01" });
  const doc = body.messages[0].content.find(c => c.type !== "text");
  assert.deepEqual(doc, { type: "document", source: { type: "base64", media_type: "application/pdf", data: PDF.data } });
});

test("Smart add accepts a PDF, still refuses other files", async () => {
  let seen;
  const svc = createService({ db: openDb(":memory:"), ref, makeAI: () => ({ extract: async a => { seen = a.image; return JSON.parse(answer); } }), aiEnv: { apiKey: "k" } });
  const rows = await svc.aiExtract({ image: `data:application/pdf;base64,${PDF.data}` });
  assert.equal(seen.mimeType, "application/pdf"); assert.equal(rows[0].to, "NRT"); assert.equal(rows[0].error, null);
  await assert.rejects(svc.aiExtract({ image: "data:text/html;base64,PGI+" }), /PDF, or a PNG/);
});
