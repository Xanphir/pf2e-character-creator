/**
 * Writes the player's level-up choices onto the character.
 *
 * Order matters:
 *  1. Level, XP, attribute boosts and skill ranks go in one actor update. The PF2e system reacts to
 *     the level change by adding the class's new features and adjusting current HP.
 *  2. Feats are slotted afterwards, because their slots ("class-4", "skill-4", ...) only exist once
 *     the character is at the new level.
 *  3. Spell slots and new spells go into the spellcasting entries.
 */
import { MODULE_ID } from "./data.js";

export async function applyLevelUp(actor, plan, choices) {
    const log = [];
    const hpBefore = actor.hitPoints?.max ?? actor.system.attributes.hp.max;

    /* 0. Remember how the character was, so the level-up can be undone */
    // Undo Level Up was removed in favour of Revise; no snapshot is saved any more

    /* 1. Actor update */
    const update = { "system.details.level.value": plan.to };

    if (game.settings.get(MODULE_ID, "deductXP")) {
        const xp = actor.system.details.xp;
        if (xp && xp.value >= xp.max) update["system.details.xp.value"] = xp.value - xp.max;
    }

    if (plan.boosts.bucket && choices.boosts.length) {
        const merged = plan.boosts.gradual ? [...plan.boosts.existing, ...choices.boosts] : [...choices.boosts];
        update[`system.build.attributes.boosts.${plan.boosts.bucket}`] = merged;
        log.push(`${game.i18n.localize("PF2ECC.Step.Boosts")}: ${choices.boosts.map((a) => a.toUpperCase()).join(", ")}`);
    }

    const loreUpdates = [];
    for (const pick of [choices.skillIncrease, choices.newSkill].filter(Boolean)) {
        if (pick.type === "lore") {
            loreUpdates.push({ _id: pick.id, "system.proficient.value": pick.newRank });
        } else {
            update[`system.skills.${pick.id}.rank`] = pick.newRank;
        }
        log.push(`${pick.label}: ${pick.newRankLabel}`);
    }

    await actor.update(update);
    if (loreUpdates.length) await actor.updateEmbeddedDocuments("Item", loreUpdates);

    /* 2. Feats */
    for (const slot of plan.featSlots) {
        const uuid = choices.feats[slot.slotId];
        if (!uuid) continue;
        try {
            const feat = await fromUuid(uuid);
            if (!feat) throw new Error(`Feat not found: ${uuid}`);
            if (actor.feats?.insertFeat) {
                await actor.feats.insertFeat(feat, { groupId: slot.groupId, slotId: slot.slotId });
            } else {
                // Fallback if the system API changes: create the feat with its location set directly
                const source = foundry.utils.mergeObject(feat.toObject(), {
                    system: { location: slot.slotId, level: { taken: slot.level } },
                });
                await actor.createEmbeddedDocuments("Item", [source]);
            }
            log.push(`${game.i18n.localize(`PF2ECC.FeatGroup.${slot.groupId}`)}: ${feat.name}`);
        } catch (err) {
            console.error(`${MODULE_ID} | Failed to add feat`, err);
            ui.notifications.error(game.i18n.format("PF2ECC.Error.Feat", { uuid }));
        }
    }

    /* 3. Spells */
    for (const entryPlan of plan.spellEntries) {
        const entry = actor.items.get(entryPlan.entryId);
        if (!entry) continue;

        if (choices.applySlots[entryPlan.entryId] !== false && entryPlan.slotChanges.length) {
            const slotUpdate = {};
            for (const change of entryPlan.slotChanges) {
                slotUpdate[`system.slots.slot${change.rank}.max`] = change.to;
                // Spontaneous casters track remaining slots in `value`; give them a full tank
                if (entryPlan.category === "spontaneous") slotUpdate[`system.slots.slot${change.rank}.value`] = change.to;
            }
            await entry.update(slotUpdate);
            log.push(
                `${entry.name}: ${entryPlan.slotChanges
                    .map((c) => game.i18n.format("PF2ECC.Spells.SlotChange", { rank: c.rank, from: c.from, to: c.to }))
                    .join(", ")}`,
            );
        }

        // Automatic grants (the sorcerer's sorcerous gift) come first, then the player's picks
        const picks = [...(entryPlan.gifts ?? []), ...(choices.spells[entryPlan.entryId] ?? [])];
        const added = [];
        for (const pick of picks) {
            try {
                const spell = await fromUuid(pick.uuid);
                if (!spell) throw new Error(`Spell not found: ${pick.uuid}`);
                const collection = actor.items.get(entryPlan.entryId)?.spells;
                if (collection?.addSpell) {
                    await collection.addSpell(spell, { groupId: pick.rank });
                } else {
                    const source = foundry.utils.mergeObject(spell.toObject(), {
                        system: { location: { value: entryPlan.entryId } },
                    });
                    if (entryPlan.category === "spontaneous" && pick.rank > spell.system.level.value) {
                        source.system.location.heightenedLevel = pick.rank;
                    }
                    await actor.createEmbeddedDocuments("Item", [source]);
                }
                added.push(pick.rank > (spell.system.level?.value ?? pick.rank) ? `${spell.name} (${pick.rank})` : spell.name);
            } catch (err) {
                console.error(`${MODULE_ID} | Failed to add spell`, err);
                ui.notifications.error(game.i18n.format("PF2ECC.Error.Spell", { uuid: pick.uuid }));
            }
        }
        if (added.length) log.push(`${entry.name}: ${added.join(", ")}`);

        // Repertoire swap: remove the spell the player traded away
        const swap = choices.swaps?.[entryPlan.entryId];
        if (swap && actor.items.get(swap.id)) {
            await actor.deleteEmbeddedDocuments("Item", [swap.id]);
            log.push(`${entry.name}: ${game.i18n.format("PF2ECC.Spells.Swapped", { name: swap.name })}`);
        }
    }

    /* Announce it */
    const hpAfter = actor.hitPoints?.max ?? actor.system.attributes.hp.max;
    if (game.settings.get(MODULE_ID, "chatMessage")) {
        const features = plan.features.map((f) => f.name);
        const content = `
            <div class="pf2e-cc-chat">
                <h3><i class="fa-solid fa-angles-up"></i> ${game.i18n.format("PF2ECC.Chat.Title", { name: actor.name, level: plan.to })}</h3>
                <p><strong>${game.i18n.localize("PF2ECC.Step.HP")}:</strong> ${hpBefore} → ${hpAfter}</p>
                ${features.length ? `<p><strong>${game.i18n.localize("PF2ECC.Step.Features")}:</strong> ${features.join(", ")}</p>` : ""}
                ${log.length ? `<ul>${log.map((l) => `<li>${l}</li>`).join("")}</ul>` : ""}
            </div>`;
        await ChatMessage.create({ content, speaker: ChatMessage.getSpeaker({ actor }) });
    }

    return { hpBefore, hpAfter, log };
}

