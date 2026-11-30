// Lobby "Game rules" box: the host switches rule sets (and their options, and a fixed
// board) on or off before the game starts. Rule sets are humans-only, so they are locked
// while computer players are seated, and the add-computer box hides while any is on.

import { useState } from 'preact/hooks';
import { MODULES, SCENARIOS, type HouseRules, type ModuleId } from '../../engine/index.ts';
import { api, type RoomView } from './api.ts';
import { Icon } from './icons.tsx';
import { Err, useRun } from './util.tsx';

const GROUPS = [
  { group: 'expansion', title: 'Expansions' },
  { group: 'addon', title: 'Add-ons' },
  { group: 'catchup', title: 'Catch-up rules (help whoever is behind)' },
] as const;

export function RoomSettings({ room, code, isAdmin, onChanged }: { room: RoomView; code: string; isAdmin: boolean; onChanged: () => Promise<void> | void }) {
  const [run, err] = useRun();
  // Show the change at once while it is being saved (the room update follows a moment later).
  const [draft, setDraft] = useState<Partial<HouseRules> | null>(null);
  const rules = draft ?? room.rules;
  const on = rules.modules ?? [];
  const hasBots = room.seats.some((s) => s.bot);
  const save = (next: Partial<HouseRules>) =>
    run(async () => {
      setDraft(next);
      try {
        await api.setRules(code, next);
        await onChanged();
      } finally {
        setDraft(null);
      }
    });
  const toggle = (id: ModuleId) => {
    const modules = on.includes(id) ? on.filter((m) => m !== id) : [...on, id];
    const scenario = rules.scenario && SCENARIOS[rules.scenario]?.requires?.every((m) => modules.includes(m)) !== false ? rules.scenario : undefined;
    save({ ...rules, modules, scenario });
  };
  const boards = Object.values(SCENARIOS).filter((sc) => (sc.requires ?? []).every((m) => on.includes(m)));

  if (!isAdmin) {
    const names = MODULES.filter((m) => on.includes(m.id as ModuleId)).map((m) => m.name);
    return (
      <div class="box" data-testid="room-rules">
        <h3><Icon name="cards" /> Game rules</h3>
        <p class="small">{names.length ? names.join(', ') : 'Base game'}{rules.scenario ? ` on ${SCENARIOS[rules.scenario]?.name ?? rules.scenario}` : ''}</p>
      </div>
    );
  }
  return (
    <div class="box" data-testid="room-rules">
      <h3><Icon name="cards" /> Game rules</h3>
      {hasBots && <p class="muted small">Computer players only know the base game. Remove them to switch on extra rules.</p>}
      {GROUPS.map(({ group, title }) => (
        <fieldset key={group} class="rules-group">
          <legend>{title}</legend>
          {MODULES.filter((m) => m.group === group).map((m) => {
            const id = m.id as ModuleId;
            const checked = on.includes(id);
            return (
              <div key={id} class="rule-row">
                <label class="check">
                  <input type="checkbox" data-testid={`rule-${id}`} checked={checked} disabled={hasBots} onChange={() => toggle(id)} />
                  <span><b>{m.name}</b> <span class="muted small">{m.blurb}</span></span>
                </label>
                {checked && Object.entries(m.options ?? {}).map(([k, o]) => {
                  const key = `${id}.${k}`;
                  const v = rules.options?.[key] ?? o.default;
                  return typeof o.default === 'boolean' ? (
                    <label key={key} class="check sub">
                      <input type="checkbox" data-testid={`option-${key}`} checked={!!v} onChange={() => save({ ...rules, options: { ...rules.options, [key]: !v } })} />
                      <span class="small">{o.label}</span>
                    </label>
                  ) : (
                    <label key={key} class="check sub">
                      <span class="small">{o.label}</span>
                      <input type="number" data-testid={`option-${key}`} min={o.min} max={o.max} value={Number(v)} onChange={(e) => save({ ...rules, options: { ...rules.options, [key]: Number(e.currentTarget.value) } })} />
                    </label>
                  );
                })}
              </div>
            );
          })}
        </fieldset>
      ))}
      {boards.length > 0 && (
        <label class="check">
          <span>Board</span>
          <select data-testid="rule-board" value={rules.scenario ?? ''} onChange={(e) => save({ ...rules, scenario: e.currentTarget.value || undefined })}>
            <option value="">Random</option>
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      <Err text={err} />
    </div>
  );
}
