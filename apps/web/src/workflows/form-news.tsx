/** Says which fields appeared and which ones went away, for who does not see them (010 D1). */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { currentLocale } from '../i18n/i18n.js';

import { titleOf } from './input-field.js';
import type { FormAnswer } from './live-form.js';
import type { LaunchInput } from './workflow-queries.js';

const visibleOf = (answer: FormAnswer): readonly string[] =>
  answer.fields.filter(({ visible }) => visible).map(({ identifier }) => identifier);

export function FormNews(props: {
  readonly inputs: readonly LaunchInput[];
  readonly answer: FormAnswer;
}): React.JSX.Element {
  const { inputs, answer } = props;
  const { t, i18n } = useTranslation('workflows');
  const [seen, setSeen] = useState({
    visible: visibleOf(answer),
    added: [] as readonly string[],
    removed: [] as readonly string[],
  });
  const visible = visibleOf(answer);
  if (visible.join() !== seen.visible.join()) {
    setSeen({
      visible,
      added: visible.filter((name) => !seen.visible.includes(name)),
      removed: seen.visible.filter((name) => !visible.includes(name)),
    });
  }
  const say = (key: 'added' | 'removed'): string => {
    const names = seen[key];
    if (names.length === 0) return '';
    const locale = currentLocale(i18n);
    const titles = inputs
      .filter(({ identifier }) => names.includes(identifier))
      .map((input) => titleOf(input, locale))
      .join(', ');
    return t(`form.${key}`, { count: names.length, titles });
  };
  return (
    <p role="status" className="sr-only">
      {[say('added'), say('removed')].filter((text) => text !== '').join('. ')}
    </p>
  );
}
