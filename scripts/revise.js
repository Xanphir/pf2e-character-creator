/**
 * Revise Character: swap a feat or a spell the character picked by mistake, without rebuilding.
 * Only feats in feat slots and spells in the class's spellcasting can be changed. Ancestry, heritage,
 * background and class are never offered. A player's changes go to the GM as a chat card with
 * Approve / Deny; the GM's own changes apply straight away.
 */
import { ATTRIBUTES, MODULE_ID, archetypeFeatFilter, rarityAllowed, checkPrerequisite, dedicationBlock, getArchetypeMap, getIndex, grantAccess, openDedication } from "./data.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const SLOT_RE = /^(ancestry|class|skill|general|archetype)-(\d+)$/;
const GROUP_ICONS = {
    ancestry: "fa-solid fa-dna",
    class: "fa-solid fa-shield-halved",
    skill: "fa-solid fa-screwdriver-wrench",
    general: "fa-solid fa-user",
    archetype: "fa-solid fa-masks-theater",
};

export class ReviseCharacter extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(actor, options = {}) {
        super({ ...options, id: `pf2e-cc-revise-${actor.id}` });
        this.actor = actor;
        this.r = {
            target: null, // id of the feat or spell item being replaced
            changes: new Map(), // old item id -> change
            preview: null,
            rarity: { common: true, uncommon: true, rare: true, unique: true },
            eligibleOnly: true,
            search: "",
            busy: false,
            requested: new Set(),
        };
        this.previewCache = new Map();
        this.currentRows = null;
        this.hookId = Hooks.on("updateActor", (doc, changes) => {
            if (doc === this.actor && changes.flags?.[MODULE_ID] && this.rendered) this.render();
        });
    }

    static DEFAULT_OPTIONS = {
        classes: ["pf2e-cc"],
        tag: "div",
        position: { width: 1000, height: 720 },
        window: { resizable: true, icon: "fa-solid fa-pen-to-square" },
        actions: {
            target: ReviseCharacter.#onTarget,
            choose: ReviseCharacter.#onChoose,
            preview: ReviseCharacter.#onPreview,
            undo: ReviseCharacter.#onUndo,
            submit: ReviseCharacter.#onSubmit,
            requestAccess: ReviseCharacter.#onRequestAccess,
            grantAccess: ReviseCharacter.#onGrantAccess,
        },
    };

    static PARTS = {
        main: { template: `modules/${MODULE_ID}/templates/revise.hbs`, scrollable: [".pcc-steps", ".pcc-list", ".pcc-detail"] },
    };

    get title() {
        return game.i18n.format("PF2ECC.Revise.WindowTitle", { name: this.actor.name });
    }

    /* ---------- What can be revised ---------- */

    /** Feats sitting in a feat slot (not granted by a feature) */
    get featTargets() {
        const out = [];
        for (const item of this.actor.itemTypes.feat) {
            const loc = typeof item.system.location === "string" ? item.system.location : null;
            const m = loc?.match(SLOT_RE);
            if (!m || item.flags?.pf2e?.grantedBy) continue;
            out.push({ id: item.id, name: item.name, img: item.img, uuid: item.sourceId ?? item.flags?.core?.sourceId ?? null, kind: "feat", groupId: m[1], slotId: loc, level: Number(m[2]) });
        }
        return out.sort((a, b) => a.level - b.level || a.groupId.localeCompare(b.groupId));
    }

    /** Prepared and spontaneous spellcasting entries with their spells */
    get spellTargets() {
        const out = [];
        for (const entry of this.actor.itemTypes.spellcastingEntry) {
            const category = entry.system.prepared?.value;
            if (!["prepared", "spontaneous"].includes(category)) continue;
            for (const spell of this.actor.itemTypes.spell) {
                if (spell.system.location?.value !== entry.id) continue;
                if (spell.system.traits?.value?.includes("focus")) continue;
                const isCantrip = spell.system.traits?.value?.includes("cantrip");
                const rank = isCantrip ? 0 : Number(spell.system.location?.heightenedLevel ?? spell.system.level?.value ?? 1);
                out.push({ id: spell.id, name: spell.name, img: spell.img, kind: "spell", entryId: entry.id, entryName: entry.name, tradition: entry.system.tradition?.value, category, rank, isCantrip });
            }
        }
        return out.sort((a, b) => a.entryName.localeCompare(b.entryName) || a.rank - b.rank || a.name.localeCompare(b.name));
    }

    #findTarget(id) {
        return this.featTargets.find((t) => t.id === id) ?? this.spellTargets.find((t) => t.id === id) ?? null;
    }

    #access() {
        const flags = this.actor.flags?.[MODULE_ID] ?? {};
        return { unlocked: new Set(flags.unlocked ?? []), traditions: new Set(flags.traditions ?? []) };
    }

    /** Prerequisite context from the character as it is now, minus the feat being replaced */
    #prereqContext(excludeId) {
        const skillRanks = {};
        const byLabel = new Map();
        for (const [slug, data] of Object.entries(CONFIG.PF2E.skills)) {
            const rank = this.actor.system.skills?.[slug]?.rank ?? 0;
            skillRanks[slug] = rank;
            byLabel.set(slug, rank);
            byLabel.set(game.i18n.localize(data.label ?? data).toLowerCase(), rank);
        }
        for (const lore of this.actor.itemTypes.lore ?? []) byLabel.set(lore.name.toLowerCase(), lore.system.proficient?.value ?? 0);
        const attributes = Object.fromEntries(ATTRIBUTES.map((a) => [a, this.actor.system.abilities?.[a]?.mod ?? 0]));
        const featNames = new Set(
            [...this.actor.itemTypes.feat.filter((f) => f.id !== excludeId), this.actor.ancestry, this.actor.heritage, this.actor.class, this.actor.background]
                .filter(Boolean)
                .map((f) => f.name.toLowerCase()),
        );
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

    /**
     * Lock state for a replacement. Unmet requirements block it (unless the GM unlocked it).
     * Uncommon and rare options can be chosen, because the GM approves the whole revision anyway;
     * they are flagged on the request.
     */
    #lockFor(entry, prereqs = []) {
        const unlocked = this.#access().unlocked.has(entry.uuid);
        const unmet = prereqs.filter((p) => p.state === "unmet").map((p) => p.text);
        const reasons = !unlocked && unmet.length ? [game.i18n.format("PF2ECC.Lock.Prereq", { list: unmet.join("; ") })] : [];
        return {
            uuid: entry.uuid,
            name: entry.name,
            locked: reasons.length > 0 && !game.user.isGM,
            reasons,
            warnings: prereqs.filter((p) => p.state === "unknown").map((p) => p.text),
            unlocked,
            requested: this.r.requested.has(entry.uuid),
            rarityNote: entry.rarity && entry.rarity !== "common" && !unlocked && !rarityAllowed(),
        };
    }

    #featFilter(target) {
        const cls = this.actor.class;
        const classSlug = cls ? (cls.slug ?? cls.name.slugify()) : null;
        const countsAs = this.actor.system.details?.ancestry?.countsAs ?? [];
        const ancestryTraits = [...countsAs, this.actor.ancestry?.slug, this.actor.heritage?.slug].filter(Boolean);
        const taken = this.actor.itemTypes.feat
            .filter((f) => f.id !== target.id && Number(String(f.system.location ?? "").split("-").pop() || 0) < target.level)
            .map((f) => ({ name: f.name, uuid: f.sourceId ?? f.uuid, traits: f.system.traits?.value ?? [], prerequisites: (f.system.prerequisites?.value ?? []).map((x) => x.value) }));
        const isArchetype = archetypeFeatFilter({ classSlug, className: cls?.name, taken, archMap: this.archMap });
        switch (target.groupId) {
            case "ancestry":
                return (f) => f.category === "ancestry" && f.traits.some((t) => ancestryTraits.includes(t));
            case "class":
                return (f) => (f.category === "class" && f.traits.includes(classSlug)) || (target.level >= 2 && isArchetype(f));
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

    /* ---------- Context ---------- */

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        this.currentRows = null;
        const target = this.r.target ? this.#findTarget(this.r.target) : null;
        if (target?.kind === "feat" && !this.featIndex) this.featIndex = await getIndex("feat");
        if (target?.kind === "feat") this.archMap ??= await getArchetypeMap();
        if (target?.kind === "spell" && !this.spellIndex) this.spellIndex = await getIndex("spell");

        const decorate = (t) => {
            const change = this.r.changes.get(t.id);
            return { ...t, active: t.id === this.r.target, changed: !!change, newName: change?.newName };
        };
        const featGroups = this.featTargets.map((t) => ({ ...decorate(t), icon: GROUP_ICONS[t.groupId], label: `${game.i18n.localize(`PF2ECC.FeatGroup.${t.groupId}`)} ${t.level}` }));
        const spells = this.spellTargets.map((t) => ({ ...decorate(t), icon: "fa-solid fa-wand-sparkles", label: t.rank === 0 ? game.i18n.localize("PF2ECC.Create.Cantrips") : game.i18n.format("PF2ECC.Spells.RankN", { rank: t.rank }) }));

        Object.assign(context, {
            actor: { name: this.actor.name, img: this.actor.img },
            level: this.actor.level,
            className: this.actor.class?.name ?? "",
            feats: featGroups,
            spells,
            target: target ? { ...target } : null,
            rows: target ? (target.kind === "feat" ? this.#featRows(target) : this.#spellRows(target)) : [],
            search: this.r.search,
            rarity: this.r.rarity,
            eligibleOnly: this.r.eligibleOnly,
            changes: [...this.r.changes.values()],
            changeCount: this.r.changes.size,
            isGM: game.user.isGM,
            busy: this.r.busy,
            preview: this.r.preview,
        });
        context.total = context.rows.length;
        const row = this.r.preview ? this.currentRows?.find((x) => x.uuid === this.r.preview.uuid) : null;
        context.lock = row?.lock ?? null;
        return context;
    }

    #featRows(target) {
        const filter = this.#featFilter(target);
        const ctx = this.#prereqContext(target.id);
        const owned = new Map();
        for (const f of this.actor.itemTypes.feat) {
            if (f.id === target.id) continue;
            const key = f.name.toLowerCase();
            owned.set(key, (owned.get(key) ?? 0) + 1);
        }
        const chosen = this.r.changes.get(target.id)?.newUuid;
        // Other feats taken at or before this slot's level, for the dedication rule
        const taken = this.actor.itemTypes.feat
            .filter((f) => f.id !== target.id && Number(String(f.system.location ?? "").split("-").pop() || 0) <= target.level)
            .map((f) => ({ name: f.name, uuid: f.sourceId ?? f.uuid, traits: f.system.traits?.value ?? [], prerequisites: (f.system.prerequisites?.value ?? []).map((x) => x.value) }));
        const open = openDedication(taken, this.archMap);
        const rows = [];
        for (const f of this.featIndex) {
            if (f.level > target.level) continue;
            if (f.onlyLevel1 && target.level > 1) continue;
            if (!filter(f)) continue;
            if (!this.r.rarity[f.rarity] && f.uuid !== chosen) continue;
            if (f.name.toLowerCase() === target.name.toLowerCase()) continue;
            if (f.maxTakable !== null && (owned.get(f.name.toLowerCase()) ?? 0) >= f.maxTakable) continue;
            const prereqs = f.prerequisites.map((text) => {
                const met = checkPrerequisite(text, ctx);
                return { text, state: met === true ? "met" : met === false ? "unmet" : "unknown" };
            });
            if (open && f.traits.includes("dedication")) prereqs.push(dedicationBlock(open));
            const lock = this.#lockFor(f, prereqs);
            if (this.r.eligibleOnly && lock.locked) continue;
            rows.push({
                ...f,
                prereqs,
                lock,
                locked: lock.locked,
                selected: f.uuid === chosen,
                previewing: this.r.preview?.uuid === f.uuid,
                rarityLabel: f.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[f.rarity]) : null,
            });
        }
        this.currentRows = rows;
        return rows;
    }

    #spellRows(target) {
        const allowed = new Set([target.tradition, ...this.#access().traditions].filter(Boolean));
        const known = new Set(this.spellTargets.filter((t) => t.entryId === target.entryId && t.id !== target.id).map((t) => t.name.toLowerCase()));
        const chosen = this.r.changes.get(target.id)?.newUuid;
        const rows = [];
        for (const s of this.spellIndex) {
            if (s.isFocus || s.isRitual) continue;
            if (!s.traditions.some((t) => allowed.has(t))) continue;
            if (!this.r.rarity[s.rarity] && s.uuid !== chosen) continue;
            if (target.isCantrip ? !s.isCantrip : s.isCantrip || s.rank > target.rank) continue;
            // Prepared casters swap like for like; repertoire spells may be lower rank, heightened
            if (!target.isCantrip && target.category === "prepared" && s.rank !== target.rank) continue;
            if (s.name.toLowerCase() === target.name.toLowerCase() || known.has(s.name.toLowerCase())) continue;
            const lock = this.#lockFor(s);
            if (this.r.eligibleOnly && lock.locked) continue;
            rows.push({
                ...s,
                lock,
                locked: lock.locked,
                selected: s.uuid === chosen,
                previewing: this.r.preview?.uuid === s.uuid,
                heightened: !target.isCantrip && s.rank < target.rank,
                pickRank: target.rank,
                rarityLabel: s.rarity !== "common" ? game.i18n.localize(CONFIG.PF2E.rarityTraits[s.rarity]) : null,
            });
        }
        this.currentRows = rows;
        return rows;
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        const html = this.element;
        const search = html.querySelector("input.pcc-search");
        if (search) {
            const apply = () => {
                const q = search.value.trim().toLowerCase();
                this.r.search = search.value;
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
                this.r.rarity[box.dataset.rarity] = box.checked;
                this.render();
            });
        }
        html.querySelector("input[data-eligible]")?.addEventListener("change", (ev) => {
            this.r.eligibleOnly = ev.currentTarget.checked;
            this.render();
        });
    }

    async #loadPreview(uuid) {
        if (this.previewCache.has(uuid)) return this.previewCache.get(uuid);
        const doc = await fromUuid(uuid);
        if (!doc) return null;
        const TextEditor = foundry.applications.ux.TextEditor.implementation;
        const html = await TextEditor.enrichHTML(doc.system.description?.value ?? "", { relativeTo: doc, secrets: false });
        const traits = (doc.system.traits?.value ?? []).map((t) => ({ slug: t, label: game.i18n.localize(CONFIG.PF2E.featTraits?.[t] ?? CONFIG.PF2E.spellTraits?.[t] ?? t) }));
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

    /* ---------- Actions ---------- */

    static async #onTarget(event, target) {
        this.r.target = target.dataset.id;
        this.r.search = "";
        const change = this.r.changes.get(this.r.target);
        this.r.preview = change ? await this.#loadPreview(change.newUuid) : null;
        this.render();
    }

    static async #onPreview(event, target) {
        this.r.preview = await this.#loadPreview(target.dataset.uuid);
        this.render();
    }

    static async #onChoose(event, target) {
        event.stopPropagation?.();
        const uuid = target.dataset.uuid;
        this.r.preview = await this.#loadPreview(uuid);
        const row = this.currentRows?.find((x) => x.uuid === uuid);
        const t = this.#findTarget(this.r.target);
        if (!row || row.locked || !t) return this.render();
        this.r.changes.set(t.id, {
            kind: t.kind,
            oldId: t.id,
            oldName: t.name,
            newUuid: uuid,
            newName: row.name,
            groupId: t.groupId ?? null,
            slotId: t.slotId ?? null,
            entryId: t.entryId ?? null,
            rank: t.kind === "spell" ? t.rank : null,
            where: t.kind === "feat" ? `${game.i18n.localize(`PF2ECC.FeatGroup.${t.groupId}`)} ${t.level}` : t.rank === 0 ? `${t.entryName}, ${game.i18n.localize("PF2ECC.Create.Cantrips")}` : `${t.entryName}, ${game.i18n.format("PF2ECC.Spells.RankN", { rank: t.rank })}`,
            rarity: row.rarity !== "common" && !row.lock.unlocked ? row.rarity : null,
        });
        this.render();
    }

    static #onUndo(event, target) {
        event.stopPropagation?.();
        this.r.changes.delete(target.dataset.id);
        this.render();
    }

    static async #onSubmit() {
        if (this.r.busy || !this.r.changes.size) return;
        const changes = [...this.r.changes.values()];
        const list = `<ul>${changes.map((c) => `<li>${c.where}: <s>${c.oldName}</s> → <strong>${c.newName}</strong></li>`).join("")}</ul>`;
        const ok = await DialogV2.confirm({
            window: { title: game.i18n.localize("PF2ECC.Revise.Title") },
            content: `<p>${game.i18n.localize(game.user.isGM ? "PF2ECC.Revise.ConfirmGM" : "PF2ECC.Revise.ConfirmPlayer")}</p>${list}`,
            rejectClose: false,
        });
        if (!ok) return;
        this.r.busy = true;
        this.render();
        try {
            if (game.user.isGM) {
                await applyRevision(this.actor, changes);
                ui.notifications.info(game.i18n.format("PF2ECC.Revise.Applied", { name: this.actor.name }));
            } else {
                await requestRevision(this.actor, changes);
                ui.notifications.info(game.i18n.localize("PF2ECC.Revise.Sent"));
            }
            await this.close();
        } catch (err) {
            console.error(`${MODULE_ID} | Revision failed`, err);
            ui.notifications.error(game.i18n.localize("PF2ECC.Revise.Failed"));
            this.r.busy = false;
            this.render();
        }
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
        this.r.requested.add(uuid);
        ui.notifications.info(game.i18n.format("PF2ECC.Request.Sent", { item: row.name }));
        this.render();
    }

    static async #onGrantAccess(event, target) {
        if (game.user.isGM) await grantAccess(this.actor, target.dataset.uuid);
    }

    async _onClose(options) {
        Hooks.off("updateActor", this.hookId);
        return super._onClose?.(options);
    }
}

