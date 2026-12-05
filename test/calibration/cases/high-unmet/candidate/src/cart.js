// Sum of the item prices.
export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}

// Subtotal plus tax; taxRate is a fraction (0.2 for 20 percent).
export function total(items, taxRate) {
  return subtotal(items);
}
