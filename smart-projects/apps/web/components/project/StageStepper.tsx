'use client';
import { useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Button, Field, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { Stage } from '@/lib/types';

export function StageStepper({ projectId, stages, current, editable, onMoved }:
  { projectId: string; stages: Stage[]; current: string; editable: boolean; onMoved: () => void }) {
  const { t, locale } = useI18n();
  const [target, setTarget] = useState<Stage | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const idx = stages.findIndex((s) => s.key === current);
  const name = (s: Stage) => (locale === 'ar' ? s.name_ar : s.name_en);

  const move = async () => {
    try { await api(`/projects/${projectId}/stage`, { method: 'POST', body: { stageKey: target!.key, note: note || undefined } }); setTarget(null); setNote(''); onMoved(); }
    catch (e) { setErr(errorText(e, t)); }
  };

  return (
    <>
      <ol className="stepper" aria-label={t('stage')}>
        {stages.map((s, i) => {
          const state = i < idx ? 'done' : i === idx ? 'current' : 'todo';
          return (
            <li key={s.key} className={state}>
              <button type="button" disabled={!editable || i === idx} aria-current={i === idx ? 'step' : undefined}
                onClick={() => { setErr(''); setTarget(s); }} title={editable && i !== idx ? `${t('move_to_stage')}: ${name(s)}` : name(s)}>
                <span className="dot">{state === 'done' ? <Icon name="check" size={12} /> : i + 1}</span>
                <span className="label">{name(s)}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <Modal open={!!target} title={`${t('move_to_stage')}: ${target ? name(target) : ''}`} onClose={() => setTarget(null)}
        footer={<><Button variant="secondary" onClick={() => setTarget(null)}>{t('cancel')}</Button><Button onClick={move}>{t('confirm')}</Button></>}>
        <div className="form">
          <Alert>{err}</Alert>
          <Field label={t('stage_note')}>{(id) => <Textarea id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        </div>
      </Modal>
    </>
  );
}
