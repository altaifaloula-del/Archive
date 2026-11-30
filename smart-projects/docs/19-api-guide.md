# SMART PROJECTS — دليل الـ API

**المرجع الكامل:** `docs/openapi.json` (OpenAPI 3، 300 عملية)، ويُعرض تفاعلياً على `/api/docs` في بيئة التطوير.

## 1. المصادقة
| الطريقة | لمن | الإرسال |
|---|---|---|
| جلسة | الواجهة والمتصفح | Cookie `sp_session` (httpOnly)، مع رأس `X-SP-CSRF: 1` في كل طلب يغيّر البيانات |
| مفتاح API | الأنظمة الأخرى | `Authorization: Bearer sp_xxxxxxxx_…`، دون Cookie ودون رأس CSRF |

**مفاتيح API:**
- **الإنشاء:** من «الإعدادات ← التكامل». يظهر المفتاح مرة واحدة.
- **الصلاحية:** يعمل باسم منشئه وفي حدود الصلاحيات المختارة له.
- **النطاق:** لا يصل إلا إلى نقاط النهاية التي تعلن صلاحية ضمن نطاقه. غير ذلك يُرد بـ 403 `outside_api_key_scope`.
- **حد الطلبات:** 120 طلباً في الدقيقة لكل مفتاح، ويمكن تعديله. عند التجاوز يُرد بـ 429.
- **التسجيل:** كل طلب يُسجَّل في «سجل الطلبات».

```bash
curl -H "Authorization: Bearer $SP_KEY" https://example.sa/api/projects
curl -X POST -H "Authorization: Bearer $SP_KEY" -H 'Content-Type: application/json' \
     -d '{"name":"مشروع من النظام الآخر","projectTypeId":"…","branchId":"…"}' https://example.sa/api/projects
```

## 2. الأخطاء
كل خطأ يُعاد بصيغة JSON فيها `error` (رمز ثابت للبرمجة)، وأحياناً `message` وحقول إضافية.

| الحالة | المعنى | أمثلة |
|---|---|---|
| 400 | مدخلات غير صحيحة | `validation_failed` (مع `issues`)، `invalid_period`، `invalid_webhook_url` |
| 401 | لا جلسة أو مفتاح غير صالح | `not_authenticated`، `session_expired`، `invalid_api_key` |
| 402 | بلوغ حد الخطة | `plan_limit_reached` مع `limit` و`max` |
| 403 | لا صلاحية | `permission_denied` مع `required`، `feature_not_in_plan`، `csrf_header_missing`، `staff_only` |
| 404 | غير موجود أو غير مرئي لك | لا يكشف وجود سجل في جهة أخرى أو مشروع لا تراه |
| 409 | تعارض مع الحالة | `invalid_status`، `insufficient_stock`، `exceeds_balance`، `team_already_booked`، `milestone_exceeds_quotation` |
| 422 | رفضته قواعد قاعدة البيانات | `constraint_violation` مع `message` |
| 429 | تجاوز حد الطلبات | — |

## 3. Webhooks
- **الاشتراك:** يُنشأ من «الإعدادات ← التكامل ← Webhooks»، بعنوان HTTPS عام وبالأحداث المطلوبة. يظهر سر التوقيع مرة واحدة.
- **الإرسال:** `POST` بجسم JSON، مع الرؤوس:
  - `X-SP-Event`: اسم الحدث.
  - `X-SP-Delivery`: معرّف الإرسال.
  - `X-SP-Signature: t=<unix>,v1=<hex>`: التوقيع.
- **الجسم:**
```json
{ "id": "123", "event": "invoice.issued", "occurred_at": "2026-11-30T06:00:00Z", "tenant_id": "…", "delivery_id": "…", "attempt": 1,
  "data": { "id": "…", "number": "INV-2026-0001", "total": "1764.68", "project_id": "…" } }
```
- **التحقق من التوقيع (Node.js):**
```js
const [t, v1] = req.headers['x-sp-signature'].split(',').map((x) => x.split('=')[1]);
const expected = crypto.createHmac('sha256', SECRET).update(`${t}.${rawBody}`).digest('hex');
if (!crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected))) return res.status(401).end();
if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return res.status(401).end();   // حماية من إعادة الإرسال
```
- **الاستجابة المتوقعة:** أي رمز 2xx خلال 10 ثوانٍ.
  - غير ذلك تُعاد المحاولة بعد 1 دقيقة، ثم 5 دقائق، ثم 30 دقيقة، ثم ساعتين، ثم 12 ساعة.
  - بعد 6 محاولات فاشلة يُعلَّم الإرسال «فشل نهائياً»، ويمكن إعادة المحاولة يدوياً.
  - **قد يصل الحدث مرتين**، فاستخدم `id` لتجاهل المكرر.
- **الأحداث:** `invoice.issued`، `payment.received`، `quotation.accepted`، `quotation.rejected`، `purchase_order.approved`، `project.stage_changed`، `project.status_changed`، `maintenance.created`، `handover.signed`.
- **ملاحظة:** الإرسال متوقف على الخادم حتى يُفعّله المشغّل بالمتغير `SP_WEBHOOKS=on`. حتى ذلك الحين تُسجَّل الأحداث وتنتظر.

## 4. اصطلاحات
- **المبالغ:** نصوص عشرية بالريال، بخانتين، مثل `"1764.68"`. لا تُحوَّل إلى float عند الحساب.
- **التواريخ:** `YYYY-MM-DD`، والأوقات بصيغة ISO 8601. «اليوم» يُحسب بتوقيت الرياض.
- **المعرّفات:** UUID.
- **اللغة:** القيم المخزنة (الحالات وغيرها) رموز إنجليزية. التقارير تحوّلها إلى كلمات بحسب `locale=ar|en`.
- **العزل:** لا يوجد معامل جهة في أي طلب؛ الجهة تُستنتج من الجلسة أو المفتاح.
