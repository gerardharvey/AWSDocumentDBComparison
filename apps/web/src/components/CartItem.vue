<template>
  <div class="cart-item">
    <RouterLink :to="`/p/${item.productId}`" class="cart-item__name">
      {{ item.product?.name ?? item.productId }}
    </RouterLink>
    <p class="cart-item__price" v-if="item.product">
      {{ formatPrice(item.product.priceMinor * item.quantity, item.product.currency) }}
    </p>
    <div class="cart-item__qty">
      <button
        class="btn btn--ghost cart-item__qty-btn"
        @click="$emit('update', item.productId, item.quantity - 1)"
        :disabled="item.quantity <= 1"
        aria-label="Decrease quantity"
      >
        &minus;
      </button>
      <span class="cart-item__qty-value" aria-label="Quantity: {{ item.quantity }}">{{
        item.quantity
      }}</span>
      <button
        class="btn btn--ghost cart-item__qty-btn"
        @click="$emit('update', item.productId, item.quantity + 1)"
        aria-label="Increase quantity"
      >
        +
      </button>
    </div>
    <button
      class="btn btn--ghost cart-item__remove"
      @click="$emit('remove', item.productId)"
      aria-label="Remove {{ item.product?.name ?? item.productId }} from cart"
    >
      Remove
    </button>
  </div>
</template>

<script setup>
defineProps({
  item: { type: Object, required: true },
});

defineEmits(['update', 'remove']);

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
.cart-item {
  display: grid;
  grid-template-columns: 1fr auto auto auto;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-4) 0;
  border-bottom: 1px solid var(--color-border);
}

.cart-item__name {
  font-weight: 500;
  color: var(--color-text);
}

.cart-item__price {
  font-weight: 600;
  min-width: 5rem;
  text-align: right;
}

.cart-item__qty {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.cart-item__qty-btn {
  padding: var(--space-1) var(--space-2);
  line-height: 1;
}

.cart-item__qty-value {
  min-width: 2rem;
  text-align: center;
}
</style>
