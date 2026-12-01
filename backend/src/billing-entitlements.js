export function whiteLabelEligible(plan) {
  return plan === "pro" || plan === "business";
}

export async function hasWhiteLabel(config, db, workspace, plan) {
  if (!config.stripe || !config.whiteLabelPrices?.month || !whiteLabelEligible(plan)) return false;
  const row = await db.prepare("SELECT price FROM workspace_white_label WHERE workspace = ?").get(workspace);
  return Boolean(row && Object.values(config.whiteLabelPrices).includes(row.price));
}
import { capacityAddons, capacityEntries, validCapacityQuantity } from "./capacity-catalog.js";
import { plans } from "./config.js";


export async function workspaceCapacity(config, db, workspace, plan) {
  const base = plans[plan];
  const limits = {
    memberLimit: 1 + base.teammateSeats,
    linkedAddressLimit: base.notificationAddresses,
    attachmentStorageLimit: base.attachmentStorageBytes,
  };
  const packs = {};
  if (!config.stripe || !whiteLabelEligible(plan) || !capacityEntries.some(([sku]) => config.capacityPrices?.[sku]?.month)) {
    return { ...limits, capacityPacks: packs };
  }
  const rows = await db.prepare("SELECT sku, price, quantity FROM workspace_capacity_addons WHERE workspace = ?").all(workspace);
  for (const { sku, price, quantity } of rows) {
    const configured = config.capacityPrices?.[sku];
    if (!configured || !Object.values(configured).includes(price) || !validCapacityQuantity(sku, quantity)) continue;
    const { limit, units } = capacityAddons[sku];
    packs[sku] = quantity;
    limits[limit] += units * quantity;
  }
  return { ...limits, capacityPacks: packs };
}
