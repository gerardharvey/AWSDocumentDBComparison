<template>
  <nav class="pagination" aria-label="Pagination">
    <button
      class="btn btn--ghost"
      :disabled="page <= 1"
      @click="$emit('change', page - 1)"
      aria-label="Previous page"
    >
      &larr; Prev
    </button>
    <span class="pagination__info" aria-current="page">Page {{ page }}</span>
    <button
      class="btn btn--ghost"
      :disabled="!hasMore"
      @click="$emit('change', page + 1)"
      aria-label="Next page"
    >
      Next &rarr;
    </button>
  </nav>
</template>

<script setup>
defineProps({
  page: { type: Number, required: true },
  hasMore: { type: Boolean, required: true },
});

defineEmits(['change']);
</script>

<style scoped>
.pagination {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-6);
}

.pagination__info {
  font-size: var(--font-sm);
  color: var(--color-text-muted);
}
</style>
