/**
 * Data helpers: compendium indexes, spell slot tables, prerequisite checks.
 */
export const MODULE_ID = "pf2e-character-creator";

export const ATTRIBUTES = ["str", "dex", "con", "int", "wis", "cha"];
export const RANK_LABELS = ["Untrained", "Trained", "Expert", "Master", "Legendary"];
export const RANK_WORDS = ["untrained", "trained", "expert", "master", "legendary"];

const FEAT_FIELDS = [
    "system.level.value",
    "system.category",
    "system.traits.value",
    "system.traits.rarity",
    "system.prerequisites.value",
    "system.maxTakable",
    "system.onlyLevel1",
    "system.slug",
    "system.actionType.value",
    "system.actions.value",
];

const SPELL_FIELDS = [
    "system.level.value",
    "system.traits.value",
    "system.traits.rarity",
    "system.traits.traditions",
    "system.slug",
];

/** The PF2e system's own packs that hold player options. Other system packs are skipped for speed. */
const SYSTEM_PACKS = { feat: ["pf2e.feats-srd"], spell: ["pf2e.spells-srd"] };

const cache = { feat: null, spell: null };

/** Which Item compendiums to search for a given document type */
function packsFor(type) {
    const includeOther = game.settings.get(MODULE_ID, "includeOtherPacks");
    return game.packs.filter((pack) => {
        if (pack.documentName !== "Item") return false;
        if (!pack.visible) return false;
        if (pack.metadata.packageType === "system") return SYSTEM_PACKS[type].includes(pack.collection);
        return includeOther;
    });
}

