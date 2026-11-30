# SMART PROJECTS — دليل التشغيل

## المتطلبات
- Node.js 22
- PostgreSQL 16

## 1. إعداد قاعدة البيانات (مرة واحدة)
بمستخدم Superuser، أنشئ أربعة أدوار:

| الدور | الغرض |
|---|---|
| `sp_owner` | مالك المخطط، وتُطبَّق به الترحيلات |
| `sp_app` | دور الصلاحيات، بدون تسجيل دخول |
| `sp_api` | يسجّل الدخول، وهو عضو في `sp_app`. **الوحيد الذي يستخدمه الـ API** |
| `sp_maint` | للنسخ الاحتياطي والاستعادة فقط. يتجاوز RLS لأن كل الجداول تفرضه حتى على المالك. لا يُستخدم في التطبيق، وكلمة مروره في خزنة منفصلة |

```sql
CREATE ROLE sp_owner LOGIN PASSWORD '...';
CREATE ROLE sp_app NOLOGIN NOBYPASSRLS;
CREATE ROLE sp_api LOGIN PASSWORD '...' NOBYPASSRLS IN ROLE sp_app;
CREATE ROLE sp_maint LOGIN PASSWORD '...' BYPASSRLS IN ROLE sp_owner;
CREATE DATABASE smart_projects OWNER sp_owner;
```
ثم طبّق الترحيلات بمستخدم المالك:
```bash
OWNER_URL=postgresql://sp_owner:...@host/smart_projects db/scripts/migrate.sh
```
**كيف تعمل `migrate.sh`:**
- تسجّل كل ترحيل مطبَّق وبصمته (SHA-256) في `public.schema_migrations`، وتطبّق الجديد فقط.
- **ترفض العمل إذا تغيّر ملف سبق تطبيقه.** لا تعدّل ملف ترحيل مطبَّقاً؛ اكتب ترحيلاً جديداً.

**أوامر أخرى:**
- `migrate.sh --status`: يعرض الترحيلات المطبقة والمعلّقة.
- `migrate.sh --rollback 015_security_integrations_saas.sql`: يتراجع عن آخر ترحيل. خذ نسخة احتياطية قبله.
- `migrate.sh --baseline`: لقاعدة أُنشئت قبل وجود التتبع وهي مكتملة. يسجّل الترحيلات دون تشغيلها، ولمرة واحدة فقط.
**مهم:** لا تجعل الـ API يتصل بـ `sp_owner` ولا بأي Superuser، وإلا لن يعمل عزل الجهات (RLS).

## 2. متغيرات البيئة للـ API
| المتغير | الوصف |
|---|---|
| `DATABASE_URL` | اتصال بالدور `sp_api` |
| `SP_SECRET_KEY` | 32 بايت Base64 لتشفير أسرار التحقق بخطوتين: `openssl rand -base64 32`. **احفظه في مدير أسرار؛ فقدانه يعطّل التحقق بخطوتين لكل المستخدمين** |
| `NODE_ENV=production` | يفعّل Cookie من نوع Secure (يتطلب HTTPS) |
| `SP_TRUST_PROXY` | عند وجود Reverse proxy، مثلاً `loopback` أو عنوان الـ proxy، ليُحسب حد الطلبات لكل عميل وليس للـ proxy |
| `PORT` | الافتراضي 4000 |
| `SP_SESSION_TTL_HOURS`, `SP_LOGIN_RATE_LIMIT`, `SP_API_RATE_LIMIT` | اختيارية |
| `SP_API_KEY_RATE_LIMIT` | طلبات الدقيقة لكل مفتاح API (الافتراضي 120) |
| `SP_WEBHOOKS=on` | يشغّل إرسال Webhooks إلى أنظمة خارجية. **متوقف افتراضياً**؛ تُسجَّل الأحداث وتنتظر |
| `SP_WEBHOOKS_ALLOW_PRIVATE=on` | يسمح بعناوين Webhook داخلية (للاختبار أو التشغيل داخل الشبكة فقط). **لا تفعّله في SaaS** |
| `SP_AI_PROVIDER` | `none` (الافتراضي). الربط بنموذج خارجي غير منفّذ بعد |

