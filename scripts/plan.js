/**
 * Works out everything a character gains when moving from their current level to the next one.
 * The result is a static "plan"; the wizard turns it into steps using the player's choices.
 */
import { CLASS_CASTING, baseSlots } from "./data.js";

const BOOST_LEVELS = [5, 10, 15, 20];

export function buildPlan(actor) {
    const from = actor.level;
    const to = from + 1;
    const cls = actor.class;
    const classSlug = cls ? (cls.slug ?? cls.name.slugify()) : null;
    const variants = game.pf2e?.settings?.variants ?? {};

    const plan = {
        from,
        to,
        classSlug,
        className: cls?.name ?? game.i18n.localize("PF2ECC.NoClass"),
        hpPerLevel: cls?.system.hp ?? 0,
    };

    /* Class features gained at exactly the new level */
    plan.features = cls
        ? Object.values(cls.system.items ?? {})
              .filter((f) => f.level === to)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((f) => ({ uuid: f.uuid, name: f.name, img: f.img, level: f.level }))
        : [];

    /* Attribute boosts */
    const buildAttrs = actor.system.build?.attributes;
    const manual = !!buildAttrs?.manual;
    const gradual = !!variants.gab;
    let bucket = null;
    let count = 0;
    if (!manual) {
        if (gradual) {
            // GUESS: Gradual Attribute Boosts hand out one boost per level from 2-5, 7-10, 12-15, 17-20,
            // each going into the set of the next multiple of 5.
            const candidate = Math.ceil(to / 5) * 5;
            if (to >= 2 && candidate <= 20 && to >= candidate - 3) bucket = candidate;
            if (bucket) count = 1;
        } else if (BOOST_LEVELS.includes(to)) {
            bucket = to;
            count = 4;
        }
    }
    const existing = bucket ? [...(actor._source.system.build?.attributes?.boosts?.[bucket] ?? [])] : [];
    if (bucket && gradual) count = Math.min(count, Math.max(0, 4 - existing.length));
    if (bucket && !gradual && existing.length >= 4) count = 0; // Already chosen (e.g. re-levelling)
    plan.boosts = { bucket, count, existing, gradual, manual };

    /* Skill increases */
    const increaseLevels = cls?.system.skillIncreaseLevels?.value ?? [];
    plan.skillIncrease = increaseLevels.includes(to) ? 1 : 0;
    plan.maxSkillRank = to >= 15 ? 4 : to >= 7 ? 3 : 2;

    /* Feat slots opened at the new level */
    plan.featSlots = [];
    const granted = cls?.grantedFeatSlots ?? {};
    const groups = ["ancestry", "class", "skill", "general"];
    for (const groupId of groups) {
        const levels = (granted[groupId] ?? []).map((s) => (typeof s === "number" ? s : s.level));
        if (levels.includes(to)) plan.featSlots.push({ groupId, slotId: `${groupId}-${to}`, level: to });
    }
    if (variants.fa && to % 2 === 0) {
        plan.featSlots.push({ groupId: "archetype", slotId: `archetype-${to}`, level: to });
    }
    // Skip slots that already hold a feat (for example after levelling down and back up)
    plan.featSlots = plan.featSlots.filter(
        (slot) => !actor.itemTypes.feat.some((f) => f.system.location === slot.slotId),
    );

    /* Ancestry traits used to filter ancestry feats */
    const countsAs = actor.system.details.ancestry?.countsAs ?? [];
    plan.ancestryTraits = Array.from(
        new Set([...countsAs, actor.ancestry?.slug, actor.heritage?.slug].filter(Boolean)),
    );

    /* Spellcasting */
    const specs = CLASS_CASTING[classSlug] ?? [];
    const entries = actor.itemTypes.spellcastingEntry.filter(
        (e) => ["prepared", "spontaneous"].includes(e.system.prepared?.value) && e.system.tradition?.value,
    );
    // Match each of the class's casting specs to the first unused entry of the same kind.
    // GUESS: a character's class entry is the first prepared/spontaneous entry of that kind;
    // archetype entries are normally added later, so they come second.
    const specFor = new Map();
    for (const spec of specs) {
        const entry = entries.find((e) => e.system.prepared.value === spec.category && !specFor.has(e));
        if (entry) specFor.set(entry, spec);
    }

    plan.spellEntries = entries.map((entry) => {
        const category = entry.system.prepared.value;
        const spec = specFor.get(entry) ?? null;
        const slots = entry.system.slots ?? {};
        const slotChanges = [];
        if (spec) {
            for (let rank = 1; rank <= 10; rank++) {
                const delta = baseSlots(spec.table, to, rank) - baseSlots(spec.table, from, rank);
                if (delta <= 0) continue;
                const current = Number(slots[`slot${rank}`]?.max ?? 0);
                const isNewRank = baseSlots(spec.table, from, rank) === 0;
                slotChanges.push({ rank, from: current, to: current + delta, delta, isNewRank });
            }
        }

        // Highest spell rank castable after the level up
        let maxRank = 0;
        for (let rank = 1; rank <= 10; rank++) {
            const change = slotChanges.find((c) => c.rank === rank);
            const max = change ? change.to : Number(slots[`slot${rank}`]?.max ?? 0);
            if (max > 0) maxRank = rank;
        }

        // How many new spells to learn, and at which ranks
        let picksByRank = null; // repertoire casters: { rank: count }
        let learnAny = 0; // spellbook-style casters: count of any castable rank
        let giftRanks = [];
        const gifts = [];
        if (spec?.learn === "repertoire") {
            picksByRank = {};
            for (const c of slotChanges) {
                let n = c.delta;
                // Sorcerer: the first spell of a new rank is the bloodline's sorcerous gift, granted automatically
                if (spec.giftFirst && c.isNewRank && c.rank <= 9) {
                    n -= 1;
                    giftRanks.push(c.rank);
                    const uuid = sorcerousGifts(actor)[c.rank];
                    if (uuid) gifts.push({ rank: c.rank, uuid });
                }
                if (n > 0) picksByRank[c.rank] = n;
            }
        } else if (typeof spec?.learn === "number") {
            learnAny = spec.learn;
        }

        return {
            entryId: entry.id,
            name: entry.name,
            category,
            tradition: entry.system.tradition.value,
            isPrimary: !!spec,
            optional: !spec,
            slotChanges,
            maxRank,
            picksByRank,
            learnAny,
            learnLabel: spec?.learnLabel ?? null,
            note: spec?.note ?? null,
            giftRanks,
            gifts,
            canSwap: !!spec?.swap,
        };
    });
    // Only show a spell step when something happens, or for secondary entries the player may want to update
    plan.spellEntries = plan.spellEntries.filter(
        (e) => e.optional || e.slotChanges.length || e.learnAny || (e.picksByRank && Object.keys(e.picksByRank).length),
    );

    return plan;
}