/** Whisper the GM a chat card listing the changes, with Approve / Deny (buttons added in main.js) */
export async function requestRevision(actor, changes) {
    const rows = changes
        .map((c) => `<li>${c.where}: <s>${c.oldName}</s> → @UUID[${c.newUuid}]{${c.newName}}${c.rarity ? ` <em>(${game.i18n.localize(CONFIG.PF2E.rarityTraits[c.rarity] ?? c.rarity)})</em>` : ""}</li>`)
        .join("");
    await ChatMessage.create({
        content: `<div class="pf2e-cc-request">
            <p>${game.i18n.format("PF2ECC.Revise.Body", { actor: actor.name })}</p>
            <ul>${rows}</ul>
            <p class="status">${game.i18n.localize("PF2ECC.Request.Pending")}</p>
        </div>`,
        whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
        speaker: ChatMessage.getSpeaker({ actor }),
        flags: { [MODULE_ID]: { revision: { actorUuid: actor.uuid, changes, status: "pending" } } },
    });
}

/**
 * Apply revision changes to a character: remove each old feat or spell and put the new one in its place.
 * Changes whose old item is gone (already changed on the sheet) are skipped. Returns how many were applied.
 */
export async function applyRevision(actor, changes) {
    let applied = 0;
    for (const c of changes) {
        const old = actor.items.get(c.oldId);
        if (!old) continue;
        const doc = await fromUuid(c.newUuid);
        if (!doc) continue;
        if (c.kind === "feat") {
            await actor.deleteEmbeddedDocuments("Item", [c.oldId]);
            await actor.feats.insertFeat(doc, { groupId: c.groupId, slotId: c.slotId });
        } else {
            const entry = actor.items.get(c.entryId);
            if (!entry) continue;
            await actor.deleteEmbeddedDocuments("Item", [c.oldId]);
            await entry.spells.addSpell(doc, { groupId: c.rank === 0 ? "cantrips" : c.rank });
        }
        applied += 1;
    }
    if (applied && game.settings.get(MODULE_ID, "chatMessage")) {
        await ChatMessage.create({
            content: `<div class="pf2e-cc-chat"><h3><i class="fa-solid fa-pen-to-square"></i> ${game.i18n.format("PF2ECC.Revise.Chat", { name: actor.name })}</h3><ul>${changes.map((c) => `<li><s>${c.oldName}</s> → ${c.newName}</li>`).join("")}</ul></div>`,
            speaker: ChatMessage.getSpeaker({ actor }),
        });
    }
    return applied;
}
