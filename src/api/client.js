const configuredBaseUrl = import.meta.env?.VITE_API_BASE_URL || 'http://127.0.0.1:8000';
const API_BASE_URL = configuredBaseUrl.replace(/\/+$/, '');
const FOOD_PHOTO_CACHE_TTL_MS = 15 * 60 * 1000;
const FOOD_ANALYSIS_TIMEOUT_MS = 22_000;
const FOOD_SEARCH_TIMEOUT_MS = 12_000;
const AGENTIC_TIMEOUT_MS = 360_000;

export class ApiError extends Error {
  constructor(message, status = 0, code = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function formatDetail(detail) {
  if (Array.isArray(detail)) {
    return detail.map((issue) => {
      const field = (issue.loc || [])
        .filter((part) => !['body', 'query', 'path'].includes(part))
        .join('.');
      return field ? `${field}: ${issue.msg || 'Invalid value'}` : issue.msg || 'Invalid value';
    }).join('; ');
  }

  return typeof detail === 'string' ? detail : '';
}

async function getCurrentSession() {
  const { supabase } = await import('../lib/supabase.js');
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new ApiError('Your session could not be checked. Please sign in again.', 401);
  return data?.session ?? null;
}

function createTimeoutSignal(signal, timeoutMs) {
  if (!timeoutMs) return { signal, timedOut: () => false, cleanup: () => {} };

  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    },
  };
}

function validateFoodAnalysisResponse(payload) {
  const validAmount = (value) => Number.isFinite(value) && value >= 0;
  const nutrition = payload?.nutrition;
  const validNutrition = nutrition
    && ['calories', 'protein', 'carbs', 'fats'].every((key) => validAmount(nutrition[key]))
    && (nutrition.fiber === null || validAmount(nutrition.fiber));
  const validServing = payload?.serving
    && typeof payload.serving.description === 'string'
    && payload.serving.description.trim()
    && Number.isFinite(payload.serving.gram_weight)
    && payload.serving.gram_weight > 0;
  const validSource = payload?.data_source === 'sample_preset'
    ? typeof payload.preset_id === 'string' && payload.preset_id.length > 0
      && (payload.serving == null || validServing)
    : payload?.data_source === 'usda_food_data_central'
      && Number.isInteger(payload.fdc_id)
      && payload.fdc_id > 0
      && validServing;

  if (
    !payload
    || typeof payload !== 'object'
    || typeof payload.name !== 'string'
    || !payload.name.trim()
    || typeof payload.notice !== 'string'
    || !validNutrition
    || !validSource
    || !Array.isArray(payload.matches)
  ) {
    throw new ApiError(
      'The backend returned incomplete food details. Try the lookup again.',
      502,
      'INVALID_FOOD_ANALYSIS_RESPONSE',
    );
  }

  return payload;
}

function validateFoodSearchResponse(payload) {
  const validItems = Array.isArray(payload?.items)
    && payload.items.every((item) => (
      item
      && Number.isInteger(item.fdc_id)
      && item.fdc_id > 0
      && typeof item.name === 'string'
      && item.name.trim()
      && (item.category == null || typeof item.category === 'string')
    ));
  if (!validItems) {
    throw new ApiError(
      'The backend returned incomplete USDA food suggestions. Try again.',
      502,
      'INVALID_FOOD_SEARCH_RESPONSE',
    );
  }
  return payload.items;
}

function validateAgenticWorkflowResponse(payload) {
  const valid = payload
    && typeof payload.workflow_id === 'string'
    && /^[A-Za-z0-9_-]{32,64}$/.test(payload.workflow_id)
    && ['awaiting_confirmation', 'starting', 'session_started', 'start_failed'].includes(payload.phase)
    && typeof payload.recognition_sha256 === 'string'
    && /^[a-f0-9]{64}$/.test(payload.recognition_sha256)
    && payload.recognition
    && ['needs_confirmation', 'uncertain', 'no_food_detected'].includes(payload.recognition.status)
    && (payload.session == null || typeof payload.session.revision === 'number');
  if (!valid) {
    throw new ApiError(
      'The backend returned an invalid Agentic AI workflow. Retrieve the workflow or try again.',
      502,
      'INVALID_AGENTIC_WORKFLOW_RESPONSE',
    );
  }
  return payload;
}

function observeWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    const error = new Error('The photo request was aborted.');
    error.name = 'AbortError';
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const error = new Error('The photo request was aborted.');
      error.name = 'AbortError';
      reject(error);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Build an API client with injectable fetch/session providers for isolated tests.
 * Personal-data methods require a current Supabase session and never send an
 * owner identifier to FastAPI; the backend derives ownership from the token.
 */
export function createApiClient({
  baseUrl = API_BASE_URL,
  fetchImpl = (...args) => fetch(...args),
  sessionProvider = getCurrentSession,
  foodAnalysisTimeoutMs = FOOD_ANALYSIS_TIMEOUT_MS,
  foodSearchTimeoutMs = FOOD_SEARCH_TIMEOUT_MS,
} = {}) {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const foodPhotoCache = new Map();

  async function request(path, {
    method = 'GET',
    body,
    signal,
    authenticated = false,
    expectedUserId,
    responseType = 'json',
    timeoutMs,
    timeoutMessage,
    timeoutCode,
  } = {}) {
    const headers = {};
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== undefined && !isFormData) headers['Content-Type'] = 'application/json';

    if (authenticated) {
      let session;
      try {
        session = await sessionProvider();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) throw error;
        throw new ApiError('Your session could not be checked. Please sign in again.', 401);
      }

      const accessToken = session?.access_token;
      if (!accessToken) {
        throw new ApiError('Your session has expired. Please sign in again.', 401);
      }
      if (expectedUserId && session?.user?.id !== expectedUserId) {
        throw new ApiError('The signed-in account changed. Refreshing personal data for the current account.', 401, 'SESSION_USER_CHANGED');
      }
      headers.Authorization = `Bearer ${accessToken}`;
    }

    const requestTimeout = createTimeoutSignal(signal, timeoutMs);
    const timeoutError = () => new ApiError(
      timeoutMessage || 'The request timed out before the backend returned a result. Try again shortly.',
      504,
      timeoutCode || 'API_REQUEST_TIMEOUT',
    );
    try {
      let response;
      try {
        response = await fetchImpl(`${normalizedBaseUrl}${path}`, {
          method,
          headers: Object.keys(headers).length ? headers : undefined,
          body: body === undefined ? undefined : (isFormData ? body : JSON.stringify(body)),
          signal: requestTimeout.signal,
        });
      } catch (error) {
        if (requestTimeout.timedOut()) throw timeoutError();
        if (error?.name === 'AbortError') throw error;
        throw new ApiError(
          `Cannot reach the NutriAI API at ${normalizedBaseUrl}. Check that the backend is running and CORS allows this frontend origin.`,
        );
      }

      if (response.status === 204) return null;

      let payload;
      if (response.ok && responseType === 'blob') {
        try {
          return await response.blob();
        } catch {
          if (requestTimeout.timedOut()) throw timeoutError();
          throw new ApiError('The backend returned an unreadable image response.', response.status);
        }
      }
      try {
        payload = await response.json();
      } catch {
        if (requestTimeout.timedOut()) throw timeoutError();
        if (response.ok) {
          throw new ApiError('The backend returned an unreadable response.', response.status);
        }
      }

      if (!response.ok) {
        const detail = formatDetail(payload?.detail);
        if (authenticated && response.status === 401) {
          throw new ApiError('Your session is invalid or expired. Sign in again to access personal data.', 401);
        }
        if (authenticated && response.status === 403) {
          throw new ApiError('Verify your email address before accessing personal data.', 403);
        }
        if (response.status === 503 || response.status === 502) {
          const fallback = authenticated
            ? 'NutriAI personal-data services are temporarily unavailable. Try again shortly.'
            : 'NutriAI is temporarily unavailable. Try again shortly.';
          const publicFoodLookup = ['/api/food/analyze', '/api/food/search'].includes(path);
          const agenticRequest = path.startsWith('/api/agentic/');
          throw new ApiError(agenticRequest && detail ? detail : !authenticated && publicFoodLookup && detail ? detail : fallback, response.status);
        }
        if (response.status >= 500) {
          const fallback = 'NutriAI could not complete this request because of a server configuration or internal error.';
          const publicFoodLookup = ['/api/food/analyze', '/api/food/search'].includes(path);
          const agenticRequest = path.startsWith('/api/agentic/');
          throw new ApiError(agenticRequest && detail ? detail : !authenticated && publicFoodLookup && detail ? detail : fallback, response.status);
        }
        const message = detail && response.status === 422
          ? `Validation error: ${detail}`
          : detail;
        throw new ApiError(
          message || `The backend request failed with status ${response.status}.`,
          response.status,
        );
      }

      return payload;
    } finally {
      requestTimeout.cleanup();
    }
  }

  function fetchMealsForDate(date, { expectedUserId, signal } = {}) {
    const query = new URLSearchParams({ date, limit: '500' });
    return request(`/api/meals?${query.toString()}`, {
      authenticated: true, expectedUserId, signal,
    });
  }

  function fetchDailyNutrition(date, { expectedUserId, signal } = {}) {
    const query = new URLSearchParams({ date });
    return request(`/api/nutrition/daily?${query.toString()}`, {
      authenticated: true, expectedUserId, signal,
    });
  }

  function fetchHydrationForDate(date, { expectedUserId, signal } = {}) {
    const query = new URLSearchParams({ date });
    return request(`/api/hydration?${query.toString()}`, {
      authenticated: true, expectedUserId, signal,
    });
  }

  function createHydrationEntry(entry, { expectedUserId, signal } = {}) {
    return request('/api/hydration', {
      method: 'POST', body: entry, authenticated: true, expectedUserId, signal,
    });
  }

  function updateHydrationEntry(entryId, entry, { expectedUserId, signal } = {}) {
    return request(`/api/hydration/${encodeURIComponent(entryId)}`, {
      method: 'PATCH', body: entry, authenticated: true, expectedUserId, signal,
    });
  }

  function deleteHydrationEntry(entryId, { expectedUserId, signal } = {}) {
    return request(`/api/hydration/${encodeURIComponent(entryId)}`, {
      method: 'DELETE', authenticated: true, expectedUserId, signal,
    });
  }

  function fetchNutritionTrends({ days = 7, startDate, endDate } = {}, { expectedUserId, signal } = {}) {
    const params = new URLSearchParams();
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    if (!startDate && days) params.set('days', String(days));
    return request(`/api/nutrition/trends?${params.toString()}`, {
      authenticated: true, expectedUserId, signal,
    });
  }

  function createMeal(meal, { expectedUserId, signal } = {}) {
    return request('/api/meals', {
      method: 'POST', body: meal, authenticated: true, expectedUserId, signal,
    });
  }

  function fetchMeal(mealId, { expectedUserId, signal } = {}) {
    return request(`/api/meals/${encodeURIComponent(mealId)}`, {
      authenticated: true, expectedUserId, signal,
    });
  }

  function updateMeal(mealId, mealUpdate, { expectedUserId, signal } = {}) {
    return request(`/api/meals/${encodeURIComponent(mealId)}`, {
      method: 'PATCH', body: mealUpdate, authenticated: true, expectedUserId, signal,
    });
  }

  function deleteMeal(mealId, { expectedUserId, signal } = {}) {
    return request(`/api/meals/${encodeURIComponent(mealId)}`, {
      method: 'DELETE', authenticated: true, expectedUserId, signal,
    });
  }

  function logMealAgain(mealId, options, { expectedUserId, signal } = {}) {
    return request(`/api/meals/${encodeURIComponent(mealId)}/log-again`, {
      method: 'POST', body: options, authenticated: true, expectedUserId, signal,
    });
  }

  function fetchCustomFoods({ expectedUserId, signal } = {}) {
    return request('/api/custom-foods', { authenticated: true, expectedUserId, signal });
  }

  function createCustomFood(food, { expectedUserId, signal } = {}) {
    return request('/api/custom-foods', {
      method: 'POST', body: food, authenticated: true, expectedUserId, signal,
    });
  }

  function updateCustomFood(foodId, foodUpdate, { expectedUserId, signal } = {}) {
    return request(`/api/custom-foods/${encodeURIComponent(foodId)}`, {
      method: 'PATCH', body: foodUpdate, authenticated: true, expectedUserId, signal,
    });
  }

  function deleteCustomFood(foodId, { expectedUserId, signal } = {}) {
    return request(`/api/custom-foods/${encodeURIComponent(foodId)}`, {
      method: 'DELETE', authenticated: true, expectedUserId, signal,
    });
  }

  function fetchFavorites({ expectedUserId, signal } = {}) {
    return request('/api/favorites', { authenticated: true, expectedUserId, signal });
  }

  function addFavorite(food, { expectedUserId, signal } = {}) {
    return request('/api/favorites', {
      method: 'POST', body: food, authenticated: true, expectedUserId, signal,
    });
  }

  function deleteFavorite(favoriteId, { expectedUserId, signal } = {}) {
    return request(`/api/favorites/${encodeURIComponent(favoriteId)}`, {
      method: 'DELETE', authenticated: true, expectedUserId, signal,
    });
  }

  function logFavorite(favoriteId, options, { expectedUserId, signal } = {}) {
    return request(`/api/favorites/${encodeURIComponent(favoriteId)}/log`, {
      method: 'POST', body: options, authenticated: true, expectedUserId, signal,
    });
  }

  function uploadFoodImage(file, { expectedUserId, signal } = {}) {
    const form = new FormData();
    form.append('file', file, file?.name || 'food-image');
    return request('/api/photos', {
      method: 'POST', body: form, authenticated: true, expectedUserId, signal,
    });
  }

  function fetchFoodImage(photoId, { expectedUserId, signal } = {}) {
    return request(`/api/photos/${encodeURIComponent(photoId)}`, {
      authenticated: true, expectedUserId, signal, responseType: 'blob',
    });
  }

  function deleteFoodImage(photoId, { expectedUserId, signal } = {}) {
    return request(`/api/photos/${encodeURIComponent(photoId)}`, {
      method: 'DELETE', authenticated: true, expectedUserId, signal,
    });
  }

  function recognizeFoodImage(photoId, { expectedUserId, signal } = {}) {
    return request('/api/agentic/recognitions', {
      method: 'POST', body: { photo_id: photoId }, authenticated: true,
      expectedUserId, signal, timeoutMs: AGENTIC_TIMEOUT_MS,
      timeoutMessage: 'Food recognition is taking longer than expected. Retrieve the workflow before starting another run.',
      timeoutCode: 'AGENTIC_REQUEST_TIMEOUT',
    }).then(validateAgenticWorkflowResponse);
  }

  function fetchAgenticWorkflow(workflowId, { expectedUserId, signal } = {}) {
    return request(`/api/agentic/workflows/${encodeURIComponent(workflowId)}`, {
      authenticated: true, expectedUserId, signal, timeoutMs: AGENTIC_TIMEOUT_MS,
    }).then(validateAgenticWorkflowResponse);
  }

  function confirmAgenticWorkflow(workflowId, confirmation, { expectedUserId, signal } = {}) {
    return request(`/api/agentic/workflows/${encodeURIComponent(workflowId)}/confirm`, {
      method: 'POST', body: confirmation, authenticated: true,
      expectedUserId, signal, timeoutMs: AGENTIC_TIMEOUT_MS,
      timeoutMessage: 'Nutrition analysis is still running. Retrieve the workflow before retrying confirmation.',
      timeoutCode: 'AGENTIC_REQUEST_TIMEOUT',
    }).then(validateAgenticWorkflowResponse);
  }

  function answerAgenticClarification(workflowId, reply, { expectedUserId, signal } = {}) {
    return request(`/api/agentic/workflows/${encodeURIComponent(workflowId)}/clarifications`, {
      method: 'POST', body: reply, authenticated: true,
      expectedUserId, signal, timeoutMs: AGENTIC_TIMEOUT_MS,
      timeoutMessage: 'The clarification is still processing. Retrieve the workflow before sending it again.',
      timeoutCode: 'AGENTIC_REQUEST_TIMEOUT',
    }).then(validateAgenticWorkflowResponse);
  }

  function retryAgenticWorkflow(workflowId, retryRequest, { expectedUserId, signal } = {}) {
    return request(`/api/agentic/workflows/${encodeURIComponent(workflowId)}/retry`, {
      method: 'POST', body: retryRequest, authenticated: true,
      expectedUserId, signal, timeoutMs: AGENTIC_TIMEOUT_MS,
      timeoutCode: 'AGENTIC_REQUEST_TIMEOUT',
    }).then(validateAgenticWorkflowResponse);
  }

  function fetchAgenticRecommendations(workflowId, expectedRevision, { expectedUserId, signal } = {}) {
    return request(`/api/agentic/workflows/${encodeURIComponent(workflowId)}/recommendations`, {
      method: 'POST', body: { expected_revision: expectedRevision },
      authenticated: true, expectedUserId, signal, timeoutMs: AGENTIC_TIMEOUT_MS,
    }).then(validateAgenticWorkflowResponse);
  }

  function analyzeFood(foodInput, { signal, timeoutMs = foodAnalysisTimeoutMs } = {}) {
    return request('/api/food/analyze', {
      method: 'POST', body: foodInput, signal, timeoutMs,
      timeoutMessage: 'The food lookup timed out before the backend returned a result. Try again shortly.',
      timeoutCode: 'FOOD_ANALYSIS_TIMEOUT',
    }).then(validateFoodAnalysisResponse);
  }

  function searchFoods(foodName, { signal, timeoutMs = foodSearchTimeoutMs } = {}) {
    const query = typeof foodName === 'string' ? foodName.trim() : '';
    if (query.length < 2) return Promise.resolve([]);
    const params = new URLSearchParams({ query });
    return request(`/api/food/search?${params.toString()}`, {
      signal,
      timeoutMs,
      timeoutMessage: 'USDA food suggestions took too long to load. Try again.',
      timeoutCode: 'FOOD_SEARCH_TIMEOUT',
    }).then(validateFoodSearchResponse);
  }

  function fetchFoodPhoto(foodName, { signal } = {}) {
    const normalizedName = typeof foodName === 'string' ? foodName.trim() : '';
    if (!normalizedName) return Promise.resolve(null);

    const cacheKey = normalizedName.toLowerCase();
    const cached = foodPhotoCache.get(cacheKey);
    if (cached?.promise) return observeWithAbort(cached.promise, signal);
    if (cached && cached.expiresAt > Date.now()) {
      return observeWithAbort(Promise.resolve(cached.photo), signal);
    }

    const query = new URLSearchParams({ food_name: normalizedName });
    const pending = request(`/api/food/photo?${query.toString()}`)
      .catch((error) => {
        if (error?.status === 404) return null;
        throw error;
      })
      .then((photo) => {
        foodPhotoCache.set(cacheKey, { photo, expiresAt: Date.now() + FOOD_PHOTO_CACHE_TTL_MS });
        return photo;
      })
      .catch((error) => {
        foodPhotoCache.delete(cacheKey);
        throw error;
      });
    foodPhotoCache.set(cacheKey, { promise: pending, expiresAt: Number.POSITIVE_INFINITY });
    return observeWithAbort(pending, signal);
  }

  function fetchProfile({ expectedUserId, signal } = {}) {
    return request('/api/profile', { authenticated: true, expectedUserId, signal });
  }

  function updateProfile(profileUpdate, { expectedUserId, signal } = {}) {
    return request('/api/profile', {
      method: 'PATCH', body: profileUpdate, authenticated: true, expectedUserId, signal,
    });
  }

  return {
    fetchMealsForDate,
    fetchDailyNutrition,
    fetchHydrationForDate,
    createHydrationEntry,
    updateHydrationEntry,
    deleteHydrationEntry,
    fetchNutritionTrends,
    createMeal,
    fetchMeal,
    updateMeal,
    deleteMeal,
    logMealAgain,
    fetchCustomFoods,
    createCustomFood,
    updateCustomFood,
    deleteCustomFood,
    fetchFavorites,
    addFavorite,
    deleteFavorite,
    logFavorite,
    uploadFoodImage,
    fetchFoodImage,
    deleteFoodImage,
    recognizeFoodImage,
    fetchAgenticWorkflow,
    confirmAgenticWorkflow,
    answerAgenticClarification,
    retryAgenticWorkflow,
    fetchAgenticRecommendations,
    analyzeFood,
    searchFoods,
    fetchFoodPhoto,
    fetchProfile,
    updateProfile,
  };
}

