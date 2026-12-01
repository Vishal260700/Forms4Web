export const capacityAddons = {
  seats: { envPrefix: "TEAM_SEAT", limit: "memberLimit", units: 1 },
  linkedAddresses: { envPrefix: "LINKED_ADDRESS_PACK", limit: "linkedAddressLimit", units: 25 },
  storage: { envPrefix: "ATTACHMENT_STORAGE_PACK", limit: "attachmentStorageLimit", units: 10_000_000_000 },
};

export const capacityEntries = Object.entries(capacityAddons);

export function validCapacityQuantity(sku, value) {
  return Number.isSafeInteger(value) && value > 0 &&
    Number.isSafeInteger((value + 1) * capacityAddons[sku].units);
}
