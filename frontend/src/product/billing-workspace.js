export function workspaceBillingPath(path, workspace, query = {}) {
  return `${path}?${new URLSearchParams({ ...query, workspace })}`;
}
