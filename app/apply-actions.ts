'use server';

import Anthropic from '@anthropic-ai/sdk';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireUserId } from '@/lib/session';
import { decrypt } from '@/lib/crypto';
import { getUserWithProfile } from '@/db/dashboard';
import { clearPackRewrites, deletePack, saveApplySettings, setPackStatus } from '@/db/apply-packs';
import { preparePacks } from '@/lib/pack-runner';
import { ANSWER_FIELDS, MAX_ANSWER_CHARS } from '@/lib/apply-answers';
import { changeStatus } from './actions';

// Server actions de l'onglet « À envoyer ». Comme partout : session revérifiée, entrées
// validées, identifiant de l'utilisateur imposé par le serveur.

export interface ApplyResult { ok: boolean; message: string }

const OfferId = z.string().uuid();
// Préparation à la demande : 2 offres par clic (2 lettres en parallèle tiennent dans le délai
// d'une requête ; le passage quotidien en prépare davantage)
const NOW_LIMIT = 2;

const refresh = () => { revalidatePath('/apply'); revalidatePath('/offers', 'layout'); };

async function clientFor(userId: string): Promise<Anthropic | null> {
  const account = await getUserWithProfile(userId);
  const key = account?.user.anthropicKeyEncrypted;
  return key ? new Anthropic({ apiKey: decrypt(key) }) : null;
}

/** Bouton « Préparer maintenant » : n'attend pas le passage du matin. */
export async function prepareNow(): Promise<ApplyResult> {
  const userId = await requireUserId();
  const client = await clientFor(userId);
  if (!client) return { ok: false, message: 'Ajoute ta clé Claude dans Profil : elle sert à adapter le CV et à rédiger la lettre.' };
  const r = await preparePacks(userId, client, NOW_LIMIT);
  refresh();
  if (r.noCv) return { ok: false, message: 'Ajoute au moins un CV dans Profil (idéalement un Word en français et un en anglais).' };
  if (r.prepared + r.failed === 0) return { ok: true, message: 'Rien de nouveau à préparer : toutes les offres au-dessus de ton seuil le sont déjà.' };
  return {
    ok: r.failed === 0,
    message: `${r.prepared} candidature${r.prepared > 1 ? 's' : ''} préparée${r.prepared > 1 ? 's' : ''}${r.failed ? `, ${r.failed} en échec` : ''}.`,
  };
}

/** « Réessayer » sur une préparation en échec (ou « Refaire » pour régénérer). */
export async function retryPack(offerId: string): Promise<ApplyResult> {
  const userId = await requireUserId();
  const id = OfferId.parse(offerId);
  const client = await clientFor(userId);
  if (!client) return { ok: false, message: 'Ajoute ta clé Claude dans Profil.' };
  await deletePack(userId, id);
  const r = await preparePacks(userId, client, 1, 1, id);
  refresh();
  return r.prepared ? { ok: true, message: 'Préparée.' } : { ok: false, message: 'La préparation a encore échoué : réessaie plus tard.' };
}

/**
 * « Envoyée » : c'est TOI qui as envoyé la candidature sur le site de l'entreprise. On le note
 * (étape « 2. Applied » dans Candidatures, Google Sheet compris) et la carte sort de la pile.
 */
export async function markSent(offerId: string): Promise<ApplyResult> {
  const userId = await requireUserId();
  const id = OfferId.parse(offerId);
  if (!(await setPackStatus(userId, id, 'sent'))) return { ok: false, message: 'Préparation introuvable.' };
  const r = await changeStatus(id, 'applied');
  refresh();
  return { ok: true, message: r.message || 'Notée comme envoyée.' };
}

/** Le CV de cette candidature revient à tes puces d'origine. */
export async function revertRewrites(offerId: string): Promise<ApplyResult> {
  const userId = await requireUserId();
  const ok = await clearPackRewrites(userId, OfferId.parse(offerId));
  refresh();
  return ok ? { ok: true, message: 'Puces d’origine rétablies.' } : { ok: false, message: 'Préparation introuvable.' };
}

/** « Passer » : l'offre ne t'intéresse pas finalement. Elle reste dans le fil, hors de la pile. */
export async function skipPack(offerId: string): Promise<ApplyResult> {
  const userId = await requireUserId();
  const ok = await setPackStatus(userId, OfferId.parse(offerId), 'skipped');
  refresh();
  return ok ? { ok: true, message: '' } : { ok: false, message: 'Préparation introuvable.' };
}

/** Réglages du Profil : seuil de préparation et réponses types. */
export async function updateApplySettings(_prev: ApplyResult | null, form: FormData): Promise<ApplyResult> {
  const userId = await requireUserId();
  const threshold = z.coerce.number().int().min(0, 'Entre 0 et 100.').max(100, 'Entre 0 et 100.')
    .safeParse(String(form.get('threshold') ?? '').trim() || NaN);
  if (!threshold.success) return { ok: false, message: `Seuil : ${threshold.error.issues[0].message}` };
  // Liste blanche des champs : une clé inventée par un navigateur modifié est ignorée
  const answers: Record<string, string> = {};
  for (const f of ANSWER_FIELDS) {
    const v = String(form.get(f.key) ?? '').trim();
    if (v.length > MAX_ANSWER_CHARS) return { ok: false, message: `« ${f.label} » : ${MAX_ANSWER_CHARS} caractères maximum.` };
    if (v) answers[f.key] = v;
  }
  await saveApplySettings(userId, threshold.data, answers);
  refresh();
  revalidatePath('/profile');
  return { ok: true, message: 'Réglages enregistrés. Les offres au-dessus du seuil seront préparées au prochain passage (ou avec « Préparer maintenant »).' };
}
