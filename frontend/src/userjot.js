const defaultProject = 'cmx3xhnt4005n0kochrr7fvmo';
const defaultPortal = 'https://forms4web.userjot.com/';

export const userJotProjectId = import.meta.env.VITE_FORMS4WEB_USERJOT_PROJECT_ID?.trim() || defaultProject;

function portalHome(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) {
      return url.href;
    }
  } catch {
    // A missing or invalid host leaves the built-in feedback form available.
  }
  return null;
}

const origin = portalHome(import.meta.env.VITE_FORMS4WEB_USERJOT_URL?.trim() || (userJotProjectId === defaultProject ? defaultPortal : ''));

export const userJotPortal = origin ? {
  home: origin,
  feedback: new URL('feedback', origin).href,
  roadmap: new URL('roadmap', origin).href,
  updates: new URL('updates', origin).href,
} : null;
