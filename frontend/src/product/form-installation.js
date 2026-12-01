import { browserUploadExample, proUploadLimits } from './browser-upload-example.js';

export const exampleFormOrigin = 'https://forms.yourdomain.com';
export const exampleAccessKey = 'YOUR_FORM_ACCESS_KEY';

const googleScript = 'https://www.google.com/recaptcha/api.js';

export const captchaWidgets = {
  hcaptcha: {
    title: 'hCaptcha',
    widgetClass: 'h-captcha',
    script: 'https://js.hcaptcha.com/1/api.js',
    api: 'hcaptcha',
    field: 'h-captcha-response',
    reset: 'window.hcaptcha?.reset();',
    needsSiteKey: true,
  },
  turnstile: {
    title: 'Cloudflare Turnstile',
    widgetClass: 'cf-turnstile',
    script: 'https://challenges.cloudflare.com/turnstile/v0/api.js',
    api: 'turnstile',
    field: 'cf-turnstile-response',
    reset: 'window.turnstile?.reset();',
  },
  recaptcha: {
    title: 'Google reCAPTCHA v2',
    widgetClass: 'g-recaptcha',
    script: googleScript,
    api: 'grecaptcha',
    field: 'g-recaptcha-response',
    reset: 'window.grecaptcha?.reset();',
  },
  'recaptcha-v3': {
    title: 'Google reCAPTCHA v3',
    script: googleScript,
    api: 'grecaptcha',
    field: 'g-recaptcha-response',
    needsSiteKey: true,
  },
};

function scoreBasedChallenge(siteKey) {
  return `
  const siteKey = ${JSON.stringify(siteKey)};
  async function getCaptchaToken() {
    const captcha = window.grecaptcha;
    if (!captcha) throw new Error('CAPTCHA has not loaded.');
    let timeout;
    try {
      return await Promise.race([
        new Promise((resolve, reject) => {
          captcha.ready(() => {
            try {
              Promise.resolve(captcha.execute(siteKey, { action: 'forms4web_submit' })).then(resolve, reject);
            } catch (error) {
              reject(error);
            }
          });
        }),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('CAPTCHA timed out.')), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }
`;
}

function insertBeforeSubmit(markup, elements) {
  return markup.replace(/^([ \t]*)<button type="submit">/m, (button, indent) =>
    elements.map(element => `${indent}${element}\n`).join('') + button);
}

function scoreBasedNativeForm(markup, selector, siteKey) {
  const fields = insertBeforeSubmit(markup, [
    '<input type="hidden" name="g-recaptcha-response">',
    '<p role="status" data-forms4web-captcha-status></p>',
  ]);
  return `${fields}
<script>
(() => {
  const form = document.querySelector(${JSON.stringify(selector)});
  const status = form.querySelector('[data-forms4web-captcha-status]');
  const button = form.querySelector('button[type="submit"]');
${scoreBasedChallenge(siteKey)}
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    try {
      const token = await getCaptchaToken();
      if (!token) throw new Error('CAPTCHA did not return a token.');
      form.elements.namedItem('g-recaptcha-response').value = token;
      HTMLFormElement.prototype.submit.call(form);
    } catch {
      status.textContent = 'Could not complete CAPTCHA. Please try again.';
      button.disabled = false;
    }
  });
})();
</script>`;
}

export function templateAsyncScript(captcha, siteKey) {
  const scoreBased = captcha && !captcha.widgetClass;
  const prepareData = scoreBased ? `
      const data = new FormData(form);
      const token = await getCaptchaToken();
      if (!token) throw new Error('CAPTCHA did not return a token.');
      data.set(${JSON.stringify(captcha.field)}, token);` : '';
  return `<script type="module">
  const form = document.querySelector("#contact");
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');
${scoreBased ? scoreBasedChallenge(siteKey) : ''}
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "Sending…";

    try {${prepareData}
      const response = await fetch(form.action, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: ${scoreBased ? 'data' : 'new FormData(form)'},
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.error || "The form could not be sent.");
      }
      form.reset();
      status.textContent = "Message received.";
    } catch (error) {
      status.textContent = error.message || "Please try again.";
    } finally {
      button.disabled = false;${captcha?.reset ? `\n      ${captcha.reset}` : ''}
    }
  });
</script>`;
}

function reactCaptchaLoader(captcha, siteKey) {
  const source = new URL(captcha.script);
  source.searchParams.set('render', captcha.widgetClass ? 'explicit' : siteKey);
  if (captcha.api === 'hcaptcha') source.searchParams.set('recaptchacompat', 'off');

  return `
const captchaSource = ${JSON.stringify(source.href)};
const captchaLoader = Symbol.for(captchaSource);

function loadCaptcha() {
  window[captchaLoader] ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const callbackName = 'forms4webCaptchaReady' + Math.random().toString(36).slice(2);
    const url = new URL(captchaSource);
    url.searchParams.set('onload', callbackName);
    const timeout = window.setTimeout(fail, 10000);

    function cleanup() {
      window.clearTimeout(timeout);
      delete window[callbackName];
    }

    function fail() {
      cleanup();
      script.remove();
      reject(new Error('CAPTCHA could not load.'));
    }

    window[callbackName] = () => {
      const api = window.${captcha.api};
      if (!api) {
        fail();
        return;
      }
      cleanup();
      resolve(api);
    };
    script.src = url.href;
    script.async = true;
    script.addEventListener('error', fail, { once: true });
    document.head.append(script);
  }).catch((error) => {
    delete window[captchaLoader];
    throw error;
  });
  return window[captchaLoader];
}
`;
}

