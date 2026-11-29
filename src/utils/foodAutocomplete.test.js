import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FOOD_AUTOCOMPLETE_DEBOUNCE_MS,
  getActiveFoodSuggestion,
  nextFoodSuggestionIndex,
  scheduleFoodAutocomplete,
} from './foodAutocomplete.js';

function fakeTimers() {
  const tasks = [];
  return {
    tasks,
    setTimeoutImpl: (callback, delay) => {
      const task = { callback, delay, cancelled: false };
      tasks.push(task);
      return task;
    },
    clearTimeoutImpl: (task) => { task.cancelled = true; },
  };
}

test('food autocomplete waits 350 ms before searching and exposes loading/results', async () => {
  const clock = fakeTimers();
  const loading = [];
  const suggestions = [{ fdc_id: 1, name: 'Apple, raw', category: 'Foundation' }];
  let query;
  scheduleFoodAutocomplete('  apple ', async (value) => {
    query = value;
    return suggestions;
  }, {
    ...clock,
    onLoadingChange: (value) => loading.push(value),
    onResults: (items) => assert.deepEqual(items, suggestions),
  });

  assert.equal(clock.tasks[0].delay, FOOD_AUTOCOMPLETE_DEBOUNCE_MS);
  assert.deepEqual(loading, []);
  assert.equal(query, undefined);
  await clock.tasks[0].callback();
  assert.equal(query, 'apple');
  assert.deepEqual(loading, [true, false]);
});

test('food autocomplete cancels stale requests and ignores their late results', async () => {
  const clock = fakeTimers();
  let requestSignal;
  let resolveSearch;
  const results = [];
  const cleanup = scheduleFoodAutocomplete('burger', (_query, { signal }) => {
    requestSignal = signal;
    return new Promise((resolve) => { resolveSearch = resolve; });
  }, {
    ...clock,
    onResults: (items) => results.push(items),
  });

  const pending = clock.tasks[0].callback();
  await Promise.resolve();
  assert.ok(requestSignal);
  cleanup();
  assert.equal(requestSignal.aborted, true);
  resolveSearch([{ fdc_id: 2, name: 'Late result' }]);
  await pending;
  assert.deepEqual(results, []);
});

test('food autocomplete reports errors and always ends its loading state', async () => {
  const clock = fakeTimers();
  const loading = [];
  let reported;
  scheduleFoodAutocomplete('burger', async () => { throw new Error('USDA unavailable'); }, {
    ...clock,
    onLoadingChange: (value) => loading.push(value),
    onError: (error) => { reported = error.message; },
  });

  await clock.tasks[0].callback();
  assert.equal(reported, 'USDA unavailable');
  assert.deepEqual(loading, [true, false]);
});

test('keyboard navigation wraps through suggestions and Enter can resolve the active result', () => {
  const suggestions = [
    { fdc_id: 1, name: 'Burger' },
    { fdc_id: 2, name: 'Cheeseburger' },
  ];

  assert.equal(nextFoodSuggestionIndex(-1, 'ArrowDown', 2), 0);
  assert.equal(nextFoodSuggestionIndex(0, 'ArrowDown', 2), 1);
  assert.equal(nextFoodSuggestionIndex(1, 'ArrowDown', 2), 0);
  assert.equal(nextFoodSuggestionIndex(0, 'ArrowUp', 2), 1);
  assert.equal(nextFoodSuggestionIndex(1, 'ArrowUp', 2), 0);
  assert.equal(getActiveFoodSuggestion(suggestions, 1), suggestions[1]);
  assert.equal(getActiveFoodSuggestion(suggestions, 2), null);
});

test('autocomplete does not search a one-character query', () => {
  const clock = fakeTimers();
  const cleanup = scheduleFoodAutocomplete(' a ', async () => assert.fail('search must not start'), clock);
  cleanup();
  assert.deepEqual(clock.tasks, []);
});
