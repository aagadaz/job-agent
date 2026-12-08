'use client';

import { useState, useTransition } from 'react';
import { prepareNow, type ApplyResult } from '../../apply-actions';
import { ResultMessage } from '../ResultMessage';

/** Prépare tout de suite les 2 meilleures offres pas encore préparées (sans attendre le matin). */
export function PrepareNowButton({ waiting }: { waiting: number }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ApplyResult | null>(null);
  return (
    <div>
      <button
        onClick={() => start(async () => setResult(await prepareNow()))}
        disabled={pending || waiting === 0}
        className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-40"
        title={waiting === 0 ? 'Aucune offre au-dessus de ton seuil à préparer' : 'CV adapté + lettre pour les 2 meilleures offres en attente'}
      >
        {pending ? 'Préparation… (≈ 30 s)' : `Préparer maintenant${waiting ? ` (${waiting} en attente)` : ''}`}
      </button>
      <ResultMessage result={result} />
    </div>
  );
}
