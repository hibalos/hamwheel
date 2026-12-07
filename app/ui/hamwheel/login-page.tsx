import type * as React from 'react';
import { Button, Card, PasswordField, Separator, ThemeToggle } from '../primitives/index.js';
import { getUiStrings, type DashboardLang } from './i18n.js';
import { LangSwitch } from './lang-switch.js';

export interface LoginPageProps {
  lang: DashboardLang;
  errorMessage?: string;
}

export function LoginPage({ lang, errorMessage }: LoginPageProps): React.JSX.Element {
  const t = getUiStrings(lang);
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
      <Card className="p-6 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="m-0 text-xl font-bold tracking-tight text-ink">{t.loginHeading}</h1>
            <p className="mt-1 mb-0 text-sm text-ink-muted">{t.loginSubtitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <LangSwitch lang={lang} t={t} />
            <ThemeToggle ariaLabel={t.themeToggleAria} />
          </div>
        </div>
        <form method="POST" action="/" className="mt-5 flex flex-col gap-4">
          <input type="hidden" name="action" value="login" />
          <input type="hidden" name="lang" value={lang} />
          <PasswordField
            name="token"
            label={t.viewerTokenLabel}
            errorMessage={errorMessage}
            toggleLabel={t.showPasswordAria}
            autoFocus
          />
          <Button type="submit" fullWidth>
            {t.signIn}
          </Button>
        </form>
        <Separator className="my-5" />
        <p className="m-0 rounded-lg bg-surface-subtle px-3 py-2.5 text-xs leading-relaxed text-ink-secondary">
          {t.disclaimer}
        </p>
      </Card>
    </main>
  );
}