/**
 * Read the sorcerer's bloodline feature for its "Granted Spells" list (the sorcerous gifts),
 * returning { rank: uuid }. GUESS: the PF2e bloodline descriptions list these as
 * "1st: @UUID[...]", "2nd: @UUID[...]" and so on; the system doesn't grant them automatically.
 */
export function sorcerousGifts(actor) {
    const bloodline = actor.itemTypes.feat.find((f) => (f.slug ?? "").startsWith("bloodline-"));
    if (!bloodline) return {};
    const text = (bloodline.system.description?.value ?? "").replace(/<[^>]+>/g, " ");
    // Remaster bloodlines call it "Sorcerous Gifts"; older ones "Granted Spells"
    const start = text.search(/Sorcerous Gifts|Granted Spells/i);
    if (start < 0) return {};
    const section = text.slice(start, start + 2000).split(/Bloodline Spells|Blood Magic/i)[0];
    const result = {};
    for (const m of section.matchAll(/(\d+)(?:st|nd|rd|th)\s*:?\s*@UUID\[([^\]]+)\]/g)) {
        result[Number(m[1])] = m[2];
    }
    // The bloodline cantrip ("Cantrip: @UUID[...]") is stored as rank 0
    const cantrip = section.match(/cantrip\s*:?\s*@UUID\[([^\]]+)\]/i);
    if (cantrip) result[0] = cantrip[1];
    return result;
}
