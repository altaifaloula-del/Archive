'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export interface PrintSettings { paper: 'A4' | 'A5'; orientation: 'portrait' | 'landscape'; header_note: string | null; footer_note: string | null; show_qr: boolean;
  has_logo: boolean; updated_at: string | null }
let cache: Promise<PrintSettings | null> | null = null;
/** The tenant's print settings, fetched once per page load (every printed document uses them). */
export function usePrintSettings() {
  const [s, setS] = useState<PrintSettings | null>(null);
  useEffect(() => {
    cache ??= api<PrintSettings>('/print-settings').catch(() => null);
    void cache.then(setS);
  }, []);
  return s;
}
export const resetPrintSettings = () => { cache = null; };

/** The fixed SMART PROJECTS mark, and the company's own logo next to it when one is set. */
export function PrintBrand({ settings }: { settings?: PrintSettings | null }) {
  const own = usePrintSettings();
  const s = settings ?? own;
  return (
    <div className="print-brand">
      <img src="/logo-horizontal.svg" alt="SMART PROJECTS" />
      {s?.has_logo && <img className="company-logo" src={`/api/print-settings/logo?v=${encodeURIComponent(s.updated_at ?? '')}`} alt="" />}
    </div>
  );
}

/** Sets the printed page size (A4/A5, portrait/landscape) for the current page. */
export function PaperStyle({ paper, orientation }: { paper: 'A4' | 'A5'; orientation: 'portrait' | 'landscape' }) {
  return <style>{`@page { size: ${paper} ${orientation}; margin: ${paper === 'A5' ? 7 : 10}mm; }`}</style>;
}
