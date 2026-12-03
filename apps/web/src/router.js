// @ts-check
import { createRouter, createWebHistory } from 'vue-router';
import { store } from './store.js';

const routes = [
  { path: '/', component: () => import('./pages/HomePage.vue') },
  { path: '/c/:slug', component: () => import('./pages/CategoryPage.vue') },
  { path: '/search', component: () => import('./pages/SearchPage.vue') },
  { path: '/p/:id', component: () => import('./pages/ProductPage.vue') },
  { path: '/cart', component: () => import('./pages/CartPage.vue') },
  {
    path: '/checkout',
    component: () => import('./pages/CheckoutPage.vue'),
    meta: { requiresAuth: true },
  },
  { path: '/login', component: () => import('./pages/LoginPage.vue') },
  { path: '/register', component: () => import('./pages/RegisterPage.vue') },
  {
    path: '/account',
    component: () => import('./pages/AccountPage.vue'),
    meta: { requiresAuth: true },
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

router.beforeEach((to) => {
  if (to.meta.requiresAuth && !store.token) {
    return { path: '/login', query: { redirect: to.fullPath } };
  }
});
