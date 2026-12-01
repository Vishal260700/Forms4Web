import { useEffect, useRef, useState } from 'react';
import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { ProductButton, ProductLoading } from './components';

GlobalWorkerOptions.workerSrc = pdfWorker;

export default function FilePdfPreview({ src, name }) {
  const canvas = useRef(null);
  const [pdf, setPdf] = useState(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let closed = false;
    const task = getDocument({
      url: src,
      disableRange: true,
      disableWorkerRendering: true,
      enableXfa: false,
      maxImageSize: 16_000_000,
    });
    task.promise.then(document => { if (!closed) setPdf(document); }, () => { if (!closed) setFailed(true); });
    return () => {
      closed = true;
      void task.destroy().catch(() => {});
    };
  }, [src]);

  useEffect(() => {
    if (!pdf) return;
    let closed = false;
    let render;
    async function displayPage() {
      try {
        const page = await pdf.getPage(pageNumber);
        if (closed) return;
        const original = page.getViewport({ scale: 1 });
        const scale = Math.min(1.5, 1600 / Math.max(original.width, original.height));
        const viewport = page.getViewport({ scale });
        const element = canvas.current;
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        render = page.render({ canvas: element, viewport, annotationMode: AnnotationMode.DISABLE });
        await render.promise;
        if (!closed) setLoading(false);
      } catch {
        if (!closed) setFailed(true);
      }
    }
    void displayPage();
    return () => {
      closed = true;
      render?.cancel();
    };
  }, [pdf, pageNumber]);

  function move(direction) {
    setLoading(true);
    setPageNumber(number => number + direction);
  }

  if (failed) return <p className="product-inline-note">This PDF could not be previewed. Download the file to view it.</p>;
  return (
    <div className="workspace-file-preview">
      {loading && <ProductLoading label="Rendering PDF…" />}
      <canvas ref={canvas} hidden={loading} role="img" aria-label={`Page ${pageNumber} of ${name}`} />
      {pdf?.numPages > 1 && (
        <div className="workspace-file-pagination">
          <ProductButton styleType="secondary" disabled={loading || pageNumber === 1} onClick={() => move(-1)}>Previous page</ProductButton>
          <p aria-live="polite">Page {pageNumber} of {pdf.numPages}</p>
          <ProductButton styleType="secondary" disabled={loading || pageNumber === pdf.numPages} onClick={() => move(1)}>Next page</ProductButton>
        </div>
      )}
    </div>
  );
}
