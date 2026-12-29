/**
 * The colored label of an enum value (047 design D3). Its text is always present, so color
 * is never the only signal. The tokens are in `src/index.css`.
 */
import type { ReactNode } from 'react';

/** Whole class names: Tailwind only emits a class it finds written in the sources. */
const COLOR_CLASSES = {
  blue: 'bg-enum-blue-bg text-enum-blue-fg',
  teal: 'bg-enum-teal-bg text-enum-teal-fg',
  green: 'bg-enum-green-bg text-enum-green-fg',
  yellow: 'bg-enum-yellow-bg text-enum-yellow-fg',
  orange: 'bg-enum-orange-bg text-enum-orange-fg',
  red: 'bg-enum-red-bg text-enum-red-fg',
  pink: 'bg-enum-pink-bg text-enum-pink-fg',
  purple: 'bg-enum-purple-bg text-enum-purple-fg',
  brown: 'bg-enum-brown-bg text-enum-brown-fg',
  gray: 'bg-enum-gray-bg text-enum-gray-fg',
} as const;

export type EnumColor = keyof typeof COLOR_CLASSES;
export const ENUM_COLORS = Object.keys(COLOR_CLASSES) as EnumColor[];

function isEnumColor(color: unknown): color is EnumColor {
  return typeof color === 'string' && Object.hasOwn(COLOR_CLASSES, color);
}

/**
 * The color that `enumColors` of `schema` gives to `value`, own keys only; `undefined` when
 * there is none or the app does not know it. `schema` is `unknown`, as in `cells.tsx`.
 */
export function enumColorOf(schema: unknown, value: unknown): EnumColor | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof schema !== 'object' || schema === null) return undefined;
  const { enumColors } = schema as { enumColors?: unknown };
  if (typeof enumColors !== 'object' || enumColors === null) return undefined;
  const key = String(value);
  if (!Object.hasOwn(enumColors, key)) return undefined;
  const color = (enumColors as Record<string, unknown>)[key];
  return isEnumColor(color) ? color : undefined;
}

/** `value` in a label of `color`; as it is with no color, or one the app does not know. */
export function EnumLabel(props: {
  readonly value: ReactNode;
  readonly color: string | undefined;
}): React.JSX.Element {
  const { value, color } = props;
  if (!isEnumColor(color)) return <>{value}</>;
  return (
    <span
      className={`inline-block max-w-full rounded-md px-1.5 py-0.5 text-xs font-medium break-words ${COLOR_CLASSES[color]}`}
    >
      {value}
    </span>
  );
}
