'use client';
import Link from 'next/link';
import QRCode from 'qrcode';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Button, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';

interface Sample { id: string; code: string; sku: string; item_name_ar: string; item_name_en: string | null; color_name: string | null; color_hex: string | null }

/** A4 sheet of sample labels (3 × 8). Each QR encodes the sample code, which the catalogue search and lookup understand. */
export default function SampleLabels() {
  const { t, locale } = useI18n();
  const ids = (useSearchParams().get('ids') ?? '').split(',').filter(Boolean);
  const [labels, setLabels] = useState<(Sample & { qr: string })[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<Sample[]>('/samples').then(async (all) => {
      const chosen = all.filter((s) => ids.length === 0 || ids.includes(s.id));
      setLabels(await Promise.all(chosen.map(async (s) => ({
        ...s, qr: await QRCode.toString(s.code, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#0B1F3A', light: '#FFFFFF' } }),
      }))));
    }).catch((e) => setError(errorText(e, t)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  if (!labels) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  return (
    <div className="labels-page">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <Link className="btn btn-secondary" href="/samples">{t('back')}</Link>
        <Button icon="tag" onClick={() => window.print()}>{t('m_print_now')}</Button>
      </div>
      <div className="labels-sheet">
        {labels.map((s) => (
          <div key={s.id} className="label" data-label={s.code}>
            <div className="label-qr" role="img" aria-label={s.code} dangerouslySetInnerHTML={{ __html: s.qr }} />
            <div className="label-text">
              <strong dir="ltr">{s.code}</strong>
              <span>{locale === 'ar' ? s.item_name_ar : s.item_name_en ?? s.item_name_ar}</span>
              <small dir="ltr">{s.sku}{s.color_name ? ` · ${s.color_name}` : ''}</small>
              {s.color_hex && <i className="label-swatch" style={{ background: s.color_hex }} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
