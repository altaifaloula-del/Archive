# SMART PROJECTS — مخطط قاعدة البيانات (ERD)

> كل جدول أدناه (عدا `tenants` و`users` و`permissions`) يحمل `tenant_id` وخاضع لـ RLS.
> الأقسام المعلَّمة ✅ مُنفذة فعلياً في `db/migrations/` (001 إلى 005) ومختبرة. البقية تصميم للمراحل القادمة.

## 1. المنصة الأساسية ✅

```mermaid
erDiagram
  TENANTS ||--o{ COMPANIES : owns
  COMPANIES ||--o{ BRANCHES : has
  TENANTS ||--o{ MEMBERSHIPS : has
  USERS ||--o{ MEMBERSHIPS : joins
  TENANTS ||--o{ ROLES : defines
  ROLES ||--o{ ROLE_PERMISSIONS : grants
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : in
  MEMBERSHIPS ||--o{ ROLE_ASSIGNMENTS : holds
  ROLES ||--o{ ROLE_ASSIGNMENTS : assigned
  TENANTS ||--o{ AUDIT_LOG : records
  TENANTS ||--o{ PROJECT_TYPES : configures
  TENANTS ||--o{ CONTACTS : has
  BRANCHES ||--o{ PROJECTS : runs
  PROJECT_TYPES ||--o{ PROJECTS : classifies
  CONTACTS ||--o{ PROJECTS : "client of"

  TENANTS {
    uuid id PK
    text name
    text plan
    text status
  }
  COMPANIES {
    uuid id PK
    uuid tenant_id FK
    text name_ar
    text name_en
    text vat_number
    char currency
  }
  BRANCHES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    text code
    text name_ar
  }
  USERS {
    uuid id PK
    citext email UK
    text full_name
    text locale
    bool mfa_enabled
  }
  MEMBERSHIPS {
    uuid id PK
    uuid tenant_id FK
    uuid user_id FK
    text kind "staff|customer|supplier"
  }
  ROLES {
    uuid id PK
    uuid tenant_id FK
    text key
    text name_ar
    bool is_system
  }
  PERMISSIONS {
    text key PK "module.action"
  }
  ROLE_ASSIGNMENTS {
    uuid id PK
    uuid membership_id FK
    uuid role_id FK
    text scope_type "tenant|company|branch|project"
    uuid scope_id
  }
  AUDIT_LOG {
    bigint id PK
    uuid tenant_id
    uuid actor_user_id
    text actor_kind "user|ai_agent|system|integration"
    text action
    text entity
    uuid entity_id
    jsonb before
    jsonb after
  }
  PROJECT_TYPES {
    uuid id PK
    uuid tenant_id FK
    text key
    jsonb default_stages
    jsonb custom_fields_schema
  }
  CONTACTS {
    uuid id PK
    uuid tenant_id FK
    text kind "customer|supplier|contractor|engineer|designer|consultant"
    text name
  }
  PROJECTS {
    uuid id PK
    uuid tenant_id FK
    uuid branch_id FK
    uuid project_type_id FK
    uuid client_contact_id FK
    text code
    text status
    jsonb custom_fields
  }
```

## 2. المشاريع والمهام ✅ (المهام، الاعتماديات، سجل المراحل) — المواقع والمباني والطوابق: المرحلة 4

```mermaid
erDiagram
  PROJECTS ||--o{ PROJECT_STAGES : has
  PROJECT_STAGES ||--o{ TASKS : contains
  TASKS ||--o{ TASK_DEPENDENCIES : "depends on"
  PROJECTS ||--o{ CHANGE_ORDERS : has
  PROJECTS ||--o{ RISKS : tracks
  PROJECTS ||--o{ MEETINGS : records
  PROJECTS ||--o{ SITES : at
  SITES ||--o{ FLOORS : has
  FLOORS ||--o{ SPACES : has
  SPACES ||--o{ SURFACES : "walls/floor/ceiling"
  SURFACES ||--o{ OPENINGS : "doors/windows"
```

## 3. القياسات ✅ (sites → floors → rooms → openings، measurement_sets، measurement_approvals) والتصميم (المرحلة 5+)

