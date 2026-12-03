<template>
  <div>
    <h1 class="page-title">My account</h1>

    <div v-if="loading" class="loading" role="status">Loading…</div>
    <div v-else-if="error" class="error-msg" role="alert">{{ error }}</div>
    <div v-else class="account-layout">
      <section class="account-section" aria-labelledby="profile-heading">
        <h2 id="profile-heading" class="section-title">Profile</h2>
        <form @submit.prevent="saveProfile" novalidate>
          <div class="form-group">
            <label for="profile-name" class="form-label">Name</label>
            <input id="profile-name" type="text" class="form-input" v-model="profileName" />
          </div>
          <p class="form-hint">Email: {{ user?.email }}</p>
          <div v-if="profileError" class="error-msg" role="alert">{{ profileError }}</div>
          <button type="submit" class="btn btn--primary" :disabled="saving">
            {{ saving ? 'Saving…' : 'Save changes' }}
          </button>
        </form>
      </section>

      <section class="account-section" aria-labelledby="orders-heading">
        <h2 id="orders-heading" class="section-title">Order history</h2>
        <div v-if="ordersLoading" class="loading">Loading orders…</div>
        <div v-else-if="orders.length === 0" class="empty-orders">
          <p>No orders yet. <RouterLink to="/">Start shopping</RouterLink></p>
        </div>
        <div v-else>
          <div v-for="o in orders" :key="o._id" class="order-row">
            <div class="order-row__info">
              <p class="order-row__id">
                Order <strong>#{{ o._id }}</strong>
              </p>
              <p class="order-row__date">{{ formatDate(o.createdAt) }}</p>
              <p class="order-row__status">{{ o.status }}</p>
            </div>
            <p class="order-row__total">{{ formatPrice(o.totalMinor, o.currency) }}</p>
            <RouterLink :to="`/account/orders/${o._id}`" class="btn btn--ghost">View</RouterLink>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { getMe, updateMe, getOrders } from '../api.js';
import { store } from '../store.js';

const user = ref(null);
const profileName = ref('');
const orders = ref([]);
const loading = ref(true);
const ordersLoading = ref(true);
const saving = ref(false);
const error = ref('');
const profileError = ref('');

onMounted(async () => {
  try {
    user.value = await getMe();
    profileName.value = user.value.name;
  } catch (err) {
    error.value = /** @type {Error} */ (err).message;
  } finally {
    loading.value = false;
  }

  try {
    const res = await getOrders();
    orders.value = res.items ?? [];
  } catch {
    // non-critical
  } finally {
    ordersLoading.value = false;
  }
});

async function saveProfile() {
  saving.value = true;
  profileError.value = '';
  try {
    const updated = await updateMe({ name: profileName.value });
    user.value = updated;
    if (store.user) store.user.name = updated.name;
  } catch (err) {
    profileError.value = /** @type {Error} */ (err).message;
  } finally {
    saving.value = false;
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

/** @param {string} iso @returns {string} */
function formatDate(iso) {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
</script>

<style scoped>
.account-layout {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-8);
  align-items: start;
}

@media (max-width: 48rem) {
  .account-layout {
    grid-template-columns: 1fr;
  }
}

.account-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.section-title {
  font-size: var(--font-xl);
  font-weight: 600;
}

.form-hint {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  margin-top: calc(-1 * var(--space-2));
}

.empty-orders {
  color: var(--color-text-muted);
}

.order-row {
  display: grid;
  grid-template-columns: 1fr auto auto;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--color-border);
}

.order-row__id {
  font-size: var(--font-sm);
}

.order-row__date,
.order-row__status {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  text-transform: capitalize;
}

.order-row__total {
  font-weight: 600;
}
</style>
