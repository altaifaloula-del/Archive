# SMART PROJECTS — دليل التشغيل

## المتطلبات
- Node.js 22
- PostgreSQL 16

## 1. إعداد قاعدة البيانات (مرة واحدة)
بمستخدم Superuser، أنشئ ثلاثة أدوار:

| الدور | الغرض |
|---|---|
| `sp_owner` | مالك المخطط |
| `sp_app` | دور الصلاحيات، بدون تسجيل دخول |
| `sp_api` | يسجّل الدخول، وهو عضو في `sp_app` |

```sql
CREATE ROLE sp_owner LOGIN PASSWORD '...';
CREATE ROLE sp_app NOLOGIN NOBYPASSRLS;
CREATE ROLE sp_api LOGIN PASSWORD '...' NOBYPASSRLS IN ROLE sp_app;
CREATE DATABASE smart_projects OWNER sp_owner;
```
ثم طبّق الترحيلات بمستخدم المالك:
```bash
OWNER_URL=postgresql://sp_owner:...@host/smart_projects db/scripts/migrate.sh
```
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

## 6. النسخ الاحتياطي والتراجع
- **النسخ الاحتياطي:** `pg_dump -n sp -Fc -f backup.dump`
- **الاستعادة:** `pg_restore -d smart_projects backup.dump`
- **التراجع عن الترحيلات:** `db/migrations/001_core_platform.down.sql`. هذا الأمر **يحذف كل البيانات**، فخذ نسخة احتياطية أولاً.

> لم يُختبر بعد سيناريو استعادة كامل على بيئة إنتاج. هذا ضمن متطلبات جاهزية الإنتاج (المرحلة 14).
