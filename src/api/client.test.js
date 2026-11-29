import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFood, ApiError, createApiClient, fetchFoodPhoto } from './client.js';

const validUsdaAnalysis = (overrides = {}) => ({
  fdc_id: 202,
  name: 'Bananas, raw',
  serving: { description: '1 medium (118 g)', gram_weight: 118 },
  nutrition: { calories: 105, protein: 1.3, carbs: 27, fats: 0.4, fiber: 3.1 },
  data_source: 'usda_food_data_central',
  notice: 'Nutrition values from USDA FoodData Central.',
  matches: [{ fdc_id: 202, name: 'Bananas, raw', category: 'Foundation' }],
  ...overrides,
});

test('food-name lookup sends the name to the backend without a USDA key', async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response(JSON.stringify(validUsdaAnalysis()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const result = await analyzeFood({ food_name: 'apple' });
    assert.match(requestUrl, /\/api\/food\/analyze$/);
    assert.deepEqual(JSON.parse(requestOptions.body), { food_name: 'apple' });
    assert.equal(JSON.stringify(requestOptions).includes('USDA_API_KEY'), false);
    assert.equal(result.data_source, 'usda_food_data_central');
    assert.equal(result.serving.description, '1 medium (118 g)');
    assert.equal(result.nutrition.calories, 105);
    assert.equal(result.nutrition.protein, 1.3);
    assert.equal(result.nutrition.carbs, 27);
    assert.equal(result.nutrition.fats, 0.4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('food-name lookup forwards AbortSignal and preserves cancellation', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = async (_url, options) => {
    assert.notEqual(options.signal, controller.signal);
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(new DOMException('Request aborted', 'AbortError'));
      }, { once: true });
      controller.abort();
    });
  };

  try {
    await assert.rejects(
      analyzeFood({ food_name: 'apple' }, { signal: controller.signal }),
      { name: 'AbortError' },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('clearly labeled sample preset responses remain valid without USDA serving details', async () => {
  const client = createApiClient({
    fetchImpl: async () => new Response(JSON.stringify({
      preset_id: 'paneer-rice',
      name: 'Paneer Rice Bowl',
      nutrition: { calories: 620, protein: 28, carbs: 72, fats: 22, fiber: 6 },
      data_source: 'sample_preset',
      notice: 'Temporary sample nutrition values for demonstration only.',
      matches: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  const result = await client.analyzeFood({ preset_id: 'paneer-rice' });
  assert.equal(result.data_source, 'sample_preset');
  assert.equal(result.preset_id, 'paneer-rice');
  assert.equal(result.serving, undefined);
});

test('selected USDA match is resolved through the same backend endpoint', async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response(JSON.stringify(validUsdaAnalysis({
      name: 'Bananas, frozen',
      matches: [{ fdc_id: 202, name: 'Bananas, frozen', category: 'Survey' }],
    })), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const result = await analyzeFood({ food_name: 'banana', fdc_id: 202 });
    assert.match(requestUrl, /\/api\/food\/analyze$/);
    assert.deepEqual(JSON.parse(requestOptions.body), { food_name: 'banana', fdc_id: 202 });
    assert.equal(result.fdc_id, 202);
    assert.deepEqual(result.serving, { description: '1 medium (118 g)', gram_weight: 118 });
    assert.deepEqual(result.nutrition, {
      calories: 105, protein: 1.3, carbs: 27, fats: 0.4, fiber: 3.1,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('USDA autocomplete uses the dedicated search endpoint and validates suggestions', async () => {
  let requestUrl;
  let requestOptions;
  const client = createApiClient({
    baseUrl: 'http://api.test',
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({
        items: [{ fdc_id: 501, name: 'Veggie burger, on bun', category: 'Survey (FNDDS)' }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const results = await client.searchFoods('  veggie burger  ');
  const parsedUrl = new URL(requestUrl);
  assert.equal(parsedUrl.pathname, '/api/food/search');
  assert.equal(parsedUrl.searchParams.get('query'), 'veggie burger');
  assert.equal(requestOptions.method, 'GET');
  assert.equal(requestOptions.headers, undefined);
  assert.deepEqual(results, [{ fdc_id: 501, name: 'Veggie burger, on bun', category: 'Survey (FNDDS)' }]);
});

test('USDA autocomplete skips short queries and rejects malformed backend suggestions', async () => {
  let fetchCount = 0;
  const client = createApiClient({
    fetchImpl: async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ items: [{ fdc_id: 'bad', name: '' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  assert.deepEqual(await client.searchFoods('a'), []);
  assert.equal(fetchCount, 0);
  await assert.rejects(client.searchFoods('apple'), {
    name: 'ApiError',
    status: 502,
    code: 'INVALID_FOOD_SEARCH_RESPONSE',
  });
});

test('food lookup timeout aborts a stalled backend request and returns a useful error', async () => {
  const client = createApiClient({
    baseUrl: 'http://api.test',
    foodAnalysisTimeoutMs: 10,
    fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }),
  });

  await assert.rejects(client.analyzeFood({ food_name: 'burger' }), (error) => (
    error instanceof ApiError
    && error.status === 504
    && error.code === 'FOOD_ANALYSIS_TIMEOUT'
    && /timed out/i.test(error.message)
  ));
});

test('food lookup rejects an incomplete backend response instead of showing partial details', async () => {
  const client = createApiClient({
    fetchImpl: async () => new Response(JSON.stringify({ name: 'Burger' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  await assert.rejects(client.analyzeFood({ food_name: 'burger' }), {
    name: 'ApiError',
    status: 502,
    code: 'INVALID_FOOD_ANALYSIS_RESPONSE',
  });
});

test('food lookup shows safe USDA configuration and upstream errors from the backend', async () => {
  const client = createApiClient({
    fetchImpl: async () => new Response(JSON.stringify({
      detail: 'USDA food lookup is not configured. Add USDA_API_KEY to backend/.env.',
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  await assert.rejects(client.analyzeFood({ food_name: 'burger' }), {
    name: 'ApiError',
    status: 503,
    message: 'USDA food lookup is not configured. Add USDA_API_KEY to backend/.env.',
  });
});

test('food photo lookup uses the backend and reuses its cached result', async () => {
  const originalFetch = globalThis.fetch;
  const photo = {
    image_url: 'https://images.unsplash.com/photo-test',
    photographer_name: 'Test Photographer',
    photographer_profile_url: 'https://unsplash.com/@test',
    attribution_url: 'https://unsplash.com/photos/test',
  };
  let requestUrl;
  let requestCount = 0;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestCount += 1;
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    return new Response(JSON.stringify(photo), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const first = await fetchFoodPhoto('  test food photo cache  ');
    const second = await fetchFoodPhoto('TEST FOOD PHOTO CACHE');
    const parsedUrl = new URL(requestUrl);
    assert.match(parsedUrl.pathname, /\/api\/food\/photo$/);
    assert.equal(parsedUrl.searchParams.get('food_name'), 'test food photo cache');
    assert.deepEqual(first, photo);
    assert.deepEqual(second, photo);
    assert.equal(requestCount, 1);
    assert.equal(await fetchFoodPhoto('  '), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('aborting a stale food-photo consumer leaves the shared lookup available', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  const photo = {
    image_url: 'https://images.unsplash.com/photo-stale-check',
    photographer_name: 'Test Photographer',
    photographer_profile_url: 'https://unsplash.com/@test',
    attribution_url: 'https://unsplash.com/photos/stale-check',
  };
  let resolveFetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    return new Promise((resolve) => { resolveFetch = resolve; });
  };

  try {
    const staleRequest = fetchFoodPhoto('stale photo selection', { signal: controller.signal });
    controller.abort();
    await assert.rejects(staleRequest, { name: 'AbortError' });

    const currentRequest = fetchFoodPhoto('stale photo selection');
    resolveFetch(new Response(JSON.stringify(photo), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    assert.deepEqual(await currentRequest, photo);
    assert.equal(requestCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('personal-data methods attach the current Supabase bearer token and use backend contracts', async () => {
  const requests = [];
  const client = createApiClient({
    baseUrl: 'http://api.test/',
    sessionProvider: async () => ({
      access_token: 'test-access-token',
      user: { id: 'user-1' },
    }),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return options.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
    },
  });

  await client.fetchProfile({ expectedUserId: 'user-1' });
  await client.updateProfile({
    name: 'Kartik Dutta',
    age: 29,
    height_cm: 181,
    weight_kg: 78,
    activity_level: 'Active',
    goal: 'Gain Muscle',
    water_liters: 3,
    dietary_preferences: ['vegetarian'],
  }, { expectedUserId: 'user-1' });
  await client.createMeal({ preset_id: 'oatmeal-bowl', meal_slot: 'Breakfast' }, { expectedUserId: 'user-1' });
  await client.fetchMeal('abc123abc123abc123abc123', { expectedUserId: 'user-1' });
  await client.updateMeal('abc123abc123abc123abc123', {
    name: 'Updated oatmeal',
    meal_slot: 'Snack',
  }, { expectedUserId: 'user-1' });
  await client.fetchMealsForDate('2026-10-26', { expectedUserId: 'user-1' });
  await client.deleteMeal('abc123abc123abc123abc123', { expectedUserId: 'user-1' });
  await client.fetchDailyNutrition('2026-10-26', { expectedUserId: 'user-1' });
  await client.fetchNutritionTrends({ days: 7 }, { expectedUserId: 'user-1' });
  await client.fetchHydrationForDate('2026-10-26', { expectedUserId: 'user-1' });
  await client.createHydrationEntry({ amount_ml: 250 }, { expectedUserId: 'user-1' });
  await client.updateHydrationEntry('abc123abc123abc123abc123', { amount_ml: 500 }, { expectedUserId: 'user-1' });
  await client.deleteHydrationEntry('abc123abc123abc123abc123', { expectedUserId: 'user-1' });

  assert.deepEqual(requests.map(({ url, options }) => [new URL(url).pathname, options.method]), [
    ['/api/profile', 'GET'],
    ['/api/profile', 'PATCH'],
    ['/api/meals', 'POST'],
    ['/api/meals/abc123abc123abc123abc123', 'GET'],
    ['/api/meals/abc123abc123abc123abc123', 'PATCH'],
    ['/api/meals', 'GET'],
    ['/api/meals/abc123abc123abc123abc123', 'DELETE'],
    ['/api/nutrition/daily', 'GET'],
    ['/api/nutrition/trends', 'GET'],
    ['/api/hydration', 'GET'],
    ['/api/hydration', 'POST'],
    ['/api/hydration/abc123abc123abc123abc123', 'PATCH'],
    ['/api/hydration/abc123abc123abc123abc123', 'DELETE'],
  ]);
  for (const { options } of requests) {
    assert.equal(options.headers.Authorization, 'Bearer test-access-token');
  }
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    name: 'Kartik Dutta',
    age: 29,
    height_cm: 181,
    weight_kg: 78,
    activity_level: 'Active',
    goal: 'Gain Muscle',
    water_liters: 3,
    dietary_preferences: ['vegetarian'],
  });
  assert.deepEqual(JSON.parse(requests[2].options.body), {
    preset_id: 'oatmeal-bowl',
    meal_slot: 'Breakfast',
  });
  assert.deepEqual(JSON.parse(requests[4].options.body), {
    name: 'Updated oatmeal',
    meal_slot: 'Snack',
  });
  assert.equal(new URL(requests[5].url).searchParams.get('date'), '2026-10-26');
  assert.equal(new URL(requests[5].url).searchParams.get('limit'), '500');
  assert.equal(new URL(requests[7].url).searchParams.get('date'), '2026-10-26');
  assert.equal(new URL(requests[9].url).searchParams.get('date'), '2026-10-26');
  assert.deepEqual(JSON.parse(requests[10].options.body), { amount_ml: 250 });
  assert.deepEqual(JSON.parse(requests[11].options.body), { amount_ml: 500 });
  assert.equal(requests.some(({ options }) => options.body?.includes('user_id')), false);
});

test('saved food, favorites, and meal reuse calls are authenticated and omit owner IDs', async () => {
  const requests = [];
  const client = createApiClient({
    baseUrl: 'http://api.test',
    sessionProvider: async () => ({ access_token: 'saved-food-token', user: { id: 'user-1' } }),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return options.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ id: 'saved-id', ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
    },
  });

  await client.fetchCustomFoods({ expectedUserId: 'user-1' });
  await client.createCustomFood({ name: 'Oats' }, { expectedUserId: 'user-1' });
  await client.updateCustomFood('food-1', { name: 'Updated oats' }, { expectedUserId: 'user-1' });
  await client.deleteCustomFood('food-1', { expectedUserId: 'user-1' });
  await client.fetchFavorites({ expectedUserId: 'user-1' });
  await client.addFavorite({ food_type: 'sample_preset', food_id: 'paneer-rice' }, { expectedUserId: 'user-1' });
  await client.logFavorite('favorite-1', { meal_slot: 'Dinner' }, { expectedUserId: 'user-1' });
  await client.deleteFavorite('favorite-1', { expectedUserId: 'user-1' });
  await client.logMealAgain('meal-1', {
    meal_slot: 'Snack', consumed_at: '2026-11-04T11:30:00Z',
  }, { expectedUserId: 'user-1' });

  assert.deepEqual(requests.map(({ url, options }) => [new URL(url).pathname, options.method]), [
    ['/api/custom-foods', 'GET'],
    ['/api/custom-foods', 'POST'],
    ['/api/custom-foods/food-1', 'PATCH'],
    ['/api/custom-foods/food-1', 'DELETE'],
    ['/api/favorites', 'GET'],
    ['/api/favorites', 'POST'],
    ['/api/favorites/favorite-1/log', 'POST'],
    ['/api/favorites/favorite-1', 'DELETE'],
    ['/api/meals/meal-1/log-again', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(requests[5].options.body), {
    food_type: 'sample_preset', food_id: 'paneer-rice',
  });
  assert.deepEqual(JSON.parse(requests[8].options.body), {
    meal_slot: 'Snack', consumed_at: '2026-11-04T11:30:00Z',
  });
  for (const { options } of requests) {
    assert.equal(options.headers.Authorization, 'Bearer saved-food-token');
    assert.equal(Boolean(options.body?.includes('user_id')), false);
  }
});

test('saved food and meal reuse failures surface as authenticated API errors', async () => {
  const client = createApiClient({
    sessionProvider: async () => ({ access_token: 'saved-food-token', user: { id: 'user-1' } }),
    fetchImpl: async () => new Response(JSON.stringify({ detail: 'Custom food not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  await assert.rejects(client.fetchCustomFoods({ expectedUserId: 'user-1' }), {
    name: 'ApiError', status: 404, message: 'Custom food not found',
  });
  await assert.rejects(client.logMealAgain('meal-1', { meal_slot: 'Dinner' }, { expectedUserId: 'user-1' }), {
    name: 'ApiError', status: 404, message: 'Custom food not found',
  });
});

test('public food analysis and photo requests do not read or send a session token', async () => {
  let sessionReads = 0;
  const requests = [];
  const client = createApiClient({
    baseUrl: 'http://api.test',
    sessionProvider: async () => {
      sessionReads += 1;
      throw new Error('Public routes must not ask for a session');
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      const payload = new URL(url).pathname === '/api/food/analyze'
        ? validUsdaAnalysis()
        : { ok: true };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  await client.analyzeFood({ food_name: 'apple' });
  await client.fetchFoodPhoto(`public-photo-${Date.now()}`);

  assert.equal(sessionReads, 0);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.headers.Authorization, undefined);
  assert.equal(requests[1].options.headers, undefined);
});

test('personal-data requests fail safely before fetch when the session is absent or belongs to another user', async () => {
  let fetchCount = 0;
  const noSessionClient = createApiClient({
    sessionProvider: async () => null,
    fetchImpl: async () => { fetchCount += 1; },
  });
  await assert.rejects(noSessionClient.fetchProfile({ expectedUserId: 'user-1' }), {
    name: 'ApiError', status: 401,
  });
  assert.equal(fetchCount, 0);

  const switchedAccountClient = createApiClient({
    sessionProvider: async () => ({ access_token: 'other-token', user: { id: 'user-2' } }),
    fetchImpl: async () => { fetchCount += 1; },
  });
  await assert.rejects(
    switchedAccountClient.fetchProfile({ expectedUserId: 'user-1' }),
    (error) => error instanceof ApiError
      && error.status === 401
      && error.code === 'SESSION_USER_CHANGED',
  );
  assert.equal(fetchCount, 0);
});

test('backend 401 is surfaced without retrying the request', async () => {
  let fetchCount = 0;
  let sessionCount = 0;
  const client = createApiClient({
    sessionProvider: async () => {
      sessionCount += 1;
      return { access_token: 'test-access-token', user: { id: 'user-1' } };
    },
    fetchImpl: async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ detail: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  await assert.rejects(client.fetchProfile({ expectedUserId: 'user-1' }), {
    name: 'ApiError', status: 401,
  });
  assert.equal(fetchCount, 1);
  assert.equal(sessionCount, 1);
});

test('protected API errors distinguish invalid sessions from temporary and configuration failures', async () => {
  const sessionProvider = async () => ({ access_token: 'test-access-token', user: { id: 'user-1' } });
  const responses = [
    [401, 'invalid or expired'],
    [403, 'Verify your email address'],
    [503, 'temporarily unavailable'],
    [500, 'server configuration or internal error'],
  ];

  for (const [status, expectedMessage] of responses) {
    const client = createApiClient({
      sessionProvider,
      fetchImpl: async () => new Response(JSON.stringify({ detail: 'sensitive internal detail' }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    await assert.rejects(
      client.fetchProfile({ expectedUserId: 'user-1' }),
      (error) => error instanceof ApiError
        && error.status === status
        && error.message.includes(expectedMessage)
        && !error.message.includes('sensitive internal detail'),
    );
  }
});

test('food image upload sends multipart data with the verified-user bearer token', async () => {
  let requestUrl;
  let requestOptions;
  const client = createApiClient({
    baseUrl: 'http://api.test',
    sessionProvider: async () => ({ access_token: 'image-token', user: { id: 'user-1' } }),
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({
        id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        filename: 'server-generated.png',
        content_type: 'image/png',
        size_bytes: 3,
        created_at: '2026-11-05T12:00:00Z',
        url: '/api/photos/aaaaaaaaaaaaaaaaaaaaaaaa',
      }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  const file = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  Object.defineProperty(file, 'name', { value: 'meal.png' });

  const uploaded = await client.uploadFoodImage(file, { expectedUserId: 'user-1' });

  assert.equal(new URL(requestUrl).pathname, '/api/photos');
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.headers.Authorization, 'Bearer image-token');
  assert.equal(requestOptions.headers['Content-Type'], undefined);
  assert.ok(requestOptions.body instanceof FormData);
  assert.equal(requestOptions.body.get('file').name, 'meal.png');
  assert.equal(JSON.stringify(requestOptions).includes('user_id'), false);
  assert.equal(uploaded.id, 'aaaaaaaaaaaaaaaaaaaaaaaa');
});

test('private image retrieval returns a blob and deletion uses the authenticated route', async () => {
  const requests = [];
  const client = createApiClient({
    baseUrl: 'http://api.test',
    sessionProvider: async () => ({ access_token: 'image-token', user: { id: 'user-1' } }),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return options.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
    },
  });

  const image = await client.fetchFoodImage('aaaaaaaaaaaaaaaaaaaaaaaa', {
    expectedUserId: 'user-1',
  });
  await client.deleteFoodImage('aaaaaaaaaaaaaaaaaaaaaaaa', { expectedUserId: 'user-1' });

  assert.ok(image instanceof Blob);
  assert.equal(image.type, 'image/png');
  assert.deepEqual(requests.map(({ url, options }) => [new URL(url).pathname, options.method]), [
    ['/api/photos/aaaaaaaaaaaaaaaaaaaaaaaa', 'GET'],
    ['/api/photos/aaaaaaaaaaaaaaaaaaaaaaaa', 'DELETE'],
  ]);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer image-token');
  assert.equal(requests[1].options.headers.Authorization, 'Bearer image-token');
});

test('Agentic image recognition reuses the stored photo ID and sends the verified session token', async () => {
  let requestUrl;
  let requestOptions;
  const workflow = {
    workflow_id: 'a'.repeat(32),
    phase: 'awaiting_confirmation',
    expires_at: '2026-11-13T12:00:00Z',
    recognition_sha256: 'b'.repeat(64),
    recognition: { status: 'needs_confirmation', groups: [] },
    session: null,
    recommendations: null,
  };
  const client = createApiClient({
    baseUrl: 'http://api.test',
    sessionProvider: async () => ({
      access_token: 'verified-access-token',
      user: { id: 'user-1' },
    }),
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify(workflow), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const result = await client.recognizeFoodImage('f'.repeat(24), { expectedUserId: 'user-1' });

  assert.equal(new URL(requestUrl).pathname, '/api/agentic/recognitions');
  assert.equal(requestOptions.headers.Authorization, 'Bearer verified-access-token');
  assert.deepEqual(JSON.parse(requestOptions.body), { photo_id: 'f'.repeat(24) });
  assert.equal(JSON.stringify(requestOptions.body).includes('user_id'), false);
  assert.equal(result.phase, 'awaiting_confirmation');
});

test('Agentic backend configuration errors remain clear and do not expose credentials', async () => {
  const client = createApiClient({
    baseUrl: 'http://api.test',
    sessionProvider: async () => ({ access_token: 'verified-access-token', user: { id: 'user-1' } }),
    fetchImpl: async () => new Response(JSON.stringify({
      detail: 'USDA nutrition analysis is not configured on the backend.',
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  await assert.rejects(
    client.confirmAgenticWorkflow('a'.repeat(32), {}, { expectedUserId: 'user-1' }),
    {
      name: 'ApiError',
      status: 503,
      message: 'USDA nutrition analysis is not configured on the backend.',
    },
  );
});

test('image requests reject account changes and surface upload validation errors', async () => {
  let fetchCount = 0;
  const wrongAccountClient = createApiClient({
    sessionProvider: async () => ({ access_token: 'other-token', user: { id: 'user-2' } }),
    fetchImpl: async () => { fetchCount += 1; },
  });
  await assert.rejects(
    wrongAccountClient.fetchFoodImage('aaaaaaaaaaaaaaaaaaaaaaaa', { expectedUserId: 'user-1' }),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(fetchCount, 0);

  const invalidImageClient = createApiClient({
    sessionProvider: async () => ({ access_token: 'image-token', user: { id: 'user-1' } }),
    fetchImpl: async () => new Response(JSON.stringify({
      detail: 'Upload a valid JPEG, PNG, or WEBP image',
    }), {
      status: 415,
      headers: { 'Content-Type': 'application/json' },
    }),
  });
  const file = new Blob(['not an image'], { type: 'image/png' });
  Object.defineProperty(file, 'name', { value: 'fake.png' });
  await assert.rejects(
    invalidImageClient.uploadFoodImage(file, { expectedUserId: 'user-1' }),
    (error) => error instanceof ApiError
      && error.status === 415
      && error.message.includes('valid JPEG, PNG, or WEBP'),
  );
});
