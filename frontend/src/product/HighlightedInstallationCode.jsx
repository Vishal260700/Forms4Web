import { Fragment } from 'react';
import { Highlight } from 'prism-react-renderer';

const cssTheme = { plain: {}, styles: [] };

export default function HighlightedInstallationCode({ code, language }) {
  return <Highlight code={code} language={language} theme={cssTheme}>
    {({ tokens }) => <pre className="product-code installation-source" tabIndex={0} aria-label="Form installation code">
      <code>{tokens.map((line, index) => (
        <Fragment key={index}>
          {index > 0 && '\n'}
          {line.map((token, tokenIndex) => {
            if (token.empty) return null;
            if (token.types.length === 1 && token.types[0] === 'plain') return token.content;
            return <span key={tokenIndex} className={`token ${token.types.join(' ')}`}>{token.content}</span>;
          })}
        </Fragment>
      ))}</code>
    </pre>}
  </Highlight>;
}
