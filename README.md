# poker-now-hud

A local Chrome extension for Poker Now tables. It shows player stats below each seat, lets you look up saved players, and exports one Hand2Note 4 (H2N4) text file per table. Chrome stores saved hands and cumulative stats in the extension's IndexedDB.

## Install

1. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose this repository folder.
3. Click **Poker Now Seat Stats** in the Chrome toolbar to open settings. Choose a history folder to enable text exports and JSON imports.
4. Open or create a Poker Now table. The HUD works when seated or spectating.

After updating the checkout, reload the extension at `chrome://extensions` and refresh any open Poker Now tables.

## Live HUD

**Log hands** pauses or resumes capture. **Show HUD** controls table badges independently, so hands can still be logged and exported with the HUD hidden.

While the table is open and **Log hands** is on, the extension saves hands that finish during your visit, including a hand already in progress when you arrive. Capture depends on Poker Now making the table log available. Extra tabs for the same table share the same visit. Closing the last tab ends the visit.

Each badge starts compact. Drag its username row to move it and use the plus or minus button to expand or collapse it. Positions and expanded states are saved per player on each table.

## Statistics

Use **Player search** in the extension settings to look up a saved username. The results show every game type and table size with recorded hands, ordered by the largest sample. The search matches partial names without regard to case. Each spelling keeps its own stats.

Rates are events divided by opportunities. A dash means no qualifying opportunities have been recorded. The number in parentheses counts the hands that contributed to that player's stats in the displayed split.

- **VPIP** measures hands with a voluntary preflop wager. **PFR** measures hands with a preflop price increase. Forced posts are excluded as wagers. Bomb pots without preflop decisions are excluded from these rates.
- **3B** and **4B** count the first and second full preflop reraises respectively, divided by opportunities to make that full reraise. Short all-ins can change the price, but only full raises advance the count. **SQZ** is a 3-bet after an opener and at least one cold caller, divided by opportunities to make that squeeze.
- **Fold 3B** counts only the opener's direct response to the 3-bet. IP/OOP is relative to the 3-bettor's postflop position. A cold fold or a response after a 4-bet is outside this sample.
- **WTSD** measures how often a player who saw the flop reached showdown. **WWSF** measures how often they won after seeing the flop. **WSD** measures how often they won at showdown. A positive share of a pot counts as a win, including split pots.
- **Flop C-Bet** counts the final preflop aggressor's first flop decision when able to bet into an unopened street. IP means last to act among flop players with chips to bet. **Fold C-Bet** samples preflop callers responding directly to that bet. Its position is relative to the bettor. Both split into single-raised and exactly 3-bet pots.
- A missing button position leaves position splits blank. Fixed-limit, bomb-pot and unresolved short-raise lines stay out of the relevant raise or c-bet splits. Incomplete actions, unclear results and unbalanced payouts stay out of the HUD sample.

Historical hands stay grouped by players dealt in (HU, 3–6max or 7–10max) and game variant. The badge header identifies the current bucket. The HUD selects it from the occupied seats that are not sitting out and the displayed game type, falling back to the latest recognized log game type if the page does not show one. Names are matched case-sensitively across tables. A username shared by multiple seats in the same hand is omitted for that hand. See [Upswing's HUD definitions](https://upswingpoker.com/poker-hud-stats/) and [4-bet definition](https://upswingpoker.com/glossary/4-bet/).

Run the hand and Replayer fixtures with Node.js using `node --test`.

## Hand histories

The extension writes H2N4 exports in the **Poker Now Seat Stats** subfolder of the folder you choose. Each table starts with a file named `PokerNow-<table-id>.txt`. The **Saved table histories** list shows the current filename. Renaming or deleting a managed file in either settings or the folder syncs the change to the other. Deleting a history also removes its contribution to HUD stats. If the table is still open and logging is on, a later hand can start a fresh history.

To import earlier hands, download the JSON from Poker Now's Replayer and put it in **Poker Now Seat Stats / JSON Inbox**. Imports work with **Log hands** off. The importer skips a hand still in progress and counts each completed hand once per table, including overlaps with live capture. After saving the hands in Chrome and writing the H2N4 export, it removes the JSON. A file that cannot be processed stays in the inbox, with the error shown in settings.

The extension checks the folder and inbox about once a minute while Chrome is running. Use **Sync histories** to check immediately. If Chrome asks for folder access after a restart, open settings to restore it.

Exports use a PokerStars-style header with H2N4 metadata. Amounts represent Poker Now chips. Card and action details depend on what Poker Now makes available. Hand2Note 4 desktop import and tournament exports are unverified.
