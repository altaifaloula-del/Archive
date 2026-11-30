'use client';
import { Badge } from '@/components/ui';
import { TKey, useI18n } from '@/lib/i18n';

type Tone = 'neutral' | 'gold' | 'success' | 'danger' | 'navy';
const WO: Record<string, Tone> = { draft: 'neutral', released: 'gold', in_progress: 'navy', completed: 'success', cancelled: 'danger' };
const JOB: Record<string, Tone> = { scheduled: 'gold', in_progress: 'navy', completed: 'success', cancelled: 'danger' };

export function WoBadge({ status }: { status: string }) { const { t } = useI18n(); return <Badge tone={WO[status]}>{t(`wos_${status}` as TKey)}</Badge>; }
export function JobBadge({ status }: { status: string }) { const { t } = useI18n(); return <Badge tone={JOB[status]}>{t(`inss_${status}` as TKey)}</Badge>; }

export interface Team { id: string; name: string; kind: 'installation' | 'workshop'; color: string; is_active: boolean; leader_membership_id: string | null;
  members: { membership_id: string; full_name: string }[] }

/** Time of day in Riyadh, 24h. */
export const fmtTime = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Riyadh' }).format(new Date(iso));
export const fmtWeekday = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Asia/Riyadh' }).format(new Date(iso));
/** "2026-12-03" + "09:30" in Riyadh → ISO with offset. */
export const riyadhIso = (day: string, time: string) => `${day}T${time}:00+03:00`;
export const mm = (v: number | null | undefined) => (v == null ? '—' : `${(v / 10).toLocaleString('en-US', { maximumFractionDigits: 1 })}`);
