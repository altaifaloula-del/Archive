'use client';
import { createContext, ReactNode, useCallback, useContext } from 'react';
import { useRouter } from 'next/navigation';

import { arCatalog, enCatalog } from './i18n-catalog';
import { arMeasure, enMeasure } from './i18n-measure';
import { arProjects, enProjects } from './i18n-projects';
import { arQuote, enQuote } from './i18n-quote';
import { arStock, enStock } from './i18n-stock';
import { arExec, enExec } from './i18n-exec';
import { arFin, enFin } from './i18n-fin';
import { arPortal, enPortal } from './i18n-portal';
import { aiAr, aiEn } from './i18n-ai';
import { repAr, repEn } from './i18n-reports';
import { secAr, secEn } from './i18n-security';
import { dirOf, Locale, LOCALE_COOKIE } from './locale';

export type { Locale } from './locale';

const arBase = {
  app_name: 'سمارت بروجكتس',
  app_tagline: 'منظومة إدارة المشاريع الذكية',
  // auth
  login_title: 'تسجيل الدخول',
  login_subtitle: 'أدخل بيانات حسابك للمتابعة',
  email: 'البريد الإلكتروني',
  password: 'كلمة المرور',
  sign_in: 'دخول',
  mfa_title: 'التحقق بخطوتين',
  mfa_prompt: 'أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة',
  mfa_code: 'رمز التحقق',
  verify: 'تحقق',
  choose_tenant: 'اختر الحساب',
  choose_tenant_prompt: 'بريدك مرتبط بأكثر من جهة. اختر الجهة التي تريد الدخول إليها.',
  back: 'رجوع',
  logout: 'تسجيل الخروج',
  // shell
  nav_dashboard: 'لوحة التحكم',
  nav_settings: 'الإعدادات',
  nav_companies: 'الشركات',
  nav_branches: 'الفروع',
  nav_users: 'المستخدمون',
  nav_roles: 'الأدوار والصلاحيات',
  nav_sectors: 'القطاعات وأنواع المشاريع',
  nav_audit: 'سجل التدقيق',
  nav_account: 'حسابي والأمان',
  collapse: 'طي القائمة',
  expand: 'توسيع القائمة',
  menu: 'القائمة',
  language: 'English',
  switch_tenant: 'تبديل الجهة',
  // common
  save: 'حفظ',
  cancel: 'إلغاء',
  create: 'إضافة',
  edit: 'تعديل',
  delete: 'حذف',
  close: 'إغلاق',
  loading: 'جارٍ التحميل…',
  load_more: 'تحميل المزيد',
  actions: 'الإجراءات',
  name_ar: 'الاسم بالعربية',
  name_en: 'الاسم بالإنجليزية',
  code: 'الرمز',
  created_at: 'تاريخ الإنشاء',
  status: 'الحالة',
  active: 'نشط',
  inactive: 'موقوف',
  yes: 'نعم',
  no: 'لا',
  none: 'لا يوجد',
  optional: 'اختياري',
  saved: 'تم الحفظ',
  confirm_delete: 'هل أنت متأكد من الحذف؟',
  // dashboard
  welcome: 'مرحباً،',
  kpi_companies: 'الشركات',
  kpi_branches: 'الفروع',
  kpi_staff: 'المستخدمون النشطون',
  kpi_project_types: 'أنواع المشاريع',
  projects_by_status: 'المشاريع حسب الحالة',
  no_projects_yet: 'لا توجد مشاريع بعد. وحدة المشاريع تأتي في المرحلة الثالثة.',
  recent_activity: 'آخر النشاطات',
  setup_title: 'خطوات الإعداد',
  setup_sector: 'فعّل قطاع الستائر والمفروشات',
  setup_company: 'أكمل بيانات الشركة والرقم الضريبي',
  setup_users: 'أضف فريق العمل وحدد أدوارهم',
  setup_mfa: 'فعّل التحقق بخطوتين لحسابك',
  // companies & branches
  companies_title: 'الشركات',
  companies_hint: 'الكيانات القانونية التابعة لحسابك. لكل شركة فروعها وعملتها ورقمها الضريبي.',
  add_company: 'إضافة شركة',
  vat_number: 'الرقم الضريبي',
  vat_hint: '15 رقماً يبدأ وينتهي بالرقم 3',
  currency: 'العملة',
  branches: 'الفروع',
  branches_title: 'الفروع',
  branches_hint: 'فروع كل شركة. تُستخدم لتحديد نطاق الصلاحيات والمخزون والمشاريع.',
  add_branch: 'إضافة فرع',
  company: 'الشركة',
  // users
  users_title: 'المستخدمون',
  users_hint: 'دعوة أعضاء الفريق وتحديد أدوارهم ونطاق كل دور.',
  invite_user: 'دعوة مستخدم',
  full_name: 'الاسم الكامل',
  roles: 'الأدوار',
  role: 'الدور',
  scope: 'النطاق',
  scope_tenant: 'كل الجهة',
  scope_company: 'شركة',
  scope_branch: 'فرع',
  scope_project: 'مشروع',
  scope_target: 'تحديد النطاق',
  add_role: 'إضافة دور',
  remove_role: 'إزالة الدور',
  deactivate: 'إيقاف',
  activate: 'تفعيل',
  mfa: 'التحقق بخطوتين',
  temp_password_title: 'كلمة مرور مؤقتة',
  temp_password_note: 'انسخها الآن وسلّمها للمستخدم بطريقة آمنة. لن تظهر مرة أخرى، ويمكنه تغييرها من «حسابي».',
  existing_account_note: 'هذا البريد لديه حساب مسبق، فتم ربطه بجهتك ويستخدم كلمة مروره الحالية.',
  you: 'أنت',
  // roles
  roles_title: 'الأدوار والصلاحيات',
  roles_hint: 'الأدوار النظامية ثابتة ومطابقة لمصفوفة الصلاحيات المعتمدة. أنشئ دوراً مخصصاً لأي احتياج آخر.',
  system_role: 'نظامي',
  custom_role: 'مخصص',
  new_role: 'دور جديد',
  role_key: 'المعرّف (بالإنجليزية)',
  permissions: 'الصلاحيات',
  assignments: 'الإسنادات',
  module: 'الوحدة',
  act_view: 'عرض', act_create: 'إضافة', act_edit: 'تعديل', act_delete: 'حذف', act_approve: 'اعتماد', act_export: 'تصدير',
  // sectors
  sectors_title: 'القطاعات وأنواع المشاريع',
  sectors_hint: 'كل قطاع يحدد مراحل المشروع الافتراضية والحقول الخاصة به. التفعيل ينسخ القالب لجهتك لتعدّله لاحقاً.',
  enable_sector: 'تفعيل القطاع',
  enabled: 'مفعّل',
  stages: 'المراحل',
  custom_fields: 'الحقول الخاصة',
  project_types: 'أنواع المشاريع المفعّلة',
  projects_count: 'عدد المشاريع',
  // audit
  audit_title: 'سجل التدقيق',
  audit_hint: 'سجل إلحاقي لا يمكن تعديله أو حذفه. يوثّق من فعل ماذا ومتى.',
  when: 'الوقت',
  actor: 'المنفّذ',
  action: 'العملية',
  entity: 'السجل',
  details: 'التفاصيل',
  all_entities: 'كل السجلات',
  system: 'النظام',
  // account
  account_title: 'حسابي والأمان',
  profile: 'الملف الشخصي',
  interface_language: 'لغة الواجهة',
  change_password: 'تغيير كلمة المرور',
  current_password: 'كلمة المرور الحالية',
  new_password: 'كلمة المرور الجديدة',
  password_rule: '10 أحرف على الأقل وتحتوي على حرف ورقم',
  password_changed: 'تم تغيير كلمة المرور وإنهاء جلساتك الأخرى',
  mfa_enabled_msg: 'التحقق بخطوتين مفعّل لحسابك.',
  mfa_disabled_msg: 'التحقق بخطوتين غير مفعّل. ننصح بتفعيله لحماية حسابك.',
  mfa_start: 'بدء التفعيل',
  mfa_scan: 'امسح الرمز بتطبيق المصادقة (Google Authenticator أو Microsoft Authenticator)، ثم أدخل الرمز الظاهر.',
  mfa_manual: 'أو أدخل المفتاح يدوياً:',
  mfa_enable: 'تفعيل',
  mfa_disable: 'إيقاف التحقق بخطوتين',
  // errors
  err_invalid_credentials: 'البريد الإلكتروني أو كلمة المرور غير صحيحة',
  err_account_locked: 'تم إيقاف الحساب مؤقتاً بعد محاولات فاشلة متكررة. حاول بعد 15 دقيقة.',
  err_invalid_mfa_code: 'رمز التحقق غير صحيح',
  err_validation_failed: 'تحقق من البيانات المدخلة',
  err_duplicate: 'هذا السجل موجود مسبقاً',
  err_permission_denied: 'ليست لديك صلاحية لهذه العملية',
  err_forbidden: 'العملية غير مسموحة',
  err_wrong_password: 'كلمة المرور الحالية غير صحيحة',
  err_cannot_deactivate_self: 'لا يمكنك إيقاف حسابك',
  err_scope_not_found: 'النطاق المحدد غير موجود',
  err_referenced_or_missing: 'السجل مرتبط ببيانات أخرى أو غير موجود',
  err_constraint_violation: 'البيانات تخالف القيود المحددة',
  err_rejected: 'تم رفض العملية',
  err_too_many: 'محاولات كثيرة. انتظر دقيقة ثم حاول مجدداً.',
  err_generic: 'حدث خطأ غير متوقع',
  err_last_admin: 'يجب أن يبقى مدير واحد نشط على الأقل',
};

