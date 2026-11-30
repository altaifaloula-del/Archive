// Curtain and roller-blind quantity calculation. Integer millimetres throughout.
//
// Conventions (all defaults overridable per tenant/project/opening):
//  • Track width   recess: opening − clearance;  wall/ceiling: opening + 2 × side extension.
//  • Finished drop floor:      track height (floor→track) − floor clearance
//                  sill:       recess: opening height − clearance; wall: opening height + top extension;
//                              ceiling: track height − sill height − clearance
//                  below_sill: wall: opening height + top extension + below-sill extension;
//                              ceiling: track height − sill height + below-sill extension; recess: not possible
//  • Flat width per panel = ⌈(⌈track × fullness⌉ + centre overlap) / panels⌉ + 2 × side hem
//  • "drop" method (vertical seams): widths per panel = ⌈panel flat width / (fabric width − 2 × seam)⌉,
//    cut length = drop + header + hem, rounded UP to the pattern repeat; one extra repeat per opening to match the pattern.
//  • "railroad" method (fabric turned, no seams): needs cut length ≤ fabric width; fabric length = flat width.
//  • Order quantity adds the cutting-waste % and rounds UP to the order step (default 10 cm).

export type Mount = 'ceiling' | 'wall' | 'recess';
export type LengthType = 'floor' | 'sill' | 'below_sill';
export type Product = 'curtain' | 'roller_blind';
export type Lining = 'none' | 'standard' | 'blackout' | 'thermal';

export interface CurtainSettings {
  sideExtensionMm: number; recessClearanceMm: number; topExtensionMm: number; belowSillMm: number;
  sillClearanceMm: number; floorClearanceMm: number; overlapMm: number; sideHemMm: number;
  headerMm: number; hemMm: number; liningHemMm: number; seamMm: number; hookSpacingMm: number;
  fabricWidthMm: number; liningWidthMm: number; fullness: number; wastePct: number; orderStepMm: number; trackStepMm: number;
  blindSideOverlapMm: number; blindTopMm: number; blindBottomMm: number; blindRollAllowanceMm: number; blindFabricWidthMm: number;
}

export const DEFAULT_SETTINGS: Readonly<CurtainSettings> = Object.freeze({
  sideExtensionMm: 150, recessClearanceMm: 10, topExtensionMm: 150, belowSillMm: 150,
  sillClearanceMm: 10, floorClearanceMm: 10, overlapMm: 100, sideHemMm: 50,
  headerMm: 150, hemMm: 200, liningHemMm: 100, seamMm: 15, hookSpacingMm: 100,
  fabricWidthMm: 2800, liningWidthMm: 2800, fullness: 2, wastePct: 5, orderStepMm: 100, trackStepMm: 100,
  blindSideOverlapMm: 50, blindTopMm: 100, blindBottomMm: 50, blindRollAllowanceMm: 300, blindFabricWidthMm: 2500,
});

export interface OpeningInput {
  product: Product;
  widthMm: number;               // measured opening width
  heightMm: number;              // measured opening height
  mount: Mount;
  lengthType?: LengthType;       // curtains only; default 'floor'
  trackHeightMm?: number | null; // floor → track (or ceiling) height
  sillHeightMm?: number | null;  // floor → sill
  quantity?: number;             // identical openings
  fullness?: number;
  panels?: 1 | 2;
  fabricWidthMm?: number;
  patternRepeatMm?: number;
  method?: 'drop' | 'railroad';
  lining?: Lining;
}

export type IssueCode =
  | 'invalid_width' | 'invalid_height' | 'invalid_quantity' | 'invalid_fullness' | 'invalid_fabric_width' | 'invalid_repeat'
  | 'track_height_required' | 'sill_height_required' | 'below_sill_in_recess' | 'track_too_low' | 'sill_above_track'
  | 'railroad_too_tall' | 'blind_too_wide' | 'non_positive_result'
  | 'low_fullness' | 'high_fullness' | 'very_wide_panel' | 'heavy_curtain' | 'large_blind';
export interface Issue { code: IssueCode; severity: 'error' | 'warning'; detail?: Record<string, number | string> }

