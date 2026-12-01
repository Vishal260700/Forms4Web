import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { installationExamples } from "../../frontend/src/product/form-installation.js";

const script = readFileSync(new URL("../../frontend/public/client/upload.js", import.meta.url), "utf8");

class Element extends EventTarget {
  attributes = new Map();
  children = [];
  dataset = {};
  files = [];
  disabled = false;
  textContent = "";

  constructor(tag) { super(); this.tag = tag; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  after(element) { this.insertedAfter = element; }
  replaceChildren() { this.children = []; }
  matches(selector) { return selector === ":disabled" && this.disabled; }
  closest(selector) { return selector === "label" ? this.label : null; }
  focus() { this.focused = true; }
}

class Transfer {
  files = [];
  items = { add: file => this.files.push(file) };
}

function formInput(options = {}) {
  const input = new Element("input");
  Object.assign(input, { form: new Element("form"), label: new Element("label"), name: "attachment", accept: ".pdf,image/*", multiple: true, ...options });
  input.dataset = { forms4webMaxFiles: "2", forms4webMaxFileBytes: "8" };
  return input;
}

function run(inputs, DataTransfer = Transfer) {
  const document = { createElement: tag => new Element(tag), querySelectorAll: () => inputs };
  runInNewContext(script, { DataTransfer, document, Event, setTimeout });
}

function choose(input, files) {
  input.files = files;
  input.dispatchEvent(new Event("change"));
}

function drop(region, files) {
  const event = Object.assign(new Event("drop", { cancelable: true }), { dataTransfer: { types: ["Files"], files } });
  region.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

test("the hosted uploader keeps a form field’s committed files after invalid picks and provides a keyboard-accessible removal", async () => {
  const input = formInput();
  const other = formInput({ name: "photo", accept: ".png", multiple: false, required: true });
  const pdf = new File(["pdf"], "<img>.PDF", { type: "application/pdf" });
  const photo = new File(["img"], "picture.png", { type: "image/png" });
  run([input, other]);
  const region = input.label.insertedAfter;
  const [hint, list, status] = region.children;
  assert.match(hint.textContent, /drop files/);
  assert.equal(status.attributes.get("role"), "status");
  run([input, other]);
  assert.equal(input.label.insertedAfter, region);

  choose(input, [pdf]);
  drop(region, [photo]);
  assert.deepEqual(input.files, [pdf, photo]);
  assert.equal(list.children[0].textContent, "<img>.PDF");
  drop(region, [photo]);
  assert.equal(status.textContent, "Choose up to 2 files.");
  assert.deepEqual(input.files, [pdf, photo]);
  assert.deepEqual(other.files, []);

  const remove = list.children[0].children[0];
  assert.equal(remove.type, "button");
  assert.equal(remove.attributes.get("aria-label"), "Remove <img>.PDF");
  remove.dispatchEvent(new Event("click"));
  assert.equal(input.focused, true);
  assert.deepEqual(input.files, [photo]);
  choose(input, [new File(["bad"], "sample.txt", { type: "text/plain" })]);
  assert.match(status.textContent, /unsupported file type/);
  choose(input, [new File(["oversized"], "large.pdf")]);
  assert.match(status.textContent, /exceeds the file size limit/);
  assert.deepEqual(input.files, [photo]);

  drop(other.label.insertedAfter, [photo]);
  assert.deepEqual(other.files, [photo]);
  assert.equal(other.required, true);
  input.disabled = true;
  drop(region, [pdf]);
  assert.deepEqual(input.files, [photo]);
  input.form.dispatchEvent(new Event("reset"));
  input.files = [];
  await wait(0);
  assert.equal(list.hidden, true);
  assert.equal(status.textContent, "");
});

test("without a script-assignable file list, the uploader preserves the native input and validation", () => {
  const input = formInput({ required: true, setCustomValidity(message) { this.validationMessage = message; } });
  run([input], null);
  const [status] = input.label.insertedAfter.children;
  const oversized = new File(["oversized"], "large.pdf");
  choose(input, [oversized]);
  assert.deepEqual(input.files, [oversized]);
  assert.match(input.validationMessage, /exceeds the file size limit/);
  assert.equal(status.textContent, input.validationMessage);
  choose(input, [new File(["pdf"], "valid.pdf")]);
  assert.equal(input.validationMessage, "");
  assert.equal(input.required, true);
});

test("the generated uploader uses the public asset with plan limits, multipart and CAPTCHA", () => {
  const origin = "https://forms.example.test";
  const { upload, html } = installationExamples({ accessKey: "public-form", captchaProvider: "turnstile", captchaSiteKey: "site-key" },
    true, origin, { maxFiles: 3, maxFileBytes: 10_000_000 }, { keyInAction: true });
  assert.match(upload, /<script src="https:\/\/forms\.example\.test\/client\/upload\.js" defer><\/script>/);
  assert.match(upload, /action="https:\/\/forms\.example\.test\/api\/submit\/public-form" method="post" enctype="multipart\/form-data"/);
  assert.match(upload, /data-forms4web-max-files="3" data-forms4web-max-file-bytes="10000000"/);
  assert.match(upload, /class="cf-turnstile" data-sitekey="site-key"/);
  assert.doesNotMatch(html, /\/client\/upload\.js/);
});
