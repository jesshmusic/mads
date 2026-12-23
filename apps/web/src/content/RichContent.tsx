// The one entry point for rendering message-like Markdown (messages, answers, reports, summaries, notes). Everything else in content/ is
// internal. A block is drawn only near the viewport, from a bounded cache, and a failure stays inside its own block.
import { memo, type ReactNode } from 'react';
import { MarkdownRenderer } from './markdown/MarkdownRenderer.tsx';

export const RichContent = memo(function RichContent({ body, projectId, image, math }: { body: string; projectId?: string; image?: (src: string, alt: string) => ReactNode; math?: boolean }) {
  return <MarkdownRenderer body={body} options={{ projectId, image }} math={math} />;
});
export default RichContent;
