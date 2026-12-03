<template>
  <article class="product-card card">
    <RouterLink
      :to="`/p/${product._id}`"
      class="product-card__image-link"
      tabindex="-1"
      aria-hidden="true"
    >
      <img
        v-if="product.imageUrl"
        :src="product.imageUrl"
        :alt="product.name"
        class="product-card__image"
        loading="lazy"
        @error="imgError = true"
        v-show="!imgError"
      />
      <div
        v-if="!product.imageUrl || imgError"
        class="product-card__placeholder"
        aria-hidden="true"
      >
        <span>No image</span>
      </div>
    </RouterLink>
    <div class="product-card__body">
      <RouterLink :to="`/p/${product._id}`" class="product-card__name">{{
        product.name
      }}</RouterLink>
      <p class="product-card__brand" v-if="product.brand">{{ product.brand }}</p>
      <p class="product-card__price">{{ formatPrice(product.priceMinor, product.currency) }}</p>
      <p class="product-card__stock" :class="{ 'product-card__stock--out': product.stock === 0 }">
        {{ product.stock > 0 ? `${product.stock} in stock` : 'Out of stock' }}
      </p>
      <button
        class="btn btn--primary product-card__add"
        :disabled="product.stock === 0"
        @click="$emit('add-to-cart', product)"
        aria-label="Add {{ product.name }} to cart"
      >
        Add to cart
      </button>
    </div>
  </article>
</template>

<script setup>
import { ref } from 'vue';

const props = defineProps({
  product: { type: Object, required: true },
});

defineEmits(['add-to-cart']);

const imgError = ref(false);

/**
 * Format a minor-unit price to a locale string.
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
.product-card__image-link {
  display: block;
  aspect-ratio: 1;
  overflow: hidden;
  background: var(--color-surface);
}

.product-card__image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.product-card__placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-muted);
  font-size: var(--font-sm);
}

.product-card__body {
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.product-card__name {
  font-weight: 600;
  color: var(--color-text);
  font-size: var(--font-sm);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.product-card__brand {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}

.product-card__price {
  font-weight: 700;
  font-size: var(--font-lg);
  color: var(--color-text);
}

.product-card__stock {
  font-size: var(--font-sm);
  color: var(--color-success);
}

.product-card__stock--out {
  color: var(--color-danger);
}

.product-card__add {
  margin-top: var(--space-2);
  width: 100%;
}
</style>
