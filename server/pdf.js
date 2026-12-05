// Getting a ticket PDF into a form every AI provider reads. Many booking PDFs (Renfe/Trainline, some airlines) are
// encrypted with an owner password: they open and print without one, but AI services refuse them. qpdf removes that
// lock, and pdftotext pulls the words out so the AI has the text even when it can't open the file at all.
// Both tools come from the Docker image (apk add qpdf poppler-utils); without them the PDF is passed on unchanged.
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (cmd, args, timeout = 15000) => new Promise(resolve => {
  execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve({ code: err ? (err.code ?? 1) : 0, missing: err?.code === "ENOENT", stdout: String(stdout || "") }));
});

/** True when the PDF's trailer carries an /Encrypt dictionary. */
export const isEncrypted = buf => /\/Encrypt\b/.test(buf.toString("latin1"));

/**
 * Returns { data: base64 PDF (decrypted when possible), text: the PDF's words or "", encrypted, unlocked }.
 * Never throws: a PDF that can't be unlocked or read still goes to the AI as it came.
 */
export async function preparePdf(base64, { runImpl = run } = {}) {
  const buf = Buffer.from(base64, "base64");
  const encrypted = isEncrypted(buf);
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), "wander-pdf-"));
    const src = join(dir, "in.pdf"), out = join(dir, "out.pdf");
    await writeFile(src, buf);
    let file = src, unlocked = false;
    if (encrypted) {
      // Exit code 3 means "done, with warnings", which is fine.
      const r = await runImpl("qpdf", ["--decrypt", src, out]);
      if (r.code === 0 || r.code === 3) { file = out; unlocked = true; }
    }
    const t = await runImpl("pdftotext", ["-layout", "-enc", "UTF-8", "-l", "12", file, "-"]);
    const text = t.code === 0 ? t.stdout.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 20000) : "";
    return { data: unlocked ? (await readFile(out)).toString("base64") : base64, text, encrypted, unlocked };
  } catch {
    return { data: base64, text: "", encrypted, unlocked: false };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
