'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { Button, Empty, Textarea } from '@/components/ui';
import { fmtDate, useI18n } from '@/lib/i18n';

export interface Msg { id: string; direction: 'from_contact' | 'to_contact'; body: string; created_at: string; project_name?: string | null; sent_by_name?: string | null }

/** A conversation. `mine` decides which side is "us" (the portal user or the company). */
export function Thread({ messages, mine, onSend }: { messages: Msg[]; mine: Msg['direction']; onSend: (body: string) => Promise<void> }) {
  const { t, locale } = useI18n();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [messages.length]);
  const send = async (e: FormEvent) => {
    e.preventDefault(); if (!body.trim()) return; setBusy(true);
    try { await onSend(body.trim()); setBody(''); } finally { setBusy(false); }
  };
  return (
    <div className="thread">
      <div className="thread-list">
        {!messages.length ? <Empty>{t('portal_no_messages')}</Empty> : messages.map((m) => (
          <div key={m.id} className={`bubble ${m.direction === mine ? 'mine' : 'theirs'}`}>
            {m.project_name && <div className="small muted">{m.project_name}</div>}
            <div className="bubble-body">{m.body}</div>
            <div className="small muted">{m.sent_by_name ? `${m.sent_by_name} · ` : ''}{fmtDate(m.created_at, locale)}</div>
          </div>))}
        <div ref={end} />
      </div>
      <form className="thread-form" onSubmit={send}>
        <Textarea aria-label={t('portal_write')} placeholder={t('portal_write')} rows={2} value={body} onChange={(e) => setBody(e.target.value)} />
        <Button type="submit" disabled={busy || !body.trim()}>{t('portal_send')}</Button>
      </form>
    </div>
  );
}