/* -------------------------------------------- */
/*  Undo                                        */
/* -------------------------------------------- */

const BOOST_BUCKETS = ["1", "5", "10", "15", "20"];

/** Store what the level-up is about to change in an actor flag. Only the latest level-up is kept. */
async function saveUndoSnapshot(actor, plan, choices) {
    const src = actor._source?.system ?? actor.system;
    const swapIds = Object.values(choices.swaps ?? {}).map((s) => s?.id).filter(Boolean);
    const snapshot = {
        from: actor.level,
        to: plan.to,
        xp: src.details?.xp?.value ?? 0,
        boosts: Object.fromEntries(BOOST_BUCKETS.map((b) => [b, [...(src.build?.attributes?.boosts?.[b] ?? [])]])),
        skills: Object.fromEntries(Object.entries(src.skills ?? {}).map(([slug, s]) => [slug, s?.rank ?? 0])),
        itemIds: actor.items.map((i) => i.id),
        lores: actor.itemTypes.lore.map((l) => ({ _id: l.id, rank: l.system.proficient?.value ?? 0 })),
        entries: plan.spellEntries.map((e) => actor.items.get(e.entryId)).filter(Boolean).map((e) => ({ _id: e.id, slots: foundry.utils.deepClone(e._source?.system?.slots ?? e.system.slots) })),
        deleted: swapIds.map((id) => actor.items.get(id)?.toObject()).filter(Boolean),
    };
    if (actor.getFlag(MODULE_ID, "undo")) await actor.unsetFlag(MODULE_ID, "undo");
    await actor.setFlag(MODULE_ID, "undo", snapshot);
}

