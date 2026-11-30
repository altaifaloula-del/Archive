# SMART PROJECTS — مصفوفة الصلاحيات (RBAC)

## 1. النموذج

- **الصلاحية** = `وحدة.إجراء`، مثل `quotations.approve`.
- **الإجراءات:** `view` عرض · `create` إضافة · `edit` تعديل · `delete` حذف · `approve` اعتماد · `export` تصدير.
- **الدور** مجموعة صلاحيات. الأدوار النظامية تُنشأ لكل مستأجر ويمكنه إنشاء أدوار مخصصة.
- **الإسناد** = دور + نطاق: `tenant` (كل شيء) أو `company` أو `branch` أو `project`.
  مثال: «مدير مشروع» على المشروع P-101 فقط، أو «أمين مستودع» على فرع جدة فقط.
- الصلاحيات **تراكمية** (لا يوجد «منع» صريح) — أبسط في التدقيق وأقل عرضة للتعارض.
- صلاحيات البوابات (`customer`, `supplier`) لا ترى إلا السجلات المرتبطة بجهة الاتصال الخاصة بها، ويُفرض ذلك في الخلفية لا في الواجهة.

## 2. الوحدات

`dashboard` · `projects` · `tasks` · `contacts` · `measurements` · `designs` · `catalog` · `quotations` ·
`procurement` · `purchase_orders` · `inventory` · `execution` · `finance` · `payments` · `warranty` ·
`documents` · `reports` · `ai_council` · `approvals` · `users` · `roles` · `settings` · `integrations` · `audit_log`

## 3. المصفوفة (الأدوار النظامية)

الرموز: V عرض · C إضافة · E تعديل · D حذف · A اعتماد · X تصدير · — لا شيء

| الوحدة | مدير المستأجر | الإدارة التنفيذية | مدير مشروع | مصمم | مسّاح/قياسات | مسعّر | مشتريات | أمين مستودع | مشرف موقع | فني | محاسب | مدقق | عميل (بوابة) | مورد (بوابة) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| dashboard | V | V X | V | V | V | V | V | V | V | V | V | V | V | V |
| projects | V C E D A X | V A X | V C E X | V | V | V | V | V | V | V | V X | V X | V¹ | — |
| tasks | V C E D | V | V C E D | V E | V E | V | V | V | V C E | V² | — | V | — | — |
| contacts | V C E D X | V X | V C E | V | V | V C E | V C E | V | V | — | V X | V | E¹ | E¹ |
| measurements | V C E D A X | V | V A | V | V C E | V | — | — | V C E | V | — | V | V¹ | — |
| designs | V C E D A X | V | V A | V C E | V | V | — | — | V | V | — | V | V A¹ | — |
| catalog | V C E D X | V | V | V | V | V C E | V C E | V | V | V | V | V | — | — |
| quotations | V C E D A X | V A X | V C E | V | V | V C E X | — | — | — | — | V X | V X | V A¹ | — |
| procurement | V C E D A X | V A | V C | — | — | V | V C E X | V | V C | — | V | V X | — | V C¹ |
| purchase_orders | V C E D A X | V A X | V | — | — | — | V C E X | V | V | — | V X | V X | — | V¹ |
| inventory | V C E D A X | V X | V | — | — | V | V | V C E X | V | — | V X | V X | — | — |
| execution | V C E D A X | V | V C E A | V | — | — | — | V | V C E | V E² | — | V | V¹ | — |
| finance | V C E D A X | V A X | V³ | — | — | V³ | — | — | — | — | V C E X | V X | V¹ | V¹ |
| payments | V C E A X | V A X | — | — | — | — | — | — | — | — | V C E X | V X | V¹ | V¹ |
| warranty | V C E D A X | V | V C E | — | — | — | — | — | V C E | V E² | V | V | V C¹ | — |
| documents | V C E D X | V X | V C E X | V C E | V C | V C | V C | V C | V C | V C | V C X | V X | V¹ | V C¹ |
| reports | V X | V X | V X | — | — | V X | V X | V X | V | — | V X | V X | — | — |
| ai_council | V C | V C | V C | V C | V C | V C | V C | V | V | — | V C | V | — | — |
| approvals | V A | V A | V A⁴ | — | — | — | — | — | — | — | V A⁴ | V | — | — |
| users / roles | V C E D | V | — | — | — | — | — | — | — | — | — | V | — | — |
| settings / integrations | V C E D | V | — | — | — | — | — | — | — | — | — | V | — | — |
| audit_log | V X | V X | — | — | — | — | — | — | — | — | — | V X | — | — |

¹ على السجلات المرتبطة به فقط (مشاريعه، عروضه، أوامره).
² **قاعدة المسؤول عن المهمة (منفذة في المرحلة 3):** أي مستخدم يرى المشروع يستطيع تحديث **الحالة ونسبة الإنجاز فقط** للمهام المسندة إليه، حتى دون صلاحية `tasks.edit`. لذلك أُزيلت `tasks.edit` من دور الفني في الترحيل 004.
³ ميزانية مشروعه/عرضه فقط، دون التدفقات النقدية للشركة.
⁴ في حدود سقف مالي يُضبط في الإعدادات (تفويض الصلاحيات DOA).

## 4. الصلاحيات حسب النطاق (المرحلة 3)

- صلاحيات المشاريع والمهام تُفحص **على مستوى المشروع**، فمدير مشروع مُسند على فرع جدة يرى مشاريع جدة فقط، وينشئ مشاريع في فرع جدة فقط.
- المشروع الذي لا يراه المستخدم يُرد بالخطأ 404 وليس 403، فلا يُكشف وجوده.
- **إغلاق المشروع أو إلغاؤه أو إعادة فتحه** يتطلب `projects.approve`. أما الإيقاف المؤقت والاستئناف فيكفيهما `projects.edit`.
- جهات الاتصال سجلات على مستوى الجهة كلها: صلاحية `contacts.*` في أي نطاق تكفي للوصول إليها.

## 5. قواعد إضافية غير قابلة للتجاوز

1. **فصل المهام:** من أنشأ أمر الشراء أو الدفعة لا يعتمده (يُفرض في محرك الاعتمادات).
2. **وكلاء الذكاء الاصطناعي** لا يملكون أي صلاحية `create/edit/delete/approve` إطلاقاً؛ يعملون بصلاحية `view` للمستخدم الذي استدعاهم + إنشاء `approval_requests`.
3. **تغيير الصلاحيات والأدوار** يُسجَّل في سجل التدقيق مع القيم قبل وبعد.
4. **الحذف** في السجلات المالية والمعتمدة ممنوع؛ يُستخدم الإلغاء بقيد عكسي.
