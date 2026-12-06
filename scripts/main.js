/**
 * PF2e Character Creator: entry point.
 */
import { MODULE_ID, clearIndexCache, grantAccess, revokeAccess } from "./data.js";
import { LevelUpWizard } from "./wizard.js";
import { CharacterCreator, isBlankCharacter } from "./creator.js";
import { ReviseCharacter, applyRevision } from "./revise.js";
import { requestUndo, undoInfo, undoLevelUp } from "./apply.js";
import { BuildPlanner } from "./planner.js";

/** Open the wizard for a character, with sanity checks */
function openWizard(actor) {
    if (!actor?.isOfType?.("character")) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Error.NotCharacter"));
        return null;
    }
    if (!actor.isOwner) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Error.NotOwner"));
        return null;
    }
    if (actor.level >= 20) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Error.MaxLevel"));
        return null;
    }
    if (actor.level < 1) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Error.LevelZero"));
        return null;
    }
    const existing = foundry.applications.instances.get(`pf2e-cc-${actor.id}`);
    if (existing) {
        existing.bringToFront?.();
        return existing;
    }
    const app = new LevelUpWizard(actor);
    app.render({ force: true });
    return app;
}

function canLevelUp(actor) {
    return actor?.type === "character" && actor.isOwner && actor.level >= 1 && actor.level < 20 && !isBlankCharacter(actor);
}

function canRevise(actor) {
    return actor?.type === "character" && actor.isOwner && !isBlankCharacter(actor);
}

/** Open the Revise Character window */
function openRevise(actor) {
    if (!canRevise(actor)) {
        ui.notifications.warn(game.i18n.localize(actor?.isOwner ? "PF2ECC.Revise.NeedBuilt" : "PF2ECC.Error.NotOwner"));
        return null;
    }
    const existing = foundry.applications.instances.get(`pf2e-cc-revise-${actor.id}`);
    if (existing) {
        existing.bringToFront?.();
        return existing;
    }
    const app = new ReviseCharacter(actor);
    app.render({ force: true });
    return app;
}

/** Open the Build Planner (future feat picks) */
function openPlanner(actor) {
    if (!canLevelUp(actor)) {
        ui.notifications.warn(game.i18n.localize(actor?.isOwner ? "PF2ECC.Plan.Nothing" : "PF2ECC.Error.NotOwner"));
        return null;
    }
    const existing = foundry.applications.instances.get(`pf2e-cc-planner-${actor.id}`);
    if (existing) {
        existing.bringToFront?.();
        return existing;
    }
    const app = new BuildPlanner(actor);
    app.render({ force: true });
    return app;
}

/** Undo the last level-up: the GM does it straight away, a player asks the GM */
async function openUndo(actor) {
    const snap = undoInfo(actor);
    if (!snap || !actor.isOwner) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Undo.Nothing"));
        return;
    }
    const { DialogV2 } = foundry.applications.api;
    const ok = await DialogV2.confirm({
        window: { title: game.i18n.localize("PF2ECC.Undo.Title") },
        content: `<p>${game.i18n.format(game.user.isGM ? "PF2ECC.Undo.ConfirmGM" : "PF2ECC.Undo.ConfirmPlayer", { name: actor.name, from: snap.to, to: snap.from })}</p>`,
        rejectClose: false,
    });
    if (!ok) return;
    try {
        if (game.user.isGM) {
            await undoLevelUp(actor);
            ui.notifications.info(game.i18n.format("PF2ECC.Undo.Done", { name: actor.name, level: snap.from }));
        } else {
            await requestUndo(actor);
            ui.notifications.info(game.i18n.localize("PF2ECC.Undo.Sent"));
        }
    } catch (err) {
        console.error(`${MODULE_ID} | Undo failed`, err);
        ui.notifications.error(game.i18n.localize("PF2ECC.Undo.Failed"));
    }
}

function canCreate(actor) {
    return actor?.isOwner && isBlankCharacter(actor);
}

