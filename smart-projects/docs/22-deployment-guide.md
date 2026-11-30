# SMART PROJECTS — دليل النشر والتشغيل

هذا الدليل يكمّل `docs/05-operations-guide.md` (الأدوار، والمتغيرات، والنسخ والاستعادة، وتغيير الخطط). نماذج ملفات الإعداد في `deploy/`.

## 1. المتطلبات
| المكوّن | الحد الأدنى | ملاحظات |
|---|---|---|
| الخادم | 2 vCPU، و4 GB RAM، و40 GB SSD | لمنشأة أو عدة منشآت صغيرة. القياس في القسم 6 |
| نظام التشغيل | Ubuntu 22.04/24.04 LTS | |
| Node.js | 22 LTS | |
| PostgreSQL | 16 | مُدار (RDS أو Azure أو Cloud SQL) أو على خادم مستقل. **يلزم Superuser مرة واحدة لإنشاء الأدوار الأربعة** |
| أدوات العميل | `postgresql-client-16`، `openssl` | للترحيلات والنسخ الاحتياطي |
| Reverse proxy | nginx مع TLS | `deploy/nginx.conf.example` |
| البريد / الرسائل | — | غير مربوطة بعد (مؤجل) |

**مكان الاستضافة:** استضافة البيانات داخل المملكة توافقاً مع نظام حماية البيانات الشخصية (PDPL) ومتطلبات الهيئة الوطنية للأمن السيبراني عند خدمة جهات معنية. القرار للمالك.

## 2. التثبيت (أول مرة)
```bash
# 1) قاعدة البيانات: الأدوار الأربعة والقاعدة (docs/05-operations-guide.md القسم 1)
# 2) الكود
sudo useradd -r -m -d /opt/src smartprojects
sudo -u smartprojects git clone <repo> /opt/src
sudo ln -s /opt/src/smart-projects /opt/smart-projects     # the services and cron examples use this path
cd /opt/smart-projects
npm ci
API_ORIGIN=http://127.0.0.1:4000 npm run build
# 3) الترحيلات
OWNER_URL=postgresql://sp_owner:...@db/smart_projects db/scripts/migrate.sh
db/scripts/migrate.sh --status
# 4) الأسرار: /etc/smart-projects/api.env (صلاحية 600)
#    DATABASE_URL=postgresql://sp_api:...@db/smart_projects
#    SP_SECRET_KEY=$(openssl rand -base64 32)        ← احفظ نسخة منه في مدير أسرار منفصل
#    NODE_ENV=production
#    SP_TRUST_PROXY=loopback
# 5) الخدمات
sudo cp deploy/smart-projects-api.service deploy/smart-projects-web.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now smart-projects-api smart-projects-web
# 6) nginx + TLS (deploy/nginx.conf.example) ثم:
curl -fsS https://app.example.sa/api/health        # {"status":"ok"}
# 7) أول منشأة
OWNER_URL=... node apps/api/dist/cli/provision.js --tenant "…" --company "…" --email … --name "…" --sector curtains_furnishings
# 8) النسخ الاحتياطي اليومي: deploy/backup.cron.example
```

## 3. التحديث إلى إصدار جديد
1. **نسخة احتياطية فورية:** `db/scripts/backup.sh`.
2. `git pull`، ثم `npm ci`، ثم `API_ORIGIN=… npm run build`.
3. `db/scripts/migrate.sh --status`، ثم `db/scripts/migrate.sh`. تُطبَّق الترحيلات الجديدة فقط، ويُرفض أي ملف مطبَّق عُدّل.
4. `systemctl restart smart-projects-api smart-projects-web`، ثم فحص `/api/health`.
5. **إذا فشل التحديث:**
   - أعد الكود السابق (`git checkout <tag>`)، ثم `migrate.sh --rollback <آخر ترحيل>`.
   - أو استعد النسخة الاحتياطية إلى قاعدة جديدة ووجّه `DATABASE_URL` إليها.

## 4. المراقبة
| ماذا | كيف |
|---|---|
| التوفر | فحص `GET /api/health` كل دقيقة. يتحقق من الاتصال بقاعدة البيانات |
| الأخطاء | سجلات `journalctl -u smart-projects-api`. كل خطأ 500 يُسجَّل بتتبعه، والعميل يرى `internal_error` فقط |
| الأمان | «الأمان والجلسات ← سجل الدخول». المجلس الاستشاري (الأمن والحوكمة) ينبه للمديرين بلا تحقق ثنائي والمحاولات الفاشلة |
| النسخ الاحتياطي | سجل `/var/log/smart-projects-backup.log`. **استعادة تجريبية شهرية** إلى قاعدة مؤقتة |
| Webhooks | «التكامل ← الإرسال». المتراكم أو «فشل نهائياً» يعني أن نظام العميل لا يستقبل |
| القرص | سجلات التدقيق والملفات تنمو. راقب حجم القاعدة |

## 5. التوسع
- **الـ API بلا حالة:**
  - يمكن تشغيل أكثر من نسخة خلف موازن أحمال.
  - حد الطلبات يُحسب لكل نسخة على حدة، ويلزم مخزن مشترك (Redis) للدقة في التوسع الأفقي (مؤجل).
  - عامل Webhooks آمن مع عدة نسخ: كل إرسال يُحجز بـ `SKIP LOCKED`.
- **قاعدة البيانات هي نقطة التوسع الأساسية:**
  - اتصالات التطبيق 20 لكل نسخة API.
  - يُنصح بـ PgBouncer بوضع transaction عند تعدد النسخ. متغيرات الجلسة تُضبط بـ `set_config(..., true)` داخل المعاملة، فهي متوافقة.

## 6. ما قِيس (`npm run test:perf`)
**بيانات الاختبار:** منشأة فيها 2,000 مشروع، و20,000 مهمة، و5,000 جهة، و12,000 بند عروض، و10,000 فتحة. التشغيل على حاوية الاختبار نفسها (الـ API وقاعدة البيانات معاً).

| الشاشة | p50 | p95 |
|---|---|---|
| لوحة التحكم | 35 ms | 47 ms |
| قائمة المشاريع | 36 ms | 43 ms |
| تقرير المشاريع (2,000 سطر) | 63 ms | 84 ms |
| تصدير Excel | 212 ms | 232 ms |
| المجلس الاستشاري (كل المستشارين) | 1.2 s | 1.2 s |
| 20 مستخدماً متزامناً | 101 ms | 258 ms (168 طلباً في الثانية، دون أخطاء) |

**لم يُقس بعد:** الأداء على البنية الفعلية للإنتاج، والشبكة بين الخادم وقاعدة البيانات، وأحجام أكبر بعشرة أضعاف. يُعاد القياس قبل الإطلاق على البيئة المستهدفة.
