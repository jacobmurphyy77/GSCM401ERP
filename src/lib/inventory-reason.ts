export type InventoryMovementReason = {
  reason_code?: unknown; reference_type?: unknown; reference_id?: unknown; quantity_delta?: unknown;
};
export type InventoryReasonReferences = {
  orders?: { id?: unknown; order_number?: unknown }[];
  purchaseOrders?: { id?: unknown; po_number?: unknown }[];
  returns?: { id?: unknown; order_id?: unknown }[];
};

const id = (value: unknown) => String(value ?? "");
const displayNumber = (value: unknown) => value === null || value === undefined || value === "" ? "UNKNOWN" : String(value);

export function inventoryReasonCode(movement: InventoryMovementReason, references: InventoryReasonReferences = {}) {
  const reason = id(movement.reason_code), type = id(movement.reference_type), referenceId = id(movement.reference_id);
  if (type === "purchase_order" || reason === "PURCHASE_RECEIPT") {
    const purchase = references.purchaseOrders?.find(order => id(order.id) === referenceId);
    return `PO #${displayNumber(purchase?.po_number)}`;
  }
  if (type === "sales_order" || reason === "POS_SALE" || reason === "CUSTOMER_ORDER_FULFILLMENT") {
    const order = references.orders?.find(entry => id(entry.id) === referenceId);
    return `O #${displayNumber(order?.order_number)}`;
  }
  if (type === "return" || reason === "CUSTOMER_RETURN") {
    const returned = references.returns?.find(entry => id(entry.id) === referenceId);
    const order = references.orders?.find(entry => id(entry.id) === id(returned?.order_id));
    return `O #${displayNumber(order?.order_number)} RETURN`;
  }
  if (type === "production_order" || reason === "PRODUCTION_ISSUE" || reason === "PRODUCTION_COMPLETE") {
    return Number(movement.quantity_delta) < 0 ? "PRODUCTION ORDER" : "PRODUCTION COMPLETION";
  }
  if (type === "transfer" || reason === "LOCATION_TRANSFER") return "TRANSFER";
  const fixed: Record<string,string> = {
    MANUAL_ADJUSTMENT: "MANUAL", CYCLE_COUNT: "CYCLE COUNT", DAMAGE: "DAMAGE", SHRINK: "SHRINK",
    CORRECTION: "CORRECTION", VARIANT_RECLASSIFICATION: "CATALOG RECLASSIFICATION",
  };
  return fixed[reason] ?? (reason.replaceAll("_", " ") || "UNSPECIFIED");
}
