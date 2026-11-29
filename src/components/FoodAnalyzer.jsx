import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  Image as ImageIcon,
  Info,
  Heart,
  Keyboard,
  RefreshCw,
  Search,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import { popButtonVariants } from '../animations/motionVariants';
import {
  buildFoodLookupRequest,
  buildFoodSuggestionLookup,
  executeFoodLookupRequest,
  formatFoodLookupError,
  getFoodMatchChoices,
} from '../utils/foodLookup';
import {
  getActiveFoodSuggestion,
  nextFoodSuggestionIndex,
  scheduleFoodAutocomplete,
} from '../utils/foodAutocomplete';
import { FOOD_IMAGE_MAX_BYTES, validateFoodImageFile } from '../utils/foodImage';

const AgenticFoodWorkflow = lazy(() => import('./AgenticFoodWorkflow'));
const AGENTIC_AI_ENABLED = import.meta.env.VITE_AGENTIC_ENABLED === 'true';

const SUPPORTED_SAMPLE_FOODS = [
  { id: 'paneer-rice', name: 'Paneer Rice Bowl' },
  { id: 'masala-dosa', name: 'Crispy Masala Dosa with Sambar' },
  { id: 'dal-tadka', name: 'Yellow Dal Tadka & Brown Rice' },
  { id: 'chicken-tikka-bowl', name: 'Grilled Chicken Tikka Quinoa Bowl' },
  { id: 'palak-paneer', name: 'Palak Paneer with Multigrain Roti' },
  { id: 'fruit-acai-bowl', name: 'Tropical Fruit & Greek Yogurt Platter' },
];

