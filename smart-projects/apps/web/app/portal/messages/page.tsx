'use client';
import { useCallback, useEffect, useState } from 'react';
import { Msg, Thread } from '@/components/msg/Thread';
import { Alert, Card } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';

export default function PortalMessages() {
  const { t } = useI18n();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => api<Msg[]>('/portal/messages').then(setMsgs).catch((e) => setError(errorText(e, t))), [t]);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      <h1 className="portal-title">{t('portal_messages')}</h1>
      <Alert>{error}</Alert>
      <Card><Thread messages={msgs} mine="from_contact" onSend={async (body) => { await api('/portal/messages', { method: 'POST', body: { body } }); await load(); }} /></Card>
    </>
  );
}
