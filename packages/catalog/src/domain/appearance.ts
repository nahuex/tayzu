/**
 * The parser of an organization's appearance (047 design D6): the display
 * name, the icon and the banner. The banner is plain text: an address or
 * markup in it stays as the same characters. Pure.
 */
import { z } from 'zod';
import { invalidField, parseDocument, parseLabel, parseObject } from './customization-document.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { parseLocalizedText, type LocalizedText } from './localized-text.js';
import { CONTROL_CHARACTER } from './search-query.js';

const DISPLAY_NAME_MAX_LENGTH = 64;
const BANNER_TEXT_MAX_LENGTH = 280;

const BANNER_LEVELS = ['info', 'warning', 'critical'] as const;
export type AppearanceBannerLevel = (typeof BANNER_LEVELS)[number];

export interface AppearanceBanner {
  text: LocalizedText;
  level: AppearanceBannerLevel;
  /** ISO 8601 date and time with `Z` or an offset, so it is one instant. */
  endsAt?: string;
}

export interface OrganizationAppearance {
  displayName?: string;
  icon?: string;
  banner?: AppearanceBanner;
}

/** Also refuses a date the calendar does not have, which `Date.parse` rolls over. */
const INSTANT = z.iso.datetime({ offset: true });

/** Any name is accepted: the app falls back when its library has no such icon (Q3). */
function parseIcon(value: unknown, limits: CatalogLimits): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > limits.icon.maxLength ||
    CONTROL_CHARACTER.test(value) ||
    !value.isWellFormed()
  ) {
    invalidField('/icon', 'Icon is invalid');
  }
  return value;
}

function parseBannerText(value: unknown): LocalizedText {
  const text = parseLocalizedText(value, '/banner/text', BANNER_TEXT_MAX_LENGTH);
  for (const [locale, content] of Object.entries(text) as [string, string][]) {
    // PostgreSQL cannot store a null character or an unpaired surrogate in `jsonb`.
    if (content.trim() === '' || content.includes('\0') || !content.isWellFormed()) {
      invalidField(`/banner/text/${locale}`, 'Banner text is blank or has an invalid character');
    }
  }
  return text;
}

function parseBanner(value: unknown): AppearanceBanner {
  const banner = parseObject(value, '/banner', ['text', 'level', 'endsAt']);
  const text = parseBannerText(banner['text']);

  const level = BANNER_LEVELS.find((known) => known === banner['level']);
  if (level === undefined) {
    invalidField('/banner/level', 'Level must be info, warning or critical');
  }

  if (banner['endsAt'] === undefined) return { text, level };
  const endsAt = INSTANT.safeParse(banner['endsAt']);
  if (!endsAt.success) {
    invalidField('/banner/endsAt', 'End time must be an ISO 8601 date and time with an offset');
  }
  return { text, level, endsAt: endsAt.data };
}

/** Parses an untrusted appearance document. Every part is optional. */
export function parseAppearance(
  input: unknown,
  limits: CatalogLimits = defaultCatalogLimits,
): OrganizationAppearance {
  const document = parseDocument(input, 'appearance', limits);
  const { displayName, icon, banner } = parseObject(document, '', [
    'displayName',
    'icon',
    'banner',
  ]);
  return {
    ...(displayName !== undefined && {
      displayName: parseLabel(displayName, '/displayName', DISPLAY_NAME_MAX_LENGTH),
    }),
    ...(icon !== undefined && { icon: parseIcon(icon, limits) }),
    ...(banner !== undefined && { banner: parseBanner(banner) }),
  };
}