/** Open the character creator on a blank character */
function openCreator(actor) {
    if (!actor?.isOfType?.("character")) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Error.NotCharacter"));
        return null;
    }
    if (!actor.isOwner) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Error.NotOwner"));
        return null;
    }
    if (!isBlankCharacter(actor)) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Create.NotBlank"));
        return null;
    }
    const existing = foundry.applications.instances.get(`pf2e-cc-create-${actor.id}`);
    if (existing) {
        existing.bringToFront?.();
        return existing;
    }
    const app = new CharacterCreator(actor);
    app.render({ force: true });
    return app;
}

/**
 * "Create Character" from the Actors sidebar.
 * Users allowed to create actors get a fresh blank character they own.
 * Everyone else continues a blank character the GM gave them, or is told to ask the GM.
 */
async function createFromSidebar() {
    const owned = game.actors.filter((a) => a.type === "character" && a.isOwner && !game.user.isGM && isBlankCharacter(a));
    if (owned.length) return openCreator(owned[0]);
    if (!game.user.can("ACTOR_CREATE")) {
        ui.notifications.warn(game.i18n.localize("PF2ECC.Create.AskGM"), { permanent: true });
        return null;
    }
    const actor = await Actor.implementation.create({
        name: game.i18n.localize("PF2ECC.Create.DefaultName"),
        type: "character",
        ownership: game.user.isGM ? {} : { [game.user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
    });
    if (!actor) return null;
    if (!game.user.isGM && !game.user.character) await game.user.update({ character: actor.id }).catch(() => null);
    return openCreator(actor);
}

function hasEnoughXP(actor) {
    const xp = actor.system.details?.xp;
    return !!xp && xp.max > 0 && xp.value >= xp.max;
}

Hooks.once("init", () => {
    game.settings.register(MODULE_ID, "deductXP", {
        name: "PF2ECC.Settings.DeductXP.Name",
        hint: "PF2ECC.Settings.DeductXP.Hint",
        scope: "world",
        config: true,
        type: Boolean,
        default: true,
    });
    game.settings.register(MODULE_ID, "chatMessage", {
        name: "PF2ECC.Settings.ChatMessage.Name",
        hint: "PF2ECC.Settings.ChatMessage.Hint",
        scope: "world",
        config: true,
        type: Boolean,
        default: true,
    });
    game.settings.register(MODULE_ID, "sheetButton", {
        name: "PF2ECC.Settings.SheetButton.Name",
        hint: "PF2ECC.Settings.SheetButton.Hint",
        scope: "world",
        config: true,
        type: String,
        choices: {
            always: "PF2ECC.Settings.SheetButton.Always",
            xp: "PF2ECC.Settings.SheetButton.XP",
        },
        default: "always",
    });
    game.settings.register(MODULE_ID, "includeOtherPacks", {
        name: "PF2ECC.Settings.OtherPacks.Name",
        hint: "PF2ECC.Settings.OtherPacks.Hint",
        scope: "world",
        config: true,
        type: Boolean,
        default: true,
        onChange: () => clearIndexCache(),
    });

    // Register the small shared templates as named partials
    const partials = {
        pccDetail: `modules/${MODULE_ID}/templates/detail.hbs`,
        pccRarity: `modules/${MODULE_ID}/templates/rarity.hbs`,
        pccFilters: `modules/${MODULE_ID}/templates/filters.hbs`,
    };
    for (const [name, path] of Object.entries(partials)) {
        foundry.applications.handlebars
            .getTemplate(path)
            .then((template) => Handlebars.registerPartial(name, template))
            .catch((err) => console.error(`${MODULE_ID} | Failed to load ${path}`, err));
    }
});

Hooks.once("ready", () => {
    const module = game.modules.get(MODULE_ID);
    module.api = { open: openWizard, create: openCreator, revise: openRevise, undo: openUndo, plan: openPlanner, LevelUpWizard, BuildPlanner, CharacterCreator, ReviseCharacter };
    if (game.system.id !== "pf2e") {
        console.warn(`${MODULE_ID} | This module only works with the Pathfinder 2e system.`);
    }
});

/* Header button on the (ApplicationV1) PF2e character sheet */
Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
    const actor = sheet.actor ?? sheet.document;
    if (canCreate(actor)) {
        buttons.unshift({
            label: game.i18n.localize("PF2ECC.Create.Button"),
            class: "pf2e-cc-create",
            icon: "fa-solid fa-user-plus",
            onclick: () => openCreator(actor),
        });
        return;
    }
    if (actor?.isOwner && undoInfo(actor)) {
        buttons.unshift({
            label: game.i18n.localize("PF2ECC.Undo.Button"),
            class: "pf2e-cc-undo",
            icon: "fa-solid fa-rotate-left",
            onclick: () => openUndo(actor),
        });
    }
    if (canRevise(actor)) {
        buttons.unshift({
            label: game.i18n.localize("PF2ECC.Revise.Button"),
            class: "pf2e-cc-revise",
            icon: "fa-solid fa-pen-to-square",
            onclick: () => openRevise(actor),
        });
    }
    if (!canLevelUp(actor)) return;
    buttons.unshift({
        label: game.i18n.localize("PF2ECC.Plan.Button"),
        class: "pf2e-cc-plan",
        icon: "fa-solid fa-map",
        onclick: () => openPlanner(actor),
    });
    buttons.unshift({
        label: game.i18n.localize("PF2ECC.LevelUp"),
        class: "pf2e-cc-open",
        icon: "fa-solid fa-angles-up",
        onclick: () => openWizard(actor),
    });
});

