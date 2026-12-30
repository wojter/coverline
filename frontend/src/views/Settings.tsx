import { useState } from 'preact/hooks';
import { Check } from 'lucide-preact';
import { Heading } from '../components/Heading';
import { Card } from '../components/Card';
import { SourceMarker, sourceName } from '../components/SourceMarker';
import { PillChoice } from '../components/Chips';
import { FieldGroup } from '../components/FieldGroup';
import { ToggleRow } from '../components/ToggleRow';
import { SOURCE_SWATCHES } from '../components/tokens';
import { changeLanguage, changeTheme, disconnect, exportJson, retryFailed, discardFailed, save, syncNow } from '../data/store';
import { cycles, data, device, failed, lastSaved, meta, outbox, syncState, theme } from '../data/state';
import { buildCsv } from '../domain/csv';
import { defaultRange } from '../domain/tempInput';
import { INTENTION, MARKER, SITE, SOURCE_IDS, type Intention, type Site, type SourceId } from '../domain/types';
import { formatTemp, lang, t, type Lang } from '../i18n';
import { parseTempInput } from '../domain/tempInput';

import type { Theme } from '../data/db';
import { today } from '../domain/dates';

export default function Settings() {
  return (
    <div class="flex flex-col gap-4">
      <Heading title={t('settings.title')} />
      <SourcesCard />
      <div class="flex flex-col gap-4 lg:block lg:columns-2 lg:gap-4 lg:[&>*]:mb-4 lg:[&>*]:break-inside-avoid">
        <LanguageCard />
        <ThemeCard />
        <CycleCard />
        <ChartCard />
        <DataCard />
        <ConnectionCard />
      </div>
    </div>
  );
}

function SourcesCard() {
  return (
    <Card title={t('settings.sources.title')}>
      <div class="grid items-start gap-3 md:grid-cols-2">
        {SOURCE_IDS.map((id) => (
          <SourceEditor key={id} id={id} />
        ))}
      </div>
    </Card>
  );
}

function SourceEditor({ id }: { id: SourceId }) {
  const row = data.value.sources[id];
  const [name, setName] = useState(row.name);
  const [rangeMin, setRangeMin] = useState(formatTemp(row.range_min));
  const [rangeMax, setRangeMax] = useState(formatTemp(row.range_max));
  const [rangeError, setRangeError] = useState<string | null>(null);
  const put = (set: Record<string, unknown>) => void save([{ entity: 'source', key: id, set }]);

  function applyRange() {
    const min = parseTempInput(rangeMin);
    const max = parseTempInput(rangeMax);
    if (typeof min !== 'number' || typeof max !== 'number' || min >= max) {
      return setRangeError(t('settings.sources.rangeInvalid'));
    }
    setRangeError(null);
    put({ range_min: min, range_max: max });
  }

  return (
    <details class="collapse collapse-arrow rounded-box bg-base-200">
      <summary class="collapse-title flex min-h-11 items-center gap-2">
        <SourceMarker marker={row.marker} color={row.color} />
        <span class="flex min-w-0 flex-col">
          <span class="truncate font-semibold">{sourceName(id)}</span>
          <span class="text-xs font-normal opacity-70">{t(`codes.site.${row.site}`)} · {formatTemp(row.range_min)} – {formatTemp(row.range_max)}</span>
        </span>
      </summary>
      <div class="collapse-content flex flex-col gap-3">
        <label class="flex flex-col gap-1">
          <span class="text-sm font-semibold">{t('settings.sources.name')}</span>
          <input type="text" class="input w-full text-base" placeholder={t('source.defaultName', { n: id })} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} onBlur={(event) => {
            const value = (event.target as HTMLInputElement).value;
            if (value !== row.name) put({ name: value });
          }} />
        </label>
        <FieldGroup title={t('settings.sources.site')}>
          <PillChoice<Site>
            options={SITE}
            value={row.site}
            label={(code) => t(`codes.site.${code}`)}
            onChange={(site) => {
              if (!site || site === row.site) return;
              const range = defaultRange(site);
              put({ site, range_min: range.min, range_max: range.max });
            }}
            ariaLabel={t('settings.sources.site')}
          />
          <p class="text-xs opacity-70">{t('settings.sources.siteHint')}</p>
        </FieldGroup>
        <FieldGroup title={t('settings.sources.colour')}>
          <div class="grid grid-cols-6 gap-2" role="group" aria-label={t('settings.sources.colour')}>
            {SOURCE_SWATCHES.map((color) => (
              <button key={color} type="button" aria-label={color} aria-pressed={row.color === color} class={`flex aspect-square min-h-9 w-full max-w-12 items-center justify-center justify-self-center rounded-full border-2 text-white ${row.color === color ? 'border-base-content' : 'border-base-300'}`} style={{ backgroundColor: color }} onClick={() => put({ color })}>
                {row.color === color && <Check size={20} strokeWidth={3} aria-hidden="true" />}
              </button>
            ))}
          </div>
        </FieldGroup>
        <FieldGroup title={t('settings.sources.marker')}>
          <div class="grid grid-cols-4 gap-2" role="group" aria-label={t('settings.sources.marker')}>
            {MARKER.map((marker) => (
              <button key={marker} type="button" aria-label={t(`codes.marker.${marker}`)} aria-pressed={row.marker === marker} class={`btn min-h-11 rounded-full ${row.marker === marker ? 'btn-primary' : 'border-base-300 bg-base-100 hover:border-primary'}`} onClick={() => put({ marker })}>
                <SourceMarker marker={marker} color="currentColor" size={20} />
              </button>
            ))}
          </div>
        </FieldGroup>
        <FieldGroup title={t('settings.sources.range')}>
          <div class="grid grid-cols-[1fr_1fr_auto] gap-2">
            <input type="text" inputMode="decimal" aria-label={t('settings.sources.min')} class="input w-full text-base tabular-nums" value={rangeMin} onInput={(e) => setRangeMin((e.target as HTMLInputElement).value)} />
            <input type="text" inputMode="decimal" aria-label={t('settings.sources.max')} class="input w-full text-base tabular-nums" value={rangeMax} onInput={(e) => setRangeMax((e.target as HTMLInputElement).value)} />
            <button type="button" class="btn btn-outline min-h-11 rounded-full" onClick={applyRange}>{t('settings.sources.applyRange')}</button>
          </div>
          {rangeError && <p class="text-sm text-error">{rangeError}</p>}
        </FieldGroup>
      </div>
    </details>
  );
}

