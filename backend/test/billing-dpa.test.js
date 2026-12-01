import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AnnotationFlags, PDFDocument, PDFName } from "pdf-lib";
import { loadConfig } from "../src/config.js";
import { createProcessingAgreement } from "../src/processing-agreement.js";
import { createApp } from "../src/server.js";

const downloadRoute = "/billing/dpa";

function samplePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> >>",
  ];
  let body = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(body.length).padStart(10, "0")} 00000 n \n`);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(body + `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n` +
    `<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`, "latin1");
}

async function setup(t, path, dateField) {
  const config = loadConfig({ NODE_ENV: "test", DATA_PATH: ":memory:", DPA_PDF_PATH: path, DPA_DOWNLOAD_DATE_FIELD: dateField });
  const application = createApp(config);
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await application.stop();
  });
  const origin = `http://127.0.0.1:${server.address().port}/api`;
  const email = "dpa-download@example.test";
  const request = (route, body) => fetch(origin + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const challenge = await request("/auth/request", { email });
  assert.equal(challenge.status, 200);
  const verified = await request("/auth/verify", { email, code: (await challenge.json()).devCode });
  assert.equal(verified.status, 200);
  const cookie = verified.headers.get("set-cookie").split(";")[0];
  assert.ok(cookie);
  async function capabilities() {
    const response = await fetch(origin + "/me", { headers: { cookie } });
    assert.equal(response.status, 200);
    return (await response.json()).capabilities;
  }
  return { capabilities, available: async () => (await capabilities()).dpaDownload,
    download: (signedIn = true) => fetch(origin + downloadRoute, { headers: signedIn ? { cookie } : {} }) };
}

test("the agreement capability and download both require a readable file", async t => {
  const directory = await mkdtemp(join(tmpdir(), "forms4web-dpa-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = join(directory, "folder.pdf");
  const missing = join(directory, "missing.pdf");
  const file = join(directory, "agreement.pdf");
  await mkdir(folder);
  const bytes = samplePdf();
  await writeFile(file, bytes);

  for (const [description, path] of [["unset", undefined], ["absent", missing], ["directory", folder]]) {
    await t.test(description, async child => {
      const server = await setup(child, path);
      assert.equal(await server.available(), false);
      const response = await server.download();
      assert.equal(response.status, 404);
      assert.match((await response.json()).error, /processing agreement PDF/i);
    });
  }

  await t.test("unchanged bytes and safe failure if the file disappears", async child => {
    const server = await setup(child, file);
    assert.equal((await server.download(false)).status, 401);
    assert.equal(await server.available(), true);
    const response = await server.download();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/pdf\b/);
    assert.match(response.headers.get("content-disposition"), /^attachment; filename=("?)forms4web-data-processing-agreement\.pdf\1$/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.deepEqual(await readFile(file), bytes);

    await rename(file, join(directory, "offline.pdf"));
    const gone = await server.download();
    assert.equal(gone.status, 404);
    assert.deepEqual(await gone.json(), { error: "The processing agreement PDF is temporarily unavailable." });
    assert.equal(await server.available(), false);
  });
});

test("the approved template can date a download and a certified agreement falls back to its exact bytes", async t => {
  const directory = await mkdtemp(join(tmpdir(), "forms4web-dpa-dated-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "approved-template.pdf");
  const template = await PDFDocument.create();
  const page = template.addPage();
  const form = template.getForm();
  const dateField = form.createTextField("download_date");
  dateField.addToPage(page, { x: 36, y: 700, width: 120, height: 18 });
  const preserved = form.createTextField("reference");
  preserved.setText("Fixture agreement");
  preserved.addToPage(page, { x: 36, y: 660, width: 120, height: 18 });
  const original = Buffer.from(await template.save());
  await writeFile(file, original);

  const server = await setup(t, file, "download_date");
  assert.equal((await server.download(false)).status, 401);
  assert.equal((await server.capabilities()).dpaDated, true);
  assert.equal(await server.available(), true);
  const response = await server.download();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type"), /^application\/pdf\b/);
  const filenameDate = response.headers.get("content-disposition").match(/agreement-(\d{4}-\d{2}-\d{2})\.pdf/)[1];
  assert.equal(filenameDate, new Date(response.headers.get("date")).toISOString().slice(0, 10));
  const dated = await PDFDocument.load(await response.arrayBuffer());
  assert.equal(dated.getForm().getTextField("download_date").getText(), filenameDate);
  assert.equal(dated.getForm().getTextField("download_date").isReadOnly(), true);
  assert.equal(dated.getForm().getTextField("download_date").acroField.getWidgets()[0].hasFlag(AnnotationFlags.Print), true);
  assert.equal(dated.getForm().getTextField("reference").getText(), "Fixture agreement");
  assert.deepEqual(await readFile(file), original);

  let time = Date.parse("2026-12-01T23:59:59Z");
  const find = createProcessingAgreement({ DPA_PDF_PATH: file, DPA_DOWNLOAD_DATE_FIELD: "download_date" }, () => time);
  assert.equal((await find()).date, "2026-12-01");
  time += 1000;
  assert.equal((await find()).date, "2026-12-02");

  const hidden = await PDFDocument.load(original);
  hidden.getForm().getTextField("download_date").acroField.getWidgets()[0].setFlag(AnnotationFlags.Hidden);
  await writeFile(file, await hidden.save());
  assert.equal(await server.available(), false);
  assert.equal((await server.download()).status, 404);

  // This synthetic marker stands in for a document certification signature.
  template.catalog.set(PDFName.of("Perms"), template.context.obj({ DocMDP: template.context.obj({ Type: "Sig" }) }));
  const certified = Buffer.from(await template.save());
  const replacement = join(directory, "certified.pdf");
  await writeFile(replacement, certified);
  await rename(replacement, file);
  assert.equal((await server.capabilities()).dpaDated, false);
  assert.equal(await server.available(), true);
  const unchanged = await server.download();
  assert.match(unchanged.headers.get("content-disposition"), /forms4web-data-processing-agreement\.pdf/);
  assert.deepEqual(Buffer.from(await unchanged.arrayBuffer()), certified);

  await writeFile(file, samplePdf());
  assert.equal(await server.available(), false);
  assert.equal((await server.download()).status, 404);
});
