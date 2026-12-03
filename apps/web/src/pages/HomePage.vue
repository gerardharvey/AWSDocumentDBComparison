<template>
  <div>
    <section class="hero">
      <h1 class="hero__title">Welcome to eCommerce PoC</h1>
      <p class="hero__subtitle">Browse thousands of products across all categories.</p>
      <RouterLink to="/search" class="btn btn--primary">Search products</RouterLink>
    </section>

    <section aria-labelledby="categories-heading">
      <h2 id="categories-heading" class="section-title">Shop by category</h2>
      <div v-if="loading" class="loading" role="status" aria-live="polite">Loading categories…</div>
      <div v-else-if="error" class="error-msg" role="alert">{{ error }}</div>
      <ul v-else class="category-grid" role="list">
        <li v-for="cat in categories" :key="cat._id">
          <RouterLink :to="`/c/${cat._id}`" class="category-card card">
            <span class="category-card__name">{{ cat.name }}</span>
            <span class="category-card__count"
              >{{ cat.productCount.toLocaleString() }} products</span
            >
          </RouterLink>
        </li>
      </ul>
    </section>

    <section aria-labelledby="featured-heading" v-if="featured.length > 0" class="mt-8">
      <h2 id="featured-heading" class="section-title">Featured products</h2>
      <div class="grid">
        <ProductCard
          v-for="product in featured"
          :key="product._id"
          :product="product"
          @add-to-cart="addToCart"
        />
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { getCategories, getProducts, setCartItem } from '../api.js';
import { store, writeGuestCart, readGuestCart } from '../store.js';
import ProductCard from '../components/ProductCard.vue';

const categories = ref([]);
const featured = ref([]);
const loading = ref(true);
const error = ref('');

onMounted(async () => {
  try {
    const [catRes, prodRes] = await Promise.all([
      getCategories(),
      getProducts({ pageSize: 8, sort: 'newest' }),
    ]);
    categories.value = catRes.items;
    featured.value = prodRes.items;
  } catch (err) {
    error.value = /** @type {Error} */ (err).message;
  } finally {
    loading.value = false;
  }
});

/** @param {any} product */
async function addToCart(product) {
  if (store.token) {
    try {
      await setCartItem(product._id, 1);
    } catch {
      // non-critical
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
.hero {
  text-align: center;
  padding: var(--space-12) var(--space-4);
  margin-bottom: var(--space-8);
}

.hero__title {
  font-size: var(--font-3xl);
  font-weight: 700;
  margin-bottom: var(--space-4);
}

.hero__subtitle {
  font-size: var(--font-lg);
  color: var(--color-text-muted);
  margin-bottom: var(--space-6);
}

.section-title {
  font-size: var(--font-xl);
  font-weight: 600;
  margin-bottom: var(--space-4);
}

.category-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
  gap: var(--space-3);
  list-style: none;
  margin-bottom: var(--space-8);
}

.category-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  padding: var(--space-4);
  text-align: center;
  color: var(--color-text);
  text-decoration: none;
  transition: box-shadow 0.15s;
}

.category-card:hover {
  text-decoration: none;
  box-shadow: var(--shadow-md);
}

.category-card__name {
  font-weight: 600;
}

.category-card__count {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}

.mt-8 {
  margin-top: var(--space-8);
}
</style>