function reactCaptchaEffect(captcha, siteKey) {
  if (!captcha.widgetClass) return `
  useEffect(() => {
    let active = true;
    loadCaptcha().catch(() => {
      if (active) setStatus('CAPTCHA could not load. Refresh and try again.');
    });
    return () => { active = false; };
  }, []);
`;

  return `
  const captchaContainer = useRef(null);
  const challenge = useRef(null);

  useEffect(() => {
    let active = true;
    const container = captchaContainer.current;
    loadCaptcha().then((api) => {
      if (!active) return;
      const id = api.render(container, {
        sitekey: ${JSON.stringify(siteKey)},
        'error-callback': () => {
          if (active) setStatus('CAPTCHA could not finish. Please try again.');
        },
      });
      challenge.current = { api, id };
    }).catch(() => {
      if (active) setStatus('CAPTCHA could not load. Refresh and try again.');
    });
    return () => {
      active = false;
      const rendered = challenge.current;
      challenge.current = null;
      if (!rendered) return;
      if (typeof rendered.api.remove === 'function') rendered.api.remove(rendered.id);
      else {
        rendered.api.reset(rendered.id);
        container.replaceChildren();
      }
    };
  }, []);
`;
}

function reactExample({ endpoint, accessKey, captcha, siteKey, fileField, encoding }) {
  const hasWidget = Boolean(captcha?.widgetClass);
  const isScoreBased = captcha && !hasWidget;
  const keyField = accessKey ? `\n      <input type="hidden" name="access_key" value={${JSON.stringify(accessKey)}} />` : '';
  const widgetToken = hasWidget ? `
    const widget = challenge.current;
    const token = widget?.api.getResponse(widget.id);
    if (!token) {
      setStatus('Complete the CAPTCHA challenge and try again.');
      return;
    }
    data.set(${JSON.stringify(captcha.field)}, token);` : '';
  const scoreToken = isScoreBased ? `
      await loadCaptcha();
      const token = await getCaptchaToken();
      if (!token) throw new Error('CAPTCHA did not return a token.');
      data.set(${JSON.stringify(captcha.field)}, token);` : '';

  return `"use client";

import { ${captcha ? 'useEffect, ' : ''}useRef, useState } from 'react';
${captcha ? reactCaptchaLoader(captcha, siteKey) : ''}
export default function ContactForm() {
  const [status, setStatus] = useState('');
  const [isSending, setIsSending] = useState(false);
  const sending = useRef(false);
${captcha ? reactCaptchaEffect(captcha, siteKey) : ''}${isScoreBased ? scoreBasedChallenge(siteKey) : ''}
  async function submit(event) {
    event.preventDefault();
    if (sending.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);${widgetToken}
    sending.current = true;
    setIsSending(true);
    setStatus('Sending…');
    try {${scoreToken}
      const response = await fetch(${JSON.stringify(endpoint)}, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: data,
      });
      const result = await response.json();
      setStatus(result.error || result.message);
      if (response.ok && result.success) form.reset();
    } catch {
      setStatus(${isScoreBased ? "'Could not complete CAPTCHA or send the form. Please try again.'" : "'Could not send. Please try again.'"});
    } finally {
      sending.current = false;
      setIsSending(false);${hasWidget ? '\n      if (challenge.current === widget) widget.api.reset(widget.id);' : ''}
    }
  }

  return (
    <form action={${JSON.stringify(endpoint)}} method="post"${encoding} onSubmit={submit}>${keyField}
      <label>Name <input name="name" autoComplete="name" required /></label>
      <label>Email <input name="email" type="email" autoComplete="email" required /></label>
      <label>Message <textarea name="message" required /></label>${fileField}
      <input type="text" name="botcheck" hidden tabIndex={-1} autoComplete="off" />${hasWidget ? '\n      <div ref={captchaContainer} />' : ''}
      <button type="submit" disabled={isSending}>Send message</button>
      <p role="status">{status}</p>
    </form>
  );
}`;
}

