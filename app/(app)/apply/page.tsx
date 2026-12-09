import Link from 'next/link';
import { requireUserId } from '@/lib/session';
import { countPackCandidates, getApplySettings, listPacks } from '@/db/apply-packs';
import { ANSWER_FIELDS } from '@/lib/apply-answers';
import { ApplyPackCard, type PackView } from '../../components/apply/ApplyPackCard';
import { PrepareNowButton } from '../../components/apply/PrepareNowButton';

// Préparer = adapter le CV + rédiger la lettre (2 appels Claude par offre) : 60 s pour l'action
export const maxDuration = 60;

export default async function ApplyPage() {
  const userId = await requireUserId();
  const [packs, settings] = await Promise.all([listPacks(userId), getApplySettings(userId)]);
  const waiting = await countPackCandidates(userId, settings.threshold);

  const views: PackView[] = packs.map(p => ({
    offerId: p.offerId, title: p.title, company: p.company, location: p.location, url: p.url, score: p.score,
    status: p.status === 'error' ? 'error' : 'ready', lang: p.lang, cvName: p.cvName,
    cvKind: p.cvFileName ? (p.cvFileName.toLowerCase().endsWith('.docx') ? 'docx' : 'pdf') : null,
    changes: [
      ...(p.tailoring?.title ? [`titre « ${p.tailoring.title} »`] : []),
      ...(p.tailoring?.skills.length ? ['compétences réordonnées selon l’offre'] : []),
    ],
    coverLetter: p.coverLetter, error: p.error,
    rewrites: (p.tailoring?.bullets ?? []).map(b => ({ original: b.original, text: b.text, fromOffer: b.fromOffer })),
  }));
  const answers = ANSWER_FIELDS
    .filter(f => settings.answers[f.key])
    .map(f => ({ label: f.label, value: settings.answers[f.key] }));
  const ready = views.filter(v => v.status === 'ready').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">À envoyer</h1>
          <p className="text-sm text-gray-500">
            {ready} candidature{ready > 1 ? 's' : ''} prête{ready > 1 ? 's' : ''} · offres notées {settings.threshold} et plus
            (<Link href="/profile#apply" className="underline">changer</Link>)
          </p>
        </div>
        <PrepareNowButton waiting={waiting} />
      </div>

      <p className="rounded-lg border bg-white px-4 py-3 text-sm text-gray-600">
        Chaque matin, l&apos;agent prépare les meilleures offres : le CV dans la langue de l&apos;offre (adapté si c&apos;est un
        Word : titre, ordre des compétences et puces reformulées avec les termes de l&apos;offre, sans rien inventer) et la lettre de motivation. <b>L&apos;envoi reste ton geste</b> : ouvre l&apos;offre, dépose le CV, colle la lettre,
        réponds aux questions, envoie, puis clique sur « J&apos;ai envoyé ». Le suivi Candidatures et ton Google Sheet se mettent à jour.
      </p>

      {views.length === 0 ? (
        <p className="rounded-xl border bg-white p-6 text-sm text-gray-500">
          Aucune candidature prête. {waiting > 0 ? 'Clique sur « Préparer maintenant », ou attends le passage de demain matin.' : `Les offres notées ${settings.threshold} et plus apparaîtront ici après le prochain passage.`}
        </p>
      ) : (
        <ul className="space-y-3">
          {views.map(p => <ApplyPackCard key={p.offerId} p={p} answers={answers} />)}
        </ul>
      )}
    </div>
  );
}
