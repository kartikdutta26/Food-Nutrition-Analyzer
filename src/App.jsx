import React, { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { ShieldCheck } from 'lucide-react';
import Navbar from './components/Navbar';
import AuthPage from './components/AuthPage';
import HeroLanding from './components/HeroLanding';
import AuthScreen from './components/AuthScreen';
import Footer from './components/Footer';
import { EMPTY_USER_PROFILE, profileFromApi, profileUpdateToApi } from './utils/profile';
import { createRequestSequence } from './utils/requestSequence';
import { createPersonalDataScope, resetPersonalDataState } from './utils/personalDataScope';
import {
  cleanAuthRedirectUrl,
  cleanEmailConfirmationTokenFromUrl,
  createIdempotentCallbackProcessor,
  friendlyAuthError,
  getEmailConfirmationCallback,
  getAuthRedirectInfo,
  getRegistrationSuccessMessage,
  hasSupabaseAuthCallbackPayload,
  loginWithEmail,
  registerWithEmail,
  resendSignupVerification,
  sendPasswordReset,
  signOutLocally,
  subscribeToVerifiedAuthState,
  updatePassword,
  verifyEmailWithTokenHash,
} from './lib/authFlows';
import {
  analyzeFood,
  addFavorite,
  createCustomFood,
  createMeal,
  deleteCustomFood,
  deleteMeal,
  deleteFavorite,
  fetchCustomFoods,
  fetchFavorites,
  fetchAgenticWorkflow,
  fetchAgenticRecommendations,
  fetchMeal,
  fetchDailyNutrition,
  fetchHydrationForDate,
  createHydrationEntry,
  updateHydrationEntry,
  deleteHydrationEntry,
  fetchNutritionTrends,
  fetchMealsForDate,
  logFavorite,
  logMealAgain,
  answerAgenticClarification,
  confirmAgenticWorkflow,
  recognizeFoodImage,
  retryAgenticWorkflow,
  fetchProfile,
  searchFoods,
  uploadFoodImage,
  deleteFoodImage,
  updateMeal,
  updateProfile,
} from './api/client';

const FoodAnalyzer = lazy(() => import('./components/FoodAnalyzer'));
const NutritionResults = lazy(() => import('./components/NutritionResults'));
const DailyDashboard = lazy(() => import('./components/DailyDashboard'));
const ProfileSettings = lazy(() => import('./components/ProfileSettings'));

function SectionLoading({ label }) {
  return (
    <div className="mx-auto flex min-h-48 max-w-3xl items-center justify-center px-4 py-12 text-sm font-semibold text-teal-800" role="status">
      {label}
    </div>
  );
}

const EMPTY_NUTRITION_TOTALS = {
  calories: 0,
  protein: 0,
  carbs: 0,
  fats: 0,
  fiber: 0,
};
const EMPTY_HYDRATION_DAY = {
  items: [],
  intake_count: 0,
  total_ml: 0,
  target_ml: null,
  progress_percent: null,
};

const AUTH_REQUIRED_TABS = new Set(['daily', 'profile']);
const PERSONAL_DATA_API_ENABLED = true;

function toDashboardMeal(meal) {
  const consumedAt = new Date(meal.consumed_at);

  return {
    id: meal.id,
    name: meal.name,
    slot: meal.meal_slot,
    time: Number.isNaN(consumedAt.getTime())
      ? 'Logged'
      : consumedAt.toLocaleTimeString([], { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' }),
    calories: meal.nutrition.calories,
    protein: meal.nutrition.protein,
    carbs: meal.nutrition.carbs,
    fats: meal.nutrition.fats,
    fiber: meal.nutrition.fiber,
    dataSource: meal.data_source,
    fdcId: meal.fdc_id,
    serving: meal.serving,
    photoId: meal.photo_id,
    consumedAt: meal.consumed_at,
  };
}

function AmbientBackground({ activeTab }) {
  return (
    <div className={`ambient-backdrop${activeTab === 'home' ? ' ambient-backdrop--food' : ''}`} aria-hidden="true">
      <div className="ambient-orb ambient-orb--aqua" />
      <div className="ambient-orb ambient-orb--peach" />
      <div className="ambient-wave ambient-wave--one" />
      <div className="ambient-wave ambient-wave--two" />
      <div className="ambient-specks" />
    </div>
  );
}

function PersonalDataPending({ section, onExploreFood }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <section aria-labelledby="personal-data-pending-title" className="rounded-3xl border border-white/80 bg-white/80 p-7 text-center shadow-card-soft backdrop-blur-xl sm:p-10">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-white bg-teal-50 text-teal-800 shadow-sm">
          <ShieldCheck className="h-6 w-6" aria-hidden="true" />
        </div>
        <span className="inline-flex rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-[.15em] text-teal-800">Account connected</span>
        <h1 id="personal-data-pending-title" className="mt-4 text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">Your {section} is waiting for secure sync</h1>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-slate-600">
          NutriAI is finishing account-specific access for saved profiles and meal history. Your personal nutrition data stays hidden until that connection is ready.
        </p>
        <button type="button" onClick={onExploreFood} className="mt-6 inline-flex items-center justify-center rounded-full border border-white/80 bg-gradient-to-r from-orange-200 to-teal-200 px-5 py-3 text-sm font-extrabold text-teal-950 shadow-sm">
          Explore food analysis
        </button>
      </section>
    </div>
  );
}

export default function App() {
  const [initialAuthRedirectInfo] = useState(() => getAuthRedirectInfo(
    globalThis.window?.location?.href || '',
  ));
  const [initialEmailConfirmationCallback] = useState(() => getEmailConfirmationCallback(
    globalThis.window?.location?.href || '',
  ));
  const [initialHasAuthCallbackPayload] = useState(() => hasSupabaseAuthCallbackPayload(
    globalThis.window?.location?.href || '',
  ));
  const [activeTab, setActiveTab] = useState(() => (
    initialAuthRedirectInfo.flow || initialAuthRedirectInfo.error ? 'auth' : 'home'
  ));
  const [authUser, setAuthUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(false);
  const [authMode, setAuthMode] = useState(() => (
    initialAuthRedirectInfo.flow === 'recovery'
      ? 'reset'
      : initialEmailConfirmationCallback
        ? 'verify'
        : 'login'
  ));
  const [authReturnTab, setAuthReturnTab] = useState('home');
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [authRedirectFlow, setAuthRedirectFlow] = useState(() => (
    initialAuthRedirectInfo.error ? null : initialAuthRedirectInfo.flow
  ));
  const [authRedirectNotice, setAuthRedirectNotice] = useState('');
  const [authRedirectError, setAuthRedirectError] = useState(initialAuthRedirectInfo.error || '');
  const pendingProtectedTab = useRef(null);
  const supabaseClientRef = useRef(null);
  const initialAuthSessionHandled = useRef(false);
  const passwordRecoveryHandled = useRef(false);
  const emailConfirmationToken = useRef(initialEmailConfirmationCallback);
  const emailConfirmationProcessor = useRef(null);
  if (emailConfirmationProcessor.current === null) {
    emailConfirmationProcessor.current = createIdempotentCallbackProcessor();
  }

  const [demoMode, setDemoMode] = useState(false);
  
  // App Global State
  const [activeMeal, setActiveMeal] = useState(null);
  const [userProfile, setUserProfile] = useState({ ...EMPTY_USER_PROFILE });
  const [todayLog, setTodayLog] = useState({ meals: [] });
  const [dailyTotals, setDailyTotals] = useState(EMPTY_NUTRITION_TOTALS);
  const [dailyDate, setDailyDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [hydrationDay, setHydrationDay] = useState(EMPTY_HYDRATION_DAY);
  const [hydrationLoading, setHydrationLoading] = useState(false);
  const [hydrationError, setHydrationError] = useState('');
  const [hydrationActionError, setHydrationActionError] = useState('');
  const [hydrationSaving, setHydrationSaving] = useState(false);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState('');
  const [mealActionError, setMealActionError] = useState('');
  const [isSavingMeal, setIsSavingMeal] = useState(false);
  const [pendingMealId, setPendingMealId] = useState(null);
  const [isLoggingAnalysisMeal, setIsLoggingAnalysisMeal] = useState(false);
  const [customFoods, setCustomFoods] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [savedFoodsLoading, setSavedFoodsLoading] = useState(false);
  const [savedFoodsError, setSavedFoodsError] = useState('');
  const [isSavingCustomFood, setIsSavingCustomFood] = useState(false);
  const [reusingMealId, setReusingMealId] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileActionError, setProfileActionError] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);
  const [dailyRequestSequence] = useState(createRequestSequence);
  const [profileRequestSequence] = useState(createRequestSequence);
  const [savedFoodsRequestSequence] = useState(createRequestSequence);
  const personalDataScopeRef = useRef(null);
  if (personalDataScopeRef.current === null) {
    personalDataScopeRef.current = createPersonalDataScope();
  }
  const expiredAuthUserId = useRef(null);
  const reducedMotion = useReducedMotion();
  const hasAppAccess = Boolean(authUser) || (import.meta.env.DEV && demoMode);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 3500);
  };

  const clearPersonalState = useCallback(() => {
    dailyRequestSequence.next();
    profileRequestSequence.next();
    savedFoodsRequestSequence.next();
    resetPersonalDataState({
      setTodayLog,
      setDailyTotals,
      setHydrationDay,
      setHydrationLoading,
      setHydrationError,
      setHydrationActionError,
      setHydrationSaving,
      setDailyLoading,
      setDailyError,
      setMealActionError,
      setIsSavingMeal,
      setPendingMealId,
      setIsLoggingAnalysisMeal,
      setActiveMeal,
      setUserProfile,
      setProfileLoading,
      setProfileLoaded,
      setProfileError,
      setProfileActionError,
      setIsSavingProfile,
    }, {
      initialProfile: EMPTY_USER_PROFILE,
      emptyTotals: EMPTY_NUTRITION_TOTALS,
      emptyHydration: EMPTY_HYDRATION_DAY,
    });
    setToastMessage(null);
    setCustomFoods([]);
    setFavorites([]);
    setSavedFoodsLoading(false);
    setSavedFoodsError('');
    setIsSavingCustomFood(false);
    setReusingMealId(null);
  }, [dailyRequestSequence, profileRequestSequence, savedFoodsRequestSequence]);

  const openAuth = (mode = 'login', returnTab = 'home') => {
    setAuthReturnTab(returnTab);
    setAuthMode(mode);
    setAuthRedirectNotice('');
    setAuthRedirectError('');
    setActiveTab('auth');
  };

  const navigateToTab = (tab) => {
    if (AUTH_REQUIRED_TABS.has(tab) && authLoading) {
      pendingProtectedTab.current = tab;
      setAuthReturnTab(tab);
      setAuthMode('login');
      setActiveTab('auth');
      return;
    }
    if (AUTH_REQUIRED_TABS.has(tab) && !authUser) {
      openAuth('login', tab);
      return;
    }
    setActiveTab(tab);
  };

  const completeAuthentication = (successMessage = 'You are signed in to NutriAI.') => {
    const nextTab = AUTH_REQUIRED_TABS.has(authReturnTab)
      || authReturnTab === 'results'
      || authReturnTab === 'analyzer'
      ? authReturnTab
      : 'home';
    setAuthRedirectNotice('');
    setAuthRedirectError('');
    setActiveTab(nextTab);
    showToast(successMessage);
  };

  const clearRedirectFromAddressBar = () => {
    const cleanUrl = cleanAuthRedirectUrl(window.location.href);
    window.history.replaceState({}, document.title, cleanUrl);
  };

  const clearEmailConfirmationTokenFromAddressBar = () => {
    const cleanUrl = cleanEmailConfirmationTokenFromUrl(window.location.href);
    window.history.replaceState({}, document.title, cleanUrl);
  };

  const getAuthRedirectOptions = () => ({
    publicAppUrl: import.meta.env.VITE_APP_PUBLIC_URL,
    isDevelopment: Boolean(import.meta.env.DEV),
  });

  const getSupabaseClient = () => {
    if (!supabaseClientRef.current) {
      throw new Error('Authentication is still starting. Wait a moment and try again.');
    }
    return supabaseClientRef.current;
  };

  const handleProtectedAuthFailure = useCallback((error, snapshot) => {
    if (![401, 403].includes(error?.status) || !personalDataScopeRef.current.isCurrent(snapshot)) return;
    if (expiredAuthUserId.current === snapshot.userId) return;

    expiredAuthUserId.current = snapshot.userId;
    if (error?.code === 'SESSION_USER_CHANGED') {
      personalDataScopeRef.current.invalidate();
      clearPersonalState();
      setAuthUser(null);
      if (activeTab === 'results') {
        setMealActionError('Your signed-in account changed. Try logging this food again.');
      }
      return;
    }

    const returnTab = AUTH_REQUIRED_TABS.has(activeTab) ? activeTab : null;
    personalDataScopeRef.current.invalidate();
    clearPersonalState();
    setAuthUser(null);

    if (returnTab) {
      setAuthReturnTab(returnTab);
      setAuthMode('login');
      setAuthRedirectNotice('');
      setAuthRedirectError('Your session expired. Sign in again to access your personal nutrition data.');
      setActiveTab('auth');
    } else if (activeTab === 'results') {
      setMealActionError('Your session expired. Sign in again to add this food to your meal history.');
    }

    const client = supabaseClientRef.current;
    if (client) void signOutLocally(client).catch(() => {});
  }, [activeTab, clearPersonalState]);

  useEffect(() => {
    const redirectInfo = initialAuthRedirectInfo;

    let active = true;
    let unsubscribe = () => {};

    if (emailConfirmationToken.current) clearEmailConfirmationTokenFromAddressBar();

    import('./lib/supabase.js').then(({ supabase }) => {
      if (!active) return;
      supabaseClientRef.current = supabase;
      setAuthConfigured(true);
      unsubscribe = subscribeToVerifiedAuthState(supabase, {
        onUser: (user) => {
          const nextUserId = user?.id ?? null;
          if (personalDataScopeRef.current.setUserId(nextUserId)) {
            expiredAuthUserId.current = null;
            clearPersonalState();
            setProfileLoading(Boolean(user));
          }
          setAuthUser(user);
          if (!user) {
            setActiveTab((tab) => AUTH_REQUIRED_TABS.has(tab) ? 'home' : tab);
          } else if (
            !initialAuthRedirectInfo.error
            && !['recovery', 'verify'].includes(initialAuthRedirectInfo.flow)
            && !initialEmailConfirmationCallback
          ) {
            setActiveTab((tab) => tab === 'auth' ? 'home' : tab);
          }
        },
        onPasswordRecovery: (user) => {
          if (passwordRecoveryHandled.current) return;
          passwordRecoveryHandled.current = true;
          if (user) {
            setRecoveryReady(true);
            setAuthRedirectFlow(null);
            setAuthRedirectError('');
            setAuthRedirectNotice('');
            setAuthMode('reset');
            setActiveTab('auth');
            clearRedirectFromAddressBar();
          } else {
            setRecoveryReady(false);
            setAuthRedirectFlow(null);
            setAuthMode('forgot');
            setAuthRedirectError('This password reset link is not valid for a verified account. Request a new reset email.');
            setActiveTab('auth');
            clearRedirectFromAddressBar();
          }
        },
        onInitialSession: (user) => {
          if (initialAuthSessionHandled.current) return;
          initialAuthSessionHandled.current = true;
          setAuthLoading(false);

          if (redirectInfo.error) {
            setAuthRedirectFlow(null);
            setAuthMode(redirectInfo.flow === 'recovery' ? 'forgot' : 'login');
            setAuthRedirectError(redirectInfo.error);
            setAuthRedirectNotice('');
            setActiveTab('auth');
            clearRedirectFromAddressBar();
            return;
          }

          if (redirectInfo.flow === 'verify') {
            setAuthRedirectFlow(null);
            if (emailConfirmationToken.current) {
              setAuthMode('verify');
              setActiveTab('auth');
              clearRedirectFromAddressBar();
              return;
            }

            const sdkConsumedCallback = initialHasAuthCallbackPayload
              && !hasSupabaseAuthCallbackPayload(window.location.href);
            if (user && sdkConsumedCallback) {
              setAuthRedirectNotice('');
              setActiveTab('home');
              showToast('Your email was confirmed successfully. Welcome to NutriAI.');
            } else {
              setAuthMode('login');
              setAuthRedirectNotice(user
                ? 'This link did not return a confirmation response. Your current session is still checked separately; sign in or request a fresh confirmation email.'
                : 'No verified confirmation response was received. Sign in if you have already confirmed your email, or request a fresh confirmation email.');
              setActiveTab('auth');
            }
            clearRedirectFromAddressBar();
          } else if (redirectInfo.flow === 'recovery') {
            setAuthMode('reset');
            setActiveTab('auth');
          }

          const requestedTab = pendingProtectedTab.current;
          if (requestedTab) {
            pendingProtectedTab.current = null;
            if (user) {
              setActiveTab(requestedTab);
            } else {
              setAuthReturnTab(requestedTab);
              setAuthMode('login');
              setActiveTab('auth');
            }
          }
        },
      });
    }).catch(() => {
      if (!active) return;
      setAuthConfigured(false);
      setAuthLoading(false);
      setAuthRedirectFlow(null);
      setAuthMode(redirectInfo.flow === 'recovery' ? 'forgot' : 'login');
      setAuthRedirectError('Authentication could not start. Check the local Supabase configuration and reload.');
      setActiveTab('auth');
      clearRedirectFromAddressBar();
    });

    return () => {
      active = false;
      unsubscribe();
      supabaseClientRef.current = null;
    };
  }, [clearPersonalState, initialAuthRedirectInfo, initialHasAuthCallbackPayload, initialEmailConfirmationCallback]);

  useEffect(() => {
    if (authRedirectFlow !== 'recovery' || authLoading || recoveryReady) return undefined;
    const timer = window.setTimeout(() => {
      setAuthRedirectFlow(null);
      setAuthMode('forgot');
      setAuthRedirectError('The reset link could not be verified. Request a fresh password reset email and open its latest link.');
      clearRedirectFromAddressBar();
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [authRedirectFlow, authLoading, recoveryReady]);

  const loadDaily = useCallback(async (requestedScope, requestedDate = dailyDate) => {
    const snapshot = requestedScope || personalDataScopeRef.current.capture();
    if (
      !authUser
      || authUser.id !== snapshot.userId
      || !personalDataScopeRef.current.isCurrent(snapshot)
      || !PERSONAL_DATA_API_ENABLED
    ) return;
    const requestId = dailyRequestSequence.next();
    const isCurrentRequest = () => (
      dailyRequestSequence.isCurrent(requestId)
      && personalDataScopeRef.current.isCurrent(snapshot)
    );
    setDailyLoading(true);
    setDailyError('');
    setHydrationDay(EMPTY_HYDRATION_DAY);

    try {
      setHydrationLoading(true);
      setHydrationError('');
      const [mealResponse, nutritionResponse, hydrationResult] = await Promise.all([
        fetchMealsForDate(requestedDate, { expectedUserId: snapshot.userId }),
        fetchDailyNutrition(requestedDate, { expectedUserId: snapshot.userId }),
        fetchHydrationForDate(requestedDate, { expectedUserId: snapshot.userId })
          .then((data) => ({ data }))
          .catch((error) => ({ error })),
      ]);

      if (!Array.isArray(mealResponse.items) || !nutritionResponse.totals) {
        throw new Error('The backend returned an unexpected daily nutrition response.');
      }

      if (!isCurrentRequest()) return;
      setTodayLog({ meals: mealResponse.items.map(toDashboardMeal) });
      setDailyTotals(nutritionResponse.totals);
      if (hydrationResult.error) {
        handleProtectedAuthFailure(hydrationResult.error, snapshot);
        setHydrationError(hydrationResult.error instanceof Error
          ? hydrationResult.error.message
          : 'Unable to load water intake.');
      } else if (
        !Array.isArray(hydrationResult.data.items)
        || !Number.isFinite(hydrationResult.data.total_ml)
      ) {
        setHydrationError('The backend returned an unexpected water intake response.');
      } else {
        setHydrationDay(hydrationResult.data);
      }
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (isCurrentRequest()) {
        setDailyError(error instanceof Error ? error.message : 'Unable to load daily nutrition.');
      }
    } finally {
      if (isCurrentRequest()) {
        setDailyLoading(false);
        setHydrationLoading(false);
      }
    }
  }, [authUser, dailyDate, dailyRequestSequence, handleProtectedAuthFailure]);

  const loadProfile = useCallback(async (requestedScope) => {
    const snapshot = requestedScope || personalDataScopeRef.current.capture();
    if (
      !authUser
      || authUser.id !== snapshot.userId
      || !personalDataScopeRef.current.isCurrent(snapshot)
      || !PERSONAL_DATA_API_ENABLED
    ) return;
    const requestId = profileRequestSequence.next();
    const isCurrentRequest = () => (
      profileRequestSequence.isCurrent(requestId)
      && personalDataScopeRef.current.isCurrent(snapshot)
    );
    setProfileLoading(true);
    setProfileError('');
    try {
      const profile = await fetchProfile({ expectedUserId: snapshot.userId });
      if (
        !profile
        || !Object.prototype.hasOwnProperty.call(profile, 'targets')
        || (profile.targets !== null && (typeof profile.targets !== 'object' || Array.isArray(profile.targets)))
        || !Array.isArray(profile.dietary_preferences)
      ) {
        throw new Error('The backend returned an unexpected profile response.');
      }
      if (!isCurrentRequest()) return;
      setUserProfile(profileFromApi(profile));
      setProfileLoaded(true);
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (isCurrentRequest()) {
        setProfileError(error instanceof Error ? error.message : 'Unable to load your profile.');
      }
    } finally {
      if (isCurrentRequest()) setProfileLoading(false);
    }
  }, [authUser, profileRequestSequence, handleProtectedAuthFailure]);

  const loadSavedFoods = useCallback(async (requestedScope) => {
    const snapshot = requestedScope || personalDataScopeRef.current.capture();
    if (
      !authUser
      || authUser.id !== snapshot.userId
      || !personalDataScopeRef.current.isCurrent(snapshot)
      || !PERSONAL_DATA_API_ENABLED
    ) return;
    const requestId = savedFoodsRequestSequence.next();
    const isCurrentRequest = () => (
      savedFoodsRequestSequence.isCurrent(requestId)
      && personalDataScopeRef.current.isCurrent(snapshot)
    );
    setSavedFoodsLoading(true);
    setSavedFoodsError('');
    try {
      const [foods, savedFavorites] = await Promise.all([
        fetchCustomFoods({ expectedUserId: snapshot.userId }),
        fetchFavorites({ expectedUserId: snapshot.userId }),
      ]);
      if (!Array.isArray(foods) || !Array.isArray(savedFavorites)) {
        throw new Error('The backend returned an unexpected saved foods response.');
      }
      if (!isCurrentRequest()) return;
      setCustomFoods(foods);
      setFavorites(savedFavorites);
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (isCurrentRequest()) {
        setSavedFoodsError(error instanceof Error ? error.message : 'Unable to load saved foods.');
      }
    } finally {
      if (isCurrentRequest()) setSavedFoodsLoading(false);
    }
  }, [authUser, savedFoodsRequestSequence, handleProtectedAuthFailure]);

  useEffect(() => {
    if (activeTab !== 'daily' || !authUser || !PERSONAL_DATA_API_ENABLED) return undefined;
    const timer = window.setTimeout(() => { void loadDaily(); }, 0);
    return () => window.clearTimeout(timer);
  }, [activeTab, authUser, loadDaily]);

  useEffect(() => {
    if (PERSONAL_DATA_API_ENABLED && authUser) void loadProfile();
  }, [authUser, loadProfile]);

  useEffect(() => {
    if (PERSONAL_DATA_API_ENABLED && authUser) void loadSavedFoods();
  }, [authUser, loadSavedFoods]);

  // Scroll to top on tab change
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [activeTab]);

  useEffect(() => {
    const main = document.querySelector('.app-main');
    if (reducedMotion || !main || !('IntersectionObserver' in window)) return undefined;

    const selector = '.bg-white.rounded-2xl, .bg-white.rounded-3xl, .bg-white.rounded-xl';
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-revealed');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });

    const observeCards = (node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const cards = [];
      if (node.matches(selector)) cards.push(node);
      cards.push(...node.querySelectorAll(selector));
      cards.forEach((card, index) => {
        if (card.classList.contains('card-reveal')) return;
        card.classList.add('card-reveal');
        card.style.setProperty('--reveal-delay', `${Math.min(index % 4, 3) * 65}ms`);
        revealObserver.observe(card);
      });
    };

    observeCards(main);
    const contentObserver = new MutationObserver((records) => {
      records.forEach((record) => record.addedNodes.forEach(observeCards));
    });
    contentObserver.observe(main, { childList: true, subtree: true });

    return () => {
      contentObserver.disconnect();
      revealObserver.disconnect();
    };
  }, [activeTab, reducedMotion]);

  // Flow: Analyzer -> Results
  const handleMealAnalyzed = (mealData) => {
    setActiveMeal(mealData);
    setActiveTab('results');
    const source = mealData.data_source === 'usda_food_data_central'
      ? 'USDA FoodData Central'
      : 'sample preset';
    showToast(`Loaded ${source} nutrition for ${mealData.name}.`);
  };

  const handleUploadFoodImage = async (file) => {
    if (!authUser) {
      openAuth('login', 'analyzer');
      throw new Error('Sign in to upload a private food image.');
    }
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) {
      throw new Error('The signed-in account changed. Try the upload again.');
    }
    try {
      return await uploadFoodImage(file, { expectedUserId: snapshot.userId });
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      throw error;
    }
  };

  const handleDeleteFoodImage = async (photoId) => {
    if (!authUser) {
      openAuth('login', activeTab === 'analyzer' ? 'analyzer' : 'results');
      throw new Error('Sign in to remove this private food image.');
    }
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) {
      throw new Error('The signed-in account changed. Try again.');
    }
    try {
      await deleteFoodImage(photoId, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      setActiveMeal((current) => current?.photo_id === photoId
        ? { ...current, photo_id: null }
        : current);
      if (activeTab === 'daily') await loadDaily(snapshot);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to remove the uploaded image.');
      }
      throw error;
    }
  };

  const handleLogMeal = async (mealRequest) => {
    if (!authUser) {
      openAuth('login', 'results');
      return false;
    }
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    if (!PERSONAL_DATA_API_ENABLED) {
      setMealActionError('Personal meal logging is paused until account-specific API access is enabled.');
      return false;
    }
    if (!mealRequest || (!mealRequest.preset_id && !mealRequest.custom_food_id && !mealRequest.name)) {
      setMealActionError('This food lookup is missing the meal information needed to log it.');
      return false;
    }
    setMealActionError('');
    setIsLoggingAnalysisMeal(true);
    try {
      const savedMeal = await createMeal(mealRequest, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      setDailyDate(savedMeal.meal_day);
      await loadDaily(snapshot, savedMeal.meal_day);
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      showToast(`Logged ${savedMeal.name} to today's nutrition.`);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to log this preset meal.');
      }
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setIsLoggingAnalysisMeal(false);
    }
  };

  const handleCreateCustomFood = async (foodRequest) => {
    if (!authUser) {
      openAuth('login', 'analyzer');
      return false;
    }
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setSavedFoodsError('');
    setIsSavingCustomFood(true);
    try {
      const created = await createCustomFood(foodRequest, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      await loadSavedFoods(snapshot);
      showToast(`Saved ${created.name} to your custom foods.`);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setSavedFoodsError(error instanceof Error ? error.message : 'Unable to save this custom food.');
      }
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setIsSavingCustomFood(false);
    }
  };

  const handleDeleteCustomFood = async (foodId) => {
    if (!authUser) return false;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setSavedFoodsError('');
    try {
      await deleteCustomFood(foodId, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      await loadSavedFoods(snapshot);
      showToast('Custom food removed.');
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setSavedFoodsError(error instanceof Error ? error.message : 'Unable to remove this custom food.');
      }
      return false;
    }
  };

  const handleToggleFavoriteFood = async (foodRequest) => {
    if (!authUser) {
      openAuth('login', activeTab === 'results' ? 'results' : 'analyzer');
      return false;
    }
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    const foodId = String(foodRequest.food_id);
    const existing = favorites.find((favorite) => (
      favorite.food_type === foodRequest.food_type && favorite.food_id === foodId
    ));
    setSavedFoodsError('');
    try {
      if (existing) {
        await deleteFavorite(existing.id, { expectedUserId: snapshot.userId });
      } else {
        await addFavorite({ ...foodRequest, food_id: foodId }, { expectedUserId: snapshot.userId });
      }
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      await loadSavedFoods(snapshot);
      showToast(existing ? 'Removed from favorites.' : 'Added to favorites.');
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setSavedFoodsError(error instanceof Error ? error.message : 'Unable to update favorites.');
      }
      return false;
    }
  };

  const handleToggleAnalysisFavorite = (meal) => {
    if (meal?.data_source === 'sample_preset' && meal.preset_id) {
      return handleToggleFavoriteFood({ food_type: 'sample_preset', food_id: meal.preset_id });
    }
    if (meal?.data_source === 'usda_food_data_central' && meal.fdc_id && meal.serving) {
      return handleToggleFavoriteFood({
        food_type: 'usda_food_data_central',
        food_id: String(meal.fdc_id),
        name: meal.name,
        nutrition: meal.nutrition,
        serving: meal.serving,
      });
    }
    return Promise.resolve(false);
  };

  const handleLogFavorite = async (favoriteId, mealSlot) => {
    if (!authUser) return false;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setMealActionError('');
    try {
      const savedMeal = await logFavorite(favoriteId, { meal_slot: mealSlot }, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      setDailyDate(savedMeal.meal_day);
      await loadDaily(snapshot, savedMeal.meal_day);
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      showToast(`Logged ${savedMeal.name} to today's nutrition.`);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to log this favorite.');
      }
      return false;
    }
  };

  const handleLogMealAgain = async (mealId, reuseOptions) => {
    if (!authUser) return false;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setMealActionError('');
    setReusingMealId(mealId);
    try {
      const savedMeal = await logMealAgain(mealId, reuseOptions, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      setDailyDate(savedMeal.meal_day);
      await loadDaily(snapshot, savedMeal.meal_day);
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      showToast(`Logged ${savedMeal.name} again for ${savedMeal.meal_slot.toLowerCase()}.`);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to log this meal again.');
      }
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setReusingMealId(null);
    }
  };

  const handleFetchMeal = async (mealId) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return null;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return null;

    setMealActionError('');
    try {
      const savedMeal = await fetchMeal(mealId, { expectedUserId: snapshot.userId });
      return personalDataScopeRef.current.isCurrent(snapshot) ? savedMeal : null;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to load this meal.');
      }
      throw error;
    }
  };

  const handleFetchTrends = async (options) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return null;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return null;

    try {
      return await fetchNutritionTrends(options, { expectedUserId: snapshot.userId });
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      throw error;
    }
  };

  const handleUpdateMeal = async (mealId, update) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return null;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return null;
    setMealActionError('');

    try {
      const savedMeal = await updateMeal(mealId, update, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return null;
      setDailyDate(savedMeal.meal_day);
      await loadDaily(snapshot, savedMeal.meal_day);
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return null;
      showToast(`Updated ${savedMeal.name}.`);
      return savedMeal;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to update this meal.');
      }
      return null;
    }
  };

  const handleRemoveMeal = async (mealId) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return;
    const mealToRemove = todayLog.meals.find((meal) => meal.id === mealId);
    setMealActionError('');
    setPendingMealId(mealId);

    try {
      await deleteMeal(mealId, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return;
      await loadDaily(snapshot);
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return;
      showToast(`Removed ${mealToRemove?.name || 'meal'} from daily log.`);
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to delete this meal.');
      }
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setPendingMealId(null);
    }
  };

  const handleAddMealFromDaily = async (mealRequest) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return false;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setMealActionError('');
    setIsSavingMeal(true);

    try {
      const now = new Date();
      const consumedAt = mealRequest.consumed_at || new Date(
        `${dailyDate}T${now.toISOString().slice(11, 19)}Z`,
      ).toISOString();
      const savedMeal = await createMeal({ ...mealRequest, consumed_at: consumedAt }, { expectedUserId: snapshot.userId });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      await loadDaily(snapshot, savedMeal.meal_day);
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      showToast(`Logged ${savedMeal.name} to today's nutrition.`);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setMealActionError(error instanceof Error ? error.message : 'Unable to save this meal.');
      }
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setIsSavingMeal(false);
    }
  };

  const handleDailyDateChange = (nextDate) => {
    if (nextDate) setDailyDate(nextDate);
  };

  const refreshHydrationForDate = async (snapshot, requestedDate = dailyDate) => {
    const data = await fetchHydrationForDate(requestedDate, { expectedUserId: snapshot.userId });
    if (!personalDataScopeRef.current.isCurrent(snapshot)) return;
    if (!Array.isArray(data.items) || !Number.isFinite(data.total_ml)) {
      throw new Error('The backend returned an unexpected water intake response.');
    }
    setHydrationDay(data);
    setHydrationError('');
  };

  const saveHydration = async (entryId, amountMl) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return false;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setHydrationSaving(true);
    setHydrationActionError('');
    try {
      if (entryId) {
        await updateHydrationEntry(entryId, { amount_ml: amountMl }, { expectedUserId: snapshot.userId });
      } else {
        const now = new Date();
        const consumedAt = new Date(`${dailyDate}T${now.toISOString().slice(11, 19)}Z`).toISOString();
        await createHydrationEntry({ amount_ml: amountMl, consumed_at: consumedAt }, { expectedUserId: snapshot.userId });
      }
      await refreshHydrationForDate(snapshot);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setHydrationActionError(error instanceof Error ? error.message : 'Unable to save water intake.');
      }
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setHydrationSaving(false);
    }
  };

  const handleDeleteHydration = async (entryId) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return false;
    const snapshot = personalDataScopeRef.current.capture();
    setHydrationSaving(true);
    setHydrationActionError('');
    try {
      await deleteHydrationEntry(entryId, { expectedUserId: snapshot.userId });
      await refreshHydrationForDate(snapshot);
      return true;
    } catch (error) {
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) {
        setHydrationActionError(error instanceof Error ? error.message : 'Unable to remove water intake.');
      }
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setHydrationSaving(false);
    }
  };

  const handleUpdateProfile = async (updatedData) => {
    if (!authUser || !PERSONAL_DATA_API_ENABLED) return false;
    const snapshot = personalDataScopeRef.current.capture();
    if (authUser.id !== snapshot.userId || !personalDataScopeRef.current.isCurrent(snapshot)) return false;
    setProfileActionError('');
    setIsSavingProfile(true);
    try {
      const savedProfile = await updateProfile(profileUpdateToApi(updatedData), {
        expectedUserId: snapshot.userId,
      });
      if (!personalDataScopeRef.current.isCurrent(snapshot)) return false;
      setUserProfile(profileFromApi(savedProfile));
      setProfileLoaded(true);
      showToast('Your profile and nutrition preferences have been saved.');
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to save your profile.';
      handleProtectedAuthFailure(error, snapshot);
      if (personalDataScopeRef.current.isCurrent(snapshot)) setProfileActionError(message);
      return false;
    } finally {
      if (personalDataScopeRef.current.isCurrent(snapshot)) setIsSavingProfile(false);
    }
  };

  const handleLogout = async () => {
    setIsSigningOut(true);
    personalDataScopeRef.current.invalidate();
    clearPersonalState();
    setAuthUser(null);
    setActiveTab('home');
    try {
      await signOutLocally(getSupabaseClient());
      showToast('You have been signed out.');
    } catch (error) {
      showToast(friendlyAuthError(error, 'logout'));
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleEmailConfirmation = () => {
    const callback = emailConfirmationToken.current;
    if (!callback) {
      throw new Error('This confirmation link is no longer available. Open the latest email link or sign in if already confirmed.');
    }

    return emailConfirmationProcessor.current(async () => {
      try {
        const result = await verifyEmailWithTokenHash(getSupabaseClient(), callback);
        emailConfirmationToken.current = null;
        setAuthRedirectFlow(null);
        setAuthRedirectError('');
        clearRedirectFromAddressBar();
        if (result.authenticated) {
          setAuthMode('login');
          setActiveTab('home');
        } else {
          setAuthMode('login');
          setAuthRedirectNotice('Email confirmed successfully. Sign in to continue.');
          setActiveTab('auth');
        }
        return result;
      } catch (error) {
        emailConfirmationToken.current = null;
        setAuthRedirectFlow(null);
        setAuthMode('login');
        setAuthRedirectError(friendlyAuthError(error, 'verify'));
        setActiveTab('auth');
        clearRedirectFromAddressBar();
        throw error;
      }
    });
  };

  const handleResendVerification = (email) => resendSignupVerification(
    getSupabaseClient(),
    email,
    getAuthRedirectOptions(),
  ).then((result) => {
    setAuthRedirectError('');
    setAuthRedirectNotice('');
    return result;
  });

  const handlePasswordResetComplete = () => {
    setRecoveryReady(false);
    setAuthRedirectFlow(null);
    setAuthRedirectError('');
    setAuthRedirectNotice('');
    setActiveTab('home');
    showToast('Your password has been updated.');
  };

  const handleAuthPageAuthenticate = async ({ mode, fullName, email, password }) => {
    try {
      const client = getSupabaseClient();
      if (mode === 'signup') {
        const result = await registerWithEmail(
          client,
          { name: fullName, email, password },
          getAuthRedirectOptions(),
        );
        if (result.authenticated) completeAuthentication();
        return {
          type: 'success',
          message: getRegistrationSuccessMessage(email, result),
        };
      }

      await loginWithEmail(client, { email, password });
      completeAuthentication();
      return {};
    } catch (error) {
      return {
        type: 'error',
        message: friendlyAuthError(error, mode === 'signup' ? 'signup' : 'login'),
      };
    }
  };

  const handleAuthPagePasswordReset = async (email) => {
    try {
      await sendPasswordReset(getSupabaseClient(), email, getAuthRedirectOptions());
      return {
        type: 'success',
        message: 'If an account exists for this address, a password reset email is on its way.',
      };
    } catch (error) {
      return { type: 'error', message: friendlyAuthError(error, 'forgot') };
    }
  };

  const handleSignOut = async () => {
    if (demoMode) {
      setDemoMode(false);
      setActiveTab('home');
      return;
    }
    await handleLogout();
  };

  const handleExploreDemo = () => {
    setDemoMode(true);
    setActiveTab('home');
  };

  if (authLoading) {
    return (
      <main className="auth-loading" role="status">
        <span className="auth-spinner" aria-hidden="true" />
        Restoring your secure session…
      </main>
    );
  }

  if (!hasAppAccess && activeTab !== 'auth') {
    return (
      <AuthPage
        onAuthenticate={handleAuthPageAuthenticate}
        onResetPassword={handleAuthPagePasswordReset}
        onExploreDemo={import.meta.env.DEV ? handleExploreDemo : undefined}
        authConfigured={authConfigured}
        onOpenAdvancedAuth={() => {
          setAuthMode('login');
          setActiveTab('auth');
        }}
      />
    );
  }

  return (
    <div className={`app-shell min-h-screen flex flex-col text-slate-800 font-sans selection:bg-teal-100 selection:text-teal-900${activeTab === 'home' ? ' app-shell--home' : ''}`}>
      <AmbientBackground activeTab={activeTab} />
      <div className="app-content flex min-h-screen flex-col">
      
      {/* Toast Notification */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: -20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -20, scale: 0.95 }}
            className="fixed top-24 right-4 z-50 px-4 py-3 rounded-2xl bg-teal-900 text-white shadow-2xl border border-teal-700/60 flex items-center gap-3 text-xs font-bold"
          >
            <span>{toastMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Navigation */}
      <Navbar 
        activeTab={activeTab} 
        setActiveTab={navigateToTab}
        onSignOut={handleSignOut}
        demoMode={demoMode}
        isSigningOut={isSigningOut}
        authUser={authUser}
        profileName={profileLoaded ? userProfile.name : ''}
      />

      {/* Dynamic Content Views */}
      <main className="app-main flex-grow">
        <AnimatePresence mode="wait">
          
          {/* VIEW 1: 🏠 Home / Landing Page */}
          {activeTab === 'home' && (
            <motion.div
              key="home"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <HeroLanding 
                onNavigateToAnalyzer={() => navigateToTab('analyzer')}
                onNavigateToDaily={() => navigateToTab('daily')}
                setActiveTab={navigateToTab}
              />
            </motion.div>
          )}

          {/* VIEW 2: 📸 Food Analyzer Page */}
          {activeTab === 'analyzer' && (
            <motion.div
              key="analyzer"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.3 }}
            >
              <Suspense fallback={<SectionLoading label="Loading food analysis tools…" />}>
              <FoodAnalyzer 
                onAnalysisComplete={handleMealAnalyzed}
                onAnalyzeFood={analyzeFood}
                onSearchFoods={searchFoods}
                onUploadPhoto={handleUploadFoodImage}
                onDeletePhoto={handleDeleteFoodImage}
                onRecognizeFoodImage={(photoId, options) => recognizeFoodImage(photoId, {
                  ...options,
                  expectedUserId: authUser?.id,
                })}
                onFetchAgenticWorkflow={(workflowId, options) => fetchAgenticWorkflow(workflowId, {
                  ...options,
                  expectedUserId: authUser?.id,
                })}
                onConfirmAgenticWorkflow={(workflowId, confirmation, options) => confirmAgenticWorkflow(workflowId, confirmation, {
                  ...options,
                  expectedUserId: authUser?.id,
                })}
                onAnswerAgenticClarification={(workflowId, reply, options) => answerAgenticClarification(workflowId, reply, {
                  ...options,
                  expectedUserId: authUser?.id,
                })}
                onRetryAgenticWorkflow={(workflowId, retryRequest, options) => retryAgenticWorkflow(workflowId, retryRequest, {
                  ...options,
                  expectedUserId: authUser?.id,
                })}
                onFetchAgenticRecommendations={(workflowId, revision, options) => fetchAgenticRecommendations(workflowId, revision, {
                  ...options,
                  expectedUserId: authUser?.id,
                })}
                isAuthenticated={Boolean(authUser)}
                onRequireAuth={() => openAuth('login', 'analyzer')}
                customFoods={customFoods}
                favorites={favorites}
                savedFoodsLoading={savedFoodsLoading}
                savedFoodsError={savedFoodsError}
                isSavingCustomFood={isSavingCustomFood}
                onCreateCustomFood={handleCreateCustomFood}
                onDeleteCustomFood={handleDeleteCustomFood}
                onToggleFavoriteFood={handleToggleFavoriteFood}
                onLogCustomFood={(foodId, mealSlot) => handleLogMeal({ custom_food_id: foodId, meal_slot: mealSlot })}
                onLogFavorite={handleLogFavorite}
              />
              </Suspense>
            </motion.div>
          )}

          {/* VIEW 3: 📊 Nutrition Results Dashboard */}
          {activeTab === 'results' && (
            <motion.div
              key="results"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.3 }}
            >
              <Suspense fallback={<SectionLoading label="Loading nutrition results…" />}>
              <NutritionResults 
                key={`results-${authUser?.id || 'signed-out'}`}
                meal={activeMeal}
                onLogMeal={handleLogMeal}
                expectedUserId={authUser?.id}
                onDeletePhoto={handleDeleteFoodImage}
                userTargets={PERSONAL_DATA_API_ENABLED && authUser ? userProfile.targets : null}
                profileLoading={PERSONAL_DATA_API_ENABLED && authUser ? profileLoading : false}
                profileLoaded={PERSONAL_DATA_API_ENABLED && authUser ? profileLoaded : false}
                profileError={PERSONAL_DATA_API_ENABLED && authUser ? profileError : ''}
                onRetryProfile={PERSONAL_DATA_API_ENABLED && authUser ? loadProfile : undefined}
                onNavigateToProfile={() => navigateToTab('profile')}
                logError={mealActionError}
                isLoggingMeal={isLoggingAnalysisMeal}
                canLogMeal={PERSONAL_DATA_API_ENABLED && Boolean(authUser)}
                isAuthenticated={Boolean(authUser)}
                onRequireAuth={() => openAuth('login', 'results')}
                onScanAnother={() => navigateToTab('analyzer')}
                onNavigateToDashboard={() => navigateToTab('daily')}
                isFavorite={favorites.some((favorite) => (
                  favorite.food_type === (activeMeal?.data_source === 'sample_preset' ? 'sample_preset' : 'usda_food_data_central')
                  && favorite.food_id === String(activeMeal?.preset_id || activeMeal?.fdc_id || '')
                ))}
                onToggleFavorite={handleToggleAnalysisFavorite}
                favoriteError={savedFoodsError}
              />
              </Suspense>
            </motion.div>
          )}

          {/* VIEW 4: 📅 Daily Nutrition / Dashboard */}
          {activeTab === 'daily' && (
            <motion.div
              key="daily"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.3 }}
            >
              {PERSONAL_DATA_API_ENABLED ? (
                <Suspense fallback={<SectionLoading label="Loading your nutrition dashboard…" />}>
                <DailyDashboard
                  key={`daily-${authUser?.id || 'signed-out'}`}
                  todayLog={todayLog}
                  dailyTotals={dailyTotals}
                  dailyDate={dailyDate}
                  hydrationDay={hydrationDay}
                  hydrationLoading={hydrationLoading}
                  hydrationError={hydrationError}
                  hydrationActionError={hydrationActionError}
                  hydrationSaving={hydrationSaving}
                  onAddWater={(amountMl) => saveHydration(null, amountMl)}
                  onUpdateWater={(entryId, amountMl) => saveHydration(entryId, amountMl)}
                  onDeleteWater={handleDeleteHydration}
                  isLoading={dailyLoading}
                  loadError={dailyError}
                  actionError={mealActionError}
                  isSavingMeal={isSavingMeal}
                  pendingMealId={pendingMealId}
                  reusingMealId={reusingMealId}
                  profileLoading={profileLoading}
                  profileLoaded={profileLoaded}
                  profileError={profileError}
                  onRetryProfile={loadProfile}
                  onNavigateToProfile={() => navigateToTab('profile')}
                  onRetry={loadDaily}
                  onDateChange={handleDailyDateChange}
                  userProfile={userProfile}
                  onAddMealFromDaily={handleAddMealFromDaily}
                  onNavigateToAnalyzer={() => navigateToTab('analyzer')}
                  onRemoveMeal={handleRemoveMeal}
                  expectedUserId={authUser?.id}
                  onRemovePhoto={handleDeleteFoodImage}
                  onFetchMeal={handleFetchMeal}
                  onUpdateMeal={handleUpdateMeal}
                  onLogAgain={handleLogMealAgain}
                  onFetchTrends={handleFetchTrends}
                />
                </Suspense>
              ) : (
                <PersonalDataPending section="nutrition journey" onExploreFood={() => navigateToTab('analyzer')} />
              )}
            </motion.div>
          )}

          {/* VIEW 5: 👤 Profile / Preferences */}
          {activeTab === 'profile' && (
            <motion.div
              key="profile"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.3 }}
            >
              {PERSONAL_DATA_API_ENABLED ? (
                <Suspense fallback={<SectionLoading label="Loading profile settings…" />}>
                <ProfileSettings
                  key={`profile-${authUser?.id || 'signed-out'}`}
                  userProfile={userProfile}
                  onUpdateProfile={handleUpdateProfile}
                  isLoading={profileLoading}
                  isLoaded={profileLoaded}
                  loadError={profileError}
                  actionError={profileActionError}
                  isSaving={isSavingProfile}
                  onRetry={loadProfile}
                />
                </Suspense>
              ) : (
                <PersonalDataPending section="profile" onExploreFood={() => navigateToTab('analyzer')} />
              )}
            </motion.div>
          )}

          {activeTab === 'auth' && (
            <motion.div
              key="auth"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.3 }}
            >
              <AuthScreen
                mode={authMode}
                onModeChange={(mode) => {
                  setAuthMode(mode);
                  setAuthRedirectError('');
                  setAuthRedirectNotice('');
                }}
                onRegister={(values) => registerWithEmail(getSupabaseClient(), values, getAuthRedirectOptions())}
                onLogin={(values) => loginWithEmail(getSupabaseClient(), values)}
                onForgotPassword={(email) => sendPasswordReset(getSupabaseClient(), email, getAuthRedirectOptions())}
                onResendVerification={handleResendVerification}
                onConfirmEmail={handleEmailConfirmation}
                onResetPassword={(password) => updatePassword(getSupabaseClient(), password)}
                onAuthenticated={completeAuthentication}
                onPasswordResetComplete={handlePasswordResetComplete}
                authLoading={authLoading}
                recoveryReady={recoveryReady}
                redirectNotice={authRedirectNotice}
                redirectError={authRedirectError}
                onExploreFood={() => navigateToTab('analyzer')}
              />
            </motion.div>
          )}

        </AnimatePresence>
      </main>

      {/* Footer */}
      <Footer setActiveTab={navigateToTab} />

      </div>

      </div>
  );
}