const enBase: typeof arBase = {
  app_name: 'SMART PROJECTS',
  app_tagline: 'Smart project management ecosystem',
  login_title: 'Sign in',
  login_subtitle: 'Enter your account details to continue',
  email: 'Email',
  password: 'Password',
  sign_in: 'Sign in',
  mfa_title: 'Two-step verification',
  mfa_prompt: 'Enter the 6-digit code from your authenticator app',
  mfa_code: 'Verification code',
  verify: 'Verify',
  choose_tenant: 'Choose account',
  choose_tenant_prompt: 'Your email belongs to more than one organisation. Choose where to sign in.',
  back: 'Back',
  logout: 'Sign out',
  nav_dashboard: 'Dashboard',
  nav_settings: 'Settings',
  nav_companies: 'Companies',
  nav_branches: 'Branches',
  nav_users: 'Users',
  nav_roles: 'Roles & permissions',
  nav_sectors: 'Sectors & project types',
  nav_audit: 'Audit log',
  nav_account: 'My account & security',
  collapse: 'Collapse menu',
  expand: 'Expand menu',
  menu: 'Menu',
  language: 'العربية',
  switch_tenant: 'Switch organisation',
  save: 'Save',
  cancel: 'Cancel',
  create: 'Add',
  edit: 'Edit',
  delete: 'Delete',
  close: 'Close',
  loading: 'Loading…',
  load_more: 'Load more',
  actions: 'Actions',
  name_ar: 'Arabic name',
  name_en: 'English name',
  code: 'Code',
  created_at: 'Created',
  status: 'Status',
  active: 'Active',
  inactive: 'Suspended',
  yes: 'Yes',
  no: 'No',
  none: 'None',
  optional: 'optional',
  saved: 'Saved',
  confirm_delete: 'Are you sure you want to delete this?',
  welcome: 'Welcome,',
  kpi_companies: 'Companies',
  kpi_branches: 'Branches',
  kpi_staff: 'Active users',
  kpi_project_types: 'Project types',
  projects_by_status: 'Projects by status',
  no_projects_yet: 'No projects yet. The projects module arrives in phase 3.',
  recent_activity: 'Recent activity',
  setup_title: 'Setup checklist',
  setup_sector: 'Enable the curtains & furnishings sector',
  setup_company: 'Complete company details and VAT number',
  setup_users: 'Add your team and assign roles',
  setup_mfa: 'Turn on two-step verification',
  companies_title: 'Companies',
  companies_hint: 'Legal entities in your account. Each company has its own branches, currency and VAT number.',
  add_company: 'Add company',
  vat_number: 'VAT number',
  vat_hint: '15 digits, starting and ending with 3',
  currency: 'Currency',
  branches: 'Branches',
  branches_title: 'Branches',
  branches_hint: 'Branches of each company. Used to scope permissions, stock and projects.',
  add_branch: 'Add branch',
  company: 'Company',
  users_title: 'Users',
  users_hint: 'Invite team members and set their roles and the scope of each role.',
  invite_user: 'Invite user',
  full_name: 'Full name',
  roles: 'Roles',
  role: 'Role',
  scope: 'Scope',
  scope_tenant: 'Whole organisation',
  scope_company: 'Company',
  scope_branch: 'Branch',
  scope_project: 'Project',
  scope_target: 'Scope target',
  add_role: 'Add role',
  remove_role: 'Remove role',
  deactivate: 'Suspend',
  activate: 'Activate',
  mfa: 'Two-step verification',
  temp_password_title: 'Temporary password',
  temp_password_note: 'Copy it now and hand it to the user securely. It will not be shown again; they can change it under "My account".',
  existing_account_note: 'This email already had an account, so it was linked to your organisation and keeps its current password.',
  you: 'you',
  roles_title: 'Roles & permissions',
  roles_hint: 'System roles are fixed and follow the approved permission matrix. Create a custom role for anything else.',
  system_role: 'System',
  custom_role: 'Custom',
  new_role: 'New role',
  role_key: 'Identifier',
  permissions: 'Permissions',
  assignments: 'Assignments',
  module: 'Module',
  act_view: 'View', act_create: 'Create', act_edit: 'Edit', act_delete: 'Delete', act_approve: 'Approve', act_export: 'Export',
  sectors_title: 'Sectors & project types',
  sectors_hint: 'A sector defines default project stages and its own fields. Enabling copies the template into your organisation so you can adapt it.',
  enable_sector: 'Enable sector',
  enabled: 'Enabled',
  stages: 'Stages',
  custom_fields: 'Sector fields',
  project_types: 'Enabled project types',
  projects_count: 'Projects',
  audit_title: 'Audit log',
  audit_hint: 'Append-only record that cannot be edited or deleted. Shows who did what and when.',
  when: 'When',
  actor: 'Actor',
  action: 'Action',
  entity: 'Record',
  details: 'Details',
  all_entities: 'All records',
  system: 'System',
  account_title: 'My account & security',
  profile: 'Profile',
  interface_language: 'Interface language',
  change_password: 'Change password',
  current_password: 'Current password',
  new_password: 'New password',
  password_rule: 'At least 10 characters with a letter and a digit',
  password_changed: 'Password changed and your other sessions were signed out',
  mfa_enabled_msg: 'Two-step verification is on for your account.',
  mfa_disabled_msg: 'Two-step verification is off. We recommend turning it on.',
  mfa_start: 'Set up',
  mfa_scan: 'Scan the code with an authenticator app (Google or Microsoft Authenticator), then enter the code it shows.',
  mfa_manual: 'Or enter this key manually:',
  mfa_enable: 'Turn on',
  mfa_disable: 'Turn off two-step verification',
  err_invalid_credentials: 'Incorrect email or password',
  err_account_locked: 'Account temporarily locked after repeated failed attempts. Try again in 15 minutes.',
  err_invalid_mfa_code: 'Incorrect verification code',
  err_validation_failed: 'Please check the highlighted fields',
  err_duplicate: 'This record already exists',
  err_permission_denied: 'You do not have permission for this action',
  err_forbidden: 'This action is not allowed',
  err_wrong_password: 'Current password is incorrect',
  err_cannot_deactivate_self: 'You cannot suspend your own account',
  err_scope_not_found: 'The selected scope does not exist',
  err_referenced_or_missing: 'The record is in use or no longer exists',
  err_constraint_violation: 'The data breaks a rule',
  err_rejected: 'The action was rejected',
  err_too_many: 'Too many attempts. Wait a minute and try again.',
  err_generic: 'Something went wrong',
  err_last_admin: 'At least one active administrator must remain',
};

