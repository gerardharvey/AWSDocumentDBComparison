<template>
  <div class="app">
    <header class="site-header">
      <div class="site-header__inner">
        <RouterLink class="site-header__logo" to="/">eCommerce PoC</RouterLink>
        <nav class="site-header__nav" aria-label="Main navigation">
          <RouterLink to="/c/electronics">Electronics</RouterLink>
          <RouterLink to="/search">Search</RouterLink>
        </nav>
        <div class="site-header__actions">
          <RouterLink to="/cart" aria-label="Cart">
            Cart<span
              v-if="cartCount > 0"
              class="cart-badge"
              aria-label=", {{ cartCount }} items"
              >{{ cartCount }}</span
            >
          </RouterLink>
          <template v-if="store.user">
            <RouterLink to="/account">{{ store.user.name }}</RouterLink>
            <button class="btn btn--ghost" @click="handleLogout">Log out</button>
          </template>
          <template v-else>
            <RouterLink to="/login">Log in</RouterLink>
            <RouterLink to="/register" class="btn btn--primary">Register</RouterLink>
          </template>
        </div>
      </div>
    </header>

    <main class="site-main">
      <RouterView />
    </main>

    <footer class="site-footer">
      <div class="site-footer__inner">
        <span>eCommerce PoC</span>
        <span v-if="store.dataLayer" class="data-layer-badge">
          Data layer: <strong>{{ store.dataLayer }}</strong>
        </span>
      </div>
    </footer>
  </div>
</template>

<script setup>
import { computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { store, clearSession } from './store.js';
import { getHealth } from './api.js';

const router = useRouter();

const cartCount = computed(() => store.cart.reduce((n, i) => n + i.quantity, 0));

onMounted(async () => {
  try {
    const health = await getHealth();
    store.dataLayer = health.dataLayer;
  } catch {
    // health check is best-effort
  }
});

function handleLogout() {
  clearSession();
  router.push('/');
}
</script>

<style>
*,
*::before,
*::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: var(--font-sans);
  font-size: var(--font-base);
  color: var(--color-text);
  background: var(--color-bg);
  line-height: 1.5;
}

a {
  color: var(--color-link);
  text-decoration: none;
}

a:hover {
  color: var(--color-link-hover);
  text-decoration: underline;
}

img {
  max-width: 100%;
  height: auto;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  font-size: var(--font-base);
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 0.15s,
    border-color 0.15s,
    color 0.15s;
  text-decoration: none;
}

.btn--primary {
  background: var(--color-primary);
  color: var(--color-primary-text);
}

.btn--primary:hover {
  background: var(--color-primary-hover);
  color: var(--color-primary-text);
  text-decoration: none;
}

.btn--danger {
  background: var(--color-danger);
  color: #fff;
}

.btn--danger:hover {
  background: var(--color-danger-hover);
  color: #fff;
}

.btn--ghost {
  background: transparent;
  border-color: var(--color-border);
  color: var(--color-text);
}

.btn--ghost:hover {
  background: var(--color-surface);
  text-decoration: none;
}

.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.app {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.site-header {
  position: sticky;
  top: 0;
  z-index: 100;
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
  height: var(--header-height);
}

.site-header__inner {
  max-width: var(--max-width);
  margin: 0 auto;
  padding: 0 var(--space-4);
  height: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-6);
}

.site-header__logo {
  font-size: var(--font-lg);
  font-weight: 700;
  color: var(--color-text);
  text-decoration: none;
}

.site-header__nav {
  display: flex;
  gap: var(--space-4);
}

.site-header__actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.cart-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  background: var(--color-primary);
  color: #fff;
  border-radius: 50%;
  font-size: 0.7rem;
  font-weight: 700;
  margin-left: var(--space-1);
}

.site-main {
  flex: 1;
  max-width: var(--max-width);
  width: 100%;
  margin: 0 auto;
  padding: var(--space-6) var(--space-4);
}

.site-footer {
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
  padding: var(--space-4);
}

.site-footer__inner {
  max-width: var(--max-width);
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}

.data-layer-badge {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}

.page-title {
  font-size: var(--font-2xl);
  font-weight: 700;
  margin-bottom: var(--space-6);
}

.error-msg {
  color: var(--color-danger);
  font-size: var(--font-sm);
  margin-top: var(--space-2);
}

.loading {
  color: var(--color-text-muted);
  padding: var(--space-8) 0;
  text-align: center;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-bottom: var(--space-4);
}

.form-label {
  font-size: var(--font-sm);
  font-weight: 500;
}

.form-input {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: var(--font-base);
  font-family: inherit;
  background: var(--color-bg);
  color: var(--color-text);
}

.form-input:focus {
  outline: 2px solid var(--color-primary);
  outline-offset: 1px;
}

.form-select {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: var(--font-base);
  font-family: inherit;
  background: var(--color-bg);
  color: var(--color-text);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: var(--space-4);
}

.card {
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-sm);
  transition: box-shadow 0.15s;
}

.card:hover {
  box-shadow: var(--shadow-md);
}
</style>
