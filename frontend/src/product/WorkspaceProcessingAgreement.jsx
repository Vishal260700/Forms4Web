import { Download, FileText } from 'lucide-react';
import { ProductApiError, useProductAction } from './api';
import { ProductButton, ProductLink, ProductNotice } from './components';
import { UserJotButton } from './WorkspaceUserJot';

const defaultFilename = 'forms4web-data-processing-agreement.pdf';
const agreementFilename = /\bfilename="?(forms4web-data-processing-agreement(?:-\d{4}-\d{2}-\d{2})?\.pdf)"?(?:\s*;|$)/i;

export default function WorkspaceProcessingAgreement({ available, dated }) {
  const { busy, error, run } = useProductAction();

  function download() {
    void run(async () => {
      const response = await fetch('/api/billing/dpa', { headers: { Accept: 'application/pdf' }, credentials: 'same-origin' });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new ProductApiError(failure?.error || 'The agreement could not be downloaded. Try again.', response.status);
      }
      if (!/^application\/pdf\b/i.test(response.headers.get('content-type') ?? '')) {
        throw new ProductApiError('The download could not be prepared as a PDF.', response.status);
      }

      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = response.headers.get('content-disposition')?.match(agreementFilename)?.[1] ?? defaultFilename;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    });
  }

  return <section className="product-panel" aria-labelledby="processing-agreement-heading">
    <div className="product-panel-heading">
      <div>
        <h2 id="processing-agreement-heading">Data Processing Agreement</h2>
        {available && dated && <p>The PDF includes the date of download in UTC.</p>}
        {!available && <p>PDF download is currently unavailable.</p>}
      </div>
      <span className="product-icon-tile" data-color="lavender"><FileText size={21} aria-hidden="true" /></span>
    </div>
    <ProductNotice error={error} />
    <div className="product-actions">
      {available && <ProductButton styleType="secondary" disabled={busy} onClick={download}>
        <Download size={17} aria-hidden="true" />{busy ? 'Preparing PDF…' : 'Download DPA'}
      </ProductButton>}
      {(!available || error) && <UserJotButton styleType="secondary" target={{ to: 'messages', compose: { text: 'I would like to request a Forms4Web data processing agreement.' } }}>
        Request an agreement
      </UserJotButton>}
      <ProductLink styleType="text" to="/dpa">Data processing overview</ProductLink>
    </div>
  </section>;
}
