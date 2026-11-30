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
| 8 — التنفيذ والتركيب | ✅ [التقرير](docs/12-phase-8-report.md) — أوامر عمل من القياسات المعتمدة، جدول فرق التركيب بلا حجز مزدوج، قائمة تحقق وصور من الجوال، محضر تسليم بتوقيع العميل |
| 9 — المالية والفوترة | ✅ [التقرير](docs/13-phase-9-report.md) — فاتورة ضريبية برمز QR (المرحلة الأولى)، دفعات من العرض المقبول، إشعارات دائنة، تحصيل وأعمار مستحقات، فواتير ودفعات الموردين باعتماد مزدوج، ربحية المشروع |
| 10 — بوابات العملاء والموردين والضمان والصيانة | ✅ [التقرير](docs/14-phase-10-report.md) — بوابة عميل (المراحل، قبول العرض، المستندات، طلب صيانة بصورة، التقييم، المراسلات)، بوابة مورد (تسعير، تأكيد أوامر، فواتير)، الضمان التلقائي، مكتب الصيانة، طلبات التسعير والمقارنة والترسية |
| 11 — المجلس الاستشاري الذكي | ⛔ **أُزيل بقرار المالك** — المستشارون وكلاء استشاريون عند التصميم والبناء فقط، محفوظون في Claude Code: [docs/26-claude-advisors.md](docs/26-claude-advisors.md). الترحيل 017 يزيله مع تراجع مُختبر. [تقرير المرحلة الأصلي](docs/15-phase-11-report.md) |
| 12 — محرك التقارير والمستندات | ✅ [التقرير](docs/16-phase-12-report.md) — 13 تقريراً بنفس البيانات على الشاشة وCSV وExcel المنسق والطباعة A4/A5 برمز QR للتحقق، سجل تصدير، شعار المنشأة، مركز المستندات وأرشيف العقود والإصدارات وسجل التعديلات |
| 13 — الأمان والتكامل وSaaS | ✅ [التقرير وتقرير الأمان](docs/17-phase-13-report.md) — مفاتيح API مقيدة ومسجلة، Webhooks موقّعة مع إعادة المحاولة وحماية SSRF (متوقفة افتراضياً)، الجلسات وسجل الدخول، الخطط وحدودها في قاعدة البيانات، نسخ احتياطي مشفر واستعادة مُختبرة، تتبع الترحيلات |
| 14 — الجودة الشاملة وجاهزية الإنتاج | ✅ [تقرير الجاهزية](docs/25-production-readiness.md) — اختبار دورة المشروع الكاملة، اختبار أداء بحجم سنة عمل (وإصلاح بطء القوائم)، فحص الوصول WCAG على 16 شاشة بلغتين، الأدلة والتوثيق النهائي |

<p align="center"><img src="docs/screenshots/dashboard-ar.png" alt="لوحة التحكم بالعربية" width="720"></p>

## المخرجات النهائية (حسب الأمر التنفيذي)
| # | المخرج | الملف |
|---|---|---|
| 1 | تقرير التدقيق الأولي | [docs/00-audit-report.md](docs/00-audit-report.md) |
| 2 | مخطط البنية | [docs/01-architecture.md](docs/01-architecture.md) |
| 3 | مخطط قاعدة البيانات ERD | [docs/02-erd.md](docs/02-erd.md) |
| 4 | خريطة الوحدات والاعتماديات | [docs/18-module-map.md](docs/18-module-map.md) |
| 5 | مصفوفة الصلاحيات | [docs/03-rbac-matrix.md](docs/03-rbac-matrix.md) |
| 6 | خطة التنفيذ وحالتها | الجدول أعلاه + تقارير المراحل `docs/04…17` |
| 7 | الوحدات المطورة فعلياً | تقارير المراحل + [docs/18-module-map.md](docs/18-module-map.md) |
| 8 | قائمة الاختبارات ونتائجها | [docs/23-test-report.md](docs/23-test-report.md) |
| 9 | الأخطاء والقيود المتبقية | [docs/24-known-issues.md](docs/24-known-issues.md) |
| 10 | تقرير الأمان | [docs/17-phase-13-report.md](docs/17-phase-13-report.md) (القسم 5) |
| 11 | توثيق API | [docs/19-api-guide.md](docs/19-api-guide.md) + [docs/openapi.json](docs/openapi.json) |
| 12 | دليل المستخدم | [docs/20-user-guide.md](docs/20-user-guide.md) |
| 13 | دليل الإدارة | [docs/21-admin-guide.md](docs/21-admin-guide.md) |
| 14 | دليل النشر والتشغيل | [docs/22-deployment-guide.md](docs/22-deployment-guide.md) + [docs/05-operations-guide.md](docs/05-operations-guide.md) + `deploy/` |
| 15 | تقرير جاهزية الإنتاج | [docs/25-production-readiness.md](docs/25-production-readiness.md) |
| — | خطة التجربة التشغيلية (UAT) ونماذجها | [docs/27-uat-plan.md](docs/27-uat-plan.md) + `docs/uat/` |
| — | المستشارون (وكلاء Claude للتصميم والبناء، خارج المنصة) | [docs/26-claude-advisors.md](docs/26-claude-advisors.md) + `.claude/agents/` |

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
npm test              # المحرك + قاعدة البيانات (مع التراجع والنسخ والاستعادة) + API + المتصفح
npm run test:perf     # اختبار الأداء بحجم سنة عمل
node scripts/test-inventory.mjs <سجل npm test>   # يولّد docs/23-test-report.md
```

للتشغيل والنشر انظر [دليل التشغيل](docs/05-operations-guide.md).
