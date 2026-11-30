'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { api } from '@/lib/api';
import { fill, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

export interface PortalMe { kind: 'customer' | 'supplier'; contact: { id: string; name: string; company_name: string | null; phone: string | null; email: string | null;
  vat_number: string | null; city: string | null; address: string | null }; company: { name_ar: string; name_en: string | null } | null; unread: number }

/** The portal frame: the company's identity, a few links, language and sign-out. No staff navigation at all. */
export function PortalShell({ children }: { children: ReactNode }) {
  const { t, locale, setLocale } = useI18n();
  const { me } = useSession();
  const router = useRouter();
  const path = usePathname();
  const [pm, setPm] = useState<PortalMe | null>(null);
  useEffect(() => { api<PortalMe>('/portal/me').then(setPm).catch(() => undefined); }, [path]);
  const logout = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => undefined); router.replace('/login'); };
  const switchLang = async () => {
    const next = locale === 'ar' ? 'en' : 'ar';
    await api('/auth/me', { method: 'PATCH', body: { locale: next } }).catch(() => undefined);
    setLocale(next);
  };
  const links = me.kind === 'customer'
    ? [{ href: '/portal', label: t('portal_my_projects'), icon: 'folder' }, { href: '/portal/messages', label: t('portal_messages'), icon: 'contact', badge: pm?.unread }]
    : [{ href: '/portal', label: t('portal_supplier_home'), icon: 'dashboard' }, { href: '/portal/messages', label: t('portal_messages'), icon: 'contact', badge: pm?.unread }];
  return (
    <div className="portal">
      <header className="portal-head">
        <div className="portal-brand">
          <img src="/logo-mark.svg" alt="" width={36} height={36} />
          <div><strong>{pm?.company ? (locale === 'ar' ? pm.company.name_ar : pm.company.name_en ?? pm.company.name_ar) : t('app_name')}</strong>
            <div className="small">{t('portal_title')}</div></div>
        </div>
        <nav className="portal-nav">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className={path === l.href ? 'active' : ''}><Icon name={l.icon} size={18} />{l.label}
              {!!l.badge && <span className="nav-badge">{l.badge}</span>}</Link>))}
        </nav>
        <div className="portal-tools">
          <button type="button" className="btn btn-ghost btn-sm" onClick={switchLang}><Icon name="globe" size={16} />{t('language')}</button>
          <button type="button" className="icon-btn" onClick={logout} aria-label={t('logout')} title={t('logout')}><Icon name="logout" /></button>
        </div>
      </header>
      <main className="portal-main">
        {pm && <p className="portal-hello">{fill(t('portal_welcome'), { name: pm.contact.name })}</p>}
        {children}
      </main>
      <footer className="portal-foot small muted">SMART PROJECTS · {t('app_tagline')}</footer>
    </div>
  );
}