/* Header control in case the character sheet is an ApplicationV2 sheet (future-proofing) */
Hooks.on("getHeaderControlsActorSheetV2", (app, controls) => {
    const actor = app.document;
    if (canCreate(actor)) {
        controls.unshift({
            icon: "fa-solid fa-user-plus",
            label: "PF2ECC.Create.Button",
            action: "pf2eCharacterCreator",
            onClick: () => openCreator(actor),
        });
        return;
    }
    if (actor?.isOwner && undoInfo(actor)) {
        controls.unshift({
            icon: "fa-solid fa-rotate-left",
            label: "PF2ECC.Undo.Button",
            action: "pf2eUndoLevelUp",
            onClick: () => openUndo(actor),
        });
    }
    if (canRevise(actor)) {
        controls.unshift({
            icon: "fa-solid fa-pen-to-square",
            label: "PF2ECC.Revise.Button",
            action: "pf2eReviseCharacter",
            onClick: () => openRevise(actor),
        });
    }
    if (!canLevelUp(actor)) return;
    controls.unshift({
        icon: "fa-solid fa-map",
        label: "PF2ECC.Plan.Button",
        action: "pf2ePlanBuild",
        onClick: () => openPlanner(actor),
    });
    controls.unshift({
        icon: "fa-solid fa-angles-up",
        label: "PF2ECC.LevelUp",
        action: "pf2eLevelUpWizard",
        onClick: () => openWizard(actor),
    });
});

/* A glowing button next to the level on the sheet */
Hooks.on("renderCharacterSheetPF2e", (sheet, html) => {
    const actor = sheet.actor;
    const root = html instanceof HTMLElement ? html : html[0];
    if (canCreate(actor)) {
        // A floating bar near the bottom of the sheet window, so it never pushes the sheet layout around
        const el = sheet.element;
        const body = (el instanceof HTMLElement ? el : el?.[0]) ?? root;
        if (!body || body.querySelector(".pf2e-cc-create-banner")) return;
        const banner = document.createElement("div");
        banner.className = "pf2e-cc-create-banner";
        banner.innerHTML = `<i class="fa-solid fa-user-plus"></i><span>${game.i18n.localize("PF2ECC.Create.SheetBanner")}</span>
            <button type="button"><i class="fa-solid fa-wand-magic-sparkles"></i> ${game.i18n.localize("PF2ECC.Create.Button")}</button>`;
        banner.querySelector("button").addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openCreator(actor);
        });
        body.append(banner);
        return;
    }
    if (!canLevelUp(actor)) return;
    const mode = game.settings.get(MODULE_ID, "sheetButton");
    const ready = hasEnoughXP(actor);
    if (mode === "xp" && !ready) return;

    const levelBox = root?.querySelector(".char-level .level");
    if (!levelBox || levelBox.querySelector(".pf2e-cc-sheet-button")) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = `pf2e-cc-sheet-button${ready ? " ready" : ""}`;
    button.dataset.tooltip = game.i18n.localize(ready ? "PF2ECC.SheetButton.Ready" : "PF2ECC.LevelUp");
    button.innerHTML = `<i class="fa-solid fa-angles-up"></i>`;
    button.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openWizard(actor);
    });
    levelBox.append(button);
});

