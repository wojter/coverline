import type { JSX } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CHART, ROW_GROUPS, cervixY, chartDays, chartZoom, chartHeight, columnCenter, curveSegments, mucusRowMatch, noteCharLimit, printColumnWidth, rowGroup, rowLayout, rowTint, tempBands, tempTicks, tempY, temperatureScale, truncateNote, valueAtY, type Reading, type RowGroup, type RowKey, type TempScale } from './layout';
import { isFertileDay, type Cycle } from '../../domain/cycles';
import { tempKey } from '../../domain/marks';
import { SOURCE_IDS, type DayRow, type Marker, type SourceId, type SourceRow, type TempRow } from '../../domain/types';
import { formatTemp, t } from '../../i18n';

export interface GridTap {
  date: string;
  row: RowKey;
  value: number | null;
  note: boolean;
}

export interface ChartData {
  days: Record<string, DayRow | undefined>;
  temps: Record<string, TempRow | undefined>;
  sources: Record<SourceId, SourceRow>;
}

interface ChartProps {
  cycle: Cycle;
  data: ChartData;
  today: string;
  visible: Record<SourceId, boolean>;
  mode: 'screen' | 'print';
  showNotes: boolean;
  onGridTap?: (tap: GridTap) => void;
}

interface Model {
  columns: string[];
  scale: TempScale;
  rows: ReturnType<typeof rowLayout>;
  height: number;
  width: number;
  column: number;
  readings: Record<SourceId, (Reading | undefined)[]>;
}

function inCycleRange(cycle: Cycle, date: string): boolean {
  return date >= cycle.start && (cycle.end === null || date <= cycle.end);
}

function buildModel(props: ChartProps): Model {
  const { cycle, data, today } = props;
  const columns = chartDays(cycle.start, cycle.end, today);
  const all: number[] = [];
  const readings = { '1': [], '2': [] } as Record<SourceId, (Reading | undefined)[]>;
  for (const source of SOURCE_IDS) {
    readings[source] = columns.map((date) => {
      if (!inCycleRange(cycle, date)) return undefined;
      const row = data.temps[tempKey(date, source)];
      if (row) all.push(row.value);
      return row ? { value: row.value, excluded: row.excluded } : undefined;
    });
  }
  const scale = temperatureScale(all);
  const height = chartHeight(scale);
  const column = props.mode === 'print' ? printColumnWidth(height, columns.length) : CHART.columnWidth;
  return {
    columns,
    scale,
    rows: rowLayout(scale),
    height,
    width: columns.length * column,
    column,
    readings,
  };
}

export function labelFor(row: RowKey): string {
  const keys: Record<RowKey, string> = {
    date: 'chart.date',
    temp: 'chart.temperature',
    cycleDay: 'chart.cycleDay',
    bleeding: 'chart.bleeding',
    peak: 'chart.mucusPeak',
    wet: 'codes.sensation.wet',
    stretchy: 'codes.mucus_feature.stretchy',
    clear: 'codes.mucus_feature.clear',
    moist: 'codes.sensation.moist',
    sticky: 'codes.mucus_feature.sticky',
    cloudy: 'codes.mucus_feature.cloudy',
    dry: 'codes.sensation.dry',
    atypical: 'chart.atypical',
    cervixPeak: 'chart.cervixPeak',
    cervixPosition: 'chart.cervixPositionOpening',
    cervixFirmness: 'chart.cervixFirmness',
    ovulationPain: 'codes.symptom.ovulation_pain',
    breastTension: 'codes.symptom.breast_tension',
    fertile: 'chart.fertileDays',
    intercourse: 'chart.intercourse',
    disturbances: 'chart.disturbances',
  };
  return t(keys[row]);
}

