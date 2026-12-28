/**
 * Vitest setup file of `@tayzu/web (unit)` (task 2.4, design D1 and D2).
 *
 * - Registers the `@testing-library/jest-dom` matchers on Vitest's `expect`
 *   (and their types on Vitest's `Assertion`).
 * - Unmounts every rendered tree after each test. Testing Library only does
 *   this on its own when Vitest globals are enabled, and the workspace keeps
 *   them off, so the cleanup is explicit.
 * - Waits up to 4 seconds in `findBy*` and `waitFor`, below Vitest's 5 for a test. With the
 *   default of 1 second, the first render of the whole app fails on a busy machine.
 * - Has the `DOMMatrixReadOnly` that the canvas of the workflows reads its zoom from (008), which
 *   jsdom does not have. No test looks inside the canvas.
 */
import '@testing-library/jest-dom/vitest';

import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

configure({ asyncUtilTimeout: 4000 });

if (typeof window !== 'undefined' && !('DOMMatrixReadOnly' in window)) {
  Object.defineProperty(window, 'DOMMatrixReadOnly', {
    configurable: true,
    writable: true,
    value: class {
      readonly m22 = 1;
    },
  });
}

afterEach(() => {
  cleanup();
});
