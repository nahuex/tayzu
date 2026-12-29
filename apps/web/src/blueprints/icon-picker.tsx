/** The icon of a blueprint or of an item, chosen with a search (061 design D3). */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

import { CatalogIcon, useIconNames } from '../lib/icons/catalog-icon.js';

export function IconPicker(props: {
  readonly value: string | undefined;
  readonly error: string | undefined;
  readonly onChange: (icon: string | undefined) => void;
}): React.JSX.Element {
  const { value, error } = props;
  const { t } = useTranslation('blueprints');
  const names = useIconNames();
  const [isOpen, setIsOpen] = useState(false);
  const choose = (icon: string | undefined): void => {
    props.onChange(icon);
    setIsOpen(false);
  };
  return (
    <div className="flex flex-col items-start gap-2">
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-invalid={error === undefined ? undefined : true}
          >
            {value !== undefined && <CatalogIcon name={value} />}
            {t('icon.choose', { name: value ?? t('icon.none') })}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label={t('icon.label')} className="w-72 p-0">
          <Command label={t('icon.label')}>
            <CommandInput placeholder={t('icon.search')} aria-label={t('icon.search')} />
            <CommandList aria-label={t('icon.label')}>
              <CommandEmpty>{t('icon.empty')}</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value={t('icon.none')}
                  onSelect={() => {
                    choose(undefined);
                  }}
                >
                  {t('icon.none')}
                </CommandItem>
                {names.map((name) => (
                  <CommandItem
                    key={name}
                    value={name}
                    onSelect={() => {
                      choose(name);
                    }}
                  >
                    <CatalogIcon name={name} />
                    {name}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {error !== undefined && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
