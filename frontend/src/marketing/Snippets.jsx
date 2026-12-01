import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import ProviderLink from '../ProviderLink.jsx';
import { apiOrigin } from '../public-origin.js';

export function snippets(origin) {
  const endpoint = `${origin}/api/submit`;
  return {
    HTML: `<form action="${endpoint}"
  method="POST">
  <input type="hidden" name="access_key"
    value="YOUR_FORM_KEY">
  <label>Name <input name="name" required></label>
  <label>Email <input type="email" name="email" required></label>
  <label>Message
    <textarea name="message" required></textarea>
  </label>
  <button type="submit">Send message</button>
  <p role="status"></p>
</form>`,
    JavaScript: `const form = document.querySelector('form');
const status = document.querySelector('[role="status"]');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const response = await fetch('${endpoint}', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new FormData(form),
    });
    const result = await response.json();
    status.textContent = response.ok ? result.message : result.error;
  } catch {
    status.textContent = 'Could not connect. Please try again.';
  }
});`,
    React: `export default function ContactForm() {
  return (
    <form action="${endpoint}" method="POST">
      <input type="hidden" name="access_key" value="YOUR_FORM_KEY" />
      <label>Name <input name="name" required /></label>
      <label>Email <input type="email" name="email" required /></label>
      <label>Message <textarea name="message" required /></label>
      <button type="submit">Send message</button>
    </form>
  );
}`,
  };
}

const tokenPattern = /(<!--[\s\S]*?-->|<\/?[\w-]+|\/?\s?>|\b[\w-]+(?==)|"[^"\n]*"|'[^'\n]*'|\b(?:const|async|await|export|default|function|return|new)\b)/g;

function highlight(code) {
  return code.split(tokenPattern).map((part, index) => {
    if (index % 2 === 0) return part;
    const kind = part.startsWith('"') || part.startsWith("'") ? 'string' : part.startsWith('<') || part.endsWith('>') ? 'tag' : 'keyword';
    return <span key={index} className={`code-${kind}`}>{part}</span>;
  });
}

export function CopyButton({ value, label = 'Copy code' }) {
  const [state, setState] = useState('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timeout = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timeout);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('error');
    }
  }
  const text = state === 'copied' ? 'Copied' : state === 'error' ? 'Select and copy manually' : label;
  return <button className="copy-button" type="button" onClick={copy}>{state === 'copied' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}<span aria-live="polite">{text}</span></button>;
}

export function CodeBlock({ code, label = 'Code example' }) {
  return <div className="code-block">
    <div className="code-head"><span>{label}</span><CopyButton value={code} /></div>
    <pre tabIndex={0} aria-label={label}><code>{highlight(code)}</code></pre>
  </div>;
}

export function CodeTabs() {
  const [language, setLanguage] = useState('HTML');
  const choices = snippets(apiOrigin());
  return <div className="code-tabs">
    <div className="tab-choices" role="group" aria-label="Example language">
      {Object.keys(choices).map(name => <button key={name} type="button" aria-pressed={language === name} onClick={() => setLanguage(name)}>{name}</button>)}
    </div>
    <CodeBlock code={choices[language]} label={language} />
    <div className="example-footer">
      {language === 'JavaScript' ? <span>Run this script after the HTML example loads.</span> : <span>Replace <code>YOUR_FORM_KEY</code> with your form’s key.</span>}
      <ProviderLink to="/docs/installation">Quickstart <ArrowUpRight size={15} aria-hidden="true" /></ProviderLink>
    </div>
  </div>;
}
