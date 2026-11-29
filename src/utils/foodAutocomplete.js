export const FOOD_AUTOCOMPLETE_MIN_QUERY_LENGTH = 2;
export const FOOD_AUTOCOMPLETE_DEBOUNCE_MS = 350;

export function scheduleFoodAutocomplete(query, searchFoods, {
  delayMs = FOOD_AUTOCOMPLETE_DEBOUNCE_MS,
  onLoadingChange,
  onResults,
  onError,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';
  if (
    normalizedQuery.length < FOOD_AUTOCOMPLETE_MIN_QUERY_LENGTH
    || typeof searchFoods !== 'function'
  ) {
    return () => {};
  }

  let active = true;
  const controller = new AbortController();
  const timer = setTimeoutImpl(async () => {
    if (!active) return;
    onLoadingChange?.(true);
    try {
      const result = await searchFoods(normalizedQuery, { signal: controller.signal });
      if (active) onResults?.(result);
    } catch (error) {
      if (active && error?.name !== 'AbortError') onError?.(error);
    } finally {
      if (active) onLoadingChange?.(false);
    }
  }, delayMs);

  return () => {
    if (!active) return;
    active = false;
    clearTimeoutImpl(timer);
    controller.abort();
  };
}

export function nextFoodSuggestionIndex(currentIndex, key, itemCount) {
  if (itemCount <= 0 || !['ArrowDown', 'ArrowUp'].includes(key)) return currentIndex;
  if (key === 'ArrowDown') return currentIndex < itemCount - 1 ? currentIndex + 1 : 0;
  return currentIndex <= 0 ? itemCount - 1 : currentIndex - 1;
}

export function getActiveFoodSuggestion(suggestions, index) {
  return Array.isArray(suggestions) && Number.isInteger(index)
    && index >= 0 && index < suggestions.length
    ? suggestions[index]
    : null;
}
