export function workspaceBillingPath(path, workspace, query = {}) {
  const parameters = new URLSearchParams({ ...query, ...(workspace && { workspace }) });
  return parameters.size ? `${path}?${parameters}` : path;
}
