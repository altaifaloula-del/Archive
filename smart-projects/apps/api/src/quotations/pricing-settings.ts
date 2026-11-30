import { z } from 'zod';

const money = z.number().nonnegative().max(1e7);
/** Per-tenant pricing rules for lines generated from measurements. Prices and costs exclude VAT. */
export const PricingSettings = z.object({
  tailoringPricePerMetre: money.default(35),      // curtains: per metre of track
  tailoringCostPerMetre: money.default(20),
  blindMakingPricePerM2: money.default(40),       // roller blinds: per m²
  blindMakingCostPerM2: money.default(22),
  installationPricePerOpening: money.default(60),
  installationCostPerOpening: money.default(30),
  transportPrice: money.default(150),             // once per quotation; 0 = no transport line
  transportCost: money.default(90),
  vatRate: z.number().min(0).max(100).default(15),
  validityDays: z.number().int().min(1).max(365).default(15),
  minMarginPct: z.number().min(0).max(100).default(25),   // below this the quotation shows a warning
  requireSeparateApprover: z.boolean().default(false),    // the person who submitted cannot approve
  termsAr: z.string().max(4000).default('العرض ساري لمدة 15 يوماً من تاريخه. دفعة مقدمة 50% عند الاعتماد والباقي عند التسليم. مدة التنفيذ 21 يوم عمل من استلام الدفعة المقدمة. الأسعار شاملة التفصيل والتركيب ما لم يُذكر خلاف ذلك.'),
  termsEn: z.string().max(4000).default('Valid for 15 days. 50% advance on approval, balance on delivery. Execution within 21 working days of the advance payment. Prices include tailoring and installation unless stated otherwise.'),
});
export type PricingSettings = z.infer<typeof PricingSettings>;
