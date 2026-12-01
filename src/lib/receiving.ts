export function receiptQuantity(value: string, remaining: number) {
  if (!value.trim()) return { quantity: 0, error: "" };
  const quantity = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(quantity)) return { quantity: 0, error: "Enter a whole number of units, zero or more." };
  if (quantity > remaining) return { quantity, error: `Only ${remaining} units are still outstanding.` };
  return { quantity, error: "" };
}
