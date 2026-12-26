import { Suspense, lazy, type ComponentType } from 'react';

/** A page whose chunk is loaded when it is shown. */
export function lazyPage(load: () => Promise<ComponentType>): ComponentType {
  const Page = lazy(async () => ({ default: await load() }));
  return function LazyPage(): React.JSX.Element {
    return (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    );
  };
}
