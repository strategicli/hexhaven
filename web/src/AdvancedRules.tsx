// "Advanced rules": collapsed by default. Number steppers for the base game and for every rule set that is on.
// Used in the lobby (before the game) and in the in-game Admin tab (locked numbers stay greyed out).
// The parent decides how a change is saved: `set` changes one number or switch, `reset` puts everything back.

import { BASE_FIELDS, BASE_OPTIONS, MODULES, baseDefault, type HouseRules, type ModuleId, type ModuleOption } from '../../engine/index.ts';

type Row = { key: string; kind: 'field' | 'option'; label: string; min: number; max: number; std: number; lock: boolean };

export interface AdvancedProps {
  rules: Partial<HouseRules>;
  players: number;
  started: boolean;
  /** Change one thing: kind 'field' = a house rule (victoryPoints...), 'option' = an advanced number (key "base.bank"). `undefined` = back to standard. */
  set: (kind: "field" | "option", key: string, value: number | boolean | undefined, standard: number | boolean) => void;
  reset: () => void;
}

/** The value in force and what is standard for this table. */
function valueOf(p: AdvancedProps, r: Row): number {
  if (r.kind === 'field') return (p.rules[r.key as 'victoryPoints'] as number | undefined) ?? r.std;
  return (p.rules.options?.[r.key] as number | undefined) ?? r.std;
}

/** Number of advanced settings that differ from standard (for the badge on the closed panel). */
export function changedCount(rules: Partial<HouseRules>, players: number): number {
  const on = rules.modules ?? [];
  let n = 0;
  for (const f of BASE_FIELDS) if (rules[f.key] !== undefined && rules[f.key] !== (f.key === 'victoryPoints' ? moduleVp(on) : f.def)) n++;
  if (rules.friendlyRobber) n++;
  if (rules.tradeBetweenNonCurrent) n++;
  for (const [k, v] of Object.entries(rules.options ?? {})) {
    const spec = specOf(k);
    if (spec?.adv && v !== stdOf(k, players)) n++;
  }
  return n;
}

/** The win target a rule set asks for (Keeps & Raiders: 13), else 10. */
function moduleVp(on: ModuleId[]): number {
  return MODULES.filter((m) => on.includes(m.id as ModuleId)).map((m) => m.rules?.victoryPoints).find((v) => v !== undefined) ?? 10;
}

function specOf(key: string): ModuleOption | undefined {
  if (key.startsWith('base.')) return BASE_OPTIONS[key.slice(5)];
  const [id, ...rest] = key.split('.');
  return MODULES.find((m) => m.id === id)?.options?.[rest.join('.')];
}

function stdOf(key: string, players: number): number | boolean {
  if (key.startsWith('base.')) return baseDefault(key.slice(5), players);
  const s = specOf(key);
  return s?.default ?? 0;
}

function Stepper({ row, value, disabled, onSet }: { row: Row; value: number; disabled: boolean; onSet: (v: number) => void }) {
  const changed = value !== row.std;
  const clamp = (n: number) => Math.min(row.max, Math.max(row.min, Math.round(n)));
  return (
    <div class={`adv-row ${changed ? 'adv-changed' : ''}`} data-testid={`adv-${row.key}`} data-changed={changed ? '1' : '0'}>
      <span class="adv-label">
        {row.label}
        {changed && <small class="muted"> (standard {row.std})</small>}
        {row.lock && disabled && <small class="muted"> (only before the game starts)</small>}
      </span>
      <span class="adv-step">
        <button type="button" aria-label={`Less: ${row.label}`} disabled={disabled || value <= row.min} onClick={() => onSet(clamp(value - 1))}>−</button>
        <input type="number" inputMode="numeric" aria-label={row.label} min={row.min} max={row.max} value={value} disabled={disabled}
          onChange={(e) => { const n = Number(e.currentTarget.value); if (Number.isFinite(n)) onSet(clamp(n)); }} />
        <button type="button" aria-label={`More: ${row.label}`} disabled={disabled || value >= row.max} onClick={() => onSet(clamp(value + 1))}>+</button>
      </span>
    </div>
  );
}

