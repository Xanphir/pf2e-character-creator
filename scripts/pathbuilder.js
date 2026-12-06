/**
 * Pathbuilder 2e import: reads a Pathbuilder "Export to Foundry" build (by its ID or as pasted JSON)
 * and fills the character creator with it, so the player can review and fix anything before creating.
 * Anything that can't be matched to a compendium item is listed, and its step is left open for a replacement.
 */
import { ATTRIBUTES, EIDOLONS, MODULE_ID, SUBCLASS, getAbcIndex, getGearIndex, getIndex, getSubclassIndex } from "./data.js";

const PB_URL = "https://pathbuilder2e.com/json.php?id=";

/** Proficiency cap for a skill increase taken at a given level (same rule as the creator) */
const skillCap = (level) => (level >= 15 ? 4 : level >= 7 ? 3 : 2);

/** Loose name key: lower case, curly quotes straightened, punctuation dropped */
export function nameKey(name) {
    return String(name ?? "")
        .toLowerCase()
        .replace(/[’‘]/g, "'")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

/** Find an index entry by name, trying the name as written, then without a trailing "(...)" part */
function findByName(list, name) {
    if (!name) return null;
    const keys = [nameKey(name), nameKey(String(name).replace(/\s*\([^)]*\)\s*$/, ""))];
    for (const key of keys) {
        if (!key) continue;
        const hit = list.find((e) => nameKey(e.name) === key);
        if (hit) return hit;
    }
    return null;
}

/** The build object from Pathbuilder JSON ({ success, build } or the bare build), or null */
export function buildFromJson(json) {
    if (!json || typeof json !== "object" || json.success === false) return null;
    const build = json.build && typeof json.build === "object" ? json.build : json;
    const ok = typeof build.name === "string" && typeof build.class === "string" && Array.isArray(build.feats) && build.abilities && typeof build.abilities === "object";
    return ok ? build : null;
}

/**
 * Read what the player pasted: a Pathbuilder export ID (digits) or the full JSON.
 * Throws an Error with a translated message if it can't be read.
 */
export async function readPathbuilder(input) {
    const text = String(input ?? "").trim();
    if (!text) throw new Error(game.i18n.localize("PF2ECC.Import.Empty"));
    let json;
    if (/^\d{3,10}$/.test(text)) {
        try {
            json = await foundry.utils.fetchJsonWithTimeout(`${PB_URL}${text}`);
        } catch (err) {
            console.error(`${MODULE_ID} | Pathbuilder fetch failed`, err);
            throw new Error(game.i18n.format("PF2ECC.Import.FetchFailed", { id: text }));
        }
    } else {
        try {
            json = JSON.parse(text);
        } catch {
            throw new Error(game.i18n.localize("PF2ECC.Import.BadJson"));
        }
    }
    const build = buildFromJson(json);
    if (!build) throw new Error(game.i18n.localize("PF2ECC.Import.NotBuild"));
    return build;
}

/** Pathbuilder's attribute names ("Str", "STR", "str") as PF2e keys, dropping anything unknown */
const attrKeys = (list) => (list ?? []).map((a) => String(a).toLowerCase().slice(0, 3)).filter((a) => ATTRIBUTES.includes(a));

/**
 * Give each choosable boost slot one of the picked attributes, in order.
 * Slots with a fixed attribute use up that attribute from the list, if Pathbuilder repeats it.
 */
function fillSlots(slots, picked) {
    const pool = [...picked];
    for (const slot of slots) {
        if (slot.fixed) {
            const i = pool.indexOf(slot.fixed);
            if (i >= 0) pool.splice(i, 1);
        }
    }
    const result = {};
    for (const slot of slots) {
        if (slot.fixed) continue;
        const i = pool.findIndex((a) => slot.options.includes(a) && !Object.values(result).includes(a));
        if (i >= 0) {
            result[slot.key] = pool[i];
            pool.splice(i, 1);
        }
    }
    return result;
}

