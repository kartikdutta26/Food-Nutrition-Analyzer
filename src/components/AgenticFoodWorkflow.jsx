import React, { useMemo, useState } from 'react';
import { AlertCircle, RefreshCw, Sparkles } from 'lucide-react';

const SERVING_UNITS = [
  'piece', 'g', 'kg', 'ml', 'l', 'cup', 'tbsp', 'tsp', 'bowl', 'plate',
  'slice', 'serving', 'katori', 'glass', 'handful', 'pinch', 'oz', 'lb',
  'packet', 'scoop', 'can', 'bottle', 'clove', 'dash', 'stick',
];

function requestId() {
  const value = globalThis.crypto?.randomUUID?.();
  return value ? value.replaceAll('-', '') : `${Date.now()}${Math.random().toString(36).slice(2)}`;
}

function findTextSpan(text, label) {
  if (!text || !label) return null;
  const start = text.toLocaleLowerCase().indexOf(label.toLocaleLowerCase());
  if (start < 0) return null;
  const end = start + label.length;
  const word = (character) => Boolean(character && /[\p{L}\p{N}_]/u.test(character));
  if (word(text[start - 1]) && word(text[start])) return null;
  if (word(text[end - 1]) && word(text[end])) return null;
  return { start, end };
}

function displayAmount(value, unit = '') {
  if (value === null || value === undefined) return 'Unknown';
  return `${value}${unit ? ` ${unit}` : ''}`;
}

function nutritionLabel(nutrition, key) {
  const units = key === 'calories' ? 'kcal' : 'g';
  return displayAmount(nutrition?.[key], units);
}

function GroupDecision({ group, value, onChange }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <p className="text-xs font-bold text-slate-700">Food group {group.group_id}</p>
      <label className="mt-2 block text-xs font-semibold text-slate-600">
        Choose or correct the identification
        <select
          value={value?.choice || ''}
          onChange={(event) => onChange({ choice: event.target.value, label: '' })}
          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
        >
          <option value="">Review this group…</option>
          {group.candidates.map((candidate) => (
            <option key={candidate.candidate_id} value={candidate.candidate_id}>{candidate.label}</option>
          ))}
          <option value="correct">Enter a corrected identity</option>
          <option value="exclude">Exclude this group</option>
        </select>
      </label>
      {value?.choice === 'correct' && (
        <label className="mt-2 block text-xs font-semibold text-slate-600">
          Correct food name
          <input
            value={value.label || ''}
            onChange={(event) => onChange({ ...value, label: event.target.value })}
            maxLength={120}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            placeholder="Use the same words in your meal description"
          />
        </label>
      )}
    </div>
  );
}