/** Load and normalise a compendium index of feats or spells. Cached for the session. */
export async function getIndex(type) {
    if (cache[type]) return cache[type];
    const fields = type === "feat" ? FEAT_FIELDS : SPELL_FIELDS;
    const results = [];
    const seen = new Set();
    for (const pack of packsFor(type)) {
        let index;
        try {
            index = await pack.getIndex({ fields });
        } catch (err) {
            console.warn(`${MODULE_ID} | Could not index ${pack.collection}`, err);
            continue;
        }
        for (const e of index) {
            if (e.type !== type) continue;
            const uuid = e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`;
            if (seen.has(uuid)) continue;
            seen.add(uuid);
            const sys = e.system ?? {};
            const traits = sys.traits?.value ?? [];
            const base = {
                uuid,
                name: e.name,
                img: e.img,
                level: Number(sys.level?.value ?? 0),
                traits,
                rarity: sys.traits?.rarity ?? "common",
                slug: sys.slug || e.name.slugify?.() || e.name.toLowerCase(),
                source: pack.metadata.label,
                search: `${e.name} ${traits.join(" ")}`.toLowerCase(),
            };
            if (type === "feat") {
                results.push({
                    ...base,
                    category: sys.category,
                    prerequisites: (sys.prerequisites?.value ?? []).map((p) => p.value).filter(Boolean),
                    maxTakable: sys.maxTakable === undefined ? 1 : sys.maxTakable,
                    onlyLevel1: !!sys.onlyLevel1,
                    actions: sys.actions?.value ?? null,
                    actionType: sys.actionType?.value ?? "passive",
                });
            } else {
                results.push({
                    ...base,
                    rank: base.level,
                    traditions: sys.traits?.traditions ?? [],
                    isCantrip: traits.includes("cantrip"),
                    isFocus: traits.includes("focus"),
                    isRitual: traits.includes("ritual"),
                });
            }
        }
    }
    results.sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
    cache[type] = results;
    return results;
}

export function clearIndexCache() {
    cache.feat = null;
    cache.spell = null;
}

/* -------------------------------------------- */
/*  Spell slot progression                      */
/* -------------------------------------------- */

/**
 * Spell slots per rank, by class. Taken from the "Spells per Day" tables in the PF2e system's
 * Classes journal (pf2e 8.7.2, all remastered). Only the *difference* between the old and new
 * level is applied, so extra slots from feats or the wizard's curriculum slot are left alone.
 *
 * A table gives slots when a rank unlocks (`newRank`, at level 2r-1), slots from the next level on
 * (`full`), the highest normal rank (`maxRank`), and any 10th-rank slots by level (`rank10`).
 */
const SLOT_TABLES = {
    // Cleric, druid, witch, wizard
    prep23: { newRank: 2, full: 3, maxRank: 9, rank10: { 19: 1, 20: 1 } },
    // Necromancer
    prep12r10: { newRank: 1, full: 2, maxRank: 9, rank10: { 19: 1, 20: 1 } },
    // Magus (no 10th rank)
    prep12: { newRank: 1, full: 2, maxRank: 9, rank10: {} },
    // Animist's own prepared slots (no 10th rank on this side)
    animist: { newRank: 1, full: 2, maxRank: 9, rank10: {} },
    // Bard
    spont23: { newRank: 2, full: 3, maxRank: 9, rank10: { 19: 1, 20: 1 } },
    // Sorcerer, oracle
    spont34: { newRank: 3, full: 4, maxRank: 9, rank10: { 19: 1, 20: 1 } },
    // Psychic (two 10th-rank slots at 20)
    psychic: { newRank: 1, full: 2, maxRank: 9, rank10: { 19: 1, 20: 2 } },
    // Summoner (no 10th rank)
    spont12: { newRank: 1, full: 2, maxRank: 9, rank10: {} },
};

/**
 * Animist apparition slots: 1 when a rank unlocks, rising to 2 at these levels.
 * Ranks 1-3 reach 2 at level 10, rank 4 at 11, rank 5 at 13, rank 6 at 15, rank 7 at 17, rank 8 at 19.
 */
const APPARITION_DOUBLE_AT = { 1: 10, 2: 10, 3: 10, 4: 11, 5: 13, 6: 15, 7: 17, 8: 19 };

/**
 * How each class casts. A class can have more than one spellcasting entry (the animist has two).
 *   category: which kind of spellcasting entry this applies to
 *   table:    slot table key
 *   learn:    "repertoire" (one spell per new slot), or a number of spells of any castable rank
 *   learnLabel: wording for prepared casters (spellbook, familiar, dirge)
 *   giftFirst: the first spell at each new rank is granted by a class feature (sorcerer bloodline)
 *   swap:     may swap one repertoire spell when levelling up
 */
export const CLASS_CASTING = {
    cleric: [{ category: "prepared", table: "prep23", learn: 0 }],
    druid: [{ category: "prepared", table: "prep23", learn: 0 }],
    wizard: [{ category: "prepared", table: "prep23", learn: 2, learnLabel: "spellbook" }],
    witch: [{ category: "prepared", table: "prep23", learn: 2, learnLabel: "familiar" }],
    magus: [{ category: "prepared", table: "prep12", learn: 2, learnLabel: "spellbook" }],
    necromancer: [{ category: "prepared", table: "prep12r10", learn: 2, learnLabel: "dirge" }],
    animist: [
        { category: "prepared", table: "animist", learn: 0 },
        { category: "spontaneous", table: "apparition", learn: 0, note: "apparition" },
    ],
    bard: [{ category: "spontaneous", table: "spont23", learn: "repertoire", swap: true }],
    sorcerer: [{ category: "spontaneous", table: "spont34", learn: "repertoire", giftFirst: true, swap: true }],
    oracle: [{ category: "spontaneous", table: "spont34", learn: "repertoire", swap: true }],
    psychic: [{ category: "spontaneous", table: "psychic", learn: "repertoire", swap: true }],
    summoner: [{ category: "spontaneous", table: "spont12", learn: "repertoire", swap: true }],
};

/** Base slot count for a table at a character level and spell rank */
export function baseSlots(tableKey, level, rank) {
    if (tableKey === "apparition") {
        if (rank === 10) return level >= 19 ? 1 : 0;
        const unlock = rank * 2 - 1;
        if (level < unlock) return 0;
        const doubleAt = APPARITION_DOUBLE_AT[rank];
        return doubleAt && level >= doubleAt ? 2 : 1;
    }
    const t = SLOT_TABLES[tableKey];
    if (!t) return 0;
    if (rank === 10) {
        let n = 0;
        for (const [lvl, count] of Object.entries(t.rank10)) if (level >= Number(lvl)) n = count;
        return n;
    }
    if (rank > t.maxRank) return 0;
    const unlock = rank * 2 - 1;
    if (level < unlock) return 0;
    return level === unlock ? t.newRank : t.full;
}

/* -------------------------------------------- */
/*  Prerequisite checking (best effort)         */
/* -------------------------------------------- */

/**
 * Check one prerequisite string. Returns true (met), false (not met) or null (couldn't tell).
 * GUESS: this is a heuristic that understands skill ranks, attribute modifiers, feats by name,
 * and a few common phrasings. Anything else shows as "check with your GM".
 */
export function checkPrerequisite(text, ctx) {
    const t = text.toLowerCase().replace(/\s+/g, " ").trim();

    // "trained in Athletics", "expert in Thievery or Stealth", "master in at least one skill"
    const rankMatch = t.match(/^(trained|expert|master|legendary) in (.+)$/);
    if (rankMatch) {
        const needed = RANK_WORDS.indexOf(rankMatch[1]);
        const target = rankMatch[2];
        if (/at least one skill/.test(target)) {
            return Object.values(ctx.skillRanks).some((r) => r >= needed);
        }
        const options = target.split(/,? or |, /).map((s) => s.trim());
        let known = false;
        for (const option of options) {
            const rank = ctx.lookupSkillRank(option);
            if (rank === null) continue;
            known = true;
            if (rank >= needed) return true;
        }
        return known ? false : null;
    }

    // "Strength +2", "Dexterity +3"
    const attrMatch = t.match(/^(strength|dexterity|constitution|intelligence|wisdom|charisma) \+?(\d)$/);
    if (attrMatch) {
        const key = attrMatch[1].slice(0, 3);
        return (ctx.attributes[key] ?? 0) >= Number(attrMatch[2]);
    }

    // A feat or feature the character already has (or picked earlier in this wizard)
    const stripped = t.replace(/ feat$/, "").replace(/^the /, "");
    if (ctx.featNames.has(stripped)) return true;
    if (ctx.allFeatNames.has(stripped)) return false;

    return null;
}

/* -------------------------------------------- */
/*  GM access grants                            */
/* -------------------------------------------- */

/** Unlock one feat or spell (by UUID) for a character. GM only. */
/**
 * GM world setting: when on, players can pick uncommon and rare options (ancestries, heritages,
 * backgrounds, feats, spells, gear, languages) without asking. When off, those need GM approval.
 */
export function rarityAllowed() {
    try {
        return !!game.settings.get(MODULE_ID, "allowUncommon");
    } catch {
        return false;
    }
}

export async function grantAccess(actor, uuid) {
    const current = new Set(actor.getFlag(MODULE_ID, "unlocked") ?? []);
    if (current.has(uuid)) return;
    current.add(uuid);
    await actor.setFlag(MODULE_ID, "unlocked", [...current]);
}

/** Take back a GM unlock for a character. GM only. */
export async function revokeAccess(actor, uuid) {
    const current = new Set(actor.getFlag(MODULE_ID, "unlocked") ?? []);
    if (!current.delete(uuid)) return;
    await actor.setFlag(MODULE_ID, "unlocked", [...current]);
}

/* -------------------------------------------- */
/*  Character creation data                     */
/* -------------------------------------------- */

const ABC_FIELDS = {
    ancestry: ["system.traits", "system.hp", "system.size", "system.speed", "system.boosts", "system.flaws", "system.vision", "system.slug"],
    heritage: ["system.traits", "system.ancestry", "system.slug"],
    background: ["system.traits", "system.boosts", "system.trainedSkills", "system.slug"],
    class: ["system.traits", "system.hp", "system.keyAbility", "system.trainedSkills", "system.spellcasting", "system.slug"],
};
const ABC_PACKS = { ancestry: "pf2e.ancestries", heritage: "pf2e.heritages", background: "pf2e.backgrounds", class: "pf2e.classes" };
const abcCache = {};

/** Index of ancestries, heritages, backgrounds or classes, including homebrew packs if allowed */
export async function getAbcIndex(type) {
    if (abcCache[type]) return abcCache[type];
    const includeOther = game.settings.get(MODULE_ID, "includeOtherPacks");
    const packs = game.packs.filter(
        (p) =>
            p.documentName === "Item" &&
            p.visible &&
            (p.collection === ABC_PACKS[type] || (includeOther && p.metadata.packageType !== "system")),
    );
    const results = [];
    for (const pack of packs) {
        let index;
        try {
            index = await pack.getIndex({ fields: ABC_FIELDS[type] });
        } catch (err) {
            console.warn(`${MODULE_ID} | Could not index ${pack.collection}`, err);
            continue;
        }
        for (const e of index) {
            if (e.type !== type) continue;
            const sys = e.system ?? {};
            results.push({
                uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`,
                name: e.name,
                img: e.img,
                slug: sys.slug || e.name.slugify(),
                rarity: sys.traits?.rarity ?? "common",
                traits: sys.traits?.value ?? [],
                system: sys,
                search: `${e.name} ${(sys.traits?.value ?? []).join(" ")}`.toLowerCase(),
            });
        }
    }
    results.sort((a, b) => a.name.localeCompare(b.name));
    abcCache[type] = results;
    return results;
}

