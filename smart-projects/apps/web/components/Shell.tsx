'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { Icon } from './icons';

interface NavItem { href: string; label: TKey; icon: string; perms?: string[]; anyScope?: boolean }
const NAV: { group?: TKey; items: NavItem[] }[] = [
  { items: [{ href: '/', label: 'nav_dashboard', icon: 'dashboard', perms: ['dashboard.view'] }] },
  {
    group: 'nav_work',
    items: [
      { href: '/projects', label: 'nav_projects', icon: 'folder', perms: ['projects.view'], anyScope: true },
      { href: '/my-tasks', label: 'nav_my_tasks', icon: 'checklist' },
      { href: '/contacts', label: 'nav_contacts', icon: 'contact', perms: ['contacts.view'], anyScope: true },
      { href: '/quotations', label: 'nav_quotations', icon: 'quote', perms: ['quotations.view'], anyScope: true },
      { href: '/my-work', label: 'nav_my_work', icon: 'flag', perms: ['execution.view'], anyScope: true },
      { href: '/installations', label: 'nav_installations', icon: 'calendar', perms: ['execution.view'], anyScope: true },
      { href: '/receivables', label: 'nav_receivables', icon: 'coins', perms: ['finance.view'], anyScope: true },
      { href: '/supplier-invoices', label: 'nav_supplier_invoices', icon: 'quote', perms: ['finance.view'], anyScope: true },
      { href: '/maintenance', label: 'nav_maintenance', icon: 'shield', perms: ['warranty.view'], anyScope: true },
      { href: '/messages', label: 'nav_messages', icon: 'contact', perms: ['contacts.view'], anyScope: true },
      { href: '/rfqs', label: 'nav_rfqs', icon: 'quote', perms: ['procurement.view'], anyScope: true },
      { href: '/purchase-orders', label: 'nav_purchasing', icon: 'cart', perms: ['purchase_orders.view'], anyScope: true },
      { href: '/stock', label: 'nav_stock', icon: 'box', perms: ['inventory.view'], anyScope: true },
      { href: '/catalog', label: 'nav_catalog', icon: 'layers', perms: ['catalog.view'], anyScope: true },
      { href: '/samples', label: 'nav_samples', icon: 'tag', perms: ['catalog.view'], anyScope: true },
    ],
  },
  {
    group: 'nav_ai_group',
    items: [
      { href: '/ai', label: 'nav_ai', icon: 'spark', perms: ['ai_council.view'], anyScope: true },
      { href: '/approvals', label: 'nav_approvals', icon: 'approve', perms: ['approvals.view'], anyScope: true },
      { href: '/reports', label: 'nav_reports', icon: 'chart', perms: ['reports.view'], anyScope: true },
      { href: '/documents', label: 'nav_documents', icon: 'archive', perms: ['documents.view', 'finance.view', 'purchase_orders.view'], anyScope: true },
    ],
  },
  {
    group: 'nav_settings',
    items: [
      { href: '/settings/companies', label: 'nav_companies', icon: 'building', perms: ['settings.view'] },
      { href: '/settings/branches', label: 'nav_branches', icon: 'branch', perms: ['settings.view'] },
      { href: '/settings/users', label: 'nav_users', icon: 'users', perms: ['users.view'] },
      { href: '/settings/roles', label: 'nav_roles', icon: 'shield', perms: ['roles.view'] },
      { href: '/settings/sectors', label: 'nav_sectors', icon: 'layers', perms: ['settings.view'] },
      { href: '/settings/teams', label: 'nav_teams', icon: 'users', perms: ['execution.create', 'settings.edit'] },
      { href: '/settings/warehouses', label: 'nav_warehouses', icon: 'warehouse', perms: ['inventory.view'], anyScope: true },
      { href: '/settings/finance', label: 'nav_finance_settings', icon: 'coins', perms: ['settings.view'] },
      { href: '/settings/pricing', label: 'nav_pricing', icon: 'coins', perms: ['settings.view'] },
      { href: '/settings/print', label: 'nav_print_settings', icon: 'print', perms: ['settings.view'] },
      { href: '/settings/audit', label: 'nav_audit', icon: 'history', perms: ['audit_log.view'] },
      { href: '/settings/security', label: 'nav_security', icon: 'lock', perms: ['users.view'] },
      { href: '/settings/integrations', label: 'nav_integrations', icon: 'link', perms: ['integrations.view'] },
      { href: '/settings/subscription', label: 'nav_subscription', icon: 'coins', perms: ['settings.view'] },
    ],
  },
  { items: [{ href: '/account', label: 'nav_account', icon: 'lock' }] },
];

