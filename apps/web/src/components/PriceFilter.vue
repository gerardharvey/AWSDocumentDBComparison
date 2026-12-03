<template>
  <fieldset class="price-filter">
    <legend class="price-filter__legend">Price range</legend>
    <div class="price-filter__inputs">
      <div class="form-group">
        <label :for="minId" class="form-label">Min (£)</label>
        <input
          :id="minId"
          type="number"
          min="0"
          step="1"
          class="form-input price-filter__input"
          :value="minPrice"
          @change="onMin"
          placeholder="0"
        />
      </div>
      <div class="form-group">
        <label :for="maxId" class="form-label">Max (£)</label>
        <input
          :id="maxId"
          type="number"
          min="0"
          step="1"
          class="form-input price-filter__input"
          :value="maxPrice"
          @change="onMax"
          placeholder="Any"
        />
      </div>
    </div>
  </fieldset>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  minPrice: { type: Number, default: undefined },
  maxPrice: { type: Number, default: undefined },
});

const emit = defineEmits(['update:minPrice', 'update:maxPrice']);

const minId = computed(() => `price-min-${Math.random().toString(36).slice(2, 7)}`);
const maxId = computed(() => `price-max-${Math.random().toString(36).slice(2, 7)}`);

/** @param {Event} e */
function onMin(e) {
  const v = /** @type {HTMLInputElement} */ (e.target).value;
  emit('update:minPrice', v === '' ? undefined : Number(v));
}

/** @param {Event} e */
function onMax(e) {
  const v = /** @type {HTMLInputElement} */ (e.target).value;
  emit('update:maxPrice', v === '' ? undefined : Number(v));
}
</script>

<style scoped>
.price-filter {
  border: none;
  padding: 0;
}

.price-filter__legend {
  font-size: var(--font-sm);
  font-weight: 600;
  margin-bottom: var(--space-2);
}

.price-filter__inputs {
  display: flex;
  gap: var(--space-2);
}

.price-filter__input {
  width: 6rem;
}
</style>
