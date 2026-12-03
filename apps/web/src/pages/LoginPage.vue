<template>
  <div class="auth-page">
    <h1 class="page-title">Log in</h1>

    <form class="auth-form" @submit.prevent="handleLogin" novalidate>
      <div class="form-group">
        <label for="email" class="form-label">Email address</label>
        <input
          id="email"
          type="email"
          class="form-input"
          v-model="email"
          autocomplete="email"
          required
        />
      </div>
      <div class="form-group">
        <label for="password" class="form-label">Password</label>
        <input
          id="password"
          type="password"
          class="form-input"
          v-model="password"
          autocomplete="current-password"
          required
        />
      </div>

      <div v-if="pbkdf2Progress" class="progress-msg" role="status" aria-live="polite">
        {{ pbkdf2Progress }}
      </div>
      <div v-if="error" class="error-msg" role="alert">{{ error }}</div>

      <button type="submit" class="btn btn--primary submit-btn" :disabled="loading">
        {{ loading ? 'Logging in…' : 'Log in' }}
      </button>
    </form>

    <p class="auth-footer">
      Don't have an account? <RouterLink to="/register">Register</RouterLink>
    </p>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import {
  randomNonce,
  clientFirstBare,
  buildServerFirst,
  buildClientFinal,
  verifyServerSignature,
} from '@poc/scram';
import { scramStart, scramFinish, setCartItem } from '../api.js';
import { store, setSession, readGuestCart, clearGuestCart } from '../store.js';

const router = useRouter();
const route = useRoute();

const email = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');
const pbkdf2Progress = ref('');

async function handleLogin() {
  error.value = '';
  loading.value = true;
  pbkdf2Progress.value = '';
  try {
    const clientNonce = randomNonce();
    const firstBare = clientFirstBare(email.value, clientNonce);

    const startRes = await scramStart({ email: email.value, clientNonce });
    const serverFirstMsg = buildServerFirst({
      nonce: startRes.serverNonce,
      salt: startRes.salt,
      iterations: startRes.iterations,
    });

    // PBKDF2 at 600k iterations takes a few seconds in-browser; show progress.
    pbkdf2Progress.value = `Deriving key (${startRes.iterations.toLocaleString()} iterations)…`;
    const { clientFinalWithoutProof, clientProof, expectedServerSignature } =
      await buildClientFinal({
        password: password.value,
        clientFirstBare: firstBare,
        serverFirst: serverFirstMsg,
      });
    pbkdf2Progress.value = '';

    const finishRes = await scramFinish({
      challengeId: startRes.challengeId,
      clientFinalWithoutProof,
      clientProof,
    });

    // Mutual authentication: verify the server's signature before trusting the token.
    if (!verifyServerSignature(expectedServerSignature, finishRes.serverSignature)) {
      throw new Error('Server signature verification failed — possible MITM');
    }

    setSession(finishRes.user, finishRes.token);

    // Merge guest cart into server cart now that we're authenticated.
    const guest = readGuestCart();
    if (guest.length > 0) {
      await Promise.allSettled(guest.map((i) => setCartItem(i.productId, i.quantity)));
      clearGuestCart();
    }

    const redirect = route.query.redirect;
    router.push(typeof redirect === 'string' ? redirect : '/');
  } catch (err) {
    pbkdf2Progress.value = '';
    error.value = /** @type {Error} */ (err).message ?? 'Login failed';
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

.progress-msg {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  font-style: italic;
}
</style>
