# Queued work (Brandon, 2026-11-30) — build after v2/integrate and v2/drawer land

## Polish round 2 (one builder, shared UI files)
1. City icon clearly different from settlement (e.g. two-peak roof, one big one small, or a new icon). Add to ART_NEEDED.
2. Event feedback/alerts: card stolen (victim and thief see WHICH card; others see "a card"), turn ended, robber moved, plus a short toast + log highlight. Reuse the existing sound/vibrate alert system and mute.
3. Confirm before ending the turn.
4. Phone: shrink the End turn button; use the freed space well (fits the drawer layout).
5. Robber bigger; the number under the robber shown as inactive (struck through and faded, still readable).
6. Off-turn players can "Make an offer" to the current player; an incoming offer highlights the current player's Trade button (badge/pulse) and alerts.
7. Victory screen: bell curve of expected roll frequency (2-12 out of 36) vs actual roll counts for this game (count dice and Fortune Deck draws; event die excluded).
8. Hidden points: others see only public points (buildings, longest route, largest army, etc.) and each player's development/progress card COUNT; hidden victory-point cards revealed at game end. Owner sees their own true total.

## 5-6 players (engine + boards, one builder)
- 5-6 player base board, Special Building Phase (between turns other players may build), piece/bank counts.
- 5-6 support for every rule set: Open Seas boards and random island map, Keeps & Raiders (raider strength, decks), Fisherfolk/Oil/Gold River/Caravans/Harbor boards, Fortune Deck, helpers. Sim must pass for 2-6 players with --mix.
- Bots: base game only, as before.