export interface CurtainResult {
  product: 'curtain';
  trackWidthMm: number; trackOrderMm: number; finishedDropMm: number;
  pleatedWidthMm: number; panelFlatWidthMm: number; flatWidthMm: number;
  method: 'drop' | 'railroad'; widthsPerPanel: number | null; totalWidths: number | null; cutLengthMm: number;
  fabricPerOpeningMm: number; fabricTotalMm: number; fabricOrderMm: number;
  liningPerOpeningMm: number; liningTotalMm: number; liningOrderMm: number;
  hooksPerOpening: number; quantity: number; fullness: number; panels: 1 | 2;
  wasteAreaMm2: number; wastePct: number;
}
export interface BlindResult {
  product: 'roller_blind';
  blindWidthMm: number; blindDropMm: number; areaMm2: number; fabricPerOpeningMm: number; fabricTotalMm: number; fabricOrderMm: number;
  quantity: number;
}
export type CalcResult =
  | { ok: true; result: CurtainResult | BlindResult; issues: Issue[] }
  | { ok: false; issues: Issue[] };

const err = (code: IssueCode, detail?: Issue['detail']): Issue => ({ code, severity: 'error', detail });
const warn = (code: IssueCode, detail?: Issue['detail']): Issue => ({ code, severity: 'warning', detail });
const ceilTo = (v: number, step: number) => (step > 0 ? Math.ceil(v / step) * step : v);
const isLen = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

export function calculate(input: OpeningInput, overrides: Partial<CurtainSettings> = {}): CalcResult {
  const s: CurtainSettings = { ...DEFAULT_SETTINGS, ...overrides };
  const issues: Issue[] = [];
  const q = input.quantity ?? 1;
  if (!isLen(input.widthMm, 100, 30000)) issues.push(err('invalid_width', { min: 100, max: 30000 }));
  if (!isLen(input.heightMm, 100, 15000)) issues.push(err('invalid_height', { min: 100, max: 15000 }));
  if (!Number.isInteger(q) || q < 1 || q > 500) issues.push(err('invalid_quantity'));
  if (issues.length) return { ok: false, issues };
  return input.product === 'roller_blind' ? blind(input, s, q) : curtain(input, s, q);
}

function finishedDrop(i: OpeningInput, s: CurtainSettings, issues: Issue[]): number | null {
  const lt = i.lengthType ?? 'floor';
  const track = i.trackHeightMm ?? null, sill = i.sillHeightMm ?? null;
  if (track !== null && !isLen(track, 100, 20000)) { issues.push(err('track_height_required')); return null; }
  if (lt === 'floor') {
    if (track === null) { issues.push(err('track_height_required')); return null; }
    return track - s.floorClearanceMm;
  }
  if (i.mount === 'recess') {
    if (lt === 'below_sill') { issues.push(err('below_sill_in_recess')); return null; }
    return i.heightMm - s.sillClearanceMm;
  }
  if (i.mount === 'wall') return i.heightMm + s.topExtensionMm + (lt === 'below_sill' ? s.belowSillMm : 0);
  // ceiling mount, sill / below_sill: needs both heights
  if (track === null) { issues.push(err('track_height_required')); return null; }
  if (sill === null) { issues.push(err('sill_height_required')); return null; }
  if (sill >= track) { issues.push(err('sill_above_track')); return null; }
  return lt === 'sill' ? track - sill - s.sillClearanceMm : track - sill + s.belowSillMm;
}

