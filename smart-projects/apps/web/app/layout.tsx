import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import { ReactNode } from 'react';
import { I18nProvider } from '@/lib/i18n';
import { dirOf, Locale, LOCALE_COOKIE } from '@/lib/locale';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'SMART PROJECTS — سمارت بروجكتس', template: '%s · SMART PROJECTS' },
  description: 'Smart project management ecosystem',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0B1F3A' };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const value = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale: Locale = value === 'en' ? 'en' : 'ar';
  return (
    <html lang={locale} dir={dirOf(locale)}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Inter:wght@400;500;600;700&family=Montserrat:wght@600;700&family=Tajawal:wght@500;700;800&display=swap" />
      </head>
      <body>
        <I18nProvider locale={locale}>{children}</I18nProvider>
      </body>
    </html>
  );
}
