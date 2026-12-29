'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { orderTotal } = require('../cart.js');

test('empty order is zero', () => {
  assert.equal(orderTotal([]), 0);
  assert.equal(orderTotal([], { discount: 10, taxRate: 10 }), 0);
});

test('single line item', () => {
  assert.equal(orderTotal([{ price: 1000, qty: 2 }]), 2000);
});

test('multiple line items and zero quantity', () => {
  assert.equal(
    orderTotal([
      { price: 250, qty: 4 },
      { price: 199, qty: 1 },
      { price: 5000, qty: 0 },
    ]),
    1199,
  );
});

test('percentage discount', () => {
  assert.equal(orderTotal([{ price: 1000, qty: 1 }], { discount: 10 }), 900);
  assert.equal(orderTotal([{ price: 999, qty: 1 }], { discount: 15 }), 849);
});

test('tax on subtotal', () => {
  assert.equal(orderTotal([{ price: 1000, qty: 1 }], { taxRate: 10 }), 1100);
});

test('discount is applied before tax', () => {
  assert.equal(
    orderTotal([{ price: 1000, qty: 1 }], { discount: 10, taxRate: 10 }),
    990,
  );
});

test('rounds half up to whole cents', () => {
  assert.equal(orderTotal([{ price: 5, qty: 1 }], { discount: 10 }), 4);
  assert.equal(orderTotal([{ price: 15, qty: 1 }], { taxRate: 10 }), 17);
  assert.equal(orderTotal([{ price: 995, qty: 1 }], { taxRate: 10 }), 1095);
});

test('rejects invalid items', () => {
  assert.throws(() => orderTotal([{ price: -1, qty: 1 }]), RangeError);
  assert.throws(() => orderTotal([{ price: 100, qty: -1 }]), RangeError);
  assert.throws(() => orderTotal([{ price: 1.5, qty: 1 }]), RangeError);
  assert.throws(() => orderTotal([{ price: 100, qty: 1.5 }]), RangeError);
  assert.throws(() => orderTotal([{ price: '100', qty: 1 }]), RangeError);
  assert.throws(() => orderTotal([{ qty: 1 }]), RangeError);
});

test('rejects invalid options', () => {
  assert.throws(() => orderTotal([], { discount: 101 }), RangeError);
  assert.throws(() => orderTotal([], { discount: -1 }), RangeError);
  assert.throws(() => orderTotal([], { taxRate: 101 }), RangeError);
  assert.throws(() => orderTotal([], { taxRate: -1 }), RangeError);
  assert.throws(() => orderTotal([], { discount: 1.5 }), RangeError);
});
