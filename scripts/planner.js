/**
 * Build Planner: plan future levels ahead of time: attribute boosts, skill increases and feats.
 * The plan is stored on the character (flag `plan`, a list of entries keyed by slotId) and the
 * level-up wizard suggests the planned choices when that level comes.
 *
 * Every pick is checked with the same rules as the wizard, against the character as it will be
 * at that point of the plan: current character + every planned boost, skill increase and feat
 * that comes before it. So a player can't plan a feat they couldn't take:
 *   - requirements (skill ranks, attributes, other feats) must be met by then
 *   - the dedication rule (two other archetype feats before a new dedication)
 *   - uncommon/rare feats need the GM to unlock them (the player can ask from here)
 *   - feats can't be planned more often than they can be taken
 * If an earlier change breaks a later pick, that pick is flagged and the wizard won't use it.
 */
import { ATTRIBUTES, MODULE_ID, RANK_LABELS, applyFeatFilters, checkPrerequisite, dedicationBlock, getArchetypeMap, getIndex, grantAccess, openDedication } from "./data.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const ICONS = {
    ancestry: "fa-solid fa-dna",
    class: "fa-solid fa-shield-halved",
    skill: "fa-solid fa-screwdriver-wrench",
    general: "fa-solid fa-user",
    archetype: "fa-solid fa-masks-theater",
    boosts: "fa-solid fa-dumbbell",
    skillinc: "fa-solid fa-graduation-cap",
};
const FEAT_GROUPS = ["ancestry", "class", "skill", "general"];
const BOOST_LEVELS = [5, 10, 15, 20];
const KIND_ORDER = { boosts: 0, skillinc: 1, feat: 2 };

/** Highest skill rank allowed at a level */
export function maxRankAt(level) {
    return level >= 15 ? 4 : level >= 7 ? 3 : 2;
}

/** The saved plan of a character, as a Map slotId -> entry */
export function getPlan(actor) {
    const list = actor?.flags?.[MODULE_ID]?.plan;
    const out = new Map();
    for (const e of Array.isArray(list) ? list : []) {
        if (!e?.slotId) continue;
        const kind = e.kind ?? (e.uuid ? "feat" : null);
        if (kind) out.set(e.slotId, { ...e, kind });
    }
    return out;
}

/** Save a plan Map back to the character. Arrays replace the old value, so removals stick. */
export async function savePlan(actor, plan) {
    const list = [...plan.values()].map((e) => {
        if (e.kind === "boosts") return { slotId: e.slotId, kind: "boosts", attrs: [...e.attrs] };
        if (e.kind === "skillinc") return { slotId: e.slotId, kind: "skillinc", key: e.key, label: e.label };
        return { slotId: e.slotId, kind: "feat", uuid: e.uuid, name: e.name, img: e.img };
    });
    await actor.update({ [`flags.${MODULE_ID}.plan`]: list });
}

