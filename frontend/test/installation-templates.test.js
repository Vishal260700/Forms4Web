import assert from 'node:assert/strict';
import test from 'node:test';
import { Script } from 'node:vm';
import { templates } from '../src/content/catalog.js';
import { captchaWidgets, exampleAccessKey, exampleFormOrigin, savedTemplateExample } from '../src/product/form-installation.js';

const origin = 'https://api.example.test';
const accessKey = 'fixture-access-key';
const siteKey = 'fixture-site-key';
const limits = { maxFiles: 3, maxFileBytes: 10_000_000 };

function fields(markup) {
  return [...markup.matchAll(/<(?:input|textarea|select)\b[^>]*\bname="([^"]+)"/g)].map(([, name]) => name)
    .filter(name => name !== 'access_key' && name !== 'g-recaptcha-response');
}

test('each saved template keeps its fields and uses exactly one key placement with each CAPTCHA provider', () => {
  for (const template of templates) {
    for (const captchaProvider of ['none', ...Object.keys(captchaWidgets)]) {
      for (const keyInAction of [false, true]) {
        const options = { keyInAction };
        const form = { accessKey, captchaProvider, captchaSiteKey: siteKey };
        const source = savedTemplateExample(template, form, origin, limits, options);
        const label = `${template.slug}, ${captchaProvider}, ${keyInAction ? 'action' : 'hidden field'}`;
        assert(source.includes(`action="${origin}/api/submit${keyInAction ? '/' + accessKey : ''}"`), label);
        assert.equal(source.includes(`name="access_key" value="${accessKey}"`), !keyInAction, label);
        assert(!source.includes(exampleAccessKey) && !source.includes(exampleFormOrigin), label);
        assert.deepEqual(fields(source), fields(template.installation.markup), label);

        const provider = captchaWidgets[captchaProvider];
        if (provider) assert(source.includes(provider.script), label);
        if (provider?.widgetClass) {
          assert(source.includes(`class="${provider.widgetClass}" data-sitekey="${siteKey}"`), label);
        } else if (provider) {
          assert(source.includes("action: 'forms4web_submit'"), label);
          assert(source.includes('await getCaptchaToken()'), label);
        }
        for (const [, script] of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
          assert.doesNotThrow(() => new Script(script), label);
        }
      }
    }
  }
});

test('the saved drag-and-drop template also uses the plan limits and the configured client origin', () => {
  const template = templates.find(item => item.slug === 'javascript-file-upload-form');
  const html = savedTemplateExample(template, { accessKey }, origin, limits);
  assert.match(html, /data-forms4web-max-files="3"/);
  assert.match(html, /data-forms4web-max-file-bytes="10000000"/);
  assert(html.includes(`src="${origin}/client/upload.js"`));
});
