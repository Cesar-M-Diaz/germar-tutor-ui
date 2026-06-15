import { useMemo } from 'react';
import { remark } from 'remark';
import html from 'remark-html';

interface Props {
  content: string;
  className?: string;
}

export function Markdown({ content, className }: Props) {
  const htmlContent = useMemo(() => {
    const result = remark().use(html).processSync(content);
    return String(result);
  }, [content]);

  return (
    <div
      className={className}
      dangerouslySetInnerHTML={{ __html: htmlContent }}
    />
  );
}
