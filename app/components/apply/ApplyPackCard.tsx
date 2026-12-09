'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { markSent, retryPack, revertRewrites, skipPack, type ApplyResult } from '../../apply-actions';
import { ResultMessage } from '../ResultMessage';
import { CopyButton } from './CopyButton';

export interface PackView {
  offerId: string; title: string; company: string; location: string; url: string; score: number | null;
  status: 'ready' | 'error'; lang: 'fr' | 'en'; cvName: string | null; cvKind: 'docx' | 'pdf' | null;
  changes: string[]; coverLetter: string | null; error: string | null;
  rewrites: { original: string; text: string; fromOffer: string[] }[];
}
export interface AnswerView { label: string; value: string }

/**
 * Une candidature prête. Ordre des gestes : ouvrir l'offre → déposer le CV → coller la lettre et
 * les réponses → envoyer SOI-MÊME sur le site → « Envoyée » ici (le suivi se met à jour).
 */
export function ApplyPackCard({ p, answers }: { p: PackView; answers: AnswerView[] }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ApplyResult | null>(null);
  const run = (action: () => Promise<ApplyResult>) => start(async () => setResult(await action()));

  return (
    <li className={`space-y-3 rounded-xl border bg-white p-4 ${pending ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-start gap-3">
        <span className={`rounded-md px-2 py-1 text-sm font-semibold ${(p.score ?? 0) >= 70 ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>{p.score ?? '—'}</span>
        <div className="min-w-0 flex-1">
          <Link href={`/offers/${p.offerId}`} className="font-medium hover:underline">{p.title}</Link>
          <p className="text-sm text-gray-600">
            {p.company}{p.location ? ` · ${p.location}` : ''} ·{' '}
            <span className="rounded bg-gray-100 px-1.5 text-xs font-medium text-gray-700">{p.lang === 'fr' ? 'Français' : 'Anglais'}</span>
          </p>
        </div>
      </div>

      {p.status === 'error' ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {p.error ?? 'Préparation échouée'}.
          <button onClick={() => run(() => retryPack(p.offerId))} disabled={pending} className="font-medium underline">Réessayer</button>
          <button onClick={() => run(() => skipPack(p.offerId))} disabled={pending} className="text-gray-600 underline">Passer</button>
        </div>
      ) : (
        <>
          {/* 1. Ouvrir l'offre et 2. joindre le CV */}
          <div className="flex flex-wrap gap-2 text-sm">
            <a href={p.url} target="_blank" rel="noopener noreferrer" className="rounded-md border px-3 py-1.5 font-medium hover:bg-gray-100">
              1 · Ouvrir l&apos;offre ↗
            </a>
            <Link href={`/apply/${p.offerId}/cv`} className="rounded-md border px-3 py-1.5 font-medium hover:bg-gray-100">
              2 · Voir le CV {p.cvKind === 'docx' ? 'adapté' : ''}
            </Link>
            <a href={`/api/packs/${p.offerId}/cv`} className="rounded-md border px-3 py-1.5 font-medium hover:bg-gray-100" title="Pour le déposer sur le site de l'entreprise">
              Télécharger {p.cvKind === 'docx' ? '(Word)' : '(PDF)'}
            </a>
          </div>
          <p className="text-xs text-gray-500">
            CV « {p.cvName ?? 'supprimé'} »
            {p.changes.length > 0 ? ` — ${p.changes.join(' · ')}` : p.cvKind === 'docx' ? ' — aucune retouche utile' : ' — joint tel quel'}
          </p>

          {/* Puces reformulées : appliquées automatiquement, à relire */}
          {p.rewrites.length > 0 && (
            <details className="rounded-md border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">
                {p.rewrites.length} puce{p.rewrites.length > 1 ? 's' : ''} reformulée{p.rewrites.length > 1 ? 's' : ''} avec les termes de l&apos;offre — à relire
              </summary>
              <ul className="mt-2 space-y-3">
                {p.rewrites.map((r, i) => (
                  <li key={i} className="space-y-1">
                    <p className="text-gray-500 line-through decoration-gray-300">{r.original}</p>
                    <p className="text-gray-900">{r.text}</p>
                    {r.fromOffer.length > 0 && (
                      <p className="text-xs text-amber-800" title="Termes absents de ton CV, repris de l'offre : vérifie qu'ils décrivent bien ce que tu as fait">
                        Repris de l&apos;offre : {r.fromOffer.map(t => <span key={t} className="mr-1 rounded bg-amber-50 px-1.5 py-0.5 font-medium">{t}</span>)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              <button onClick={() => run(() => revertRewrites(p.offerId))} disabled={pending} className="mt-3 rounded-md border px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100">
                Annuler les reformulations
              </button>
            </details>
          )}

          {/* 3. Lettre et réponses à coller */}
          <details className="rounded-md border px-3 py-2 text-sm">
            <summary className="cursor-pointer font-medium">3 · Lettre de motivation {p.coverLetter ? '' : '(absente)'}</summary>
            {p.coverLetter ? (
              <>
                <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap font-sans text-sm text-gray-800">{p.coverLetter}</pre>
                <div className="mt-2 flex gap-2">
                  <CopyButton text={p.coverLetter} label="Copier la lettre" />
                  <Link href={`/offers/${p.offerId}`} className="rounded-md border px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100">Retoucher</Link>
                </div>
              </>
            ) : <p className="mt-2 text-gray-500">Rédige-la depuis la page de l&apos;offre.</p>}
          </details>
          {answers.length > 0 ? (
            <div className="flex flex-wrap gap-2 text-xs">
              {answers.map(a => <CopyButton key={a.label} text={a.value} label={`Copier : ${a.label}`} />)}
            </div>
          ) : (
            <p className="text-xs text-gray-500">
              Astuce : enregistre tes réponses types (disponibilité, prétentions…) dans <Link href="/profile#apply" className="underline">Profil</Link> pour les copier d&apos;un clic.
            </p>
          )}

          {/* 4. Envoyer soi-même, puis le noter */}
          <div className="flex flex-wrap items-center gap-3 border-t pt-3">
            <button onClick={() => run(() => markSent(p.offerId))} disabled={pending} className="rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
              4 · J&apos;ai envoyé ma candidature
            </button>
            <button onClick={() => run(() => skipPack(p.offerId))} disabled={pending} className="text-sm text-gray-500 hover:text-gray-900">Passer</button>
            <button onClick={() => run(() => retryPack(p.offerId))} disabled={pending} className="text-sm text-gray-500 hover:text-gray-900" title="Réadapte le CV (la lettre existante est gardée)">Refaire le CV</button>
          </div>
        </>
      )}
      {result?.message && <ResultMessage result={result} />}
    </li>
  );
}
