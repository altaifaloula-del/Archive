'use client';
import { FormEvent, KeyboardEvent, useCallback, useEffect, useState } from 'react';
import { ImportDialog } from '@/components/catalog/ImportDialog';
import { ItemEditor } from '@/components/catalog/ItemEditor';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { errorText, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { Category, Item, ITEM_KINDS } from '@/lib/types';

export default function CatalogPage() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const L = (ar: string | null, en: string | null) => (locale === 'ar' ? ar : en ?? ar) ?? '';
  const [items, setItems] = useState<Item[] | null>(null);
  const [total, setTotal] = useState(0);
  const [costVisible, setCostVisible] = useState(false);
  const [cats, setCats] = useState<Category[]>([]);
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [active, setActive] = useState('true');
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<{ item: Item | null; nonce: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [catForm, setCatForm] = useState<{ key: string; nameAr: string; nameEn: string; kind: string } | null>(null);
  const [catErr, setCatErr] = useState('');

  const loadCats = useCallback(() => api<Category[]>('/item-categories').then(setCats).catch((e) => setError(errorText(e, t))), [t]);
  const load = useCallback(async () => {
    const qs = new URLSearchParams({ limit: '300', active, ...(q ? { q } : {}), ...(categoryId ? { categoryId } : {}) });
    try { const r = await api<{ items: Item[]; total: number; costVisible: boolean }>(`/items?${qs}`); setItems(r.items); setTotal(r.total); setCostVisible(r.costVisible); }
    catch (e) { setError(errorText(e, t)); }
  }, [q, categoryId, active, t]);
  useEffect(() => { void loadCats(); }, [loadCats]);
  useEffect(() => { const h = setTimeout(load, 250); return () => clearTimeout(h); }, [load]);

  /** A barcode scanner types the code and presses Enter: open that item directly. */
  const onScan = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !q.trim()) return;
    try {
      const r = await api<{ item: Item }>(`/catalog/lookup?code=${encodeURIComponent(q.trim())}`);
      const full = await api<Item>(`/items/${r.item.id}`);
      setEditor({ item: full, nonce: Date.now() });
    } catch (err) { if (!(err instanceof ApiError && err.status === 404)) setError(errorText(err, t)); }
  };
  const saveCat = async (e: FormEvent) => {
    e.preventDefault(); setCatErr('');
    try { await api('/item-categories', { method: 'POST', body: catForm }); setCatForm(null); await loadCats(); } catch (err) { setCatErr(errorText(err, t)); }
  };
  const seed = async () => { try { await api('/item-categories/seed-curtains', { method: 'POST' }); await loadCats(); } catch (e) { setError(errorText(e, t)); } };
  const canCreate = canAny('catalog.create'), canEdit = canAny('catalog.edit');
  const unitLabel = (u: string) => t(`u_${u}` as TKey);

  return (
    <>
      <PageHeader title={t('catalog_title')} hint={t('catalog_hint')} actions={<>
        {canAny('catalog.export') && <a className="btn btn-secondary" href="/api/items/export.csv" download><Icon name="download" size={18} />{t('export_csv')}</a>}
        {canCreate && <Button variant="secondary" icon="upload" onClick={() => setImporting(true)}>{t('import_csv')}</Button>}
        {canCreate && <Button icon="plus" disabled={!cats.length} onClick={() => setEditor({ item: null, nonce: Date.now() })}>{t('add_item')}</Button>}
      </>} />
      <Alert>{error}</Alert>
      {cats.length === 0 && canCreate && <Card><div className="spread"><span className="muted">{t('none')}</span><Button onClick={seed}>{t('seed_categories')}</Button></div></Card>}

      <div className="grid" style={{ gridTemplateColumns: 'minmax(180px, 240px) minmax(0, 1fr)', alignItems: 'start' }} data-layout="roles">
        <Card title={t('categories')} actions={canCreate && <Button variant="ghost" className="btn-sm" icon="plus" aria-label={t('add_category')} onClick={() => { setCatErr(''); setCatForm({ key: '', nameAr: '', nameEn: '', kind: 'fabric' }); }} />}>
          <div className="cat-list">
            <button type="button" className={categoryId === '' ? 'active' : ''} onClick={() => setCategoryId('')}><span>{t('all')}</span></button>
            {cats.map((c) => (
              <button type="button" key={c.id} className={categoryId === c.id ? 'active' : ''} onClick={() => setCategoryId(c.id)}>
                <span>{L(c.name_ar, c.name_en)}</span><span className="badge badge-neutral num">{c.items}</span>
              </button>
            ))}
          </div>
        </Card>
        <Card>
          <div className="toolbar">
            <div className="scan-input"><Icon name="scan" size={18} />
              <Input type="search" aria-label={t('search')} placeholder={t('scan_hint')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onScan} /></div>
            <Select aria-label={t('status')} value={active} onChange={(e) => setActive(e.target.value)}>
              <option value="true">{t('active')}</option><option value="false">{t('inactive_items')}</option><option value="all">{t('all')}</option>
            </Select>
            <span className="muted small num">{total}</span>
          </div>
          {!items ? <Empty>{t('loading')}</Empty> : items.length === 0 ? <Empty>{t('no_items')}</Empty> : (
            <div className="table-wrap" tabIndex={0}>
              <table className="table items-table">
                <thead><tr>
                  <th /><th>{t('sku')}</th><th>{t('item')}</th><th>{t('fabric_width')}</th><th>{t('sale_price')}</th>
                  {costVisible && <><th>{t('cost_price')}</th><th>{t('margin')}</th></>}<th>{t('nav_samples')}</th>
                </tr></thead>
                <tbody>
                  {items.map((it) => (
                    <tr key={it.id} data-sku={it.sku} className="clickable" onClick={() => setEditor({ item: it, nonce: Date.now() })}>
                      <td><span className="swatch" style={{ background: it.color_hex ?? 'transparent' }} title={it.color_name ?? ''} /></td>
                      <td dir="ltr" className="small"><code>{it.sku}</code></td>
                      <td><strong>{L(it.name_ar, it.name_en)}</strong>{!it.is_active && <Badge tone="danger">{t('inactive')}</Badge>}
                        <div className="muted small">{L(it.category_name_ar, it.category_name_en)}{it.color_name ? ` · ${it.color_name}` : ''}{it.supplier_name ? ` · ${it.supplier_name}` : ''}</div></td>
                      <td className="num small">{it.fabric_width_mm ? `${it.fabric_width_mm / 10} ${locale === 'ar' ? 'سم' : 'cm'}` : '—'}
                        {it.pattern_repeat_mm ? <div className="muted">↕ {it.pattern_repeat_mm / 10}</div> : null}</td>
                      <td className="num"><strong>{fmtMoney(it.sale_price, locale)}</strong><span className="muted small"> / {unitLabel(it.unit)}</span></td>
                      {costVisible && <><td className="num small">{it.cost_price != null ? fmtMoney(it.cost_price, locale) : '—'}</td>
                        <td className="num small">{it.margin_pct != null ? `${it.margin_pct}%` : '—'}</td></>}
                      <td className="num">{it.samples || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {editor && <ItemEditor key={editor.nonce} item={editor.item} categories={cats} costVisible={costVisible} canEdit={editor.item ? canEdit : canCreate}
        onClose={() => setEditor(null)} onSaved={() => { void load(); void loadCats(); }} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={() => { void load(); void loadCats(); }} />}
      <Modal open={!!catForm} title={t('add_category')} onClose={() => setCatForm(null)}>
        {catForm && (
          <form className="form" onSubmit={saveCat}>
            <Alert>{catErr}</Alert>
            <Field label={t('name_ar')}>{(id) => <Input id={id} required value={catForm.nameAr} onChange={(e) => setCatForm({ ...catForm, nameAr: e.target.value })} />}</Field>
            <Field label={t('name_en')}>{(id) => <Input id={id} required dir="ltr" value={catForm.nameEn} onChange={(e) => setCatForm({ ...catForm, nameEn: e.target.value, key: catForm.key || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') })} />}</Field>
            <Field label={t('role_key')}>{(id) => <Input id={id} required dir="ltr" value={catForm.key} onChange={(e) => setCatForm({ ...catForm, key: e.target.value })} />}</Field>
            <Field label={t('kind')}>{(id) => (
              <Select id={id} value={catForm.kind} onChange={(e) => setCatForm({ ...catForm, kind: e.target.value })}>{ITEM_KINDS.map((k) => <option key={k} value={k}>{t(`ik_${k}` as TKey)}</option>)}</Select>
            )}</Field>
            <div className="row" style={{ justifyContent: 'flex-end' }}><Button variant="secondary" onClick={() => setCatForm(null)}>{t('cancel')}</Button><Button type="submit">{t('save')}</Button></div>
          </form>
        )}
      </Modal>
    </>
  );
}