/** In-game "Reset to standard": every changed number that may still change goes back (locked ones stay). */
export function resetPatch(rules: Partial<HouseRules>, players: number): Partial<HouseRules> {
  const patch: Record<string, unknown> = {};
  const on = rules.modules ?? [];
  for (const f of BASE_FIELDS) {
    const std = f.key === 'victoryPoints' ? moduleVp(on) : f.def;
    if (rules[f.key] !== undefined && rules[f.key] !== std) patch[f.key] = std;
  }
  for (const f of ['friendlyRobber', 'tradeBetweenNonCurrent'] as const) if (rules[f]) patch[f] = false;
  const options: Record<string, number> = {};
  for (const [k, v] of Object.entries(rules.options ?? {})) {
    const spec = specOf(k);
    if (spec?.adv && !spec.lock && v !== stdOf(k, players)) options[k] = stdOf(k, players) as number;
  }
  if (Object.keys(options).length) patch.options = options;
  return patch as Partial<HouseRules>;
}

export function AdvancedRules(p: AdvancedProps) {
  const on = (p.rules.modules ?? []) as ModuleId[];
  const players = p.players;
  const toRow = (key: string, o: ModuleOption): Row => ({ key, kind: 'option', label: o.label, min: o.min ?? 0, max: o.max ?? 99, std: stdOf(key, players) as number, lock: !!o.lock });
  const stepper = (r: Row) => {
    const v = r.kind === "field" && r.key === "victoryPoints" ? (p.rules.victoryPoints ?? moduleVp(on)) : valueOf(p, r);
    const standard = r.kind === 'field' && r.key === 'victoryPoints' ? moduleVp(on) : r.std;
    return (
      <Stepper key={r.key} row={{ ...r, std: standard }} value={v} disabled={p.started && r.lock}
        onSet={(n) => p.set(r.kind, r.key, n === standard ? undefined : n, standard)} />
    );
  };
  const groups = (specs: Record<string, ModuleOption>, prefix: string): Record<string, Row[]> => {
    const out: Record<string, Row[]> = {};
    for (const [k, o] of Object.entries(specs)) if (o.adv) (out[o.group ?? 'Other'] ??= []).push(toRow(`${prefix}${k}`, o));
    return out;
  };
  const fieldRows = (group: string): Row[] => BASE_FIELDS.filter((f) => f.group === group).map((f) => ({ key: f.key, kind: 'field', label: f.label, min: f.min, max: f.max, std: f.def, lock: false }));
  const base = groups(BASE_OPTIONS, 'base.');
  const n = changedCount(p.rules, players);
  const flag = (key: 'friendlyRobber' | 'tradeBetweenNonCurrent', label: string) => (
    <label class="check" key={key}>
      <input type="checkbox" data-testid={`adv-${key}`} checked={!!p.rules[key]} onChange={() => p.set("field", key, p.rules[key] ? undefined : true, false)} />
      <span class="small">{label}</span>
    </label>
  );
  const section = (title: string, rows: Row[], extra?: preact.ComponentChildren) => (
    <fieldset class="rules-group adv-group" key={title}>
      <legend>{title}</legend>
      {extra}
      {rows.map(stepper)}
    </fieldset>
  );
  const costGroups = Object.keys(base).filter((g) => g.startsWith('Cost of'));
  return (
    <details class="adv" data-testid="advanced-rules">
      <summary>
        Advanced rules{' '}
        {n > 0 && <span class="badge" data-testid="adv-count">{n} changed</span>}
      </summary>
      <p class="small muted">Change the numbers behind the game, even wacky ones. Changed numbers are highlighted. {p.started ? 'Numbers that reshape the bank or deck can only change before the game starts.' : 'Everyone sees these before the game starts.'}</p>
      <div class="row">
        <button type="button" data-testid="adv-reset" disabled={n === 0} onClick={p.reset}>Reset to standard</button>
      </div>
      {section('Winning and the robber', fieldRows('Winning and the robber'), <>
        {flag('friendlyRobber', 'Friendly robber: no stealing from players with 2 points or fewer')}
        {flag('tradeBetweenNonCurrent', 'Players may trade with each other on anyone’s turn')}
      </>)}
      {section('Bank and deck', base['Bank and deck'])}
      {section('Pieces and awards', base['Pieces and awards'])}
      {section('Trading', [...fieldRows('Trading'), ...base['Trading']])}
      {costGroups.map((g) => section(g, base[g]))}
      {MODULES.filter((m) => on.includes(m.id as ModuleId)).map((m) => {
        const gs = groups(m.options ?? {}, `${m.id}.`);
        const names = Object.keys(gs);
        if (!names.length) return null;
        return (
          <div key={m.id} class="adv-module" data-testid={`adv-module-${m.id}`}>
            <h4>{m.name}</h4>
            {names.map((g) => section(g === m.name ? m.name : `${m.name}: ${g}`, gs[g]))}
          </div>
        );
      })}
    </details>
  );
}
