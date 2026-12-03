<template>
  <div class="auth-page">
    <h1 class="page-title">Create account</h1>

    <form class="auth-form" @submit.prevent="handleRegister" novalidate>
      <div class="form-group">
        <label for="reg-name" class="form-label">Full name</label>
        <input
          id="reg-name"
          type="text"
          class="form-input"
          v-model="name"
          autocomplete="name"
          required
        />
      </div>
      <div class="form-group">
        <label for="reg-email" class="form-label">Email address</label>
        <input
          id="reg-email"
          type="email"
          class="form-input"
          v-model="email"
          autocomplete="email"
          required
        />
      </div>
      <div class="form-group">
        <label for="reg-password" class="form-label">Password</label>
        <input
          id="reg-password"
          type="password"
          class="form-input"
          v-model="password"
          autocomplete="new-password"
          minlength="12"
          required
        />
        <p class="form-hint">At least 12 characters.</p>
      </div>

      <div v-if="error" class="error-msg" role="alert">{{ error }}</div>

      <button type="submit" class="btn btn--primary submit-btn" :disabled="loading">
        {{ loading ? 'Creating account…' : 'Create account' }}
      </button>
    </form>

    <p class="auth-footer">Already have an account? <RouterLink to="/login">Log in</RouterLink></p>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { register } from '../api.js';

const router = useRouter();

const name = ref('');
const email = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');

async function handleRegister() {
  if (password.value.length < 12) {
    error.value = 'Password must be at least 12 characters.';
    return;
  }
  error.value = '';
  loading.value = true;
  try {
    await register({ name: name.value, email: email.value, password: password.value });
    router.push('/login');
  } catch (err) {
    error.value = /** @type {Error} */ (err).message ?? 'Registration failed';
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.auth-page {
  max-width: 24rem;
  margin: var(--space-12) auto;
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.form-hint {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}

.submit-btn {
  margin-top: var(--space-4);
  width: 100%;
  justify-content: center;
}

.auth-footer {
  margin-top: var(--space-4);
  font-size: var(--font-sm);
  text-align: center;
}
</style>
