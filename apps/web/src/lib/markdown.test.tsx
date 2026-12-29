/**
 * Markdown that cannot be shown with its format (task 4.2, 060 design D4). What is safe to show is
 * in `safe-render.test.tsx`.
 *
 * D4: "One that is too costly is shown as its text, and says so: more than 1,000 marks of emphasis or
 * links in one paragraph, more than 32 quotes and lists opened in one line, or more than 5,000 lines.
 * The same when the parser fails."
 */
import { render, screen } from '@testing-library/react';
import type * as ReactMarkdownModule from 'react-markdown';
import { Suspense } from 'react';
import type { JSX } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LOCALE_STORAGE_KEY, createI18n, type Locale } from '../i18n/i18n.js';
import { Markdown } from './markdown.js';

const { BROKEN } = vi.hoisted(() => ({ BROKEN: 'A text that **breaks** the parser' }));

/** The real parser, which throws for one text. */
vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof ReactMarkdownModule>();
  const Real = original.default;
  return {
    ...original,
    default: (props: ReactMarkdownModule.Options): JSX.Element => {
      if (props.children === BROKEN) throw new RangeError('Maximum call stack size exceeded');
      return <Real {...props} />;
    },
  };
});

const AS_TEXT = {
  en: 'This text is too complex to show with its format.',
  es: 'Este texto es demasiado complejo para mostrarlo con formato.',
};
const TOO_COSTLY = '*a_'.repeat(501);
const ORDINARY = '# Title\n\nSome **bold** text with a [link](https://example.com/a).';

beforeEach(() => {
  // React reports there an error that a boundary catches.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

interface Page {
  readonly container: HTMLElement;
  readonly change: (source: string) => void;
}

/** A page with a text before and one after the Markdown. */
async function show(source: string, locale: Locale = 'en'): Promise<Page> {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  const i18n = await createI18n();
  const page = (shown: string): JSX.Element => (
    <I18nextProvider i18n={i18n}>
      <Suspense fallback={null}>
        <p>Before</p>
        <Markdown source={shown} />
        <p>After</p>
      </Suspense>
    </I18nextProvider>
  );
  const { container, rerender } = render(page(source));
  return {
    container,
    change: (next) => {
      rerender(page(next));
    },
  };
}

function expectAsText({ container }: Page, source: string, locale: Locale = 'en'): void {
  expect(screen.getByText(AS_TEXT[locale])).toBeInTheDocument();
  expect(container.querySelectorAll('code')).toHaveLength(1);
  expect(container.querySelector('pre > code')?.textContent).toBe(source);
  expect(container.querySelectorAll('em, strong, a')).toHaveLength(0);
  expect(screen.getByText('Before')).toBeInTheDocument();
  expect(screen.getByText('After')).toBeInTheDocument();
}

function expectWithFormat({ container }: Page): void {
  expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument();
  expect(screen.getByText('bold').tagName).toBe('STRONG');
  expect(screen.getByRole('link', { name: 'link' })).toHaveAttribute(
    'href',
    'https://example.com/a',
  );
  expect(screen.queryByText(AS_TEXT.en)).not.toBeInTheDocument();
  expect(container.querySelector('code')).toBeNull();
}

describe('Markdown that is too costly', () => {
  it.each<Locale>(['en', 'es'])('is shown whole as its text, and says so: %s', async (locale) => {
    expectAsText(await show(TOO_COSTLY, locale), TOO_COSTLY, locale);
  });

  it('is shown with its format when it changes to one that is not', async () => {
    const page = await show(TOO_COSTLY);
    page.change(ORDINARY);

    expectWithFormat(page);
  });
});

describe('Markdown that the parser cannot read', () => {
  it.each<Locale>(['en', 'es'])(
    'is shown whole as its text, and the rest of the page stays: %s',
    async (locale) => {
      expectAsText(await show(BROKEN, locale), BROKEN, locale);
    },
  );

  it('is shown with its format when it changes to one that can be read', async () => {
    const page = await show(BROKEN);
    expectAsText(page, BROKEN);
    page.change(ORDINARY);

    expectWithFormat(page);
  });

  it('is shown as its text when it changes from one that could be read', async () => {
    const page = await show(ORDINARY);
    page.change(BROKEN);

    expectAsText(page, BROKEN);
  });
});

describe('An ordinary Markdown', () => {
  it('is shown with its format', async () => {
    expectWithFormat(await show(ORDINARY));
  });
});
