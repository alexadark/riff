// Sum of the item prices.
export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}
