// Add a quote only after receiving permission to publish it. Entries have
// { quote, name, role, sourceUrl? }. The section stays hidden until populated.
export const approvedTestimonials = [];

const handle = import.meta.env.VITE_FORMS4WEB_X_HANDLE?.trim().replace(/^@/, '');
export const xProfile = /^[A-Za-z0-9_]{1,15}$/.test(handle || '')
  ? { handle, url: `https://x.com/${handle}` }
  : null;

function publicUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export const statusPageUrl = publicUrl(import.meta.env.VITE_FORMS4WEB_STATUS_URL)?.href;
export const betterStackUrl = publicUrl(import.meta.env.VITE_FORMS4WEB_BETTER_STACK_URL)?.href;
const docsBase = publicUrl(import.meta.env.VITE_FORMS4WEB_DOCS_URL);

export function providerDestination(path) {
  if (typeof path !== 'string') return undefined;
  if (path === '/status' || path === '/status/') return betterStackUrl;
  const docs = path.match(/^\/docs(?:\/([a-z0-9-]+))?\/?(#[^?#]*)?$/);
  if (!docs || !docsBase || docsBase.search || docsBase.hash) return undefined;

  const [, topic, hash] = docs;
  const target = new URL(docsBase);
  if (topic) target.pathname = `${target.pathname.replace(/\/$/, '')}/${topic}`;
  if (hash) target.hash = hash;
  return target.href;
}