/** Spell tradition for each casting class. null = chosen by a class feature (bloodline, patron, eidolon). */
export const CLASS_TRADITION = {
    animist: "divine",
    bard: "occult",
    cleric: "divine",
    druid: "primal",
    magus: "arcane",
    necromancer: "occult",
    oracle: "divine",
    psychic: "occult",
    sorcerer: null,
    summoner: null,
    witch: null,
    wizard: "arcane",
};

/**
 * Spells a new level-1 caster chooses, from each class's spellcasting/repertoire feature.
 * cantrips: cantrips to learn; first: 1st-rank spells to learn (spellbook-style classes);
 * prepCantrips: cantrips they can prepare each day (slot0).
 */
export const STARTING_SPELLS = {
    wizard: { cantrips: 10, first: 5, prepCantrips: 5 },
    witch: { cantrips: 10, first: 5, prepCantrips: 5 },
    magus: { cantrips: 8, first: 5, prepCantrips: 5 },
    necromancer: { cantrips: 8, first: 4, prepCantrips: 5, autoSpells: ["harm"] },
    cleric: { cantrips: 0, first: 0, prepCantrips: 5 },
    druid: { cantrips: 0, first: 0, prepCantrips: 5 },
    animist: { cantrips: 0, first: 0, prepCantrips: 2 },
    bard: { cantrips: 5 },
    oracle: { cantrips: 5 },
    sorcerer: { cantrips: 4 },
    psychic: { cantrips: 3 },
    summoner: { cantrips: 5 },
};