function LanguageCard() {
  return (
    <Card title={t('language.title')}>
      <PillChoice<Lang>
        options={['en', 'pl'] as const}
        value={lang.value}
        label={(code) => t(`language.${code}`)}
        onChange={(code) => code && void changeLanguage(code)}
        ariaLabel={t('language.title')}
      />
    </Card>
  );
}

function ThemeCard() {
  return (
    <Card title={t('theme.title')}>
      <PillChoice<Theme>
        options={['system', 'light', 'dark'] as const}
        value={theme.value}
        label={(code) => t(`theme.${code}`)}
        onChange={(code) => code && void changeTheme(code)}
        ariaLabel={t('theme.title')}
      />
    </Card>
  );
}

function CycleCard() {
  const [cycleStart, setCycleStart] = useState(String(data.value.settings.cycle_number_start));
  const [statsN, setStatsN] = useState(String(data.value.settings.stats_n));
  const settings = data.value.settings;
  const setting = (key: string, value: unknown) => void save([{ entity: 'setting', key, set: { value } }]);
  return (
    <Card title={t('settings.cycle.title')}>
      <FieldGroup title={t('settings.cycle.intention')}>
        <PillChoice<Intention>
          options={INTENTION}
          value={settings.default_intention}
          label={(code) => t(`codes.intention.${code}`)}
          onChange={(code) => setting('default_intention', code)}
          ariaLabel={t('settings.cycle.intention')}
        />
        <p class="text-xs opacity-70">{t('settings.cycle.intentionHint')}</p>
      </FieldGroup>
      <label class="flex flex-col gap-1">
        <span class="text-sm font-semibold">{t('settings.cycle.startNumber')}</span>
        <div class="flex gap-2">
          <input type="number" min="1" inputMode="numeric" class="input w-full text-base tabular-nums" value={cycleStart} onInput={(e) => setCycleStart((e.target as HTMLInputElement).value)} />
          <button type="button" class="btn btn-outline min-h-11 rounded-full" onClick={() => setting('cycle_number_start', Number(cycleStart))}>{t('components.save.button')}</button>
        </div>
        <p class="text-xs opacity-70">{t('settings.cycle.startNumberHint')}</p>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-sm font-semibold">{t('settings.cycle.statsN')}</span>
        <div class="flex gap-2">
          <input type="number" min="1" inputMode="numeric" class="input w-full text-base tabular-nums" value={statsN} onInput={(e) => setStatsN((e.target as HTMLInputElement).value)} />
          <button type="button" class="btn btn-outline min-h-11 rounded-full" onClick={() => setting('stats_n', Number(statsN))}>{t('components.save.button')}</button>
        </div>
        <p class="text-xs opacity-70">{t('settings.cycle.statsNHint')}</p>
      </label>
    </Card>
  );
}