export function Chart(props: ChartProps) {
  const model = buildModel(props);
  const grid = <GridLayer model={model} props={props} />;
  if (props.mode === 'print') {
    return (
      <svg viewBox={`0 0 ${CHART.labelWidth + model.width} ${model.height}`} width="100%" class="block max-h-[184mm]" role="img" aria-label={t('chart.title')}>
        <LabelsLayer model={model} />
        <g transform={`translate(${CHART.labelWidth} 0)`}>{grid}</g>
      </svg>
    );
  }
  return <ScreenChart model={model} props={props} grid={grid} />;
}

interface LabelBox {
  width: number;
  group: number;
  rowFont: number;
  tickFont: number;
}

const FULL_LABELS: LabelBox = { width: CHART.labelWidth, group: CHART.groupHeaderWidth, rowFont: 9.5, tickFont: 8.5 };
const COMPACT_LABELS: LabelBox = { width: CHART.compactLabelWidth, group: CHART.compactGroupHeaderWidth, rowFont: 8.5, tickFont: 8 };

// Narrow screens get the compact label column. Wide screens scale the whole chart up to the
// available width and window height (at most CHART.maxZoom), so the cycle fits without scrolling.
function ScreenChart({ model, props, grid }: { model: Model; props: ChartProps; grid: JSX.Element }) {
  const ref = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setAvailable({ width: element.clientWidth, height: window.innerHeight - CHART.screenMargin });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  const box = available.width > 0 && available.width < CHART.compactBelow ? COMPACT_LABELS : FULL_LABELS;
  const zoom = chartZoom(available, { width: box.width + model.width, height: model.height });
  return (
    <div class="flex justify-center" ref={ref}>
      <svg viewBox={`0 0 ${box.width} ${model.height}`} width={box.width * zoom} height={model.height * zoom} class="shrink-0" aria-hidden="true">
        <LabelsLayer model={model} box={box} />
      </svg>
      <div class="min-w-0 overflow-x-auto" data-chart-scroll data-column-width={model.column * zoom}>
        <svg viewBox={`0 0 ${model.width} ${model.height}`} width={model.width * zoom} height={model.height * zoom} class="block" role="img" aria-label={t('chart.title')} onClick={(event) => handleTap(event, model, props)}>
          {grid}
        </svg>
      </div>
    </div>
  );
}