/**
 * Which creator feat slot a Pathbuilder feat belongs in.
 * Newer exports label the slot ("Class Feat 4", "Free Archetype 2", "Skill Feat 2"); older ones only give a type.
 * Returns a slot id like "class-4", or null for feats with no slot of their own (granted, awarded, child choices).
 */
function featSlotFor(feat, build, fa) {
    const [name, , type, level, label, choiceType] = feat;
    if (!name || name === "Not Selected" || name === "undefined") return null;
    if (choiceType === "childChoice") return null;
    if (!type || !level || ["Awarded Feat", "Heritage", "Kineticist Feat"].includes(type)) return null;
    const match = String(label ?? "").match(/^(.+?) (?:Feat )?(\d+)$/);
    if (match) {
        const [, kind, lvl] = match;
        if (kind === "Free Archetype") return fa ? `archetype-${lvl}` : null;
        const group = { Skill: "skill", General: "general", Class: "class", Archetype: "class", Ancestry: "ancestry" }[kind] ?? (kind === build.class ? "class" : "ancestry");
        return `${group}-${lvl}`;
    }
    const byType = { "Ancestry Feat": "ancestry", "Skill Feat": "skill", "Background Feat": "skill", "General Feat": "general", "Archetype Feat": fa ? "archetype" : "class" };
    const group = byType[type] ?? (/ Feat$/.test(type) ? "class" : null);
    return group ? `${group}-${level}` : null;
}

/**
 * Fill a CharacterCreator from a Pathbuilder build. Returns the list of notes (unmatched or skipped items).
 * Each note: { kind, name, stepId?, text }
 */