export default function FoodAnalyzer({
  onAnalysisComplete,
  onAnalyzeFood,
  onSearchFoods,
  onUploadPhoto,
  onDeletePhoto,
  onRecognizeFoodImage,
  onFetchAgenticWorkflow,
  onConfirmAgenticWorkflow,
  onAnswerAgenticClarification,
  onRetryAgenticWorkflow,
  onFetchAgenticRecommendations,
  isAuthenticated = false,
  onRequireAuth,
  customFoods = [],
  favorites = [],
  savedFoodsLoading = false,
  savedFoodsError = '',
  isSavingCustomFood = false,
  onCreateCustomFood,
  onDeleteCustomFood,
  onToggleFavoriteFood,
  onLogCustomFood,
  onLogFavorite,
}) {
  const [activeMode, setActiveMode] = useState('manual');
  const [foodName, setFoodName] = useState('');
  const [selectedSamplePresetId, setSelectedSamplePresetId] = useState(null);
  const [customImage, setCustomImage] = useState('');
  const [fileName, setFileName] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadedPhoto, setUploadedPhoto] = useState(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [isRemovingPhoto, setIsRemovingPhoto] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [isSearchingSuggestions, setIsSearchingSuggestions] = useState(false);
  const [suggestionError, setSuggestionError] = useState('');
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [error, setError] = useState('');
  const [savedFoodError, setSavedFoodError] = useState('');
  const [savedMealSlot, setSavedMealSlot] = useState('Lunch');
  const [pendingSavedFoodId, setPendingSavedFoodId] = useState(null);
  const [customFoodForm, setCustomFoodForm] = useState({
    name: '', description: '', serving_size: '100', serving_unit: 'g',
    calories: '', protein: '', carbs: '', fats: '', fiber: '',
    sodium_mg: '', potassium_mg: '', calcium_mg: '', iron_mg: '',
    vitamin_a_mcg: '', vitamin_c_mg: '',
  });
  const [pendingSelection, setPendingSelection] = useState(null);
  const maxImageSizeMb = Number((FOOD_IMAGE_MAX_BYTES / (1024 * 1024)).toFixed(2));
  const fileInputRef = useRef(null);
  const requestVersionRef = useRef(0);
  const requestControllerRef = useRef(null);
  const autocompleteCleanupRef = useRef(null);
  const autocompleteContainerRef = useRef(null);

  const cancelAutocomplete = () => {
    autocompleteCleanupRef.current?.();
    autocompleteCleanupRef.current = null;
    setSuggestions([]);
    setSuggestionsOpen(false);
    setIsSearchingSuggestions(false);
    setSuggestionError('');
    setActiveSuggestionIndex(-1);
  };

  const cancelLookup = () => {
    cancelAutocomplete();
    requestVersionRef.current += 1;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    setPendingSelection(null);
    setIsLoading(false);
  };

  useEffect(() => () => {
    requestVersionRef.current += 1;
    requestControllerRef.current?.abort();
    autocompleteCleanupRef.current?.();
  }, []);

  useEffect(() => {
    const query = foodName.trim();
    if (activeMode !== 'manual' || selectedSamplePresetId || query.length < 2 || !onSearchFoods) {
      return undefined;
    }

    const cleanup = scheduleFoodAutocomplete(query, onSearchFoods, {
      onLoadingChange: setIsSearchingSuggestions,
      onResults: (result) => {
        const items = Array.isArray(result) ? result : result?.items;
        setSuggestions(Array.isArray(items) ? items : []);
        setSuggestionsOpen(true);
      },
      onError: (requestError) => {
        setSuggestionError(formatFoodLookupError(requestError, query));
        setSuggestionsOpen(true);
      },
    });
    autocompleteCleanupRef.current = cleanup;
    return () => {
      cleanup();
      if (autocompleteCleanupRef.current === cleanup) autocompleteCleanupRef.current = null;
    };
  }, [activeMode, foodName, onSearchFoods, selectedSamplePresetId]);

  useEffect(() => {
    const closeWhenOutside = (event) => {
      if (!autocompleteContainerRef.current?.contains(event.target)) cancelAutocomplete();
    };
    document.addEventListener('pointerdown', closeWhenOutside);
    return () => document.removeEventListener('pointerdown', closeWhenOutside);
  }, []);

  const handleFileUpload = async (event) => {
    const input = event.currentTarget;
    const file = event.target.files?.[0];
    input.value = '';
    if (!file) return;
    const validationError = validateFoodImageFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    if (uploadedPhoto?.id) {
      if (!onDeletePhoto) {
        setError('Remove the uploaded image before choosing another one.');
        return;
      }
      setIsRemovingPhoto(true);
      try {
        const removed = await onDeletePhoto(uploadedPhoto.id);
        if (!removed) return;
        setUploadedPhoto(null);
      } catch (deleteError) {
        setError(deleteError instanceof Error ? deleteError.message : 'The previous image could not be removed.');
        return;
      } finally {
        setIsRemovingPhoto(false);
      }
    }

    setError('');
    setSelectedFile(file);
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (loadEvent) => setCustomImage(loadEvent.target?.result || '');
    reader.onerror = () => setError('The selected image could not be previewed.');
    reader.readAsDataURL(file);
  };

  const handleUploadSelectedPhoto = async () => {
    if (!selectedFile) {
      setError('Choose an image before uploading.');
      return;
    }
    if (!isAuthenticated) {
      onRequireAuth?.();
      return;
    }
    if (!onUploadPhoto) {
      setError('Image upload is unavailable. Please try again later.');
      return;
    }

    setError('');
    setIsUploadingPhoto(true);
    try {
      const uploaded = await onUploadPhoto(selectedFile);
      setUploadedPhoto(uploaded);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'The image could not be uploaded.');
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  const handleRemoveUploadedPhoto = async () => {
    if (!uploadedPhoto?.id || !onDeletePhoto) return;
    setError('');
    setIsRemovingPhoto(true);
    try {
      const removed = await onDeletePhoto(uploadedPhoto.id);
      if (removed) setUploadedPhoto(null);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The uploaded image could not be removed.');
    } finally {
      setIsRemovingPhoto(false);
    }
  };

  const includeUploadedPhoto = (result) => (
    uploadedPhoto?.id ? { ...result, photo_id: uploadedPhoto.id } : result
  );

  const updateCustomFoodField = (field, value) => {
    setCustomFoodForm((current) => ({ ...current, [field]: value }));
    setSavedFoodError('');
  };

  const handleCreateCustomFood = async (event) => {
    event.preventDefault();
    if (!isAuthenticated) {
      onRequireAuth?.();
      return;
    }
    const required = ['calories', 'protein', 'carbs', 'fats', 'fiber'];
    const numbers = Object.fromEntries(required.map((field) => [field, Number(customFoodForm[field])]));
    const servingSize = Number(customFoodForm.serving_size);
    if (!customFoodForm.name.trim() || !customFoodForm.serving_unit.trim()) {
      setSavedFoodError('Enter a food name, serving size, and serving unit.');
      return;
    }
    if (!Number.isFinite(servingSize) || servingSize <= 0
      || required.some((field) => customFoodForm[field] === '' || !Number.isFinite(numbers[field]) || numbers[field] < 0)) {
      setSavedFoodError('Serving size must be positive and nutrition values must be non-negative numbers.');
      return;
    }
    const micronutrients = Object.fromEntries(
      ['sodium_mg', 'potassium_mg', 'calcium_mg', 'iron_mg', 'vitamin_a_mcg', 'vitamin_c_mg']
        .filter((field) => customFoodForm[field] !== '')
        .map((field) => [field, Number(customFoodForm[field])]),
    );
    if (Object.values(micronutrients).some((value) => !Number.isFinite(value) || value < 0)) {
      setSavedFoodError('Optional micronutrients must be non-negative numbers.');
      return;
    }
    const saved = await onCreateCustomFood?.({
      name: customFoodForm.name.trim(),
      description: customFoodForm.description.trim() || null,
      serving_size: servingSize,
      serving_unit: customFoodForm.serving_unit.trim(),
      nutrition: { ...numbers, micronutrients: Object.keys(micronutrients).length ? micronutrients : null },
    });
    if (saved) {
      setCustomFoodForm({
        name: '', description: '', serving_size: '100', serving_unit: 'g',
        calories: '', protein: '', carbs: '', fats: '', fiber: '',
        sodium_mg: '', potassium_mg: '', calcium_mg: '', iron_mg: '',
        vitamin_a_mcg: '', vitamin_c_mg: '',
      });
      setSavedFoodError('');
    }
  };

  const handleLogSavedFood = async (foodId, favoriteId = null) => {
    if (!isAuthenticated) {
      onRequireAuth?.();
      return;
    }
    setSavedFoodError('');
    setPendingSavedFoodId(favoriteId || foodId);
    try {
      const saved = favoriteId
        ? await onLogFavorite?.(favoriteId, savedMealSlot)
        : await onLogCustomFood?.(foodId, savedMealSlot);
      if (!saved) setSavedFoodError('This food could not be added to your meal log. Try again.');
    } catch (logError) {
      setSavedFoodError(logError instanceof Error ? logError.message : 'This food could not be added to your meal log.');
    } finally {
      setPendingSavedFoodId(null);
    }
  };

  const handleToggleSavedFavorite = async (foodRequest, pendingId) => {
    if (!isAuthenticated) {
      onRequireAuth?.();
      return;
    }
    setSavedFoodError('');
    setPendingSavedFoodId(pendingId);
    try {
      const changed = await onToggleFavoriteFood?.(foodRequest);
      if (!changed) setSavedFoodError('Favorites could not be updated. Try again.');
    } catch (toggleError) {
      setSavedFoodError(toggleError instanceof Error ? toggleError.message : 'Favorites could not be updated.');
    } finally {
      setPendingSavedFoodId(null);
    }
  };

  const runLookup = async (lookup, errorFoodName, { showMatches = false } = {}) => {
    if (requestControllerRef.current) return;
    setError('');
    const controller = new AbortController();
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    requestControllerRef.current = controller;
    try {
      const result = await executeFoodLookupRequest(lookup, onAnalyzeFood, {
        signal: controller.signal,
        onLoadingChange: setIsLoading,
        isCurrent: () => requestVersion === requestVersionRef.current,
      });
      if (requestVersion !== requestVersionRef.current) return;
      const matches = getFoodMatchChoices(result);
      if (showMatches && matches.length > 1) {
        setPendingSelection({ result, matches });
      } else {
        setPendingSelection(null);
        onAnalysisComplete(includeUploadedPhoto(result));
      }
    } catch (requestError) {
      if (requestVersion !== requestVersionRef.current || requestError?.name === 'AbortError') return;
      setError(formatFoodLookupError(requestError, errorFoodName));
    } finally {
      if (requestVersion === requestVersionRef.current) {
        requestControllerRef.current = null;
      }
    }
  };

  const handleAnalyze = async (event) => {
    event.preventDefault();
    const selectedPreset = SUPPORTED_SAMPLE_FOODS.find((preset) => (
      preset.id === selectedSamplePresetId && preset.name === foodName.trim()
    ));
    cancelAutocomplete();
    const lookup = selectedPreset
      ? { preset_id: selectedPreset.id }
      : buildFoodLookupRequest(foodName);
    if (!lookup) {
      setError('Enter a food name to look up in USDA FoodData Central.');
      return;
    }

    const normalizedName = selectedPreset?.name || lookup.food_name;
    setPendingSelection(null);
    setSelectedSamplePresetId(null);
    await runLookup(lookup, normalizedName, { showMatches: true });
  };

  const handleSelectSuggestion = async (suggestion) => {
    if (!suggestion || isLoading) return;
    const normalizedName = foodName.trim();
    cancelAutocomplete();
    setSelectedSamplePresetId(null);
    setPendingSelection(null);
    setError('');
    const lookup = buildFoodSuggestionLookup(normalizedName, suggestion);
    if (!lookup) return;
    await runLookup(
      lookup,
      normalizedName,
    );
  };

  const handleFoodNameKeyDown = (event) => {
    if (event.key === 'Escape' && suggestionsOpen) {
      event.preventDefault();
      cancelAutocomplete();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!suggestionsOpen || suggestions.length === 0) return;
      event.preventDefault();
      setActiveSuggestionIndex((current) => (
        nextFoodSuggestionIndex(current, event.key, suggestions.length)
      ));
      return;
    }
    if (event.key === 'Enter' && suggestionsOpen) {
      const activeSuggestion = getActiveFoodSuggestion(suggestions, activeSuggestionIndex);
      if (activeSuggestion) {
        event.preventDefault();
        void handleSelectSuggestion(activeSuggestion);
      }
    }
  };

  const handleSelectMatch = async (match) => {
    if (!pendingSelection || isLoading) return;
    const selectedId = Number(match.fdc_id);
    if (selectedId === Number(pendingSelection.result.fdc_id)) {
      setPendingSelection(null);
      onAnalysisComplete(includeUploadedPhoto(pendingSelection.result));
      return;
    }

    const normalizedName = foodName.trim();
    await runLookup(
      { food_name: normalizedName, fdc_id: selectedId },
      normalizedName,
    );
  };

  return (
    <div className="food-analyzer max-w-6xl mx-auto px-4 sm:px-6 py-10">
      <div className="text-center max-w-2xl mx-auto mb-10">
        <div className="food-analyzer-kicker inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold uppercase tracking-wider mb-3">
          <Sparkles className="w-3.5 h-3.5 text-teal-600" />
          <span>USDA FoodData Central Lookup</span>
        </div>
        <h2 className="food-analyzer-title text-3xl sm:text-4xl font-black font-display text-slate-900 tracking-tight">
          Analyze Your Meal
        </h2>
        <p className="food-analyzer-description text-slate-600 mt-2 text-base">
          Look up a food name in USDA FoodData Central. The sample preset buttons remain available as clearly labeled demo data.
        </p>
      </div>

      <div className="flex justify-center mb-8">
        <div className="food-analyzer-mode-switch inline-flex p-1.5 rounded-2xl bg-slate-100/90 border border-slate-200 shadow-inner">
          {[
            { id: 'upload', label: 'Upload Image', Icon: UploadCloud },
            { id: 'manual', label: 'Enter Food Manually', Icon: Keyboard },
          ].map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                cancelLookup();
                setActiveMode(id);
                setError('');
                const shouldSearch = id === 'manual'
                  && !selectedSamplePresetId
                  && foodName.trim().length >= 2
                  && Boolean(onSearchFoods);
                setSuggestionsOpen(shouldSearch);
                setIsSearchingSuggestions(shouldSearch);
                setSuggestionError('');
                setActiveSuggestionIndex(-1);
              }}
              className={"food-analyzer-mode-button flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all duration-200 " + (activeMode === id ? 'bg-teal-600 text-white shadow-md' : 'text-slate-600 hover:text-teal-700 hover:bg-white/60')}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="food-analyzer-workspace grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="food-analyzer-panel food-analyzer-input-panel lg:col-span-7 bg-white rounded-3xl p-6 sm:p-8 border border-teal-100 shadow-card-soft">
          {activeMode === 'upload' && (
            <div className="space-y-5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="food-analyzer-dropzone relative border-2 border-dashed border-teal-200 hover:border-teal-500 rounded-2xl p-8 sm:p-12 text-center bg-teal-50/25 hover:bg-teal-50/60 transition-all cursor-pointer group"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <div className="food-analyzer-upload-icon w-16 h-16 mx-auto mb-4 rounded-2xl bg-teal-100/70 text-teal-700 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <UploadCloud className="w-8 h-8 stroke-[2]" />
                </div>
                <h4 className="font-bold text-slate-800 text-base mb-1">
                  {fileName || 'Choose a meal photo'}
                </h4>
                <p className="text-xs text-slate-500">JPEG, PNG, or WEBP. Maximum {maxImageSizeMb} MB. Choose an image, then upload it privately.</p>
              </button>
              {selectedFile && !uploadedPhoto && (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-2xl border border-teal-100 bg-white px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-800">{fileName}</p>
                    <p className="mt-0.5 text-xs text-slate-500">Ready to upload to your private food image storage.</p>
                  </div>
                  {isAuthenticated ? (
                    <button
                      type="button"
                      onClick={handleUploadSelectedPhoto}
                      disabled={isUploadingPhoto || isRemovingPhoto}
                      className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-teal-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-teal-800 disabled:cursor-wait disabled:opacity-60"
                    >
                      {isUploadingPhoto
                        ? <><RefreshCw className="h-4 w-4 animate-spin" /><span>Uploading…</span></>
                        : <><UploadCloud className="h-4 w-4" /><span>Upload image</span></>}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onRequireAuth}
                      className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-teal-200 bg-teal-50 px-5 py-2.5 text-sm font-bold text-teal-800 hover:bg-teal-100"
                    >
                      Sign in to upload
                    </button>
                  )}
                </div>
              )}
              {uploadedPhoto && (
                <div className="flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <p role="status" className="text-sm font-semibold text-emerald-900">
                    Image uploaded privately. It will be attached when you log this meal.
                  </p>
                  <button
                    type="button"
                    onClick={handleRemoveUploadedPhoto}
                    disabled={isRemovingPhoto || isUploadingPhoto}
                    className="shrink-0 rounded-full border border-emerald-300 bg-white px-4 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:cursor-wait disabled:opacity-60"
                  >
                    {isRemovingPhoto ? 'Removing…' : 'Remove uploaded image'}
                  </button>
                </div>
              )}
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-center text-xs font-semibold text-slate-600">
                Uploaded photos are stored privately and can be attached to meals. Food recognition is currently unavailable; use the food-name lookup or manual entry to retrieve nutrition information.
              </div>
            </div>
          )}

          {activeMode === 'manual' && (
            <form id="food-name-lookup-form" onSubmit={handleAnalyze} className="space-y-5">
              <div className="flex flex-col gap-3 sm:flex-row">
                <div ref={autocompleteContainerRef} className="relative min-w-0 flex-1">
                  <Search className="w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={foodName}
                    onChange={(event) => {
                      cancelLookup();
                      const value = event.target.value;
                      setFoodName(value);
                      setSelectedSamplePresetId(null);
                      setError('');
                      const shouldSearch = value.trim().length >= 2 && Boolean(onSearchFoods);
                      setSuggestionsOpen(shouldSearch);
                      setIsSearchingSuggestions(shouldSearch);
                      setSuggestionError('');
                      setActiveSuggestionIndex(-1);
                    }}
                    onKeyDown={handleFoodNameKeyDown}
                    placeholder="Enter a food name"
                    maxLength={120}
                    className="w-full pl-12 pr-4 py-3.5 rounded-2xl bg-slate-50 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:bg-white text-sm font-medium transition-all"
                    aria-label="Food name"
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={suggestionsOpen && foodName.trim().length >= 2}
                    aria-controls="food-name-suggestions"
                    aria-activedescendant={
                      getActiveFoodSuggestion(suggestions, activeSuggestionIndex)
                        ? `food-suggestion-${getActiveFoodSuggestion(suggestions, activeSuggestionIndex).fdc_id}`
                        : undefined
                    }
                  />
                  {suggestionsOpen && foodName.trim().length >= 2 && (
                    <div
                      id="food-name-suggestions"
                      role="listbox"
                      aria-label="USDA food suggestions"
                      className="absolute inset-x-0 top-full z-40 mt-2 max-h-72 overflow-y-auto rounded-2xl border border-purple-300 bg-[#21172f] p-2 shadow-xl"
                    >
                      {isSearchingSuggestions ? (
                        <p role="status" className="px-3 py-3 text-sm font-medium text-slate-200">Searching USDA foods…</p>
                      ) : suggestionError ? (
                        <p role="alert" className="px-3 py-3 text-sm text-rose-300">{suggestionError}</p>
                      ) : suggestions.length === 0 ? (
                        <p className="px-3 py-3 text-sm text-slate-300">No matching USDA foods found.</p>
                      ) : (
                        suggestions.map((suggestion, index) => (
                          <button
                            type="button"
                            role="option"
                            aria-selected={index === activeSuggestionIndex}
                            id={`food-suggestion-${suggestion.fdc_id}`}
                            key={suggestion.fdc_id}
                            onMouseEnter={() => setActiveSuggestionIndex(index)}
                            onClick={() => { void handleSelectSuggestion(suggestion); }}
                            disabled={isLoading}
                            className={`w-full rounded-xl px-3 py-2.5 text-left transition-colors ${index === activeSuggestionIndex ? 'bg-purple-800 text-white ring-1 ring-inset ring-purple-400' : 'text-purple-50 hover:bg-white/10'} disabled:opacity-60`}
                          >
                            <span className="block text-sm font-semibold">{suggestion.name}</span>
                            <span className="mt-0.5 block text-[11px] text-purple-200">{suggestion.category || 'USDA FoodData Central'}</span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
                <motion.button
                  variants={popButtonVariants}
                  initial="initial"
                  whileHover="hover"
                  whileTap="tap"
                  type="submit"
                  disabled={isLoading || !foodName.trim()}
                  className="inline-flex min-h-[52px] w-full shrink-0 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-teal-600 via-teal-500 to-teal-700 px-5 text-sm font-black text-white shadow-pop transition-opacity sm:w-auto disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isLoading
                    ? <><RefreshCw className="h-4 w-4 animate-spin" /><span>Searching…</span></>
                    : <><Search className="h-4 w-4" /><span>Search</span></>}
                </motion.button>
              </div>
              <div className="rounded-2xl border border-teal-100 bg-teal-50/40 p-4">
                <p className="text-xs font-bold uppercase tracking-wider text-teal-800 mb-2">Sample preset foods</p>
                <div className="flex flex-wrap gap-2">
                  {SUPPORTED_SAMPLE_FOODS.map((preset) => (
                    <button
                      type="button"
                      key={preset.id}
                      onClick={() => {
                        cancelLookup();
                        setFoodName(preset.name);
                        setSelectedSamplePresetId(preset.id);
                        setError('');
                      }}
                      className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${selectedSamplePresetId === preset.id ? 'border-teal-600 bg-teal-600 text-white' : 'border-teal-200 bg-white text-teal-800 hover:bg-teal-50'}`}
                    >
                      {selectedSamplePresetId === preset.id && <Check className="inline w-3 h-3 mr-1" />}{preset.name}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-xs text-slate-500">Search typed food names in USDA FoodData Central. Sample preset buttons use clearly labeled demonstration values.</p>
            </form>
          )}

          {pendingSelection && (
            <section aria-label="Matching USDA foods" className="mt-5 rounded-2xl border border-teal-100 bg-teal-50/40 p-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-teal-800">Choose a USDA food match</h3>
              <p className="mt-1 mb-3 text-xs text-slate-600">Select the food entry that best matches what you ate. Nutrition and serving details load for your selection.</p>
              <div className="space-y-2">
                {pendingSelection.matches.map((match) => (
                  <button
                    type="button"
                    key={match.fdc_id}
                    onClick={() => handleSelectMatch(match)}
                    disabled={isLoading}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-teal-200 bg-white px-3 py-2.5 text-left transition-colors hover:border-teal-500 hover:bg-teal-50 disabled:cursor-wait disabled:opacity-60"
                  >
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-semibold text-slate-800">{match.name}</span>
                      <span className="mt-0.5 block text-[11px] text-slate-500">{match.category || 'USDA FoodData Central'}</span>
                    </span>
                    <span className="shrink-0 text-xs font-bold text-teal-700">Select</span>
                  </button>
                ))}
              </div>
              {isLoading && <p role="status" className="mt-3 text-xs font-semibold text-teal-800">Loading nutrition for the selected food…</p>}
            </section>
          )}

          {error && (
            <div role="alert" className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 flex gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="food-analyzer-panel food-analyzer-preview-panel lg:col-span-5 bg-white rounded-3xl p-6 sm:p-8 border border-teal-100 shadow-card-soft space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <span className="text-[11px] font-bold text-teal-700 uppercase tracking-wider">Preview Window</span>
              <h3 className="text-lg font-black text-slate-900">{activeMode === 'manual' ? (foodName.trim() || (uploadedPhoto ? fileName : 'Food name')) : fileName || 'No image selected'}</h3>
            </div>
            <div className="px-2.5 py-1 rounded-full bg-teal-50 text-teal-700 text-xs font-bold border border-teal-200">{uploadedPhoto ? 'Uploaded privately' : activeMode === 'manual' ? 'Name lookup' : 'Local preview'}</div>
          </div>

          <div className="food-analyzer-preview-frame relative aspect-[4/3] rounded-2xl overflow-hidden border border-teal-200/80 shadow-md bg-slate-900 flex items-center justify-center">
            {customImage ? (
              <img src={customImage} alt={uploadedPhoto ? 'Uploaded food photo preview' : 'Selected food photo preview'} className="w-full h-full object-cover" />
            ) : (
              <div className="text-center text-slate-300 p-6">
                <ImageIcon className="w-12 h-12 mx-auto mb-3 text-teal-300" />
                <p className="text-sm font-semibold">No food image is analyzed</p>
                <p className="text-xs text-slate-400 mt-1">Nutrition comes from a USDA lookup or a labeled sample preset.</p>
              </div>
            )}
          </div>

          <div className="p-3.5 rounded-2xl bg-teal-50/60 border border-teal-100 flex items-start gap-3 text-xs text-teal-900">
            <Info className="w-4 h-4 text-teal-600 shrink-0" />
            <p>{uploadedPhoto ? 'This private image can be attached to the meal you log. Nutrition lookup still uses the food name.' : 'Choose a food name for nutrition lookup. You can upload a selected photo privately and attach it when logging a meal.'}</p>
          </div>

        </div>
      </div>

      {AGENTIC_AI_ENABLED && activeMode === 'upload' && (
        <Suspense fallback={<p className="mt-5 text-center text-sm font-semibold text-teal-800" role="status">Loading image analysis…</p>}>
        <AgenticFoodWorkflow
          key={uploadedPhoto?.id || 'no-photo'}
          photo={uploadedPhoto}
          isAuthenticated={isAuthenticated}
          onRequireAuth={onRequireAuth}
          onRecognize={onRecognizeFoodImage}
          onFetchWorkflow={onFetchAgenticWorkflow}
          onConfirm={onConfirmAgenticWorkflow}
          onClarification={onAnswerAgenticClarification}
          onRetry={onRetryAgenticWorkflow}
          onRecommendations={onFetchAgenticRecommendations}
        />
        </Suspense>
      )}

      <section aria-labelledby="saved-foods-title" className="mt-8 rounded-3xl border border-teal-100 bg-white p-5 shadow-card-soft sm:p-7">
        <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Your library</span>
            <h3 id="saved-foods-title" className="mt-1 text-xl font-black text-slate-900">Custom foods & favorites</h3>
            <p className="mt-1 text-sm text-slate-500">Save foods once, then add them to your meal log whenever you need them.</p>
          </div>
          <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
            Log to
            <select value={savedMealSlot} onChange={(event) => setSavedMealSlot(event.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
              <option>Breakfast</option><option>Lunch</option><option>Dinner</option><option>Snack</option>
            </select>
          </label>
        </div>

        {!isAuthenticated ? (
          <div className="rounded-2xl border border-teal-100 bg-teal-50/60 p-5 text-center">
            <p className="text-sm font-semibold text-teal-900">Sign in to create custom foods and keep a private favorites list.</p>
            <button type="button" onClick={onRequireAuth} className="mt-3 rounded-full bg-teal-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-teal-800">Sign in to save foods</button>
          </div>
        ) : (
          <>
            {(savedFoodsLoading || savedFoodsError || savedFoodError) && (
              <div className="mb-4 space-y-2" aria-live="polite">
                {savedFoodsLoading && <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">Loading your saved foods…</p>}
                {(savedFoodsError || savedFoodError) && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{savedFoodError || savedFoodsError}</p>}
              </div>
            )}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="space-y-4">
                <form onSubmit={handleCreateCustomFood} className="rounded-2xl border border-teal-100 bg-teal-50/40 p-4 sm:p-5">
                  <h4 className="mb-4 flex items-center gap-2 text-sm font-black text-slate-900"><BookmarkPlus className="h-4 w-4 text-teal-700" />Create a custom food</h4>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="text-xs font-bold text-slate-600 sm:col-span-2">Food name
                      <input required maxLength={120} value={customFoodForm.name} onChange={(event) => updateCustomFoodField('name', event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium" placeholder="e.g. Homemade lentil soup" />
                    </label>
                    <label className="text-xs font-bold text-slate-600">Serving size
                      <input required type="number" min="0.01" step="any" value={customFoodForm.serving_size} onChange={(event) => updateCustomFoodField('serving_size', event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium" />
                    </label>
                    <label className="text-xs font-bold text-slate-600">Unit
                      <input required maxLength={24} value={customFoodForm.serving_unit} onChange={(event) => updateCustomFoodField('serving_unit', event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium" placeholder="g, cup, piece" />
                    </label>
                    {[
                      ['calories', 'Calories (kcal)'], ['protein', 'Protein (g)'],
                      ['carbs', 'Carbohydrates (g)'], ['fats', 'Fat (g)'], ['fiber', 'Fiber (g)'],
                    ].map(([field, label]) => (
                      <label key={field} className="text-xs font-bold text-slate-600">{label}
                        <input required type="number" min="0" step="any" value={customFoodForm[field]} onChange={(event) => updateCustomFoodField(field, event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium" />
                      </label>
                    ))}
                    <label className="text-xs font-bold text-slate-600 sm:col-span-2">Description (optional)
                      <input maxLength={500} value={customFoodForm.description} onChange={(event) => updateCustomFoodField('description', event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium" />
                    </label>
                  </div>
                  <details className="mt-3 rounded-xl border border-teal-100 bg-white px-3 py-2.5">
                    <summary className="cursor-pointer text-xs font-bold text-teal-800">Optional micronutrients</summary>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      {[
                        ['sodium_mg', 'Sodium (mg)'], ['potassium_mg', 'Potassium (mg)'],
                        ['calcium_mg', 'Calcium (mg)'], ['iron_mg', 'Iron (mg)'],
                        ['vitamin_a_mcg', 'Vitamin A (mcg)'], ['vitamin_c_mg', 'Vitamin C (mg)'],
                      ].map(([field, label]) => (
                        <label key={field} className="text-[11px] font-bold text-slate-600">{label}
                          <input type="number" min="0" step="any" value={customFoodForm[field]} onChange={(event) => updateCustomFoodField(field, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm font-medium" />
                        </label>
                      ))}
                    </div>
                  </details>
                  <button type="submit" disabled={isSavingCustomFood} className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-teal-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-60">
                    {isSavingCustomFood ? <><RefreshCw className="h-4 w-4 animate-spin" />Saving food…</> : 'Save custom food'}
                  </button>
                </form>

                <div className="rounded-2xl border border-slate-100 bg-slate-50/60 p-4">
                  <h4 className="mb-3 text-xs font-black uppercase tracking-wider text-slate-600">Your custom foods</h4>
                  {customFoods.length === 0 ? <p className="text-sm text-slate-500">No custom foods saved yet.</p> : (
                    <div className="space-y-2">
                      {customFoods.map((food) => {
                        const favorite = favorites.find((item) => item.food_type === 'custom_food' && item.food_id === food.id);
                        return (
                          <div key={food.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-bold text-slate-900">{food.name}</p>
                              <p className="mt-0.5 text-xs text-slate-500">{food.serving_size} {food.serving_unit} • {food.nutrition.calories} kcal • {food.nutrition.protein}g protein</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <button type="button" onClick={() => handleToggleSavedFavorite({ food_type: 'custom_food', food_id: food.id }, food.id)} disabled={pendingSavedFoodId === food.id} aria-label={favorite ? `Remove ${food.name} from favorites` : `Add ${food.name} to favorites`} className="rounded-full border border-rose-200 p-2 text-rose-700 hover:bg-rose-50 disabled:opacity-50"><Heart className={`h-4 w-4 ${favorite ? 'fill-current' : ''}`} /></button>
                              <button type="button" onClick={() => handleLogSavedFood(food.id)} disabled={pendingSavedFoodId === food.id} className="rounded-full bg-teal-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50">{pendingSavedFoodId === food.id ? 'Adding…' : 'Add to meal'}</button>
                              <button type="button" onClick={async () => { setPendingSavedFoodId(food.id); await onDeleteCustomFood?.(food.id); setPendingSavedFoodId(null); }} disabled={pendingSavedFoodId === food.id} className="rounded-full border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Remove</button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-rose-100 bg-rose-50/40 p-4 sm:p-5">
                <h4 className="mb-3 flex items-center gap-2 text-sm font-black text-slate-900"><Heart className="h-4 w-4 fill-rose-600 text-rose-600" />Favorite foods</h4>
                {favorites.length === 0 ? <p className="text-sm text-slate-500">Save custom foods here or favorite a USDA lookup from its results.</p> : (
                  <div className="space-y-2">
                    {favorites.map((favorite) => (
                      <div key={favorite.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-100 bg-white p-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold text-slate-900">{favorite.name}</p>
                          <p className="mt-0.5 text-xs text-slate-500">{favorite.nutrition.calories} kcal • {favorite.nutrition.protein}g protein</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => handleLogSavedFood(null, favorite.id)} disabled={pendingSavedFoodId === favorite.id} className="rounded-full bg-teal-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50">{pendingSavedFoodId === favorite.id ? 'Adding…' : 'Log favorite'}</button>
                          <button type="button" onClick={() => handleToggleSavedFavorite(favorite.food_type === 'custom_food'
                            ? { food_type: favorite.food_type, food_id: favorite.food_id }
                            : { food_type: favorite.food_type, food_id: favorite.food_id, name: favorite.name, nutrition: favorite.nutrition, serving: favorite.serving }, favorite.id)} disabled={pendingSavedFoodId === favorite.id} className="rounded-full border border-rose-200 px-3 py-2 text-xs font-bold text-rose-800 hover:bg-rose-50 disabled:opacity-50">Remove</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
