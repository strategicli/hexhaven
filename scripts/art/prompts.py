STYLE = "warm painted storybook illustration, gouache and watercolor texture, soft visible brush strokes, warm light from the top-left, cozy and friendly"
TILE = "seamless tileable texture seen from directly above, {}, filling the entire frame edge to edge, no horizon, no sky, no border, no text"
CARD = "{}, large and centered, on a plain warm cream background, simple portrait composition for a game card, no text, no letters, no border"
CUT = "{}, centered, isolated on a plain white background, no text, no letters"
ITEMS = {
 # name: (prompt, w, h)
 "forest":    (TILE.format("a dense forest canopy of rounded dark green treetops"), 768, 768),
 "hills":     (TILE.format("gently rolling reddish-brown clay hills with terracotta earth, small clay dig pits and a few tiny stacks of drying bricks, no walls"), 768, 768),
 "pasture":   (TILE.format("a light green grassy meadow with a few small fluffy white sheep grazing far apart"), 768, 768),
 "fields":    (TILE.format("golden ripe wheat fields in neat gentle rows"), 768, 768),
 "mountains": (TILE.format("grey rocky mountain peaks and stone ridges with small shiny ore veins and snow dusted tips"), 768, 768),
 "desert":    (TILE.format("pale sand desert dunes with soft wind ripples and two tiny cactus plants"), 768, 768),
 "sea":       (TILE.format("calm deep blue sea water with gentle small ripples and soft highlights"), 768, 768),
 "card-brick":  (CARD.format("a neat stack of red clay bricks"), 640, 960),
 "card-lumber": (CARD.format("a neat pile of freshly cut wooden logs"), 640, 960),
 "card-wool":   (CARD.format("a fluffy white sheep standing beside a big soft ball of wool"), 640, 960),
 "card-grain":  (CARD.format("a tied bundle of golden wheat sheaves"), 640, 960),
 "card-ore":    (CARD.format("a pile of grey stone ore chunks with shiny silver metal veins"), 640, 960),
 "card-knight":       (CARD.format("a noble grown-up medieval knight in gleaming polished steel plate armor and a flowing red cape, holding a longsword upright and a plain heraldic shield with no emblem, heroic proud stance, full body"), 640, 960),
 "card-roadBuilding": (CARD.format("a short winding cobblestone road being built, with a wooden wheelbarrow full of stones and a shovel"), 640, 960),
 "card-yearOfPlenty": (CARD.format("an overflowing harvest basket of wheat, apples, logs and wool"), 640, 960),
 "card-monopoly":     (CARD.format("a cheerful merchant pulling a little wooden cart piled high with goods"), 640, 960),
 "card-vp":           (CARD.format("a shining golden star medal with a red ribbon"), 640, 960),
 "card-back":  ("an ornate symmetrical pattern of interlocking hexagons in deep blue and gold, decorative playing card back design, no text, no letters. " , 640, 960),
 "robber":  (CUT.format("a sly grown-up storybook villain bandit, tall and lanky in a dark hooded cloak with a black eye mask, sneaky crooked grin, tiptoeing with a small sack, dramatic classic animated movie villain look but family-friendly, full body, seen from slightly above"), 768, 768),
 "token":   ("a single round blank parchment paper disc seen from directly above, plain empty center, slightly worn edge, centered, isolated on a plain white background, no text, no numbers", 768, 768),
 "trophy":  (CUT.format("a shining golden trophy cup with two handles"), 768, 768),
 "icon":    ("a cozy hexagon-shaped island with a tiny red-roofed house, green trees and golden fields, surrounded by blue sea, centered, app icon, no text", 1024, 1024),
}
