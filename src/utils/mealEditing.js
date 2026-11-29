const MEAL_SLOTS = new Set(['Breakfast', 'Lunch', 'Dinner', 'Snack']);

function toLocalDateTimeInput(value) {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return '';
  const localTimestamp = new Date(
    timestamp.getTime() - timestamp.getTimezoneOffset() * 60_000,
  );
  return localTimestamp.toISOString().slice(0, 16);
}

export function mealToEditDraft(meal) {
  return {
    name: meal.name || '',
    meal_slot: meal.meal_slot || 'Lunch',
    consumed_at: toLocalDateTimeInput(meal.consumed_at),
    nutrition: {
      calories: meal.nutrition?.calories ?? '',
      protein: meal.nutrition?.protein ?? '',
      carbs: meal.nutrition?.carbs ?? '',
      fats: meal.nutrition?.fats ?? '',
      fiber: meal.nutrition?.fiber ?? '',
    },
  };
}

function parseNutrient(value, field, maximum) {
  if (value === '' || value === null || value === undefined) {
    throw new Error(`Enter a value for ${field}.`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > maximum) {
    throw new Error(`${field} must be a number from 0 to ${maximum}.`);
  }
  return number;
}

export function mealEditDraftToPayload(draft, { canEditNutrition = false } = {}) {
  const name = typeof draft.name === 'string' ? draft.name.trim() : '';
  if (!name || name.length > 400) {
    throw new Error('Enter a meal name with no more than 400 characters.');
  }
  if (!MEAL_SLOTS.has(draft.meal_slot)) {
    throw new Error('Choose a valid meal slot.');
  }

  const consumedAt = new Date(draft.consumed_at);
  if (!draft.consumed_at || Number.isNaN(consumedAt.getTime())) {
    throw new Error('Choose a valid date and time.');
  }

  const payload = {
    name,
    meal_slot: draft.meal_slot,
    consumed_at: consumedAt.toISOString(),
  };

  if (canEditNutrition) {
    const nutrition = {
      calories: parseNutrient(draft.nutrition.calories, 'Calories', 100_000),
      protein: parseNutrient(draft.nutrition.protein, 'Protein', 10_000),
      carbs: parseNutrient(draft.nutrition.carbs, 'Carbohydrates', 10_000),
      fats: parseNutrient(draft.nutrition.fats, 'Fat', 10_000),
      fiber: draft.nutrition.fiber === '' || draft.nutrition.fiber == null
        ? null
        : parseNutrient(draft.nutrition.fiber, 'Fiber', 10_000),
    };
    payload.nutrition = nutrition;
  }

  return payload;
}
