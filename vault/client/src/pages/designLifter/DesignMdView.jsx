import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { mdComponents } from '../../utils/mdComponents';
import CodeBlock from '../../components/CodeBlock';

// Design Lifter's design.md tab: the YAML front matter as a code block, the prose rendered (the shared mdComponents), or the raw file.
// Copy and Download sit beside it in the design view.

export default function DesignMdView({ text }) {
  const [raw, setRaw] = useState(false);
  const m = String(text || '').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const front = m ? m[1] : '';
  const prose = m ? m[2] : String(text || '');
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-muted)' }}>
        <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} />
        Show the raw file
      </label>
      {raw ? <CodeBlock language="markdown" code={text} /> : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
          <div className="rounded-2xl border p-4 prose prose-sm max-w-none" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)' }}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>{prose}</ReactMarkdown>
          </div>
          {front && (
            <div className="space-y-1">
              <p className="text-xs" style={{ color: 'var(--color-muted)' }}>The tokens at the top of the file (YAML front matter), written by code, not the AI:</p>
              <CodeBlock language="yaml" code={front} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
