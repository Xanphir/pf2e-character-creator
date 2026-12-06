/**
 * Guided character creator: builds a character from scratch at any starting level (1-20).
 * Works on an existing blank character so GM unlocks (actor flags) apply while building.
 */
import {
    ATTRIBUTES,
    CLASS_CASTING,
    CLASS_TRADITION,
    MODULE_ID,
    archetypeFeatFilter,
    rarityAllowed,
    RANK_LABELS,
    STARTING_SPELLS,
    STARTING_WEALTH,
    baseSlots,
    checkPrerequisite,
    applyFeatFilters,
    EIDOLONS,
    SUBCLASS,
    getSubclassIndex,
    traditionsFromFeature,
    formatCopper,
    getGearIndex,
    dedicationBlock,
    getArchetypeMap,
    openDedication,
    getAbcIndex,
    getIndex,
    grantAccess,
} from "./data.js";
import { kitFor, optionLabel, resolveKitItems } from "./kits.js";
import { sorcerousGifts } from "./plan.js";
import { applyPathbuilder, readPathbuilder } from "./pathbuilder.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const ABC_TYPES = ["ancestry", "heritage", "background", "class"];
const TRADITION_KEYS = ["arcane", "divine", "occult", "primal"];
const BOOST_LEVELS = [5, 10, 15, 20];
const ICONS = {
    basics: "fa-solid fa-id-card",
    ancestry: "fa-solid fa-dna",
    heritage: "fa-solid fa-tree",
    background: "fa-solid fa-scroll",
    class: "fa-solid fa-shield-halved",
    attributes: "fa-solid fa-dumbbell",
    skills: "fa-solid fa-graduation-cap",
    languages: "fa-solid fa-language",
    "feat-ancestry": "fa-solid fa-dna",
    "feat-class": "fa-solid fa-shield-halved",
    "feat-skill": "fa-solid fa-screwdriver-wrench",
    "feat-general": "fa-solid fa-user",
    "feat-archetype": "fa-solid fa-masks-theater",
    spells: "fa-solid fa-wand-sparkles",
    gear: "fa-solid fa-store",
    review: "fa-solid fa-flag-checkered",
};
const SHOP_TABS = {
    all: ["weapon", "armor", "shield", "equipment", "backpack", "consumable"],
    weapon: ["weapon"],
    armor: ["armor"],
    shield: ["shield"],
    equipment: ["equipment", "backpack"],
    consumable: ["consumable"],
};

/** Proficiency cap for a skill increase taken at a given level */
const skillCap = (level) => (level >= 15 ? 4 : level >= 7 ? 3 : 2);

