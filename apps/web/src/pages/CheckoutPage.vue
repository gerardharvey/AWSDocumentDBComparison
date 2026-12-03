<template>
  <div>
    <h1 class="page-title">Checkout</h1>

    <div v-if="order" class="order-confirmed">
      <h2>Order confirmed!</h2>
      <p>
        Order ID: <strong>{{ order._id }}</strong>
      </p>
      <p>
        Total: <strong>{{ formatPrice(order.totalMinor, order.currency) }}</strong>
      </p>
      <RouterLink to="/account" class="btn btn--primary">View orders</RouterLink>
      <RouterLink to="/" class="btn btn--ghost">Continue shopping</RouterLink>
    </div>

    <div v-else class="checkout-layout">
      <form
        class="checkout-form"
        @submit.prevent="placeOrder"
        novalidate
        aria-label="Checkout form"
      >
        <section class="checkout-section">
          <h2 class="checkout-section__title">Shipping address</h2>
          <div class="form-group">
            <label for="addr-name" class="form-label">Full name</label>
            <input id="addr-name" type="text" class="form-input" v-model="address.name" required />
          </div>
          <div class="form-group">
            <label for="addr-line1" class="form-label">Address line 1</label>
            <input
              id="addr-line1"
              type="text"
              class="form-input"
              v-model="address.line1"
              required
            />
          </div>
          <div class="form-group">
            <label for="addr-line2" class="form-label">Address line 2 (optional)</label>
            <input id="addr-line2" type="text" class="form-input" v-model="address.line2" />
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="addr-city" class="form-label">City</label>
              <input
                id="addr-city"
                type="text"
                class="form-input"
                v-model="address.city"
                required
              />
            </div>
            <div class="form-group">
              <label for="addr-postcode" class="form-label">Postcode</label>
              <input
                id="addr-postcode"
                type="text"
                class="form-input"
                v-model="address.postcode"
                required
              />
            </div>
          </div>
          <div class="form-group">
            <label for="addr-country" class="form-label">Country</label>
            <input
              id="addr-country"
              type="text"
              class="form-input"
              v-model="address.country"
              value="GB"
            />
          </div>
        </section>

        <section class="checkout-section">
          <h2 class="checkout-section__title">Payment</h2>
          <p class="checkout-hint">
            Mock payment — card <code>4000000000000002</code> will be declined.
          </p>
          <div class="form-group">
            <label for="card-number" class="form-label">Card number</label>
            <input
              id="card-number"
              type="text"
              class="form-input"
              v-model="cardNumber"
              placeholder="4242424242424242"
              inputmode="numeric"
              autocomplete="cc-number"
            />
          </div>
        </section>

        <div v-if="error" class="error-msg" role="alert">{{ error }}</div>

        <button type="submit" class="btn btn--primary submit-btn" :disabled="submitting">
          {{ submitting ? 'Placing order…' : 'Place order' }}
        </button>
      </form>

      <aside class="checkout-summary">
        <h2 class="checkout-section__title">Summary</h2>
        <OrderSummary :subtotalMinor="subtotalMinor" :shippingMinor="499" currency="GBP" />
      </aside>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { getCart, checkout } from '../api.js';
import { store, clearGuestCart } from '../store.js';
import OrderSummary from '../components/OrderSummary.vue';

const cartItems = ref([]);
const order = ref(null);
const submitting = ref(false);
const error = ref('');

const address = ref({ name: '', line1: '', line2: '', city: '', postcode: '', country: 'GB' });
const cardNumber = ref('4242424242424242');

const subtotalMinor = computed(() =>
  cartItems.value.reduce((sum, i) => sum + (i.product?.priceMinor ?? 0) * i.quantity, 0),
);

onMounted(async () => {
  if (!store.token) return;
  try {
    const cart = await getCart();
    cartItems.value = cart.items ?? [];
  } catch {
    // non-critical; we'll get a proper error on submit
  }
});

async function placeOrder() {
  submitting.value = true;
  error.value = '';
  try {
    const result = await checkout({
      shippingAddress: { ...address.value },
      payment: { method: 'mock', cardNumber: cardNumber.value },
    });
    order.value = result;
    store.cart = [];
    clearGuestCart();
  } catch (err) {
    const e = /** @type {any} */ (err);
    if (e.status === 402) error.value = 'Card declined. Use a different card.';
    else if (e.status === 409) error.value = 'Some items are out of stock.';
    else error.value = e.message;
  } finally {
    submitting.value = false;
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
.checkout-layout {
  display: grid;
  grid-template-columns: 1fr 20rem;
  gap: var(--space-8);
  align-items: start;
}

@media (max-width: 48rem) {
  .checkout-layout {
    grid-template-columns: 1fr;
  }
}

.checkout-section {
  margin-bottom: var(--space-6);
}

.checkout-section__title {
  font-size: var(--font-lg);
  font-weight: 600;
  margin-bottom: var(--space-4);
}

.checkout-hint {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  margin-bottom: var(--space-3);
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}

.submit-btn {
  width: 100%;
  justify-content: center;
  margin-top: var(--space-4);
}

.checkout-summary {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: var(--space-4);
}

.order-confirmed {
  text-align: center;
  padding: var(--space-12) 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
}

.order-confirmed h2 {
  font-size: var(--font-2xl);
  color: var(--color-success);
}
</style>
