// Hosts the annotation editor in a modal dialog. Nothing is sent from here: "Attach annotated image" adds the PNG to the message being written
// through the same upload path as any other attachment, and the owner still presses Send.
import { lazy, Suspense, useEffect, useRef } from 'react';

const Editor = lazy(() => import('./AnnotationEditor.tsx'));
export function AnnotateDialog({ src, name, onAttach, onClose }: { src: string; name: string; onAttach: (file: File) => void; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null), origin = useRef<Element | null>(document.activeElement);
  useEffect(() => { root.current?.focus(); const back = origin.current as HTMLElement | null; return () => { back?.focus?.(); }; }, []);
  return <div className="ann-dialog" role="dialog" aria-modal="true" aria-label="Annotate image" tabIndex={-1} ref={root}>
    <Suspense fallback={<div className="center-note">Loading the annotation editor…</div>}>
      <Editor source={{ url: src, name }} onAttach={(blob, n) => { onAttach(new File([blob], n, { type: 'image/png' })); onClose(); }} onClose={() => onClose()} />
    </Suspense>
  </div>;
}
