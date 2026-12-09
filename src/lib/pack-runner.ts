import type Anthropic from '@anthropic-ai/sdk';
import { cvChoices, getApplySettings, getCvBytes, packCandidates, savePack } from '../db/apply-packs';
import { setCoverLetter } from '../db/dashboard';
import { detectLanguage, pickCv, rewriteBullets, tailorCv } from './apply-pack';
import { generateCoverLetter } from './cover-letter';
import { isDocx, readBullets, readCvStructure, type Bullet, type CvStructure } from './docx-cv';
import { mapPool } from './concurrency';

// Préparation des candidatures : utilisé par le worker quotidien et par le bouton
// « Préparer maintenant ». Pour chaque offre retenue :
//   1. langue de l'offre → CV de cette langue (bibliothèque du Profil) ;
//   2. CV Word → retouches proposées par Claude puis validées (titre, ordre des compétences) ;
//      CV PDF → joint tel quel ;
//   3. lettre de motivation rédigée avec CE CV (sauf si une lettre existe déjà : on ne
//      remplace jamais un texte que l'utilisateur a peut-être retouché).
// Rien n'est envoyé à l'entreprise : la préparation atterrit dans l'onglet « À envoyer ».

export interface PackRunResult { prepared: number; failed: number; noCv: boolean }

const MAX_LETTER_CHARS = 5_000;

export async function preparePacks(userId: string, client: Anthropic, limit: number, concurrency = 2, onlyOfferId?: string): Promise<PackRunResult> {
  const { threshold } = await getApplySettings(userId);
  const [candidates, cvList] = await Promise.all([packCandidates(userId, threshold, limit, onlyOfferId), cvChoices(userId)]);
  if (candidates.length === 0) return { prepared: 0, failed: 0, noCv: false };
  if (cvList.length === 0) return { prepared: 0, failed: 0, noCv: true };

  // Structure (titre, compétences, puces) de chaque CV Word, lue une seule fois par passage
  type Parsed = { structure: CvStructure; bullets: Bullet[] } | null;
  const parsed = new Map<string, Promise<Parsed>>();
  const parse = async (cvId: string): Promise<Parsed> => {
    const file = await getCvBytes(userId, cvId);
    if (!file || !(await isDocx(file.data))) return null;
    try {
      return { structure: await readCvStructure(file.data), bullets: await readBullets(file.data) };
    } catch {
      return null;
    }
  };
  // On mémorise la PROMESSE : deux offres traitées en parallèle ne relisent pas le même fichier
  const structureOf = (cvId: string) => {
    if (!parsed.has(cvId)) parsed.set(cvId, parse(cvId));
    return parsed.get(cvId)!;
  };

  let prepared = 0;
  let failed = 0;
  await mapPool(candidates, concurrency, async offer => {
    const lang = detectLanguage(`${offer.title}\n${offer.description}\n${offer.qualifications}`);
    const cv = pickCv(cvList, lang)!;
    try {
      const cvFile = await structureOf(cv.id);
      const tailoring = cvFile ? await tailorCv(client, cvFile.structure, offer, lang) : null;
      // Puces reformulées avec les termes de l'offre. Un échec ici n'empêche pas la préparation :
      // le CV garde alors seulement le titre et l'ordre des compétences adaptés.
      if (tailoring && cvFile) {
        tailoring.bullets = await rewriteBullets(client, cvFile.bullets, offer, cv.text).catch(err => {
          console.error('[apply-pack] reformulation', err instanceof Error ? err.message : err);
          return [];
        });
      }
      if (!offer.coverLetter) {
        const letter = await generateCoverLetter(client, cv.text, offer);
        await setCoverLetter(userId, offer.offerId, letter.slice(0, MAX_LETTER_CHARS));
      }
      await savePack(userId, offer.offerId, { status: 'ready', lang, cvId: cv.id, tailoring });
      prepared++;
    } catch (err) {
      // Échec (crédit épuisé, surcharge…) : la ligne en « error » évite de repayer à chaque
      // passage ; l'utilisateur peut relancer depuis l'onglet. Message technique : logs seulement.
      failed++;
      console.error('[apply-pack]', err instanceof Error ? err.message : err);
      const status = (err as { status?: number }).status;
      const reason = status === 401 ? 'Clé Claude refusée' : status === 402 ? 'Crédit Claude épuisé'
        : status === 429 || status === 529 ? 'Claude surchargé' : 'Préparation échouée';
      await savePack(userId, offer.offerId, { status: 'error', lang, cvId: cv.id, tailoring: null, error: reason });
    }
  });
  return { prepared, failed, noCv: false };
}