function ClarificationForm({ workflow, onSubmit, loading }) {
  const question = workflow.session?.questions?.[0];
  const [kind, setKind] = useState(question?.allowed_actions?.[0] || '');
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState('g');
  const [selected, setSelected] = useState('');

  if (!question) return null;

  const submit = (event) => {
    event.preventDefault();
    let action;
    if (kind === 'quantity') action = { kind, quantity: value, unit };
    else if (kind === 'measured_grams') action = { kind, grams: value };
    else if (kind === 'select_food') action = { kind, fdc_id: Number(selected) };
    else if (kind === 'select_portion') action = { kind, portion_id: selected };
    else if (kind === 'preparation') action = { kind, preparation: value };
    else if (kind === 'refine_food') action = { kind, description: value };
    else action = { kind: 'leave_unresolved' };
    onSubmit({
      expected_revision: workflow.session.revision,
      request_id: requestId(),
      question_id: question.question_id,
      item_id: question.item_id,
      action,
    });
  };

  return (
    <form onSubmit={submit} className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
      <p className="text-sm font-bold text-amber-950">Need more detail for item {question.item_index + 1}</p>
      <p className="mt-1 text-xs text-amber-900">{question.reason.replaceAll('_', ' ')}</p>
      <label className="mt-3 block text-xs font-semibold text-slate-700">
        Choose a response type
        <select value={kind} onChange={(event) => setKind(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
          {question.allowed_actions.map((option) => <option key={option} value={option}>{option.replaceAll('_', ' ')}</option>)}
        </select>
      </label>
      {kind === 'quantity' && (
        <div className="mt-3 grid grid-cols-[1fr_120px] gap-2">
          <label className="text-xs font-semibold text-slate-700">Amount
            <input required type="number" min="0.000001" step="any" value={value} onChange={(event) => setValue(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-semibold text-slate-700">Unit
            <select value={unit} onChange={(event) => setUnit(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm">
              {SERVING_UNITS.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
        </div>
      )}
      {kind === 'measured_grams' && (
        <label className="mt-3 block text-xs font-semibold text-slate-700">Total edible grams
          <input required type="number" min="0.000001" step="any" value={value} onChange={(event) => setValue(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
        </label>
      )}
      {kind === 'preparation' && (
        <label className="mt-3 block text-xs font-semibold text-slate-700">Preparation
          <input required maxLength={120} value={value} onChange={(event) => setValue(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" placeholder="boiled, grilled, raw…" />
        </label>
      )}
      {kind === 'refine_food' && (
        <label className="mt-3 block text-xs font-semibold text-slate-700">More specific food description
          <input required maxLength={1000} value={value} onChange={(event) => setValue(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
        </label>
      )}
      {kind === 'select_food' && (
        <label className="mt-3 block text-xs font-semibold text-slate-700">USDA FoodData Central match
          <select required value={selected} onChange={(event) => setSelected(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
            <option value="">Choose a USDA record…</option>
            {question.candidates.map((candidate) => <option key={candidate.fdc_id} value={candidate.fdc_id}>{candidate.description} ({candidate.data_type})</option>)}
          </select>
        </label>
      )}
      {kind === 'select_portion' && (
        <label className="mt-3 block text-xs font-semibold text-slate-700">USDA serving
          <select required value={selected} onChange={(event) => setSelected(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
            <option value="">Choose a serving…</option>
            {question.portions.map((portion) => <option key={portion.portion_id} value={portion.portion_id}>{portion.description} ({portion.gram_weight} g)</option>)}
          </select>
        </label>
      )}
      <button type="submit" disabled={loading || !kind} className="mt-3 rounded-full bg-teal-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
        {loading ? 'Updating…' : 'Submit clarification'}
      </button>
    </form>
  );
}

export default function AgenticFoodWorkflow({
  photo,
  isAuthenticated,
  onRequireAuth,
  onRecognize,
  onFetchWorkflow,
  onConfirm,
  onClarification,
  onRetry,
  onRecommendations,
}) {
  const [workflow, setWorkflow] = useState(null);
  const [confirmedMealText, setConfirmedMealText] = useState('');
  const [groupDecisions, setGroupDecisions] = useState({});
  const [reviewedQuestions, setReviewedQuestions] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const groups = workflow?.recognition?.groups || [];
  const questions = workflow?.recognition?.questions || [];
  const nutritionItems = workflow?.session?.nutrition?.items || [];

  const setOperation = async (operation) => {
    setLoading(true);
    setError('');
    try {
      const result = await operation();
      setWorkflow(result);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : 'Agentic food analysis could not be completed.');
    } finally {
      setLoading(false);
    }
  };

  const beginRecognition = () => {
    if (!isAuthenticated) {
      onRequireAuth?.();
      return;
    }
    if (!photo?.id) return;
    void setOperation(() => onRecognize(photo.id));
  };

  const buildDecisions = () => {
    const decisions = [];
    for (const group of groups) {
      const picked = groupDecisions[group.group_id];
      if (!picked?.choice) throw new Error('Choose, correct, or exclude each detected food group.');
      if (picked.choice === 'exclude') {
        decisions.push({ group_id: group.group_id, action: 'exclude_group' });
        continue;
      }
      const candidate = group.candidates.find((item) => item.candidate_id === picked.choice);
      const corrected = picked.choice === 'correct';
      const label = corrected ? picked.label?.trim() : candidate?.label;
      const text_span = findTextSpan(confirmedMealText, label);
      if (!text_span) {
        throw new Error(`Include “${label || 'the confirmed food'}” exactly in your meal description, or correct the group.`);
      }
      decisions.push(corrected
        ? { group_id: group.group_id, action: 'correct_identity', corrected_label: label, text_span }
        : { group_id: group.group_id, action: 'accept_candidate', candidate_id: candidate.candidate_id, text_span });
    }
    return decisions;
  };

  const confirmFoods = (event) => {
    event.preventDefault();
    if (!workflow) return;
    let decisions;
    try {
      decisions = buildDecisions();
    } catch (validationError) {
      setError(validationError.message);
      return;
    }
    void setOperation(() => onConfirm(workflow.workflow_id, {
      user_confirmed: true,
      confirmed_meal_text: confirmedMealText,
      acknowledged_question_ids: questions.map((question) => question.question_id),
      decisions,
    }));
  };

  const submitClarification = (reply) => {
    void setOperation(() => onClarification(workflow.workflow_id, reply));
  };

  const retrySession = () => {
    const session = workflow?.session;
    if (!session) return;
    void setOperation(() => onRetry(workflow.workflow_id, {
      expected_revision: session.revision,
      request_id: requestId(),
    }));
  };

  const requestRecommendations = () => {
    const session = workflow?.session;
    if (!session) return;
    void setOperation(() => onRecommendations(workflow.workflow_id, session.revision));
  };

  const recommendationMessages = useMemo(() => {
    const result = workflow?.recommendations;
    return result ? [
      ...(result.observations || []),
      ...(result.suggestions || []),
      ...(result.next_steps || []),
      ...(result.limitations || []),
    ] : [];
  }, [workflow?.recommendations]);

  return (
    <section aria-labelledby="agentic-food-title" className="mt-8 rounded-3xl border border-violet-100 bg-white p-5 shadow-card-soft sm:p-7">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-violet-800"><Sparkles className="h-3 w-3" /> Agentic image workflow</span>
          <h3 id="agentic-food-title" className="mt-3 text-xl font-black text-slate-900">Recognize foods, then verify nutrition</h3>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">Recognition produces unverified food suggestions. You confirm the identity and describe amounts before nutrition is looked up through USDA FoodData Central.</p>
        </div>
        {!workflow && (
          <button type="button" onClick={beginRecognition} disabled={loading || !photo?.id} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-violet-700 px-5 py-3 text-sm font-bold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-50">
            {loading ? <><RefreshCw className="h-4 w-4 animate-spin" /> Recognizing…</> : <><Sparkles className="h-4 w-4" /> Recognize uploaded image</>}
          </button>
        )}
      </div>

      {!photo?.id && <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">Upload the image privately first. Recognition uses that stored photo without uploading another copy.</p>}
      {photo?.id && !isAuthenticated && <button type="button" onClick={onRequireAuth} className="mt-4 rounded-full bg-teal-700 px-4 py-2 text-xs font-bold text-white">Sign in to recognize this image</button>}
      {error && <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}

      {workflow && (
        <div className="mt-5 space-y-4">
          <div className="rounded-xl border border-violet-100 bg-violet-50/60 p-4">
            <p className="text-xs font-black uppercase tracking-wide text-violet-900">AI recognition · unverified</p>
            {groups.length ? groups.map((group) => (
              <p key={group.group_id} className="mt-2 text-sm text-slate-800">
                {group.location}: {group.candidates.map((candidate) => candidate.label).join(' / ') || 'No candidate'}
              </p>
            )) : <p className="mt-2 text-sm text-slate-700">No food was identified. You can still enter a meal description below.</p>}
            {questions.map((question) => <p key={question.question_id} className="mt-2 text-xs text-slate-600">{question.reason.replaceAll('_', ' ')}</p>)}
          </div>

          {workflow.phase === 'awaiting_confirmation' && (
            <form onSubmit={confirmFoods} className="space-y-3 rounded-xl border border-slate-200 p-4">
              <label className="block text-xs font-bold text-slate-700">Your meal description, including amount and preparation
                <textarea required minLength={1} maxLength={4000} value={confirmedMealText} onChange={(event) => setConfirmedMealText(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-medium" placeholder="For example: 150 g cooked rice and 2 boiled eggs" />
              </label>
              {groups.map((group) => (
                <GroupDecision key={group.group_id} group={group} value={groupDecisions[group.group_id]} onChange={(value) => setGroupDecisions((current) => ({ ...current, [group.group_id]: value }))} />
              ))}
              <label className="flex items-start gap-2 text-xs leading-relaxed text-slate-700">
                <input type="checkbox" checked={reviewedQuestions} onChange={(event) => setReviewedQuestions(event.target.checked)} className="mt-0.5" />
                I reviewed the recognition questions, checked each food identity, and confirm this description.
              </label>
              <button type="submit" disabled={loading || !reviewedQuestions || !confirmedMealText.trim()} className="rounded-full bg-teal-700 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">
                {loading ? 'Starting USDA analysis…' : 'Confirm and analyze with USDA'}
              </button>
            </form>
          )}

          {workflow.phase === 'start_failed' && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">This confirmation was consumed before the analysis attempt. Start a new recognition workflow if you want to try again.</p>}
          {workflow.phase === 'starting' && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Analysis is starting. Retrieve this workflow before sending another confirmation.</p>}

          {workflow.session && (
            <div className="rounded-xl border border-slate-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-black text-slate-900">Nutrition analysis</h4>
                <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-bold uppercase text-slate-700">{workflow.session.nutrition?.status || workflow.session.status}</span>
              </div>
              <p className="mt-1 text-xs text-slate-600">The model does not create nutrient values. USDA records and user supplied amounts stay separate; unknown amounts remain unknown.</p>
              {nutritionItems.map((item) => {
                const source = item.record?.provenance;
                return (
                  <article key={`${workflow.workflow_id}-${item.item_index}`} className="mt-3 rounded-xl border border-slate-100 bg-slate-50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-bold text-slate-800">{item.food?.name || item.food?.source_text || `Food ${item.item_index + 1}`}</p>
                      <span className="text-[10px] font-extrabold uppercase text-teal-800">{source ? `USDA FDC ${source.fdc_id}` : 'Nutrition unverified'}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{item.status.replaceAll('_', ' ')} · {source?.provider === 'backend_usda' ? source.description : 'No verified USDA record selected'}</p>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-slate-700 sm:grid-cols-5">
                      {['calories', 'protein', 'carbs', 'fats', 'fiber'].map((key) => <span key={key}><strong>{key}:</strong> {nutritionLabel(item.nutrition, key)}</span>)}
                    </div>
                    {item.portion && <p className="mt-2 text-[11px] text-slate-500">Portion basis: {item.portion.requested_grams} g ({item.portion.method.replaceAll('_', ' ')})</p>}
                    {(item.issues || []).map((issue, index) => <p key={`${issue.code}-${index}`} className="mt-1 text-[11px] text-amber-800">{issue.message}</p>)}
                  </article>
                );
              })}
              {workflow.session.nutrition?.complete_totals && (
                <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <p className="text-xs font-black text-emerald-950">{workflow.session.nutrition.status === 'complete' ? 'Complete USDA based totals' : 'Known subtotal · remaining values are unknown'}</p>
                  <p className="mt-1 text-xs text-emerald-900">{['calories', 'protein', 'carbs', 'fats', 'fiber'].map((key) => `${key}: ${nutritionLabel(workflow.session.nutrition.status === 'complete' ? workflow.session.nutrition.complete_totals : workflow.session.nutrition.known_subtotals, key)}`).join(' · ')}</p>
                </div>
              )}
              <ClarificationForm
                key={`${workflow.session.questions?.[0]?.question_id || 'none'}:${workflow.session.revision}`}
                workflow={workflow}
                onSubmit={submitClarification}
                loading={loading}
              />
              {workflow.session.status === 'waiting_for_retry' && (
                <button type="button" onClick={retrySession} disabled={loading} className="mt-3 rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-900 disabled:opacity-50">{loading ? 'Retrying…' : 'Retry unresolved nutrition lookup'}</button>
              )}
              <button type="button" onClick={requestRecommendations} disabled={loading || !workflow.session.nutrition} className="mt-3 ml-2 rounded-full bg-violet-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{loading ? 'Preparing…' : 'Get evidence based recommendations'}</button>
              {workflow.recommendations && (
                <div className="mt-4 rounded-xl border border-violet-200 bg-violet-50/60 p-4">
                  <p className="text-xs font-black uppercase tracking-wide text-violet-900">Recommendations · {workflow.recommendations.status}</p>
                  <p className="mt-1 text-[11px] text-slate-600">Deterministic interpretation of supplied USDA evidence and your saved profile context. Daily targets are not treated as per meal limits.</p>
                  <ul className="mt-2 space-y-2">{recommendationMessages.map((message, index) => <li key={`${message.code}-${index}`} className="text-xs leading-relaxed text-slate-800">{message.text}</li>)}</ul>
                </div>
              )}
            </div>
          )}
          <button type="button" onClick={() => void setOperation(() => onFetchWorkflow(workflow.workflow_id))} disabled={loading} className="rounded-full border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 disabled:opacity-50">{loading ? 'Refreshing…' : 'Retrieve latest workflow state'}</button>
        </div>
      )}
    </section>
  );
}
