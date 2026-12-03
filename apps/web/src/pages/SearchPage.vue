<template>
  <div>
    <h1 class="page-title">Search</h1>

    <form class="search-bar" @submit.prevent="doSearch" role="search">
      <label for="search-input" class="sr-only">Search products</label>
      <input
        id="search-input"
        type="search"
        class="form-input search-bar__input"
        v-model="query"
        placeholder="Search products…"
        autocomplete="off"
      />
      <fieldset class="search-bar__mode">
        <legend class="sr-only">Search mode</legend>
        <label class="radio-label">
          <input type="radio" name="mode" value="text" v-model="mode" />
          Text search
        </label>
        <label class="radio-label">
          <input type="radio" name="mode" value="vector" v-model="mode" />
          Vector search
        </label>
      </fieldset>
      <button type="submit" class="btn btn--primary" :disabled="!query.trim() || loading">
        Search
      </button>
    </form>

    <p v-if="mode === 'vector'" class="search-hint">
      Vector search finds products by meaning, not just keywords.
    </p>

    <div v-if="error" class="error-msg mt-4" role="alert">{{ error }}</div>
    <div v-if="loading" class="loading" role="status">Searching…</div>

    <div v-else-if="results.length > 0">
      <p class="results-count">{{ results.length }} result{{ results.length !== 1 ? 's' : '' }}</p>
      <div class="grid">
        <ProductCard
          v-for="product in results"
          :key="product._id"
          :product="product"
          @add-to-cart="addToCart"
        />
      </div>
    </div>

    <p v-else-if="searched && !loading" class="no-results">
      No results found for "{{ lastQuery }}".
    </p>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { textSearch, vectorSearch, setCartItem } from '../api.js';
import { store, writeGuestCart, readGuestCart } from '../store.js';
import ProductCard from '../components/ProductCard.vue';

const route = useRoute();
const router = useRouter();

const query = ref(/** @type {string} */ (route.query.q ?? ''));
const mode = ref(route.query.mode === 'vector' ? 'vector' : 'text');
const results = ref([]);
const loading = ref(false);
const error = ref('');
const searched = ref(false);
const lastQuery = ref('');

async function doSearch() {
  const q = query.value.trim();
  if (!q) return;
  loading.value = true;
  error.value = '';
  searched.value = true;
  lastQuery.value = q;
  router.replace({ query: { q, mode: mode.value } });
  try {
    const res =
      mode.value === 'vector'
        ? await vectorSearch({ query: q, limit: 20 })
        : await textSearch(q, { limit: 20 });
    results.value = res.items;
  } catch (err) {
    error.value = /** @type {Error} */ (err).message;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (query.value.trim()) doSearch();
});

watch(mode, () => {
  if (searched.value) doSearch();
});

/** @param {any} product */
async function addToCart(product) {
  if (store.token) {
    try {
      await setCartItem(product._id, 1);
    } catch {
      /* non-critical */
    }
  } else {
    const items = readGuestCart();
    const existing = items.find((i) => i.productId === product._id);
    if (existing) existing.quantity += 1;
    else items.push({ productId: product._id, quantity: 1 });
    writeGuestCart(items);
  }
  const cartItem = store.cart.find((i) => i.productId === product._id);
  if (cartItem) cartItem.quantity += 1;
  else store.cart.push({ productId: product._id, quantity: 1 });
}
</script>

<style scoped>
.search-bar {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
}

.search-bar__input {
  flex: 1;
  min-width: 16rem;
}

.search-bar__mode {
  border: none;
  padding: 0;
  display: flex;
  gap: var(--space-3);
}

.radio-label {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  cursor: pointer;
  font-size: var(--font-sm);
}

.search-hint {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  margin-bottom: var(--space-4);
}

.results-count {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  margin-bottom: var(--space-4);
}

.no-results {
  color: var(--color-text-muted);
  margin-top: var(--space-8);
  text-align: center;
}

.mt-4 {
  margin-top: var(--space-4);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
