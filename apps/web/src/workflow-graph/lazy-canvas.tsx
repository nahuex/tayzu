/** The canvas, which loads after the page and only where there is room for it (008 design D4, D7). */
import { lazy, Suspense } from 'react';

import type { CanvasProps } from './canvas.js';

const Canvas = lazy(async () => ({ default: (await import('./canvas.js')).Canvas }));

export function LazyCanvas(props: CanvasProps): React.JSX.Element {
  return (
    <div className="hidden sm:block">
      <Suspense fallback={<div className="h-80 rounded-lg border bg-muted/30" />}>
        <Canvas {...props} />
      </Suspense>
    </div>
  );
}
