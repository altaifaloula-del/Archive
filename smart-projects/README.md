<p align="center"><img src="brand/logo-horizontal.svg" alt="SMART PROJECTS — سمارت بروجكتس" width="520"></p>

# SMART PROJECTS — سمارت بروجكتس

منصة مستقلة لإدارة المشاريع بكل قطاعاتها (Enterprise + SaaS، عربي/إنجليزي).

## الحالة

| المرحلة | الحالة |
|---|---|
| 0 — التدقيق والهوية | ✅ [`docs/00-audit-report.md`](docs/00-audit-report.md) · [`brand/`](brand/BRAND.md) |
| 1 — المعمارية وقاعدة البيانات | ✅ مسودة للاعتماد: [المعمارية](docs/01-architecture.md) · [ERD](docs/02-erd.md) · [الصلاحيات](docs/03-rbac-matrix.md) · مخطط المنصة الأساسية منفذ ومختبر |
| 2 — المنصة الأساسية (API + الواجهة) | لم تبدأ — بانتظار اعتماد التقنيات |

## الهيكل

```
brand/            الهوية البصرية
docs/             التدقيق والمعمارية وERD ومصفوفة الصلاحيات
db/migrations/    مخطط PostgreSQL (+ سكربت التراجع .down.sql)
db/tests/         اختبارات العزل بين المستأجرين والصلاحيات وسجل التدقيق
db/scripts/       تطبيق الترحيلات وتشغيل الاختبارات
```

## تشغيل اختبارات قاعدة البيانات

يتطلب Node 22 وPostgreSQL 16 (أدوات `initdb` و`psql`).

```bash
npm install
npm run test:db
```

السكربت ينشئ قاعدة PostgreSQL مؤقتة، ويطبّق الترحيلات بمستخدم مالك ليس Superuser، ويشغّل الاختبارات
بدور API المقيّد (`sp_api`) الذي لا يستطيع تجاوز RLS، ثم يختبر التراجع وإعادة التطبيق، ويحذف القاعدة في النهاية.
لاستخدام خادم قائم: `PG_ADMIN_URL=postgresql://postgres:pass@host:5432/postgres npm run test:db`.
