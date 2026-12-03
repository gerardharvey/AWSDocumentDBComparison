<template>
  <div>
    <h1 class="page-title">Cart</h1>

    <div v-if="loading" class="loading" role="status">Loading cart…</div>
    <div v-else-if="error" class="error-msg" role="alert">{{ error }}</div>
    <div v-else-if="items.length === 0" class="empty-cart">
      <p>Your cart is empty.</p>
      <RouterLink to="/" class="btn btn--primary">Continue shopping</RouterLink>
    </div>
    <div v-else class="cart-layout">
      <section aria-label="Cart items">
        <CartItem
          v-for="item in items"
          :key="item.productId"
          :item="item"
          @update="updateQty"
          @remove="removeItem"
        />
      </section>

      <aside class="cart-sidebar">
        <OrderSummary :subtotalMinor="subtotalMinor" :currency="currency" />
        <RouterLink v-if="store.token" to="/checkout" class="btn btn--primary checkout-btn"
          >Proceed to checkout</RouterLink
        >
        <div v-else>
          <RouterLink to="/login?redirect=/checkout" class="btn btn--primary checkout-btn">
            Log in to checkout
          </RouterLink>
          <RouterLink to="/register" class="btn btn--ghost checkout-btn">Register</RouterLink>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { getCart, setCartItem, removeCartItem } from '../api.js';
import { store, readGuestCart, writeGuestCart, clearGuestCart } from '../store.js';
import CartItem from '../components/CartItem.vue';
import OrderSummary from '../components/OrderSummary.vue';

const items = ref([]);
const loading = ref(true);
const error = ref('');
const currency = ref('GBP');

const subtotalMinor = computed(() =>
  items.value.reduce((sum, i) => sum + (i.product?.priceMinor ?? 0) * i.quantity, 0),
);

onMounted(async () => {
  if (store.token) {
    try {
      const cart = await getCart();
      items.value = cart.items ?? [];
      currency.value = cart.currency ?? 'GBP';
      store.cart = items.value.map((i) => ({ productId: i.productId, quantity: i.quantity }));
    } catch (err) {
      error.value = /** @type {Error} */ (err).message;
    }
  } else {
    items.value = readGuestCart();
    store.cart = [...items.value];
  }
  loading.value = false;
});

/**
 * @param {string} productId
 * @param {number} quantity
 */
async function updateQty(productId, quantity) {
  if (quantity <= 0) {
    return removeItem(productId);
  }
  if (store.token) {
    try {
      await setCartItem(productId, quantity);
    } catch {
      /* non-critical */
    }
  } else {
    const guest = readGuestCart();
    const idx = guest.findIndex((i) => i.productId === productId);
    if (idx >= 0) guest[idx].quantity = quantity;
    writeGuestCart(guest);
  }
  const item = items.value.find((i) => i.productId === productId);
  if (item) item.quantity = quantity;
  const storeItem = store.cart.find((i) => i.productId === productId);
  if (storeItem) storeItem.quantity = quantity;
}

/** @param {string} productId */
async function removeItem(productId) {
  if (store.token) {
    try {
      await removeCartItem(productId);
    } catch {
      /* non-critical */
    }
  } else {
    const guest = readGuestCart().filter((i) => i.productId !== productId);
    writeGuestCart(guest);
  }
  items.value = items.value.filter((i) => i.productId !== productId);
  store.cart = store.cart.filter((i) => i.productId !== productId);
}
</script>

<style scoped>
.cart-layout {
  display: grid;
  grid-template-columns: 1fr 20rem;
  gap: var(--space-8);
  align-items: start;
}

@media (max-width: 48rem) {
  .cart-layout {
    grid-template-columns: 1fr;
  }
}

.cart-sidebar {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.checkout-btn {
  width: 100%;
  justify-content: center;
}

.empty-cart {
  text-align: center;
  padding: var(--space-12) 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  color: var(--color-text-muted);
}
</style>