/**
 * GM buttons on request cards (feat/spell unlocks and revisions).
 * Pending: Approve / Deny. Denied: Approve instead, so a GM can change their mind.
 * Approved unlock: Revoke.
 */
Hooks.on("renderChatMessageHTML", (message, html) => {
    const flags = message.flags?.[MODULE_ID] ?? {};
    const kind = flags.revision ? "revision" : flags.undo ? "undo" : flags.request ? "request" : null;
    if (!kind || !game.user.isGM) return;
    const data = flags[kind];
    const root = html instanceof HTMLElement ? html : html[0];
    const box = root?.querySelector(".pf2e-cc-request");
    if (!box || box.querySelector(".pcc-request-buttons")) return;

    const choices = [];
    if (data.status === "pending") choices.push(["approve", "fa-check", "PF2ECC.Request.Approve"], ["deny", "fa-xmark", "PF2ECC.Request.Deny"]);
    else if (data.status === "denied") choices.push(["approve", "fa-rotate-left", "PF2ECC.Request.ApproveInstead"]);
    else if (data.status === "approved" && kind === "request") choices.push(["revoke", "fa-lock", "PF2ECC.Request.Revoke"]);
    if (!choices.length) return;

    const buttons = document.createElement("div");
    buttons.className = "pcc-request-buttons";
    buttons.innerHTML = choices
        .map(([act, icon, label]) => `<button type="button" class="pcc-${act}" data-act="${act}"><i class="fa-solid ${icon}"></i> ${game.i18n.localize(label)}</button>`)
        .join("");
    box.append(buttons);

    const resolve = async (act) => {
        buttons.querySelectorAll("button").forEach((b) => (b.disabled = true));
        const actor = await fromUuid(data.actorUuid);
        let status;
        let state;
        if (act === "approve") {
            state = "approved";
            if (kind === "undo") {
                if (actor && undoInfo(actor)) {
                    await undoLevelUp(actor);
                    status = game.i18n.localize("PF2ECC.Request.Approved");
                } else status = game.i18n.localize("PF2ECC.Undo.Stale");
            } else if (kind === "revision") {
                const applied = actor ? await applyRevision(actor, data.changes) : 0;
                status = game.i18n.format("PF2ECC.Revise.ApprovedN", { n: applied, total: data.changes.length });
            } else {
                if (actor) await grantAccess(actor, data.uuid);
                status = game.i18n.localize("PF2ECC.Request.Approved");
            }
        } else if (act === "revoke") {
            state = "denied";
            if (actor) await revokeAccess(actor, data.uuid);
            status = game.i18n.localize("PF2ECC.Request.Revoked");
        } else {
            state = "denied";
            status = game.i18n.localize("PF2ECC.Request.Denied");
        }
        const content = message.content.replace(/<p class="status[^"]*">.*?<\/p>/s, `<p class="status ${state}">${status}</p>`);
        await message.update({ content, [`flags.${MODULE_ID}.${kind}.status`]: state });
    };
    for (const b of buttons.querySelectorAll("button")) b.addEventListener("click", () => resolve(b.dataset.act));
});

/* "Create Character" button in the Actors sidebar */
Hooks.on("renderActorDirectory", (app, html) => {
    if (game.system.id !== "pf2e") return;
    const root = html instanceof HTMLElement ? html : html[0];
    if (!root || root.querySelector(".pf2e-cc-dir-create")) return;
    // GUESS: v14 sidebar header markup; falls back to the top of the directory
    const header = root.querySelector(".header-actions") ?? root.querySelector(".directory-header") ?? root;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pf2e-cc-dir-create";
    button.innerHTML = `<i class="fa-solid fa-user-plus"></i> ${game.i18n.localize("PF2ECC.Create.Button")}`;
    button.addEventListener("click", (ev) => {
        ev.preventDefault();
        createFromSidebar();
    });
    if (header === root) root.prepend(button);
    else header.append(button);
});
