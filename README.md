# PF2e Character Creator

A guided, CRPG-style character creator, Pathbuilder importer, level-up screen and revision tool for Pathfinder 2e on Foundry VTT v14.

## What it does

Open a character sheet and click **Level Up** in the window header, or the small gold button beside
the level number. It glows when the character has enough XP. The wizard walks the player through:

1. **Overview**: everything gained at the new level.
2. **Hit Points**: class HP plus Constitution, including the extra HP when Constitution goes up.
3. **Class Features**: the class's new features, with full descriptions.
4. **Attribute Boosts** (levels 5, 10, 15, 20): pick 4 attributes. Partial boosts at +4 and higher are flagged. Supports the Gradual Attribute Boosts variant.
5. **Skill Increase**: pick a skill or Lore, capped at Expert (levels 2 to 6), Master (7 to 14) or Legendary (15 and up).
6. **New Trained Skill**: only appears if a boost raises Intelligence by a full +1.
7. **Feats**: one step per new slot (ancestry, class, skill, general, and Free Archetype if that variant is on). Each step has search, rarity filters, a skill filter (Stealth, Thievery…) and a trait filter, a **Hide locked** toggle, prerequisite badges (✓ met, ✗ not met, ? can't tell) and a full description pane. If the player planned a feat for this slot in the Build Planner, it's suggested at the top and picked for them when it's available.
8. **Spells**: for each prepared or spontaneous spellcasting entry:
   * Sorcerer, bard, oracle: new slots, plus one repertoire pick per new slot at that rank. Lower-rank spells can be added heightened.
   * Wizard: new slots, plus 2 spells for the spellbook.
   * Witch: new slots, plus 1 spell for the familiar.
   * Cleric, druid: new slots only. They prepare from their whole list.
   * Other entries, such as archetype casting: optional free picks.
9. **Review & Confirm**: a summary of every choice. Click a line to jump back and change it.

Nothing changes on the character until **Level Up** is pressed on the last step. Steps that aren't
finished show a ⚠, but the player can still level up and finish those choices on the sheet.

When the level-up is confirmed, the module:

* Sets the new level. The PF2e system then adds the new class features and raises current HP.
* Spends 1,000 XP, if that setting is on.
* Saves the boosts and the skill ranks.
* Puts each feat in its proper slot, such as `class-4`.
* Updates the spell slots and adds the new spells.
* Posts a summary to chat.

## Character creator

Click **Create Character** at the top of the Actors sidebar. Players who are allowed to create actors get a new blank
character they own. Players who aren't allowed are told to ask the GM: the GM makes a blank character, gives the player
ownership, and the player opens it. Blank sheets show a **Create Character** banner and header button.

The creator walks through:

1. **Name & Level**: pick any starting level from 1 to 20. Higher levels go through every choice up to that level in one pass.
2. **Ancestry, Heritage, Background, Class**: full descriptions, HP, Speed, boosts and key attribute shown for each. Heritages are filtered to the ancestry, plus versatile heritages.
3. **Attributes**: ancestry boosts (or the two-free-boost alternative, which drops the flaw), background boosts, key attribute, and the four free boosts at level 1, plus 5, 10, 15 and 20 if the starting level reaches them. Running totals at the top.
4. **Skills**: extra trained skills (class number plus Intelligence, plus one free pick for each skill the background and class both train) and every skill increase up to the starting level, with the Expert/Master/Legendary caps.
5. **Languages**: the ancestry's languages are given automatically. Pick extra ones: the ancestry's number plus Intelligence (and one more for each later full Intelligence increase). Languages from the ancestry's list and common languages are free; uncommon and rare ones need GM approval, using the GM's PF2e language rarity settings.
6. **Feats**: one step per slot for every level, using the same locks, prerequisite checks and GM approval as level-up.
7. **Spells**: cantrips and spells for the starting level. Sorcerers, summoners and witches pick their tradition. Repertoire casters pick one spell per slot; spellbook casters pick their starting spells plus 2 per level after 1st.
8. **Gear Shop**, then **Review & Create**.

Starting wealth is 15 gp at level 1, or the GM Core lump sum for higher levels (for example 270 gp at level 5). The **Gear Shop** step first asks whether the player takes their **class kit** or just the gold. Class kits are the quick equipment packages from Player Core (p. 268) and Player Core 2 (p. 277), each with its optional extras; the kit's price comes out of the starting gold. Classes without a package (for example the magus or kineticist) get the Adventurer's Pack. Then the player can spend what's left on weapons, armor, shields, gear and consumables up to their level. Whatever they don't spend becomes coins.

**Spell tradition.** Sorcerers, witches and summoners pick their bloodline, patron or eidolon on the Spells step, and the tradition follows from it. Players can't pick a different tradition. Where an option allows more than one (the draconic bloodline or a dragon eidolon), they choose only among those. The GM can set any tradition. If the player picks a different bloodline or patron when PF2e asks during creation, the module follows what is actually on the character.

**Spell limits.** Players can only pick as many cantrips and spells as their class allows at that level: one per slot for repertoire casters, and the spellbook, familiar or dirge count for the others.

While the character is being created, the PF2e system asks its own questions for choices inside class features and ancestries, such as a sorcerer's bloodline, a bard's muse or a cleric's doctrine. Answer those as they pop up.

Macro: `game.modules.get("pf2e-character-creator").api.create(actor)`

## Pathbuilder 2e import

On the creator's first step, click **Import from Pathbuilder**. In Pathbuilder, open the menu and choose
*Export → Export to Foundry VTT*, then paste the 6-digit number it shows, or paste the whole JSON.

The import fills in every step of the creator (ancestry, heritage, background, class, boosts, skills, feats,
spells, gear and coins) and opens the review screen. Nothing is written to the character until **Create Character**.

Anything that couldn't be matched is listed at the top of the review screen and on its own step, with that step left
open so the player can pick a replacement. That covers homebrew or renamed feats, spells and ancestries, lores that
don't come from the background, gear that isn't in the compendiums, and weapon or armor runes (only the base item is
added). Dual class, Gradual Attribute Boosts and archetype or innate spellcasting are noted but not imported.

## Revise Character

Picked the wrong feat or spell? Click **Revise** in the character sheet header. The left side lists every feat in a feat
slot and every spell in the class's spellcasting. Pick one, then pick its replacement from the same kind of slot: a
feat of the same type and level or lower, or a spell of the same rank (repertoire casters can take a lower-rank spell
heightened). Requirements are checked the same way as on level up.

* **Players** click **Send to GM**. The GM gets a whispered chat card listing every change, with **Approve** and **Deny**. Approving applies the changes on the spot.
* **The GM** clicks **Apply Changes**, and they happen straight away.

Ancestry, heritage, background and class can't be changed, and neither can feats granted by class features.
Uncommon and rare replacements can be picked but are flagged on the GM's card.

Macro: `game.modules.get("pf2e-character-creator").api.revise(actor)`

## Build Planner

Click **Plan Build** in the sheet header to plan every future level up to 20: attribute boosts (levels 5, 10, 15, 20),
skill increases, and feats (ancestry, class, skill, general, and Free Archetype if it's on). The plan is saved on the
character and is only a note: nothing is added until the character levels up. Then the wizard fills in the planned
boosts, skill increase and feats, and the player can still change them.

**Planned picks follow the same rules as levelling up.** Each one is checked against the character as planned at that
point: the current character plus every boost, skill increase and feat planned before it. Within a level, boosts and
the skill increase come first, so planning expert Stealth at level 7 unlocks level 7 feats that need expert Stealth.
* Requirements (skill ranks, attributes, other feats) must be met by then. Plan skill increases and boosts first.
* Dedication rule: no new dedication until two other feats of the current archetype are planned before it.
* Uncommon and rare feats need GM approval; the player can ask from the planner.
* A feat can't be planned more times than it can be taken. Skill increases respect the Expert/Master/Legendary caps.

If an earlier change breaks a later pick (say the dedication it depends on is removed), that pick is marked ⚠ with the
reason, and the wizard won't use it until it's fixed.

The same applies in the level-up wizard: the skill increase and boosts picked earlier in a level-up count straight away
for that level's feats.

Macro: `game.modules.get("pf2e-character-creator").api.plan(actor)`

## Requirements and GM approval

* **Uncommon and rare setting.** *Configure Settings → PF2e Character Creator → Players can pick uncommon and rare options*. Off (the default): uncommon and rare ancestries, heritages, backgrounds, feats, spells, gear and languages are locked until the GM approves them for that character. On: players can pick them freely.
* **Hide locked** is on by default in every list, so players only see what they can take. Untick it to see locked options and ask the GM for them.
* **Free Archetype.** The extra feat at 2nd level and every even level after can only be an archetype feat (GM Core): a dedication, or a feat from an archetype the character already has. The character's own class feats, and feats from archetypes they haven't joined, don't appear there. The multiclass dedication for the character's own class is left out too.
* **Locked options.** Uncommon and rare feats, spells and gear, and anything with requirements that aren't met, show a lock.
* **Dedications.** A character can't take a new dedication until they have two other feats from their current archetype (Player Core p. 215). Feats listed in the archetype count even when they're skill or general feats taken in other slots, such as Medic's Treat Condition. The list comes from the PF2e system's Archetypes journal. For homebrew archetypes, any feat that requires the dedication counts. Players can read them but can't pick them.
* **Asking for access.** A player can click **Ask the GM to unlock it**. This whispers the GM a chat card with **Approve** and **Deny** buttons. If the GM denies something and changes their mind, the card shows **Approve instead**. An approved unlock can be taken back with **Revoke**. Approving unlocks that option for that character only, and the player's open wizard updates straight away.
* **GM shortcuts.** When the GM opens the wizard on a character, locked options show **Unlock for this character** instead. Spell steps also show GM-only buttons to open another tradition's spell list for that character, for feats that give ongoing access.
* **Spell lists.** Players only see spells from their entry's own tradition, plus any traditions the GM opened. A spell that a feat grants once stays known, but it doesn't open the rest of that list.
* **Repertoire swap.** Bards, oracles, psychics, sorcerers and summoners can trade one known spell for another of the same rank when they level up.

## Install

1. Copy the whole `pf2e-character-creator` folder into your Foundry user data, at `Data/modules/pf2e-character-creator/`.
2. Restart Foundry, or go back to Setup. Then enable **PF2e Character Creator** under *Manage Modules* in your world.

Settings, under *Configure Settings → PF2e Character Creator*:

* Spend XP on level up
* Announce level ups in chat
* When to show the sheet button
* Whether to search homebrew and other modules' compendiums

Macro or API: `game.modules.get("pf2e-character-creator").api.open(actor)`

## Assumptions to verify in play (marked GUESS in the code)

* **Spell slot tables.** These are copied from the "Spells per Day" tables in the PF2e system's Classes journal, and cover every remastered caster: animist (both sides), bard, cleric, druid, magus, necromancer, oracle, psychic, sorcerer, summoner, witch and wizard. Only the *difference* between the old and new level is added, so extra slots from feats or curriculum slots are left alone.
* **Spells learned per level.** Repertoire casters (bard, oracle, psychic, sorcerer, summoner) learn one spell per new slot. A sorcerer's first spell at each new rank is their bloodline's sorcerous gift, which the wizard adds automatically. Wizard and magus add 2 spells to their spellbook, the witch's familiar learns 2, and the necromancer adds 2 to their dirge. Cleric, druid and the animist's own slots prepare from the whole list. Apparition spells come from the animist's apparitions.
* **The spellcasting entry the table applies to.** It's the first prepared or spontaneous entry that matches the class's casting type. If a character has two entries of that type, the wrong one could get the slots.
* **Prerequisite checks.** A requirement the module can read (skill ranks, saves, Perception, attribute values, feats by name) is enforced: if it isn't met, the option is locked. A requirement it can't read (deities, organisations, backstory) is allowed, with a "Story requirements" note so the player knows what they're signing up for.
* **Gradual Attribute Boosts.** The module gives one boost per level at levels 2–5, 7–10, 12–15 and 17–20, with no repeats inside a set.
* **Ancestry feat filter.** It uses the ancestry's "counts as" traits plus the heritage slug. Versatile heritages may need the full list. If something is missing, turn off "only show options I qualify for" or tell me.
* **Not covered yet.** These are left to the sheet:
  * the Attribute Apex at level 17 (ABP)
  * signature spells
  * retraining a repertoire spell on level up
  * the new language from Intelligence on level up
  * in the creator: deity
* **Gear quantities.** One purchase gives the compendium item as it comes. For example, arrows come in a batch of 10, priced for the batch (GUESS).
* **Eidolon traditions.** The summoner's eidolon list and traditions are typed into the module, because PF2e has no item for the eidolon type (GUESS).
* **Creator lore skills.** The background's Lore is expected to be added by the PF2e system when the background is created (GUESS).
* **Pathbuilder skill increases.** Pathbuilder only exports final ranks, so the import works out which level took each increase (lowest rank first). The end result matches; the order may differ from the original build (GUESS).
* **Pathbuilder feat slots.** Newer exports label each slot ("Skill Feat 2"); older ones only give the feat type and level, so a few feats may land in a different slot.
* **Language rarity.** Read from the PF2e system's language settings (common / uncommon / rare / secret / unavailable). Languages marked secret or unavailable are hidden (GUESS).
* **Skill filter.** A feat counts for a skill when its prerequisites name that skill. Feats that work with any skill (like Assurance) only show with no skill picked.
* **Creator tradition.** Sorcerers, summoners and witches choose a tradition in the creator before the system asks for the bloodline, eidolon or patron. Pick the one that matches.

## Files

* `module.json`: manifest. Requires Foundry 14 and the pf2e system.
* `scripts/main.js`: settings, sheet buttons, API.
* `scripts/plan.js`: works out what the next level grants.
* `scripts/wizard.js`: the wizard window (ApplicationV2 with Handlebars).
* `scripts/creator.js`: the character creator window and the code that builds the character.
* `scripts/pathbuilder.js`: reads a Pathbuilder export and fills the creator.
* `scripts/planner.js`: the Build Planner window and the saved plan.
* `scripts/revise.js`: the Revise Character window and the GM-approved changes.
* `scripts/apply.js`: writes the choices to the character.
* `scripts/data.js`: compendium indexes, slot tables, prerequisite checks.
* `templates/`, `styles/`, `lang/`: UI.

Built against PF2e system 8.7.2 (`v14-dev` branch, Foundry 14.371).

## Publishing through GitHub (manifest install)

1. Make the repository from the *contents* of this folder, so that `module.json` sits at the repository root.
2. Push it with GitHub Desktop.
3. On GitHub, go to **Releases → Draft a new release**, create a tag such as `v0.1.0`, and click **Publish**.
4. The workflow in `.github/workflows/release.yml` runs automatically, usually in about a minute. It sets the version, manifest and download URLs inside `module.json`, then attaches `module.json` and `module.zip` to the release.
5. In Foundry, go to **Install Module** and paste this manifest URL:
   `https://github.com/<your-name>/<repo>/releases/latest/download/module.json`

For later updates, push your changes and publish a new release with a higher tag, such as `v0.1.1`. Foundry will then offer the update.
