# Adventure HUD field kit

The HUD uses the spatial grammar of the classic RuneScape interface with original materials. It is an accessible presentation of server-authored widgets: opening a tab or choosing a row still dispatches the existing widget action. No local inventory, quest, or encounter state is invented.

## Research and decisions

Sources consulted for the October 2026 design pass:

- [Interface, OSRS Wiki](https://oldschool.runescape.wiki/w/Interface): the control panel surrounds a stable side panel; inventory, skills and quests occupy the same location. Dialogue shares the chat area. Quest states use distinct colors. Apply these relationships rather than filling the world with separate cards.
- [Resizable Mode, Jagex's June 2015 announcement, preserved in the forum archive](https://forums.rs/en/380,381,183,65632749.html): resizing expands the world while retaining stone controls; clicking the selected inventory/chat tab can hide it. Use edge anchors and an active-tab toggle, not a centered app launcher.
- [Jagex's November 2024 mobile interface announcement](https://www.jagex.com/news/old-school-runescape-celebrates-six-year-mobile-anniversary-with-major-new-features-mobile-ui-update): side stones, shortcuts and collapsible chat keep gameplay in focus. Keep labels and existing I/J/M/C shortcuts; don't scatter controls or add a large permanent text panel.

The material and layout interpretation below is our design, not a claim that these sources prescribe it.

## Visual language

- Warm gray slate and dull leather-brown recesses. Two-tone hard borders describe carved edges. No gradients, blur, glow, translucent glass, drop shadows, rounded cards or animated hover movement.
- Pixelify Sans throughout, including labels and prose. It is already used by the authored game's cache and is distributed under the bundled SIL Open Font License. Do not substitute the shared client's Jagex fonts.
- Original integer-coordinate 16px sprites in AdventureHud.tsx, rendered as sharp SVG geometry. The seal, satchel, journal, folded route map, emote mask, growth badge, paper and chat icons are newly authored. No extracted RuneScape art.
- Original repeating slate and paper SVG textures in assets/. They add sparse grain without shading text or blurring edges. Texture dimensions stay small; avoid generated painted frames with baked-in text.
- Yellow labels and active quests, sage completed quests, clay unstarted quests. The authored status words remain available; color is supplementary.
- Paper is for spoken/read passages and nearby chat. Ink-blue choices signal the player's response. Stone is for the player's reusable kit and encounter controls.

## Layout and behavior

At desktop widths the kit is 288px wide, anchored at bottom right above six persistent stone tabs. Identity and location occupy the same right-hand column. Only one kit page is open. The satchel uses a four-column, 28-cell icon grid. Server-authored native item IDs drive the existing model-to-sprite renderer; names are tooltips and accessible labels rather than tile captions. Quantities greater than one appear in the upper-left corner. Equipment sits outside the grid. Overflow uses additional pages, so the layout does not impose a new gameplay carrying limit. Left-click or right-click opens the item's existing server-authored actions.

Dialogue and encounters use the bottom-left chat area, at most 592px wide. Chat is temporarily hidden during those exchanges. The rest of the world remains interactive. An open native context menu temporarily hides the React HUD so it cannot cover native actions.

At narrower widths the kit contracts to 260px. Below 650px dialogue and chat use the available width above the tabs; their tracker is hidden to prevent overlap. Short windows reduce panel height and keep content scrollable. No fake minimap is drawn: the authored world consists of discrete rooms, and Routes exposes the actual connected exits.

## Verification

The October 2026 pass was checked live at 1280×720 and in the 974px-wide editor with its toolbar inset: inventory, journal, selected-tab collapse, chat, dialogue, encounter controls and the native NPC menu. Client TypeScript, the production Vite build and existing encounter-presentation validation passed. The browser controls in this session did not expose mobile viewport resizing; the small-screen rules were reviewed but a physical-phone pass remains useful.

## Item sprites

The authored game's asset exporter derives centered, grounded item variants from the game's actual object meshes. A consistent 64-unit maximum extent and explicit inventory camera replace furniture placement offsets and default icon views. The meshes and colors are original assets; the existing software item renderer produces their 36×32 sprites. Blank grid cells have no action. Snapshot metadata carries native IDs, quantities and registered slot actions; the client never resolves items by their display names.

Verified on the saved local test character: icons render after reconnect, selecting the corrected record opens its exact Read action, and returning to carried items restores the grid. The 74 game tests, client metadata validation, both TypeScript projects and production build pass. Existing editor previews retain their exported snapshots until rebuilt.