const apiClient = createApiClient();

export const fetchMealsForDate = (...args) => apiClient.fetchMealsForDate(...args);
export const fetchDailyNutrition = (...args) => apiClient.fetchDailyNutrition(...args);
export const fetchHydrationForDate = (...args) => apiClient.fetchHydrationForDate(...args);
export const createHydrationEntry = (...args) => apiClient.createHydrationEntry(...args);
export const updateHydrationEntry = (...args) => apiClient.updateHydrationEntry(...args);
export const deleteHydrationEntry = (...args) => apiClient.deleteHydrationEntry(...args);
export const fetchNutritionTrends = (...args) => apiClient.fetchNutritionTrends(...args);
export const createMeal = (...args) => apiClient.createMeal(...args);
export const fetchMeal = (...args) => apiClient.fetchMeal(...args);
export const updateMeal = (...args) => apiClient.updateMeal(...args);
export const deleteMeal = (...args) => apiClient.deleteMeal(...args);
export const logMealAgain = (...args) => apiClient.logMealAgain(...args);
export const fetchCustomFoods = (...args) => apiClient.fetchCustomFoods(...args);
export const createCustomFood = (...args) => apiClient.createCustomFood(...args);
export const updateCustomFood = (...args) => apiClient.updateCustomFood(...args);
export const deleteCustomFood = (...args) => apiClient.deleteCustomFood(...args);
export const fetchFavorites = (...args) => apiClient.fetchFavorites(...args);
export const addFavorite = (...args) => apiClient.addFavorite(...args);
export const deleteFavorite = (...args) => apiClient.deleteFavorite(...args);
export const logFavorite = (...args) => apiClient.logFavorite(...args);
export const uploadFoodImage = (...args) => apiClient.uploadFoodImage(...args);
export const fetchFoodImage = (...args) => apiClient.fetchFoodImage(...args);
export const deleteFoodImage = (...args) => apiClient.deleteFoodImage(...args);
export const recognizeFoodImage = (...args) => apiClient.recognizeFoodImage(...args);
export const fetchAgenticWorkflow = (...args) => apiClient.fetchAgenticWorkflow(...args);
export const confirmAgenticWorkflow = (...args) => apiClient.confirmAgenticWorkflow(...args);
export const answerAgenticClarification = (...args) => apiClient.answerAgenticClarification(...args);
export const retryAgenticWorkflow = (...args) => apiClient.retryAgenticWorkflow(...args);
export const fetchAgenticRecommendations = (...args) => apiClient.fetchAgenticRecommendations(...args);
export const analyzeFood = (...args) => apiClient.analyzeFood(...args);
export const searchFoods = (...args) => apiClient.searchFoods(...args);
export const fetchFoodPhoto = (...args) => apiClient.fetchFoodPhoto(...args);
export const fetchProfile = (...args) => apiClient.fetchProfile(...args);
export const updateProfile = (...args) => apiClient.updateProfile(...args);