export class CharacterCreator extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(actor, options = {}) {
        super({ ...options, id: `pf2e-cc-create-${actor.id}` });
        this.actor = actor;
        this.c = {
            stepId: "basics",
            visited: new Set(["basics"]),
            name: actor.name,
            level: 1,
            picks: { ancestry: null, heritage: null, background: null, class: null },
            altBoosts: false,
            ancBoosts: {},
            bgBoosts: {},
            keyAttr: null,
            lvlBoosts: { 1: [], 5: [], 10: [], 15: [], 20: [] },
            trained: [],
            increases: {},
            languages: [],
            feats: {},
            tradition: null,
            subclass: null,
            cantrips: [],
            spells: [],
            spellRank: null,
            search: {},
            rarity: { common: true, uncommon: true, rare: true, unique: true },
            filters: {},
            eligibleOnly: true,
            preview: null,
            requested: new Set(),
            busy: false,
            imported: null,
            importGear: null,
            cart: [],
            gearMode: "gold",
            kitOptions: [],
            kitClass: null,
            shopTab: "all",
        };
        this.docs = {};
        this.index = {};
        this.previewCache = new Map();
        this.currentRows = null;
        this.hookId = Hooks.on("updateActor", (doc, changes) => {
            if (doc === this.actor && changes.flags?.[MODULE_ID] && this.rendered) this.render();
        });
    }

    static DEFAULT_OPTIONS = {
        classes: ["pf2e-cc"],
        tag: "div",
        position: { width: 1060, height: 760 },
        window: { resizable: true, icon: "fa-solid fa-user-plus" },
        actions: {
            goto: CharacterCreator.#onGoto,
            next: CharacterCreator.#onNext,
            prev: CharacterCreator.#onPrev,
            pickAbc: CharacterCreator.#onPickAbc,
            preview: CharacterCreator.#onPreview,
            boost: CharacterCreator.#onBoost,
            toggleAlt: CharacterCreator.#onToggleAlt,
            trainSkill: CharacterCreator.#onTrainSkill,
            increaseSkill: CharacterCreator.#onIncreaseSkill,
            chooseFeat: CharacterCreator.#onChooseFeat,
            clearFeat: CharacterCreator.#onClearFeat,
            addSpell: CharacterCreator.#onAddSpell,
            removeSpell: CharacterCreator.#onRemoveSpell,
            spellRank: CharacterCreator.#onSpellRank,
            requestAccess: CharacterCreator.#onRequestAccess,
            grantAccess: CharacterCreator.#onGrantAccess,
            confirm: CharacterCreator.#onConfirm,
            importPathbuilder: CharacterCreator.#onImportPathbuilder,
            buyGear: CharacterCreator.#onBuyGear,
            gearMode: CharacterCreator.#onGearMode,
            kitOption: CharacterCreator.#onKitOption,
            pickLanguage: CharacterCreator.#onPickLanguage,
            clearFilters: CharacterCreator.#onClearFilters,
            sellGear: CharacterCreator.#onSellGear,
            shopTab: CharacterCreator.#onShopTab,
        },
    };

    static PARTS = {
        main: {
            template: `modules/${MODULE_ID}/templates/creator.hbs`,
            scrollable: [".pcc-steps", ".pcc-list", ".pcc-detail", ".pcc-pane"],
        },
    };

    get title() {
        return game.i18n.format("PF2ECC.Create.WindowTitle", { name: this.c.name || this.actor.name });
    }

    /** Clear every build choice (used before an import) */
    resetChoices() {
        Object.assign(this.c, {
            picks: { ancestry: null, heritage: null, background: null, class: null },
            altBoosts: false,
            ancBoosts: {},
            bgBoosts: {},
            keyAttr: null,
            lvlBoosts: { 1: [], 5: [], 10: [], 15: [], 20: [] },
            trained: [],
            increases: {},
            languages: [],
            feats: {},
            tradition: null,
            subclass: null,
            cantrips: [],
            spells: [],
            spellRank: null,
            preview: null,
            imported: null,
            importGear: null,
            cart: [],
            gearMode: "gold",
            kitOptions: [],
            kitClass: null,
        });
        this.docs = {};
    }

    /* -------------------------------------------- */
    /*  Derived data                                */
    /* -------------------------------------------- */

    get classSlug() {
        const cls = this.docs.class;
        return cls ? (cls.system.slug || cls.name.slugify()) : null;
    }

    /** Feat slots for every level up to the starting level */
    get featSlots() {
        const cls = this.docs.class;
        if (!cls) return [];
        const sys = cls.system;
        const levels = {
            ancestry: sys.ancestryFeatLevels?.value ?? [1, 5, 9, 13, 17],
            class: sys.classFeatLevels?.value ?? [],
            skill: sys.skillFeatLevels?.value ?? [],
            general: sys.generalFeatLevels?.value ?? [],
        };
        const fa = !!game.pf2e?.settings?.variants?.fa;
        const slots = [];
        for (let lvl = 1; lvl <= this.c.level; lvl++) {
            for (const groupId of ["ancestry", "class", "skill", "general"]) {
                if (levels[groupId].includes(lvl)) slots.push({ groupId, slotId: `${groupId}-${lvl}`, level: lvl });
            }
            if (fa && lvl % 2 === 0) slots.push({ groupId: "archetype", slotId: `archetype-${lvl}`, level: lvl });
        }
        return slots;
    }

    /** Casting specs for the chosen class (empty for non-casters) */
    get castingSpecs() {
        return CLASS_CASTING[this.classSlug] ?? [];
    }

    get steps() {
        const steps = [
            { id: "basics", type: "basics", label: "PF2ECC.Create.Step.Basics" },
            { id: "ancestry", type: "abc", abc: "ancestry", label: "PF2ECC.Create.Step.Ancestry" },
            { id: "heritage", type: "abc", abc: "heritage", label: "PF2ECC.Create.Step.Heritage" },
            { id: "background", type: "abc", abc: "background", label: "PF2ECC.Create.Step.Background" },
            { id: "class", type: "abc", abc: "class", label: "PF2ECC.Create.Step.Class" },
            { id: "attributes", type: "attributes", label: "PF2ECC.Create.Step.Attributes" },
            { id: "skills", type: "skills", label: "PF2ECC.Create.Step.Skills" },
            { id: "languages", type: "languages", label: "PF2ECC.Create.Step.Languages" },
        ];
        for (const slot of this.featSlots) {
            steps.push({
                id: slot.slotId,
                type: "feat",
                slot,
                label: `${game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`)} (${slot.level})`,
                raw: true,
                icon: ICONS[`feat-${slot.groupId}`],
            });
        }
        if (this.spellPlan) steps.push({ id: "spells", type: "spells", label: "PF2ECC.Create.Step.Spells" });
        if (!this.c.importGear) steps.push({ id: "gear", type: "gear", label: "PF2ECC.Create.Step.Gear" });
        steps.push({ id: "review", type: "review", label: "PF2ECC.Create.Step.Review" });
        return steps;
    }

    #currentStep(steps = this.steps) {
        return steps.find((s) => s.id === this.c.stepId) ?? steps[0];
    }

    /* ---------- Attributes ---------- */

    /** Boost slots from the ancestry: fixed boosts, choices and flaws */
    get ancestrySlots() {
        const anc = this.docs.ancestry;
        if (!anc) return { boosts: [], flaws: [] };
        if (this.c.altBoosts) {
            return {
                boosts: [
                    { key: "alt0", options: [...ATTRIBUTES] },
                    { key: "alt1", options: [...ATTRIBUTES] },
                ],
                flaws: [],
            };
        }
        const boosts = Object.entries(anc.system.boosts ?? {})
            .filter(([, b]) => b.value?.length)
            .map(([key, b]) => (b.value.length === 1 ? { key, fixed: b.value[0] } : { key, options: [...b.value] }));
        const flaws = Object.values(anc.system.flaws ?? {})
            .filter((f) => f.value?.length === 1)
            .map((f) => f.value[0]);
        return { boosts, flaws };
    }

    get backgroundSlots() {
        const bg = this.docs.background;
        if (!bg) return [];
        return Object.entries(bg.system.boosts ?? {})
            .filter(([, b]) => b.value?.length)
            .map(([key, b]) => (b.value.length === 1 ? { key, fixed: b.value[0] } : { key, options: [...b.value] }));
    }

    get keyOptions() {
        return this.docs.class?.system.keyAbility?.value ?? [];
    }

    get keyAttr() {
        const opts = this.keyOptions;
        return opts.length === 1 ? opts[0] : this.c.keyAttr;
    }

    /** Attribute boost sets that apply at the starting level */
    get boostSets() {
        return [1, ...BOOST_LEVELS.filter((l) => l <= this.c.level)];
    }

    /** Attribute modifiers at a given character level, from every choice made so far */
    attributesAt(level = this.c.level) {
        const mods = Object.fromEntries(ATTRIBUTES.map((a) => [a, 0]));
        const add = (a) => {
            if (a) mods[a] += mods[a] >= 4 ? 0.5 : 1;
        };
        const anc = this.ancestrySlots;
        for (const slot of anc.boosts) add(slot.fixed ?? this.c.ancBoosts[slot.key]);
        for (const flaw of anc.flaws) mods[flaw] -= 1;
        for (const slot of this.backgroundSlots) add(slot.fixed ?? this.c.bgBoosts[slot.key]);
        add(this.keyAttr);
        for (const a of this.c.lvlBoosts[1]) add(a);
        for (const lvl of BOOST_LEVELS) {
            if (lvl > level || lvl > this.c.level) continue;
            for (const a of this.c.lvlBoosts[lvl]) add(a);
        }
        for (const a of ATTRIBUTES) mods[a] = Math.trunc(mods[a]);
        return mods;
    }

    /* ---------- Skills ---------- */

    get skillList() {
        return Object.entries(CONFIG.PF2E.skills).map(([slug, data]) => ({
            slug,
            label: game.i18n.localize(data.label ?? data),
        }));
    }

    /** Skills trained automatically by class and background */
    get autoTrained() {
        const set = new Set([
            ...(this.docs.class?.system.trainedSkills?.value ?? []),
            ...(this.docs.background?.system.trainedSkills?.value ?? []),
        ]);
        return set;
    }

    /* ---------- Languages ---------- */

    /** Languages the ancestry gives for free */
    get grantedLanguages() {
        return this.docs.ancestry?.system.languages?.value ?? [];
    }

    /** Extra languages: the ancestry's number plus Intelligence, plus one per later full Intelligence increase */
    get languageCount() {
        const anc = this.docs.ancestry;
        if (!anc) return 0;
        let n = (anc.system.additionalLanguages?.count ?? 0) + Math.max(0, this.attributesAt(1).int);
        for (const lvl of BOOST_LEVELS) {
            if (lvl > this.c.level) continue;
            if (this.c.lvlBoosts[lvl].includes("int") && this.attributesAt(lvl - 1).int < 4) n += 1;
        }
        return n;
    }

    /**
     * Rarity of a language from the PF2e "Language Rarities" setting.
     * GUESS: the setting's data has common/uncommon/rare/secret/unavailable sets; anything unknown counts as common.
     */
    #languageRarity(slug) {
        let data = null;
        try {
            data = game.pf2e?.settings?.campaign?.languages ?? game.settings.get("pf2e", "homebrew.languageRarities");
        } catch {
            data = null;
        }
        const has = (key) => {
            const set = data?.[key];
            return set instanceof Set ? set.has(slug) : Array.isArray(set) ? set.includes(slug) : false;
        };
        for (const key of ["unavailable", "secret", "rare", "uncommon"]) if (has(key)) return key;
        return "common";
    }

    /** Skills trained by both the class and the background */
    get overlapSkills() {
        const cls = new Set(this.docs.class?.system.trainedSkills?.value ?? []);
        return (this.docs.background?.system.trainedSkills?.value ?? []).filter((s) => cls.has(s));
    }

    /** How many extra skills the player trains: class number + Intelligence, plus later Int increases */
    get trainedCount() {
        const cls = this.docs.class;
        if (!cls) return 0;
        let n = (cls.system.trainedSkills?.additional ?? 0) + Math.max(0, this.attributesAt(1).int);
        // When the background trains a skill the class already trains, you pick another skill instead
        n += this.overlapSkills.length;
        for (const lvl of BOOST_LEVELS) {
            if (lvl > this.c.level) continue;
            const before = this.attributesAt(lvl - 1).int;
            if (this.c.lvlBoosts[lvl].includes("int") && before < 4) n += 1;
        }
        return n;
    }

    get increaseLevels() {
        return (this.docs.class?.system.skillIncreaseLevels?.value ?? []).filter((l) => l <= this.c.level).sort((a, b) => a - b);
    }

    /** Skill ranks at a level, from training and increases taken up to that level */
    skillRanksAt(level = this.c.level) {
        const ranks = {};
        for (const { slug } of this.skillList) ranks[slug] = 0;
        for (const s of this.autoTrained) if (s in ranks) ranks[s] = 1;
        for (const s of this.c.trained) ranks[s] = Math.max(ranks[s], 1);
        for (const lvl of this.increaseLevels) {
            if (lvl > level) continue;
            const s = this.c.increases[lvl];
            if (s) ranks[s] += 1;
        }
        return ranks;
    }

    /* ---------- Spells ---------- */

    /** What the chosen class needs to learn at the starting level, or null for non-casters */
    get spellPlan() {
        const specs = this.castingSpecs;
        if (!specs.length) return null;
        const slug = this.classSlug;
        const start = STARTING_SPELLS[slug] ?? {};
        const main = specs[0];
        const level = this.c.level;
        const slots = {};
        for (let r = 1; r <= 10; r++) {
            const n = baseSlots(main.table, level, r);
            if (n) slots[r] = n;
        }
        const maxRank = Math.max(0, ...Object.keys(slots).map(Number));
        const plan = {
            category: main.category,
            tradition: CLASS_TRADITION[slug] ?? this.c.tradition,
            chooseTradition: CLASS_TRADITION[slug] === null,
            slots,
            maxRank,
            cantrips: start.cantrips ?? 0,
            byRank: null,
            any: 0,
            gift: !!main.giftFirst,
            learnLabel: main.learnLabel ?? null,
        };
        if (main.learn === "repertoire") {
            plan.byRank = {};
            for (const [r, n] of Object.entries(slots)) {
                const count = n - (main.giftFirst && Number(r) <= 9 ? 1 : 0);
                if (count > 0) plan.byRank[r] = count;
            }
        } else if (typeof main.learn === "number") {
            plan.first = start.first ?? 0;
            plan.any = main.learn * (level - 1);
        }
        return plan;
    }

    /* ---------- Gear ---------- */

    /** Starting wealth in copper */
    get budget() {
        return (STARTING_WEALTH[this.c.level] ?? 15) * 100;
    }

    get spent() {
        return this.c.cart.reduce((sum, it) => sum + it.cost * it.qty, 0) + this.kitCost;
    }

    /** The class kit (Player Core quick equipment package), if the player took it */
    get kit() {
        if (this.c.gearMode !== "kit" || !this.classSlug) return null;
        if (this.c.kitClass !== this.classSlug) {
            this.c.kitClass = this.classSlug;
            this.c.kitOptions = [];
        }
        return kitFor(this.classSlug);
    }

    get kitCost() {
        const kit = this.kit;
        if (!kit) return 0;
        return kit.price + this.c.kitOptions.reduce((sum, i) => sum + (kit.options[i]?.price ?? 0), 0);
    }

    /** Whether the class's rules allow another spell (rank 0 = cantrip) */
    canAddSpell(rank) {
        const p = this.spellPlan;
        if (!p) return false;
        if (rank === 0) return this.c.cantrips.length < p.cantrips;
        if (p.byRank) return this.c.spells.filter((s) => s.rank === rank).length < (p.byRank[rank] ?? 0);
        return this.c.spells.length < (p.first ?? 0) + p.any;
    }

    /* -------------------------------------------- */
    /*  Completion                                  */
    /* -------------------------------------------- */

    #isComplete(step) {
        const c = this.c;
        switch (step.type) {
            case "basics":
                return !!c.name?.trim();
            case "abc":
                return step.abc === "heritage" ? !!c.picks.heritage : !!c.picks[step.abc];
            case "attributes": {
                const anc = this.ancestrySlots.boosts.every((s) => s.fixed || c.ancBoosts[s.key]);
                const bg = this.backgroundSlots.every((s) => s.fixed || c.bgBoosts[s.key]);
                const sets = this.boostSets.every((l) => c.lvlBoosts[l].length === 4);
                return !!this.docs.ancestry && !!this.docs.background && !!this.docs.class && anc && bg && !!this.keyAttr && sets;
            }
            case "skills":
                return c.trained.length >= this.trainedCount && this.increaseLevels.every((l) => !!c.increases[l]);
            case "languages":
                return !!this.docs.ancestry && c.languages.length >= this.languageCount;
            case "feat":
                return !!c.feats[step.slot.slotId];
            case "spells": {
                const p = this.spellPlan;
                if (!p) return true;
                if (p.chooseTradition && (!c.tradition || !c.subclass)) return false;
                if (c.cantrips.length < p.cantrips) return false;
                if (p.byRank) return Object.entries(p.byRank).every(([r, n]) => c.spells.filter((s) => s.rank === Number(r)).length >= n);
                return c.spells.length >= (p.first ?? 0) + p.any;
            }
            default:
                return true;
        }
    }

    /* -------------------------------------------- */
    /*  Context                                     */
    /* -------------------------------------------- */

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const steps = this.steps;
        const step = this.#currentStep(steps);
        this.currentRows = null;

        if (step.type === "abc" && !this.index[step.abc]) this.index[step.abc] = await getAbcIndex(step.abc);
        if ((step.type === "feat" || step.type === "review") && !this.featIndex) this.featIndex = await getIndex("feat");
        if (step.type === "feat") this.archMap ??= await getArchetypeMap();
        if (step.type === "spells" && !this.spellIndex) this.spellIndex = await getIndex("spell");
        const sub = SUBCLASS[this.classSlug];
        if (step.type === "spells" && sub?.tag && !this.subIndex?.[sub.tag]) (this.subIndex ??= {})[sub.tag] = await getSubclassIndex(sub.tag);
        if (step.type === "gear" && !this.gearIndex) this.gearIndex = await getGearIndex();

        Object.assign(context, {
            actor: { name: this.c.name || this.actor.name, img: this.actor.img },
            level: this.c.level,
            summary: this.#summaryLine(),
            steps: steps.map((s, i) => ({
                id: s.id,
                label: s.raw ? s.label : game.i18n.localize(s.label),
                icon: s.icon ?? ICONS[s.type === "abc" ? s.abc : s.type],
                active: s === step,
                complete: this.#isComplete(s),
                visited: this.c.visited.has(s.id),
            })),
            step: { id: step.id, type: step.type, label: step.raw ? step.label : game.i18n.localize(step.label) },
            isFirst: steps.indexOf(step) === 0,
            isLast: steps.indexOf(step) === steps.length - 1,
            busy: this.c.busy,
            preview: this.c.preview,
            isGM: game.user.isGM,
        });
        context.step[`is_${step.type}`] = true;
        if (this.c.imported) {
            const notes = this.c.imported.notes;
            context.importNotes = step.type === "review" ? notes : notes.filter((n) => n.stepId === step.id);
            context.importFrom = this.c.imported.from;
        }

        switch (step.type) {
            case "basics":
                context.basics = { name: this.c.name, level: this.c.level, wealth: STARTING_WEALTH[this.c.level], imported: !!this.c.imported };
                break;
            case "abc":
                context.abc = this.#abcContext(step.abc);
                break;
            case "attributes":
                context.attrs = this.#attributesContext();
                break;
            case "skills":
                context.skills = this.#skillsContext();
                break;
            case "feat":
                context.feat = this.#featContext(step);
                break;
            case "spells":
                context.spells = this.#spellsContext();
                break;
            case "gear":
                context.gear = this.#gearContext();
                break;
            case "languages":
                context.langs = this.#languagesContext();
                break;
            case "review":
                context.review = this.#reviewContext(steps);
                break;
        }
        const previewUuid = this.c.preview?.uuid;
        const row = previewUuid ? this.currentRows?.find((r) => r.uuid === previewUuid) : null;
        context.lock = row?.lock ?? null;
        return context;
    }

    #summaryLine() {
        const parts = [this.docs.ancestry?.name, this.docs.heritage?.name, this.docs.background?.name, this.docs.class?.name].filter(Boolean);
        return parts.join(" · ");
    }

    /** GM-granted access on the character */
    #access() {
        const flags = this.actor.flags?.[MODULE_ID] ?? {};
        return { unlocked: new Set(flags.unlocked ?? []), traditions: new Set(flags.traditions ?? []) };
    }

    /**
     * Lock state for an option. Uncommon and rare options are locked unless the GM unlocked them for this
     * character, or the GM setting allows them for everyone.
     */
    #lockFor(entry, prereqs = []) {
        const unlocked = this.#access().unlocked.has(entry.uuid);
        const reasons = [];
        // The GM's "allow uncommon and rare" setting opens everything; otherwise rarity needs GM approval
        const rare = !unlocked && !rarityAllowed() && entry.rarity && entry.rarity !== "common";
        const rarityWarning = null;
        if (rare) {
            reasons.push(game.i18n.format("PF2ECC.Lock.Rarity", { rarity: game.i18n.localize(CONFIG.PF2E.rarityTraits[entry.rarity] ?? entry.rarity) }));
        }
        const unmet = prereqs.filter((p) => p.state === "unmet").map((p) => p.text);
        if (!unlocked && unmet.length) reasons.push(game.i18n.format("PF2ECC.Lock.Prereq", { list: unmet.join("; ") }));
        return {
            uuid: entry.uuid,
            name: entry.name,
            locked: reasons.length > 0,
            reasons,
            warnings: prereqs.filter((p) => p.state === "unknown").map((p) => p.text),
            unlocked,
            rarityWarning,
            requested: this.c.requested.has(entry.uuid),
        };
    }

    #abcContext(type) {
        let list = this.index[type] ?? [];
        if (type === "heritage") {
            const anc = this.docs.ancestry;
            const ancSlug = anc ? (anc.system.slug || anc.name.slugify()) : null;
            // The ancestry's own heritages, plus versatile heritages (no ancestry)
            list = list.filter((h) => !h.system.ancestry || h.system.ancestry.slug === ancSlug);
        }
        const rarity = this.c.rarity;
        const selected = this.c.picks[type];
        const rows = [];
        for (const e of list) {
            if (!rarity[e.rarity] && e.uuid !== selected) continue;
            const lock = this.#lockFor(e);
            if (this.c.eligibleOnly && lock.locked && e.uuid !== selected) continue;
            rows.push({
                ...e,
                lock,
                locked: lock.locked,
                selected: e.uuid === selected,
                previewing: this.c.preview?.uuid === e.uuid,
                versatile: type === "heritage" && !e.system.ancestry,
                rarityLabel: e.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[e.rarity]) : null,
                facts: this.#abcFacts(type, e.system),
            });
        }
        this.currentRows = rows;
        return {
            type,
            rows,
            total: rows.length,
            needAncestry: type === "heritage" && !this.docs.ancestry,
            hint: game.i18n.localize(`PF2ECC.Create.Hint.${type}`),
            search: this.c.search[type] ?? "",
            rarity,
            eligibleOnly: this.c.eligibleOnly,
            chosen: selected ? list.find((e) => e.uuid === selected) ?? this.docs[type] : null,
        };
    }

    /** Short facts shown under each ancestry/background/class in the list */
    #abcFacts(type, sys) {
        const attr = (a) => a.toUpperCase();
        const slotText = (b) => (b.value.length === 1 ? attr(b.value[0]) : b.value.length === 6 ? game.i18n.localize("PF2ECC.Create.Free") : b.value.map(attr).join("/"));
        if (type === "ancestry") {
            const boosts = Object.values(sys.boosts ?? {}).filter((b) => b.value?.length).map(slotText).join(", ");
            const flaws = Object.values(sys.flaws ?? {}).filter((b) => b.value?.length).map(slotText).join(", ");
            return [
                `${sys.hp ?? "?"} HP`,
                `${game.i18n.localize("PF2ECC.Create.Speed")} ${sys.speed ?? "?"} ft`,
                boosts && `${game.i18n.localize("PF2ECC.Create.Boosts")}: ${boosts}`,
                flaws && `${game.i18n.localize("PF2ECC.Create.Flaw")}: ${flaws}`,
            ].filter(Boolean);
        }
        if (type === "background") {
            const boosts = Object.values(sys.boosts ?? {}).filter((b) => b.value?.length).map(slotText).join(", ");
            const skills = (sys.trainedSkills?.value ?? []).map((s) => game.i18n.localize(CONFIG.PF2E.skills[s]?.label ?? s));
            const lore = sys.trainedSkills?.lore ?? [];
            return [boosts && `${game.i18n.localize("PF2ECC.Create.Boosts")}: ${boosts}`, [...skills, ...lore].join(", ")].filter(Boolean);
        }
        if (type === "class") {
            const key = (sys.keyAbility?.value ?? []).map(attr).join(" or ");
            return [`${game.i18n.localize("PF2ECC.Create.Key")}: ${key}`, `${sys.hp ?? "?"} HP/level`, sys.spellcasting ? game.i18n.localize("PF2ECC.Create.Caster") : null].filter(Boolean);
        }
        return [];
    }

    #attributesContext() {
        const c = this.c;
        const mods = this.attributesAt();
        const label = (a) => game.i18n.localize(CONFIG.PF2E.abilities?.[a] ?? a.toUpperCase());
        const anc = this.ancestrySlots;
        const ancChosen = new Set(anc.boosts.map((s) => s.fixed ?? c.ancBoosts[s.key]).filter(Boolean));
        const bgChosen = new Set(this.backgroundSlots.map((s) => s.fixed ?? c.bgBoosts[s.key]).filter(Boolean));
        const choiceRow = (source, slot, chosenSet, current) => ({
            source,
            key: slot.key,
            fixed: slot.fixed ? label(slot.fixed) : null,
            options: (slot.options ?? []).map((a) => ({
                attr: a,
                abbr: a.toUpperCase(),
                picked: current === a,
                // An attribute can't take two boosts from the same source
                disabled: current !== a && chosenSet.has(a),
            })),
        });
        const sets = this.boostSets.map((lvl) => ({
            level: lvl,
            remaining: 4 - c.lvlBoosts[lvl].length,
            attrs: ATTRIBUTES.map((a) => ({
                attr: a,
                abbr: a.toUpperCase(),
                picked: c.lvlBoosts[lvl].includes(a),
                disabled: !c.lvlBoosts[lvl].includes(a) && c.lvlBoosts[lvl].length >= 4,
                partial: lvl > 1 && this.attributesAt(lvl - 1)[a] >= 4,
            })),
        }));
        return {
            ready: !!(this.docs.ancestry && this.docs.background && this.docs.class),
            totals: ATTRIBUTES.map((a) => ({ attr: a, abbr: a.toUpperCase(), label: label(a), mod: mods[a] >= 0 ? `+${mods[a]}` : `${mods[a]}`, isKey: this.keyAttr === a })),
            altBoosts: c.altBoosts,
            ancestry: anc.boosts.map((s) => choiceRow("anc", s, ancChosen, c.ancBoosts[s.key])),
            flaws: anc.flaws.map(label),
            background: this.backgroundSlots.map((s) => choiceRow("bg", s, bgChosen, c.bgBoosts[s.key])),
            keyOptions: this.keyOptions.length > 1 ? this.keyOptions.map((a) => ({ attr: a, abbr: a.toUpperCase(), picked: c.keyAttr === a })) : null,
            keyFixed: this.keyOptions.length === 1 ? label(this.keyOptions[0]) : null,
            sets,
        };
    }

    #skillsContext() {
        const c = this.c;
        const auto = this.autoTrained;
        const count = this.trainedCount;
        const trainRows = this.skillList.map((s) => ({
            ...s,
            auto: auto.has(s.slug),
            picked: c.trained.includes(s.slug),
            disabled: auto.has(s.slug) || (!c.trained.includes(s.slug) && c.trained.length >= count),
        }));
        const increases = this.increaseLevels.map((lvl) => {
            const ranks = this.skillRanksAt(lvl - 1);
            const pick = c.increases[lvl];
            return {
                level: lvl,
                cap: RANK_LABELS[skillCap(lvl)],
                options: this.skillList.map((s) => {
                    const rank = ranks[s.slug];
                    return {
                        ...s,
                        rank: RANK_LABELS[rank],
                        picked: pick === s.slug,
                        disabled: pick !== s.slug && (rank < 1 && !c.trained.includes(s.slug) && !auto.has(s.slug) ? rank + 1 > skillCap(lvl) : rank + 1 > skillCap(lvl)),
                    };
                }),
                chosenLabel: pick ? this.skillList.find((s) => s.slug === pick)?.label : null,
            };
        });
        const background = this.docs.background;
        return {
            ready: !!this.docs.class,
            count,
            remaining: Math.max(0, count - c.trained.length),
            trainRows,
            loreText: (background?.system.trainedSkills?.lore ?? []).join(", "),
            overlap: this.overlapSkills.map((slug) => this.skillList.find((x) => x.slug === slug)?.label ?? slug).join(", "),
            increases,
            final: this.skillList
                .map((s) => ({ label: s.label, rank: this.skillRanksAt()[s.slug] }))
                .filter((s) => s.rank > 0)
                .map((s) => `${s.label} (${RANK_LABELS[s.rank]})`)
                .join(", "),
        };
    }

    /** Prerequisite context for a feat taken at a given level */
    #prereqContext(level, excludeSlot) {
        const ranks = this.skillRanksAt(level);
        const byLabel = new Map();
        for (const s of this.skillList) {
            byLabel.set(s.label.toLowerCase(), ranks[s.slug]);
            byLabel.set(s.slug, ranks[s.slug]);
        }
        const featNames = new Set(
            [this.docs.ancestry, this.docs.heritage, this.docs.background, this.docs.class].filter(Boolean).map((d) => d.name.toLowerCase()),
        );
        // Class features gained by this level
        for (const f of Object.values(this.docs.class?.system.items ?? {})) {
            if (f.level <= level) featNames.add(f.name.toLowerCase());
        }
        for (const [slotId, uuid] of Object.entries(this.c.feats)) {
            if (slotId === excludeSlot) continue;
            const slotLevel = Number(slotId.split("-").pop());
            if (slotLevel > level) continue;
            const f = this.featIndex?.find((x) => x.uuid === uuid);
            if (f) featNames.add(f.name.toLowerCase());
        }
        this.allFeatNames ??= new Set((this.featIndex ?? []).map((f) => f.name.toLowerCase()));
        const classRank = (key) => {
            const cls = this.docs.class?.system;
            if (key === "perception") return cls?.perception ?? null;
            if (["fortitude", "reflex", "will"].includes(key)) return cls?.savingThrows?.[key] ?? null;
            return null;
        };
        return {
            skillRanks: ranks,
            lookupSkillRank: (name) => {
                const key = name.toLowerCase().replace(/ saves?$/, "").trim();
                if (byLabel.has(key)) return byLabel.get(key);
                return classRank(key);
            },
            attributes: this.attributesAt(level),
            featNames,
            allFeatNames: this.allFeatNames,
        };
    }

    #featFilter(slot) {
        const anc = this.docs.ancestry;
        const ancestryTraits = [anc && (anc.system.slug || anc.name.slugify()), this.docs.heritage && (this.docs.heritage.system.slug || this.docs.heritage.name.slugify())].filter(Boolean);
        const classSlug = this.classSlug;
        // Feats picked in earlier levels' slots decide which archetypes are open
        const taken = Object.entries(this.c.feats)
            .filter(([id]) => id !== slot.slotId && Number(id.split("-").pop()) < slot.level)
            .map(([, uuid]) => this.featIndex.find((x) => x.uuid === uuid))
            .filter(Boolean);
        const isArchetype = archetypeFeatFilter({ classSlug, className: this.docs.class?.name, taken, archMap: this.archMap });
        switch (slot.groupId) {
            case "ancestry":
                return (f) => f.category === "ancestry" && f.traits.some((t) => ancestryTraits.includes(t));
            case "class":
                return (f) => (f.category === "class" && f.traits.includes(classSlug)) || (slot.level >= 2 && isArchetype(f));
            case "archetype":
                return (f) => isArchetype(f);
            case "skill":
                return (f) => f.category === "skill";
            case "general":
                return (f) => f.category === "general" || f.category === "skill";
            default:
                return () => false;
        }
    }

    #featContext(step) {
        const slot = step.slot;
        const filter = this.#featFilter(slot);
        const ctx = this.#prereqContext(slot.level, slot.slotId);
        const rarity = this.c.rarity;
        const selected = this.c.feats[slot.slotId] ?? null;
        // Feats picked at this level or earlier, in other slots, for the dedication rule
        const taken = Object.entries(this.c.feats)
            .filter(([id]) => id !== slot.slotId && Number(id.split("-").pop()) <= slot.level)
            .map(([, uuid]) => this.featIndex.find((x) => x.uuid === uuid))
            .filter(Boolean);
        const open = openDedication(taken, this.archMap);
        const rows = [];
        for (const f of this.featIndex) {
            if (f.level > slot.level) continue;
            if (f.onlyLevel1 && slot.level > 1) continue;
            if (!filter(f)) continue;
            if (!rarity[f.rarity] && f.uuid !== selected) continue;
            const taken = Object.entries(this.c.feats).filter(([id, u]) => id !== slot.slotId && u === f.uuid).length;
            if (f.maxTakable !== null && taken >= f.maxTakable && f.uuid !== selected) continue;
            const prereqs = f.prerequisites.map((text) => {
                const met = checkPrerequisite(text, ctx);
                return { text, state: met === true ? "met" : met === false ? "unmet" : "unknown" };
            });
            if (open && f.traits.includes("dedication")) prereqs.push(dedicationBlock(open));
            const lock = this.#lockFor(f, prereqs);
            if (this.c.eligibleOnly && lock.locked && f.uuid !== selected) continue;
            rows.push({
                ...f,
                prereqs,
                lock,
                locked: lock.locked,
                selected: f.uuid === selected,
                previewing: this.c.preview?.uuid === f.uuid,
                rarityLabel: f.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[f.rarity]) : null,
            });
        }
        this.currentRows = rows;
        const filtered = applyFeatFilters(rows, this.c.filters);
        return {
            rows: filtered.rows,
            total: filtered.rows.length,
            filters: filtered.filters,
            chosen: selected ? this.featIndex.find((f) => f.uuid === selected) : null,
            search: this.c.search[step.id] ?? "",
            rarity,
            eligibleOnly: this.c.eligibleOnly,
            hint: game.i18n.format("PF2ECC.Create.FeatHint", { group: game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`), level: slot.level }),
            needClass: !this.docs.class,
        };
    }

    #spellsContext() {
        const c = this.c;
        const p = this.spellPlan;
        const tradition = p.tradition;
        const access = this.#access();
        const allowed = new Set([tradition, ...access.traditions].filter(Boolean));
        const rarity = this.c.rarity;
        const isRepertoire = !!p.byRank;
        const active = c.spellRank; // null = cantrips, number = rank
        const rows = [];
        if (tradition) {
            for (const s of this.spellIndex) {
                if (s.isFocus || s.isRitual) continue;
                if (!s.traditions.some((t) => allowed.has(t))) continue;
                if (!rarity[s.rarity]) continue;
                if (active === null) {
                    if (!s.isCantrip) continue;
                    if (c.cantrips.includes(s.uuid)) continue;
                } else {
                    if (s.isCantrip || s.rank > active || s.rank < 1) continue;
                    if (c.spells.some((x) => x.uuid === s.uuid && (!isRepertoire || x.rank === active))) continue;
                }
                const lock = this.#lockFor(s);
                if (this.c.eligibleOnly && lock.locked) continue;
                const pickRank = active === null ? 0 : isRepertoire ? active : s.rank;
                rows.push({
                    ...s,
                    lock,
                    locked: lock.locked,
                    full: !this.canAddSpell(pickRank),
                    pickRank,
                    heightened: isRepertoire && active !== null && s.rank < active,
                    previewing: this.c.preview?.uuid === s.uuid,
                    rarityLabel: s.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[s.rarity]) : null,
                });
            }
        }
        this.currentRows = rows;
        const ranks = [{ rank: "cantrips", label: game.i18n.localize("PF2ECC.Create.Cantrips"), needed: p.cantrips, have: c.cantrips.length, active: active === null }];
        for (let r = 1; r <= p.maxRank; r++) {
            const needed = isRepertoire ? (p.byRank[r] ?? 0) : 0;
            ranks.push({ rank: r, label: String(r), needed, have: c.spells.filter((s) => s.rank === r).length, active: active === r });
        }
        let requirement;
        if (isRepertoire) {
            requirement = game.i18n.format("PF2ECC.Create.SpellsRepertoire", { cantrips: p.cantrips, list: Object.entries(p.byRank).map(([r, n]) => `${n}×${r}`).join(", ") });
        } else if (p.cantrips || p.first || p.any) {
            requirement = game.i18n.format(`PF2ECC.Create.SpellsBook.${p.learnLabel ?? "spellbook"}`, { cantrips: p.cantrips, first: p.first ?? 0, any: p.any, rank: p.maxRank });
        } else {
            requirement = game.i18n.localize("PF2ECC.Create.SpellsList");
        }
        return {
            plan: p,
            tradition,
            traditionLabel: tradition ? game.i18n.localize(CONFIG.PF2E.magicTraditions[tradition] ?? tradition) : null,
            ...this.#traditionContext(p),
            requirement,
            gift: p.gift,
            ranks,
            cantripPicks: c.cantrips.map((uuid, i) => {
                const s = this.spellIndex.find((x) => x.uuid === uuid);
                return { uuid, index: i, name: s?.name ?? uuid, img: s?.img, kind: "cantrip" };
            }),
            spellPicks: c.spells.map((sp, i) => ({ ...sp, index: i, kind: "spell" })),
            rows,
            total: rows.length,
            search: this.c.search.spells ?? "",
            rarity,
            eligibleOnly: this.c.eligibleOnly,
            slots: Object.entries(p.slots).map(([r, n]) => `${r}: ${n}`).join(" · "),
        };
    }

    #languagesContext() {
        const c = this.c;
        const granted = new Set(this.grantedLanguages);
        const ancestryList = new Set(this.docs.ancestry?.system.additionalLanguages?.value ?? []);
        const count = this.languageCount;
        const label = (slug) => game.i18n.localize(CONFIG.PF2E.languages?.[slug] ?? slug);
        const rows = [];
        for (const slug of Object.keys(CONFIG.PF2E.languages ?? {})) {
            if (granted.has(slug)) continue;
            const rarity = this.#languageRarity(slug);
            if (rarity === "unavailable" || rarity === "secret") continue;
            // Common languages and the ancestry's own list are free to pick; others need the GM
            const entry = { uuid: `language:${slug}`, name: label(slug), rarity: ancestryList.has(slug) ? "common" : rarity };
            const lock = this.#lockFor(entry);
            const picked = c.languages.includes(slug);
            rows.push({
                slug,
                name: entry.name,
                lock,
                locked: lock.locked && !picked,
                picked,
                fromAncestry: ancestryList.has(slug),
                rarityLabel: entry.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[entry.rarity] ?? entry.rarity) : null,
                rarity: entry.rarity,
                disabled: !picked && c.languages.length >= count,
            });
        }
        rows.sort((a, b) => Number(b.fromAncestry) - Number(a.fromAncestry) || a.name.localeCompare(b.name));
        this.currentRows = rows.map((r) => ({ ...r, uuid: `language:${r.slug}` }));
        return {
            ready: !!this.docs.ancestry,
            granted: [...granted].map(label).join(", "),
            count,
            remaining: Math.max(0, count - c.languages.length),
            rows,
            isGM: game.user.isGM,
        };
    }

    #gearContext() {
        const c = this.c;
        const remaining = this.budget - this.spent;
        const types = SHOP_TABS[c.shopTab] ?? SHOP_TABS.all;
        const rows = [];
        for (const g of this.gearIndex) {
            if (!types.includes(g.type)) continue;
            if (g.level > c.level) continue;
            if (!c.rarity[g.rarity]) continue;
            const lock = this.#lockFor(g);
            if (c.eligibleOnly && lock.locked) continue;
            rows.push({
                ...g,
                lock,
                locked: lock.locked,
                price: g.cost ? formatCopper(g.cost) : game.i18n.localize("PF2ECC.Gear.Free"),
                perLabel: g.per > 1 ? game.i18n.format("PF2ECC.Gear.Per", { n: g.per }) : "",
                tooDear: g.cost > remaining,
                previewing: c.preview?.uuid === g.uuid,
                rarityLabel: g.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[g.rarity]) : null,
            });
        }
        this.currentRows = rows;
        return {
            rows,
            total: rows.length,
            tabs: Object.keys(SHOP_TABS).map((key) => ({ key, label: game.i18n.localize(`PF2ECC.Gear.Tab.${key}`), active: key === c.shopTab })),
            cart: c.cart.map((it) => ({ ...it, line: formatCopper(it.cost * it.qty) })),
            kit: this.#kitContext(),
            budget: formatCopper(this.budget),
            spent: formatCopper(this.spent),
            remaining: formatCopper(remaining),
            search: c.search.gear ?? "",
            rarity: c.rarity,
            eligibleOnly: c.eligibleOnly,
        };
    }

    #kitContext() {
        if (!this.classSlug) return { ready: false };
        const kit = kitFor(this.classSlug);
        const taking = this.c.gearMode === "kit";
        const label = (pairs) => pairs.map(([name, qty]) => (qty > 1 ? `${name} ×${qty}` : name));
        return {
            ready: true,
            taking,
            className: this.docs.class?.name ?? "",
            price: formatCopper(kit.price),
            items: label(kit.items),
            generic: !!kit.generic,
            deityWeapon: !!kit.deityWeapon,
            options: kit.options.map((o, i) => ({ index: i, label: optionLabel(o), price: formatCopper(o.price), checked: this.c.kitOptions.includes(i) })),
            total: formatCopper(this.kitCost),
        };
    }

    /** Options for the bloodline / patron / eidolon, and which traditions the pick allows */
    get subclassOptions() {
        const sub = SUBCLASS[this.classSlug];
        if (!sub) return [];
        if (sub.eidolons) return EIDOLONS.map((e) => ({ id: e.name, name: e.name, traditions: e.traditions }));
        return (this.subIndex?.[sub.tag] ?? []).map((e) => ({ id: e.uuid, name: e.name, traditions: e.traditions }));
    }

    #traditionContext(p) {
        if (!p.chooseTradition) return { subclass: null };
        const c = this.c;
        const options = this.subclassOptions;
        const picked = options.find((o) => o.id === c.subclass) ?? null;
        const allowed = picked?.traditions ?? [];
        const label = (t) => game.i18n.localize(CONFIG.PF2E.magicTraditions[t] ?? t);
        return {
            subclass: {
                label: game.i18n.localize(SUBCLASS[this.classSlug].label),
                options: options.map((o) => ({ id: o.id, name: o.name, selected: o.id === c.subclass })),
                // A pick with several traditions (draconic bloodline, dragon eidolon) lets the player choose among those only
                traditionChoices: allowed.length > 1 ? allowed.map((t) => ({ slug: t, label: label(t), selected: t === c.tradition })) : null,
                unknown: !!picked && !allowed.length,
            },
            // The GM can always set any tradition
            gmTraditions: game.user.isGM ? TRADITION_KEYS.map((t) => ({ slug: t, label: label(t), selected: t === c.tradition })) : null,
        };
    }

    #reviewContext(steps) {
        const c = this.c;
        const mods = this.attributesAt();
        const sections = [
            { icon: ICONS.basics, label: game.i18n.localize("PF2ECC.Create.Name"), value: `${c.name} · ${game.i18n.localize("PF2ECC.Level")} ${c.level}`, stepId: "basics" },
            ...ABC_TYPES.map((t) => ({ icon: ICONS[t], label: game.i18n.localize(`PF2ECC.Create.Step.${t.capitalize()}`), value: this.docs[t]?.name ?? "—", img: this.docs[t]?.img, missing: !this.docs[t], stepId: t })),
            { icon: ICONS.attributes, label: game.i18n.localize("PF2ECC.Create.Step.Attributes"), value: ATTRIBUTES.map((a) => `${a.toUpperCase()} ${mods[a] >= 0 ? "+" : ""}${mods[a]}`).join("  "), missing: !this.#isComplete({ type: "attributes" }), stepId: "attributes" },
            { icon: ICONS.languages, label: game.i18n.localize("PF2ECC.Create.Step.Languages"), value: [...this.grantedLanguages, ...c.languages].map((l) => game.i18n.localize(CONFIG.PF2E.languages?.[l] ?? l)).join(", ") || "—", missing: !this.#isComplete({ type: "languages" }), stepId: "languages" },
            { icon: ICONS.skills, label: game.i18n.localize("PF2ECC.Create.Step.Skills"), value: this.#skillsContext().final || "—", missing: !this.#isComplete({ type: "skills" }), stepId: "skills" },
        ];
        for (const slot of this.featSlots) {
            const f = c.feats[slot.slotId] ? this.featIndex?.find((x) => x.uuid === c.feats[slot.slotId]) : null;
            sections.push({ icon: ICONS[`feat-${slot.groupId}`], label: `${game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`)} (${slot.level})`, value: f?.name ?? "—", img: f?.img, missing: !f, stepId: slot.slotId });
        }
        if (this.spellPlan) {
            sections.push({
                icon: ICONS.spells,
                label: game.i18n.localize("PF2ECC.Create.Step.Spells"),
                value: game.i18n.format("PF2ECC.Create.SpellCount", { cantrips: c.cantrips.length, spells: c.spells.length }),
                missing: !this.#isComplete({ type: "spells" }),
                stepId: "spells",
            });
        }
        if (c.importGear) {
            const m = c.importGear.money;
            const coins = ["pp", "gp", "sp", "cp"].filter((k) => m[k]).map((k) => `${m[k]} ${k}`).join(", ") || "0 gp";
            sections.push({ icon: "fa-solid fa-coins", label: game.i18n.localize("PF2ECC.Import.Gear"), value: game.i18n.format("PF2ECC.Import.GearValue", { n: c.importGear.items.length, coins }) });
        } else {
            sections.push({
                icon: "fa-solid fa-store",
                label: game.i18n.localize("PF2ECC.Create.Step.Gear"),
                value: (this.kit ? `${game.i18n.format("PF2ECC.Gear.KitSummary", { name: this.docs.class?.name ?? "" })} · ` : "") + game.i18n.format("PF2ECC.Gear.Summary", { n: c.cart.reduce((s, it) => s + it.qty, 0), left: formatCopper(this.budget - this.spent) }),
                stepId: "gear",
            });
        }
        return { sections, missingCount: sections.filter((s) => s.missing).length };
    }

    /* -------------------------------------------- */
    /*  Rendering                                   */
    /* -------------------------------------------- */

    async _onRender(context, options) {
        await super._onRender(context, options);
        const html = this.element;
        const search = html.querySelector("input.pcc-search");
        if (search) {
            const key = this.#currentStep().type === "abc" ? this.c.stepId : this.c.stepId;
            const apply = () => {
                const q = search.value.trim().toLowerCase();
                this.c.search[key] = search.value;
                let shown = 0;
                for (const row of html.querySelectorAll(".pcc-list [data-search]")) {
                    const match = !q || row.dataset.search.includes(q);
                    row.hidden = !match;
                    if (match) shown += 1;
                }
                const counter = html.querySelector(".pcc-count");
                if (counter) counter.textContent = String(shown);
            };
            search.addEventListener("input", foundry.utils.debounce(apply, 120));
            if (search.value) apply();
        }
        for (const box of html.querySelectorAll("input[data-rarity]")) {
            box.addEventListener("change", () => {
                this.c.rarity[box.dataset.rarity] = box.checked;
                this.render();
            });
        }
        html.querySelector("input[data-eligible]")?.addEventListener("change", (ev) => {
            this.c.eligibleOnly = ev.currentTarget.checked;
            this.render();
        });
        for (const sel of html.querySelectorAll("select[data-filter]")) {
            sel.addEventListener("change", () => {
                this.c.filters[sel.dataset.filter] = sel.value || null;
                this.render();
            });
        }
        html.querySelector("input[name='pcc-name']")?.addEventListener("change", (ev) => {
            this.c.name = ev.currentTarget.value;
            this.render();
        });
        html.querySelector("input[name='pcc-level']")?.addEventListener("change", (ev) => {
            this.#setLevel(Number(ev.currentTarget.value));
        });
        html.querySelector("select[name='pcc-subclass']")?.addEventListener("change", (ev) => {
            this.c.subclass = ev.currentTarget.value || null;
            const picked = this.subclassOptions.find((o) => o.id === this.c.subclass);
            const next = picked?.traditions.length === 1 ? picked.traditions[0] : null;
            if (next !== this.c.tradition) {
                this.c.tradition = next;
                this.c.cantrips = [];
                this.c.spells = [];
            }
            this.render();
        });
        html.querySelector("select[name='pcc-tradition']")?.addEventListener("change", (ev) => {
            const value = ev.currentTarget.value || null;
            const picked = this.subclassOptions.find((o) => o.id === this.c.subclass);
            // Players may only choose among the traditions their bloodline / eidolon allows
            if (!game.user.isGM && value && !picked?.traditions.includes(value)) return this.render();
            this.c.tradition = value;
            this.c.cantrips = [];
            this.c.spells = [];
            this.render();
        });
    }

    #setLevel(level) {
        level = Math.clamp(Math.round(level) || 1, 1, 20);
        this.c.level = level;
        // Drop choices beyond the new level
        for (const lvl of BOOST_LEVELS) if (lvl > level) this.c.lvlBoosts[lvl] = [];
        for (const lvl of Object.keys(this.c.increases)) if (Number(lvl) > level) delete this.c.increases[lvl];
        for (const slotId of Object.keys(this.c.feats)) if (Number(slotId.split("-").pop()) > level) delete this.c.feats[slotId];
        this.#trimSpells();
        // Starting wealth may have dropped: put back the last purchases until the cart fits
        while (this.spent > this.budget && this.c.cart.length) {
            const last = this.c.cart.at(-1);
            if (last.qty > 1) last.qty -= 1;
            else this.c.cart.pop();
        }
        while (this.spent > this.budget && this.c.kitOptions.length) this.c.kitOptions.pop();
        this.c.cart = this.c.cart.filter((it) => (this.gearIndex?.find((g) => g.uuid === it.uuid)?.level ?? 0) <= level);
        this.render();
    }

    /** Remove spell picks the current plan no longer allows (rank too high, too many) */
    #trimSpells() {
        const p = this.spellPlan;
        if (!p) {
            this.c.cantrips = [];
            this.c.spells = [];
            return;
        }
        this.c.spells = this.c.spells.filter((s) => s.rank <= p.maxRank);
        this.c.cantrips = this.c.cantrips.slice(0, p.cantrips);
    }

    async #loadPreview(uuid) {
        if (this.previewCache.has(uuid)) return this.previewCache.get(uuid);
        const doc = await fromUuid(uuid);
        if (!doc) return null;
        const TextEditor = foundry.applications.ux.TextEditor.implementation;
        const html = await TextEditor.enrichHTML(doc.system.description?.value ?? "", { relativeTo: doc, secrets: false });
        const traits = (doc.system.traits?.value ?? []).map((t) => ({
            slug: t,
            label: game.i18n.localize(CONFIG.PF2E.featTraits?.[t] ?? CONFIG.PF2E.spellTraits?.[t] ?? CONFIG.PF2E.creatureTraits?.[t] ?? t),
        }));
        const rarity = doc.system.traits?.rarity;
        if (rarity && rarity !== "common") traits.unshift({ slug: rarity, label: game.i18n.localize(CONFIG.PF2E.rarityTraits[rarity]), rarity: true });
        const type = doc.type;
        const data = {
            uuid,
            name: doc.name,
            img: doc.img,
            html,
            level: ["feat", "spell"].includes(type) ? doc.system.level?.value : null,
            typeLabel: type === "spell" ? game.i18n.localize("PF2ECC.Rank") : game.i18n.localize("PF2ECC.Level"),
            traits,
            facts: ["ancestry", "background", "class"].includes(type) ? this.#abcFacts(type, doc.system) : null,
            prerequisites: (doc.system.prerequisites?.value ?? []).map((p) => p.value).join("; "),
        };
        this.previewCache.set(uuid, data);
        return data;
    }

    #goto(stepId) {
        this.c.stepId = stepId;
        this.c.visited.add(stepId);
        const step = this.#currentStep();
        const current = step.type === "abc" ? this.c.picks[step.abc] : step.type === "feat" ? this.c.feats[step.slot.slotId] : null;
        this.c.preview = current ? this.previewCache.get(current) ?? null : null;
        if (step.type === "spells" && this.c.spellRank === undefined) this.c.spellRank = null;
        this.render();
    }

    /* -------------------------------------------- */
    /*  Actions                                     */
    /* -------------------------------------------- */

    static #onGoto(event, target) {
        this.#goto(target.dataset.step);
    }

    static #onNext() {
        const steps = this.steps;
        const i = steps.indexOf(this.#currentStep(steps));
        if (i < steps.length - 1) this.#goto(steps[i + 1].id);
    }

    static #onPrev() {
        const steps = this.steps;
        const i = steps.indexOf(this.#currentStep(steps));
        if (i > 0) this.#goto(steps[i - 1].id);
    }

    static async #onPreview(event, target) {
        this.c.preview = await this.#loadPreview(target.dataset.uuid);
        this.render();
    }

    static async #onPickAbc(event, target) {
        const step = this.#currentStep();
        if (step.type !== "abc") return;
        const uuid = target.dataset.uuid;
        this.c.preview = await this.#loadPreview(uuid);
        const row = this.currentRows?.find((r) => r.uuid === uuid);
        if (row?.locked) return this.render();
        const type = step.abc;
        if (this.c.picks[type] !== uuid) {
            this.c.picks[type] = uuid;
            this.docs[type] = await fromUuid(uuid);
            // Changing an earlier choice resets the choices that depend on it
            if (type === "ancestry") {
                this.c.picks.heritage = null;
                this.docs.heritage = null;
                this.c.ancBoosts = {};
                this.c.languages = [];
                for (const id of Object.keys(this.c.feats)) if (id.startsWith("ancestry-")) delete this.c.feats[id];
            }
            if (type === "background") this.c.bgBoosts = {};
            if (type === "class") {
                this.c.keyAttr = null;
                this.c.feats = {};
                this.c.increases = {};
                this.c.tradition = null;
                this.c.subclass = null;
                this.c.cantrips = [];
                this.c.spells = [];
            }
            if (type === "background" || type === "class") this.c.trained = this.c.trained.filter((s) => !this.autoTrained.has(s));
        }
        this.render();
    }

    static #onBoost(event, target) {
        const { source, key, attr } = target.dataset;
        const c = this.c;
        if (source === "anc") c.ancBoosts[key] = c.ancBoosts[key] === attr ? null : attr;
        else if (source === "bg") c.bgBoosts[key] = c.bgBoosts[key] === attr ? null : attr;
        else if (source === "key") c.keyAttr = attr;
        else {
            const set = c.lvlBoosts[Number(source)];
            if (set.includes(attr)) set.splice(set.indexOf(attr), 1);
            else if (set.length < 4) set.push(attr);
        }
        // Fewer trained skills and languages may now be allowed if Intelligence went down
        const max = this.trainedCount;
        if (c.trained.length > max) c.trained = c.trained.slice(0, max);
        if (c.languages.length > this.languageCount) c.languages = c.languages.slice(0, this.languageCount);
        this.render();
    }

    static #onToggleAlt() {
        this.c.altBoosts = !this.c.altBoosts;
        this.c.ancBoosts = {};
        this.render();
    }

    static #onTrainSkill(event, target) {
        const slug = target.dataset.skill;
        const list = this.c.trained;
        if (list.includes(slug)) list.splice(list.indexOf(slug), 1);
        else if (list.length < this.trainedCount && !this.autoTrained.has(slug)) list.push(slug);
        // Increases chosen later may no longer be valid
        this.c.increases = {};
        this.render();
    }

    static #onIncreaseSkill(event, target) {
        const lvl = Number(target.dataset.level);
        const slug = target.dataset.skill;
        if (this.c.increases[lvl] === slug) delete this.c.increases[lvl];
        else {
            const rank = this.skillRanksAt(lvl - 1)[slug];
            if (rank + 1 > skillCap(lvl)) return;
            this.c.increases[lvl] = slug;
            // Later increases may depend on this one; drop any that are now over the cap
            for (const later of this.increaseLevels.filter((l) => l > lvl)) {
                const s = this.c.increases[later];
                if (s && this.skillRanksAt(later - 1)[s] + 1 > skillCap(later)) delete this.c.increases[later];
            }
        }
        this.render();
    }

    static async #onChooseFeat(event, target) {
        const step = this.#currentStep();
        if (step.type !== "feat") return;
        const uuid = target.dataset.uuid;
        this.c.preview = await this.#loadPreview(uuid);
        const row = this.currentRows?.find((r) => r.uuid === uuid);
        if (!row?.locked) this.c.feats[step.slot.slotId] = uuid;
        this.render();
    }

    static #onClearFeat() {
        const step = this.#currentStep();
        if (step.type === "feat") delete this.c.feats[step.slot.slotId];
        this.render();
    }

    static #onAddSpell(event, target) {
        event.stopPropagation();
        const uuid = target.dataset.uuid;
        const row = this.currentRows?.find((r) => r.uuid === uuid);
        if (!row || row.locked) return;
        const rank = row.isCantrip ? 0 : Number(target.dataset.rank);
        if (!this.canAddSpell(rank)) {
            ui.notifications.warn(game.i18n.localize("PF2ECC.Spells.Full"));
            return;
        }
        if (row.isCantrip) {
            this.c.cantrips.push(uuid);
        } else {
            this.c.spells.push({ uuid, name: row.name, img: row.img, rank: Number(target.dataset.rank), baseRank: row.rank });
        }
        this.render();
    }

    static #onRemoveSpell(event, target) {
        event.stopPropagation();
        const i = Number(target.dataset.index);
        if (target.dataset.kind === "cantrip") this.c.cantrips.splice(i, 1);
        else this.c.spells.splice(i, 1);
        this.render();
    }

    static #onSpellRank(event, target) {
        this.c.spellRank = target.dataset.rank === "cantrips" ? null : Number(target.dataset.rank);
        this.render();
    }

    static async #onRequestAccess(event, target) {
        const uuid = target.dataset.uuid;
        const row = this.currentRows?.find((r) => r.uuid === uuid);
        if (!row) return;
        await ChatMessage.create({
            content: `<div class="pf2e-cc-request">
                <p>${game.i18n.format("PF2ECC.Request.Body", { actor: this.c.name || this.actor.name, item: uuid.startsWith("language:") ? `<strong>${row.name}</strong> (${game.i18n.localize("PF2ECC.Create.Language")})` : `@UUID[${uuid}]{${row.name}}` })}</p>
                <p class="reason">${row.lock.reasons.join(" ")}</p>
                <p class="status">${game.i18n.localize("PF2ECC.Request.Pending")}</p>
            </div>`,
            whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
            speaker: ChatMessage.getSpeaker({ actor: this.actor }),
            flags: { [MODULE_ID]: { request: { actorUuid: this.actor.uuid, uuid, name: row.name, status: "pending" } } },
        });
        this.c.requested.add(uuid);
        ui.notifications.info(game.i18n.format("PF2ECC.Request.Sent", { item: row.name }));
        this.render();
    }

    static async #onGrantAccess(event, target) {
        if (!game.user.isGM) return;
        await grantAccess(this.actor, target.dataset.uuid);
    }

    static #onClearFilters() {
        this.c.filters = {};
        this.render();
    }

    static async #onPickLanguage(event, target) {
        const slug = target.dataset.slug;
        const list = this.c.languages;
        if (list.includes(slug)) list.splice(list.indexOf(slug), 1);
        else {
            const row = this.currentRows?.find((r) => r.slug === slug);
            if (!row) return;
            if (row.locked) {
                // Locked (uncommon/rare): GM unlocks straight away, a player asks
                if (game.user.isGM) await grantAccess(this.actor, row.uuid);
                else if (!this.c.requested.has(row.uuid)) await CharacterCreator.#onRequestAccess.call(this, event, { dataset: { uuid: row.uuid } });
                return this.render();
            }
            if (list.length < this.languageCount) list.push(slug);
        }
        this.render();
    }

    static #onBuyGear(event, target) {
        event.stopPropagation?.();
        const uuid = target.dataset.uuid;
        const g = this.gearIndex?.find((x) => x.uuid === uuid);
        const row = this.currentRows?.find((x) => x.uuid === uuid);
        const inCart = this.c.cart.find((x) => x.uuid === uuid);
        if (!g || (row?.locked && !inCart)) return;
        if (this.spent + g.cost > this.budget) {
            ui.notifications.warn(game.i18n.localize("PF2ECC.Gear.TooDear"));
            return;
        }
        if (inCart) inCart.qty += 1;
        else this.c.cart.push({ uuid, name: g.name, img: g.img, cost: g.cost, qty: 1 });
        this.render();
    }

    static #onGearMode(event, target) {
        const mode = target.dataset.mode === "kit" ? "kit" : "gold";
        const before = this.c.gearMode;
        this.c.gearMode = mode;
        if (mode === "kit" && this.spent > this.budget) {
            this.c.gearMode = before;
            ui.notifications.warn(game.i18n.localize("PF2ECC.Gear.TooDear"));
        }
        this.render();
    }

    static #onKitOption(event, target) {
        const i = Number(target.dataset.index);
        const list = this.c.kitOptions;
        if (list.includes(i)) list.splice(list.indexOf(i), 1);
        else {
            list.push(i);
            if (this.spent > this.budget) {
                list.pop();
                ui.notifications.warn(game.i18n.localize("PF2ECC.Gear.TooDear"));
            }
        }
        this.render();
    }

    static #onSellGear(event, target) {
        event.stopPropagation?.();
        const i = this.c.cart.findIndex((x) => x.uuid === target.dataset.uuid);
        if (i < 0) return;
        if (this.c.cart[i].qty > 1) this.c.cart[i].qty -= 1;
        else this.c.cart.splice(i, 1);
        this.render();
    }

    static #onShopTab(event, target) {
        this.c.shopTab = target.dataset.tab;
        this.render();
    }

    static async #onImportPathbuilder() {
        const content = `<p>${game.i18n.localize("PF2ECC.Import.Help")}</p>
            <textarea name="pbinput" rows="6" style="width:100%;font-family:monospace" placeholder="123456"></textarea>`;
        const input = await DialogV2.prompt({
            window: { title: game.i18n.localize("PF2ECC.Import.Title"), icon: "fa-solid fa-file-import" },
            content,
            ok: { label: game.i18n.localize("PF2ECC.Import.Button"), callback: (event, button) => button.form.elements.pbinput.value },
            rejectClose: false,
        });
        if (!input) return;
        this.c.busy = true;
        this.render();
        try {
            const build = await readPathbuilder(input);
            const notes = await applyPathbuilder(this, build);
            ui.notifications.info(game.i18n.format("PF2ECC.Import.Done", { name: this.c.name, n: notes.length }));
            this.c.busy = false;
            for (const s of this.steps) this.c.visited.add(s.id);
            this.#goto("review");
        } catch (err) {
            console.error(`${MODULE_ID} | Pathbuilder import failed`, err);
            ui.notifications.error(err.message || game.i18n.localize("PF2ECC.Import.Failed"));
            this.c.busy = false;
            this.render();
        }
    }

    async _onClose(options) {
        Hooks.off("updateActor", this.hookId);
        return super._onClose?.(options);
    }

    static async #onConfirm() {
        if (this.c.busy) return;
        const missing = this.steps.filter((s) => !this.#isComplete(s));
        if (!this.docs.ancestry || !this.docs.background || !this.docs.class) {
            ui.notifications.warn(game.i18n.localize("PF2ECC.Create.NeedABC"));
            return;
        }
        let content = `<p>${game.i18n.format("PF2ECC.Create.ConfirmBody", { name: this.c.name, level: this.c.level })}</p>`;
        if (missing.length) {
            content += `<p class="pcc-warning">${game.i18n.localize("PF2ECC.Confirm.Missing")}</p><ul>${missing.map((s) => `<li>${s.raw ? s.label : game.i18n.localize(s.label)}</li>`).join("")}</ul>`;
        }
        const ok = await DialogV2.confirm({ window: { title: game.i18n.localize("PF2ECC.Create.ConfirmTitle") }, content, rejectClose: false });
        if (!ok) return;
        this.c.busy = true;
        this.render();
        try {
            await buildCharacter(this.actor, this);
            ui.notifications.info(game.i18n.format("PF2ECC.Create.Done", { name: this.c.name, level: this.c.level }));
            await this.close();
            this.actor.sheet?.render(true);
        } catch (err) {
            console.error(`${MODULE_ID} | Character creation failed`, err);
            ui.notifications.error(game.i18n.localize("PF2ECC.Error.Apply"));
            this.c.busy = false;
            this.render();
        }
    }
}

/* -------------------------------------------- */
/*  Building the character                      */
/* -------------------------------------------- */

/**
 * Write every creator choice onto the (blank) character.
 * Order: ancestry/heritage/background/class items (the system adds their features), then level,
 * boosts and skills in one update, then feats slot by slot, then spellcasting, then gold.
 */
export async function buildCharacter(actor, creator) {
    const c = creator.c;
    const docs = creator.docs;

    // 0. Start clean at level 1 with the chosen name
    await actor.update({ name: c.name, "system.details.level.value": 1, "prototypeToken.name": c.name });

    // 1. Ancestry, heritage, background and class, with their boost selections baked in
    const ancSource = docs.ancestry.toObject();
    if (c.altBoosts) {
        ancSource.system.alternateAncestryBoosts = [c.ancBoosts.alt0, c.ancBoosts.alt1].filter(Boolean);
    } else {
        for (const [key, attr] of Object.entries(c.ancBoosts)) {
            if (attr && ancSource.system.boosts[key]) ancSource.system.boosts[key].selected = attr;
        }
    }
    const bgSource = docs.background.toObject();
    for (const [key, attr] of Object.entries(c.bgBoosts)) {
        if (attr && bgSource.system.boosts[key]) bgSource.system.boosts[key].selected = attr;
    }
    const clsSource = docs.class.toObject();
    clsSource.system.keyAbility.selected = creator.keyAttr;

    await actor.createEmbeddedDocuments("Item", [ancSource]);
    if (docs.heritage) await actor.createEmbeddedDocuments("Item", [docs.heritage.toObject()]);
    await actor.createEmbeddedDocuments("Item", [bgSource]);
    await actor.createEmbeddedDocuments("Item", [clsSource]);

    // 2. Level, attribute boosts, skills
    const update = { "system.details.level.value": c.level };
    for (const lvl of creator.boostSets) update[`system.build.attributes.boosts.${lvl}`] = [...c.lvlBoosts[lvl]];
    if (c.languages.length) update["system.details.languages.value"] = [...c.languages];
    const ranks = creator.skillRanksAt(c.level);
    const auto = creator.autoTrained;
    for (const [slug, rank] of Object.entries(ranks)) {
        // Write any skill the player trained or increased; class/background training is automatic
        if (rank > 1 || (rank === 1 && !auto.has(slug))) update[`system.skills.${slug}.rank`] = rank;
    }
    await actor.update(update);

    // 3. Feats, in level order
    for (const slot of creator.featSlots) {
        const uuid = c.feats[slot.slotId];
        if (!uuid) continue;
        try {
            const feat = await fromUuid(uuid);
            if (feat) await actor.feats.insertFeat(feat, { groupId: slot.groupId, slotId: slot.slotId });
        } catch (err) {
            console.error(`${MODULE_ID} | Failed to add feat ${uuid}`, err);
        }
    }

    // 4. Spellcasting
    const plan = creator.spellPlan;
    // The PF2e system asks for the bloodline or patron when the class is added. If the player picked a
    // different one there, follow what is actually on the character.
    const sub = SUBCLASS[creator.classSlug];
    if (plan && sub?.tag) {
        const feature = actor.itemTypes.feat.find((f) => (f.system.traits?.otherTags ?? []).includes(sub.tag));
        const actual = feature ? traditionsFromFeature(feature.system) : [];
        if (actual.length === 1 && actual[0] !== plan.tradition) {
            ui.notifications.warn(game.i18n.format("PF2ECC.Create.TraditionChanged", { name: feature.name, tradition: actual[0] }));
            plan.tradition = actual[0];
        }
    }
    if (plan && plan.tradition) {
        const slug = creator.classSlug;
        const specs = CLASS_CASTING[slug] ?? [];
        const start = STARTING_SPELLS[slug] ?? {};
        const entryIds = [];
        for (const spec of specs) {
            const slots = {};
            for (let r = 0; r <= 10; r++) {
                const max = r === 0 ? (spec === specs[0] ? (start.prepCantrips ?? 0) : 0) : baseSlots(spec.table, c.level, r);
                slots[`slot${r}`] = { max, value: spec.category === "spontaneous" ? max : 0, prepared: [] };
            }
            const isApparition = spec.note === "apparition";
            const [entry] = await actor.createEmbeddedDocuments("Item", [
                {
                    name: game.i18n.format(isApparition ? "PF2ECC.Create.ApparitionEntry" : "PF2ECC.Create.EntryName", { class: docs.class.name }),
                    type: "spellcastingEntry",
                    system: {
                        ability: { value: creator.keyAttr ?? "int" },
                        tradition: { value: plan.tradition },
                        prepared: { value: spec.category },
                        proficiency: { slug: "", value: 1 },
                        showSlotlessLevels: { value: false },
                        slots,
                    },
                },
            ]);
            entryIds.push(entry.id);
        }

        const entry = actor.items.get(entryIds[0]);
        const added = new Set();
        const addSpell = async (uuid, rank) => {
            // Imported repertoires often already list the bloodline spells, so skip repeats
            const key = `${uuid}@${rank}`;
            if (added.has(key)) return;
            added.add(key);
            const spell = await fromUuid(uuid);
            if (!spell) return;
            if (entry.spells?.addSpell) await entry.spells.addSpell(spell, { groupId: rank === 0 ? "cantrips" : rank });
            else {
                const source = spell.toObject();
                source.system.location = { value: entry.id, ...(rank > spell.system.level.value ? { heightenedLevel: rank } : {}) };
                await actor.createEmbeddedDocuments("Item", [source]);
            }
        };
        // Sorcerer: bloodline gift spells for each rank, plus the bloodline cantrip
        if (plan.gift) {
            const gifts = sorcerousGifts(actor);
            if (gifts[0]) await addSpell(gifts[0], 0);
            for (let r = 1; r <= plan.maxRank && r <= 9; r++) if (gifts[r]) await addSpell(gifts[r], r);
        }
        for (const uuid of c.cantrips) await addSpell(uuid, 0);
        for (const sp of c.spells) await addSpell(sp.uuid, sp.rank);
        // Necromancer: harm is always in the dirge
        for (const name of start.autoSpells ?? []) {
            const hit = (await getIndex("spell")).find((s) => s.slug === name);
            if (hit) await addSpell(hit.uuid, 1);
        }
    }

    // 5. Starting wealth (or the imported gear and coins) and full HP
    if (c.importGear) {
        const sources = [];
        for (const it of c.importGear.items) {
            const doc = await fromUuid(it.uuid);
            if (!doc) continue;
            const src = doc.toObject();
            src.system.quantity = it.qty;
            sources.push(src);
        }
        if (sources.length) await actor.createEmbeddedDocuments("Item", sources);
        const money = Object.fromEntries(Object.entries(c.importGear.money).filter(([, v]) => v > 0));
        if (Object.keys(money).length && actor.inventory?.addCurrency) await actor.inventory.addCurrency(money);
    } else {
        // Class kit (if taken), gear bought in the shop, then whatever money is left over
        const sources = [];
        const kit = creator.kit;
        if (kit) {
            const pairs = [...kit.items, ...creator.c.kitOptions.flatMap((i) => kit.options[i]?.items ?? [])];
            const missing = [];
            for (const it of await resolveKitItems(pairs)) {
                const doc = it.uuid ? await fromUuid(it.uuid) : null;
                if (!doc) {
                    missing.push(it.name);
                    continue;
                }
                const src = doc.toObject();
                // Kits (the Adventurer's Pack) are unpacked by the PF2e system when added to the character
                if (src.type !== "kit") src.system.quantity = it.qty;
                sources.push(src);
            }
            if (missing.length) ui.notifications.warn(game.i18n.format("PF2ECC.Gear.KitMissing", { list: missing.join(", ") }));
        }
        for (const it of c.cart) {
            const doc = await fromUuid(it.uuid);
            if (!doc) continue;
            const src = doc.toObject();
            // GUESS: one purchase buys the compendium item as it comes (ammunition already holds its batch of 10)
            src.system.quantity = (src.system.quantity || 1) * it.qty;
            sources.push(src);
        }
        if (sources.length) await actor.createEmbeddedDocuments("Item", sources);
        const left = Math.max(0, creator.budget - creator.spent);
        const coins = { gp: Math.floor(left / 100), sp: Math.floor((left % 100) / 10), cp: left % 10 };
        const money = Object.fromEntries(Object.entries(coins).filter(([, v]) => v > 0));
        if (Object.keys(money).length && actor.inventory?.addCurrency) await actor.inventory.addCurrency(money);
    }
    await actor.update({ "system.attributes.hp.value": actor.hitPoints?.max ?? actor.system.attributes.hp.max });

    if (game.settings.get(MODULE_ID, "chatMessage")) {
        await ChatMessage.create({
            content: `<div class="pf2e-cc-chat"><h3><i class="fa-solid fa-user-plus"></i> ${game.i18n.format("PF2ECC.Create.Chat", { name: c.name, level: c.level })}</h3><p>${creator.docs.ancestry.name}${docs.heritage ? ` (${docs.heritage.name})` : ""} · ${docs.background.name} · ${docs.class.name}</p></div>`,
            speaker: ChatMessage.getSpeaker({ actor }),
        });
    }
}

/** A character counts as blank if it has no ancestry, background or class yet */
export function isBlankCharacter(actor) {
    return actor?.type === "character" && !actor.ancestry && !actor.background && !actor.class;
}
