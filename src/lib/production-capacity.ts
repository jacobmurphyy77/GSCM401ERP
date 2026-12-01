import type { PlanSnapshot } from './fulfillment-plan';

export type ProductionMaterial = {
  itemId: string; name: string; perBike: number; onHand: number; reserved: number;
  available: number; incoming: number; required: number | null; missing: number | null;
  buy: number | null; bikesPossible: number; limiting: boolean;
};
export type ProductionCapacity = {
  maxBuildable: number | null; requested: number | null; canRelease: boolean;
  materials: ProductionMaterial[]; issue: string | null; asOf: string | null;
};
const whole = (value: unknown) => (typeof value === 'number' || typeof value === 'string' && value.trim() !== '') && Number.isSafeInteger(Number(value)) && Number(value) >= 0;

/** Physical component capacity at one warehouse. Incoming POs are never issuable stock. */
export function productionCapacity(snapshot: PlanSnapshot | null, bikeId: string, warehouseId: string, quantity: number): ProductionCapacity {
  const requested = Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 2147483647 ? quantity : null;
  const unavailable = (issue: string): ProductionCapacity => ({ maxBuildable: null, requested, canRelease: false, materials: [], issue, asOf: null });
  if (!snapshot || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.locations) || !Array.isArray(snapshot.bom) || !Array.isArray(snapshot.inventory) || !Array.isArray(snapshot.purchase_orders)) return unavailable('Refresh data to confirm the bill of materials and warehouse stock.');
  if (!snapshot.items.some(item => item.id === bikeId && item.item_type === 'bike')) return unavailable('Choose a bike from the current catalog.');
  if (!snapshot.locations.some(location => location.id === warehouseId && location.location_type === 'warehouse')) return unavailable('Choose a warehouse to check production capacity.');
  const recipe = snapshot.bom.filter(line => line.parent_item_id === bikeId);
  if (!recipe.length) return unavailable('This bike needs a saved bill of materials before capacity can be confirmed.');
  if (new Set(recipe.map(line => line.component_item_id)).size !== recipe.length || recipe.some(line => !whole(line.quantity_per) || Number(line.quantity_per) === 0)) return unavailable('The saved bill of materials needs valid, unique component quantities.');
  const materials: ProductionMaterial[] = [];
  for (const line of recipe) {
    const name = snapshot.items.find(item => item.id === line.component_item_id)?.name ?? line.component_item_id;
    const bins = snapshot.inventory.filter(stock => stock.item_id === line.component_item_id && stock.location_id === warehouseId);
    if (bins.length !== 1 || !whole(bins[0].on_hand) || !whole(bins[0].reserved) || Number(bins[0].reserved) > Number(bins[0].on_hand)) return unavailable(`Confirm the warehouse inventory record for ${name} before releasing a build.`);
    const onHand = Number(bins[0].on_hand), reserved = Number(bins[0].reserved), available = onHand - reserved, perBike = Number(line.quantity_per);
    const purchases = snapshot.purchase_orders.filter(po => po.location_id === warehouseId && ['sent', 'partially_received'].includes(po.status));
    if (purchases.some(po => !Array.isArray(po.lines))) return unavailable('Refresh the open purchase order lines before checking this build.');
    const openLines = purchases.flatMap(po => po.lines).filter(part => part.item_id === line.component_item_id);
    if (openLines.some(part => !whole(part.quantity_ordered) || !whole(part.quantity_received) || Number(part.quantity_received) > Number(part.quantity_ordered))) return unavailable(`Refresh the open purchase quantities for ${name}.`);
    const incoming = openLines.reduce((sum, part) => sum + Number(part.quantity_ordered) - Number(part.quantity_received), 0);
    const required = requested === null ? null : requested * perBike;
    if (required !== null && !Number.isSafeInteger(required)) return unavailable('The requested build quantity is too large.');
    const missing = required === null ? null : Math.max(0, required - available);
    materials.push({ itemId: line.component_item_id, name, perBike, onHand, reserved, available, incoming, required, missing, buy: missing === null ? null : Math.max(0, missing - incoming), bikesPossible: Math.floor(available / perBike), limiting: false });
  }
  const maxBuildable = Math.min(...materials.map(material => material.bikesPossible));
  for (const material of materials) material.limiting = material.bikesPossible === maxBuildable;
  return { maxBuildable, requested, canRelease: requested !== null && requested <= maxBuildable, materials, issue: null, asOf: snapshot.as_of };
}
