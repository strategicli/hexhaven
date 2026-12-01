import type { ModuleBot } from '../api.ts';
import { discardCards } from '../../bots.ts';
import { mostSpare, mostWanted, pickBot, shortOfGoal } from '../botkit.ts';

const pick = pickBot('eventDeck');

/** Fortune Deck prompts: a free resource (take what we need), Lean Winter (drop the card we need least), Wandering Peddler (swap a spare card for one we are missing, else keep). */
export const eventDeckBot: ModuleBot = {
  prompt(state, seat, p, level, rng) {
    if (p.kind === 'eventDeck.pick') return pick.prompt!(state, seat, p, level, rng);
    if (p.kind === 'eventDeck.discard') {
      const card = Object.keys(discardCards(state, seat, 1, level))[0];
      return card ? { type: 'eventDeck.discard', card } : null;
    }
    if (p.kind === 'eventDeck.swap') {
      const give = shortOfGoal(state, seat, level) > 0 ? mostSpare(state, seat, level) : null;
      const take = give ? mostWanted(state, seat, level, give) : null;
      return give && take ? { type: 'eventDeck.swap', give, take } : { type: 'eventDeck.swap', give: null, take: null };
    }
    return null;
  },
};
