import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Save, X } from 'lucide-react';
import { mealEditDraftToPayload, mealToEditDraft } from '../utils/mealEditing';

const nutritionFields = [
  { key: 'calories', label: 'Calories', unit: 'kcal', max: 100000 },
  { key: 'protein', label: 'Protein', unit: 'g', max: 10000 },
  { key: 'carbs', label: 'Carbohydrates', unit: 'g', max: 10000 },
  { key: 'fats', label: 'Fat', unit: 'g', max: 10000 },
  { key: 'fiber', label: 'Fiber', unit: 'g', max: 10000 },
];

export default function MealEditDialog({ meal, onClose, onSave }) {
  const [draft, setDraft] = useState(() => mealToEditDraft(meal));
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const canEditNutrition = meal.data_source === 'user_provided';

  const setField = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const setNutrition = (field, value) => {
    setDraft((current) => ({
      ...current,
      nutrition: { ...current.nutrition, [field]: value },
    }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError('');

    let payload;
    try {
      payload = mealEditDraftToPayload(draft, { canEditNutrition });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Check the meal details and try again.');
      return;
    }

    setIsSaving(true);
    try {
      const savedMeal = await onSave(meal.id, payload);
      if (!savedMeal) {
        setFormError('The meal could not be saved. Review the error message and try again.');
        return;
      }
      onClose();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to save this meal.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <motion.section
        role="dialog"
        aria-modal="true"
        aria-labelledby="meal-editor-title"
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-3xl border border-teal-100 bg-white p-5 sm:p-7 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-teal-700">Saved meal details</p>
            <h2 id="meal-editor-title" className="mt-1 text-2xl font-black text-slate-900">View or edit meal</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
            aria-label="Close meal details"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label htmlFor="edit-meal-name" className="mb-1 block text-xs font-bold uppercase text-slate-600">Meal name</label>
            <input
              id="edit-meal-name"
              type="text"
              value={draft.name}
              onChange={(event) => setField('name', event.target.value)}
              maxLength={400}
              required
              className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="edit-meal-slot" className="mb-1 block text-xs font-bold uppercase text-slate-600">Meal slot</label>
              <select
                id="edit-meal-slot"
                value={draft.meal_slot}
                onChange={(event) => setField('meal_slot', event.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option>Breakfast</option><option>Lunch</option><option>Dinner</option><option>Snack</option>
              </select>
            </div>
            <div>
              <label htmlFor="edit-meal-time" className="mb-1 block text-xs font-bold uppercase text-slate-600">Date and time (local)</label>
              <input
                id="edit-meal-time"
                type="datetime-local"
                value={draft.consumed_at}
                onChange={(event) => setField('consumed_at', event.target.value)}
                required
                className="w-full rounded-xl border border-slate-200 px-3 py-3 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
          </div>

          <section aria-labelledby="edit-meal-nutrition-title" className="rounded-2xl border border-teal-100 bg-teal-50/40 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 id="edit-meal-nutrition-title" className="text-sm font-extrabold text-slate-900">Nutrition details</h3>
              <span className="text-[11px] font-semibold text-teal-800">
                {canEditNutrition ? 'User-provided values are editable' : 'Source nutrition is read-only'}
              </span>
            </div>
            {canEditNutrition ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {nutritionFields.map(({ key, label, unit, max }) => (
                  <div key={key}>
                    <label htmlFor={`edit-nutrition-${key}`} className="mb-1 block text-[11px] font-bold text-slate-600">{label} ({unit})</label>
                    <input
                      id={`edit-nutrition-${key}`}
                      type="number"
                      min="0"
                      max={max}
                      step="0.1"
                      required={key !== 'fiber'}
                      value={draft.nutrition[key]}
                      onChange={(event) => setNutrition(key, event.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                ))}
              </div>
            ) : (
              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {nutritionFields.map(({ key, label, unit }) => (
                  <div key={key} className="rounded-xl bg-white px-3 py-2">
                    <dt className="text-[10px] font-bold uppercase text-slate-500">{label}</dt>
                    <dd className="mt-0.5 text-sm font-black text-slate-900">
                      {meal.nutrition?.[key] ?? 'Not reported'}{meal.nutrition?.[key] != null ? ` ${unit}` : ''}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          <p className="text-xs text-slate-500">
            Source: {meal.data_source === 'usda_food_data_central'
              ? `USDA FoodData Central${meal.serving?.description ? ` · ${meal.serving.description}` : ''}`
              : meal.data_source === 'sample_preset' ? 'Sample preset' : 'User-provided'}.
            {' '}Ownership and source details cannot be edited.
          </p>

          {formError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{formError}</p>}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="rounded-full border border-slate-200 px-5 py-3 text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-teal-600 px-5 py-3 text-sm font-extrabold text-white shadow-sm hover:bg-teal-700 disabled:cursor-wait disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              {isSaving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>
      </motion.section>
    </div>
  );
}
