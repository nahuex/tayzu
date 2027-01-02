/**
 * The header's user menu (design D12, Shell, and D11): the user's name, the
 * organization's name and the localized role, from the session (`GET /v1/me`), the MFA
 * enrolment page when the user is not enrolled (Q74), the appearance settings for who may
 * change them (047 D8), the blueprints (061 D1), the teams (053 D7), the integrations (004 D12),
 * the secrets of the workflows (006 D14) and the audit log (015 D6) for administrators, and sign-out. Server strings are rendered as text only.
 * The menu is not modal: a modal Radix menu hides the rest of the page with `aria-hidden`
 * while its controls stay focusable (axe `aria-hidden-focus`, design D16). Focus still
 * moves into the menu, and Escape returns it to the trigger.
 */
import { Link } from '@tanstack/react-router';
import { UserIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import type { Me } from '../api/auth-client.js';

import { isAdministrator } from './session-gate.js';

export function UserMenu({
  me,
  canUpdateAppearance,
  onSignOut,
}: {
  me: Me | undefined;
  /** The server's answer, never a guess from the role. */
  canUpdateAppearance: boolean;
  onSignOut: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('userMenu.label')}>
          <UserIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        {me !== undefined && (
          <>
            <DropdownMenuLabel className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-foreground">{me.user.name}</span>
              <span>{me.organization.name}</span>
              <span>{t(`role.${me.role}`)}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        {me?.mfa.enrolled === false && (
          <DropdownMenuItem asChild>
            <Link to="/mfa/enrol">{t('userMenu.setUpMfa')}</Link>
          </DropdownMenuItem>
        )}
        {canUpdateAppearance && (
          <DropdownMenuItem asChild>
            <Link to="/settings/appearance">{t('appearance.title')}</Link>
          </DropdownMenuItem>
        )}
        {me !== undefined && isAdministrator(me) && (
          <>
            <DropdownMenuItem asChild>
              <Link to="/settings/blueprints">{t('userMenu.blueprints')}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/settings/teams">{t('teams.title')}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/settings/integrations">{t('integrations.title')}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/settings/workflow-secrets">{t('userMenu.workflowSecrets')}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/settings/audit-log">{t('userMenu.auditLog')}</Link>
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onSelect={onSignOut}>{t('signOut')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
