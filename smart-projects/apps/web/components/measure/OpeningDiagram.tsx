'use client';
import { formatLength, Unit } from '@smart-projects/measure';

export interface DiagramProps {
  product: 'curtain' | 'roller_blind';
  widthMm: number; heightMm: number; mount: 'ceiling' | 'wall' | 'recess';
  lengthType?: 'floor' | 'sill' | 'below_sill' | null;
  trackHeightMm?: number | null; sillHeightMm?: number | null;
  trackWidthMm?: number | null; dropMm?: number | null; panels?: 1 | 2;
  unit: Unit; unitLabel: string; compact?: boolean;
  labels: { width: string; height: string; track: string; drop: string; floor: string };
}

/**
 * Front elevation of one opening, drawn to scale in millimetres: wall, opening, track, curtain, floor and
 * dimension lines. Physical drawings are not mirrored in Arabic; only the text is localised.
 */
export function OpeningDiagram(p: DiagramProps) {
  const W = p.widthMm, H = p.heightMm;
  const trackW = p.trackWidthMm ?? (p.mount === 'recess' ? W - 10 : W + 300);
  // Vertical placement (y up from the floor). Missing heights get a plausible position for drawing only.
  const sill = p.sillHeightMm ?? (p.lengthType === 'floor' || p.product === 'roller_blind' ? 900 : 900);
  const openingTop = sill + H;
  const trackY = p.trackHeightMm ?? (p.mount === 'recess' ? openingTop - 20 : p.mount === 'ceiling' ? openingTop + 400 : openingTop + 150);
  const drop = p.dropMm ?? (trackY - (p.lengthType === 'floor' ? 10 : sill));
  const curtainBottom = trackY - drop;
  const ceiling = Math.max(trackY, openingTop) + (p.mount === 'ceiling' ? 0 : 300);

  // Text size follows the drawing's WIDTH (the SVG scales to its container width), so labels read the same
  // size on every opening. Vertical dimension labels run along their lines (rotated), needing only ~2 em.
  const base = Math.max(trackW, W);
  const fs = (base * 1.5) / (p.compact ? 14 : 17);
  const margin = fs * 2.6;
  const minX = -base / 2 - margin, maxX = base / 2 + margin;
  const minY = -fs * 1.8, maxY = Math.max(ceiling, trackY + fs * 2.4) + fs * 0.4;
  const X = (x: number) => x - minX, Y = (y: number) => maxY - y;
  const vw = maxX - minX, vh = maxY - minY;
  const fmt = (mm: number) => `${formatLength(mm, p.unit)} ${p.unitLabel}`;

  const dimH = (x1: number, x2: number, y: number, label: string, cls = '') => (
    <g className={`dim ${cls}`}>
      <line x1={X(x1)} y1={Y(y)} x2={X(x2)} y2={Y(y)} markerStart="url(#d-arrow)" markerEnd="url(#d-arrow)" />
      <line x1={X(x1)} y1={Y(y) - fs * 0.4} x2={X(x1)} y2={Y(y) + fs * 0.4} /><line x1={X(x2)} y1={Y(y) - fs * 0.4} x2={X(x2)} y2={Y(y) + fs * 0.4} />
      <text x={X((x1 + x2) / 2)} y={Y(y) - fs * 0.35} fontSize={fs} textAnchor="middle">{label}</text>
    </g>
  );
  const dimV = (y1: number, y2: number, x: number, label: string, side: 1 | -1, cls = '') => (
    <g className={`dim ${cls}`}>
      <line x1={X(x)} y1={Y(y1)} x2={X(x)} y2={Y(y2)} markerStart="url(#d-arrow)" markerEnd="url(#d-arrow)" />
      <text x={X(x) + side * fs * 0.55} y={Y((y1 + y2) / 2)} fontSize={fs} textAnchor="middle" dominantBaseline="middle"
        transform={`rotate(-90 ${X(x) + side * fs * 0.55} ${Y((y1 + y2) / 2)})`}>{label}</text>
    </g>
  );

  const panels = p.product === 'roller_blind' ? 1 : p.panels ?? 2;
  const panelW = trackW / panels;
  const pleats = Math.max(4, Math.round(panelW / 180));

  return (
    <svg viewBox={`0 0 ${vw} ${vh}`} className="opening-diagram" role="img" direction="ltr"
      aria-label={`${p.labels.width} ${fmt(W)}, ${p.labels.height} ${fmt(H)}${p.dropMm ? `, ${p.labels.drop} ${fmt(p.dropMm)}` : ''}`}>
      <defs>
        <marker id="d-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 2 L10 5 L0 8 z" fill="currentColor" />
        </marker>
        <pattern id="d-hatch" width={fs} height={fs} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2={fs} className="hatch" />
        </pattern>
      </defs>
      {/* wall and floor */}
      <rect x={0} y={Y(ceiling)} width={vw} height={ceiling} className="wall" />
      <rect x={0} y={Y(0)} width={vw} height={-minY} fill="url(#d-hatch)" className="floor" />
      <line x1={0} y1={Y(0)} x2={vw} y2={Y(0)} className="floor-line" />
      {/* opening */}
      <rect x={X(-W / 2)} y={Y(openingTop)} width={W} height={H} className="opening" />
      <line x1={X(0)} y1={Y(openingTop)} x2={X(0)} y2={Y(sill)} className="mullion" />
      {/* curtain or blind */}
      {Array.from({ length: panels }, (_, i) => {
        const x0 = -trackW / 2 + i * panelW;
        return (
          <g key={i} className={p.product === 'roller_blind' ? 'blind' : 'curtain'}>
            <rect x={X(x0)} y={Y(trackY)} width={panelW} height={Math.max(0, drop)} />
            {p.product === 'curtain' && Array.from({ length: pleats - 1 }, (_, k) => (
              <line key={k} x1={X(x0 + ((k + 1) * panelW) / pleats)} y1={Y(trackY)} x2={X(x0 + ((k + 1) * panelW) / pleats)} y2={Y(curtainBottom)} className="pleat" />
            ))}
          </g>
        );
      })}
      {/* track */}
      <line x1={X(-trackW / 2)} y1={Y(trackY)} x2={X(trackW / 2)} y2={Y(trackY)} className="track" />
      {/* dimensions */}
      {dimH(-W / 2, W / 2, sill > fs * 2.2 ? sill - fs * 1.1 : openingTop + fs * 1.2, `${p.labels.width} ${fmt(W)}`)}
      {p.trackWidthMm != null && dimH(-trackW / 2, trackW / 2, trackY + fs * 1.4, `${p.labels.track} ${fmt(trackW)}`, 'dim-gold')}
      {dimV(sill, openingTop, -Math.max(trackW, W) / 2 - fs * 0.8, `${p.labels.height} ${fmt(H)}`, -1)}
      {p.dropMm != null && dimV(curtainBottom, trackY, Math.max(trackW, W) / 2 + fs * 0.8, `${p.labels.drop} ${fmt(p.dropMm)}`, 1, 'dim-gold')}
      <text x={fs * 0.4} y={Y(0) + fs * 1.2} fontSize={fs * 0.8} className="floor-label">{p.labels.floor}</text>
    </svg>
  );
}