function LabelsLayer({ model, box = FULL_LABELS }: { model: Model; box?: LabelBox }) {
  const tempTop = rowTop(model, 'temp');
  const tempH = model.rows.find((row) => row.key === 'temp')?.height ?? 0;
  const scaleLeft = box.group;
  const scaleWidth = box.width - scaleLeft;
  const groups = (Object.keys(ROW_GROUPS) as RowGroup[]).map((group) => {
    const rows = model.rows.filter((row) => rowGroup(row.key) === group);
    return { group, top: rows[0].y, height: rows.reduce((sum, row) => sum + row.height, 0) };
  });
  return (
    <g class="fill-base-content text-[10px]">
      <rect x="0" y={tempTop} width={scaleLeft} height={tempH} class="fill-base-content" fill-opacity={CHART.lightTint} />
      {tempBands(model.scale).map((band) => (
        <rect key={`band-${band.y}`} x={scaleLeft} y={tempTop + band.y} width={scaleWidth} height={band.height} class="fill-base-content" fill-opacity={CHART.lightTint} />
      ))}
      {groups.map(({ group, top, height }) => (
        <rect key={`group-${group}`} x="0" y={top} width={box.group} height={height} class="fill-base-content" fill-opacity={CHART.lightTint} />
      ))}
      <RowTints model={model} width={box.width} mucusOffset={box.group} />
      {tempTicks(model.scale)
        .filter((tick) => tick.top > 0)
        .map((tick) => (
          <line key={`ltick-${tick.value}`} x1={scaleLeft} x2={box.width} y1={tempTop + tick.top} y2={tempTop + tick.top} stroke="var(--color-base-content)" stroke-opacity="0.35" stroke-width="0.75" />
        ))}
      <line x1={scaleLeft} x2={scaleLeft} y1={tempTop} y2={tempTop + tempH} stroke="var(--color-base-content)" stroke-opacity="0.45" stroke-width="0.75" />
      {groups.map(({ group, top, height }) => (
        <line key={`group-line-${group}`} x1={box.group} x2={box.group} y1={top} y2={top + height} stroke="var(--color-base-content)" stroke-opacity="0.45" stroke-width="0.75" />
      ))}
      <RowLines model={model} width={box.width} mucusOffset={box.group} />
      <line x1="0.5" x2="0.5" y1="0" y2={model.height} stroke="var(--color-base-content)" stroke-opacity="0.5" stroke-width="1" />
      <line x1={box.width - 0.5} x2={box.width - 0.5} y1="0" y2={model.height} stroke="var(--color-base-content)" stroke-opacity="0.5" stroke-width="1" />
      <text transform={`translate(${scaleLeft / 2} ${tempTop + tempH / 2}) rotate(-90)`} text-anchor="middle" dominant-baseline="middle" class="text-[10px] font-bold tracking-wider uppercase">
        {labelFor('temp')}
      </text>
      {groups.map(({ group, top, height }) => (
        <text key={`group-label-${group}`} transform={`translate(${box.group / 2} ${top + height / 2}) rotate(-90)`} text-anchor="middle" dominant-baseline="middle" class="text-[10px] font-bold tracking-wider uppercase">
          {t(`chart.track.${group}`)}
        </text>
      ))}
      {model.rows
        .filter((row) => row.key !== 'temp')
        .map((row) => {
          const y = row.y + row.height / 2;
          const bold = row.key === 'cycleDay' || row.key === 'peak' || row.key === 'cervixPeak' || row.key === 'fertile';
          const x = rowGroup(row.key) ? box.group + 5 : 6;
          return (
            <text key={row.key} x={x} y={y} dominant-baseline="middle" font-size={box.rowFont} class={bold ? 'font-bold' : 'font-medium'}>
              {labelFor(row.key)}
            </text>
          );
        })}
      {tempTicks(model.scale)
        .filter((tick) => tick.labelled)
        .map((tick) => (
          <text key={tick.value} x={scaleLeft + scaleWidth / 2} y={tempTop + tick.center} text-anchor="middle" dominant-baseline="middle" font-size={box.tickFont} class="font-medium opacity-90 tabular-nums">
            {formatTemp(tick.value)}
          </text>
        ))}
    </g>
  );
}

function RowTints({ model, width, mucusOffset = 0 }: { model: Model; width: number; mucusOffset?: number }) {
  return (
    <g>
      {model.rows.map((row) => {
        const tint = rowTint(row.key);
        if (!tint) return null;
        const x = rowGroup(row.key) ? mucusOffset : 0;
        return <rect key={`tint-${row.key}`} x={x} y={row.y} width={width - x} height={row.height} class="fill-base-content" fill-opacity={tint.opacity} />;
      })}
    </g>
  );
}

const FRAMED_ROWS: ReadonlySet<RowKey> = new Set(['cycleDay', 'fertile']);

function RowLines({ model, width, mucusOffset = 0 }: { model: Model; width: number; mucusOffset?: number }) {
  return (
    <g>
      {model.rows.map((row, i) => {
        const prev = model.rows[i - 1];
        const strong = FRAMED_ROWS.has(row.key) || (prev !== undefined && FRAMED_ROWS.has(prev.key));
        const group = rowGroup(row.key);
        const inset = group !== null && prev !== undefined && rowGroup(prev.key) === group;
        const x1 = inset ? mucusOffset : 0;
        return (
          <line
            key={`sep-${row.key}`}
            x1={x1}
            x2={width}
            y1={row.y || 0.5}
            y2={row.y || 0.5}
            stroke="var(--color-base-content)"
            stroke-opacity={strong ? 0.85 : 0.42}
            stroke-width={strong ? 1.5 : 0.75}
          />
        );
      })}
      <line x1="0" x2={width} y1={model.height - 0.5} y2={model.height - 0.5} stroke="var(--color-base-content)" stroke-opacity="0.5" stroke-width="1" />
    </g>
  );
}

