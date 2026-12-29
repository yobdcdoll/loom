'use strict';

/**
 * Calculate an order total in integer cents.
 *
 * See README.md for the full specification.
 */
function orderTotal(items, options = {}) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

module.exports = { orderTotal };