/** GM Core "Character Wealth" lump sums (gp), for characters starting above level 1 */
export const STARTING_WEALTH = [0, 15, 30, 75, 140, 270, 450, 720, 1100, 1600, 2300, 3200, 4500, 6400, 9300, 13500, 20000, 30000, 45000, 69000, 112000];

/* -------------------------------------------- */
/*  Archetype dedications                       */
/* -------------------------------------------- */

const keyOf = (name) => String(name ?? "").toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
const idOf = (uuid) => String(uuid ?? "").split(".").pop();
let archetypeMap = null;

/**
 * Which feats belong to which archetype, read from the PF2e "Archetypes" journal.
 * Each archetype page links its dedication and every feat in it, including skill feats and
 * "additional feats" from other sources. Returns Map<dedication name key, Set<feat name key or id>>.
 */
export async function getArchetypeMap() {
    if (archetypeMap) return archetypeMap;
    archetypeMap = new Map();
    try {
        const pack = game.packs.get("pf2e.journals");
        const index = pack ? await pack.getIndex() : [];
        const entry = index.find?.((e) => e.name === "Archetypes");
        const journal = entry ? await pack.getDocument(entry._id) : null;
        for (const page of journal?.pages ?? []) {
            const html = page.text?.content ?? "";
            const members = new Set();
            let dedication = null;
            for (const m of html.matchAll(/@(?:UUID|Embed)\[Compendium\.pf2e\.feats-srd\.Item\.([^\]\s]+)[^\]]*\]/g)) {
                const ref = m[1];
                members.add(keyOf(ref));
                members.add(ref);
                if (!dedication && /dedication/i.test(ref)) dedication = keyOf(ref);
            }
            // Pages are named after the archetype ("Medic"); the dedication is "Medic Dedication"
            const pageKey = keyOf(`${page.name} Dedication`);
            if (members.size) {
                archetypeMap.set(pageKey, members);
                if (dedication && dedication !== pageKey) archetypeMap.set(dedication, members);
            }
        }
    } catch (err) {
        console.warn(`${MODULE_ID} | Could not read the Archetypes journal; falling back to prerequisites`, err);
    }
    return archetypeMap;
}

