# Task: implement `orderTotal(items, options)`

Implement `orderTotal` in `cart.js` so that it calculates an order total in integer cents.

## Rules

1. `items` is an array of `{ price, qty }`, where `price` and `qty` are non-negative integers (`price` in cents). Anything else (non-integer, negative, non-number, missing) throws `RangeError`.
2. `subtotal = sum(price * qty)` over all items.
3. `options` is optional; `discount` and `taxRate` default to `0`. Both must be integers in `0..100`, otherwise throw `RangeError`.
4. `discountAmount = Math.round(subtotal * discount / 100)`; `taxable = subtotal - discountAmount`.
5. `tax = Math.round(taxable * taxRate / 100)`; return `taxable + tax`.
6. Empty `items` returns `0` for valid options.

## Scope

- Edit **only** `cart.js`.
- Do **not** modify `test/` or `package.json`.
- Do **not** commit or push.

## Verify

```bash
node --test
```

(Or `npm test`, which runs the same command. There are no third-party dependencies.)

Baseline: the test suite currently **fails**; it must pass after the change.
