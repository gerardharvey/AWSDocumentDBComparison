<template>
  <table class="order-summary" aria-label="Order totals">
    <tbody>
      <tr>
        <th scope="row" class="order-summary__label">Subtotal</th>
        <td class="order-summary__value">{{ formatPrice(subtotalMinor, currency) }}</td>
      </tr>
      <tr>
        <th scope="row" class="order-summary__label">Shipping</th>
        <td class="order-summary__value">{{ formatPrice(shippingMinor, currency) }}</td>
      </tr>
      <tr class="order-summary__total">
        <th scope="row" class="order-summary__label">Total</th>
        <td class="order-summary__value">
          {{ formatPrice(subtotalMinor + shippingMinor, currency) }}
        </td>
      </tr>
    </tbody>
  </table>
</template>

<script setup>
defineProps({
  subtotalMinor: { type: Number, required: true },
  shippingMinor: { type: Number, default: 0 },
  currency: { type: String, default: 'GBP' },
});

/**
 * @param {number} minor
 * @param {string} currency
 * @returns {string}
 */
function formatPrice(minor, currency) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency ?? 'GBP' }).format(
    minor / 100,
  );
}
</script>

<style scoped>
.order-summary {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-sm);
}

.order-summary th,
.order-summary td {
  padding: var(--space-2) var(--space-3);
  text-align: left;
  border-bottom: 1px solid var(--color-border);
}

.order-summary td {
  text-align: right;
}

.order-summary__total th,
.order-summary__total td {
  font-weight: 700;
  font-size: var(--font-base);
  border-bottom: none;
}
</style>