export async function applyPathbuilder(creator, build) {
    const c = creator.c;
    const notes = [];
    const note = (kind, name, stepId, key = "NotFound") => notes.push({ kind, name, stepId, text: game.i18n.format(`PF2ECC.Import.Note.${key}`, { name }) });

    // Start from a clean slate
    creator.resetChoices();
    c.name = build.name || c.name;
    c.level = Math.clamp(Number(build.level) || 1, 1, 20);

    // 1. Ancestry, heritage, background, class
    for (const [type, pbName] of [["ancestry", build.ancestry], ["heritage", build.heritage], ["background", build.background], ["class", build.class]]) {
        if (!pbName) continue;
        let list = await getAbcIndex(type);
        if (type === "heritage" && creator.docs.ancestry) {
            const slug = creator.docs.ancestry.system.slug || creator.docs.ancestry.name.slugify();
            list = list.filter((h) => !h.system.ancestry || h.system.ancestry.slug === slug);
        }
        const hit = findByName(list, pbName);
        if (!hit) {
            note(type, pbName, type);
            continue;
        }
        c.picks[type] = hit.uuid;
        creator.docs[type] = await fromUuid(hit.uuid);
    }
    if (build.dualClass) note("class", build.dualClass, null, "DualClass");

    // 2. Attributes
    const bd = build.abilities?.breakdown;
    if (bd) {
        const ancFree = attrKeys(bd.ancestryFree);
        const ancFixed = attrKeys(bd.ancestryBoosts);
        // No fixed ancestry boosts and two free ones = the alternate "two free boosts" option
        if (!ancFixed.length && ancFree.length === 2 && !attrKeys(bd.ancestryFlaws).length) {
            c.altBoosts = true;
            c.ancBoosts = { alt0: ancFree[0], alt1: ancFree[1] };
        } else {
            c.ancBoosts = fillSlots(creator.ancestrySlots.boosts, [...ancFixed, ...ancFree]);
        }
        c.bgBoosts = fillSlots(creator.backgroundSlots, attrKeys(bd.backgroundBoosts));
        const key = attrKeys(bd.classBoosts)[0] ?? attrKeys([build.keyability])[0];
        if (key && creator.keyOptions.includes(key)) c.keyAttr = key;
        const levelled = bd.mapLevelledBoosts ?? {};
        const standard = ["1", "5", "10", "15", "20"];
        for (const [lvl, list] of Object.entries(levelled)) {
            if (standard.includes(lvl)) c.lvlBoosts[Number(lvl)] = attrKeys(list).slice(0, 4);
        }
        if (Object.keys(levelled).some((l) => !standard.includes(l))) note("attributes", "", "attributes", "Gradual");
    } else {
        note("attributes", "", "attributes", "NoBreakdown");
    }

    // 3. Skills: Pathbuilder gives final proficiency (2/4/6/8). Work out training and which level took each increase.
    const prof = build.proficiencies ?? {};
    const auto = creator.autoTrained;
    const target = {};
    for (const { slug } of creator.skillList) target[slug] = Math.floor((Number(prof[slug]) || 0) / 2);
    c.trained = Object.keys(target).filter((s) => target[s] >= 1 && !auto.has(s));
    const steps = [];
    for (const [slug, rank] of Object.entries(target)) for (let r = 2; r <= rank; r++) steps.push({ slug, rank: r });
    steps.sort((a, b) => a.rank - b.rank);
    const free = [...creator.increaseLevels];
    const lastLevel = {};
    for (const s of steps) {
        const i = free.findIndex((lvl) => skillCap(lvl) >= s.rank && lvl > (lastLevel[s.slug] ?? 0));
        if (i < 0) {
            note("skills", creator.skillList.find((x) => x.slug === s.slug)?.label ?? s.slug, "skills", "SkillRank");
            continue;
        }
        const lvl = free.splice(i, 1)[0];
        c.increases[lvl] = s.slug;
        lastLevel[s.slug] = lvl;
    }
    const bgLore = new Set((creator.docs.background?.system.trainedSkills?.lore ?? []).map(nameKey));
    for (const [lore, rank] of build.lores ?? []) {
        const loreName = /lore$/i.test(lore) ? lore : `${lore} Lore`;
        if (!bgLore.has(nameKey(loreName)) || Number(rank) > 2) note("skills", loreName, "skills", "Lore");
    }

    // Languages beyond the ancestry's own, matched by name
    const granted = new Set(creator.grantedLanguages);
    const byName = new Map(Object.entries(CONFIG.PF2E.languages ?? {}).map(([slug, label]) => [nameKey(game.i18n.localize(label)), slug]));
    for (const lang of build.languages ?? []) {
        const slug = byName.get(nameKey(lang)) ?? (CONFIG.PF2E.languages?.[nameKey(lang)] ? nameKey(lang) : null);
        if (!slug) note("languages", lang, "languages");
        else if (!granted.has(slug) && !c.languages.includes(slug)) c.languages.push(slug);
    }

    // 4. Feats into their slots
    const featIndex = (creator.featIndex ??= await getIndex("feat"));
    const slots = new Set(creator.featSlots.map((s) => s.slotId));
    const fa = !!game.pf2e?.settings?.variants?.fa;
    for (const feat of build.feats ?? []) {
        const [name] = feat;
        if (!name || name === build.heritage) continue;
        const slotId = featSlotFor(feat, build, fa);
        if (!slotId) {
            if (feat[2] === "Archetype Feat" || String(feat[4] ?? "").startsWith("Free Archetype")) note("feat", name, null, "NoFASlot");
            continue;
        }
        if (!slots.has(slotId) || c.feats[slotId]) {
            note("feat", name, null, "NoSlot");
            continue;
        }
        const hit = findByName(featIndex, name);
        if (!hit) {
            note("feat", name, slotId);
            continue;
        }
        c.feats[slotId] = hit.uuid;
    }

    // 5. Spells from the class's own spellcasting
    const plan = creator.spellPlan;
    const casters = (build.spellCasters ?? []).filter((x) => x.magicTradition !== "focus" && !x.innate);
    const caster = casters.find((x) => x.name === build.class) ?? casters.find((x) => (x.name ?? "").includes(build.class)) ?? casters[0];
    if (plan && caster) {
        if (plan.chooseTradition) {
            // The tradition must come from the bloodline / patron / eidolon, not from the export
            const sub = SUBCLASS[creator.classSlug];
            const options = sub?.eidolons
                ? EIDOLONS.map((e) => ({ id: e.name, name: e.name, traditions: e.traditions }))
                : (await getSubclassIndex(sub.tag)).map((e) => ({ id: e.uuid, name: e.name, traditions: e.traditions }));
            const names = [...(build.specials ?? []), ...(build.feats ?? []).map((f) => f[0])].map((n) => nameKey(String(n).replace(/^(bloodline|patron|eidolon)\s*:?\s*/i, "")));
            const hit = options.find((o) => names.includes(nameKey(o.name.replace(/^(bloodline|patron)\s*:?\s*/i, ""))));
            if (hit) {
                c.subclass = hit.id;
                if (hit.traditions.length === 1) c.tradition = hit.traditions[0];
                else if (hit.traditions.includes(caster.magicTradition)) c.tradition = caster.magicTradition;
            }
            if (!hit || !c.tradition) note("spell", "", "spells", "Subclass");
            if (c.tradition && c.tradition !== caster.magicTradition) note("spell", caster.magicTradition, "spells", "TraditionMismatch");
        }
        const spellIndex = (creator.spellIndex ??= await getIndex("spell"));
        const learnsSpells = !!plan.byRank || (plan.first ?? 0) + plan.any > 0;
        for (const block of caster.spells ?? []) {
            const rank = Number(block.spellLevel) || 0;
            for (const name of block.list ?? []) {
                const hit = findByName(spellIndex, name);
                if (!hit) {
                    note("spell", name, "spells");
                    continue;
                }
                const tradition = c.tradition ?? plan.tradition;
                if (tradition && !hit.traditions.includes(tradition)) {
                    note("spell", hit.name, "spells", "OffTradition");
                    continue;
                }
                if (rank === 0 || hit.isCantrip) {
                    if (!c.cantrips.includes(hit.uuid) && c.cantrips.length < plan.cantrips) c.cantrips.push(hit.uuid);
                } else if (learnsSpells && rank <= plan.maxRank) {
                    c.spells.push({ uuid: hit.uuid, name: hit.name, img: hit.img, rank: plan.byRank ? rank : hit.rank, baseRank: hit.rank });
                }
            }
        }
        if (!learnsSpells && (caster.prepared ?? []).length) note("spell", "", "spells", "Prepared");
    }
    for (const x of build.spellCasters ?? []) if (x !== caster && (x.spells ?? []).some((b) => b.list?.length)) note("spell", x.name, null, "OtherCaster");

    // 6. Gear and money (replaces the lump-sum starting wealth)
    const gearIndex = await getGearIndex();
    const items = [];
    const addGear = (name, qty) => {
        if (!name) return;
        const hit = findByName(gearIndex, name);
        if (!hit) return note("gear", name, null, "Gear");
        const existing = items.find((i) => i.uuid === hit.uuid);
        if (existing) existing.qty += Number(qty) || 1;
        else items.push({ uuid: hit.uuid, name: hit.name, qty: Number(qty) || 1 });
    };
    for (const e of build.equipment ?? []) addGear(e[0], e[1]);
    for (const w of build.weapons ?? []) {
        addGear(w.name, w.qty);
        if (w.pot || w.str || (w.runes ?? []).length) note("gear", w.display ?? w.name, null, "Runes");
    }
    for (const a of build.armor ?? []) {
        addGear(a.name, a.qty);
        if (a.pot || a.res || (a.runes ?? []).length) note("gear", a.display ?? a.name, null, "Runes");
    }
    const money = build.money ?? {};
    c.importGear = { items, money: { pp: money.pp || 0, gp: money.gp || 0, sp: money.sp || 0, cp: money.cp || 0 } };

    c.imported = { from: "Pathbuilder", notes };
    return notes;
}