function rowTop(model: Model, key: RowKey): number {
  return model.rows.find((row) => row.key === key)?.y ?? 0;
}

function rowAt(model: Model, y: number): RowKey | null {
  return model.rows.find((row) => y >= row.y && y < row.y + row.height)?.key ?? null;
}

function handleTap(event: MouseEvent, model: Model, props: ChartProps) {
  if (!props.onGridTap) return;
  const svg = event.currentTarget as SVGSVGElement;
  const box = svg.getBoundingClientRect();
  const zoom = box.width / model.width;
  const x = (event.clientX - box.left) / zoom;
  const y = (event.clientY - box.top) / zoom;
  const index = Math.floor(x / model.column);
  const date = model.columns[index];
  if (!date) return;
  const row = rowAt(model, y) ?? 'date';
  const note = props.showNotes && Boolean(props.data.days[date]?.chart_note) && row === 'temp' && y - rowTop(model, 'temp') < noteExtent(props.data.days[date]?.chart_note ?? '');
  const value = row === 'temp' ? valueAtY(model.scale, y - rowTop(model, 'temp')) : null;
  props.onGridTap({ date, row, value, note });
}

function noteExtent(note: string): number {
  return Math.min(note.length * CHART.noteFontSize * 0.6 + 8, 300);
}

function GridLayer({ model, props }: { model: Model; props: ChartProps }) {
  const { cycle, data, today, visible, mode, showNotes } = props;
  const tempTop = rowTop(model, 'temp');
  const tempHeight = model.rows.find((row) => row.key === 'temp')?.height ?? 0;
  const W = model.column;
  const H = model.height;
  return (
    <g>
      <defs>
        <pattern id={`fertile-hatch-${mode}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="5" stroke="var(--color-base-content)" stroke-opacity="0.45" stroke-width="1.2" />
        </pattern>
      </defs>
      {tempBands(model.scale).map((band) => (
        <rect key={`band-${band.y}`} x="0" y={tempTop + band.y} width={model.width} height={band.height} class="fill-base-content" fill-opacity={CHART.lightTint} />
      ))}
      <RowTints model={model} width={model.width} />
      {model.columns.map((date, index) => {
        const x = index * W;
        const fertileY = rowTop(model, 'fertile');
        return (
          <g key={`col-${date}`}>
            {isFertileDay(cycle, date) && <rect x={x} y={fertileY} width={W} height={CHART.symbolRow} fill={`url(#fertile-hatch-${mode})`} />}
            {date === today && <rect class="print:hidden" x={x + 1} y="1" width={W - 2} height={H - 2} fill="none" stroke="var(--color-primary)" stroke-width="1.5" />}
          </g>
        );
      })}
      {tempTicks(model.scale)
        .filter((tick) => tick.top > 0)
        .map((tick) => (
          <line key={`tick-${tick.value}`} x1="0" x2={model.width} y1={tempTop + tick.top} y2={tempTop + tick.top} stroke="var(--color-base-content)" stroke-opacity="0.32" stroke-width="0.75" />
        ))}
      {model.columns.map((date, index) =>
        index > 0 ? <line key={`day-${date}`} x1={index * W} x2={index * W} y1="0" y2={H} stroke="var(--color-base-content)" stroke-opacity="0.4" stroke-width="0.75" /> : null,
      )}
      <line x1={model.width - 0.5} x2={model.width - 0.5} y1="0" y2={H} stroke="var(--color-base-content)" stroke-opacity="0.5" stroke-width="1" />
      <RowLines model={model} width={model.width} />
      {SOURCE_IDS.filter((s) => visible[s]).map((source) => {
        const coverline = cycle.row[source === '1' ? 'coverline_1' : 'coverline_2'];
        if (coverline === null) return null;
        const y = tempTop + tempY(model.scale, coverline);
        return <line key={`cover-${source}`} x1="0" x2={model.width} y1={y} y2={y} stroke={data.sources[source].color} stroke-width="1.5" stroke-dasharray={source === '1' ? '6 4' : '2 3'} />;
      })}
      {model.columns.map((date, index) => {
        if (!inCycleRange(cycle, date)) return null;
        const note = data.days[date]?.chart_note;
        if (!note || !showNotes) return null;
        const limit = noteCharLimit(tempHeight);
        return (
          <text key={`note-${date}`} transform={`translate(${columnCenter(index, model.column) + 3} ${tempTop + 4}) rotate(-90)`} text-anchor="end" dominant-baseline="middle" font-size={CHART.noteFontSize} font-weight="600" class="fill-base-content opacity-75">
            {truncateNote(note, limit)}
          </text>
        );
      })}
      {SOURCE_IDS.filter((s) => visible[s]).map((source) =>
        curveSegments(model.readings[source], (value) => tempTop + tempY(model.scale, value), model.column).map((segment, i) => (
          <polyline key={`curve-${source}-${i}`} points={segment.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={data.sources[source].color} stroke-width="1.5" stroke-dasharray={mode === 'print' && source === '2' ? '5 3' : undefined} />
        )),
      )}
      {SOURCE_IDS.filter((s) => visible[s]).map((source) =>
        model.columns.map((date, index) => {
          const reading = model.readings[source][index];
          if (!reading) return null;
          const cx = columnCenter(index, model.column);
          const cy = tempTop + tempY(model.scale, reading.value);
          const row = data.sources[source];
          const mark = data.temps[tempKey(date, source)]?.mark ?? null;
          const disturbed = (data.days[date]?.disturbances ?? []).length > 0;
          return (
            <g key={`point-${source}-${date}`}>
              {disturbed && <circle cx={cx} cy={cy} r="4.5" fill="none" stroke="var(--color-base-content)" stroke-width="1" stroke-dasharray="2 2" />}
              <Shape marker={row.marker} x={cx} y={cy} size={2.5} fill={reading.excluded ? 'var(--color-base-100)' : row.color} stroke={row.color} />
              {mark && (
                <text x={cx} y={cy - 5} text-anchor="middle" font-size="9" font-weight="700" fill={row.color}>
                  {mark}
                </text>
              )}
            </g>
          );
        }),
      )}
      {model.columns.map((date, index) => (
        <RowSymbols key={`sym-${date}`} date={date} index={index} model={model} data={data} cycle={cycle} />
      ))}
    </g>
  );
}