function ajaxExample(formMarkup, captcha, scoreBasedCode, withUpload = false) {
  const isV3 = captcha && !captcha.widgetClass;
  return `${formMarkup}
<p id="contact-result" role="status"></p>
<script>
(() => {
  const form = document.querySelector('#contact');
  const status = document.querySelector('#contact-result');
  const button = form.querySelector('button[type="submit"]');${withUpload ? '\n  const dropZone = form.querySelector(\'[data-forms4web-upload-zone]\');' : ''}${scoreBasedCode}

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = 'Sending…';
    try {
      const data = new FormData(form);${withUpload ? '\n      dropZone.disabled = true;' : ''}${isV3 ? "\n      data.set('g-recaptcha-response', await getCaptchaToken());" : ''}
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: data,
      });
      const result = await response.json();
      status.textContent = result.error || result.message;
      if (response.ok && result.success) form.reset();
    } catch {
      status.textContent = 'Could not send. Please try again.';
    } finally {
      button.disabled = false;${withUpload ? '\n      dropZone.disabled = false;' : ''}${captcha?.reset ? `\n      ${captcha.reset}` : ''}
    }
  });
})();
</script>`;
}

export function formSubmissionUrl(origin, accessKey) {
  const endpoint = `${origin}/api/submit`;
  return accessKey ? `${endpoint}/${encodeURIComponent(accessKey)}` : endpoint;
}

function captchaInstallation(form) {
  const captcha = captchaWidgets[form.captchaProvider];
  const isV3 = form.captchaProvider === 'recaptcha-v3';
  const siteKey = form.captchaSiteKey || 'YOUR_SITE_KEY';
  const challengeScript = captcha ? `<script src="${captcha.script}${isV3 ? `?render=${siteKey}` : ''}" async defer></script>\n` : '';
  const widget = captcha?.widgetClass ? `<div class="${captcha.widgetClass}" data-sitekey="${siteKey}"></div>` : '';
  return { captcha, isV3, siteKey, challengeScript, widget };
}

export function savedTemplateExample(template, form, origin, attachmentLimits, { keyInAction = false } = {}) {
  if (template.slug === 'javascript-file-upload-form') {
    return installationExamples(form, false, origin, attachmentLimits || proUploadLimits, { keyInAction }).upload;
  }

  const { markup, ajax } = template.installation;
  const { captcha, isV3, siteKey, challengeScript, widget } = captchaInstallation(form);
  const endpoint = formSubmissionUrl(origin, keyInAction ? form.accessKey : undefined);
  // The catalog uses a shared form builder and a single access-key field in each snippet.
  const source = markup.replaceAll(formSubmissionUrl(exampleFormOrigin), endpoint);
  let configured = keyInAction
    ? source.replace(`  <input type="hidden" name="access_key" value="${exampleAccessKey}">\n`, '')
    : source.replaceAll(exampleAccessKey, form.accessKey);
  if (widget) configured = insertBeforeSubmit(configured, [widget]);
  if (ajax) return `${challengeScript}${configured}\n\n${templateAsyncScript(captcha, siteKey)}`;
  if (isV3) {
    configured = configured.replace('<form ', '<form data-forms4web-protected ');
    return challengeScript + scoreBasedNativeForm(configured, '[data-forms4web-protected]', siteKey);
  }
  return challengeScript + configured;
}

export function installationExamples(form, includeFiles, origin, attachmentLimits, { keyInAction = false } = {}) {
  const endpoint = formSubmissionUrl(origin, keyInAction ? form.accessKey : undefined);
  const accessKey = keyInAction ? '' : form.accessKey;
  const { captcha, isV3, siteKey, challengeScript, widget } = captchaInstallation(form);
  const fileField = includeFiles ? '\n  <label>Attachments <input type="file" name="attachment" multiple></label>' : '';
  const reactFileField = includeFiles ? '\n      <label>Attachments <input type="file" name="attachment" multiple /></label>' : '';
  const reactEncoding = includeFiles ? ' encType="multipart/form-data"' : '';
  const keyField = accessKey ? `\n  <input type="hidden" name="access_key" value="${accessKey}">` : '';
  const renderForm = (attachmentField, identified = false) => `${challengeScript}<form${identified ? ' id="contact"' : ''} action="${endpoint}" method="post"${attachmentField ? ' enctype="multipart/form-data"' : ''}>${keyField}
  <label>Name <input name="name" autocomplete="name" required></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Message <textarea name="message" required></textarea></label>${attachmentField}
  <input type="text" name="botcheck" hidden tabindex="-1" autocomplete="off">${widget ? `\n  ${widget}` : ''}
  <button type="submit">Send message</button>
</form>`;
  const identifiedForm = renderForm(fileField, true);
  const scoreBasedCode = isV3 ? scoreBasedChallenge(siteKey) : '';
  const html = isV3 ? scoreBasedNativeForm(identifiedForm, '#contact', siteKey) : renderForm(fileField);
  const upload = attachmentLimits?.maxFiles && attachmentLimits.maxFileBytes ? browserUploadExample(attachmentLimits, origin) : null;

  return {
    html,
    astro: html.replaceAll('<script', '<script is:inline'),
    javascript: ajaxExample(identifiedForm, captcha, scoreBasedCode),
    react: reactExample({ endpoint, accessKey, captcha, siteKey, fileField: reactFileField, encoding: reactEncoding }),
    ...(upload ? { upload: upload.style + upload.script + ajaxExample(renderForm(upload.field, true), captcha, scoreBasedCode, true) } : {}),
  };
}
