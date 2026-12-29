// Hidden orders (Fortune Deck, Keeps & Raiders decks, the fish bag, the helper stack) must not
// follow from anything a player's browser holds. The board seeds are sent to every browser for
// the lobby preview, and the old recipe shuffled the decks from a stream seeded by the first one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeModules, apply, createGameEvent, generateBaseBoard, makeRng, viewState, type Board, type GameState, type HouseRules, type ModuleId } from '../index.ts';

const SEEDS: [number, number, number] = [123456789, 987654321, 555555555];
const names = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i}` }));

/** A new game as the server starts it: board seeds from the lobby, no explicit seed. */
const lobbyGame = (modules: ModuleId[], players = 4, seeds = SEEDS): GameState => apply(null, createGameEvent({ players: names(players), rules: { modules, boardSeeds: seeds } }));

/** The old recipe, run only on what a seat's view holds: its rules (board seeds included) and the player count. */
function oldRecipe(view: GameState): Board {
  const rules = view.rules as HouseRules;
  const seeds = rules.boardSeeds!;
  const big = view.players.length >= 5;
  let board = generateBaseBoard(seeds[0], { balancedSixEight: rules.balancedSixEight, seeds, big, classicHarbors: rules.classicHarbors56 });
  const rng = makeRng((seeds[0] ^ 0x9e3779b9) >>> 0);
  for (const m of activeModules(rules)) if (m.board) board = m.board(board, { rules, rng, players: view.players.length });
  return board;
}

/** Where each rule set keeps its hidden order on the board. */
const HIDDEN: Record<string, (b: Board) => unknown> = {
  eventDeck: (b) => b.ext!.eventDeck.order,
  knights: (b) => b.ext!.knights.deckOrder,
  fish: (b) => b.ext!.fish.bag,
  helpers: (b) => b.ext!.helpers.order,
};

/** The board as everyone sees it: the spectator view, which blanks every hidden order. */
const visible = (s: GameState) => viewState(s, null).board;

for (const id of Object.keys(HIDDEN) as ModuleId[]) {
  test(`${id}: the hidden order cannot be recomputed from a player's view with the old recipe`, () => {
    const s = lobbyGame([id]);
    const view = viewState(s, 0);
    assert.deepEqual(view.rules.boardSeeds, SEEDS, 'the view really does hold the board seeds');
    const guess = oldRecipe(view);
    assert.notDeepEqual(HIDDEN[id](guess), HIDDEN[id](s.board), 'the old recipe must not give the real order');
    assert.notDeepEqual(HIDDEN[id](view.board), HIDDEN[id](s.board), 'and the view itself does not hold it');
    // The recipe is still right about everything that is face up, so it is a fair attack and the preview holds.
    assert.deepEqual(visible({ ...s, board: guess }), visible(s), 'the visible board still follows from the seeds');
    // Same contents, different order: nothing was lost or added.
    const sorted = (x: unknown) => JSON.stringify(x, (_k, v) => (Array.isArray(v) ? [...v].sort() : v));
    assert.equal(sorted(HIDDEN[id](guess)), sorted(HIDDEN[id](s.board)));
  });
}

test('all four together, with rule sets that lay out the board: every hidden order is fresh, the board matches the preview', () => {
  const modules: ModuleId[] = ['eventDeck', 'knights', 'helpers', 'fish', 'river', 'oil'];
  for (const players of [4, 6]) {
    const a = lobbyGame(modules, players);
    const b = lobbyGame(modules, players); // what the lobby preview builds from the same seeds
    const guess = oldRecipe(viewState(a, 0));
    assert.deepEqual(visible(a), visible(b), 'two builds from the same seeds show the same board');
    assert.deepEqual(visible(a), visible({ ...a, board: guess }), 'and it is the board those seeds always gave');
    for (const id of Object.keys(HIDDEN)) {
      assert.notDeepEqual(HIDDEN[id](a.board), HIDDEN[id](guess), `${id}: not the old recipe's order`);
      assert.notDeepEqual(HIDDEN[id](a.board), HIDDEN[id](b.board), `${id}: two games from the same seeds differ`);
    }
  }
});

test('an explicit seed (tests, scripts) still gives the same game every time', () => {
  const modules: ModuleId[] = ['eventDeck', 'knights', 'helpers', 'fish'];
  const make = () => createGameEvent({ players: names(4), seed: 42, rules: { modules } });
  assert.deepEqual(make(), make());
});