const COLLAPSE_KEY = 'sp.sidebar.collapsed';

export function Shell({ children }: { children: ReactNode }) {
  const { t, locale, setLocale } = useI18n();
  const { me, can, canAny } = useSession();
  const path = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [animate, setAnimate] = useState(false);

  useEffect(() => { try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === '1'); } catch { /* storage unavailable */ } }, []);
  useEffect(() => { setDrawer(false); }, [path]);

  const toggle = () => {
    const v = !collapsed; setAnimate(true); setCollapsed(v);
    try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  const switchLang = async () => {
    const next = locale === 'ar' ? 'en' : 'ar';
    setLocale(next);
    await api('/auth/me', { method: 'PATCH', body: { locale: next } }).catch(() => undefined);
  };
  const logout = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => undefined); router.replace('/login'); };
  const switchTenant = async (tenantId: string) => {
    await api('/auth/switch-tenant', { method: 'POST', body: { tenantId } });
    window.location.assign('/');
  };

  const initials = me.user.full_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('');

  return (
    <div className={`shell ${collapsed ? 'is-collapsed' : ''} ${drawer ? 'drawer-open' : ''} ${animate ? 'animate' : ''}`}>
      <aside className="sidebar" aria-label={t('menu')}>
        <div className="brand">
          <img src="/logo-mark.svg" alt="" width={36} height={36} />
          <div className="brand-text">
            <strong>SMART <span>PROJECTS</span></strong>
            <small lang="ar">سمارت بروجكتس</small>
          </div>
        </div>
        <nav>
          {NAV.map((g, i) => {
            const items = g.items.filter((it) => !it.perms || (it.anyScope ? canAny(...it.perms) : can(...it.perms)));
            if (!items.length) return null;
            return (
              <div className="nav-group" key={i}>
                {g.group && <div className="nav-group-label">{t(g.group)}</div>}
                {items.map((it) => {
                  const active = it.href === '/' ? path === '/' : path === it.href || path.startsWith(it.href + '/');
                  return (
                    <Link key={it.href} href={it.href} className={`nav-link ${active ? 'active' : ''}`}
                      aria-current={active ? 'page' : undefined} title={collapsed ? t(it.label) : undefined}>
                      <Icon name={it.icon} /><span>{t(it.label)}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <button type="button" className="collapse-btn" onClick={toggle} aria-label={collapsed ? t('expand') : t('collapse')}>
          <Icon name="collapse" /><span>{t('collapse')}</span>
        </button>
      </aside>
      <div className="scrim" onClick={() => setDrawer(false)} aria-hidden="true" />

      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label={t('menu')}><Icon name="menu" /></button>
          <div className="tenant">
            <span className="tenant-name">{me.tenant.name}</span>
            {me.tenants.length > 1 && (
              <select aria-label={t('switch_tenant')} className="tenant-switch" value={me.tenant.id} onChange={(e) => switchTenant(e.target.value)}>
                {me.tenants.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </div>
          <div className="topbar-actions">
            <button type="button" className="btn btn-ghost" onClick={switchLang} lang={locale === 'ar' ? 'en' : 'ar'}>
              <Icon name="globe" size={18} />{t('language')}
            </button>
            <div className="user-chip" title={me.user.email}><span className="avatar" aria-hidden="true">{initials}</span>
              <span className="user-name">{me.user.full_name}</span></div>
            <button type="button" className="icon-btn" onClick={logout} aria-label={t('logout')} title={t('logout')}><Icon name="logout" /></button>
          </div>
        </header>
        <main className="content" id="content">{children}</main>
      </div>
    </div>
  );
}
