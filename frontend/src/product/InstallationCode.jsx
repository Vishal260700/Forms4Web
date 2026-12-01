import { lazy, Suspense, useId } from 'react';
import { ProductCopy } from './components';
import './installation-code.css';

const HighlightedInstallationCode = lazy(() => import('./HighlightedInstallationCode'));

export default function InstallationCode({ options, selected, onSelect, code }) {
  const id = useId();

  function moveTab(event) {
    const current = options.findIndex(option => option.id === selected);
    let next;
    if (event.key === 'ArrowRight') next = (current + 1) % options.length;
    else if (event.key === 'ArrowLeft') next = (current + options.length - 1) % options.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = options.length - 1;
    else return;
    event.preventDefault();
    onSelect(options[next].id);
    event.currentTarget.children[next]?.focus();
  }

  return <>
    <div className="product-install-tools">
      <div className="product-segmented installation-language-tabs" role="tablist" aria-label="Installation examples" onKeyDown={moveTab}>
        {options.map(({ id: option, label }) => <button key={option} id={`${id}-tab-${option}`} type="button" role="tab"
          aria-selected={selected === option} aria-controls={`${id}-example-${option}`} tabIndex={selected === option ? 0 : -1}
          onClick={() => onSelect(option)}>{label}</button>)}
      </div>
      <ProductCopy key={selected} value={code} label="Copy code" />
    </div>
    {options.map(({ id: option }) => (
      <div key={option} id={`${id}-example-${option}`} role="tabpanel" aria-labelledby={`${id}-tab-${option}`} hidden={selected !== option}>
        {selected === option && <Suspense fallback={<pre className="product-code" tabIndex={0} aria-label="Form installation code"><code>{code}</code></pre>}>
          <HighlightedInstallationCode code={code} language={selected === 'react' ? 'jsx' : 'markup'} />
        </Suspense>}
      </div>
    ))}
  </>;
}
