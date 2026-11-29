import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { 
  Flame, 
  Dumbbell, 
  Wheat, 
  Droplet, 
  Plus, 
  Trash2, 
  SquarePen,
  Calendar as CalendarIcon, 
  Camera, 
  Sparkles,
  ChevronLeft,
  ChevronRight,
  TrendingUp,
  BarChart3
} from 'lucide-react';
import { popButtonVariants } from '../animations/motionVariants';
import { getTargetProgress, hasNutritionTargets } from '../utils/nutritionTargets';
import { fetchFoodImage } from '../api/client';

const MealEditDialog = lazy(() => import('./MealEditDialog'));

function toDateTimeLocal(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function shiftDateByDays(isoDateStr, days) {
  if (!isoDateStr) return isoDateStr;
  const parts = isoDateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDateStr;
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return date.toISOString().slice(0, 10);
}

function getTodayUtcDateString() {
  return new Date().toISOString().slice(0, 10);
}

function MealPhotoThumbnail({ photoId, expectedUserId, onRemove }) {
  const [loadedImage, setLoadedImage] = useState(null);
  const [removeError, setRemoveError] = useState('');
  const [isRemoving, setIsRemoving] = useState(false);

  useEffect(() => {
    if (!photoId || !expectedUserId) return undefined;
    const controller = new AbortController();
    let objectUrl = '';
    fetchFoodImage(photoId, { expectedUserId, signal: controller.signal })
      .then((imageBlob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(imageBlob);
        setLoadedImage({ photoId, url: objectUrl });
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [photoId, expectedUserId]);

  const imageUrl = loadedImage?.photoId === photoId ? loadedImage.url : '';
  const removePhoto = async () => {
    if (!onRemove) return;
    setIsRemoving(true);
    setRemoveError('');
    try {
      await onRemove(photoId);
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : 'The image could not be removed.');
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div className="relative h-12 w-12 shrink-0">
      {imageUrl ? (
        <img src={imageUrl} alt="Uploaded food photo" className="h-12 w-12 rounded-xl object-cover" />
      ) : (
        <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-teal-100 text-teal-700" aria-label="Uploaded food photo loading">
          <Camera className="h-5 w-5" aria-hidden="true" />
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={removePhoto}
          disabled={isRemoving}
          aria-label="Remove uploaded food image"
          title="Remove uploaded food image"
          className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-white bg-white text-rose-700 shadow-sm hover:bg-rose-50 disabled:cursor-wait disabled:opacity-60"
        >
          {isRemoving ? <span className="text-xs">…</span> : <Trash2 className="h-3.5 w-3.5" />}
        </button>
      )}
      {removeError && <span className="sr-only" role="alert">{removeError}</span>}
    </div>
  );
}

export default function DailyDashboard({ 
  todayLog, 
  dailyTotals,
  hydrationDay = { items: [], total_ml: 0, target_ml: null, progress_percent: null },
  hydrationLoading = false,
  hydrationError = '',
  hydrationActionError = '',
  hydrationSaving = false,
  onAddWater,
  onUpdateWater,
  onDeleteWater,
  dailyDate,
  isLoading = false,
  loadError = '',
  actionError = '',
  isSavingMeal = false,
  pendingMealId = null,
  profileLoading = false,
  profileLoaded = false,
  profileError = '',
  onRetryProfile,
  onNavigateToProfile,
  onRetry,
  onAddMealFromDaily, 
  onNavigateToAnalyzer, 
  onRemoveMeal,
  onLogAgain,
  reusingMealId = null,
  onDateChange,
  onFetchMeal,
  onUpdateMeal,
  expectedUserId,
  onRemovePhoto,
  userProfile,
  onFetchTrends
}) {
  const [showAddModal, setShowAddModal] = useState(false);
  const [quickMealName, setQuickMealName] = useState('');
  const [quickMealSlot, setQuickMealSlot] = useState('Dinner');
  const [quickMealNutrition, setQuickMealNutrition] = useState({
    calories: '',
    protein: '',
    carbs: '',
    fats: '',
  });
  const [formError, setFormError] = useState('');
  const [editingMealId, setEditingMealId] = useState(null);
  const [editingMeal, setEditingMeal] = useState(null);
  const [isLoadingMeal, setIsLoadingMeal] = useState(false);
  const [mealDetailError, setMealDetailError] = useState('');
  const [reuseSlots, setReuseSlots] = useState({});
  const [reuseTimes, setReuseTimes] = useState({});
  const [reuseFormError, setReuseFormError] = useState('');
  const [trendPeriod, setTrendPeriod] = useState(7);
  const [trendsData, setTrendsData] = useState(null);
  const [trendsLoading, setTrendsLoading] = useState(false);
  const [trendsError, setTrendsError] = useState('');
  const [customWaterMl, setCustomWaterMl] = useState('');
  const [editingWaterId, setEditingWaterId] = useState(null);
  const [editingWaterAmount, setEditingWaterAmount] = useState('');
  const trendsRequest = useRef(0);
  const mealDetailRequest = useRef(0);
  const defaultReuseTime = toDateTimeLocal(
    `${dailyDate}T${new Date().toISOString().slice(11, 19)}Z`,
  );

  const loadTrends = useCallback(async (days = trendPeriod) => {
    if (!onFetchTrends) return;
    const requestId = trendsRequest.current + 1;
    trendsRequest.current = requestId;
    setTrendsLoading(true);
    setTrendsError('');
    try {
      const data = await onFetchTrends({ days });
      if (trendsRequest.current === requestId && data) {
        setTrendsData(data);
      }
    } catch (error) {
      if (trendsRequest.current === requestId) {
        setTrendsError(error instanceof Error ? error.message : 'Unable to load nutrition trends.');
      }
    } finally {
      if (trendsRequest.current === requestId) {
        setTrendsLoading(false);
      }
    }
  }, [onFetchTrends, trendPeriod]);

  useEffect(() => {
    if (!onFetchTrends) return undefined;
    const timer = setTimeout(() => {
      void loadTrends(trendPeriod);
    }, 0);
    return () => clearTimeout(timer);
  }, [loadTrends, trendPeriod, todayLog, onFetchTrends]);

  const changeDashboardDate = (nextDate) => {
    if (!nextDate || isLoading) return;
    setReuseTimes({});
    setReuseFormError('');
    onDateChange?.(nextDate);
  };

  const targets = userProfile?.targets || null;

  const totalCalories = Number(dailyTotals?.calories || 0);
  const totalProtein = Number(dailyTotals?.protein || 0);
  const totalCarbs = Number(dailyTotals?.carbs || 0);
  const totalFats = Number(dailyTotals?.fats || 0);
  const totalFiber = dailyTotals?.fiber !== null && dailyTotals?.fiber !== undefined
    ? Number(dailyTotals.fiber)
    : null;

  const progressFor = (key, total) => getTargetProgress(targets?.[key], total, profileLoaded);
  const calProgress = progressFor('calories', totalCalories);
  const proteinProgress = progressFor('protein', totalProtein);
  const carbsProgress = progressFor('carbs', totalCarbs);
  const fatsProgress = progressFor('fats', totalFats);
  const calPercent = calProgress.percent;
  const proteinPercent = proteinProgress.percent;
  const carbsPercent = carbsProgress.percent;
  const fatsPercent = fatsProgress.percent;
  const formatTarget = (key) => {
    const progress = getTargetProgress(targets?.[key], 0, profileLoaded);
    return progress.configured ? formatAmount(progress.target) : '—';
  };
  const progressLabel = (progress, total, target, unit) => progress.configured
    ? `${progress.percent}% (${formatAmount(total)} / ${formatTarget(target)} ${unit})`
    : `${progress.label} • ${formatAmount(total)} ${unit}`;
  const targetsConfigured = hasNutritionTargets(targets);

  const formatAmount = (value) => Number(value || 0).toLocaleString(undefined, {
    maximumFractionDigits: 1,
  });

  const handleQuickAdd = async (e) => {
    e.preventDefault();
    const nutrition = Object.fromEntries(
      Object.entries(quickMealNutrition).map(([key, value]) => [key, Number(value)]),
    );

    if (!quickMealName.trim()) {
      setFormError('Enter a meal name.');
      return;
    }
    if (Object.entries(quickMealNutrition).some(([key, value]) => (
      value === '' || !Number.isFinite(nutrition[key]) || nutrition[key] < 0
    ))) {
      setFormError('Enter non-negative numbers for calories, protein, carbohydrates, and fats.');
      return;
    }

    setFormError('');
    const saved = await onAddMealFromDaily({
      name: quickMealName.trim(),
      meal_slot: quickMealSlot,
      nutrition,
    });

    if (saved) {
      setShowAddModal(false);
      setQuickMealName('');
      setQuickMealNutrition({ calories: '', protein: '', carbs: '', fats: '' });
    }
  };

  const closeMealEditor = () => {
    mealDetailRequest.current += 1;
    setEditingMealId(null);
    setEditingMeal(null);
    setMealDetailError('');
    setIsLoadingMeal(false);
  };

  const openMealEditor = async (mealId) => {
    const requestId = mealDetailRequest.current + 1;
    mealDetailRequest.current = requestId;
    setEditingMealId(mealId);
    setEditingMeal(null);
    setMealDetailError('');
    setIsLoadingMeal(true);

    try {
      const savedMeal = await onFetchMeal(mealId);
      if (mealDetailRequest.current !== requestId) return;
      if (!savedMeal) {
        setMealDetailError('This meal could not be loaded for the current account.');
        return;
      }
      setEditingMeal(savedMeal);
    } catch (error) {
      if (mealDetailRequest.current === requestId) {
        setMealDetailError(error instanceof Error ? error.message : 'Unable to load this meal.');
      }
    } finally {
      if (mealDetailRequest.current === requestId) setIsLoadingMeal(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
      
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-8">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold uppercase tracking-wider mb-2">
            <CalendarIcon className="w-3.5 h-3.5 text-teal-600" />
            <span>Daily Nutrition • Saved meal log</span>
          </div>
          <h2 className="text-3xl sm:text-4xl font-black font-display text-slate-900 tracking-tight">
            Daily Nutrition
          </h2>
          <p className="text-slate-500 text-sm mt-1">
            Nutrition logs for {dailyDate} (UTC), loaded from your saved meals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
            <button
              type="button"
              onClick={() => changeDashboardDate(shiftDateByDays(dailyDate, -1))}
              disabled={isLoading}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              aria-label="Previous day"
              title="Previous day"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <label htmlFor="daily-date-picker" className="sr-only">View nutrition date</label>
            <input
              id="daily-date-picker"
              type="date"
              value={dailyDate}
              onChange={(event) => changeDashboardDate(event.target.value)}
              disabled={isLoading}
              className="h-9 rounded-lg border-0 bg-transparent px-2 text-sm font-bold text-slate-700 focus:outline-none focus:ring-0 disabled:opacity-50 disabled:cursor-not-allowed"
            />
            <button
              type="button"
              onClick={() => changeDashboardDate(shiftDateByDays(dailyDate, 1))}
              disabled={isLoading}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              aria-label="Next day"
              title="Next day"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => changeDashboardDate(getTodayUtcDateString())}
            disabled={isLoading || dailyDate === getTodayUtcDateString()}
            className="h-11 rounded-xl border border-teal-200 bg-teal-50 px-3.5 text-xs font-bold text-teal-800 hover:bg-teal-100 disabled:opacity-50 disabled:cursor-default transition-colors"
          >
            Today
          </button>
          <motion.button
            variants={popButtonVariants}
            initial="initial"
            whileHover="hover"
            whileTap="tap"
            onClick={onNavigateToAnalyzer}
            className="btn-pop flex items-center gap-2 px-5 py-3 rounded-full bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs tracking-wide shadow-pop cursor-pointer"
          >
            <Camera className="w-4 h-4" />
            <span>Look up a food</span>
          </motion.button>
        </div>
      </div>

      {(isLoading || loadError || actionError || profileLoading || profileError) && (
        <div className="space-y-2 mb-6" aria-live="polite">
          {isLoading && (
            <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
              Loading meals and daily nutrition…
            </p>
          )}
          {loadError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              <span>{loadError}</span>
              <button type="button" onClick={onRetry} disabled={isLoading} className="font-bold underline disabled:opacity-50">
                Retry
              </button>
            </div>
          )}
          {actionError && (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {actionError}
            </p>
          )}
          {profileLoading && <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">Loading saved nutrition targets…</p>}
          {profileError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"><span>Saved targets could not be loaded: {profileError}</span><button type="button" onClick={onRetryProfile} disabled={profileLoading} className="font-bold underline disabled:opacity-50">Retry</button></div>}
        </div>
      )}

      {profileLoaded && !targetsConfigured && (
        <p role="status" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex flex-wrap items-center justify-between gap-3">
          <span>Daily nutrition targets are not configured. Enter your targets in Profile to see progress.</span>
          <button type="button" onClick={onNavigateToProfile} className="font-bold underline">Configure targets</button>
        </p>
      )}

      {/* Grid: Overview & Progress Bars */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 mb-10">
        
        {/* Left Card: Daily calories and target comparisons */}
        <div className="lg:col-span-7 bg-white rounded-3xl p-6 sm:p-8 border border-teal-100 shadow-card-soft space-y-7">
          
          {/* Calorie Headline Callout */}
          <div className="calorie-summary-card flex flex-wrap items-center justify-between gap-4 p-5 rounded-2xl border">
            <div>
              <span className="calorie-summary-label text-xs font-extrabold uppercase tracking-wider">
                Caloric Intake Today
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="calorie-summary-total text-4xl font-black font-display">
                  {totalCalories.toLocaleString()}
                </span>
                <span className="calorie-summary-target text-lg font-bold">
                  / {formatTarget('calories')} kcal
                </span>
              </div>
            </div>

            <div className="text-right">
              <span className="calorie-summary-remaining-label text-xs font-bold block">Remaining Budget</span>
              <span className="calorie-summary-remaining text-2xl font-black">
                {calProgress.configured ? formatAmount(Math.max(0, calProgress.target - totalCalories)) : '—'} <span className="text-xs font-normal">kcal</span>
              </span>
            </div>
          </div>

          {/* User Requested Progress Bars */}
          <div className="space-y-5">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Macronutrient Allocation Bars
            </h3>

            {/* Calories Bar */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-bold">
                <span className="text-slate-800 flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-teal-600" />
                  Calories (Overall)
                </span>
                <span className="text-teal-700 font-extrabold">{progressLabel(calProgress, totalCalories, 'calories', 'kcal')}</span>
              </div>
              <div className="w-full h-3.5 bg-slate-100 rounded-full overflow-hidden p-0.5">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${calPercent ?? 0}%` }}
                  transition={{ duration: 1, ease: 'easeOut' }}
                  className="h-full bg-gradient-to-r from-teal-600 to-teal-400 rounded-full shadow-sm"
                />
              </div>
            </div>

            {/* Protein Bar */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-bold">
                <span className="text-slate-800 flex items-center gap-1.5">
                  <Dumbbell className="w-4 h-4 text-emerald-600" />
                  Protein
                </span>
                <span className="text-emerald-700 font-extrabold">{progressLabel(proteinProgress, totalProtein, 'protein', 'g')}</span>
              </div>
              <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden p-0.5">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${proteinPercent ?? 0}%` }}
                  transition={{ duration: 1, delay: 0.1, ease: 'easeOut' }}
                  className="h-full bg-gradient-to-r from-emerald-600 to-teal-500 rounded-full"
                />
              </div>
            </div>

            {/* Carbs Bar */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-bold">
                <span className="text-slate-800 flex items-center gap-1.5">
                  <Wheat className="w-4 h-4 text-amber-500" />
                  Carbohydrates
                </span>
                <span className="text-amber-700 font-extrabold">{progressLabel(carbsProgress, totalCarbs, 'carbs', 'g')}</span>
              </div>
              <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden p-0.5">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${carbsPercent ?? 0}%` }}
                  transition={{ duration: 1, delay: 0.2, ease: 'easeOut' }}
                  className="h-full bg-gradient-to-r from-amber-500 to-amber-300 rounded-full"
                />
              </div>
            </div>

            {/* Fats Bar */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-bold">
                <span className="text-slate-800 flex items-center gap-1.5">
                  <Droplet className="w-4 h-4 text-orange-500" />
                  Fats
                </span>
                <span className="text-orange-700 font-extrabold">{progressLabel(fatsProgress, totalFats, 'fats', 'g')}</span>
              </div>
              <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden p-0.5">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${fatsPercent ?? 0}%` }}
                  transition={{ duration: 1, delay: 0.3, ease: 'easeOut' }}
                  className="h-full bg-gradient-to-r from-orange-500 to-amber-400 rounded-full"
                />
              </div>
            </div>

          </div>

        </div>

        {/* Right Card: Nutrition Coach Advice & Hydration */}
        <div className="lg:col-span-5 space-y-6">
          
          {/* Nutrition summary card */}
          <div className="bg-white rounded-3xl p-6 border border-teal-100 shadow-card-soft">
            <div className="flex items-center gap-2 text-teal-800 text-xs font-bold uppercase tracking-wider mb-2">
              <Sparkles className="w-4 h-4 text-teal-600" />
              <span>Daily Nutrition Summary</span>
            </div>
            <h4 className="font-black text-slate-900 text-base mb-2">
              Logged intake so far
            </h4>
            <p className="text-slate-600 text-xs leading-relaxed">
              Saved meal records contain <span className="font-bold text-slate-800">{formatAmount(totalProtein)}g protein</span>, <span className="font-bold text-slate-800">{formatAmount(totalCarbs)}g carbohydrates</span>, and <span className="font-bold text-slate-800">{formatAmount(totalFats)}g fat</span>{totalFiber !== null ? <>; <span className="font-bold text-slate-800">{formatAmount(totalFiber)}g fiber</span></> : ''}.{' '}
              {calProgress.configured
                ? <><span className="font-bold text-teal-700">{formatAmount(Math.max(0, calProgress.target - totalCalories))} kcal</span> remain against your saved calorie target.</>
                : profileLoaded ? 'Configure your targets in Profile to compare intake.' : 'Saved targets are not loaded yet.'} The backend does not generate meal recommendations.
            </p>
          </div>

          {/* Water Tracker */}
          <div className="bg-white rounded-3xl p-6 border border-teal-100 shadow-card-soft space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="hydration-icon-tile w-12 h-12 rounded-2xl flex items-center justify-center"><Droplet className="w-5 h-5" /></div>
                <div>
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Hydration Tracking</span>
                  <p className="text-xl font-black text-slate-900">{formatAmount((hydrationDay.total_ml || 0) / 1000)} L</p>
                  <p className="text-[11px] text-teal-700 font-semibold">
                    {hydrationDay.target_ml ? `of ${formatAmount(hydrationDay.target_ml / 1000)} L daily target` : 'Set a water target in Profile to track progress.'}
                  </p>
                </div>
              </div>
              {hydrationDay.target_ml && <span className="hydration-status-pill px-3 py-1 rounded-full text-xs font-bold">{hydrationDay.progress_percent}%</span>}
            </div>
            {hydrationDay.target_ml && <div className="h-2.5 w-full overflow-hidden rounded-full bg-cyan-50"><div className="h-full rounded-full bg-cyan-500 transition-all" style={{ width: `${Math.min(hydrationDay.progress_percent || 0, 100)}%` }} /></div>}
            {(hydrationLoading || hydrationError || hydrationActionError) && <div className="space-y-1" aria-live="polite">
              {hydrationLoading && <p role="status" className="text-xs text-slate-500">Loading water intake…</p>}
              {hydrationError && <p role="alert" className="text-xs text-rose-700">{hydrationError}</p>}
              {hydrationActionError && <p role="alert" className="text-xs text-rose-700">{hydrationActionError}</p>}
            </div>}
            <div className="flex flex-wrap gap-2">
              {[250, 500].map((amount) => <button key={amount} type="button" onClick={() => onAddWater?.(amount)} disabled={hydrationSaving || hydrationLoading} className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs font-bold text-cyan-900 hover:bg-cyan-100 disabled:opacity-50">+ {amount} ml</button>)}
              <form className="flex min-w-0 flex-1 gap-2" onSubmit={(event) => { event.preventDefault(); const amount = Number(customWaterMl); if (Number.isFinite(amount) && amount > 0 && amount <= 10000) { void onAddWater?.(amount).then((saved) => { if (saved) setCustomWaterMl(''); }); } }}>
                <label className="sr-only" htmlFor="custom-water-amount">Custom water amount in milliliters</label>
                <input id="custom-water-amount" type="number" min="1" max="10000" step="1" value={customWaterMl} onChange={(event) => setCustomWaterMl(event.target.value)} placeholder="Custom ml" disabled={hydrationSaving || hydrationLoading} className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs" />
                <button type="submit" disabled={!customWaterMl || hydrationSaving || hydrationLoading} className="rounded-lg bg-cyan-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Add</button>
              </form>
            </div>
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">Water intake history</h4>
              {hydrationLoading && !hydrationDay.items?.length ? <p role="status" className="text-xs text-slate-500">Loading intake history…</p> : hydrationError ? null : hydrationDay.items?.length ? hydrationDay.items.map((entry) => (
                <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-cyan-50/60 px-3 py-2 text-xs">
                  <span className="font-bold text-slate-800">{formatAmount(entry.amount_ml)} ml <span className="font-normal text-slate-500">• {new Date(entry.consumed_at).toLocaleTimeString([], { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })} UTC</span></span>
                  <div className="flex items-center gap-1">
                    {editingWaterId === entry.id ? <>
                      <label className="sr-only" htmlFor={`water-edit-${entry.id}`}>Edit water amount in milliliters</label>
                      <input id={`water-edit-${entry.id}`} type="number" min="1" max="10000" step="1" value={editingWaterAmount} onChange={(event) => setEditingWaterAmount(event.target.value)} className="w-24 rounded-md border border-cyan-200 px-2 py-1" />
                      <button type="button" disabled={hydrationSaving} onClick={async () => { const amount = Number(editingWaterAmount); if (Number.isFinite(amount) && amount > 0 && amount <= 10000 && await onUpdateWater?.(entry.id, amount)) setEditingWaterId(null); }} className="rounded-md bg-cyan-700 px-2 py-1 font-bold text-white disabled:opacity-50">Save</button>
                      <button type="button" onClick={() => setEditingWaterId(null)} className="px-1 py-1 text-slate-600">Cancel</button>
                    </> : <>
                      <button type="button" onClick={() => { setEditingWaterId(entry.id); setEditingWaterAmount(String(entry.amount_ml)); }} className="rounded-md px-2 py-1 font-bold text-cyan-800 hover:bg-cyan-100">Edit</button>
                      <button type="button" disabled={hydrationSaving} onClick={() => onDeleteWater?.(entry.id)} className="rounded-md px-2 py-1 font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50">Delete</button>
                    </>}
                  </div>
                </div>
              )) : <p className="text-xs text-slate-500">No water intake logged for {dailyDate} UTC.</p>}
            </div>
          </div>

        </div>

      </div>

      {/* NUTRITION TRENDS & ANALYTICS */}
      {(onFetchTrends || trendsData || trendsLoading || trendsError) && (
        <section aria-labelledby="nutrition-trends-title" className="nutrition-trends-section bg-white rounded-3xl p-6 sm:p-8 border border-teal-100 shadow-card-soft mb-10">
          <div className="nutrition-trends-header flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-slate-100">
            <div>
              <div className="nutrition-trends-eyebrow inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold uppercase tracking-wider mb-2">
                <TrendingUp className="w-3.5 h-3.5 text-teal-600" />
                <span>Analytics &amp; Trends</span>
              </div>
              <h3 id="nutrition-trends-title" className="nutrition-trends-title text-xl sm:text-2xl font-black font-display text-slate-900 tracking-tight">
                Nutrition Trends &amp; Averages
              </h3>
              <p className="nutrition-trends-subtitle text-xs text-slate-500 mt-0.5">
                Daily calorie and macronutrient intake trends over your selected period.
              </p>
            </div>

            <div className="trend-period-selector inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-bold" role="group" aria-label="Select trend period">
              {[
                { label: '7 Days', days: 7 },
                { label: '14 Days', days: 14 },
                { label: '30 Days', days: 30 },
              ].map(({ label, days }) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setTrendPeriod(days)}
                  className={`trend-period-button px-3 py-1.5 rounded-lg transition-all ${trendPeriod === days ? 'is-active' : ''}`}
                  aria-pressed={trendPeriod === days}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {trendsLoading && !trendsData && (
            <p role="status" className="trend-loading-state rounded-2xl border border-teal-100 bg-teal-50/40 p-6 text-center text-sm text-slate-500">
              Loading nutrition trends…
            </p>
          )}

          {trendsError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 mb-6">
              <span>{trendsError}</span>
              <button type="button" onClick={() => loadTrends(trendPeriod)} className="font-bold underline">
                Retry
              </button>
            </div>
          )}

          {trendsData && (
            <div className="space-y-6">
              {/* Daily Averages Stat Cards */}
              <div className="trend-metrics-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                <div className="trend-metric-card trend-metric-card--calories p-4 rounded-2xl border border-teal-100 bg-teal-50/40">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-teal-700 uppercase">
                    <Flame className="w-3.5 h-3.5" />
                    <span>Avg Calories</span>
                  </div>
                  <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                    {formatAmount(trendsData.averages.calories)} <span className="text-xs font-medium text-slate-500">kcal/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {calProgress.configured
                      ? `${Math.round((trendsData.averages.calories / calProgress.target) * 100)}% of target (${formatAmount(calProgress.target)})`
                      : 'No calorie target'}
                  </p>
                </div>

                <div className="trend-metric-card trend-metric-card--protein p-4 rounded-2xl border border-emerald-100 bg-emerald-50/40">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-700 uppercase">
                    <Dumbbell className="w-3.5 h-3.5" />
                    <span>Avg Protein</span>
                  </div>
                  <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                    {formatAmount(trendsData.averages.protein)} <span className="text-xs font-medium text-slate-500">g/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {proteinProgress.configured
                      ? `${Math.round((trendsData.averages.protein / proteinProgress.target) * 100)}% of target (${formatAmount(proteinProgress.target)}g)`
                      : 'Daily average'}
                  </p>
                </div>

                <div className="trend-metric-card trend-metric-card--carbs p-4 rounded-2xl border border-amber-100 bg-amber-50/40">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-amber-700 uppercase">
                    <Wheat className="w-3.5 h-3.5" />
                    <span>Avg Carbs</span>
                  </div>
                  <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                    {formatAmount(trendsData.averages.carbs)} <span className="text-xs font-medium text-slate-500">g/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {carbsProgress.configured
                      ? `${Math.round((trendsData.averages.carbs / carbsProgress.target) * 100)}% of target (${formatAmount(carbsProgress.target)}g)`
                      : 'Daily average'}
                  </p>
                </div>

                <div className="trend-metric-card trend-metric-card--fats p-4 rounded-2xl border border-orange-100 bg-orange-50/40">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-orange-700 uppercase">
                    <Droplet className="w-3.5 h-3.5" />
                    <span>Avg Fats</span>
                  </div>
                  <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                    {formatAmount(trendsData.averages.fats)} <span className="text-xs font-medium text-slate-500">g/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {fatsProgress.configured
                      ? `${Math.round((trendsData.averages.fats / fatsProgress.target) * 100)}% of target (${formatAmount(fatsProgress.target)}g)`
                      : 'Daily average'}
                  </p>
                </div>

                <div className="trend-metric-card trend-metric-card--fiber p-4 rounded-2xl border border-cyan-100 bg-cyan-50/40">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-cyan-700 uppercase">
                    <Droplet className="w-3.5 h-3.5" />
                    <span>Avg Fiber</span>
                  </div>
                  <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                    {trendsData.averages.fiber == null ? '—' : formatAmount(trendsData.averages.fiber)} <span className="text-xs font-medium text-slate-500">g/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">{trendsData.averages.fiber == null ? 'Some saved meals do not include fiber data' : 'Average across the selected days'}</p>
                </div>
              </div>

              {/* Bar Chart or Empty State */}
              {trendsData.logged_days_count === 0 ? (
                <p className="trend-empty-state p-6 text-center text-sm text-slate-500 border border-dashed border-teal-200 rounded-2xl bg-teal-50/20">
                  No meals logged in this {trendPeriod}-day period. Log meals to view your calorie trends.
                </p>
              ) : (
                <div className="trend-chart-card p-5 rounded-2xl border border-slate-100 bg-slate-50/50">
                  <div className="trend-chart-header flex items-center justify-between text-xs font-bold text-slate-600 mb-4">
                    <span className="trend-chart-heading flex items-center gap-1.5">
                      <BarChart3 className="w-4 h-4 text-teal-600" />
                      Daily Calorie Intake ({trendsData.start_date} to {trendsData.end_date})
                    </span>
                    <span className="trend-logged-count text-teal-800 font-extrabold">
                      {trendsData.logged_days_count} of {trendsData.days_count} days logged
                    </span>
                  </div>

                  {/* Accessible Chart Bars */}
                  <div className="trend-chart-viewport">
                  <div
                    role="img"
                    aria-label={`Calorie trend bar chart for the last ${trendPeriod} days`}
                    className={`trend-chart-plot flex items-end justify-between gap-1 sm:gap-2 h-44 pt-6 pb-1 border-b border-slate-200${trendPeriod === 30 ? ' trend-chart-plot--30' : trendPeriod === 14 ? ' trend-chart-plot--14' : ''}`}
                  >
                    {(() => {
                      const maxCal = Math.max(
                        calProgress.configured ? calProgress.target : 0,
                        ...trendsData.daily_trends.map((d) => d.totals.calories),
                        1000
                      );
                      return trendsData.daily_trends.map((day) => {
                        const heightPct = Math.min(Math.round((day.totals.calories / maxCal) * 100), 100);
                        const isCurrentDate = day.date === dailyDate;
                        const dateLabel = trendPeriod === 30 ? day.date.slice(8) : day.date.slice(5);
                        return (
                          <div
                            key={day.date}
                            className={`trend-chart-day flex-1 flex flex-col items-center h-full justify-end group relative${day.has_data ? ' has-data' : ' no-data'}`}
                            title={day.has_data ? `${day.date}: ${formatAmount(day.totals.calories)} kcal (${day.meal_count} meals)` : `${day.date}: No meals logged`}
                          >
                            <span className="sr-only">
                              {day.has_data ? `${day.date}: ${formatAmount(day.totals.calories)} kcal` : `${day.date}: No meals logged`}
                            </span>
                            <div className="w-full flex items-end justify-center h-full">
                              <div
                                style={{ height: `${day.has_data ? Math.max(heightPct, 6) : 2}%` }}
                                className={`trend-chart-bar w-full max-w-[28px] rounded-t-md transition-all ${day.has_data ? isCurrentDate ? 'has-data is-current' : 'has-data' : 'no-data'}`}
                              />
                            </div>
                            <span className={`trend-chart-date text-[10px] mt-2 font-bold truncate max-w-full${isCurrentDate ? ' is-current' : ''}`}>
                              {dateLabel}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                  </div>
                  <div className="trend-chart-footer flex items-center justify-between text-[11px] text-slate-400 mt-2 px-1">
                    <span>{trendsData.start_date}</span>
                    {calProgress.configured && (
                      <span className="trend-chart-target text-teal-700 font-bold">Target: {formatAmount(calProgress.target)} kcal/day</span>
                    )}
                    <span>{trendsData.end_date}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* TODAY'S MEALS TIMELINE (User Requested Format) */}
      <div className="bg-white rounded-3xl p-6 sm:p-8 border border-teal-100 shadow-card-soft">
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-xl font-black font-display text-slate-900">Today's Meals</h3>
            <p className="text-xs text-slate-500">Your saved breakfasts, lunches, snacks, and dinners for {dailyDate} UTC.</p>
          </div>

          <motion.button
            variants={popButtonVariants}
            initial="initial"
            whileHover="hover"
            whileTap="tap"
            onClick={() => { setFormError(''); setShowAddModal(true); }}
            disabled={isSavingMeal || isLoading}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-800 font-bold text-xs border border-teal-200 cursor-pointer"
          >
            <Plus className="w-4 h-4 text-teal-600" />
            <span>Log Meal Manually</span>
          </motion.button>
        </div>

        {/* Meal List */}
        <div className="space-y-3">
          {isLoading ? (
            <p role="status" className="rounded-2xl border border-teal-100 bg-teal-50/30 p-5 text-center text-sm text-slate-500">
              Retrieving saved meals…
            </p>
          ) : loadError ? (
            <p className="rounded-2xl border border-rose-100 bg-rose-50/50 p-5 text-center text-sm text-rose-700">
              Meal history is unavailable until the backend request succeeds.
            </p>
          ) : todayLog.meals.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-teal-200 bg-teal-50/20 p-5 text-center text-sm text-slate-500">
              No meals are logged for this UTC day yet. Add a meal using nutrition values from a trusted source.
            </p>
          ) : todayLog.meals.map((meal) => (
            <motion.div
              key={meal.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-4 rounded-2xl border border-teal-50 bg-teal-50/20 hover:bg-teal-50/50 transition-colors flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-center gap-4">
                {meal.photoId ? (
                  <MealPhotoThumbnail
                    photoId={meal.photoId}
                    expectedUserId={expectedUserId}
                    onRemove={onRemovePhoto}
                  />
                ) : (
                  <span className="text-2xl">{meal.icon || '🍽️'}</span>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black text-teal-800 uppercase tracking-wide">
                      {meal.slot}
                    </span>
                    <span className="text-[11px] text-slate-400">• {meal.time || 'Logged'}{meal.time ? ' UTC' : ''}</span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm sm:text-base">
                    {meal.name}
                  </h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formatAmount(meal.protein)}g Protein • {formatAmount(meal.carbs)}g Carbs • {formatAmount(meal.fats)}g Fats{meal.fiber !== null && meal.fiber !== undefined ? ` • ${formatAmount(meal.fiber)}g Fiber` : ''}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    {meal.dataSource === 'sample_preset'
                      ? 'Sample preset nutrition'
                      : meal.dataSource === 'usda_food_data_central'
                        ? `USDA FoodData Central${meal.serving?.description ? ` • ${meal.serving.description}` : ''}`
                        : meal.dataSource === 'custom_food'
                          ? 'Saved custom food'
                          : 'User-provided nutrition'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end sm:gap-4">
                <div className="text-right">
                  <span className="text-base font-black text-slate-900">{formatAmount(meal.calories)}</span>
                  <span className="text-xs text-slate-500 font-medium ml-1">kcal</span>
                </div>

                <button
                  type="button"
                  onClick={() => openMealEditor(meal.id)}
                  disabled={pendingMealId === meal.id}
                  className="inline-flex items-center gap-1 rounded-lg p-2 text-teal-700 hover:bg-teal-100 disabled:opacity-50"
                  title="View or edit meal"
                  aria-label={`View or edit ${meal.name}`}
                >
                  <SquarePen className="w-4 h-4" />
                  <span className="hidden sm:inline text-xs font-bold">View / Edit</span>
                </button>

                <div className="flex flex-wrap items-center gap-1.5">
                  <label className="sr-only" htmlFor={`reuse-slot-${meal.id}`}>Meal slot for logging {meal.name} again</label>
                  <select
                    id={`reuse-slot-${meal.id}`}
                    value={reuseSlots[meal.id] || meal.slot}
                    onChange={(event) => setReuseSlots((current) => ({ ...current, [meal.id]: event.target.value }))}
                    aria-label={`Meal slot for logging ${meal.name} again`}
                    className="max-w-[100px] rounded-lg border border-slate-200 bg-white px-2 py-2 text-[11px] font-bold text-slate-700"
                  >
                    <option>Breakfast</option><option>Lunch</option><option>Dinner</option><option>Snack</option>
                  </select>
                  <label className="sr-only" htmlFor={`reuse-time-${meal.id}`}>Date and time for logging {meal.name} again</label>
                  <input
                    id={`reuse-time-${meal.id}`}
                    type="datetime-local"
                    required
                    value={reuseTimes[meal.id] || defaultReuseTime}
                    onChange={(event) => setReuseTimes((current) => ({ ...current, [meal.id]: event.target.value }))}
                    aria-label={`Date and time for logging ${meal.name} again`}
                    className="w-[180px] rounded-lg border border-slate-200 bg-white px-2 py-2 text-[11px] font-bold text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const consumedAt = new Date(reuseTimes[meal.id] || defaultReuseTime);
                      if (Number.isNaN(consumedAt.getTime())) {
                        setReuseFormError('Choose a valid date and time before logging this meal again.');
                        return;
                      }
                      setReuseFormError('');
                      onLogAgain?.(meal.id, {
                        meal_slot: reuseSlots[meal.id] || meal.slot,
                        consumed_at: consumedAt.toISOString(),
                      });
                    }}
                    disabled={reusingMealId === meal.id || pendingMealId === meal.id}
                    className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-2.5 py-2 text-[11px] font-bold text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-50"
                    aria-label={reusingMealId === meal.id ? `Logging ${meal.name} again` : `Log ${meal.name} again`}
                  >
                    {reusingMealId === meal.id ? 'Logging…' : 'Log Again'}
                  </button>
                </div>
                {reuseFormError && <p role="alert" className="basis-full text-xs text-rose-700">{reuseFormError}</p>}

                <button
                  onClick={() => onRemoveMeal(meal.id)}
                  disabled={pendingMealId === meal.id}
                  className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                  title={pendingMealId === meal.id ? 'Removing entry' : 'Remove entry'}
                  aria-label={`Remove ${meal.name}`}
                >
                  {pendingMealId === meal.id ? '…' : <Trash2 className="w-4 h-4" />}
                </button>
              </div>
            </motion.div>
          ))}

          {/* Dinner Placeholder / Add Meal button if dinner not logged */}
          {!isLoading && !loadError && !todayLog.meals.some(m => m.slot === 'Dinner') && (
            <div className="p-4 rounded-2xl border-2 border-dashed border-teal-200 bg-teal-50/20 flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
              <div className="flex items-center gap-3">
                <span className="text-2xl">🌙</span>
                <div>
                  <span className="text-xs font-black text-teal-800 uppercase tracking-wide">
                    Dinner
                  </span>
                  <h4 className="font-bold text-slate-700 text-sm">Not logged yet</h4>
                </div>
              </div>

              <motion.button
                variants={popButtonVariants}
                initial="initial"
                whileHover="hover"
                whileTap="tap"
                onClick={() => { setFormError(''); setShowAddModal(true); }}
                className="self-end px-4 py-2 rounded-xl bg-teal-600 text-white text-xs font-bold shadow-sm sm:self-auto"
              >
                + Add Dinner
              </motion.button>
            </div>
          )}
        </div>
      </div>

      {/* Inline Quick Add Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white rounded-3xl p-6 sm:p-8 max-h-[90vh] max-w-md w-full overflow-y-auto shadow-2xl border border-teal-100"
          >
            <h3 className="text-xl font-black text-slate-900 mb-4">Log Meal Entry</h3>
            
            <form onSubmit={handleQuickAdd} className="space-y-4">
              <p className="text-xs leading-relaxed text-slate-500">
                Enter nutrition values from a trusted source. NutriAI does not estimate these values in this form.
              </p>
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Meal Name</label>
                <input
                  type="text"
                  required
                  value={quickMealName}
                  onChange={(e) => setQuickMealName(e.target.value)}
                  maxLength={120}
                  placeholder="e.g. Mixed Dal with 2 Rotis"
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm font-medium"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Meal Slot</label>
                  <select
                    value={quickMealSlot}
                    onChange={(e) => setQuickMealSlot(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm font-medium"
                  >
                    <option value="Breakfast">Breakfast 🌅</option>
                    <option value="Lunch">Lunch ☀️</option>
                    <option value="Dinner">Dinner 🌙</option>
                    <option value="Snack">Snack 🍎</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Calories (kcal) *</label>
                  <input
                    type="number"
                    required
                    min="0"
                    max="100000"
                    step="any"
                    value={quickMealNutrition.calories}
                    onChange={(e) => setQuickMealNutrition({ ...quickMealNutrition, calories: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm font-medium"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {[
                  { key: 'protein', label: 'Protein (g)', max: '10000' },
                  { key: 'carbs', label: 'Carbohydrates (g)', max: '10000' },
                  { key: 'fats', label: 'Fats (g)', max: '10000' },
                ].map(({ key, label, max }) => (
                  <div key={key}>
                    <label className="block text-xs font-bold text-slate-600 uppercase mb-1">{label} *</label>
                    <input
                      type="number"
                      required
                      min="0"
                      max={max}
                      step="any"
                      value={quickMealNutrition[key]}
                      onChange={(e) => setQuickMealNutrition({ ...quickMealNutrition, [key]: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm font-medium"
                    />
                  </div>
                ))}
              </div>

              {formError && <p role="alert" className="text-xs text-rose-700">{formError}</p>}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="w-1/2 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingMeal}
                  className="w-1/2 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-sm disabled:cursor-wait disabled:opacity-60"
                >
                  {isSavingMeal ? 'Saving…' : 'Save Entry'}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}

      {editingMealId && (editingMeal ? (
        <Suspense fallback={<p className="sr-only" role="status">Loading meal editor…</p>}>
        <MealEditDialog
          key={editingMeal.id}
          meal={editingMeal}
          onClose={closeMealEditor}
          onSave={onUpdateMeal}
        />
        </Suspense>
      ) : (
        <div className="fixed inset-0 z-[70] bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="meal-details-loading-title" className="w-full max-w-md rounded-3xl border border-teal-100 bg-white p-6 shadow-2xl">
            <h2 id="meal-details-loading-title" className="text-lg font-black text-slate-900">Saved meal details</h2>
            {isLoadingMeal && <p role="status" className="mt-3 text-sm text-slate-600">Loading meal details…</p>}
            {mealDetailError && (
              <div className="mt-3 space-y-4">
                <p role="alert" className="text-sm text-rose-700">{mealDetailError}</p>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={closeMealEditor} className="rounded-full border border-slate-200 px-4 py-2 text-sm font-bold text-slate-600">Close</button>
                  <button type="button" onClick={() => openMealEditor(editingMealId)} className="rounded-full bg-teal-600 px-4 py-2 text-sm font-bold text-white">Retry</button>
                </div>
              </div>
            )}
          </section>
        </div>
      ))}

    </div>
  );
}
