<template>
  <div>
    <h1 class="page-title">{{ categoryName }}</h1>
    <div class="category-layout">
      <aside class="filters" aria-label="Filters">
        <h2 class="filters__title">Filter</h2>

        <div class="form-group" v-if="brands.length > 0">
          <label for="brand-filter" class="form-label">Brand</label>
          <select
            id="brand-filter"
            class="form-select"
            v-model="filters.brand"
            @change="applyFilters"
          >
            <option value="">All brands</option>
            <option v-for="b in brands" :key="b" :value="b">{{ b }}</option>
          </select>
        </div>

        <PriceFilter
          :minPrice="filters.minPrice"
          :maxPrice="filters.maxPrice"
          @update:minPrice="
            (v) => {
              filters.minPrice = v;
              applyFilters();
            }
          "
          @update:maxPrice="
            (v) => {
              filters.maxPrice = v;
              applyFilters();
            }
          "
        />

        <div class="form-group">
          <label class="form-label checkbox-label">
            <input type="checkbox" v-model="filters.inStock" @change="applyFilters" />
            In stock only
          </label>
        </div>

        <button class="btn btn--ghost" @click="clearFilters">Clear filters</button>
      </aside>

      <div class="results">
        <div class="results__toolbar">
          <p class="results__count" aria-live="polite">
            <span v-if="loading">Loading…</span>
            <span v-else-if="products.length === 0">No products found</span>
          </p>
          <div class="form-group results__sort">
            <label for="sort-select" class="form-label">Sort</label>
            <select
              id="sort-select"
              class="form-select"
              v-model="filters.sort"
              @change="applyFilters"
            >
              <option value="priceAsc">Price: low to high</option>
              <option value="priceDesc">Price: high to low</option>
              <option value="nameAsc">Name A–Z</option>
              <option value="newest">Newest</option>
            </select>
          </div>
        </div>

        <div v-if="error" class="error-msg" role="alert">{{ error }}</div>
        <div v-if="loading" class="loading" role="status">Loading products…</div>
        <div v-else class="grid">
          <ProductCard
            v-for="product in products"
            :key="product._id"
            :product="product"
            @add-to-cart="addToCart"
          />
        </div>

        <Pagination :page="page" :hasMore="hasMore" @change="goToPage" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { getProducts, getCategories, setCartItem } from '../api.js';
import { store, writeGuestCart, readGuestCart } from '../store.js';
import ProductCard from '../components/ProductCard.vue';
import Pagination from '../components/Pagination.vue';
import PriceFilter from '../components/PriceFilter.vue';

const route = useRoute();
const router = useRouter();

const products = ref([]);
const brands = ref([]);
const loading = ref(false);
const error = ref('');
const page = ref(1);
const hasMore = ref(false);

const filters = ref({
  brand: route.query.brand ?? '',
  minPrice: route.query.minPrice ? Number(route.query.minPrice) : undefined,
  maxPrice: route.query.maxPrice ? Number(route.query.maxPrice) : undefined,
  inStock: route.query.inStock === 'true',
  sort: route.query.sort ?? 'nameAsc',
});

const categoryName = computed(() => {
  const slug = /** @type {string} */ (route.params.slug);
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const res = await getProducts({
      category: route.params.slug,
      brand: filters.value.brand || undefined,
      minPrice: filters.value.minPrice !== undefined ? filters.value.minPrice * 100 : undefined,
      maxPrice: filters.value.maxPrice !== undefined ? filters.value.maxPrice * 100 : undefined,
      inStock: filters.value.inStock || undefined,
      sort: filters.value.sort,
      page: page.value,
      pageSize: 20,
    });
    products.value = res.items;
    hasMore.value = res.hasMore;
  } catch (err) {
    error.value = /** @type {Error} */ (err).message;
  } finally {
    loading.value = false;
  }
}

function applyFilters() {
  page.value = 1;
  router.replace({
    query: {
      brand: filters.value.brand || undefined,
      minPrice: filters.value.minPrice,
      maxPrice: filters.value.maxPrice,
      inStock: filters.value.inStock || undefined,
      sort: filters.value.sort !== 'nameAsc' ? filters.value.sort : undefined,
    },
  });
  load();
}

function clearFilters() {
  filters.value = {
    brand: '',
    minPrice: undefined,
    maxPrice: undefined,
    inStock: false,
    sort: 'nameAsc',
  };
  applyFilters();
}

/** @param {number} p */
function goToPage(p) {
  page.value = p;
  load();
  window.scrollTo({ top: 0 });
}

onMounted(async () => {
  load();
  // Collect brands from a broader product set for the sidebar
  try {
    const res = await getProducts({ category: route.params.slug, pageSize: 100 });
    const seen = new Set(res.items.map((p) => p.brand).filter(Boolean));
    brands.value = [...seen].sort();
  } catch {
    // brand filter is non-critical
  }
});

watch(
  () => route.params.slug,
  () => {
    page.value = 1;
    filters.value = {
      brand: '',
      minPrice: undefined,
      maxPrice: undefined,
      inStock: false,
      sort: 'nameAsc',
    };
    load();
  },
);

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
.category-layout {
  display: grid;
  grid-template-columns: 14rem 1fr;
  gap: var(--space-8);
  align-items: start;
}

@media (max-width: 48rem) {
  .category-layout {
    grid-template-columns: 1fr;
  }
}

.filters__title {
  font-size: var(--font-base);
  font-weight: 600;
  margin-bottom: var(--space-4);
}

.results__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-4);
  gap: var(--space-4);
}

.results__count {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}

.results__sort {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: 0;
}

.checkbox-label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
}
</style>