function intercourseSymbol(day: DayRow | undefined): string | null {
  const hasMorning = day?.intercourse?.includes('morning') ?? false;
  const hasEvening = day?.intercourse?.includes('evening') ?? false;
  if (hasMorning && hasEvening) return 'X/X';
  if (hasMorning) return 'X/';
  if (hasEvening) return '/X';
  return null;
}

function RowSymbols({ date, index, model, data, cycle }: { date: string; index: number; model: Model; data: ChartData; cycle: Cycle }) {
  const inCycle = inCycleRange(cycle, date);
  const day = inCycle ? data.days[date] : undefined;
  const cx = columnCenter(index, model.column);
  const y = (key: RowKey) => rowTop(model, key) + CHART.symbolRow / 2;
  const cycleDay = index + 1;
  const intercourse = intercourseSymbol(day);
  // Two-character labels shrink on the narrow print columns of a long cycle.
  const fit = (size: number) => Math.min(size, model.column * 0.6);
  return (
    <g>
      <text x={cx} y={y('cycleDay')} text-anchor="middle" dominant-baseline="middle" font-size={fit(10)} class="fill-base-content tabular-nums">
        {cycleDay}
      </text>
      {inCycle && (
        <text x={cx} y={y('date')} text-anchor="middle" dominant-baseline="middle" font-size={fit(9)} class="fill-base-content tabular-nums">
          {date.slice(8)}
        </text>
      )}
      {day?.bleeding && (
        <text x={cx} y={y('bleeding')} text-anchor="middle" dominant-baseline="middle" font-size={fit(10)} font-weight="700" class="fill-base-content">
          {t(`codes.bleedingSymbol.${day.bleeding}`)}
        </text>
      )}
      {day?.mark_mucus && (
        <text x={cx} y={y('peak')} text-anchor="middle" dominant-baseline="middle" font-size="10" font-weight="700" class="fill-base-content">
          {day.mark_mucus}
        </text>
      )}
      {ROW_GROUPS.mucus.map((key) =>
        day && mucusRowMatch(key, day) ? <circle key={key} cx={cx} cy={y(key)} r="3" class="fill-base-content" /> : null,
      )}
      {day?.mucus_atypical === true && <path d={`M ${cx} ${y('atypical') - 4} L ${cx + 4} ${y('atypical')} L ${cx} ${y('atypical') + 4} L ${cx - 4} ${y('atypical')} Z`} class="fill-base-content" />}
      {day?.mark_cervix && (
        <text x={cx} y={y('cervixPeak')} text-anchor="middle" dominant-baseline="middle" font-size="10" font-weight="700" class="fill-base-content">
          {day.mark_cervix}
        </text>
      )}
      {day && <CervixSymbol day={day} cx={cx} top={rowTop(model, 'cervixPosition')} />}
      {day?.cervix_firmness && (
        <text x={cx} y={y('cervixFirmness')} text-anchor="middle" dominant-baseline="middle" font-size="10" font-weight="700" class="fill-base-content">
          {t(`codes.cervixFirmnessSymbol.${day.cervix_firmness}`)}
        </text>
      )}
      {day?.symptoms?.includes('ovulation_pain') && <circle cx={cx} cy={y('ovulationPain')} r="3" class="fill-base-content" />}
      {day?.symptoms?.includes('breast_tension') && <path d={`M ${cx} ${y('breastTension') - 3.5} L ${cx + 3.5} ${y('breastTension') + 3} L ${cx - 3.5} ${y('breastTension') + 3} Z`} class="fill-base-content" />}
      {intercourse && (
        <text x={cx} y={y('intercourse')} text-anchor="middle" dominant-baseline="middle" font-size={Math.min(9.5, model.column * 0.55)} font-weight="700" class="fill-base-content">
          {intercourse}
        </text>
      )}
      {(day?.disturbances ?? []).length > 0 && <circle cx={cx} cy={y('disturbances')} r="3.5" fill="none" class="stroke-base-content" stroke-width="1.5" />}
    </g>
  );
}

