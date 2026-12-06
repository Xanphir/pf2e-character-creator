/**
 * Class kits: the "Quick Equipment Packages" from Player Core p. 268 and Player Core 2 p. 277.
 * Prices are in copper. Items are looked up by name in the PF2e equipment compendium.
 * Options are extras the player may add to the kit, each with its own price.
 * Classes without a package in those books get the Adventurer's Pack only.
 */
import { MODULE_ID } from "./data.js";

const AP = ["Adventurer's Pack", 1];
const SLING = [["Sling", 1], ["Sling Bullets", 20]];

export const CLASS_KITS = {
    alchemist: { price: 832, items: [["Studded Leather Armor", 1], ["Dagger", 1], ...SLING, AP, ["Alchemist's Toolkit", 1], ["Caltrops", 2]], options: [{ price: 200, items: [["Repair Toolkit", 1]] }] },
    barbarian: {
        price: 400,
        items: [["Hide Armor", 1], ["Javelin", 4], AP, ["Grappling Hook", 1]],
        options: [{ price: 200, items: [["Greataxe", 1]] }, { price: 100, items: [["Greatclub", 1]] }, { price: 200, items: [["Greatsword", 1]] }, { price: 300, items: [["Battle Axe", 1], ["Steel Shield", 1]] }],
    },
    bard: { price: 752, items: [["Studded Leather Armor", 1], ["Dagger", 1], ["Rapier", 1], ...SLING, AP, ["Musical Instrument (Handheld)", 1]], options: [] },
    champion: { price: 870, items: [["Chain Mail", 1], ["Dagger", 1], ["Javelin", 4], AP, ["Crowbar", 1], ["Grappling Hook", 1]], options: [{ price: 200, items: [["Steel Shield", 1]] }], deityWeapon: true },
    cleric: { price: 170, items: [["Explorer's Clothing", 1], AP, ["Religious Symbol (Wooden)", 1]], options: [{ price: 600, items: [["Chain Mail", 1]] }, { price: 500, items: [["Healer's Toolkit", 1]] }], deityWeapon: true },
    druid: { price: 400, items: [["Hide Armor", 1], ["Javelin", 4], ["Spear", 1], AP, ["Primal Symbol", 1]], options: [{ price: 500, items: [["Healer's Toolkit", 1]] }] },
    fighter: {
        price: 580,
        items: [["Scale Mail", 1], ["Dagger", 1], AP, ["Grappling Hook", 1]],
        options: [{ price: 200, items: [["Greatsword", 1]] }, { price: 620, items: [["Longbow", 1], ["Arrows", 20]] }, { price: 300, items: [["Longsword", 1], ["Steel Shield", 1]] }],
    },
    investigator: {
        price: 920,
        items: [["Studded Leather Armor", 1], ["Crossbow", 1], ["Bolts", 20], ["Sap", 1], ["Shortsword", 1], AP, ["Crowbar", 1]],
        options: [{ price: 300, items: [["Alchemist's Toolkit", 1]] }, { price: 300, items: [["Manacles (Simple)", 1]] }, { price: 100, items: [["Writing Set", 1]] }],
    },
    monk: { price: 530, items: [["Explorer's Clothing", 1], ["Dart", 10], AP, ["Climbing Kit", 1], ["Grappling Hook", 1], ["Smoke Ball (Lesser)", 1]], options: [{ price: 0, items: [["Staff", 1]] }, { price: 50, items: [["Longspear", 1]] }] },
    oracle: { price: 552, items: [["Studded Leather Armor", 1], ["Mace", 1], ...SLING, AP], options: [{ price: 200, items: [["Steel Shield", 1]] }, { price: 500, items: [["Healer's Toolkit", 1]] }] },
    ranger: {
        price: 370,
        items: [["Leather Armor", 1], ["Dagger", 1], AP],
        options: [{ price: 620, items: [["Longbow", 1], ["Arrows", 20]] }, { price: 300, items: [["Longsword", 1], ["Steel Shield", 1]] }, { price: 180, items: [["Shortsword", 2]] }],
    },
    rogue: { price: 620, items: [["Leather Armor", 1], ["Dagger", 1], ["Rapier", 1], AP], options: [{ price: 300, items: [["Thieves' Toolkit", 1]] }] },
    sorcerer: { price: 242, items: [["Explorer's Clothing", 1], ["Dagger", 1], ...SLING, AP], options: [{ price: 60, items: [["Caltrops", 2]] }] },
    swashbuckler: {
        price: 870,
        items: [["Leather Armor", 1], ["Hand Crossbow", 1], ["Bolts", 20], ["Rapier", 1], AP],
        options: [{ price: 100, items: [["Buckler", 1]] }, { price: 50, items: [["Dueling Cape", 1]] }, { price: 200, items: [["Clothing (Fine)", 1]] }, { price: 10, items: [["Grappling Hook", 1]] }, { price: 50, items: [["Main-Gauche", 1]] }],
    },
    witch: { price: 182, items: [["Explorer's Clothing", 1], ["Sickle", 1], ...SLING, ["Staff", 1], AP], options: [{ price: 100, items: [["Cookware", 1]] }, { price: 500, items: [["Healer's Toolkit", 1]] }] },
    wizard: { price: 260, items: [["Explorer's Clothing", 1], ["Staff", 1], AP, ["Writing Set", 1]], options: [{ price: 320, items: [["Crossbow", 1], ["Bolts", 20]] }] },
};

/** Kit for a class slug: its Player Core package, or just the Adventurer's Pack */
export function kitFor(classSlug) {
    return CLASS_KITS[classSlug] ?? { price: 150, items: [AP], options: [], generic: true };
}

let nameIndex = null;

/** Map of lower-case name -> uuid for the PF2e equipment compendium (kits included) */
async function equipmentByName() {
    if (nameIndex) return nameIndex;
    nameIndex = new Map();
    try {
        const pack = game.packs.get("pf2e.equipment-srd");
        const index = pack ? await pack.getIndex() : [];
        for (const e of index) {
            const key = e.name.toLowerCase();
            if (!nameIndex.has(key)) nameIndex.set(key, e.uuid ?? `Compendium.pf2e.equipment-srd.Item.${e._id}`);
        }
    } catch (err) {
        console.warn(`${MODULE_ID} | Could not index equipment for class kits`, err);
    }
    return nameIndex;
}

/** Resolve [name, qty] pairs to { name, qty, uuid } (uuid null when not found) */
export async function resolveKitItems(pairs) {
    const byName = await equipmentByName();
    return pairs.map(([name, qty]) => ({ name, qty, uuid: byName.get(name.toLowerCase()) ?? null }));
}

/** Label for an option: "Longbow + Arrows ×20" */
export function optionLabel(option) {
    return option.items.map(([name, qty]) => (qty > 1 ? `${name} ×${qty}` : name)).join(" + ");
}
