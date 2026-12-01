import { useState } from 'preact/hooks';
import { cardKinds, canPay, handTotal, held, tradeKinds, tradeRatio, type GameState, type Hand, type TradeOffer } from '../../engine/index.ts';
import { api } from './api.ts';
import { Icon } from './icons.tsx';
import { Cost, Err, ResIcon, LABEL, RES_COLOR, useRun } from './util.tsx';

export interface Draft {
  give: Hand;
  want: Hand;
  to: number[]; // empty = everyone
  counterOf?: number;
}
export const emptyDraft = (): Draft => ({ give: {}, want: {}, to: [] });

/** Bank and port trades: tap what to give, then tap what to get. */
export function BankTrade({ code, state, me, canTrade }: { code: string; state: GameState; me: number; canTrade: boolean }) {
  const [give, setGive] = useState<string | null>(null);
  const [run, err] = useRun();
  const hand = state.players[me].hand;
  return (
    <div class="box" data-testid="bank-trade">
      <h3><Icon name="bank" /> Trade with the bank</h3>
      <p class="muted small">Tap what you give, then tap what you want. The number is how many you give for one.</p>
      <div class="res-row">
        {cardKinds(state).map((r) => {
          const ratio = tradeRatio(state, me, r);
          return (
            <button key={r} class={`res ${give === r ? 'on' : ''}`} data-testid={`bank-give-${r}`} disabled={!canTrade || hand[r] < ratio}
              onClick={() => setGive(give === r ? null : r)} style={{ '--c': RES_COLOR[r] }}>
              <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span><b>{ratio}:1</b>
            </button>
          );
        })}
      </div>
      {give && (
        <>
          <p class="small">Get one:</p>
          <div class="res-row">
            {cardKinds(state).filter((r) => r !== give).map((r) => (
              <button key={r} class="res" data-testid={`bank-get-${r}`} disabled={state.bank[r] < 1} style={{ '--c': RES_COLOR[r] }}
                onClick={() => run(async () => { await api.command(code, { type: 'bankTrade', give, get: r }); setGive(null); })}>
                <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {!canTrade && <p class="muted small">You can trade with the bank after you roll, on your turn.</p>}
      <Err text={err} />
    </div>
  );
}

/** Compose an offer to other players with taps. */
export function Composer(props: { code: string; state: GameState; me: number; draft: Draft; setDraft: (d: Draft) => void; canTrade: boolean; canOffer: boolean; freeToAct: boolean }) {
  const { code, state, me, draft, setDraft } = props;
  // Off turn, the rules let me ask only the current player (unless the host allowed trading between everyone).
  const offTurn = me !== state.current && !state.rules.tradeBetweenNonCurrent;
  const asking = state.players[state.current]?.name ?? 'the current player';
  const [run, err] = useRun();
  const hand = state.players[me].hand;
  const others = state.players.filter((p) => p.seat !== me);
  const bump = (side: 'give' | 'want', r: string, d: number) => {
    const n = Math.max(0, (draft[side][r] ?? 0) + d);
    if (side === 'give' && n > held(state, me, r)) return;
    const next = { ...draft[side], [r]: n };
    if (!n) delete next[r];
    // a resource can't be on both sides
    const other = side === 'give' ? 'want' : 'give';
    const o = { ...draft[other] };
    if (n) delete o[r];
    setDraft({ ...draft, [side]: next, [other]: o });
  };
  const counter = draft.counterOf !== undefined;
  // The engine lets anyone answer an offer with a counter once the dice are rolled and no step is open.
  // Only the current player can start a new offer.
  const canSend = counter ? props.freeToAct : props.canTrade || props.canOffer;
  const ok = canSend && handTotal(draft.give) > 0 && handTotal(draft.want) > 0 && canPay(state, me, draft.give);
  const toggle = (seat: number) => setDraft({ ...draft, to: draft.to.includes(seat) ? draft.to.filter((s) => s !== seat) : [...draft.to, seat] });
  const row = (side: 'give' | 'want') => (
    <div class="res-row">
      {tradeKinds(state).map((r) => {
        const n = draft[side][r] ?? 0;
        return (
          <div key={r} class="res-wrap">
            <button class={`res ${n ? 'on' : ''}`} data-testid={`trade-${side}-${r}`} disabled={side === 'give' && held(state, me, r) <= n} style={{ '--c': RES_COLOR[r] }} onClick={() => bump(side, r, 1)}>
              <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span><b>{n || ''}</b>
            </button>
            {n > 0 && <button class="mini" aria-label={`Remove one ${LABEL[r]}`} data-testid={`trade-${side}-less-${r}`} onClick={() => bump(side, r, -1)}><Icon name="minus" size={14} /></button>}
          </div>
        );
      })}
    </div>
  );
  return (
    <div class="box" data-testid="trade-composer">
      <h3><Icon name="handshake" /> {counter ? 'Your counter offer' : offTurn ? `Make an offer to ${asking}` : 'Trade with players'}</h3>
      <p class="small">You give:</p>
      {row('give')}
      <p class="small">You want:</p>
      {row('want')}
      {!counter && !offTurn && (
        <>
          <p class="small">Send to:</p>
          <div class="chips">
            <button class={draft.to.length === 0 ? 'chip on' : 'chip'} data-testid="trade-to-everyone" onClick={() => setDraft({ ...draft, to: [] })}><Icon name="users" size={16} /> Everyone</button>
            {others.map((p) => (
              <button key={p.seat} class={draft.to.includes(p.seat) ? 'chip on' : 'chip'} data-testid={`trade-to-${p.seat}`} onClick={() => toggle(p.seat)}>
                <Icon name="user" size={16} /> <span class="swatch" style={{ background: p.color }} /> {p.name}
              </button>
            ))}
          </div>
        </>
      )}
      <div class="row">
        <button class="primary" data-testid="trade-send" disabled={!ok}
          onClick={() => run(async () => {
            await api.command(code, { type: 'offerTrade', give: draft.give, want: draft.want, ...(counter ? { counterOf: draft.counterOf } : offTurn ? { to: [state.current] } : draft.to.length ? { to: draft.to } : {}) });
            setDraft(emptyDraft());
          })}>
          <Icon name="paper-plane-tilt" /> Send offer
        </button>
        <button data-testid="trade-clear" onClick={() => setDraft(emptyDraft())}><Icon name="trash" /> Clear</button>
      </div>
      {!canSend && <p class="muted small">{counter ? 'You can send a counter offer once the dice are rolled and no step is open.' : offTurn ? `You can make an offer to ${asking} once they have rolled.` : 'You can trade after you roll, on your turn.'}</p>}
      <Err text={err} />
    </div>
  );
}

/** Offers addressed to me (Accept / Decline / Counter) and offers I made (chips + Confirm). */
export function Offers(props: { code: string; state: GameState; me: number; onCounter: (o: TradeOffer) => void }) {
  const { code, state, me } = props;
  const [run, err] = useRun();
  const nameOf = (s: number) => state.players[s]?.name ?? '?';
  const mine = state.offers.filter((o) => o.from === me);
  const forMe = state.offers.filter((o) => o.to.includes(me));
  if (!mine.length && !forMe.length) return null;
  return (
    <div class="offers" data-testid="offers">
      {forMe.map((o) => {
        const resp = o.responses[me];
        const can = canPay(state, me, o.want);
        return (
          <div key={o.id} class="offer card-box" data-testid={`offer-${o.id}`}>
            <p><b>{nameOf(o.from)}</b> {o.counterOf !== undefined ? 'counters' : 'offers'}: you get <Cost hand={o.give} /> and give <Cost hand={o.want} /></p>
            <div class="row">
              <button class={`good ${resp === 'accept' ? 'sel' : ''}`} data-testid={`offer-accept-${o.id}`} disabled={!can} onClick={() => run(() => api.command(code, { type: 'respondTrade', offerId: o.id, response: 'accept' }))}><Icon name="check" /> Accept</button>
              <button class={resp === 'decline' ? 'sel' : ''} data-testid={`offer-decline-${o.id}`} onClick={() => run(() => api.command(code, { type: 'respondTrade', offerId: o.id, response: 'decline' }))}><Icon name="x" /> Decline</button>
              <button data-testid={`offer-counter-${o.id}`} onClick={() => props.onCounter(o)}><Icon name="swap" /> Counter</button>
            </div>
            {!can && <p class="muted small">You do not have enough cards to accept.</p>}
            {resp === 'accept' && <p class="muted small">You said yes. Waiting for {nameOf(o.from)} to confirm.</p>}
          </div>
        );
      })}
      {mine.map((o) => (
        <div key={o.id} class="offer card-box mine" data-testid={`offer-${o.id}`}>
          <p>Your offer: give <Cost hand={o.give} /> for <Cost hand={o.want} /></p>
          <div class="chips">
            {o.to.map((s) => {
              const r = o.responses[s];
              return r === 'accept' ? (
                <button key={s} class="chip good" data-testid={`offer-confirm-${o.id}-${s}`} onClick={() => run(() => api.command(code, { type: 'confirmTrade', offerId: o.id, with: s }))}>
                  <Icon name="check" size={16} /> Confirm with {nameOf(s)}
                </button>
              ) : (
                <span key={s} class={`chip static ${r ?? 'wait'}`} data-testid={`offer-chip-${o.id}-${s}`}>
                  <Icon name={r === 'decline' ? 'x' : 'hourglass'} size={16} /> {nameOf(s)}: {r === 'decline' ? 'said no' : 'thinking'}
                </span>
              );
            })}
          </div>
          <button data-testid={`offer-cancel-${o.id}`} onClick={() => run(() => api.command(code, { type: 'cancelTrade', offerId: o.id }))}><Icon name="x" /> Cancel offer</button>
        </div>
      ))}
      <Err text={err} />
    </div>
  );
}
