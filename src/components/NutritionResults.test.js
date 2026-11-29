import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('Nutrition Results renders the selected USDA serving, values, and photo fallback', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: NutritionResults } = await vite.ssrLoadModule(
      '/src/components/NutritionResults.jsx',
    );
    const markup = renderToStaticMarkup(createElement(NutritionResults, {
      meal: {
        name: 'Apples, raw, with skin',
        fdc_id: 12345,
        serving: { description: '1 medium (182 g)', gram_weight: 182 },
        nutrition: { calories: 95, protein: 0.5, carbs: 25, fats: 0.3, fiber: 4.4 },
        data_source: 'usda_food_data_central',
        notice: 'Values from USDA FoodData Central.',
      },
      userTargets: null,
      onLogMeal: async () => true,
      onScanAnother: () => {},
      onNavigateToDashboard: () => {},
    }));

    assert.match(markup, /Apples, raw, with skin/);
    assert.match(markup, /1 medium \(182 g\)/);
    assert.match(markup, /FoodData Central/);
    assert.match(markup, /95 kcal/);
    assert.match(markup, /0\.5 g/);
    assert.match(markup, /25 g/);
    assert.match(markup, /0\.3 g/);
    assert.match(markup, /Food photo unavailable/);
    assert.doesNotMatch(markup, /Photograph related to Apples/);
  } finally {
    await vite.close();
  }
});

test('Nutrition Results retrieves and offers removal of a private uploaded image', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: NutritionResults } = await vite.ssrLoadModule(
      '/src/components/NutritionResults.jsx',
    );
    const markup = renderToStaticMarkup(createElement(NutritionResults, {
      meal: {
        name: 'Paneer rice bowl',
        data_source: 'sample_preset',
        preset_id: 'paneer-rice',
        photo_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        nutrition: { calories: 620, protein: 28, carbs: 74, fats: 21, fiber: 8 },
      },
      onLogMeal: async () => true,
      onDeletePhoto: async () => true,
      expectedUserId: 'user-1',
    }));

    assert.match(markup, /Remove uploaded image/);
    assert.match(markup, /Food: <span class="text-teal-700">Paneer rice bowl/);
    const componentSource = await readFile(new URL('./NutritionResults.jsx', import.meta.url), 'utf8');
    assert.match(componentSource, /fetchFoodImage\(meal\.photo_id/);
    assert.match(componentSource, /URL\.revokeObjectURL\(objectUrl\)/);
  } finally {
    await vite.close();
  }
});

test('signed-out nutrition results keep analysis public and require sign-in before meal logging', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: NutritionResults } = await vite.ssrLoadModule(
      '/src/components/NutritionResults.jsx',
    );
    const markup = renderToStaticMarkup(createElement(NutritionResults, {
      meal: {
        name: 'Apples, raw, with skin',
        fdc_id: 12345,
        serving: { description: '1 medium (182 g)', gram_weight: 182 },
        nutrition: { calories: 95, protein: 0.5, carbs: 25, fats: 0.3, fiber: 4.4 },
        data_source: 'usda_food_data_central',
        notice: 'Values from USDA FoodData Central.',
      },
      userTargets: null,
      canLogMeal: false,
      isAuthenticated: false,
      onRequireAuth: () => {},
      onLogMeal: async () => true,
      onScanAnother: () => {},
      onNavigateToDashboard: () => {},
    }));

    assert.match(markup, /Apples, raw, with skin/);
    assert.match(markup, /Sign in to save this food to your personal meal history/);
    assert.match(markup, /Sign in to NutriAI/);
    assert.doesNotMatch(markup, /Log This Serving/);
  } finally {
    await vite.close();
  }
});

test('Nutrition Results exposes favorite state and favorite request errors', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: NutritionResults } = await vite.ssrLoadModule('/src/components/NutritionResults.jsx');
    const markup = renderToStaticMarkup(createElement(NutritionResults, {
      meal: {
        name: 'Paneer Rice Bowl',
        preset_id: 'paneer-rice',
        data_source: 'sample_preset',
        nutrition: { calories: 620, protein: 28, carbs: 72, fats: 22, fiber: 6 },
      },
      isFavorite: true,
      favoriteError: 'Favorites could not be updated.',
      onToggleFavorite: async () => false,
      onLogMeal: async () => true,
    }));

    assert.match(markup, /Remove favorite/);
    assert.match(markup, /Favorites could not be updated\./);
  } finally {
    await vite.close();
  }
});
