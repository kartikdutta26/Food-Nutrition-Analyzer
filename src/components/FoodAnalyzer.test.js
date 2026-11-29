import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('Food Analyzer renders a Search submit button beside the food input', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: FoodAnalyzer } = await vite.ssrLoadModule(
      '/src/components/FoodAnalyzer.jsx',
    );
    const markup = renderToStaticMarkup(createElement(FoodAnalyzer, {
      onAnalysisComplete: () => {},
      onAnalyzeFood: async () => ({}),
    }));
    const formStart = markup.indexOf('<form id="food-name-lookup-form"');
    const formEnd = markup.indexOf('</form>', formStart);
    const inputPosition = markup.indexOf('aria-label="Food name"', formStart);
    const buttonPosition = markup.indexOf('type="submit"', inputPosition);

    assert.match(markup, />Upload Image<\/span>/);
    assert.match(markup, />Enter Food Manually<\/span>/);
    assert.doesNotMatch(markup, /Take a Photo|Camera analysis unavailable|Camera capture is unavailable/);
    assert.notEqual(formStart, -1);
    assert.ok(inputPosition > formStart && inputPosition < formEnd);
    assert.ok(buttonPosition > inputPosition && buttonPosition < formEnd);
    assert.match(markup.slice(buttonPosition, formEnd), />Search<\/span>/);

    const componentSource = await readFile(new URL('./FoodAnalyzer.jsx', import.meta.url), 'utf8');
    assert.match(componentSource, /<form[^>]*onSubmit=\{handleAnalyze\}/s);
    assert.match(componentSource, /await runLookup\(lookup, normalizedName, \{ showMatches: true \}\)/);
    assert.match(componentSource, /executeFoodLookupRequest\(lookup, onAnalyzeFood/);
    assert.match(componentSource, /Searching…/);
    assert.match(componentSource, /requestControllerRef\.current\) return/);
    assert.match(componentSource, /role="combobox"/);
    assert.match(componentSource, /role="listbox"/);
    assert.match(componentSource, /onKeyDown=\{handleFoodNameKeyDown\}/);
    assert.match(componentSource, /handleSelectSuggestion\(suggestion\)/);
    assert.match(componentSource, /event\.key === 'Enter' && suggestionsOpen/);
    assert.match(componentSource, /onClick=\{\(\) => \{ void handleSelectSuggestion\(suggestion\); \}\}/);
    assert.match(componentSource, /No matching USDA foods found/);
    assert.match(componentSource, /document\.addEventListener\('pointerdown'/);
    assert.doesNotMatch(componentSource, /id: 'camera'|activeMode === 'camera'|Camera analysis unavailable|Camera capture is unavailable/);
  } finally {
    await vite.close();
  }
});

test('Food Analyzer exposes private upload, loading, removal, and meal attachment states', async () => {
  const componentSource = await readFile(new URL('./FoodAnalyzer.jsx', import.meta.url), 'utf8');

  assert.match(componentSource, /accept="image\/jpeg,image\/png,image\/webp"/);
  assert.match(componentSource, /onClick=\{handleUploadSelectedPhoto\}/);
  assert.match(componentSource, /Uploading…/);
  assert.match(componentSource, /Remove uploaded image/);
  assert.match(componentSource, /includeUploadedPhoto\(result\)/);
  assert.match(componentSource, /photo_id: uploadedPhoto\.id/);
  assert.match(componentSource, /validateFoodImageFile\(file\)/);
  assert.match(componentSource, /const AGENTIC_AI_ENABLED = import\.meta\.env\.VITE_AGENTIC_ENABLED === 'true'/);
  assert.match(componentSource, /AGENTIC_AI_ENABLED && activeMode === 'upload'/);
  assert.match(componentSource, /Uploaded photos are stored privately and can be attached to meals\. Food recognition is currently unavailable; use the food-name lookup or manual entry to retrieve nutrition information\./);
  assert.doesNotMatch(componentSource, /AI can suggest food identities/);
});

test('Food Analyzer renders custom food creation, selection, favorites, and saved-food states', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: FoodAnalyzer } = await vite.ssrLoadModule('/src/components/FoodAnalyzer.jsx');
    const markup = renderToStaticMarkup(createElement(FoodAnalyzer, {
      onAnalysisComplete: () => {},
      onAnalyzeFood: async () => ({}),
      isAuthenticated: true,
      customFoods: [{
        id: 'custom-1', name: 'Overnight oats', serving_size: 250, serving_unit: 'g',
        nutrition: { calories: 320, protein: 14 },
      }],
      favorites: [{
        id: 'favorite-1', food_type: 'custom_food', food_id: 'custom-1', name: 'Overnight oats',
        nutrition: { calories: 320, protein: 14 },
      }],
      savedFoodsLoading: true,
      savedFoodsError: 'Saved foods service is unavailable.',
      isSavingCustomFood: true,
    }));

    assert.match(markup, /Custom foods &amp; favorites/);
    assert.match(markup, /Create a custom food/);
    assert.match(markup, /Saving food…/);
    assert.match(markup, /Optional micronutrients/);
    assert.match(markup, /Overnight oats/);
    assert.match(markup, /Add to meal/);
    assert.match(markup, /Favorite foods/);
    assert.match(markup, /Log favorite/);
    assert.match(markup, /Loading your saved foods/);
    assert.match(markup, /Saved foods service is unavailable/);
  } finally {
    await vite.close();
  }
});
