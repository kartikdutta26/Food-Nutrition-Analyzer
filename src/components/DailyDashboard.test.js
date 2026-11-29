import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('daily dashboard still renders saved meal rows and nutrition totals', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: DailyDashboard } = await vite.ssrLoadModule('/src/components/DailyDashboard.jsx');
    const markup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: {
        meals: [{
          id: 'meal-1',
          name: 'Paneer Rice Bowl',
          slot: 'Lunch',
          time: '12:30',
          calories: 620,
          protein: 28,
          carbs: 72,
          fats: 22,
          fiber: 6,
          dataSource: 'sample_preset',
          photoId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        }],
      },
      dailyTotals: { calories: 620, protein: 28, carbs: 72, fats: 22, fiber: 6 },
      dailyDate: '2026-10-26',
      isLoading: false,
      actionError: 'This meal could not be logged again. Try again.',
      profileLoaded: true,
      userProfile: { targets: { calories: 2000, protein: 100, carbs: 200, fats: 60 } },
      onRetry: () => {},
      onRetryProfile: () => {},
      onNavigateToProfile: () => {},
      onAddMealFromDaily: async () => true,
      onNavigateToAnalyzer: () => {},
      onRemoveMeal: () => {},
      onLogAgain: () => {},
      reusingMealId: 'meal-1',
      onFetchMeal: async () => ({}),
      onUpdateMeal: async () => ({}),
      expectedUserId: 'user-1',
      onRemovePhoto: async () => true,
    }));

    assert.match(markup, /Today&#x27;s Meals/);
    assert.match(markup, /Paneer Rice Bowl/);
    assert.match(markup, /Sample preset nutrition/);
    assert.match(markup, /Log Meal Manually/);
    assert.match(markup, /View or edit Paneer Rice Bowl/);
    assert.match(markup, /Remove uploaded food image/);
    assert.match(markup, /Logging…/);
    assert.match(markup, /Meal slot for logging Paneer Rice Bowl again/);
    assert.match(markup, /Date and time for logging Paneer Rice Bowl again/);
    assert.match(markup, /daily-date-picker/);
    assert.match(markup, /Previous day/);
    assert.match(markup, /Next day/);
    assert.match(markup, /Today/);
    assert.match(markup, /6g Fiber/);
    assert.match(markup, /6g fiber/);
    assert.match(markup, /This meal could not be logged again\. Try again\./);

    const readyMarkup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [{ id: 'meal-2', name: 'Soup', slot: 'Dinner', calories: 180, protein: 8, carbs: 24, fats: 5 }] },
      dailyTotals: { calories: 180, protein: 8, carbs: 24, fats: 5, fiber: 3 },
      dailyDate: '2026-10-26',
      onLogAgain: () => {},
      onRemoveMeal: () => {},
    }));
    assert.match(readyMarkup, /Log Again/);
  } finally {
    await vite.close();
  }
});