```mermaid
erDiagram
  SPACES ||--o{ MEASUREMENT_SETS : measured
  MEASUREMENT_SETS ||--o{ MEASUREMENTS : contains
  MEASUREMENT_SETS ||--o{ MEASUREMENT_REVISIONS : versioned
  MEASUREMENTS {
    uuid id PK
    text kind "length|area|angle|arc|polygon"
    bigint value_mm
    jsonb geometry
    text source "manual|camera|ar|lidar|laser"
  }
  MEASUREMENT_SETS {
    uuid id PK
    text status "draft|submitted|approved"
    uuid approved_by
  }
  SPACES ||--o{ DESIGN_OPTIONS : proposes
  DESIGN_OPTIONS ||--o{ DESIGN_ITEMS : "uses products"
  DESIGN_OPTIONS {
    uuid id PK
    int version
    text status "draft|sent|client_approved"
  }
```

## 4. الكتالوج ✅ (item_categories, items, item_price_history, samples, sample_movements) والتسعير ✅ (المرحلة 6، الترحيل 008)

```mermaid
erDiagram
  ITEM_CATEGORIES ||--o{ ITEMS : groups
  ITEMS ||--o{ ITEM_PRICE_HISTORY : "price changes"
  PROJECTS ||--o{ QUOTATIONS : has
  MEASUREMENT_APPROVALS ||--o{ QUOTATIONS : "quantities from (measurement_version)"
  QUOTATIONS ||--|{ QUOTATION_VERSIONS : versioned
  QUOTATION_VERSIONS ||--o{ QUOTATION_LINES : contains
  QUOTATION_LINES }o--o| ITEMS : prices
  QUOTATION_LINES }o--o| OPENINGS : "opening_ref (snapshot id)"
  TENANTS ||--o| PRICING_SETTINGS : "service rates"
  QUOTATIONS { text number "Q-YYYY-NNNN" date valid_until int measurement_version }
  QUOTATION_VERSIONS {
    text status "draft|pending_approval|approved|sent|accepted|rejected|superseded"
    numeric discount_pct
    numeric subtotal "computed in SQL"
    numeric vat
    numeric total
    numeric cost
    numeric margin_pct
    jsonb vat_breakdown
  }
  QUOTATION_LINES {
    text kind "material|service|installation|transport|other"
    numeric quantity "3 decimals"
    numeric unit_price
    numeric discount_pct
    numeric vat_rate
    numeric unit_cost
    numeric net "generated"
  }
```

- الإجماليات تحسبها قاعدة البيانات (`sp.quotation_recalc`) بعد كل تغيير في البنود أو الخصم، وتطابق محرك TypeScript في `packages/measure/src/pricing.ts` هللةً بهللة.
- محتوى الإصدار مقفل بعد خروجه من المسودة (trigger)، والإصدارات لا تُحذف (لا صلاحية DELETE لدور التطبيق).

## 5. المشتريات والمخزون ✅ (المرحلة 7، الترحيل 009) — التنفيذ والمالية: مراحل لاحقة

```mermaid
erDiagram
  BRANCHES ||--o{ WAREHOUSES : has
  CONTACTS ||--o{ PURCHASE_ORDERS : "supplier"
  WAREHOUSES ||--o{ PURCHASE_ORDERS : "deliver to"
  PROJECTS ||--o{ PURCHASE_ORDERS : "for (optional)"
  PURCHASE_ORDERS ||--|{ PURCHASE_ORDER_LINES : contains
  PURCHASE_ORDER_LINES }o--|| ITEMS : orders
  PURCHASE_ORDERS ||--o{ STOCK_DOCUMENTS : "receipts (GRN)"
  STOCK_DOCUMENTS ||--|{ STOCK_MOVEMENTS : "append-only ledger"
  STOCK_MOVEMENTS }o--|| ITEMS : moves
  STOCK_MOVEMENTS }o--|| WAREHOUSES : in
  STOCK_MOVEMENTS }o--o| PURCHASE_ORDER_LINES : "receives"
  STOCK_MOVEMENTS }o--o| PROJECTS : "issued to / returned from"
  ITEMS ||--o{ STOCK_LEVELS : "balance per warehouse"
  PURCHASE_ORDERS { text number "PO-YYYY-NNNN" text status "draft..received|cancelled|closed" numeric total }
  PURCHASE_ORDER_LINES { numeric quantity numeric unit_cost numeric received_qty "ledger only" }
  STOCK_DOCUMENTS { text kind "receipt|issue|return|transfer|adjustment" text number }
  STOCK_MOVEMENTS { numeric quantity "signed" numeric unit_cost "average cost when leaving" }
  STOCK_LEVELS { numeric quantity "CHECK >= 0" numeric avg_cost "moving average" numeric min_qty "reorder point" }
```