function ChartCard() {
  return (
    <Card title={t('settings.chart.title')}>
      <ToggleRow
        label={t('settings.chart.showNotes')}
        checked={data.value.settings.show_chart_notes}
        onChange={(value) => void save([{ entity: 'setting', key: 'show_chart_notes', set: { value } }])}
      />
      <p class="text-xs opacity-70">{t('settings.chart.showNotesHint')}</p>
    </Card>
  );
}

function DataCard() {
  const [jsonError, setJsonError] = useState<string | null>(null);
  const stamp = today();
  function csv() {
    const label = (key: string) => t(key);
    const text = buildCsv(data.value, cycles.value, lang.value, label, sourceName);
    downloadBlob(`coverline-${stamp}.csv`, new Blob([text], { type: 'text/csv;charset=utf-8' }));
  }
  async function json() {
    try {
      setJsonError(null);
      const text = await exportJson();
      downloadBlob(`coverline-${stamp}.json`, new Blob([text], { type: 'application/json' }));
    } catch {
      setJsonError(t('settings.data.jsonError'));
    }
  }
  return (
    <Card title={t('settings.data.title')}>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-outline min-h-11 rounded-full" onClick={csv}>{t('settings.data.csv')}</button>
        <button type="button" class="btn btn-outline min-h-11 rounded-full" onClick={() => void json()}>{t('settings.data.json')}</button>
      </div>
      {jsonError && <p class="text-sm text-error">{jsonError}</p>}
      <p class="text-sm">{t('settings.data.queue', { count: outbox.value.length })}</p>
      <button type="button" class="btn btn-outline min-h-11 rounded-full self-start" onClick={() => void syncNow()}>{t('sync.now')}</button>
      {failed.value.length > 0 && (
        <div class="flex flex-col gap-2">
          <h3 class="text-sm font-semibold">{t('settings.data.failed')}</h3>
          {failed.value.map((item, index) => (
            <div key={index} class="flex flex-col gap-2 rounded-box bg-base-200 p-3 text-sm">
              <span class="font-mono text-xs">{item.op.entity} {item.op.key}</span>
              <span class="text-error">{item.error}</span>
              <div class="flex gap-2">
                <button type="button" class="btn btn-outline btn-sm min-h-11 rounded-full" onClick={() => void retryFailed(index)}>{t('settings.data.retry')}</button>
                <button type="button" class="btn btn-soft btn-error btn-sm min-h-11 rounded-full" onClick={() => void discardFailed(index)}>{t('settings.data.discard')}</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <p class="text-xs opacity-70">{lastSaved.value ? t(`sync.${lastSaved.value === 'synced' ? 'synced' : 'saved'}`) : ''}</p>
    </Card>
  );
}

function ConnectionCard() {
  const saved = meta.value.token ?? '';
  return (
    <Card title={t('settings.connection.title')}>
      <p class="text-sm">{device.value ? t('settings.connection.connectedAs', { device: device.value }) : t('settings.connection.notConnected')}</p>
      <p class="text-xs opacity-70 tabular-nums">{t('settings.connection.tokenEnding', { last: saved.slice(-4) })}</p>
      <p class="text-xs opacity-70">{t(`sync.state.${stateKey(syncState.value)}`)}</p>
      {syncState.value === 'unauthorized' && <p role="alert" class="alert alert-warning text-sm">{t('settings.connection.rejected')}</p>}
      <button type="button" class="btn btn-soft btn-error min-h-11 rounded-full self-start" onClick={() => void disconnect()}>{t('settings.connection.disconnect')}</button>
    </Card>
  );
}

function stateKey(state: string): string {
  return state === 'not-connected' ? 'notConnected' : state;
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
