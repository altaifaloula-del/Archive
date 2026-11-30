'use client';
import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, Me } from './api';
import { useI18n } from './i18n';

/** can(): tenant-wide permission. canAny(): the permission in any scope (company, branch or project). */
const SessionCtx = createContext<{ me: Me; can: (...keys: string[]) => boolean; canAny: (...keys: string[]) => boolean; reload: () => Promise<void> }>(null!);

/** Loads /auth/me; redirects to /login without a valid session. Aligns UI language with the user profile. */
export function SessionProvider({ children, portal = false }: { children: ReactNode; portal?: boolean }) {
  const router = useRouter();
  const { locale, setLocale, t } = useI18n();
  const [me, setMe] = useState<Me | null>(null);

  const reload = useCallback(async () => {
    try {
      setMe(await api<Me>('/auth/me'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace('/login');
      else throw e;
    }
  }, [router]);

  useEffect(() => { void reload(); }, [reload]);
  // Customers and suppliers live in the portal; staff in the main application.
  const wrongSide = !!me && (portal ? me.kind === 'staff' : me.kind !== 'staff');
  useEffect(() => { if (wrongSide) router.replace(portal ? '/' : '/portal'); }, [wrongSide, portal, router]);
  useEffect(() => {
    if (me && me.user.locale !== locale && !document.cookie.includes('sp_locale=')) setLocale(me.user.locale);
  }, [me, locale, setLocale]);

  const can = useCallback((...keys: string[]) => !!me && keys.some((k) => me.permissions.includes(k)), [me]);
  const canAny = useCallback((...keys: string[]) => !!me && keys.some((k) => me.permissions.includes(k) || me.scopedPermissions.some((s) => s.key === k)), [me]);
  if (!me || wrongSide) return <div className="boot" role="status">{t('loading')}</div>;
  return <SessionCtx.Provider value={{ me, can, canAny, reload }}>{children}</SessionCtx.Provider>;
}

export const useSession = () => useContext(SessionCtx);
