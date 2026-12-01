export function submissionInboxPath(formId, workspaceId, { submissionId, folder } = {}) {
  const query = new URLSearchParams({ workspace: workspaceId });
  if (submissionId) query.set('submission', submissionId);
  if (folder === 'spam') query.set('folder', folder);
  return `/app/forms/${encodeURIComponent(formId)}/submissions?${query}`;
}
