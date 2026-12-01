// Lobby "Game rules" box: the host switches rule sets (and their options, and a fixed
// board) on or off before the game starts. Computer players can play any rule set.

import { useState } from 'preact/hooks';
import { MODULES, SCENARIOS, type HouseRules, type ModuleId } from '../../engine/index.ts';
import { api, type RoomView } from './api.ts';
import { Icon } from "./icons.tsx";
import { AdvancedRules, changedCount } from "./AdvancedRules.tsx";
import { Err, useRun } from './util.tsx';

/** Every advanced rule-set number (shown in the Advanced rules panel, not beside the rule set). */
const advKeys = new Set(MODULES.flatMap((m) => Object.entries(m.options ?? {}).filter(([, o]) => o.adv).map(([k]) => `${m.id}.${k}`)));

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
  const seated = room.seats.length;
  const setAdv = (kind: "field" | "option", key: string, value: number | boolean | undefined) => {
    const next: Partial<HouseRules> = { ...rules };
    if (kind === "field") {
      if (value === undefined) delete (next as Record<string, unknown>)[key];
      else (next as Record<string, unknown>)[key] = value;
    } else {
      const o = { ...rules.options };
      if (value === undefined) delete o[key];
      else o[key] = value;
      if (Object.keys(o).length) next.options = o;
      else delete next.options;
    }
    save(next);
  };
  const resetAdv = () => {
    const next: Partial<HouseRules> = { ...rules };
    for (const k of ["victoryPoints", "discardLimit", "bankRatio", "friendlyRobber", "tradeBetweenNonCurrent"] as const) delete next[k];
    const keep = Object.entries(rules.options ?? {}).filter(([k]) => !k.startsWith("base.") && !advKeys.has(k));
    if (keep.length) next.options = Object.fromEntries(keep);
    else delete next.options;
    save(next);
  };
  const big = seated >= 5;

  if (!isAdmin) {
    const names = MODULES.filter((m) => on.includes(m.id as ModuleId)).map((m) => m.name);
    return (
      <div class="box" data-testid="room-rules">
        <h3><Icon name="cards" /> Game rules</h3>
        <p class="small">{names.length ? names.join(', ') : 'Base game'}{rules.scenario ? ` on ${SCENARIOS[rules.scenario]?.name ?? rules.scenario}` : ''}</p>
        {big && <p class="small muted">{rules.pairedPlayers ? 'Paired players: after each turn the player three seats on also builds and plays a card.' : rules.specialBuild === false ? 'No Special Building Phase.' : 'Special Building Phase: after each turn the others may build or buy.'}</p>}
        {changedCount(rules, seated) > 0 && <p class="small" data-testid="adv-summary">Advanced rules changed: {changedCount(rules, seated)}</p>}
        <p class="small muted">{rules.turnOrderRoll === false ? 'Players take turns in seat order.' : 'Everyone rolls the dice to decide who goes first.'}</p>
      </div>
    );
  }
  return (
    <div class="box" data-testid="room-rules">
      <h3><Icon name="cards" /> Game rules</h3>
      <fieldset class="rules-group">
        <legend>Before the game</legend>
        <label class="check">
          <input type="checkbox" data-testid="rule-turnOrderRoll" checked={rules.turnOrderRoll !== false} onChange={() => save({ ...rules, turnOrderRoll: rules.turnOrderRoll === false })} />
          <span><b>Roll for turn order</b> <span class="muted small">Everyone rolls the dice to see who goes first.</span></span>
        </label>
        {rules.turnOrderRoll !== false && (
          <label class="check sub">
            <input type="checkbox" data-testid="rule-orderReroll" checked={!!rules.orderReroll} onChange={() => save({ ...rules, orderReroll: !rules.orderReroll })} />
            <span class="small">Let anyone ask for a new roll once the order is set (until the first piece is placed)</span>
          </label>
        )}
        {big && (
          <label class="check">
            <input type="checkbox" data-testid="rule-specialBuild" checked={!rules.pairedPlayers && rules.specialBuild !== false} disabled={!!rules.pairedPlayers} onChange={() => save({ ...rules, specialBuild: rules.specialBuild === false })} />
            <span><b>Special Building Phase</b> <span class="muted small">After each turn, everyone else in order may build or buy, wake or promote knights and buy city improvements (no trading, no cards). Pass to skip.</span></span>
          </label>
        )}
        {big && !rules.pairedPlayers && rules.specialBuild !== false && (
          <label class="check sub">
            <input type="checkbox" data-testid="rule-sbpClassic" checked={!!rules.sbpClassic} onChange={() => save({ ...rules, sbpClassic: !rules.sbpClassic })} />
            <span class="small">Our old limit: the Special Building Phase is only for building and buying</span>
          </label>
        )}
        {big && (
          <label class="check">
            <input type="checkbox" data-testid="rule-pairedPlayers" checked={!!rules.pairedPlayers} onChange={() => save({ ...rules, pairedPlayers: !rules.pairedPlayers })} />
            <span><b>Paired players</b> <span class="muted small">Instead of the Special Building Phase: after each turn, the player three seats on also builds, trades with the bank and plays a card (no rolling, no trading with players).</span></span>
          </label>
        )}
        {big && (
          <label class="check sub">
            <input type="checkbox" data-testid="rule-classicHarbors56" checked={!!rules.classicHarbors56} onChange={() => save({ ...rules, classicHarbors56: !rules.classicHarbors56 })} />
            <span class="small">Our old harbor mix on the big board (6 any-card, 5 single-card) instead of the official 5 and 6 (wool twice)</span>
          </label>
        )}
        <label class="check">
          <input type="checkbox" data-testid="rule-gentleStart" checked={!!rules.gentleStart} onChange={() => save({ ...rules, gentleStart: !rules.gentleStart })} />
          <span><b>Gentle start</b> <span class="muted small">A 7 is rolled again until everyone has had 2 turns. No robber early.</span></span>
        </label>
        <label class="check">
          <span class="small">Computer speed (everyone can change it for themselves)</span>
          <select data-testid="rule-botSpeed" value={rules.botSpeed ?? 'normal'} onChange={(e) => save({ ...rules, botSpeed: e.currentTarget.value as NonNullable<HouseRules['botSpeed']> })}>
            <option value="slowest">Slowest</option>
            <option value="slow">Slow</option>
            <option value="normal">Normal</option>
            <option value="fast">Fast</option>
            <option value="instant">Instant</option>
          </select>
        </label>
        <label class="check">
          <input type="checkbox" data-testid="rule-botOffers" checked={rules.botOffers !== false} onChange={() => save({ ...rules, botOffers: rules.botOffers === false })} />
          <span><b>Computers offer you trades</b> <span class="muted small">On their turn, Medium and Hard computers may offer you a card swap. You can accept, decline or counter.</span></span>
        </label>
        <label class="check">
          <input type="checkbox" data-testid="rule-anyoneShuffle" checked={!!rules.anyoneShuffle} onChange={() => save({ ...rules, anyoneShuffle: !rules.anyoneShuffle })} />
          <span class="small">Let everyone shuffle the board, not just the host</span>
        </label>
      </fieldset>
      {GROUPS.map(({ group, title }) => (
        <fieldset key={group} class="rules-group">
          <legend>{title}</legend>
          {MODULES.filter((m) => m.group === group).map((m) => {
            const id = m.id as ModuleId;
            const checked = on.includes(id);
            return (
              <div key={id} class="rule-row">
                <label class="check">
                  <input type="checkbox" data-testid={`rule-${id}`} checked={checked} onChange={() => toggle(id)} />
                  <span><b>{m.name}</b> <span class="muted small">{m.blurb}</span></span>
                </label>
                {checked && Object.entries(m.options ?? {}).filter(([, o]) => !o.adv).map(([k, o]) => {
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
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}{b.players ? ` (${b.players[0]}-${b.players[1]} players)` : ''}</option>)}
          </select>
        </label>
      )}
      <AdvancedRules rules={rules} players={Math.max(seated, 2)} started={false} set={setAdv} reset={resetAdv} />
      {warnings(on, rules.scenario, seated).map((w) => <p key={w} class="small warn" data-testid="rules-warning">⚠️ {w}</p>)}
      <Err text={err} />
    </div>
  );
}

/** Mixes that may play badly. Boards are dealt at the start, so only a chosen board can be checked exactly. */
function warnings(on: ModuleId[], scenario: string | undefined, seated: number): string[] {
  const out: string[] = [];
  const sc = scenario ? SCENARIOS[scenario] : undefined;
  if (sc?.players && seated >= 2 && (seated < sc.players[0] || seated > sc.players[1])) out.push(`${sc.name} is for ${sc.players[0]} to ${sc.players[1]} players; you have ${seated} seated.`);
  if (on.includes('harbor')) {
    const n = sc?.ports.length;
    if (n !== undefined && n < 3) out.push(`Harbor Master: this board has only ${n} harbor${n === 1 ? '' : 's'}; it works best with 3 or more.`);
  }
  if (on.includes('river') && on.includes('sea') && !(sc?.ext as { river?: { edges?: unknown[] } } | undefined)?.river?.edges?.length) {
    out.push('Gold River on an island map: small islands may leave no room for a river (then no coins come from it).');
  }
  return out;
}