/**
 * The dedication still waiting to be completed, if any.
 * Player Core p. 215: you can't select another dedication feat until you have taken two other feats
 * from your current archetype. Skill feats and "additional feats" listed in the archetype count.
 * @param {Array<{name, uuid, traits, prerequisites}>} taken  feats the character has (or picked earlier)
 * @param {Map} map  from getArchetypeMap()
 * @returns {{name: string, count: number} | null}
 */
export function openDedication(taken, map) {
    const dedications = taken.filter((f) => (f.traits ?? []).includes("dedication"));
    for (const ded of dedications) {
        const members = map?.get(keyOf(ded.name));
        const dedKey = keyOf(ded.name);
        const count = taken.filter((f) => {
            if (f === ded || keyOf(f.name) === dedKey) return false;
            if (members && (members.has(keyOf(f.name)) || members.has(idOf(f.uuid)))) return true;
            // Homebrew or unlisted archetypes: a feat that requires this dedication belongs to it
            return (f.prerequisites ?? []).some((p) => keyOf(p).includes(dedKey));
        }).length;
        if (count < 2) return { name: ded.name, count };
    }
    return null;
}

/**
 * Which feats count as archetype feats for this character (Free Archetype slots, and archetype
 * feats taken in class slots). GM Core, Free Archetype: the extra slot can only hold archetype feats.
 *  - dedications (but not the multiclass dedication of the character's own class)
 *  - follow-up feats of an archetype whose dedication the character already has
 *  - never the character's own class feats
 */
export function archetypeFeatFilter({ classSlug, className, taken = [], archMap }) {
    const dedications = taken.filter((f) => (f.traits ?? []).includes("dedication"));
    const dedKeys = dedications.map((d) => keyOf(d.name));
    const ownMulticlass = className ? keyOf(`${className} Dedication`) : null;
    return (f) => {
        const traits = f.traits ?? [];
        if (f.category !== "class" && f.category !== "skill") return false;
        if (!traits.includes("archetype") && !traits.includes("dedication")) return false;
        if (classSlug && traits.includes(classSlug)) return false;
        if (traits.includes("dedication")) return keyOf(f.name) !== ownMulticlass;
        return dedKeys.some((key) => {
            const members = archMap?.get(key);
            if (members && (members.has(keyOf(f.name)) || members.has(idOf(f.uuid)))) return true;
            return (f.prerequisites ?? []).some((p) => keyOf(p).includes(key));
        });
    };
}

/** Prerequisite-style row that locks a dedication while another one is unfinished */
export function dedicationBlock(open) {
    return { text: game.i18n.format("PF2ECC.Lock.Dedication", { name: open.name, count: open.count }), state: "unmet" };
}

/* -------------------------------------------- */
/*  Gear                                        */
/* -------------------------------------------- */

const GEAR_TYPES = ["weapon", "armor", "shield", "equipment", "consumable", "backpack", "treasure"];
let gearCache = null;