## 3. البناء والتشغيل
```bash
npm ci
API_ORIGIN=http://127.0.0.1:4000 npm run build   # API_ORIGIN يُثبَّت في الواجهة وقت البناء
node apps/api/dist/main.js                        # API
(cd apps/web && npx next start -p 3000)           # الواجهة
```
في الإنتاج ضع Nginx أو ما يماثله أمام الواجهة مع HTTPS. الواجهة توجّه `/api/*` إلى الـ API، فتبقى الـ Cookie على نفس النطاق.

## 4. إنشاء جهة جديدة (عميل SaaS)
```bash
OWNER_URL=... node apps/api/dist/cli/provision.js \
  --tenant "اسم الجهة" --company "اسم الشركة" --email admin@example.com --name "مدير النظام" \
  --sector curtains_furnishings
```
تُطبع كلمة مرور مؤقتة للمدير، فسلّمها له بطريقة آمنة.

## 5. الاختبارات
```bash
npm test            # كل الطبقات: قاعدة البيانات، API، المتصفح
npm run test:db     # قاعدة البيانات واختبار التراجع
npm run test:api    # وحدات API واختباراتها عبر HTTP
npm run test:e2e    # الواجهة في متصفح Chromium
```
كل مجموعة تنشئ قاعدة بيانات مؤقتة وتحذفها في النهاية. ولاستخدام خادم قائم بدل قاعدة مؤقتة: `PG_ADMIN_URL=postgresql://postgres:...@host:5432/postgres`.

## 6. النسخ الاحتياطي والاستعادة (مُختبرة آلياً في كل تشغيل لـ `npm run test:db`)

**النسخ:** يحفظ كل الجهات في أرشيف واحد مع بصمته وملف وصف.
```bash
MAINT_URL=postgresql://sp_maint:...@host/smart_projects SP_BACKUP_PASSPHRASE='...' \
  db/scripts/backup.sh /var/backups/smart-projects
```
- **التشفير:** مع `SP_BACKUP_PASSPHRASE` يُشفَّر الأرشيف (AES-256، PBKDF2 بـ 200 ألف دورة) ويُحذف غير المشفر.
- **أين تُحفظ:** خارج خادم قاعدة البيانات. وعبارة المرور في خزنة منفصلة عن النسخ.
- **الجدولة:** يومياً عبر cron أو المجدول، مع الاحتفاظ بـ 30 نسخة يومية و12 شهرية.

**الاستعادة:** تكون دائماً إلى قاعدة **فارغة**، مملوكة لـ `sp_owner`، وعلى خادم فيه الأدوار الأربعة.
```bash
psql -c "CREATE DATABASE smart_projects_restored OWNER sp_owner"     # بمستخدم Superuser
TARGET_URL=postgresql://sp_maint:...@host/smart_projects_restored SP_BACKUP_PASSPHRASE='...' \
  db/scripts/restore.sh /var/backups/smart-projects/<file>.dump.enc
```
**ما تفعله أداة الاستعادة:**
- تتحقق من البصمة أولاً، فترفض الأرشيف التالف أو المعدّل.
- ترفض الاستعادة فوق قاعدة فيها بيانات.

**ما يتحقق منه الاختبار الآلي:**
- 83 جدولاً متطابقة بعد الاستعادة، ببصمة لكل جدول.
- RLS يعمل بعد الاستعادة: الدور `sp_api` يرى بيانات الجهة المحددة فقط، ولا شيء دون تحديد جهة.
- لا يمكن قراءة الأرشيف المشفر دون عبارة المرور.

**بعد الاستعادة:** وجّه `DATABASE_URL` إلى القاعدة الجديدة وأعد تشغيل الـ API. الجلسات المستعادة ما زالت صالحة حتى تنتهي مدتها.

## 7. تغيير خطة جهة (SaaS)
الدفع الإلكتروني غير مربوط، فيغيّر مشغّل المنصة الخطة يدوياً. يُسجَّل التغيير في سجل تدقيق الجهة.
```bash
OWNER_URL=... node apps/api/dist/cli/plan.js --tenant <tenant id> --plan professional [--status active|suspended]
```

**الحدود:** عدد المستخدمين، والمشاريع المفتوحة، والتخزين.
- تفرضها قاعدة البيانات.
- عند بلوغ الحد يعيد الـ API الرمز 402 `plan_limit_reached`.

**المزايا:** البوابات، والمجلس الاستشاري، وتصدير التقارير، والتكامل.
- تُفحص في كل طلب.
- إذا لم تكن الميزة ضمن الخطة يعيد الرمز 403 `feature_not_in_plan`.