function curtain(i: OpeningInput, s: CurtainSettings, q: number): CalcResult {
  const issues: Issue[] = [];
  const fullness = i.fullness ?? s.fullness;
  const panels = i.panels ?? 2;
  const fabricWidth = i.fabricWidthMm ?? s.fabricWidthMm;
  const repeat = i.patternRepeatMm ?? 0;
  const method = i.method ?? 'drop';
  if (!(typeof fullness === 'number' && fullness >= 1 && fullness <= 3.5)) issues.push(err('invalid_fullness', { min: 1, max: 3.5 }));
  if (!isLen(fabricWidth, 900, 6000)) issues.push(err('invalid_fabric_width'));
  if (!(Number.isInteger(repeat) && repeat >= 0 && repeat <= 3000)) issues.push(err('invalid_repeat'));
  if (issues.length) return { ok: false, issues };

  const trackWidth = i.mount === 'recess' ? i.widthMm - s.recessClearanceMm : i.widthMm + 2 * s.sideExtensionMm;
  const drop = finishedDrop(i, s, issues);
  if (drop === null) return { ok: false, issues };
  if (drop <= 0 || trackWidth <= 0) return { ok: false, issues: [...issues, err('non_positive_result')] };
  if ((i.lengthType ?? 'floor') === 'floor' && i.mount !== 'recess' && i.trackHeightMm! < i.heightMm) {
    issues.push(warn('track_too_low', { trackHeightMm: i.trackHeightMm!, heightMm: i.heightMm }));
  }

  const pleated = Math.ceil(trackWidth * fullness - 1e-9);
  const overlap = panels === 2 ? s.overlapMm : 0;
  const panelFlat = Math.ceil((pleated + overlap) / panels) + 2 * s.sideHemMm;
  const flat = panelFlat * panels;
  const rawCut = drop + s.headerMm + s.hemMm;

  let widthsPerPanel: number | null = null, totalWidths: number | null = null, cut = rawCut, fabric: number;
  if (method === 'railroad') {
    if (rawCut > fabricWidth) return { ok: false, issues: [...issues, err('railroad_too_tall', { cutLengthMm: rawCut, fabricWidthMm: fabricWidth })] };
    fabric = flat;
  } else {
    const usable = fabricWidth - 2 * s.seamMm;
    widthsPerPanel = Math.ceil(panelFlat / usable);
    totalWidths = widthsPerPanel * panels;
    cut = repeat > 0 ? ceilTo(rawCut, repeat) : rawCut;
    fabric = totalWidths * cut + (repeat > 0 ? repeat : 0);
  }

  const purchasedArea = fabric * fabricWidth; // both methods buy fabric-width × length
  const usedArea = flat * rawCut;
  const wasteArea = Math.max(0, purchasedArea - usedArea);

  let lining = 0;
  if ((i.lining ?? 'none') !== 'none') {
    const liningUsable = s.liningWidthMm - 2 * s.seamMm;
    const liningCut = drop + s.headerMm + s.liningHemMm;
    lining = Math.ceil(panelFlat / liningUsable) * panels * liningCut;
  }
  const hooks = panels * (Math.ceil((trackWidth + overlap) / panels / s.hookSpacingMm) + 1);

  if (fullness < 1.5) issues.push(warn('low_fullness', { fullness }));
  if (fullness > 3) issues.push(warn('high_fullness', { fullness }));
  if (panelFlat > 8000) issues.push(warn('very_wide_panel', { panelFlatWidthMm: panelFlat }));
  if (drop > 4500 && trackWidth > 4000) issues.push(warn('heavy_curtain'));

  const order = (len: number) => ceilTo(Math.ceil(len * q * (1 + s.wastePct / 100) - 1e-9), s.orderStepMm);
  return {
    ok: true, issues,
    result: {
      product: 'curtain',
      trackWidthMm: trackWidth, trackOrderMm: ceilTo(trackWidth, s.trackStepMm), finishedDropMm: drop,
      pleatedWidthMm: pleated, panelFlatWidthMm: panelFlat, flatWidthMm: flat,
      method, widthsPerPanel, totalWidths, cutLengthMm: cut,
      fabricPerOpeningMm: fabric, fabricTotalMm: fabric * q, fabricOrderMm: order(fabric),
      liningPerOpeningMm: lining, liningTotalMm: lining * q, liningOrderMm: lining ? order(lining) : 0,
      hooksPerOpening: hooks, quantity: q, fullness, panels,
      wasteAreaMm2: wasteArea, wastePct: purchasedArea ? Math.round((wasteArea / purchasedArea) * 1000) / 10 : 0,
    },
  };
}

function blind(i: OpeningInput, s: CurtainSettings, q: number): CalcResult {
  const issues: Issue[] = [];
  const fabricWidth = i.fabricWidthMm ?? s.blindFabricWidthMm;
  const recess = i.mount === 'recess';
  const width = recess ? i.widthMm - s.recessClearanceMm : i.widthMm + 2 * s.blindSideOverlapMm;
  const drop = recess ? i.heightMm : i.heightMm + s.blindTopMm + s.blindBottomMm;
  if (width > fabricWidth) return { ok: false, issues: [err('blind_too_wide', { blindWidthMm: width, fabricWidthMm: fabricWidth })] };
  if (width * drop > 6_000_000) issues.push(warn('large_blind', { areaM2: Math.round(width * drop / 1e5) / 10 }));
  const fabric = drop + s.blindRollAllowanceMm;
  return {
    ok: true, issues,
    result: {
      product: 'roller_blind', blindWidthMm: width, blindDropMm: drop, areaMm2: width * drop,
      fabricPerOpeningMm: fabric, fabricTotalMm: fabric * q,
      fabricOrderMm: ceilTo(Math.ceil(fabric * q * (1 + s.wastePct / 100) - 1e-9), s.orderStepMm), quantity: q,
    },
  };
}