const ar = { ...arBase, ...arProjects, ...arMeasure, ...arCatalog, ...arQuote, ...arStock, ...arExec, ...arFin, ...arPortal, ...aiAr, ...repAr, ...secAr };
type Dict = typeof ar;
const en: Dict = { ...enBase, ...enProjects, ...enMeasure, ...enCatalog, ...enQuote, ...enStock, ...enExec, ...enFin, ...enPortal, ...aiEn, ...repEn, ...secEn };

export const dictionaries: Record<Locale, Dict> = { ar, en };
export type TKey = keyof Dict;

/** Labels for permission modules and audit entities (shared vocabulary). */
export const moduleLabels: Record<string, [string, string]> = {
  dashboard: ['لوحة التحكم', 'Dashboard'], projects: ['المشاريع', 'Projects'], tasks: ['المهام', 'Tasks'],
  contacts: ['جهات الاتصال', 'Contacts'], measurements: ['القياسات', 'Measurements'], designs: ['التصاميم', 'Designs'],
  catalog: ['الكتالوج', 'Catalogue'], quotations: ['عروض الأسعار', 'Quotations'], procurement: ['المشتريات', 'Procurement'],
  purchase_orders: ['أوامر الشراء', 'Purchase orders'], inventory: ['المخزون', 'Inventory'], execution: ['التنفيذ والتركيب', 'Execution'],
  finance: ['المالية', 'Finance'], payments: ['المدفوعات', 'Payments'], warranty: ['الضمان والصيانة', 'Warranty'],
  documents: ['المستندات', 'Documents'], reports: ['التقارير', 'Reports'], ai_council: ['المجلس الاستشاري', 'AI council'],
  approvals: ['الاعتمادات', 'Approvals'], users: ['المستخدمون', 'Users'], roles: ['الأدوار', 'Roles'],
  settings: ['الإعدادات', 'Settings'], integrations: ['التكاملات', 'Integrations'], audit_log: ['سجل التدقيق', 'Audit log'],
  companies: ['الشركات', 'Companies'], branches: ['الفروع', 'Branches'], memberships: ['العضويات', 'Memberships'],
  role_assignments: ['إسناد الأدوار', 'Role assignments'], role_permissions: ['صلاحيات الأدوار', 'Role permissions'],
  project_types: ['أنواع المشاريع', 'Project types'], tenants: ['الجهة', 'Organisation'],
  contact_interactions: ['سجل التواصل', 'Communication log'],
  sites: ['المواقع', 'Sites'], floors: ['الطوابق', 'Floors'], rooms: ['الغرف', 'Rooms'], openings: ['الفتحات', 'Openings'],
  measurement_sets: ['حالة القياسات', 'Measurement status'],
  quotation_versions: ['إصدارات العروض', 'Quotation versions'],
  quotation_lines: ['بنود العروض', 'Quotation lines'], pricing_settings: ['إعدادات التسعير', 'Pricing settings'],
  warehouses: ['المستودعات', 'Warehouses'], purchase_order_lines: ['بنود أوامر الشراء', 'Purchase order lines'],
  stock_documents: ['سندات المخزون', 'Stock documents'],
  teams: ['الفرق', 'Teams'], work_orders: ['أوامر العمل', 'Work orders'], work_order_lines: ['بنود أوامر العمل', 'Work order lines'],
  installation_jobs: ['مواعيد التركيب', 'Installation visits'], installation_checklist: ['قائمة التحقق', 'Checklist'],
  handovers: ['محاضر التسليم', 'Handovers'], attachments: ['الصور والمرفقات', 'Photos'],
  invoices: ['الفواتير', 'Invoices'], invoice_lines: ['بنود الفواتير', 'Invoice lines'], receipts: ['سندات القبض', 'Receipts'],
  supplier_invoices: ['فواتير الموردين', 'Supplier invoices'], supplier_payments: ['دفعات الموردين', 'Supplier payments'],
  finance_settings: ['إعدادات الفوترة', 'Invoicing settings'],
  files: ['المستندات', 'Documents'], customer_approvals: ['قرارات العملاء', 'Client decisions'], warranties: ['الضمانات', 'Warranties'],
  maintenance_requests: ['طلبات الصيانة', 'Maintenance requests'], rfqs: ['طلبات التسعير', 'Requests for quotation'], po_acknowledgements: ['تأكيدات الموردين', 'Supplier confirmations'],
  items: ['الأصناف', 'Items'], item_categories: ['تصنيفات الأصناف', 'Item categories'], samples: ['العينات', 'Samples'],
};
export const actionLabels: Record<string, [string, string]> = {
  insert: ['إضافة', 'Created'], update: ['تعديل', 'Updated'], delete: ['حذف', 'Deleted'], login: ['تسجيل دخول', 'Signed in'],
  invite: ['دعوة', 'Invited'], provision: ['إنشاء الجهة', 'Provisioned'], password_change: ['تغيير كلمة المرور', 'Password changed'],
  mfa_enable: ['تفعيل التحقق بخطوتين', 'MFA on'], mfa_disable: ['إيقاف التحقق بخطوتين', 'MFA off'],
};
export const roleLabel = (r: { name_ar?: string; name_en?: string; nameAr?: string; nameEn?: string }, l: Locale) =>
  l === 'ar' ? (r.name_ar ?? r.nameAr ?? '') : (r.name_en ?? r.nameEn ?? '');