/** The saved level-up, if it is still the character's latest one */
export function undoInfo(actor) {
    const snap = actor?.getFlag?.(MODULE_ID, "undo");
    return snap && actor.level === snap.to ? snap : null;
}

/**
 * Put the character back the way it was before the last level-up through this module:
 * remove what it added (feats, class features, spells), restore level, XP, boosts, skills,
 * spell slots and any repertoire spell that was swapped out.
 */
export async function undoLevelUp(actor) {
    const snap = undoInfo(actor);
    if (!snap) throw new Error("Nothing to undo");
    const keep = new Set(snap.itemIds);
    const added = actor.items.filter((i) => !keep.has(i.id)).map((i) => i.id);
    if (added.length) await actor.deleteEmbeddedDocuments("Item", added);

    const update = {
        "system.details.level.value": snap.from,
        "system.details.xp.value": snap.xp,
    };
    for (const b of BOOST_BUCKETS) update[`system.build.attributes.boosts.${b}`] = snap.boosts[b] ?? [];
    for (const [slug, rank] of Object.entries(snap.skills)) update[`system.skills.${slug}.rank`] = rank;
    await actor.update(update);

    const itemUpdates = [
        ...snap.lores.filter((l) => actor.items.get(l._id)).map((l) => ({ _id: l._id, "system.proficient.value": l.rank })),
        ...snap.entries.filter((e) => actor.items.get(e._id)).map((e) => ({ _id: e._id, "system.slots": e.slots })),
    ];
    if (itemUpdates.length) await actor.updateEmbeddedDocuments("Item", itemUpdates);
    const missing = snap.deleted.filter((d) => !actor.items.get(d._id));
    if (missing.length) await actor.createEmbeddedDocuments("Item", missing, { keepId: true });

    const max = actor.hitPoints?.max ?? actor.system.attributes.hp.max;
    if (actor.system.attributes.hp.value > max) await actor.update({ "system.attributes.hp.value": max });
    await actor.unsetFlag(MODULE_ID, "undo");

    if (game.settings.get(MODULE_ID, "chatMessage")) {
        await ChatMessage.create({
            content: `<div class="pf2e-cc-chat"><h3><i class="fa-solid fa-rotate-left"></i> ${game.i18n.format("PF2ECC.Undo.Chat", { name: actor.name, level: snap.from })}</h3></div>`,
            speaker: ChatMessage.getSpeaker({ actor }),
        });
    }
}

/** A player asks the GM to undo their last level-up */
export async function requestUndo(actor) {
    const snap = undoInfo(actor);
    if (!snap) return;
    await ChatMessage.create({
        content: `<div class="pf2e-cc-request">
            <p>${game.i18n.format("PF2ECC.Undo.Body", { actor: actor.name, from: snap.to, to: snap.from })}</p>
            <p class="status">${game.i18n.localize("PF2ECC.Request.Pending")}</p>
        </div>`,
        whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
        speaker: ChatMessage.getSpeaker({ actor }),
        flags: { [MODULE_ID]: { undo: { actorUuid: actor.uuid, status: "pending" } } },
    });
}