export class BuildPlanner extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(actor, options = {}) {
        super({ ...options, id: `pf2e-cc-planner-${actor.id}` });
        this.actor = actor;
        this.p = {
            target: null,
            preview: null,
            search: "",
            rarity: { common: true, uncommon: true, rare: true, unique: true },
            filters: {},
            eligibleOnly: false,
            requested: new Set(),
        };
        this.previewCache = new Map();
        this.featIndex = null;
        this.archMap = null;
        this.hookId = Hooks.on("updateActor", (doc, changes) => {
            if (doc === this.actor && (changes.flags?.[MODULE_ID] || changes.system) && this.rendered) this.render();
        });
    }

    static DEFAULT_OPTIONS = {
        classes: ["pf2e-cc"],
        tag: "div",
        position: { width: 1040, height: 740 },
        window: { resizable: true, icon: "fa-solid fa-map" },
        actions: {
            target: BuildPlanner.#onTarget,
            preview: BuildPlanner.#onPreview,
            plan: BuildPlanner.#onPlan,
            unplan: BuildPlanner.#onUnplan,
            clearAll: BuildPlanner.#onClearAll,
            clearFilters: BuildPlanner.#onClearFilters,
            pickBoost: BuildPlanner.#onPickBoost,
            pickSkill: BuildPlanner.#onPickSkill,
            requestAccess: BuildPlanner.#onRequestAccess,
            grantAccess: BuildPlanner.#onGrantAccess,
        },
    };

    static PARTS = {
        main: { template: `modules/${MODULE_ID}/templates/planner.hbs`, scrollable: [".pcc-steps", ".pcc-list", ".pcc-detail", ".pcc-pane"] },
    };

    get title() {
        return game.i18n.format("PF2ECC.Plan.WindowTitle", { name: this.actor.name });
    }

    async close(options) {
        Hooks.off("updateActor", this.hookId);
        return super.close(options);
    }

    /* ---------- Slots ---------- */

    /** Every future choice up to level 20, in the order they happen */
    get slots() {
        const cls = this.actor.class;
        if (!cls) return [];
        const granted = cls.grantedFeatSlots ?? {};
        const variants = game.pf2e?.settings?.variants ?? {};
        const buildAttrs = this.actor._source?.system?.build?.attributes ?? this.actor.system.build?.attributes ?? {};
        const canPlanBoosts = !buildAttrs.manual && !variants.gab;
        const increaseLevels = cls.system?.skillIncreaseLevels?.value ?? [];
        const filled = new Set(this.actor.itemTypes.feat.map((f) => f.system.location).filter((l) => typeof l === "string"));
        const out = [];
        for (let level = this.actor.level + 1; level <= 20; level++) {
            if (canPlanBoosts && BOOST_LEVELS.includes(level) && (buildAttrs.boosts?.[level]?.length ?? 0) < 4) {
                out.push({ kind: "boosts", slotId: `boosts-${level}`, level, groupId: "boosts" });
            }
            if (increaseLevels.includes(level)) out.push({ kind: "skillinc", slotId: `skillinc-${level}`, level, groupId: "skillinc" });
            for (const groupId of FEAT_GROUPS) {
                const levels = (granted[groupId] ?? []).map((s) => (typeof s === "number" ? s : s.level));
                if (levels.includes(level)) out.push({ kind: "feat", groupId, slotId: `${groupId}-${level}`, level });
            }
            if (variants.fa && level % 2 === 0) out.push({ kind: "feat", groupId: "archetype", slotId: `archetype-${level}`, level });
        }
        out.sort((a, b) => a.level - b.level || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
        return out.filter((s) => s.kind !== "feat" || !filled.has(s.slotId));
    }

    get ancestryTraits() {
        const countsAs = this.actor.system.details?.ancestry?.countsAs ?? [];
        return [...new Set([...countsAs, this.actor.ancestry?.slug, this.actor.heritage?.slug].filter(Boolean))];
    }

    #access() {
        const flags = this.actor.flags?.[MODULE_ID] ?? {};
        return { unlocked: new Set(flags.unlocked ?? []) };
    }

    /* ---------- The character as planned ---------- */

    /** The character today: skill and lore ranks, attribute modifiers, feats */
    #startState() {
        const ranks = new Map();
        const labels = new Map();
        for (const [slug, data] of Object.entries(CONFIG.PF2E.skills)) {
            ranks.set(`skill:${slug}`, this.actor.system.skills?.[slug]?.rank ?? 0);
            labels.set(`skill:${slug}`, game.i18n.localize(data.label ?? data));
        }
        for (const lore of this.actor.itemTypes.lore ?? []) {
            ranks.set(`lore:${lore.id}`, lore.system.proficient?.value ?? 0);
            labels.set(`lore:${lore.id}`, lore.name);
        }
        const attrs = Object.fromEntries(ATTRIBUTES.map((a) => [a, this.actor.system.abilities?.[a]?.mod ?? 0]));
        const feats = this.actor.itemTypes.feat.map((f) => ({
            name: f.name,
            uuid: f.sourceId ?? f.flags?.core?.sourceId ?? f.uuid,
            slug: f.slug,
            traits: f.system.traits?.value ?? [],
            prerequisites: (f.system.prerequisites?.value ?? []).map((x) => x.value),
        }));
        const names = new Set(
            [...this.actor.itemTypes.feat, this.actor.ancestry, this.actor.heritage, this.actor.class, this.actor.background]
                .filter(Boolean)
                .map((f) => f.name.toLowerCase()),
        );
        return { ranks, labels, attrs, partial: {}, feats, names };
    }

    #cloneState(s) {
        return { ranks: new Map(s.ranks), labels: s.labels, attrs: { ...s.attrs }, partial: { ...s.partial }, feats: [...s.feats], names: new Set(s.names) };
    }

    /** Apply one planned entry to the state (only valid entries are applied) */
    #applyEntry(state, entry) {
        if (entry.kind === "boosts") {
            for (const a of entry.attrs ?? []) {
                if (state.attrs[a] >= 4) {
                    // A boost at +4 or more is partial: two of them raise the modifier by 1
                    state.partial[a] = (state.partial[a] ?? 0) + 1;
                    if (state.partial[a] >= 2) {
                        state.attrs[a] += 1;
                        state.partial[a] = 0;
                    }
                } else state.attrs[a] += 1;
            }
        } else if (entry.kind === "skillinc") {
            state.ranks.set(entry.key, (state.ranks.get(entry.key) ?? 0) + 1);
        } else if (entry.kind === "feat") {
            const f = this.featIndex?.find((x) => x.uuid === entry.uuid);
            state.feats.push(f ?? { name: entry.name, uuid: entry.uuid, traits: [], prerequisites: [] });
            state.names.add(entry.name.toLowerCase());
        }
    }

    /**
     * Walk the plan in order. For every slot, keep the character state just before it, and check
     * each planned pick against that state. Broken picks are reported and left out of the state.
     */
    #timeline(slots, plan) {
        let state = this.#startState();
        const before = new Map();
        const issues = new Map();
        for (const slot of slots) {
            before.set(slot.slotId, this.#cloneState(state));
            const entry = plan.get(slot.slotId);
            if (!entry || entry.kind !== slot.kind) continue;
            const reasons = this.#entryProblems(slot, entry, state, plan);
            if (reasons.length) {
                issues.set(slot.slotId, reasons);
                continue;
            }
            this.#applyEntry(state, entry);
        }
        return { before, issues, end: state };
    }

    #entryProblems(slot, entry, state, plan) {
        if (entry.kind === "boosts") {
            const attrs = entry.attrs ?? [];
            if (new Set(attrs).size !== attrs.length || attrs.some((a) => !ATTRIBUTES.includes(a))) return [game.i18n.localize("PF2ECC.Plan.BadBoosts")];
            return [];
        }
        if (entry.kind === "skillinc") {
            if (!state.ranks.has(entry.key)) return [game.i18n.localize("PF2ECC.Plan.SkillGone")];
            const rank = state.ranks.get(entry.key);
            if (rank + 1 > maxRankAt(slot.level)) {
                return [game.i18n.format("PF2ECC.Plan.SkillCap", { skill: entry.label, rank: RANK_LABELS[maxRankAt(slot.level)], level: slot.level })];
            }
            return [];
        }
        const f = this.featIndex?.find((x) => x.uuid === entry.uuid);
        if (!f) return [game.i18n.localize("PF2ECC.Plan.FeatGone")];
        const check = this.#featCheck(f, slot, state, plan);
        if (!check.fits) return [game.i18n.localize("PF2ECC.Plan.WrongSlot")];
        return check.lock.locked ? check.lock.reasons : [];
    }

    /* ---------- Feat rules (same as the wizard) ---------- */

    #prereqContext(state) {
        const skillRanks = {};
        const byLabel = new Map();
        for (const [key, rank] of state.ranks) {
            const [type, id] = key.split(":");
            if (type === "skill") {
                skillRanks[id] = rank;
                byLabel.set(id, rank);
            }
            byLabel.set(state.labels.get(key)?.toLowerCase(), rank);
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
            attributes: state.attrs,
            featNames: state.names,
            allFeatNames: this.allFeatNames,
        };
    }

    #slotFilter(slot, state) {
        const classSlug = this.actor.class?.slug ?? this.actor.class?.name.slugify();
        const ancestry = this.ancestryTraits;
        const hasDedication = state.feats.some((f) => (f.traits ?? []).includes("dedication"));
        const isArchetype = (f) => f.traits.includes("dedication") || (hasDedication && f.traits.includes("archetype"));
        switch (slot.groupId) {
            case "ancestry":
                return (f) => f.category === "ancestry" && f.traits.some((t) => ancestry.includes(t));
            case "class":
                return (f) => (f.category === "class" && f.traits.includes(classSlug)) || ((f.category === "class" || f.category === "skill") && isArchetype(f));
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

    /** How many times the feat is on the character or planned in another slot */
    #timesTaken(f, slot, plan) {
        const owned = this.actor.itemTypes.feat.filter((x) => x.slug === f.slug || x.name === f.name).length;
        const planned = [...plan.values()].filter((e) => e.kind === "feat" && e.slotId !== slot.slotId && e.uuid === f.uuid).length;
        return owned + planned;
    }

    /** Does a feat fit this slot, and is it locked at this point of the plan? */
    #featCheck(f, slot, state, plan) {
        const fits = f.level <= slot.level && !f.onlyLevel1 && this.#slotFilter(slot, state)(f);
        const ctx = this.#prereqContext(state);
        const prereqs = f.prerequisites.map((text) => {
            const met = checkPrerequisite(text, ctx);
            return { text, state: met === true ? "met" : met === false ? "unmet" : "unknown" };
        });
        const open = this.archMap ? openDedication(state.feats, this.archMap) : null;
        if (open && f.traits.includes("dedication")) prereqs.push(dedicationBlock(open));
        if (f.maxTakable !== null && this.#timesTaken(f, slot, plan) >= f.maxTakable) {
            prereqs.push({ text: game.i18n.localize("PF2ECC.Plan.TakenMax"), state: "unmet" });
        }
        const unlocked = this.#access().unlocked.has(f.uuid);
        const reasons = [];
        if (!unlocked && f.rarity && f.rarity !== "common") {
            reasons.push(game.i18n.format("PF2ECC.Lock.Rarity", { rarity: game.i18n.localize(CONFIG.PF2E.rarityTraits[f.rarity] ?? f.rarity) }));
        }
        const unmet = prereqs.filter((p) => p.state === "unmet").map((p) => p.text);
        if (!unlocked && unmet.length) reasons.push(game.i18n.format("PF2ECC.Lock.Prereq", { list: unmet.join("; ") }));
        return {
            fits,
            prereqs,
            lock: {
                uuid: f.uuid,
                name: f.name,
                locked: reasons.length > 0,
                reasons,
                warnings: prereqs.filter((p) => p.state === "unknown").map((p) => p.text),
                unlocked,
                requested: this.p.requested.has(f.uuid),
            },
        };
    }

    /* ---------- Context ---------- */

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        this.featIndex ??= await getIndex("feat");
        this.archMap ??= await getArchetypeMap();
        const plan = getPlan(this.actor);
        const slots = this.slots;
        if (this.p.target && !slots.some((s) => s.slotId === this.p.target)) this.p.target = null;
        const tl = this.#timeline(slots, plan);
        this.timeline = tl;

        const levels = [];
        for (const s of slots) {
            let lvl = levels.find((l) => l.level === s.level);
            if (!lvl) levels.push((lvl = { level: s.level, slots: [] }));
            const e = plan.get(s.slotId);
            lvl.slots.push({
                ...s,
                icon: ICONS[s.groupId],
                label: this.#slotLabel(s),
                summary: this.#summary(e),
                planned: !!e,
                broken: tl.issues.has(s.slotId),
                issue: tl.issues.get(s.slotId)?.join(" "),
                active: s.slotId === this.p.target,
            });
        }

        Object.assign(context, {
            actor: { name: this.actor.name, img: this.actor.img },
            level: this.actor.level,
            className: this.actor.class?.name ?? "",
            levels,
            plannedCount: slots.filter((s) => plan.has(s.slotId)).length,
            brokenCount: tl.issues.size,
            slotCount: slots.length,
            preview: this.p.preview,
            isGM: game.user.isGM,
        });

        const slot = slots.find((s) => s.slotId === this.p.target);
        if (!slot) return context;
        const state = tl.before.get(slot.slotId);
        const entry = plan.get(slot.slotId);
        context.target = { ...slot, label: this.#slotLabel(slot), isFeat: slot.kind === "feat", isBoosts: slot.kind === "boosts", isSkill: slot.kind === "skillinc" };
        context.issue = tl.issues.get(slot.slotId) ?? null;
        if (slot.kind === "boosts") Object.assign(context, this.#boostsContext(slot, state, entry));
        else if (slot.kind === "skillinc") Object.assign(context, this.#skillContext(slot, state, entry));
        else Object.assign(context, this.#featContext(slot, state, entry, plan));
        return context;
    }

    #slotLabel(slot) {
        if (slot.kind === "boosts") return game.i18n.localize("PF2ECC.Step.Boosts");
        if (slot.kind === "skillinc") return game.i18n.localize("PF2ECC.Step.Skills");
        return game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`);
    }

    #summary(e) {
        if (!e) return null;
        if (e.kind === "boosts") return e.attrs.length ? e.attrs.map((a) => a.toUpperCase()).join(", ") : null;
        if (e.kind === "skillinc") return e.label;
        return e.name;
    }

    #boostsContext(slot, state, entry) {
        const picked = entry?.attrs ?? [];
        const attrs = ATTRIBUTES.map((key) => {
            const mod = state.attrs[key];
            const isPicked = picked.includes(key);
            const partial = mod >= 4;
            return {
                key,
                abbr: key.toUpperCase(),
                label: game.i18n.localize(CONFIG.PF2E.abilities?.[key] ?? key.toUpperCase()),
                mod: signed(mod),
                newMod: isPicked ? signed(partial && (state.partial[key] ?? 0) < 1 ? mod : mod + 1) : null,
                partial: isPicked && partial,
                picked: isPicked,
                disabled: !isPicked && picked.length >= 4,
            };
        });
        return { boosts: { attrs, remaining: 4 - picked.length } };
    }

    #skillContext(slot, state, entry) {
        const cap = maxRankAt(slot.level);
        const rows = [...state.ranks.entries()].map(([key, rank]) => {
            const picked = entry?.key === key;
            const newRank = rank + 1;
            return {
                key,
                label: state.labels.get(key),
                isLore: key.startsWith("lore:"),
                rankLabel: RANK_LABELS[rank],
                newRankLabel: RANK_LABELS[Math.min(newRank, 4)],
                rankClass: `rank-${rank}`,
                pips: [1, 2, 3, 4].map((i) => ({ filled: i <= rank, next: picked && i === newRank })),
                picked,
                disabled: newRank > cap && !picked,
            };
        });
        rows.sort((a, b) => a.label.localeCompare(b.label));
        return { skills: { rows, maxRankLabel: RANK_LABELS[cap] } };
    }

    #featContext(slot, state, entry, plan) {
        const current = entry?.uuid ?? null;
        const rows = [];
        for (const f of this.featIndex) {
            if (!this.p.rarity[f.rarity] && f.uuid !== current) continue;
            const check = this.#featCheck(f, slot, state, plan);
            if (!check.fits) continue;
            // Feats already taken as often as allowed are hidden, like in the wizard
            if (f.maxTakable !== null && this.#timesTaken(f, slot, plan) >= f.maxTakable && f.uuid !== current) continue;
            if (this.p.eligibleOnly && check.lock.locked && f.uuid !== current) continue;
            rows.push({
                ...f,
                prereqs: check.prereqs,
                lock: check.lock,
                locked: check.lock.locked,
                selected: f.uuid === current,
                previewing: this.p.preview?.uuid === f.uuid,
                rarityLabel: f.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[f.rarity]) : null,
            });
        }
        const filtered = applyFeatFilters(rows, this.p.filters);
        this.currentRows = rows;
        const row = rows.find((r) => r.uuid === this.p.preview?.uuid);
        return {
            rows: filtered.rows,
            total: filtered.rows.length,
            filters: filtered.filters,
            search: this.p.search,
            rarity: this.p.rarity,
            eligibleOnly: this.p.eligibleOnly,
            current: entry ?? null,
            lock: row?.lock ?? null,
        };
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        const html = this.element;
        const search = html.querySelector("input.pcc-search");
        if (search) {
            const apply = () => {
                const q = search.value.trim().toLowerCase();
                this.p.search = search.value;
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
                this.p.rarity[box.dataset.rarity] = box.checked;
                this.render();
            });
        }
        html.querySelector("input[data-eligible]")?.addEventListener("change", (ev) => {
            this.p.eligibleOnly = ev.currentTarget.checked;
            this.render();
        });
        for (const sel of html.querySelectorAll("select[data-filter]")) {
            sel.addEventListener("change", () => {
                this.p.filters[sel.dataset.filter] = sel.value || null;
                this.render();
            });
        }
    }

    async #loadPreview(uuid) {
        if (this.previewCache.has(uuid)) return this.previewCache.get(uuid);
        const doc = await fromUuid(uuid);
        if (!doc) return null;
        const TextEditor = foundry.applications.ux.TextEditor.implementation;
        const html = await TextEditor.enrichHTML(doc.system.description?.value ?? "", { relativeTo: doc, secrets: false });
        const traits = (doc.system.traits?.value ?? []).map((t) => ({ slug: t, label: game.i18n.localize(CONFIG.PF2E.featTraits?.[t] ?? t) }));
        const rarity = doc.system.traits?.rarity;
        if (rarity && rarity !== "common") traits.unshift({ slug: rarity, label: game.i18n.localize(CONFIG.PF2E.rarityTraits[rarity]), rarity: true });
        const data = {
            uuid,
            name: doc.name,
            img: doc.img,
            html,
            level: doc.system.level?.value ?? null,
            typeLabel: game.i18n.localize("PF2ECC.Level"),
            traits,
            prerequisites: (doc.system.prerequisites?.value ?? []).map((p) => p.value).join("; "),
        };
        this.previewCache.set(uuid, data);
        return data;
    }

    /** The next slot without a plan, after the given one */
    #nextOpen(afterId, plan) {
        const slots = this.slots;
        const i = slots.findIndex((s) => s.slotId === afterId);
        return slots.slice(i + 1).find((s) => !plan.has(s.slotId)) ?? null;
    }

    /* ---------- Actions ---------- */

    static async #onTarget(event, target) {
        this.p.target = target.dataset.id;
        this.p.search = "";
        const e = getPlan(this.actor).get(this.p.target);
        this.p.preview = e?.kind === "feat" ? await this.#loadPreview(e.uuid) : null;
        this.render();
    }

    static async #onPreview(event, target) {
        this.p.preview = await this.#loadPreview(target.dataset.uuid);
        this.render();
    }

    static async #onPlan(event, target) {
        event.stopPropagation?.();
        const row = this.currentRows?.find((r) => r.uuid === target.dataset.uuid);
        if (!row || !this.p.target) return;
        if (row.locked) {
            ui.notifications.warn(row.lock.reasons.join(" "));
            return;
        }
        const plan = getPlan(this.actor);
        plan.set(this.p.target, { slotId: this.p.target, kind: "feat", uuid: row.uuid, name: row.name, img: row.img });
        this.p.preview = await this.#loadPreview(row.uuid);
        const next = this.#nextOpen(this.p.target, plan);
        if (next) {
            this.p.target = next.slotId;
            this.p.search = "";
        }
        await savePlan(this.actor, plan);
        this.render();
    }

    static async #onPickBoost(event, target) {
        const key = target.dataset.attr;
        if (!this.p.target?.startsWith("boosts-") || !ATTRIBUTES.includes(key)) return;
        const plan = getPlan(this.actor);
        const entry = plan.get(this.p.target) ?? { slotId: this.p.target, kind: "boosts", attrs: [] };
        const attrs = [...(entry.attrs ?? [])];
        if (attrs.includes(key)) attrs.splice(attrs.indexOf(key), 1);
        else if (attrs.length < 4) attrs.push(key);
        if (attrs.length) plan.set(this.p.target, { ...entry, attrs });
        else plan.delete(this.p.target);
        await savePlan(this.actor, plan);
        this.render();
    }

    static async #onPickSkill(event, target) {
        if (!this.p.target?.startsWith("skillinc-")) return;
        const slot = this.slots.find((s) => s.slotId === this.p.target);
        const state = this.timeline?.before.get(this.p.target);
        if (!slot || !state) return;
        const key = target.dataset.key;
        const plan = getPlan(this.actor);
        if (plan.get(slot.slotId)?.key === key) {
            plan.delete(slot.slotId);
        } else {
            const rank = state.ranks.get(key);
            if (rank === undefined || rank + 1 > maxRankAt(slot.level)) return;
            plan.set(slot.slotId, { slotId: slot.slotId, kind: "skillinc", key, label: state.labels.get(key) });
        }
        await savePlan(this.actor, plan);
        this.render();
    }

    static async #onUnplan(event, target) {
        event.stopPropagation?.();
        const plan = getPlan(this.actor);
        plan.delete(target.dataset.id ?? this.p.target);
        await savePlan(this.actor, plan);
        this.render();
    }

    static async #onClearAll() {
        const ok = await DialogV2.confirm({
            window: { title: game.i18n.localize("PF2ECC.Plan.ClearAll") },
            content: `<p>${game.i18n.localize("PF2ECC.Plan.ClearAllConfirm")}</p>`,
        });
        if (!ok) return;
        await savePlan(this.actor, new Map());
        this.render();
    }

    static #onClearFilters() {
        this.p.filters = {};
        this.render();
    }

    static async #onRequestAccess(event, target) {
        const uuid = target.dataset.uuid;
        const row = this.currentRows?.find((x) => x.uuid === uuid);
        if (!row) return;
        await ChatMessage.create({
            content: `<div class="pf2e-cc-request">
                <p>${game.i18n.format("PF2ECC.Request.Body", { actor: this.actor.name, item: `@UUID[${uuid}]{${row.name}}` })}</p>
                <p class="reason">${row.lock.reasons.join(" ")}</p>
                <p class="status">${game.i18n.localize("PF2ECC.Request.Pending")}</p>
            </div>`,
            whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
            speaker: ChatMessage.getSpeaker({ actor: this.actor }),
            flags: { [MODULE_ID]: { request: { actorUuid: this.actor.uuid, uuid, name: row.name, status: "pending" } } },
        });
        this.p.requested.add(uuid);
        ui.notifications.info(game.i18n.format("PF2ECC.Request.Sent", { item: row.name }));
        this.render();
    }

    static async #onGrantAccess(event, target) {
        if (game.user.isGM) await grantAccess(this.actor, target.dataset.uuid);
    }
}

function signed(n) {
    return n >= 0 ? `+${n}` : `${n}`;
}