const I18nCtx = createContext<{ locale: Locale; t: (k: TKey) => string; setLocale: (l: Locale) => void }>(null!);

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const router = useRouter();
  const t = useCallback((k: TKey) => dictionaries[locale][k] ?? k, [locale]);
  const setLocale = useCallback((l: Locale) => {
    document.cookie = `${LOCALE_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
    document.documentElement.lang = l;
    document.documentElement.dir = dirOf(l);
    router.refresh();
  }, [router]);
  return <I18nCtx.Provider value={{ locale, t, setLocale }}>{children}</I18nCtx.Provider>;
}

export const useI18n = () => useContext(I18nCtx);

/** Maps an API error to a translated message. */
export function errorText(e: unknown, t: (k: TKey) => string): string {
  const err = e as { status?: number; code?: string; message?: string };
  if (err?.status === 429) return t('err_too_many');
  if (err?.message && /at least one active administrator/.test(err.message)) return t('err_last_admin');
  if (err?.code === 'insufficient_stock') {
    const b = (e as { body?: { sku?: string; available?: string; requested?: string } }).body;
    return `${t('err_insufficient_stock')} ${b?.sku ?? ''}: ${Number(b?.available ?? 0)} / ${Number(b?.requested ?? 0)}`;
  }
  if (err?.code === 'exceeds_balance' || err?.code === 'exceeds_supplier_balance') {
    const b = (e as { body?: { balance?: string; available?: string } }).body;
    return `${t(`err_${err.code}` as TKey)} (${b?.balance ?? b?.available ?? ''})`;
  }
  if (err?.code === 'team_already_booked') return `${t('err_team_already_booked' as TKey)}: ${(e as { body?: { job?: string } }).body?.job ?? ''}`;
  const key = `err_${err?.code}` as TKey;
  return key in dictionaries.ar ? t(key) : t('err_generic');
}

export const fmtDate = (d: string | Date, l: Locale) =>
  new Intl.DateTimeFormat(l === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d));

/** Fills {placeholders} in a translated string. */
export const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

export const fmtDay = (d: string | null | undefined, l: Locale) =>
  d ? new Intl.DateTimeFormat(l === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(d.length === 10 ? d + 'T00:00:00Z' : d)) : '—';

export const fmtMoney = (v: string | number | null | undefined, l: Locale, currency = 'SAR') =>
  v == null ? '—' : new Intl.NumberFormat(l === 'ar' ? 'ar-SA-u-nu-latn' : 'en-SA', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(v));

/** Today in Riyadh as YYYY-MM-DD (matches the server's business day). */
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