- الأرصدة ومتوسط التكلفة يحدّثها `sp.stock_apply()` (SECURITY DEFINER) عند كل حركة؛ التطبيق لا يكتبها.
- السجل والسندات للإضافة فقط (منع على مستوى الأمر: UPDATE/DELETE/TRUNCATE).

## 5ب. التنفيذ والتركيب ✅ (المرحلة 8، الترحيل 010)

```mermaid
erDiagram
  TEAMS ||--o{ TEAM_MEMBERS : has
  MEMBERSHIPS ||--o{ TEAM_MEMBERS : "belongs to"
  MEASUREMENT_APPROVALS ||--o{ WORK_ORDERS : "frozen copy of"
  PROJECTS ||--o{ WORK_ORDERS : has
  WORK_ORDERS ||--|{ WORK_ORDER_LINES : "one per opening"
  WORK_ORDERS ||--o{ WORK_ORDER_MATERIALS : "materials issued"
  STOCK_DOCUMENTS ||--o{ WORK_ORDER_MATERIALS : "issue documents"
  PROJECTS ||--o{ INSTALLATION_JOBS : has
  TEAMS ||--o{ INSTALLATION_JOBS : "booked (no overlap)"
  INSTALLATION_JOBS ||--|{ INSTALLATION_CHECKLIST : has
  INSTALLATION_JOBS ||--o{ ATTACHMENTS : photos
  PROJECTS ||--o{ HANDOVERS : has
  INSTALLATION_JOBS ||--o{ HANDOVERS : "delivered by"
  WORK_ORDERS { text status "draft|released|in_progress|completed|cancelled" int measurement_version }
  WORK_ORDER_LINES { jsonb spec "frozen" text status "pending|in_progress|done" }
  INSTALLATION_JOBS { timestamptz starts_at timestamptz ends_at text status "scheduled|in_progress|completed|cancelled" }
  ATTACHMENTS { text content_type "jpeg|png|webp" int size_bytes "<= 5 MB" bytea data text sha256 }
  HANDOVERS { text status "draft|signed (final)" bytea signature_png jsonb summary }
```

## 5ج. المالية والفوترة ✅ (المرحلة 9، الترحيل 011)

```mermaid
erDiagram
  PROJECTS ||--o{ INVOICES : billed
  QUOTATION_VERSIONS ||--o{ INVOICES : "milestones (sum <= 100%)"
  INVOICES ||--|{ INVOICE_LINES : contains
  INVOICES ||--o{ INVOICES : "credit notes (original_invoice_id)"
  INVOICES ||--o{ RECEIPTS : "paid by (<= balance)"
  PROJECTS ||--o{ RECEIPTS : "on account"
  CONTACTS ||--o{ SUPPLIER_INVOICES : "supplier"
  PURCHASE_ORDERS ||--o{ SUPPLIER_INVOICES : "matched to received value"
  SUPPLIER_INVOICES ||--o{ SUPPLIER_PAYMENTS : "pending, approved (other person), paid"
  INVOICES { text number "assigned at issue, gapless" text kind "invoice|credit_note" text status "draft|issued (final)" text invoice_type "standard|simplified" text qr_tlv "ZATCA phase 1" jsonb seller "frozen" jsonb buyer "frozen" }
  RECEIPTS { numeric amount text status "posted|voided (reason)" }
  SUPPLIER_INVOICES { text supplier_ref "unique per supplier" numeric received_value numeric variance text status "draft|approved|rejected" }
  SUPPLIER_PAYMENTS { text status "pending|approved|paid|rejected" uuid requested_by uuid approved_by "must differ" }
```

## 5د. البوابات والضمان والصيانة وطلبات التسعير ✅ (المرحلة 10، الترحيل 012)

