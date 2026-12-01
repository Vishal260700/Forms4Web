export const proUploadLimits = { maxFiles: 2, maxFileBytes: 5_000_000 };

export function browserUploadExample({ maxFiles, maxFileBytes }, origin) {
  const style = `<style>
  [data-forms4web-upload-zone] {
    min-width: 0;
    margin: 1rem 0;
    padding: 0.85rem;
    border: 1px dashed #7857a6;
    border-radius: 0.65rem;
    background: #f7effa;
    color: #281d37;
  }
  [data-forms4web-dragging] { background: #eadbf3; }
  [data-forms4web-upload-zone] input { max-width: 100%; }
  [data-forms4web-upload-zone] li { overflow-wrap: anywhere; }
  [data-forms4web-upload-zone] li button { margin-inline-start: 0.5rem; }
</style>\n`;

  const field = `
  <fieldset data-forms4web-upload-zone>
    <legend>Attachments</legend>
    <label>Choose files
      <input type="file" name="attachment" multiple accept=".pdf,.png,.jpg,.jpeg"
        data-forms4web-upload data-forms4web-max-files="${maxFiles}" data-forms4web-max-file-bytes="${maxFileBytes}"
        aria-describedby="contact-attachment-hint">
    </label>
    <p id="contact-attachment-hint">Up to ${maxFiles} PDF, PNG, or JPEG files, ${maxFileBytes / 1_000_000} MB each.</p>
  </fieldset>`;

  const script = `<script src="${origin}/client/upload.js" defer></script>\n`;
  return { field, style, script };
}