/** Price in copper from a PF2e price object ({ value: { pp, gp, sp, cp }, per }) */
export function priceInCopper(price) {
    const v = price?.value ?? {};
    return (v.pp ?? 0) * 1000 + (v.gp ?? 0) * 100 + (v.sp ?? 0) * 10 + (v.cp ?? 0);
}

/** "1 gp 5 sp" from copper */
export function formatCopper(cp) {
    const parts = [];
    const gp = Math.floor(cp / 100);
    const sp = Math.floor((cp % 100) / 10);
    const c = cp % 10;
    if (gp) parts.push(`${gp.toLocaleString()} gp`);
    if (sp) parts.push(`${sp} sp`);
    if (c || !parts.length) parts.push(`${c} cp`);
    return parts.join(" ");
}

/** Buyable gear from the PF2e equipment compendium (plus homebrew packs if allowed) */
export async function getGearIndex() {
    if (gearCache) return gearCache;
    const includeOther = game.settings.get(MODULE_ID, "includeOtherPacks");
    const packs = game.packs.filter(
        (p) => p.documentName === "Item" && p.visible && (p.collection === "pf2e.equipment-srd" || (includeOther && p.metadata.packageType !== "system")),
    );
    const results = [];
    for (const pack of packs) {
        try {
            const index = await pack.getIndex({ fields: ["system.price", "system.level.value", "system.traits", "system.quantity"] });
            for (const e of index) {
                if (!GEAR_TYPES.includes(e.type)) continue;
                const sys = e.system ?? {};
                results.push({
                    uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`,
                    name: e.name,
                    img: e.img,
                    type: e.type,
                    level: Number(sys.level?.value ?? 0),
                    rarity: sys.traits?.rarity ?? "common",
                    traits: sys.traits?.value ?? [],
                    cost: priceInCopper(sys.price),
                    per: sys.price?.per ?? 1,
                    search: `${e.name} ${(sys.traits?.value ?? []).join(" ")}`.toLowerCase(),
                });
            }
        } catch (err) {
            console.warn(`${MODULE_ID} | Could not index ${pack.collection}`, err);
        }
    }
    results.sort((a, b) => a.name.localeCompare(b.name));
    gearCache = results;
    return results;
}

/* -------------------------------------------- */
/*  Tradition from bloodline / patron / eidolon */
/* -------------------------------------------- */

const TRADITIONS = ["arcane", "divine", "occult", "primal"];

/**
 * GUESS: summoner eidolon types and their traditions (Player Core 2 / Secrets of Magic).
 * PF2e has no class-feature item for the eidolon type, so the creator offers this list instead.
 */
export const EIDOLONS = [
    { name: "Angel", traditions: ["divine"] },
    { name: "Anger Phantom", traditions: ["occult"] },
    { name: "Beast", traditions: ["primal"] },
    { name: "Construct", traditions: ["arcane"] },
    { name: "Demon", traditions: ["divine"] },
    { name: "Devotion Phantom", traditions: ["occult"] },
    { name: "Dragon", traditions: ["arcane", "divine", "occult", "primal"] },
    { name: "Elemental", traditions: ["primal"] },
    { name: "Fey", traditions: ["primal"] },
    { name: "Plant", traditions: ["primal"] },
    { name: "Psychopomp", traditions: ["divine"] },
    { name: "Undead", traditions: ["divine"] },
];

/** Classes whose tradition comes from a choice inside the class */
export const SUBCLASS = {
    sorcerer: { tag: "sorcerer-bloodline", label: "PF2ECC.Create.Sub.sorcerer" },
    witch: { tag: "witch-patron", label: "PF2ECC.Create.Sub.witch" },
    summoner: { eidolons: true, label: "PF2ECC.Create.Sub.summoner" },
};

/**
 * Traditions a bloodline or patron allows, read from its rules or description.
 * A witch patron sets system.proficiencies.aliases.witch; a bloodline says "Tradition arcane",
 * or "variable" with a choice (draconic), whose options carry a tradition each.
 */
export function traditionsFromFeature(sys) {
    const found = new Set();
    for (const rule of sys?.rules ?? []) {
        if (rule.key === "ActiveEffectLike" && /proficiencies\.aliases/.test(rule.path ?? "") && TRADITIONS.includes(rule.value)) found.add(rule.value);
        if (rule.key === "ChoiceSet" && Array.isArray(rule.choices)) {
            for (const ch of rule.choices) if (TRADITIONS.includes(ch?.value?.tradition)) found.add(ch.value.tradition);
        }
    }
    if (!found.size) {
        const text = String(sys?.description?.value ?? "").replace(/<[^>]+>/g, " ");
        const m = text.match(/(?:Tradition|Spell List)\s*:?\s*(arcane|divine|occult|primal)/i);
        if (m) found.add(m[1].toLowerCase());
    }
    return [...found];
}

const subCache = {};
/** Bloodlines or patrons from the class features compendium (and homebrew packs if allowed) */
export async function getSubclassIndex(tag) {
    if (subCache[tag]) return subCache[tag];
    const includeOther = game.settings.get(MODULE_ID, "includeOtherPacks");
    const packs = game.packs.filter(
        (p) => p.documentName === "Item" && p.visible && (p.collection === "pf2e.classfeatures" || (includeOther && p.metadata.packageType !== "system")),
    );
    const out = [];
    for (const pack of packs) {
        try {
            const index = await pack.getIndex({ fields: ["system.traits", "system.rules", "system.description.value"] });
            for (const e of index) {
                if (!(e.system?.traits?.otherTags ?? []).includes(tag)) continue;
                out.push({ uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`, name: e.name, traditions: traditionsFromFeature(e.system) });
            }
        } catch (err) {
            console.warn(`${MODULE_ID} | Could not index ${pack.collection}`, err);
        }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    subCache[tag] = out;
    return out;
}

/* -------------------------------------------- */
/*  Feat filters (skill, trait)                 */
/* -------------------------------------------- */

const HIDDEN_TRAITS = new Set(["common", "uncommon", "rare", "unique", "general", "skill"]);

/** Does a feat row belong to this skill? True when its prerequisites or traits name the skill. */
function matchesSkill(r, skill) {
    const text = `${(r.prerequisites ?? []).join(" ")} ${(r.traits ?? []).join(" ")}`.toLowerCase();
    return new RegExp(`\\b(${skill.label.toLowerCase()}|${skill.slug})\\b`).test(text);
}

/**
 * Narrow feat rows by the chosen filters, and build the options for the filter dropdowns.
 * Skill (Stealth, Thievery, ...) matches a feat whose prerequisites or traits mention that skill.
 * Only skills and traits that appear in the current list are offered.
 */
export function applyFeatFilters(rows, filters = {}) {
    const traits = new Set();
    for (const r of rows) for (const t of r.traits ?? []) if (!HIDDEN_TRAITS.has(t)) traits.add(t);
    const skills = Object.entries(CONFIG.PF2E.skills)
        .map(([slug, data]) => ({ slug, label: game.i18n.localize(data.label ?? data) }))
        .filter((s) => s.slug === filters.skill || rows.some((r) => matchesSkill(r, s)));
    const skill = skills.find((s) => s.slug === filters.skill);
    const out = rows.filter((r) => {
        if (filters.trait && !(r.traits ?? []).includes(filters.trait)) return false;
        if (skill && !matchesSkill(r, skill)) return false;
        return true;
    });
    const traitLabel = (t) => game.i18n.localize(CONFIG.PF2E.featTraits?.[t] ?? CONFIG.PF2E.actionTraits?.[t] ?? t);
    return {
        rows: out,
        filters: {
            traits: [...traits].map((t) => ({ value: t, label: traitLabel(t), selected: t === filters.trait })).sort((a, b) => a.label.localeCompare(b.label)),
            skills: skills.map((s) => ({ value: s.slug, label: s.label, selected: s.slug === filters.skill })).sort((a, b) => a.label.localeCompare(b.label)),
            active: !!(filters.trait || filters.skill),
        },
    };
}