// Position sets the height, opening the fill: filled when closed, hollow when open (ui-guide F3).
// A dashed outline means no recorded position; a small dot means no recorded opening.
function CervixSymbol({ day, cx, top }: { day: DayRow; cx: number; top: number }) {
  const { cervix_position: position, cervix_opening: opening } = day;
  if (!position && !opening) return null;
  const cy = top + cervixY(position);
  if (!opening) return <circle cx={cx} cy={cy} r="1.8" class="fill-base-content" />;
  return (
    <circle
      cx={cx}
      cy={cy}
      r="4"
      class={opening === 'closed' ? 'fill-base-content stroke-base-content' : 'fill-base-100 stroke-base-content'}
      stroke-width="1.3"
      stroke-dasharray={position ? undefined : '2 1.5'}
    />
  );
}

function Shape({ marker, x, y, size, fill, stroke }: { marker: Marker; x: number; y: number; size: number; fill: string; stroke: string }) {
  const common = { fill, stroke, 'stroke-width': 1 };
  if (marker === 'square') return <rect x={x - size * 0.8} y={y - size * 0.8} width={size * 1.6} height={size * 1.6} {...common} />;
  if (marker === 'triangle') return <path d={`M ${x} ${y - size - 1} L ${x + size + 1} ${y + size} L ${x - size - 1} ${y + size} Z`} {...common} />;
  if (marker === 'diamond') return <path d={`M ${x} ${y - size - 1} L ${x + size + 1} ${y} L ${x} ${y + size + 1} L ${x - size - 1} ${y} Z`} {...common} />;
  return <circle cx={x} cy={y} r={size} {...common} />;
}
