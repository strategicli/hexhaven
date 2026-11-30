# Prompt: regenerate Hexhaven's graphics (for Claude desktop on Brandon Redux)

Paste everything below the line into Claude desktop on Brandon Redux.

---

You're making new artwork for Hexhaven, a private family board game (hex-tile trading and
building) that runs in the browser and is played mostly on phones. Use the AI image generator
installed on this computer to make the art, then put it into the game. I'm not a programmer:
make the calls yourself, and only ask me about taste (style picks), not about code.

## 1. Get set up
- The code is on GitHub at strategicli/hexhaven. Clone it (or pull it if it's already here),
  then create a branch named `art/v2`. Never push to `main`, and never deploy anything.
- Find the image generator on this computer (look for ComfyUI, Fooocus, Automatic1111/Forge,
  InvokeAI, or similar, and check which models are installed). If you can't find it, ask me
  for its name and where it lives. Use its best model for illustration.
- Read `README.md`, `web/src/Board.tsx`, `web/src/Game.tsx`, `web/src/util.tsx`,
  `web/src/styles.css` and `THIRD_PARTY_NOTICES.md` to see what exists today.

## 2. Pick a style with me first
Make one test sheet: a forest tile, a hills tile, a sea tile, and one resource card, in
3 different styles. Good candidates: warm painted storybook; clean flat vector with soft
shading; cozy low-poly 3D. Show me the sheet and let me pick. Then make everything in that
one style, with the same light direction (top-left) and the same palette across all pieces.

Hard rules for every image:
- Original art. Don't imitate the box art, cards or pieces of any published board game, and
  never put the word "Catan" (or any other game's name or logo) in a prompt, file or image.
- Family-friendly, readable by kids, no text baked into images (the game adds its own labels).
- Must read clearly at phone size: a tile is about 60 px wide on a phone.

## 3. What to make (the full list)
1. **Six land tiles**, top-down, made to repeat seamlessly (tileable textures):
   forest (wood), hills (clay/brick), pasture (sheep/wool), fields (grain), mountains (ore),
   desert. Each must be instantly tellable apart by color alone (keep today's color families:
   dark green, brick red, light green, gold, grey, sand).
2. **Sea texture**, tileable, calm water. Plus one optional **shoreline/frame** ring.
3. **Five resource cards**: brick, lumber, wool, grain, ore. Portrait card, about 2:3,
   with a big clear picture of the thing. They replace today's emoji (🧱🪵🐑🌾⛰️).
4. **Five bonus cards** (the game calls them "Cards" in the menu): Knight, Road Building,
   Year of Plenty (pick 2 resources), Monopoly (take one resource from everyone),
   Victory Point. Same card frame as the resources but a different border color.
5. **Card back** for both decks.
6. **Robber** figure (a friendly-sneaky masked character, not scary), top-down-ish, on a
   transparent background.
7. **Pieces**: house, city, road. These must be recolorable to the 4 player colors, so make
   them as simple clean shapes with shading, ideally redrawn as SVG by you from the generated
   reference. If that's too hard, leave today's drawn pieces as they are.
8. **Number tokens** background disc (a parchment or wood disc) for the 2–12 numbers. No
   numbers in the image; the game draws them.
9. **Ports**: a small dock/boat icon for the 3:1 and 2:1 trading spots.
10. **App icon** for the home screen (512×512 and 192×192), and a **win trophy** picture
    for the end screen.

## 4. File rules (so the game stays fast on phones)
- Put files in `web/public/art/`. Use WebP for paintings (PNG only when transparency needs
  it; WebP supports transparency too). Tiles and sea: 512×512 tileable. Cards: 400×600.
  Robber, ports, trophy: 256×256 transparent. Keep the whole `art/` folder under 2 MB total;
  compress with the best quality that still looks good.
- Keep the generator prompts and settings you used in `web/public/art/PROMPTS.md`, so the
  art can be regenerated or extended later.

## 5. Put it in the game
- In `web/src/Board.tsx`, switch each land tile and the sea to the new textures (an SVG
  `<pattern>` holding an `<image>` works). Keep the number tokens, ports, robber and pieces
  working, and make sure the numbers stay easy to read on top of the new art.
- Replace the resource emoji (in `web/src/util.tsx` and wherever they show) with the new
  card pictures; show bonus cards with their new pictures in the Cards tab.
- Update `web/public/manifest.webmanifest` and `web/index.html` with the new app icon.
- The old terrain patterns were ported from another MIT-licensed project. If you replace all
  of them, remove that section from `THIRD_PARTY_NOTICES.md`; if any remain, keep it.
- Follow the family-games UI rules: plain words kids understand, an icon on every button,
  messages beside the button that caused them.

## 6. Check it
- Run `npm ci`, then `npm run check` and `npm run build`; both must pass.
- Run the browser test with `npm run e2e` (it already uses 2 workers; never use more).
  It plays a whole game at phone and desktop width. It must still pass.
- Take screenshots at 390 px and 1280 px wide: setup, mid-game with cards in hand, the
  robber, and the win screen. Look at them yourself and fix anything hard to read.
- Stop any server or generator jobs you started, and delete temporary files.

## 7. Finish
- Commit on `art/v2`, push the branch, and open a pull request (not merged). Put the
  screenshots and the before/after in the pull request.
- Tell me in plain words: which style we used, what changed on screen, the total size of
  the art folder, and anything you skipped.
