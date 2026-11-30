'use client';
import { ReactNode } from 'react';
import { PortalShell } from '@/components/portal/PortalShell';
import { SessionProvider } from '@/lib/session';

export default function PortalLayout({ children }: { children: ReactNode }) {
  return <SessionProvider portal><PortalShell>{children}</PortalShell></SessionProvider>;
}
