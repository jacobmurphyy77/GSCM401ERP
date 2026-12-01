export type PurchaseLineDraft = { itemId: string; quantity: string; unitCost: string };
export function purchaseLines(draft: PurchaseLineDraft[]) {
  if (!draft.length || draft.length > 100) throw new Error("Add between 1 and 100 parts.");
  const ids = new Set<string>();
  let cents = 0;
  const lines = draft.map((row, index) => {
    if (!row.itemId) throw new Error(`Choose a part for line ${index + 1}.`);
    if (ids.has(row.itemId)) throw new Error("Each part can appear only once. Increase its existing quantity instead.");
    ids.add(row.itemId);
    const quantity = Number(row.quantity), unitCost = Number(row.unitCost);
    if (!/^\d+$/.test(row.quantity.trim()) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2147483647) throw new Error(`Line ${index + 1}: enter a positive whole quantity.`);
    if (!/^\d+(?:\.\d{0,2})?$/.test(row.unitCost.trim()) || !Number.isFinite(unitCost) || unitCost < 0 || unitCost > 9999999999.99) throw new Error(`Line ${index + 1}: enter a nonnegative unit cost with at most two decimal places.`);
    cents += quantity * Math.round(unitCost * 100);
    return { item_id: row.itemId, quantity, unit_cost: unitCost };
  });
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 999999999999) throw new Error("The purchase total must be positive and within the supported amount.");
  return { lines, total: cents / 100 };
}
