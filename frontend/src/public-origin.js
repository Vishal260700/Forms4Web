const fallback = 'https://forms.yourdomain.com';
const origin = value => value ? new URL(value).origin : undefined;
const configuredPublicOrigin = origin(import.meta.env.VITE_FORMS4WEB_PUBLIC_ORIGIN);
const configuredAppOrigin = origin(import.meta.env.VITE_FORMS4WEB_APP_ORIGIN);
const configuredApiOrigin = origin(import.meta.env.VITE_FORMS4WEB_API_ORIGIN);
const currentOrigin = () => globalThis.window?.location.origin;
const workspacePath = path => /^\/app(?:[/?#]|$)/.test(path);

export function apiOrigin() {
  return configuredApiOrigin || currentOrigin() || configuredPublicOrigin || fallback;
}

export function workspaceDestination(path) {
  if (configuredAppOrigin && configuredAppOrigin !== currentOrigin() && workspacePath(path)) {
    return configuredAppOrigin + path;
  }
}

export function websiteDestination(path) {
  const current = currentOrigin();
  if (configuredPublicOrigin && current && current === configuredAppOrigin &&
      configuredPublicOrigin !== current && /^\/(?!\/)/.test(path) && !workspacePath(path)) {
    return configuredPublicOrigin + path;
  }
}
