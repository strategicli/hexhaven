// UI for Harbor Master (harbor). Owner: workstream D. API: web/src/modules/api.ts.
// A badge per player: their harbor points, and the title for the holder.

import { MASTER_VP, harborPoints } from '../../../engine/modules/harbor/index.ts';
import { Icon } from '../icons.tsx';
import type { WebModule } from './api.ts';

export const harbor: WebModule = {
  id: 'harbor',
  playerBadges({ state, seat }) {
    const pts = harborPoints(state)[seat];
    return (
      <>
        {pts > 0 && <span class="badge" data-testid={`harbor-points-${seat}`} title="Harbor points: settlement 1, city 2"><Icon name="flag" size={14} /> {pts}</span>}
        {state.ext.harbor?.holder === seat && <span class="badge" data-testid={`harbor-master-${seat}`} title={`Harbor Master: +${MASTER_VP} points`}><Icon name="crown" size={14} /> Harbor Master</span>}
      </>
    );
  },
};
