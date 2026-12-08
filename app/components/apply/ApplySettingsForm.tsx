'use client';

import { useActionState } from 'react';
import { updateApplySettings } from '../../apply-actions';
import { ANSWER_FIELDS, MAX_ANSWER_CHARS } from '@/lib/apply-answers';
import { ResultMessage } from '../ResultMessage';

const input = 'mt-1 w-full rounded-md border px-3 py-2 text-sm';

/** Seuil de préparation et réponses types des formulaires (Profil → « Candidatures préparées »). */
export function ApplySettingsForm({ threshold, answers }: { threshold: number; answers: Record<string, string> }) {
  const [result, action, pending] = useActionState(updateApplySettings, null);
  return (
    <form action={action} className="space-y-3">
      <label className="block text-sm font-medium">
        Préparer les offres notées à partir de
        <span className="mt-1 flex items-center gap-2">
          <input name="threshold" type="number" min={0} max={100} defaultValue={threshold} className="w-24 rounded-md border px-3 py-2 text-sm" />
          <span className="font-normal text-gray-500">/ 100</span>
        </span>
      </label>
      <p className="text-xs text-gray-500">
        Tes réponses types, à copier d&apos;un clic dans les formulaires. Elles ne sont jamais envoyées ni remplies à ta place.
      </p>
      {ANSWER_FIELDS.map(f => (
        <label key={f.key} className="block text-sm">
          {f.label}
          {f.key === 'pitch' ? (
            <textarea name={f.key} rows={3} maxLength={MAX_ANSWER_CHARS} defaultValue={answers[f.key] ?? ''} placeholder={f.placeholder} className={input} />
          ) : (
            <input name={f.key} maxLength={MAX_ANSWER_CHARS} defaultValue={answers[f.key] ?? ''} placeholder={f.placeholder} className={input} />
          )}
        </label>
      ))}
      <button disabled={pending} className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
        {pending ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      <ResultMessage result={result} />
    </form>
  );
}
