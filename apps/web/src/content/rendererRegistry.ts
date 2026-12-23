// Heavy renderers are separate chunks, fetched the first time a block of that kind appears. The message body renders the plain source
// until they arrive, so a reply is never blocked on a library.
import { lazy } from 'react';
export const MermaidRenderer = lazy(() => import('./renderers/MermaidRenderer.tsx'));
export const GraphvizRenderer = lazy(() => import('./renderers/GraphvizRenderer.tsx'));
export const VegaLiteRenderer = lazy(() => import('./renderers/VegaLiteRenderer.tsx'));
export const MusicRenderer = lazy(() => import('./renderers/MusicRenderer.tsx'));
export const MathRenderer = lazy(() => import('./renderers/MathRenderer.tsx'));
export const DiffRenderer = lazy(() => import('./renderers/DiffRenderer.tsx'));
export const ColorRenderer = lazy(() => import('./renderers/ColorRenderer.tsx'));
export const StructuredDataRenderer = lazy(() => import('./renderers/StructuredDataRenderer.tsx'));