```mermaid
erDiagram
  CONTACTS ||--o{ MEMBERSHIPS : "portal login (kind customer|supplier, contact_id)"
  PROJECTS ||--o{ FILES : "documents (versions by document_key)"
  CONTACTS ||--o{ PORTAL_MESSAGES : "conversation"
  PROJECTS ||--o{ CUSTOMER_APPROVALS : "measurements / quotation decisions (append-only)"
  PROJECTS ||--o| WARRANTIES : "starts when the handover is signed"
  PROJECTS ||--o{ MAINTENANCE_REQUESTS : "service"
  MAINTENANCE_REQUESTS }o--o| INSTALLATION_JOBS : "visit"
  MAINTENANCE_REQUESTS }o--o| INVOICES : "out-of-warranty draft invoice"
  RFQS ||--|{ RFQ_LINES : items
  RFQS ||--|{ RFQ_SUPPLIERS : invited
  RFQ_SUPPLIERS ||--o{ RFQ_QUOTES : "price per line"
  RFQS }o--o| PURCHASE_ORDERS : "award -> DRAFT order"
  PURCHASE_ORDERS ||--o{ PO_ACKNOWLEDGEMENTS : "supplier confirms (append-only)"
  FILES { bytea data text sha256 bool visible_to_portal text uploaded_via "staff|portal" uuid document_key int version }
  MAINTENANCE_REQUESTS { text number text status "open|scheduled|resolved|closed|cancelled" bool under_warranty int rating "1-5, once" }
  RFQS { text number text status "draft|sent|closed|cancelled" }
```

## 5هـ. التقارير والمستندات ✅ (المرحلة 12، الترحيل 014)

```mermaid
erDiagram
  TENANTS ||--o| PRINT_SETTINGS : "paper A4|A5, orientation, company logo (<=300KB), notes, show_qr"
  USERS ||--o{ REPORT_EXPORTS : "exported_by"
  REPORT_EXPORTS { text number "RPT-YYYY-NNNN" text report_key jsonb params text format "csv|xlsx|print" text locale int row_count text sha256 "of the exact rows (append-only)" }
  FILES ||--o{ FILES : "versions share document_key"
```

## 5و. الأمان والتكامل وSaaS ✅ (المرحلة 13، الترحيل 015)

```mermaid
erDiagram
  PLANS ||--o{ TENANTS : "tenants.plan (limits: users, projects, storage; features)"
  MEMBERSHIPS ||--o{ API_KEYS : "acts as (scopes subset)"
  API_KEYS ||--o{ INTEGRATION_LOG : "every request (append-only)"
  INTEGRATION_EVENTS ||--o{ WEBHOOK_DELIVERIES : "fan-out (written in the business transaction)"
  WEBHOOK_SUBSCRIPTIONS ||--o{ WEBHOOK_DELIVERIES : "pending|sent|dead, attempts, backoff"
  API_KEYS { text prefix bytea key_hash "SHA-256 only" text_arr scopes timestamptz expires_at timestamptz revoked_at }
  WEBHOOK_SUBSCRIPTIONS { text url "HTTPS, public" text_arr events text secret_enc "AES-256-GCM" }
```
Sessions and login_events (003) are read only through `sp.my_sessions()`, `sp.tenant_sessions()`, `sp.tenant_login_history()`.

## 6. المجلس الاستشاري ✅ (المرحلة 11، الترحيل 013) — والتكامل (المرحلة 13)

```mermaid
erDiagram
  AI_RUNS ||--o{ AI_FINDINGS : "raises (append-only run)"
  AI_FINDINGS ||--o| APPROVAL_REQUESTS : "may propose"
  PROJECTS ||--o{ AI_FINDINGS : "about"
  PROJECTS ||--o{ AI_MEMORY : "notes, dismissals"
  AI_AGENT_SETTINGS { text agent_key bool enabled jsonb config "thresholds" }
  AI_RUNS { text scope "tenant|project" text engine "rules-v1" text_arr agents jsonb skipped jsonb summary uuid requested_by }
  AI_FINDINGS { text agent_key text rule text severity "info|warning|critical" text fingerprint jsonb evidence text status "open|accepted|dismissed|superseded" uuid decided_by }
  APPROVAL_REQUESTS { text number text action "create_task|draft_reorder_po|send_client_reminder ONLY" text required_permission jsonb payload text status "pending|executed|rejected|cancelled" uuid decided_by "a person" jsonb result }
  AI_MEMORY { text kind "note|dismissal" text key text content }
  API_KEYS { uuid id PK text prefix text hash text_arr scopes }
  WEBHOOK_SUBSCRIPTIONS ||--o{ WEBHOOK_DELIVERIES : sends
```
