# Poker Now Seat Stats

See live player stats at Poker Now tables, look up players from saved hands, and export one Hand2Note 4 (H2N4) text file per table. Chrome stores your saved hands and stats locally.

## Install in Chrome

1. Download and unzip the project.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Click **Poker Now Seat Stats** in the Chrome toolbar. Choose a history folder if you want to export or import hands.

## Use the HUD

Open or create a Poker Now table. The HUD works when you're seated or spectating. With **Log hands** on, the extension saves hands that finish while the table is open and Poker Now makes the log available. This includes a hand already in progress when you arrive. Two tabs on the same table share one capture session.

**Show HUD** controls whether the badges appear. You can hide them and keep logging hands. Drag a badge by its username row to move it. Use **+** to see the full stats and **−** to collapse it. The extension remembers each badge's position and expanded state for that table.

## Look up a player

Open the extension and type all or part of a Poker Now username in **Player search**. Select a match to see its recorded game and table-size splits, from most hands to fewest. Search ignores capitalization, while stats for usernames such as `James` and `james` stay separate.

Hands are grouped by game type and by how many players were dealt in (**HU**, **3–6max**, or **7–10max**). The badge header shows the split it is displaying. The number in parentheses counts the hands that contributed to the player's stats for that split.

## Import and manage hand histories

### Import earlier hands

1. Download the JSON from Poker Now's **Replayer**.
2. Put the file in **Poker Now Seat Stats → JSON Inbox** inside your selected history folder.
3. Leave Chrome running for the next background check, usually within a minute, or click **Sync histories** to import immediately.

You can rename the JSON before dropping it in the inbox. Imports work with **Log hands** off and all Poker Now tabs closed. The extension skips an in-progress hand and counts overlaps with live capture only once. It removes the JSON after saving the hands in Chrome and writing the H2N4 file. If an import fails, the JSON stays in the inbox and the error appears in settings.

### Manage saved histories

The extension saves per-table text files in **Poker Now Seat Stats** inside the folder you chose. A new file starts out as `PokerNow-<table-id>.txt`. You can rename or delete a managed file in **Saved table histories** or directly in the folder. The change syncs both ways, and deleting a history removes those hands from the HUD stats. If live logging continues at that table, a later hand can start a fresh history.

If Chrome asks for folder access again, open the extension settings and click **Restore folder access**. H2N4 exports use a PokerStars-style header and Poker Now chip amounts. Card and action details depend on what Poker Now makes available. Hand2Note 4 desktop import and tournament exports are unverified.

## What the stats mean

A dash means the player had no recorded opportunities for that stat. Hands with missing actions or unclear payouts can still appear in the history while contributing no stats.

- **VPIP** is how often the player voluntarily put chips in preflop. **PFR** is how often they raised preflop.
- **3B** and **4B** show how often the player made the first or second full preflop reraise when they had the opportunity. **SQZ** shows how often they 3-bet after an opener and a cold caller.
- **Fold 3B** is how often the opener folded directly to a 3-bet. Results are split by position against the 3-bettor.
- **WTSD** is how often a player who saw the flop went to showdown. **WWSF** is how often they won after seeing the flop. **WSD** is how often they won at showdown. Winning part of a split pot counts as a win.
- **Flop C-Bet** tracks whether the final preflop raiser bet at their first opportunity on an unopened flop. **Fold C-Bet** tracks direct folds by preflop callers. Both are split by position (**IP** or **OOP**) and pot type (**SRP** for a single-raised pot and **3BP** for a 3-bet pot).
