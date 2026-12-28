/** The level of an entity in a scorecard (012 design D8). Its text says it, and never only the color. */
import { EnumLabel, type EnumColor } from '../catalog/enum-label.js';

/** The colors of Port, as the ones that the app has. */
const COLORS: Readonly<Record<string, EnumColor>> = {
  blue: 'blue',
  paleBlue: 'blue',
  turquoise: 'teal',
  orange: 'orange',
  purple: 'purple',
  pink: 'pink',
  yellow: 'yellow',
  gold: 'yellow',
  green: 'green',
  lime: 'green',
  olive: 'green',
  red: 'red',
  bronze: 'brown',
  brown: 'brown',
  silver: 'gray',
  darkGray: 'gray',
  lightGray: 'gray',
};

export interface Level {
  readonly title: string;
  readonly color: string;
}

export function levelColor({ color }: Level): EnumColor {
  return (Object.hasOwn(COLORS, color) ? COLORS[color] : undefined) ?? 'gray';
}

export function LevelBadge({ level }: { readonly level: Level }): React.JSX.Element {
  return <EnumLabel value={level.title} color={levelColor(level)} />;
}
