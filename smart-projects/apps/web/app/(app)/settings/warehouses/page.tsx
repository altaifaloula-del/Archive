'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Warehouse } from '@/components/stock/StockDialog';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

type Form = { id?: string; branchId: string; code: string; name: string; address: string; isActive: boolean };

export default function WarehousesPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const [rows, setRows] = useState<(Warehouse & { branch_name_ar: string; branch_name_en: string | null })[] | null>(null);
  const [branches, setBranches] = useState<{ id: string; name_ar: string; name_en: string | null }[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState('');
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<any[]>('/warehouses?all=true').then(setRows).catch((e) => setError(errorText(e, t))), [t]);
  useEffect(() => { void load(); api<any[]>('/branches').then(setBranches).catch(() => undefined); }, [load]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setFormErr('');
    const body = { branchId: form.branchId, code: form.code, name: form.name, address: form.address || null, isActive: form.isActive };
    try {
      if (form.id) await api(`/warehouses/${form.id}`, { method: 'PATCH', body }); else await api('/warehouses', { method: 'POST', body });
      setForm(null); await load();
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const bname = (b: { name_ar: string; name_en: string | null }) => (locale === 'ar' ? b.name_ar : b.name_en ?? b.name_ar);

  return (
    <>
      <PageHeader title={t('warehouses_title')} hint={t('warehouses_hint')}
        actions={can('inventory.create') && <Button icon="plus" onClick={() => { setFormErr(''); setForm({ branchId: branches[0]?.id ?? '', code: '', name: '', address: '', isActive: true }); }}>{t('add_warehouse')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('warehouses_hint')}</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('wh_code')}</th><th>{t('wh_name')}</th><th>{t('branch')}</th><th className="num">{t('wh_items')}</th><th>{t('status')}</th><th /></tr></thead>
            <tbody>{rows.map((w) => (
              <tr key={w.id}><td><bdi dir="ltr">{w.code}</bdi></td><td>{w.name}{w.address && <div className="small muted">{w.address}</div>}</td>
                <td>{locale === 'ar' ? w.branch_name_ar : w.branch_name_en ?? w.branch_name_ar}</td><td className="num">{w.items_in_stock}</td>
                <td><Badge tone={w.is_active ? 'success' : 'neutral'}>{w.is_active ? t('active') : t('inactive')}</Badge></td>
                <td className="actions-cell">{can('inventory.edit') && <Button className="btn-sm" variant="ghost" onClick={() => { setFormErr('');
                  setForm({ id: w.id, branchId: w.branch_id, code: w.code, name: w.name, address: w.address ?? '', isActive: w.is_active }); }}>{t('edit')}</Button>}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>
      <Modal open={!!form} title={form?.id ? t('edit') : t('add_warehouse')} onClose={() => setForm(null)}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>{t('cancel')}</Button><Button type="submit" form="wh-form">{t('save')}</Button></>}>
        {form && <form id="wh-form" onSubmit={save}>
          <Alert>{formErr}</Alert>
          <div className="grid grid-2">
            <Field label={t('wh_code')}>{(id) => <Input id={id} required dir="ltr" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />}</Field>
            <Field label={t('branch')}>{(id) => <Select id={id} value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
              {branches.map((b) => <option key={b.id} value={b.id}>{bname(b)}</option>)}</Select>}</Field>
          </div>
          <Field label={t('wh_name')}>{(id) => <Input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label={t('wh_address')}>{(id) => <Input id={id} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />}</Field>
          <label className="row"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />{t('active')}</label>
        </form>}
      </Modal>
    </>
  );
}
