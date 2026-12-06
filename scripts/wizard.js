/**
 * The level-up wizard window.
 */
import { applyLevelUp } from "./apply.js";
import { ATTRIBUTES, MODULE_ID, RANK_LABELS, applyFeatFilters, checkPrerequisite, dedicationBlock, getArchetypeMap, getIndex, grantAccess, openDedication } from "./data.js";
import { buildPlan } from "./plan.js";
import { getPlan } from "./planner.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const STEP_ICONS = {
    overview: "fa-solid fa-flag-checkered",
    hp: "fa-solid fa-heart",
    features: "fa-solid fa-star",
    boosts: "fa-solid fa-dumbbell",
    skills: "fa-solid fa-graduation-cap",
    newSkill: "fa-solid fa-book-open",
    "feat-ancestry": "fa-solid fa-dna",
    "feat-class": "fa-solid fa-shield-halved",
    "feat-skill": "fa-solid fa-screwdriver-wrench",
    "feat-general": "fa-solid fa-user",
    "feat-archetype": "fa-solid fa-masks-theater",
    spells: "fa-solid fa-wand-sparkles",
    review: "fa-solid fa-scroll",
};

const ACTION_GLYPHS = { 1: "1", 2: "2", 3: "3", reaction: "R", free: "F" };

export class LevelUpWizard extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(actor, options = {}) {
        super({ ...options, id: `pf2e-cc-${actor.id}` });
        this.actor = actor;
        this.plan = buildPlan(actor);
        this.wiz = {
            stepId: "overview",
            visited: new Set(["overview"]),
            boosts: [],
            skillIncrease: null,
            newSkill: null,
            feats: {},
            spells: {},
            applySlots: {},
            spellRank: {},
            swaps: {},
            search: {},
            rarity: { common: true, uncommon: true, rare: true, unique: true },
            filters: {},
            requested: new Set(),
            eligibleOnly: false,
            preview: null,
            busy: false,
        };
        this.previewCache = new Map();
        // Re-render when the GM unlocks something for this character
        this.hookId = Hooks.on("updateActor", (doc, changes) => {
            if (doc === this.actor && changes.flags?.[MODULE_ID] && this.rendered) this.render();
        });
        this.featIndex = null;
        this.spellIndex = null;
        this.#applyPlannedChoices();
    }

    /** Fill in boosts and the skill increase the player planned in the Build Planner, if still allowed */
    #applyPlannedChoices() {
        const plan = getPlan(this.actor);
        const to = this.plan.to;
        const b = this.plan.boosts;
        const boosts = plan.get(`boosts-${to}`);
        if (boosts?.kind === "boosts" && b.bucket === to && !b.gradual && b.count === 4) {
            const attrs = [...new Set(boosts.attrs ?? [])].filter((a) => ATTRIBUTES.includes(a)).slice(0, 4);
            if (attrs.length) {
                this.wiz.boosts = attrs;
                this.wiz.plannedBoosts = true;
            }
        }
        const inc = plan.get(`skillinc-${to}`);
        if (inc?.kind === "skillinc" && this.plan.skillIncrease) {
            const row = this.#skillRows().find((r) => r.key === inc.key);
            const newRank = row ? row.rank + 1 : 0;
            if (row && newRank <= this.plan.maxSkillRank) {
                this.wiz.skillIncrease = { key: row.key, type: row.type, id: row.id, label: row.label, newRank, newRankLabel: RANK_LABELS[newRank] };
                this.wiz.plannedSkill = true;
            }
        }
    }

    static DEFAULT_OPTIONS = {
        classes: ["pf2e-cc"],
        tag: "div",
        position: { width: 1040, height: 740 },
        window: { resizable: true, icon: "fa-solid fa-angles-up" },
        actions: {
            clearFilters: LevelUpWizard.#onClearFilters,
            goto: LevelUpWizard.#onGoto,
            next: LevelUpWizard.#onNext,
            prev: LevelUpWizard.#onPrev,
            pickBoost: LevelUpWizard.#onPickBoost,
            pickSkill: LevelUpWizard.#onPickSkill,
            preview: LevelUpWizard.#onPreview,
            chooseFeat: LevelUpWizard.#onChooseFeat,
            clearFeat: LevelUpWizard.#onClearFeat,
            addSpell: LevelUpWizard.#onAddSpell,
            removeSpell: LevelUpWizard.#onRemoveSpell,
            spellRank: LevelUpWizard.#onSpellRank,
            confirm: LevelUpWizard.#onConfirm,
            requestAccess: LevelUpWizard.#onRequestAccess,
            grantAccess: LevelUpWizard.#onGrantAccess,
            toggleTradition: LevelUpWizard.#onToggleTradition,
            swapOut: LevelUpWizard.#onSwapOut,
        },
    };

    static PARTS = {
        main: {
            template: `modules/${MODULE_ID}/templates/wizard.hbs`,
            scrollable: [".pcc-steps", ".pcc-list", ".pcc-detail", ".pcc-pane"],
        },
    };

    get title() {
        return game.i18n.format("PF2ECC.WindowTitle", { name: this.actor.name, level: this.plan.to });
    }

    /* -------------------------------------------- */
    /*  Steps                                       */
    /* -------------------------------------------- */

    /** The ordered list of steps, which can change as the player makes choices */
    get steps() {
        const p = this.plan;
        const steps = [{ id: "overview", type: "overview", label: "PF2ECC.Step.Overview" }];
        steps.push({ id: "hp", type: "hp", label: "PF2ECC.Step.HP" });
        if (p.features.length) steps.push({ id: "features", type: "features", label: "PF2ECC.Step.Features" });
        if (p.boosts.count > 0) steps.push({ id: "boosts", type: "boosts", label: "PF2ECC.Step.Boosts" });
        if (p.skillIncrease) steps.push({ id: "skills", type: "skills", label: "PF2ECC.Step.Skills" });
        if (this.#intIncreased()) steps.push({ id: "newSkill", type: "newSkill", label: "PF2ECC.Step.NewSkill" });
        for (const slot of p.featSlots) {
            steps.push({
                id: slot.slotId,
                type: "feat",
                slot,
                label: `PF2ECC.FeatGroup.${slot.groupId}`,
                icon: STEP_ICONS[`feat-${slot.groupId}`],
            });
        }
        for (const entry of p.spellEntries) {
            steps.push({ id: `spells-${entry.entryId}`, type: "spells", entry, label: entry.name, raw: true });
        }
        steps.push({ id: "review", type: "review", label: "PF2ECC.Step.Review" });
        return steps;
    }

    #currentStep(steps = this.steps) {
        return steps.find((s) => s.id === this.wiz.stepId) ?? steps[0];
    }

    /** Whether the chosen boosts raise Intelligence by a full +1 (which grants a new trained skill) */
    #intIncreased() {
        return this.wiz.boosts.includes("int") && this.actor.system.abilities.int.mod < 4;
    }

    /** Picks needed per rank for a repertoire entry, including a replacement for a swapped-out spell */
    #needByRank(e) {
        if (!e.picksByRank) return null;
        const need = { ...e.picksByRank };
        const swap = this.wiz.swaps[e.entryId];
        if (swap) need[swap.rank] = (need[swap.rank] ?? 0) + 1;
        return need;
    }

    /** Whether the class's rules allow another spell at this rank for this entry */
    #canAddSpell(e, rank) {
        if (e.optional) return true;
        const picks = this.wiz.spells[e.entryId] ?? [];
        const need = this.#needByRank(e);
        if (need) return picks.filter((p) => p.rank === rank).length < (need[rank] ?? 0);
        return picks.length < (e.learnAny ?? 0);
    }

    #isComplete(step) {
        const s = this.wiz;
        switch (step.type) {
            case "boosts":
                return s.boosts.length === this.plan.boosts.count;
            case "skills":
                return !!s.skillIncrease;
            case "newSkill":
                return !!s.newSkill;
            case "feat":
                return !!s.feats[step.slot.slotId];
            case "spells": {
                const e = step.entry;
                if (e.optional) return true;
                const picks = s.spells[e.entryId] ?? [];
                const need = this.#needByRank(e);
                if (need) {
                    return Object.entries(need).every(
                        ([rank, n]) => picks.filter((p) => p.rank === Number(rank)).length >= n,
                    );
                }
                return picks.length >= e.learnAny;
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
        const index = steps.indexOf(step);

        if (step.type === "feat" && !this.featIndex) this.featIndex = await getIndex("feat");
        if (step.type === "feat") this.archMap ??= await getArchetypeMap();
        if (step.type === "spells" && !this.spellIndex) this.spellIndex = await getIndex("spell");
        if (step.type === "review" && !this.featIndex) this.featIndex = await getIndex("feat");

        Object.assign(context, {
            actor: { name: this.actor.name, img: this.actor.img },
            plan: this.plan,
            steps: steps.map((s, i) => ({
                id: s.id,
                label: s.raw ? s.label : game.i18n.localize(s.label),
                icon: s.icon ?? STEP_ICONS[s.type],
                active: s === step,
                complete: this.#isComplete(s),
                visited: this.wiz.visited.has(s.id),
                number: i + 1,
            })),
            step: { id: step.id, type: step.type, label: step.raw ? step.label : game.i18n.localize(step.label) },
            isFirst: index === 0,
            isLast: index === steps.length - 1,
            busy: this.wiz.busy,
            preview: this.wiz.preview,
        });
        context.step[`is_${step.type}`] = true;
        context.isGM = game.user.isGM;
        this.currentRows = null;

        switch (step.type) {
            case "overview":
                context.overview = this.#overviewContext(steps);
                break;
            case "hp":
                context.hp = this.#hpContext();
                break;
            case "features":
                context.features = this.plan.features;
                break;
            case "boosts":
                context.boosts = this.#boostsContext();
                break;
            case "skills":
                context.skills = this.#skillsContext("skillIncrease");
                break;
            case "newSkill":
                context.skills = this.#skillsContext("newSkill");
                break;
            case "feat":
                context.feat = this.#featContext(step);
                break;
            case "spells":
                context.spells = this.#spellsContext(step);
                break;
            case "review":
                context.review = this.#reviewContext(steps);
                break;
        }
        // Lock / warning banner for the option shown in the detail pane
        const previewUuid = this.wiz.preview?.uuid;
        const row = previewUuid ? this.currentRows?.find((r) => r.uuid === previewUuid) : null;
        context.lock = row?.lock ?? null;
        return context;
    }

    #overviewContext(steps) {
        const p = this.plan;
        const gains = [];
        gains.push({ icon: STEP_ICONS.hp, text: game.i18n.format("PF2ECC.Overview.HP", { hp: this.#hpGain().total }) });
        if (p.features.length) {
            gains.push({ icon: STEP_ICONS.features, text: game.i18n.format("PF2ECC.Overview.Features", { list: p.features.map((f) => f.name).join(", ") }) });
        }
        if (p.boosts.count) gains.push({ icon: STEP_ICONS.boosts, text: game.i18n.format("PF2ECC.Overview.Boosts", { n: p.boosts.count }) });
        if (p.skillIncrease) gains.push({ icon: STEP_ICONS.skills, text: game.i18n.localize("PF2ECC.Overview.Skill") });
        for (const slot of p.featSlots) {
            gains.push({ icon: STEP_ICONS[`feat-${slot.groupId}`], text: game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`) });
        }
        for (const e of p.spellEntries.filter((e) => !e.optional)) {
            const parts = [];
            if (e.slotChanges.length) parts.push(e.slotChanges.map((c) => game.i18n.format("PF2ECC.Spells.SlotShort", { rank: c.rank, delta: c.delta })).join(", "));
            const newSpells = e.picksByRank ? Object.values(e.picksByRank).reduce((a, b) => a + b, 0) : e.learnAny;
            if (newSpells) parts.push(game.i18n.format("PF2ECC.Overview.NewSpells", { n: newSpells }));
            if (parts.length) gains.push({ icon: STEP_ICONS.spells, text: `${e.name}: ${parts.join("; ")}` });
        }
        const choiceCount = steps.filter((s) => ["boosts", "skills", "newSkill", "feat", "spells"].includes(s.type)).length;
        return {
            gains,
            choiceCount,
            className: p.className,
            noClass: !p.classSlug,
            manualBoosts: p.boosts.manual,
        };
    }

    #hpGain() {
        const con = this.actor.system.abilities.con.mod;
        const conBoost = this.wiz.boosts.includes("con") && con < 4;
        const perLevel = this.plan.hpPerLevel;
        const newCon = con + (conBoost ? 1 : 0);
        // A higher Constitution modifier is retroactive for every level
        const retro = conBoost ? this.plan.from : 0;
        return { perLevel, con: newCon, conLabel: signed(newCon), conBoost, retro, total: perLevel + newCon + retro };
    }

    #hpContext() {
        const gain = this.#hpGain();
        return { ...gain, current: this.actor.system.attributes.hp.max, after: this.actor.system.attributes.hp.max + gain.total };
    }

    #boostsContext() {
        const b = this.plan.boosts;
        const picked = this.wiz.boosts;
        const full = picked.length >= b.count;
        const attrs = ATTRIBUTES.map((key) => {
            const mod = this.actor.system.abilities[key].mod;
            const isPicked = picked.includes(key);
            const blocked = b.gradual && b.existing.includes(key);
            const partial = mod >= 4;
            return {
                key,
                label: game.i18n.localize(CONFIG.PF2E.abilities?.[key] ?? key.toUpperCase()),
                abbr: key.toUpperCase(),
                mod: signed(mod),
                newMod: isPicked ? signed(partial ? mod : mod + 1) : null,
                partial: isPicked && partial,
                picked: isPicked,
                disabled: blocked || (!isPicked && full),
                blocked,
                isKey: this.actor.system.details.keyability?.value === key,
            };
        });
        return { attrs, count: b.count, remaining: b.count - picked.length, gradual: b.gradual, planned: !!this.wiz.plannedBoosts };
    }

    /** All skills and lores with their current rank, for skill increase steps */
    #skillRows() {
        const rows = [];
        for (const [slug, data] of Object.entries(CONFIG.PF2E.skills)) {
            const rank = this.actor.system.skills[slug]?.rank ?? 0;
            rows.push({ key: `skill:${slug}`, type: "skill", id: slug, label: game.i18n.localize(data.label ?? data), rank });
        }
        for (const lore of this.actor.itemTypes.lore) {
            rows.push({ key: `lore:${lore.id}`, type: "lore", id: lore.id, label: lore.name, rank: lore.system.proficient?.value ?? 0, isLore: true });
        }
        return rows.sort((a, b) => a.label.localeCompare(b.label));
    }

    #skillsContext(which) {
        const isNew = which === "newSkill";
        const chosen = this.wiz[which];
        const other = this.wiz[isNew ? "skillIncrease" : "newSkill"];
        const rows = this.#skillRows().map((row) => {
            const rank = row.rank;
            const newRank = rank + 1;
            // The same skill can't take both the skill increase and the bonus training
            const allowed = other?.key !== row.key && (isNew ? rank === 0 : newRank <= this.plan.maxSkillRank);
            return {
                ...row,
                rankLabel: RANK_LABELS[rank],
                rankClass: `rank-${rank}`,
                newRankLabel: RANK_LABELS[Math.min(newRank, 4)],
                pips: [1, 2, 3, 4].map((i) => ({ filled: i <= rank, next: chosen?.key === row.key && i === newRank })),
                picked: chosen?.key === row.key,
                disabled: !allowed,
            };
        });
        return {
            rows: isNew ? rows.filter((r) => !r.disabled || r.picked) : rows,
            maxRankLabel: RANK_LABELS[this.plan.maxSkillRank],
            planned: !isNew && !!this.wiz.plannedSkill,
            isNew,
            which,
        };
    }

    /** Context used to evaluate prerequisites, including choices made earlier in the wizard */
    #prereqContext(excludeStepId) {
        const skillRanks = {};
        const byLabel = new Map();
        for (const row of this.#skillRows()) {
            let rank = row.rank;
            for (const pick of [this.wiz.skillIncrease, this.wiz.newSkill]) {
                if (pick?.key === row.key) rank += 1;
            }
            skillRanks[row.key] = rank;
            byLabel.set(row.label.toLowerCase(), rank);
            byLabel.set(row.id.toLowerCase(), rank);
        }
        const attributes = {};
        for (const key of ATTRIBUTES) {
            const mod = this.actor.system.abilities[key].mod;
            attributes[key] = mod + (this.wiz.boosts.includes(key) && mod < 4 ? 1 : 0);
        }
        const featNames = new Set(
            [...this.actor.itemTypes.feat, this.actor.ancestry, this.actor.heritage, this.actor.class, this.actor.background]
                .filter(Boolean)
                .map((f) => f.name.toLowerCase()),
        );
        for (const [slotId, uuid] of Object.entries(this.wiz.feats)) {
            if (slotId === excludeStepId) continue;
            const entry = this.featIndex?.find((f) => f.uuid === uuid);
            if (entry) featNames.add(entry.name.toLowerCase());
        }
        this.allFeatNames ??= new Set((this.featIndex ?? []).map((f) => f.name.toLowerCase()));
        return {
            skillRanks,
            lookupSkillRank: (name) => {
                const key = name.toLowerCase().replace(/ saves?$/, "").trim();
                if (byLabel.has(key)) return byLabel.get(key);
                if (key === "perception") return this.actor.system.perception?.rank ?? null;
                if (["fortitude", "reflex", "will"].includes(key)) return this.actor.system.saves?.[key]?.rank ?? null;
                return null;
            },
            attributes,
            featNames,
            allFeatNames: this.allFeatNames,
        };
    }

    /** GM-granted access stored on the character */
    #access() {
        const flags = this.actor.flags?.[MODULE_ID] ?? {};
        return { unlocked: new Set(flags.unlocked ?? []), traditions: new Set(flags.traditions ?? []) };
    }

    /**
     * Whether an option is locked, and why. Uncommon/rare options and options with unmet
     * requirements are locked unless the GM unlocked them for this character. Requirements the
     * module can't check become warnings, not locks.
     */
    #lockFor(entry, prereqs = []) {
        const access = this.#access();
        const unlocked = access.unlocked.has(entry.uuid);
        const reasons = [];
        if (!unlocked && entry.rarity && entry.rarity !== "common") {
            reasons.push(game.i18n.format("PF2ECC.Lock.Rarity", { rarity: game.i18n.localize(CONFIG.PF2E.rarityTraits[entry.rarity] ?? entry.rarity) }));
        }
        const unmet = prereqs.filter((p) => p.state === "unmet").map((p) => p.text);
        if (!unlocked && unmet.length) reasons.push(game.i18n.format("PF2ECC.Lock.Prereq", { list: unmet.join("; ") }));
        const warnings = prereqs.filter((p) => p.state === "unknown").map((p) => p.text);
        return {
            uuid: entry.uuid,
            name: entry.name,
            locked: reasons.length > 0,
            reasons,
            warnings,
            unlocked,
            requested: this.wiz.requested.has(entry.uuid),
        };
    }

    /** Count how many times the character already has a feat, including picks made in this wizard */
    #timesTaken(entry, excludeSlot) {
        let n = this.actor.itemTypes.feat.filter((f) => f.slug === entry.slug || f.name === entry.name).length;
        for (const [slotId, uuid] of Object.entries(this.wiz.feats)) {
            if (slotId !== excludeSlot && uuid === entry.uuid) n += 1;
        }
        return n;
    }

    /** Feats the character has plus picks made in other slots of this wizard, for the dedication rule */
    #takenFeats(excludeSlot) {
        const taken = this.actor.itemTypes.feat.map((f) => ({
            name: f.name,
            uuid: f.sourceId ?? f.flags?.core?.sourceId ?? f.uuid,
            traits: f.system.traits?.value ?? [],
            prerequisites: (f.system.prerequisites?.value ?? []).map((x) => x.value),
        }));
        for (const [slotId, uuid] of Object.entries(this.wiz.feats)) {
            if (slotId === excludeSlot) continue;
            const f = this.featIndex?.find((x) => x.uuid === uuid);
            if (f) taken.push(f);
        }
        return taken;
    }

    #featFilter(slot) {
        const p = this.plan;
        const hasDedication =
            this.actor.itemTypes.feat.some((f) => f.traits.has("dedication")) ||
            Object.entries(this.wiz.feats).some(([id, uuid]) => id !== slot.slotId && this.featIndex.find((f) => f.uuid === uuid)?.traits.includes("dedication"));
        const isArchetype = (f) => f.traits.includes("dedication") || (hasDedication && f.traits.includes("archetype"));
        switch (slot.groupId) {
            case "ancestry":
                return (f) => f.category === "ancestry" && f.traits.some((t) => p.ancestryTraits.includes(t));
            case "class":
                return (f) => (f.category === "class" && f.traits.includes(p.classSlug)) || ((f.category === "class" || f.category === "skill") && isArchetype(f));
            case "archetype":
                return (f) => (f.category === "class" || f.category === "skill") && isArchetype(f);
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
        const prereqCtx = this.#prereqContext(slot.slotId);
        const rarity = this.wiz.rarity;
        const selected = this.wiz.feats[slot.slotId] ?? null;
        const open = openDedication(this.#takenFeats(slot.slotId), this.archMap);

        const rows = [];
        for (const f of this.featIndex) {
            if (f.level > this.plan.to) continue;
            if (f.onlyLevel1 && this.plan.to > 1) continue;
            if (!filter(f)) continue;
            if (!rarity[f.rarity] && f.uuid !== selected) continue;
            if (f.maxTakable !== null && this.#timesTaken(f, slot.slotId) >= f.maxTakable && f.uuid !== selected) continue;
            const prereqs = f.prerequisites.map((text) => {
                const met = checkPrerequisite(text, prereqCtx);
                return { text, state: met === true ? "met" : met === false ? "unmet" : "unknown" };
            });
            if (open && f.traits.includes("dedication")) prereqs.push(dedicationBlock(open));
            const eligible = prereqs.every((pr) => pr.state !== "unmet");
            const lock = this.#lockFor(f, prereqs);
            if (this.wiz.eligibleOnly && lock.locked && f.uuid !== selected) continue;
            rows.push({
                ...f,
                prereqs,
                eligible,
                lock,
                locked: lock.locked,
                selected: f.uuid === selected,
                previewing: this.wiz.preview?.uuid === f.uuid,
                glyph: actionGlyph(f),
                rarityLabel: f.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[f.rarity]) : null,
            });
        }
        // Build planner: suggest (and preselect once) the feat the player planned for this slot
        const planned = getPlan(this.actor).get(slot.slotId) ?? null;
        let planInfo = null;
        if (planned) {
            const prow = rows.find((r) => r.uuid === planned.uuid);
            this.wiz.planTried ??= new Set();
            let picked = false;
            if (prow && !prow.locked && !selected && !this.wiz.planTried.has(slot.slotId)) {
                this.wiz.feats[slot.slotId] = prow.uuid;
                for (const r of rows) r.selected = r.uuid === prow.uuid;
                picked = true;
            }
            this.wiz.planTried.add(slot.slotId);
            if (prow) {
                prow.planned = true;
                rows.splice(rows.indexOf(prow), 1);
                rows.unshift(prow);
            }
            let note;
            if (!prow) note = game.i18n.localize("PF2ECC.Plan.SuggestedMissing");
            else if (prow.locked) note = game.i18n.format("PF2ECC.Plan.SuggestedLocked", { reasons: prow.lock.reasons.join("; ") });
            else if (picked || this.wiz.feats[slot.slotId] === prow.uuid) note = game.i18n.localize("PF2ECC.Plan.SuggestedPicked");
            planInfo = { ...planned, title: game.i18n.format("PF2ECC.Plan.Suggested", { name: planned.name }), note, ok: !!prow && !prow.locked };
        }
        const pick = this.wiz.feats[slot.slotId] ?? null;
        const chosen = pick ? this.featIndex.find((f) => f.uuid === pick) : null;
        const filtered = applyFeatFilters(rows, this.wiz.filters);
        this.currentRows = rows;
        return {
            rows: filtered.rows,
            total: filtered.rows.length,
            filters: filtered.filters,
            chosen,
            planned: planInfo,
            search: this.wiz.search[step.id] ?? "",
            rarity,
            eligibleOnly: this.wiz.eligibleOnly,
            groupLabel: game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`),
            hint: game.i18n.localize(`PF2ECC.FeatHint.${slot.groupId}`),
            maxLevel: this.plan.to,
        };
    }

    #spellsContext(step) {
        const e = step.entry;
        const picks = this.wiz.spells[e.entryId] ?? [];
        const isSpontaneous = e.category === "spontaneous";
        const known = this.actor.itemTypes.spell.filter((s) => s.system.location?.value === e.entryId);
        const knownKey = new Set(
            known.map((s) => `${s.name.toLowerCase()}|${isSpontaneous ? (s.system.location.heightenedLevel ?? s.system.level.value) : 0}`),
        );

        // Ranks the player can browse
        const ranks = [];
        const need = this.#needByRank(e);
        const needRanks = need ? Object.keys(need).map(Number) : [];
        for (let r = 1; r <= Math.max(e.maxRank, 1); r++) {
            const needed = need?.[r] ?? 0;
            ranks.push({ rank: r, needed, have: picks.filter((p) => p.rank === r).length, isNeeded: needed > 0 });
        }
        let activeRank = this.wiz.spellRank[e.entryId];
        if (activeRank === undefined) activeRank = needRanks.length ? Math.max(...needRanks) : null;
        for (const r of ranks) r.active = r.rank === activeRank;

        const rarity = this.wiz.rarity;
        const access = this.#access();
        // The entry's own tradition, plus any the GM opened for this character (ongoing access from feats)
        const allowedTraditions = new Set([e.tradition, ...access.traditions]);
        const rows = [];
        for (const s of this.spellIndex) {
            if (s.isCantrip || s.isFocus || s.isRitual) continue;
            if (!s.traditions.some((t) => allowedTraditions.has(t))) continue;
            if (s.rank < 1 || s.rank > Math.max(e.maxRank, 1)) continue;
            if (activeRank && s.rank > activeRank) continue;
            if (!rarity[s.rarity]) continue;
            const pickRank = isSpontaneous ? (activeRank ?? s.rank) : s.rank;
            if (knownKey.has(`${s.name.toLowerCase()}|${isSpontaneous ? pickRank : 0}`)) continue;
            if (picks.some((p) => p.uuid === s.uuid && p.rank === pickRank)) continue;
            const lock = this.#lockFor(s);
            if (this.wiz.eligibleOnly && lock.locked) continue;
            rows.push({
                ...s,
                pickRank,
                lock,
                locked: lock.locked,
                full: !this.#canAddSpell(e, pickRank),
                offList: !s.traditions.includes(e.tradition),
                heightened: pickRank > s.rank,
                previewing: this.wiz.preview?.uuid === s.uuid,
                rarityLabel: s.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[s.rarity]) : null,
            });
        }

        this.currentRows = rows;
        let requirement;
        if (e.optional) requirement = game.i18n.localize("PF2ECC.Spells.Optional");
        else if (need) {
            requirement = Object.entries(need)
                .map(([rank, n]) => game.i18n.format("PF2ECC.Spells.NeedRank", { n, rank }))
                .join(" · ");
        } else if (e.learnAny) {
            requirement = game.i18n.format(`PF2ECC.Spells.Learn.${e.learnLabel ?? "any"}`, { n: e.learnAny, rank: e.maxRank });
        } else if (e.note === "apparition") {
            requirement = game.i18n.localize("PF2ECC.Spells.Apparition");
        } else {
            requirement = game.i18n.localize("PF2ECC.Spells.NoPicks");
        }
        if (need && !Object.keys(need).length) requirement = game.i18n.localize("PF2ECC.Spells.NoPicksRepertoire");
        if (e.giftRanks?.length) {
            requirement += ` ${game.i18n.format("PF2ECC.Spells.Gift", { ranks: e.giftRanks.join(", ") })}`;
        }

        return {
            entry: e,
            traditionLabel: game.i18n.localize(CONFIG.PF2E.magicTraditions[e.tradition] ?? e.tradition),
            categoryLabel: game.i18n.localize(`PF2ECC.Spells.Category.${e.category}`),
            slotChanges: e.slotChanges,
            applySlots: this.wiz.applySlots[e.entryId] !== false,
            ranks,
            showAllRanks: !isSpontaneous || !e.picksByRank,
            canSwap: e.canSwap,
            swap: this.wiz.swaps[e.entryId] ?? null,
            swappable: e.canSwap
                ? known
                      .filter((sp) => !sp.system.traits?.value?.includes("cantrip"))
                      .map((sp) => ({
                          id: sp.id,
                          name: sp.name,
                          img: sp.img,
                          rank: sp.system.location?.heightenedLevel ?? sp.system.level.value,
                          swapped: this.wiz.swaps[e.entryId]?.id === sp.id,
                      }))
                      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
                : [],
            allActive: activeRank === null,
            picks: picks.map((p, i) => ({ ...p, index: i, heightened: p.rank > p.baseRank })),
            gifts: (e.gifts ?? []).map((g) => ({ ...g, name: this.spellIndex.find((x) => x.uuid === g.uuid)?.name ?? fromUuidSync?.(g.uuid)?.name ?? g.uuid, img: this.spellIndex.find((x) => x.uuid === g.uuid)?.img })),
            rows,
            total: rows.length,
            requirement,
            search: this.wiz.search[step.id] ?? "",
            rarity,
            knownCount: known.length,
            eligibleOnly: this.wiz.eligibleOnly,
            traditions: Object.keys(CONFIG.PF2E.magicTraditions)
                .filter((t) => t !== e.tradition)
                .map((t) => ({ slug: t, label: game.i18n.localize(CONFIG.PF2E.magicTraditions[t]), open: access.traditions.has(t) })),
            openTraditions: [...access.traditions].map((t) => game.i18n.localize(CONFIG.PF2E.magicTraditions[t] ?? t)).join(", "),
        };
    }

    #reviewContext(steps) {
        const s = this.wiz;
        const sections = [];
        const hp = this.#hpGain();
        sections.push({ icon: STEP_ICONS.hp, label: game.i18n.localize("PF2ECC.Step.HP"), value: `+${hp.total}` });
        if (this.plan.features.length) {
            sections.push({ icon: STEP_ICONS.features, label: game.i18n.localize("PF2ECC.Step.Features"), value: this.plan.features.map((f) => f.name).join(", ") });
        }
        if (this.plan.boosts.count) {
            sections.push({ icon: STEP_ICONS.boosts, label: game.i18n.localize("PF2ECC.Step.Boosts"), value: s.boosts.map((a) => a.toUpperCase()).join(", ") || "—", missing: s.boosts.length < this.plan.boosts.count, stepId: "boosts" });
        }
        if (this.plan.skillIncrease) {
            sections.push({ icon: STEP_ICONS.skills, label: game.i18n.localize("PF2ECC.Step.Skills"), value: s.skillIncrease ? `${s.skillIncrease.label} → ${s.skillIncrease.newRankLabel}` : "—", missing: !s.skillIncrease, stepId: "skills" });
        }
        if (this.#intIncreased()) {
            sections.push({ icon: STEP_ICONS.newSkill, label: game.i18n.localize("PF2ECC.Step.NewSkill"), value: s.newSkill ? `${s.newSkill.label} → ${s.newSkill.newRankLabel}` : "—", missing: !s.newSkill, stepId: "newSkill" });
        }
        for (const slot of this.plan.featSlots) {
            const uuid = s.feats[slot.slotId];
            const feat = uuid ? this.featIndex?.find((f) => f.uuid === uuid) : null;
            sections.push({ icon: STEP_ICONS[`feat-${slot.groupId}`], label: game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`), value: feat?.name ?? "—", img: feat?.img, missing: !feat, stepId: slot.slotId });
        }
        for (const e of this.plan.spellEntries) {
            const step = steps.find((st) => st.id === `spells-${e.entryId}`);
            const picks = s.spells[e.entryId] ?? [];
            const parts = [];
            if (e.slotChanges.length && s.applySlots[e.entryId] !== false) {
                parts.push(e.slotChanges.map((c) => game.i18n.format("PF2ECC.Spells.SlotChange", { rank: c.rank, from: c.from, to: c.to })).join(", "));
            }
            if (picks.length) parts.push(picks.map((p) => (p.rank > p.baseRank ? `${p.name} (${p.rank})` : p.name)).join(", "));
            if (!parts.length && e.optional) continue;
            sections.push({ icon: STEP_ICONS.spells, label: e.name, value: parts.join(" · ") || "—", missing: !this.#isComplete(step), stepId: step.id });
        }
        const missing = sections.filter((x) => x.missing);
        return { sections, missingCount: missing.length, to: this.plan.to };
    }

    /* -------------------------------------------- */
    /*  Rendering                                   */
    /* -------------------------------------------- */

    async _onRender(context, options) {
        await super._onRender(context, options);
        const html = this.element;

        // Live search without re-rendering (keeps focus in the box)
        const search = html.querySelector("input.pcc-search");
        if (search) {
            const apply = () => {
                const q = search.value.trim().toLowerCase();
                this.wiz.search[this.wiz.stepId] = search.value;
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
                this.wiz.rarity[box.dataset.rarity] = box.checked;
                this.render();
            });
        }
        html.querySelector("input[data-eligible]")?.addEventListener("change", (ev) => {
            this.wiz.eligibleOnly = ev.currentTarget.checked;
            this.render();
        });
        for (const sel of html.querySelectorAll("select[data-filter]")) {
            sel.addEventListener("change", () => {
                this.wiz.filters[sel.dataset.filter] = sel.value || null;
                this.render();
            });
        }
        html.querySelector("input[data-apply-slots]")?.addEventListener("change", (ev) => {
            this.wiz.applySlots[ev.currentTarget.dataset.applySlots] = ev.currentTarget.checked;
            this.render();
        });
    }

    async #loadPreview(uuid) {
        if (this.previewCache.has(uuid)) return this.previewCache.get(uuid);
        const doc = await fromUuid(uuid);
        if (!doc) return null;
        const TextEditor = foundry.applications.ux.TextEditor.implementation;
        const html = await TextEditor.enrichHTML(doc.system.description?.value ?? "", {
            rollData: this.actor.getRollData?.(),
            relativeTo: doc,
            secrets: false,
        });
        const traits = (doc.system.traits?.value ?? []).map((t) => ({
            slug: t,
            label: game.i18n.localize(CONFIG.PF2E.featTraits?.[t] ?? CONFIG.PF2E.spellTraits?.[t] ?? t),
        }));
        const rarity = doc.system.traits?.rarity;
        if (rarity && rarity !== "common") traits.unshift({ slug: rarity, label: game.i18n.localize(CONFIG.PF2E.rarityTraits[rarity]), rarity: true });
        const data = {
            uuid,
            name: doc.name,
            img: doc.img,
            html,
            level: doc.system.level?.value ?? null,
            typeLabel: doc.type === "spell" ? game.i18n.localize("PF2ECC.Rank") : game.i18n.localize("PF2ECC.Level"),
            traits,
            prerequisites: (doc.system.prerequisites?.value ?? []).map((p) => p.value).join("; "),
        };
        this.previewCache.set(uuid, data);
        return data;
    }

    async #setPreview(uuid) {
        this.wiz.preview = await this.#loadPreview(uuid);
    }

    #goto(stepId) {
        this.wiz.stepId = stepId;
        this.wiz.visited.add(stepId);
        // Show the current pick in the detail pane when arriving on a feat step
        const featPick = this.wiz.feats[stepId];
        this.wiz.preview = featPick ? this.previewCache.get(featPick) ?? null : null;
        if (featPick && !this.wiz.preview) this.#setPreview(featPick).then(() => this.render());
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

    static #onPickBoost(event, target) {
        const key = target.dataset.attr;
        const boosts = this.wiz.boosts;
        if (boosts.includes(key)) boosts.splice(boosts.indexOf(key), 1);
        else if (boosts.length < this.plan.boosts.count) boosts.push(key);
        // Dropping an Intelligence boost removes the bonus trained skill
        if (!this.#intIncreased()) this.wiz.newSkill = null;
        this.render();
    }

    static #onPickSkill(event, target) {
        const which = target.dataset.which;
        const row = this.#skillRows().find((r) => r.key === target.dataset.key);
        if (!row) return;
        if (this.wiz[which]?.key === row.key) {
            this.wiz[which] = null;
        } else {
            const other = this.wiz[which === "newSkill" ? "skillIncrease" : "newSkill"];
            const newRank = row.rank + 1;
            const allowed = which === "newSkill" ? row.rank === 0 : newRank <= this.plan.maxSkillRank;
            if (other?.key === row.key || !allowed) return;
            this.wiz[which] = { key: row.key, type: row.type, id: row.id, label: row.label, newRank, newRankLabel: RANK_LABELS[newRank] };
        }
        this.render();
    }

    static async #onPreview(event, target) {
        await this.#setPreview(target.dataset.uuid);
        this.render();
    }

    static async #onChooseFeat(event, target) {
        const step = this.#currentStep();
        if (step.type !== "feat") return;
        const uuid = target.dataset.uuid;
        await this.#setPreview(uuid);
        const row = this.currentRows?.find((r) => r.uuid === uuid);
        // A locked option can be read but not chosen
        if (!row?.locked) this.wiz.feats[step.slot.slotId] = uuid;
        this.render();
    }

    static #onClearFeat() {
        const step = this.#currentStep();
        if (step.type === "feat") delete this.wiz.feats[step.slot.slotId];
        this.render();
    }

    static #onClearFilters() {
        this.wiz.filters = {};
        this.render();
    }

    static #onAddSpell(event, target) {
        event.stopPropagation();
        const step = this.#currentStep();
        if (step.type !== "spells") return;
        const s = this.spellIndex.find((x) => x.uuid === target.dataset.uuid);
        if (!s) return;
        if (this.currentRows?.find((r) => r.uuid === s.uuid)?.locked) return;
        const rank = Number(target.dataset.rank);
        if (!this.#canAddSpell(step.entry, rank)) {
            ui.notifications.warn(game.i18n.localize("PF2ECC.Spells.Full"));
            return;
        }
        const list = (this.wiz.spells[step.entry.entryId] ??= []);
        list.push({ uuid: s.uuid, name: s.name, img: s.img, rank: Number(target.dataset.rank), baseRank: s.rank });
        this.render();
    }

    static #onRemoveSpell(event, target) {
        event.stopPropagation();
        const step = this.#currentStep();
        if (step.type !== "spells") return;
        this.wiz.spells[step.entry.entryId]?.splice(Number(target.dataset.index), 1);
        this.render();
    }

    static #onSpellRank(event, target) {
        const step = this.#currentStep();
        if (step.type !== "spells") return;
        const rank = target.dataset.rank;
        this.wiz.spellRank[step.entry.entryId] = rank === "all" ? null : Number(rank);
        this.render();
    }

    /** Player: whisper the GM asking to unlock an option for this character */
    static async #onRequestAccess(event, target) {
        const uuid = target.dataset.uuid;
        const row = this.currentRows?.find((r) => r.uuid === uuid);
        if (!row) return;
        const reasons = row.lock.reasons.join(" ");
        await ChatMessage.create({
            content: `<div class="pf2e-cc-request">
                <p>${game.i18n.format("PF2ECC.Request.Body", { actor: this.actor.name, item: `@UUID[${uuid}]{${row.name}}` })}</p>
                <p class="reason">${reasons}</p>
                <p class="status">${game.i18n.localize("PF2ECC.Request.Pending")}</p>
            </div>`,
            whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
            speaker: ChatMessage.getSpeaker({ actor: this.actor }),
            flags: { [MODULE_ID]: { request: { actorUuid: this.actor.uuid, uuid, name: row.name, status: "pending" } } },
        });
        this.wiz.requested.add(uuid);
        ui.notifications.info(game.i18n.format("PF2ECC.Request.Sent", { item: row.name }));
        this.render();
    }

    /** Mark one known repertoire spell to swap out; a replacement of the same rank becomes required */
    static #onSwapOut(event, target) {
        const step = this.#currentStep();
        if (step.type !== "spells") return;
        const id = target.dataset.id;
        const current = this.wiz.swaps[step.entry.entryId];
        if (current?.id === id) {
            delete this.wiz.swaps[step.entry.entryId];
        } else {
            const spell = this.actor.items.get(id);
            if (!spell) return;
            const rank = spell.system.location?.heightenedLevel ?? spell.system.level.value;
            this.wiz.swaps[step.entry.entryId] = { id, name: spell.name, rank };
            this.wiz.spellRank[step.entry.entryId] = rank;
        }
        this.render();
    }

    /** GM: unlock an option for this character */
    static async #onGrantAccess(event, target) {
        if (!game.user.isGM) return;
        await grantAccess(this.actor, target.dataset.uuid);
    }

    /** GM: open or close another tradition's spell list for this character */
    static async #onToggleTradition(event, target) {
        if (!game.user.isGM) return;
        const slug = target.dataset.tradition;
        const current = new Set(this.actor.getFlag(MODULE_ID, "traditions") ?? []);
        if (current.has(slug)) current.delete(slug);
        else current.add(slug);
        await this.actor.setFlag(MODULE_ID, "traditions", [...current]);
    }

    async _onClose(options) {
        Hooks.off("updateActor", this.hookId);
        return super._onClose?.(options);
    }

    static async #onConfirm() {
        if (this.wiz.busy) return;
        const steps = this.steps;
        const missing = steps.filter((s) => !this.#isComplete(s));
        let content = `<p>${game.i18n.format("PF2ECC.Confirm.Body", { name: this.actor.name, level: this.plan.to })}</p>`;
        if (missing.length) {
            content += `<p class="pcc-warning">${game.i18n.localize("PF2ECC.Confirm.Missing")}</p><ul>${missing
                .map((s) => `<li>${s.raw ? s.label : game.i18n.localize(s.label)}</li>`)
                .join("")}</ul>`;
        }
        const ok = await DialogV2.confirm({
            window: { title: game.i18n.localize("PF2ECC.Confirm.Title") },
            content,
            rejectClose: false,
        });
        if (!ok) return;

        this.wiz.busy = true;
        this.render();
        try {
            const choices = {
                boosts: [...this.wiz.boosts],
                skillIncrease: this.wiz.skillIncrease,
                newSkill: this.#intIncreased() ? this.wiz.newSkill : null,
                feats: { ...this.wiz.feats },
                spells: this.wiz.spells,
                swaps: this.wiz.swaps,
                applySlots: this.wiz.applySlots,
            };
            const result = await applyLevelUp(this.actor, this.plan, choices);
            ui.notifications.info(game.i18n.format("PF2ECC.Done", { name: this.actor.name, level: this.plan.to, hp: result.hpAfter }));
            await this.close();
        } catch (err) {
            console.error(`${MODULE_ID} | Level up failed`, err);
            ui.notifications.error(game.i18n.localize("PF2ECC.Error.Apply"));
            this.wiz.busy = false;
            this.render();
        }
    }
}

function signed(n) {
    return n >= 0 ? `+${n}` : `${n}`;
}

function actionGlyph(f) {
    if (f.actionType === "action" && f.actions) return ACTION_GLYPHS[f.actions];
    if (f.actionType === "reaction") return ACTION_GLYPHS.reaction;
    if (f.actionType === "free") return ACTION_GLYPHS.free;
    return null;
}
