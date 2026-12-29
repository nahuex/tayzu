/**
 * Property values by type, for table cells and the Details tab (design D13 and D16,
 * ADR-0008, Q86).
 *
 * A value renders one raw JSON property value by its blueprint property definition.
 * Every server string is React text, except `url`, `email` and `markdown` values, which
 * go through the safe renderers of `lib/`. A value whose JSON type does not match its
 * definition is shown as JSON text, so it never throws on unexpected data. An enum value
 * with a color is shown inside its label (047 design D3).
 *
 * Two modes. A table cell (`PropertyCell`) cuts long text to `TRUNCATE_AT` code points,
 * with the full text in a keyboard-reachable tooltip, shows a markdown value as its first
 * line and caps arrays at `MAX_ARRAY_ITEMS`. The full mode (`PropertyValue` with `full`)
 * shows every value whole, with markdown through the `Markdown` renderer.
 */
import type { JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import type { Locale } from '../i18n/i18n.js';
import { formatDate, formatNumber } from '../lib/format.js';
import { Markdown } from '../lib/markdown.js';
import {
  hasAllowedProtocol,
  SAFE_LINK_REL,
  SAFE_LINK_TARGET,
  SafeEmailLink,
  SafeLink,
} from '../lib/safe-link.js';

import type { PropertyDefinition } from './columns.js';
import { EnumLabel, enumColorOf } from './enum-label.js';
import { TimerValue } from './timer-value.js';

/** The longest text, in code points, shown without truncation. */
const TRUNCATE_AT = 100;

const ELLIPSIS = '…';

/** The most array items a cell shows before its "+N" count. */
const MAX_ARRAY_ITEMS = 5;

const ARRAY_SEPARATOR = ', ';

/** How a value is rendered, read from its definition (or an array's `items`). */
type ScalarKind =
  | 'text'
  | 'date-time'
  | 'url'
  | 'email'
  | 'markdown'
  | 'yaml'
  | 'number'
  | 'boolean'
  | 'object'
  | 'timer'
  | 'labeled-url'
  | 'unknown';

const STRING_FORMATS: Readonly<Record<string, ScalarKind | undefined>> = Object.assign(
  Object.create(null) as Record<string, ScalarKind | undefined>,
  {
    'date-time': 'date-time',
    url: 'url',
    email: 'email',
    markdown: 'markdown',
    yaml: 'yaml',
    proto: 'yaml',
    timer: 'timer',
  } satisfies Record<string, ScalarKind>,
);

/**
 * The rendering of a scalar definition. Read from `unknown` so a definition the UI does
 * not know becomes `unknown` (JSON text) instead of a crash.
 */
function scalarKind(schema: unknown): ScalarKind {
  if (typeof schema !== 'object' || schema === null) return 'unknown';
  const { type, format } = schema as { type?: unknown; format?: unknown };
  switch (type) {
    case 'string':
      // `enum` values are plain text too (D13).
      return typeof format === 'string' ? (STRING_FORMATS[format] ?? 'text') : 'text';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object':
      return format === 'labeled-url' ? 'labeled-url' : 'object';
    default:
      return 'unknown';
  }
}

/** The `items` of an array definition, in an object of its own; `undefined` for any other. */
function arrayItemSchema(schema: unknown): { readonly items: unknown } | undefined {
  if (typeof schema !== 'object' || schema === null) return undefined;
  const { type, items } = schema as { type?: unknown; items?: unknown };
  return type === 'array' ? { items } : undefined;
}

/** Compact JSON, or an empty string for a value JSON cannot encode. Never throws. */
function toJson(value: unknown): string {
  try {
    // `JSON.stringify` returns `undefined` for a value it cannot encode, despite its type.
    const json: unknown = JSON.stringify(value);
    return typeof json === 'string' ? json : '';
  } catch {
    return '';
  }
}

/** The first non-blank line of a markdown source, trimmed. */
export function firstLine(source: string): string {
  for (const line of source.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return '';
}

function isValidDate(value: string): boolean {
  return !Number.isNaN(new Date(value).getTime());
}

/** At most `TRUNCATE_AT` code points of `text`, with an ellipsis when there are more. */
export function shortened(text: string): string {
  const codePoints = Array.from(text);
  if (codePoints.length <= TRUNCATE_AT) return text;
  return `${codePoints.slice(0, TRUNCATE_AT).join('')}${ELLIPSIS}`;
}

/**
 * `text` in full when it has at most `TRUNCATE_AT` code points. Longer text shows its
 * first `TRUNCATE_AT` code points and an ellipsis, as a focusable tooltip trigger whose
 * tooltip holds the full text.
 */
function TruncatedText({ text }: { readonly text: string }): JSX.Element {
  const shown = shortened(text);
  if (shown === text) return <>{text}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="cursor-default text-left">
          {shown}
        </button>
      </TooltipTrigger>
      <TooltipContent className="whitespace-pre-wrap break-all">{text}</TooltipContent>
    </Tooltip>
  );
}

/** `text` whole in full mode, otherwise truncated as a table cell. */
function DisplayText(props: { readonly text: string; readonly full: boolean }): JSX.Element {
  return props.full ? <>{props.text}</> : <TruncatedText text={props.text} />;
}

function Monospace(props: { readonly text: string; readonly full: boolean }): JSX.Element {
  return (
    <code className={props.full ? 'font-mono whitespace-pre-wrap break-all' : 'font-mono'}>
      <DisplayText text={props.text} full={props.full} />
    </code>
  );
}

/** No value: a visual dash, and `cells.empty` for assistive technology. */
function EmptyMarker(): JSX.Element {
  const { t } = useTranslation('catalog');
  return (
    <span>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{t('cells.empty')}</span>
    </span>
  );
}

function BooleanText({ value }: { readonly value: boolean }): JSX.Element {
  const { t } = useTranslation('catalog');
  return <>{value ? t('cells.yes') : t('cells.no')}</>;
}

function MoreCount({ count }: { readonly count: number }): JSX.Element {
  const { t } = useTranslation('catalog');
  return <span>{t('cells.more', { count })}</span>;
}

interface LabeledUrl {
  readonly url: string;
  readonly displayText: string;
}

function isLabeledUrl(value: unknown): value is LabeledUrl {
  if (typeof value !== 'object' || value === null) return false;
  const { url, displayText } = value as Partial<Record<keyof LabeledUrl, unknown>>;
  return typeof url === 'string' && typeof displayText === 'string';
}

/** A text chosen by others cannot hide where it goes: the site is next to it (060 design D7). */
function LabeledLink(props: { readonly value: LabeledUrl; readonly full: boolean }): JSX.Element {
  const { url, displayText } = props.value;
  const text = props.full ? displayText : shortened(displayText);
  if (!hasAllowedProtocol(url, ['http:', 'https:'])) {
    return (
      <>
        <bdi>{text}</bdi> (<DisplayText text={url} full={props.full} />)
      </>
    );
  }
  return (
    <a
      href={url}
      rel={SAFE_LINK_REL}
      target={SAFE_LINK_TARGET}
      className="underline underline-offset-4 wrap-anywhere"
    >
      <bdi>{text}</bdi> ({new URL(url).host})
    </a>
  );
}

/** One non-array value by its scalar kind; a type mismatch is JSON text. */
function PlainValue(props: {
  readonly value: unknown;
  readonly kind: ScalarKind;
  readonly locale: Locale;
  readonly full: boolean;
}): JSX.Element {
  const { value, kind, locale, full } = props;
  if (value === null || value === undefined) return <EmptyMarker />;
  switch (kind) {
    case 'text':
      if (typeof value === 'string') return <DisplayText text={value} full={full} />;
      break;
    case 'date-time':
      if (typeof value === 'string') {
        return isValidDate(value) ? (
          <>{formatDate(value, locale)}</>
        ) : (
          <DisplayText text={value} full={full} />
        );
      }
      break;
    case 'url':
      if (typeof value === 'string') return <SafeLink href={value} />;
      break;
    case 'email':
      if (typeof value === 'string') return <SafeEmailLink address={value} />;
      break;
    case 'markdown':
      if (typeof value === 'string') {
        return full ? <Markdown source={value} /> : <TruncatedText text={firstLine(value)} />;
      }
      break;
    case 'yaml':
      if (typeof value === 'string') return <Monospace text={value} full={full} />;
      break;
    case 'number':
      if (typeof value === 'number') return <>{formatNumber(value, locale)}</>;
      break;
    case 'boolean':
      if (typeof value === 'boolean') return <BooleanText value={value} />;
      break;
    case 'timer':
      if (typeof value === 'string') {
        return isValidDate(value) ? (
          <TimerValue value={value} locale={locale} />
        ) : (
          <DisplayText text={value} full={full} />
        );
      }
      break;
    case 'labeled-url':
      if (isLabeledUrl(value)) return <LabeledLink value={value} full={full} />;
      break;
    case 'object':
    case 'unknown':
      break;
  }
  return <Monospace text={toJson(value)} full={full} />;
}

/** One non-array value, inside its label when `schema` gives it an enum color. */
function ScalarValue(props: {
  readonly value: unknown;
  readonly schema: unknown;
  readonly locale: Locale;
  readonly full: boolean;
}): JSX.Element {
  const { value, schema, locale, full } = props;
  const kind = scalarKind(schema);
  const color = enumColorOf(schema, value);
  if (color === undefined) {
    return <PlainValue value={value} kind={kind} locale={locale} full={full} />;
  }
  // A label is inline, so it holds a markdown value as its source text, not as blocks.
  const inlineKind = kind === 'markdown' ? 'text' : kind;
  return (
    <EnumLabel
      value={<PlainValue value={value} kind={inlineKind} locale={locale} full={full} />}
      color={color}
    />
  );
}

/** What goes between two array items: a comma, seen only where neither one is a label. */
function ArraySeparator({ labelled }: { readonly labelled: boolean }): JSX.Element {
  if (!labelled) return <>{ARRAY_SEPARATOR}</>;
  return (
    <>
      <span className="sr-only">,</span>{' '}
    </>
  );
}

interface PropertyValueProps {
  readonly value: unknown;
  readonly schema: PropertyDefinition;
  readonly locale: Locale;
}

/**
 * One property value of an entity, rendered by its blueprint property definition. With
 * `full`, nothing is cut: no truncation, every array item, and markdown rendered whole.
 */
export function PropertyValue(
  props: PropertyValueProps & { readonly full?: boolean },
): JSX.Element {
  const { value, locale } = props;
  const full = props.full ?? false;
  const itemSchema = arrayItemSchema(props.schema);
  if (itemSchema === undefined) {
    return <ScalarValue value={value} schema={props.schema} locale={locale} full={full} />;
  }
  if (value === null || value === undefined) return <EmptyMarker />;
  if (!Array.isArray(value)) return <Monospace text={toJson(value)} full={full} />;
  if (value.length === 0) return <EmptyMarker />;
  const items: readonly unknown[] = value;
  const shownCount = full ? items.length : MAX_ARRAY_ITEMS;
  const hidden = items.length - shownCount;
  const isLabelled = (item: unknown): boolean => enumColorOf(itemSchema.items, item) !== undefined;
  return (
    <>
      {items.slice(0, shownCount).map((item, index) => (
        // Items have no identity of their own, and the list never reorders.
        <span key={index}>
          {index > 0 && (
            <ArraySeparator labelled={isLabelled(item) || isLabelled(items[index - 1])} />
          )}
          <ScalarValue value={item} schema={itemSchema.items} locale={locale} full={full} />
        </span>
      ))}
      {hidden > 0 && (
        <>
          {' '}
          <MoreCount count={hidden} />
        </>
      )}
    </>
  );
}

/** One property value in a table cell: truncated, markdown as its first line. */
export function PropertyCell(props: PropertyValueProps): JSX.Element {
  return <PropertyValue {...props} />;
}
