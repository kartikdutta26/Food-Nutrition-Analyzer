import assert from 'node:assert/strict';
import test from 'node:test';

import { mealEditDraftToPayload, mealToEditDraft } from './mealEditing.js';

const savedMeal = {
  id: 'meal-1',
  name: 'Homemade soup',
  meal_slot: 'Lunch',
  consumed_at: '2026-11-03T12:30:00Z',
  meal_day: '2026-11-03',
  data_source: 'user_provided',
  nutrition: { calories: 180, protein: 8, carbs: 24, fats: 5, fiber: null },
};

test('meal editor draft round-trips the saved timestamp and editable fields', () => {
  const draft = mealToEditDraft(savedMeal);
  const payload = mealEditDraftToPayload(draft, { canEditNutrition: true });

  assert.equal(payload.name, savedMeal.name);
  assert.equal(payload.meal_slot, savedMeal.meal_slot);
  assert.equal(
    new Date(payload.consumed_at).toISOString(),
    new Date(savedMeal.consumed_at).toISOString(),
  );
  assert.deepEqual(payload.nutrition, savedMeal.nutrition);
});

test('meal editor omits locked nutrition while retaining editable metadata', () => {
  const draft = mealToEditDraft({ ...savedMeal, data_source: 'usda_food_data_central' });
  const payload = mealEditDraftToPayload(draft);

  assert.deepEqual(Object.keys(payload).sort(), ['consumed_at', 'meal_slot', 'name']);
  assert.equal(Object.hasOwn(payload, 'user_id'), false);
  assert.equal(Object.hasOwn(payload, 'data_source'), false);
});

test('meal editor validates supported fields and non-negative nutrition values', () => {
  const draft = mealToEditDraft(savedMeal);

  assert.throws(
    () => mealEditDraftToPayload({ ...draft, name: '   ' }),
    /Enter a meal name/,
  );
  assert.throws(
    () => mealEditDraftToPayload({ ...draft, meal_slot: 'Brunch' }),
    /valid meal slot/,
  );
  assert.throws(
    () => mealEditDraftToPayload({
      ...draft,
      nutrition: { ...draft.nutrition, calories: '-1' },
    }, { canEditNutrition: true }),
    /Calories must be a number/,
  );
});
