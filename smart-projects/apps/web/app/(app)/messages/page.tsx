'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Msg, Thread } from '@/components/msg/Thread';
import { Alert, Badge, Card, Empty, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface T { contact_id: string; name: string; kind: string; last_at: string; unread: number; last_body: string }

function Inbox() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const router = useRouter();
  const contact = useSearchParams().get('contact');
  const [threads, setThreads] = useState<T[] | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [error, setError] = useState('');
  const loadThreads = useCallback(() => api<T[]>('/messages').then(setThreads).catch((e) => setError(errorText(e, t))), [t]);
  const loadMsgs = useCallback(async () => { if (contact) { setMsgs(await api<Msg[]>(`/contacts/${contact}/messages`)); void loadThreads(); } }, [contact, loadThreads]);
  useEffect(() => { void loadThreads(); }, [loadThreads]);
  useEffect(() => { loadMsgs().catch((e) => setError(errorText(e, t))); }, [loadMsgs, t]);
  const current = threads?.find((x) => x.contact_id === contact);
  return (
    <>
      <PageHeader title={t('msg_title')} hint={t('msg_hint')} />
      <Alert>{error}</Alert>
      <div className="inbox">
        <Card className="inbox-list">
          {!threads ? <Empty>{t('loading')}</Empty> : !threads.length ? <Empty>{t('msg_none')}</Empty> : <ul className="list">{threads.map((x) => (
            <li key={x.contact_id}><button className={`list-btn ${x.contact_id === contact ? 'active' : ''}`} onClick={() => router.replace(`/messages?contact=${x.contact_id}`)}>
              <span><strong>{x.name}</strong> {x.unread > 0 && <Badge tone="gold">{x.unread}</Badge>}<div className="small muted ellipsis">{x.last_body}</div></span>
              <span className="small muted">{fmtDate(x.last_at, locale)}</span></button></li>))}</ul>}
        </Card>
        <Card title={current?.name ?? (contact ? '' : t('msg_title'))}>
          {!contact ? <Empty>{t('msg_pick')}</Empty> : canAny('contacts.edit')
            ? <Thread messages={msgs} mine="to_contact" onSend={async (body) => { await api(`/contacts/${contact}/messages`, { method: 'POST', body: { body } }); await loadMsgs(); }} />
            : <><Thread messages={msgs} mine="to_contact" onSend={async () => { setError(t('msg_readonly')); }} /></>}
        </Card>
      </div>
    </>
  );
}
export default function Page() { return <Suspense><Inbox /></Suspense>; }