test('daily dashboard renders nutrition trends, averages, and period controls', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: DailyDashboard } = await vite.ssrLoadModule('/src/components/DailyDashboard.jsx');
    const markup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [] },
      dailyTotals: { calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: '2026-11-08',
      onFetchTrends: async () => ({
        start_date: '2026-11-02',
        end_date: '2026-11-08',
        days_count: 7,
        logged_days_count: 5,
        daily_trends: [
          { date: '2026-11-02', meal_count: 2, totals: { calories: 1800, protein: 90, carbs: 180, fats: 55, fiber: 20 }, has_data: true },
        ],
        averages: { calories: 1650, protein: 85, carbs: 170, fats: 50, fiber: 18 },
      }),
      userProfile: { targets: { calories: 2000, protein: 100, carbs: 200, fats: 60 } },
      profileLoaded: true,
    }));

    assert.match(markup, /Nutrition Trends &amp; Averages/);
    assert.match(markup, /7 Days/);
    assert.match(markup, /14 Days/);
    assert.match(markup, /30 Days/);
    assert.match(markup, /Select trend period/);
    const componentSource = await readFile(new URL('./DailyDashboard.jsx', import.meta.url), 'utf8');
    assert.match(componentSource, /trend-metric-card--calories/);
    assert.match(componentSource, /trend-chart-plot/);
    assert.match(componentSource, /day\.has_data \? `\$\{day\.date\}: \$\{formatAmount\(day\.totals\.calories\)\} kcal/);
    assert.match(componentSource, /day\.has_data \? `\$\{day\.date\}: \$\{formatAmount\(day\.totals\.calories\)\} kcal \(\$\{day\.meal_count\} meals\)` : `\$\{day\.date\}: No meals logged`/);
  } finally {
    await vite.close();
  }
});

test('daily dashboard handles positive, zero, and missing or null fiber correctly', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: DailyDashboard } = await vite.ssrLoadModule('/src/components/DailyDashboard.jsx');

    // 1. Zero fiber on individual meal and zero daily fiber
    const zeroMarkup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: {
        meals: [{
          id: 'meal-zero',
          name: 'Egg Whites',
          slot: 'Breakfast',
          calories: 100,
          protein: 20,
          carbs: 0,
          fats: 0,
          fiber: 0,
        }],
      },
      dailyTotals: { calories: 100, protein: 20, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: '2026-10-26',
    }));
    assert.match(zeroMarkup, /0g Fiber/);
    assert.match(zeroMarkup, /0g fiber/);

    // 2. Null and missing fiber
    const nullMarkup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: {
        meals: [
          {
            id: 'meal-null',
            name: 'Black Coffee',
            slot: 'Breakfast',
            calories: 5,
            protein: 0,
            carbs: 1,
            fats: 0,
            fiber: null,
          },
          {
            id: 'meal-undef',
            name: 'Green Tea',
            slot: 'Breakfast',
            calories: 2,
            protein: 0,
            carbs: 0,
            fats: 0,
          },
        ],
      },
      dailyTotals: { calories: 7, protein: 0, carbs: 1, fats: 0, fiber: null },
      dailyDate: '2026-10-26',
    }));
    assert.doesNotMatch(nullMarkup, /Black Coffee[^<]*Fiber/);
    assert.doesNotMatch(nullMarkup, /Green Tea[^<]*Fiber/);
    assert.doesNotMatch(nullMarkup, /nullg/i);
    assert.doesNotMatch(nullMarkup, /undefinedg/i);
  } finally {
    await vite.close();
  }
});

test('daily dashboard date navigation controls disable during loading state', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: DailyDashboard } = await vite.ssrLoadModule('/src/components/DailyDashboard.jsx');
    const markup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [] },
      dailyTotals: { calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: '2026-10-26',
      isLoading: true,
      onDateChange: () => {},
    }));

    assert.match(markup, /<button\b(?=[^>]*aria-label="Previous day")(?=[^>]*\sdisabled(?:=""|\s|>))[^>]*>/);
    assert.match(markup, /<button\b(?=[^>]*aria-label="Next day")(?=[^>]*\sdisabled(?:=""|\s|>))[^>]*>/);
    assert.match(markup, /id="daily-date-picker"[^>]*\sdisabled(?:=""|\s|>)/);
    assert.match(markup, /<button\b(?=[^>]*\sdisabled(?:=""|\s|>))[^>]*>Today<\/button>/);
  } finally {
    await vite.close();
  }
});

test('daily dashboard disables Today button when dailyDate is already UTC today', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: DailyDashboard } = await vite.ssrLoadModule('/src/components/DailyDashboard.jsx');
    const todayStr = new Date().toISOString().slice(0, 10);

    const todayMarkup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [] },
      dailyTotals: { calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: todayStr,
      isLoading: false,
    }));

    assert.match(todayMarkup, /<button\b(?=[^>]*\sdisabled(?:=""|\s|>))[^>]*>Today<\/button>/);

    const pastMarkup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [] },
      dailyTotals: { calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: '2020-01-01',
      isLoading: false,
    }));

    assert.doesNotMatch(pastMarkup, /<button\b(?=[^>]*\sdisabled(?:=""|\s|>))[^>]*>Today<\/button>/);
  } finally {
    await vite.close();
  }
});

test('dashboard shows persisted hydration progress, quick amounts, and an empty history state', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { default: DailyDashboard } = await vite.ssrLoadModule('/src/components/DailyDashboard.jsx');
    const markup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [] },
      dailyTotals: { calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: '2026-11-03',
      hydrationDay: {
        items: [{ id: 'water-1', amount_ml: 250, consumed_at: '2026-11-03T08:00:00Z' }],
        total_ml: 750,
        target_ml: 2000,
        progress_percent: 37.5,
      },
      onAddWater: async () => true,
      onUpdateWater: async () => true,
      onDeleteWater: async () => true,
    }));

    assert.match(markup, /Hydration Tracking/);
    assert.match(markup, /0\.8 L/);
    assert.match(markup, /of 2 L daily target/);
    assert.match(markup, /37\.5%/);
    assert.match(markup, /\+ 250 ml/);
    assert.match(markup, /\+ 500 ml/);
    assert.match(markup, /Water intake history/);
    assert.match(markup, /250 ml/);
    assert.match(markup, /Edit/);
    assert.match(markup, /Delete/);
    assert.match(markup, /Custom water amount in milliliters/);

    const emptyMarkup = renderToStaticMarkup(createElement(DailyDashboard, {
      todayLog: { meals: [] },
      dailyTotals: { calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0 },
      dailyDate: '2026-11-03',
      hydrationDay: { items: [], total_ml: 0, target_ml: null, progress_percent: null },
    }));
    assert.match(emptyMarkup, /No water intake logged for 2026-11-03 UTC/);
    assert.match(emptyMarkup, /Set a water target in Profile/);
  } finally {
    await vite.close();
  }
});
