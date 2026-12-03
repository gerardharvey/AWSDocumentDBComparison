<template>
  <div v-if="loading" class="loading" role="status">Loading product…</div>
  <div v-else-if="error" class="error-msg" role="alert">{{ error }}</div>
  <div v-else-if="product" class="product-detail">
    <div class="product-detail__media">
      <img
        v-if="product.imageUrl && !imgError"
        :src="product.imageUrl"
        :alt="product.name"
        class="product-detail__image"
        loading="lazy"
        @error="imgError = true"
      />
      <div v-else class="product-detail__placeholder" aria-label="No image available">No image</div>
    </div>

    <div class="product-detail__info">
      <p class="product-detail__brand" v-if="product.brand">{{ product.brand }}</p>
      <h1 class="product-detail__name">{{ product.name }}</h1>
      <p class="product-detail__price">{{ formatPrice(product.priceMinor, product.currency) }}</p>

      <p class="product-detail__stock" :class="{ out: product.stock === 0 }">
        {{ product.stock > 0 ? `${product.stock} in stock` : 'Out of stock' }}
      </p>
      <p class="product-detail__rating" v-if="product.rating">Rating: {{ product.rating }}/5</p>

      <p class="product-detail__category">
        Category:
        <RouterLink :to="`/c/${product.categorySlug}`">{{ product.category }}</RouterLink>
        <span v-if="product.subCategory"> › {{ product.subCategory }}</span>
      </p>

      <div class="add-to-cart">
        <label for="qty-input" class="form-label">Quantity</label>
        <div class="add-to-cart__row">
          <input
            id="qty-input"
            type="number"
            min="1"
            :max="product.stock"
            class="form-input add-to-cart__qty"
            v-model.number="qty"
            :disabled="product.stock === 0"
          />
          <button
            class="btn btn--primary"
            :disabled="product.stock === 0 || adding"
            @click="addToCart"
          >
            {{ adding ? 'Adding…' : 'Add to cart' }}
          </button>
        </div>
        <p v-if="addedMsg" class="add-to-cart__msg" role="status" aria-live="polite">
          {{ addedMsg }}
        </p>
      </div>

      <div class="product-detail__description">
        <h2>Description</h2>
        <p>{{ product.description }}</p>
      </div>

      <div v-if="attrEntries.length > 0" class="product-detail__attrs">
        <h2>Specifications</h2>
        <table class="attrs-table" aria-label="Product specifications">
          <tbody>
            <tr v-for="[key, val] in attrEntries" :key="key">
              <th scope="row">{{ key }}</th>
              <td>{{ val }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { getProduct, setCartItem } from '../api.js';
import { store, writeGuestCart, readGuestCart } from '../store.js';

const route = useRoute();
const product = ref(null);
const loading = ref(true);
const error = ref('');
const imgError = ref(false);
const qty = ref(1);
const adding = ref(false);
const addedMsg = ref('');

const attrEntries = computed(() => {
  if (!product.value?.attributes) return [];
  return Object.entries(product.value.attributes).filter(([, v]) => v !== undefined && v !== '');
});

async function load() {
  loading.value = true;
  error.value = '';
  imgError.value = false;
  try {
    product.value = await getProduct(/** @type {string} */ (route.params.id));
    qty.value = 1;
  } catch (err) {
    error.value = /** @type {Error} */ (err).message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch(() => route.params.id, load);

async function addToCart() {
  if (!product.value) return;
  adding.value = true;
  addedMsg.value = '';
  try {
    if (store.token) {
      await setCartItem(product.value._id, qty.value);
    } else {
      const items = readGuestCart();
      const existing = items.find((i) => i.productId === product.value._id);
      if (existing) existing.quantity += qty.value;
      else items.push({ productId: product.value._id, quantity: qty.value });
      writeGuestCart(items);
    }
    const cartItem = store.cart.find((i) => i.productId === product.value._id);
    if (cartItem) cartItem.quantity += qty.value;
    else store.cart.push({ productId: product.value._id, quantity: qty.value });
    addedMsg.value = `Added ${qty.value} to cart.`;
  } catch (err) {
    addedMsg.value = `Error: ${/** @type {Error} */ (err).message}`;
  } finally {
    adding.value = false;
  }
}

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
.product-detail {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-8);
  align-items: start;
}

@media (max-width: 48rem) {
  .product-detail {
    grid-template-columns: 1fr;
  }
}

.product-detail__image {
  width: 100%;
  border-radius: var(--radius-lg);
  display: block;
}

.product-detail__placeholder {
  aspect-ratio: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-surface);
  border-radius: var(--radius-lg);
  color: var(--color-text-muted);
}

.product-detail__brand {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.product-detail__name {
  font-size: var(--font-2xl);
  font-weight: 700;
  margin: var(--space-2) 0;
}

.product-detail__price {
  font-size: var(--font-2xl);
  font-weight: 700;
  color: var(--color-text);
  margin: var(--space-2) 0;
}

.product-detail__stock {
  color: var(--color-success);
  font-size: var(--font-sm);
  margin-bottom: var(--space-2);
}

.product-detail__stock.out {
  color: var(--color-danger);
}

.product-detail__rating {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  margin-bottom: var(--space-2);
}

.product-detail__category {
  font-size: var(--font-sm);
  margin-bottom: var(--space-4);
}

.add-to-cart {
  margin: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.add-to-cart__row {
  display: flex;
  gap: var(--space-3);
  align-items: center;
}

.add-to-cart__qty {
  width: 5rem;
}

.add-to-cart__msg {
  font-size: var(--font-sm);
  color: var(--color-success);
}

.product-detail__description {
  margin-top: var(--space-6);
}

.product-detail__description h2 {
  font-size: var(--font-lg);
  font-weight: 600;
  margin-bottom: var(--space-2);
}

.product-detail__attrs {
  margin-top: var(--space-6);
}

.product-detail__attrs h2 {
  font-size: var(--font-lg);
  font-weight: 600;
  margin-bottom: var(--space-2);
}

.attrs-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-sm);
}

.attrs-table th,
.attrs-table td {
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--color-border);
  text-align: left;
}

.attrs-table th {
  color: var(--color-text-muted);
  width: 40%;
  font-weight: 500;
}
</style>
