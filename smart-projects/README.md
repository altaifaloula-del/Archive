<p align="center"><img src="brand/logo-horizontal.svg" alt="SMART PROJECTS — سمارت بروجكتس" width="520"></p>

# SMART PROJECTS — سمارت بروجكتس

منصة مستقلة لإدارة المشاريع بكل قطاعاتها (Enterprise + SaaS، عربي/إنجليزي). القطاع الأول: **الستائر والمفروشات**.

## الحالة

| المرحلة | الحالة |
|---|---|
| 0 — التدقيق والهوية | ✅ [`docs/00-audit-report.md`](docs/00-audit-report.md) · [`brand/`](brand/BRAND.md) |
| 1 — المعمارية وقاعدة البيانات | ✅ [المعمارية](docs/01-architecture.md) · [ERD](docs/02-erd.md) · [الصلاحيات](docs/03-rbac-matrix.md) |
| 2 — المنصة الأساسية | ✅ [التقرير](docs/04-phase-2-report.md) · [دليل التشغيل](docs/05-operations-guide.md) · [API](docs/openapi.json) |
| 3 — CRM والمشاريع | ✅ [التقرير](docs/06-phase-3-report.md) — جهات الاتصال، المشاريع بمراحل الستائر، Kanban، Gantt |
| 4 — محرك القياسات | ✅ [التقرير](docs/08-phase-4-report.md) · [قواعد الحساب](docs/07-curtain-calculation-rules.md) · [نموذج PDF](docs/samples/measurement-sheet-ar.pdf) |
| 5 — الكتالوج والعينات | ✅ [التقرير](docs/09-phase-5-report.md) — أصناف بأسعارها، استيراد/تصدير CSV، باركود، عينات بملصقات QR، ربط القماش بالقياس |
| 6 — التسعير وعروض الأسعار | ✅ [التقرير](docs/10-phase-6-report.md) — عرض تلقائي من القياسات المعتمدة، إصدارات واعتماد داخلي، هامش وضريبة، PDF ثنائي اللغة مع QR والمبلغ كتابةً |
| 7 — المشتريات والمخزون | ✅ [التقرير](docs/11-phase-7-report.md) — احتياج المشروع من العرض المقبول، أوامر شراء باعتماد بشري، استلام وصرف وتحويل وجرد، متوسط تكلفة، مقارنة التكلفة |
| 8 — التنفيذ والتركيب | التالية |

<p align="center"><img src="docs/screenshots/dashboard-ar.png" alt="لوحة التحكم بالعربية" width="720"></p>

## الهيكل

```
apps/api/         واجهة البرمجة (NestJS): الدخول، الجلسات، MFA، الصلاحيات، الإدارة
apps/web/         الواجهة (Next.js): عربي/إنجليزي، RTL/LTR، متجاوبة
packages/measure/ محرك القياسات (الوحدات، الستائر، الرول، هندسة الغرف) — مشترك بين الخادم والواجهة
db/migrations/    مخطط PostgreSQL مع عزل الجهات (RLS) + سكربت التراجع
db/tests/         اختبارات قاعدة البيانات
e2e/              اختبارات المتصفح للنظام كاملاً
brand/            الهوية البصرية
docs/             التقارير والمعمارية والتوثيق ولقطات الشاشة
```

## التشغيل السريع للاختبارات

يتطلب Node 22 وPostgreSQL 16.

```bash
npm ci
npm test
```

للتشغيل والنشر انظر [دليل التشغيل](docs/05-operations-guide.md).
