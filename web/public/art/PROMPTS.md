# Hexhaven art: how it was made

All art here was generated on 2026-11-30 on BRANDONREDUX with the local ComfyUI install
(`C:\dev\comfyui`), then finished by a script. Style picked by Brandon from a 3-way test:
**warm painted storybook** (other candidates were flat vector and low-poly 3D).

## Model and settings
- Model: **Z-Image-Turbo** (int8 model + fp8 text encoder), Apache 2.0, commercial use allowed.
  Recipe `C:\dev\comfyui\recipes\zimage.json`: 8 steps, cfg 1, sampler `res_multistep`,
  scheduler `simple`, shift 3.
- Background removal (robber, trophy, number disc, resource icons): BiRefNet General
  (MIT), recipe `recipes\rmbg.json`.
- Sizes generated: textures and cut-outs 768×768, cards 640×960, app icon 1024×1024.
- Seeds: every picture was made with seeds **11** and **23**; seed 11 was used except
  mountains, desert, Road Building card and card back (seed 23).
- Knight card and robber were redone at Brandon's request (first versions looked like little
  kids): grown-up knight in shining armor, and a sly storybook villain. Made with seeds 31, 37,
  41 and 43; the knight uses seed 31 and the robber seed 41.

## Prompts
Every prompt ends with the shared style line:

> warm painted storybook illustration, gouache and watercolor texture, soft visible brush
> strokes, warm light from the top-left, cozy and friendly

The full per-picture prompts are in `scripts/art/prompts.py` (one place, so they can't drift
from this file). Three templates wrap the subject:
- **Textures:** "seamless tileable texture seen from directly above, {subject}, filling the
  entire frame edge to edge, no horizon, no sky, no border, no text"
- **Cards:** "{subject}, large and centered, on a plain warm cream background, simple portrait
  composition for a game card, no text, no letters, no border"
- **Cut-outs:** "{subject}, centered, isolated on a plain white background, no text, no letters"

## Finishing (`scripts/art/post.py`)
- **Textures** are made seamless by blending each picture with a copy shifted by half, first
  across and then down, then saved at 512×512 WebP.
- **Cards** get a drawn frame at 400×600: brown border for resources, blue for bonus cards,
  dark for the card back. The card back is cropped to its middle because the model drew small
  playing-card letters in the corners.
- **Cut-outs** are trimmed to their outline and centred: robber and trophy 256×256,
  number disc 160×160 (trimmed to a circle), resource icons 96×96.
- **App icon** is saved as 512 and 192 PNG.

## Remaking or adding a picture
1. Add or edit the entry in `scripts/art/prompts.py`.
2. Generate with `python comfy.py batch jobs.json` from `C:\dev\comfyui` (see its CLAUDE.md
   for the memory safety rules).
3. Run `post.py SRC_DIR CUT_DIR web/public/art picks.json` with ComfyUI's Python (it has Pillow).
4. Keep this whole folder under 2 MB.

Rules for any new art: original only (never imitate a published board game), family-friendly,
no words or numbers in the picture, readable at about 60 px wide on a phone.
