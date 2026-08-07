import { useEffect, useRef, useState } from 'react';
import { remark } from 'remark';
import html from 'remark-html';
import remarkGfm from 'remark-gfm';

interface Props {
  content: string;
  className?: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function Markdown({ content, className }: Props) {
  const [htmlContent, setHtmlContent] = useState('');
  const latestContentRef = useRef(content);

  useEffect(() => {
    latestContentRef.current = content;
    let cancelled = false;

    remark()
      .use(remarkGfm)
      .use(html)
      .process(content)
      .then((result) => {
        // Guard anti-stale: solo aplicar si este content sigue siendo el actual.
        if (cancelled || latestContentRef.current !== content) return;
        setHtmlContent(String(result));
      })
      .catch(() => {
        // Fallback: render del texto escapado (nunca innerHTML sin escapar).
        if (cancelled || latestContentRef.current !== content) return;
        setHtmlContent(escapeHtml(content));
      });

    return () => {
      cancelled = true;
    };
  }, [content]);

  return (
    <div
      className={className}
      dangerouslySetInnerHTML={{ __html: htmlContent }}
    />
  );
}
