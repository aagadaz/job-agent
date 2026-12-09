import type Anthropic from '@anthropic-ai/sdk';
import { isPermutation, type CvStructure, type SkillLine, type Tailoring } from './docx-cv';
import { fold } from './text';

// Préparation d'une candidature : choisir la langue, le CV, et l'adapter à l'offre.
// Module sans base de données : testable avec des données fabriquées.

export type Lang = 'fr' | 'en';

// Mots outils très fréquents, propres à chaque langue : compter leurs occurrences suffit à
// reconnaître la langue d'une annonce (méthode des « stop words », robuste sur quelques lignes).
const STOP: Record<Lang, Set<string>> = {
  fr: new Set(['le', 'la', 'les', 'des', 'du', 'et', 'est', 'une', 'pour', 'dans', 'avec', 'vous', 'nous', 'sur', 'au', 'aux', 'sont', 'votre', 'notre', 'qui', 'que', 'par', 'en']),
  en: new Set(['the', 'and', 'of', 'to', 'is', 'are', 'for', 'with', 'you', 'we', 'our', 'your', 'on', 'in', 'will', 'as', 'be', 'this', 'that', 'an', 'or']),
};

/** Langue d'une offre (titre + description). Égalité ou texte vide → français. */
export function detectLanguage(text: string): Lang {
  const words = fold(text).toLowerCase().match(/[a-z]+/g) ?? [];
  let fr = 0;
  let en = 0;
  for (const w of words.slice(0, 1500)) {
    if (STOP.fr.has(w)) fr++;
    if (STOP.en.has(w)) en++;
  }
  return en > fr * 1.2 ? 'en' : 'fr';
}

export interface CvChoice { id: string; lang: string | null; active: boolean; text?: string }

/**
 * Langue d'un CV : celle choisie dans le Profil si elle l'est, sinon DÉDUITE de son texte.
 * Sans cette déduction, deux CV ajoutés sans préciser la langue tombaient sur le repli
 * « CV de notation » (souvent le français) même pour une offre en anglais.
 */
export const cvLanguage = (cv: CvChoice): Lang | null =>
  cv.lang === 'fr' || cv.lang === 'en' ? cv.lang : cv.text ? detectLanguage(cv.text) : null;

/**
 * CV de la langue de l'offre. Priorité : langue choisie dans le Profil, puis langue déduite du
 * texte ; à égalité, le CV de notation passe devant. À défaut, le CV de notation, puis le premier.
 */
export function pickCv<T extends CvChoice>(cvs: readonly T[], lang: Lang): T | null {
  const rank = (c: T) => (c.lang === lang ? 0 : cvLanguage(c) === lang ? 1 : 2) * 2 + (c.active ? 0 : 1);
  const best = [...cvs].sort((a, b) => rank(a) - rank(b))[0];
  if (best && cvLanguage(best) === lang) return best;
  return cvs.find(c => c.active) ?? cvs[0] ?? null;
}

// Titres proposables sous le nom. Le choix reste dans cette liste (plus le titre d'origine) :
// on oriente la lecture du recruteur sans inventer un métier que le CV ne montre pas.
export const TITLE_OPTIONS: Record<Lang, string[]> = {
  fr: ['Data Scientist', 'Machine Learning Engineer', 'Ingénieur IA', 'Data Scientist / ML Engineer', 'Ingénieur Data & IA'],
  en: ['Data Scientist', 'Machine Learning Engineer', 'AI Engineer', 'Data Scientist / ML Engineer', 'Data & AI Engineer'],
};

/**
 * Titre déduit SANS Claude de l'intitulé de l'offre : « Remote Machine Learning Engineer »,
 * « ML Engineer (H/F) », « Ingénieur Machine Learning » → « Machine Learning Engineer ».
 * Déterministe et gratuit : le modèle n'est consulté que si aucune règle ne s'applique.
 * Un intitulé qui combine data science et ML donne le titre combiné.
 */
const TITLE_RULES: { re: RegExp; title: Record<Lang, string> }[] = [
  { re: /\b(machine learning|ml) (engineer|ingenieur)|ingenieur (en )?(machine learning|ml)\b|\bmle\b|\bmlops\b/, title: { fr: 'Machine Learning Engineer', en: 'Machine Learning Engineer' } },
  { re: /\bdata scien(tist|ce)\b|\bscientifique des donnees\b/, title: { fr: 'Data Scientist', en: 'Data Scientist' } },
  { re: /\b(ai|ia|genai|llm|nlp) (engineer|ingenieur)|ingenieur (ia|genai|nlp|intelligence artificielle)\b|\bapplied scientist\b/, title: { fr: 'Ingénieur IA', en: 'AI Engineer' } },
];

export function titleFromOfferTitle(offerTitle: string, lang: Lang): string | null {
  const t = fold(offerTitle).replace(/[^a-z0-9]+/g, ' ').trim();
  const hits = TITLE_RULES.filter(r => r.re.test(t)).map(r => r.title[lang]);
  if (hits.includes('Data Scientist') && hits.includes('Machine Learning Engineer')) return 'Data Scientist / ML Engineer';
  return hits[0] ?? null;
}

const MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const MAX_OFFER_CHARS = 5_000;

const toolFor = (titles: string[]): Anthropic.Tool => ({
  name: 'tailor_cv',
  description: 'Enregistre le titre choisi et l’ordre des compétences adaptés à l’offre',
  input_schema: {
    type: 'object',
    properties: {
      // enum : le schéma lui-même interdit un titre hors liste (« Remote ML Engineer »…)
      title: { type: 'string', enum: titles, description: 'Un titre de la liste fournie' },
      skills: {
        type: 'array',
        description: 'Chaque ligne de compétences, avec ses éléments RÉORDONNÉS (les plus pertinents pour l’offre d’abord)',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            items: { type: 'array', items: { type: 'string' } },
          },
          required: ['label', 'items'],
        },
      },
    },
    required: ['title', 'skills'],
  },
});

const SYSTEM = `Tu adaptes un CV à une offre d'emploi SANS RIEN INVENTER.
Tu as deux leviers, et seulement deux :
1. Le titre sous le nom : choisis dans la liste fournie celui qui correspond le mieux à l'intitulé de l'offre, recopié exactement. Si aucun ne colle mieux que le titre actuel, garde le titre actuel.
2. L'ordre des éléments de chaque ligne de compétences : mets d'abord ceux que l'offre demande ou qui en sont les plus proches. Recopie chaque élément EXACTEMENT, sans en ajouter, en retirer ni en reformuler un seul.
Ne modifie pas les libellés des lignes.`;

/** Ce que Claude renvoie, nettoyé : titre dans la liste autorisée, lignes = permutations exactes. */
export function validateTailoring(raw: unknown, cv: CvStructure, lang: Lang): Tailoring {
  const r = (raw ?? {}) as { title?: unknown; skills?: unknown };
  const allowed = [cv.title, ...TITLE_OPTIONS[lang]].filter((t): t is string => !!t);
  const title = typeof r.title === 'string' ? allowed.find(t => fold(t) === fold(r.title as string)) ?? null : null;
  const proposed = Array.isArray(r.skills) ? (r.skills as { label?: unknown; items?: unknown }[]) : [];
  const skills: SkillLine[] = cv.skills.map(line => {
    const p = proposed.find(x => typeof x.label === 'string' && fold(x.label).trim() === fold(line.label).trim());
    const items = Array.isArray(p?.items) ? (p.items as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    // Remettre les libellés EXACTS de l'original (Claude a pu changer une casse) dans le nouvel ordre
    const ordered = items.map(i => line.items.find(o => fold(o).trim() === fold(i).trim())).filter((x): x is string => !!x);
    return { label: line.label, items: isPermutation(line.items, ordered) ? ordered : line.items };
  });
  return { title: title && title !== cv.title ? title : null, skills };
}

export interface OfferForPack { title: string; company: string; description: string; qualifications: string }

/** Demande l'adaptation à Claude (modèle rapide), puis la valide. */
export async function tailorCv(client: Anthropic, cv: CvStructure, offer: OfferForPack, lang: Lang): Promise<Tailoring> {
  if (cv.skills.length === 0 && !cv.title) return { title: null, skills: [] };
  const lines = cv.skills.map(s => `- ${s.label} : ${s.items.join(' | ')}`).join('\n');
  const allowed = [...new Set([cv.title, ...TITLE_OPTIONS[lang]].filter((t): t is string => !!t))];
  const tool = toolFor(allowed);
  const offerText = `${offer.title} — ${offer.company}\n${offer.description}\n${offer.qualifications}`.slice(0, MAX_OFFER_CHARS);
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 1500,
    system: SYSTEM,
    tools: [tool],
    tool_choice: { type: 'tool', name: tool.name },
    messages: [{
      role: 'user',
      content: `<titre_actuel>${cv.title ?? ''}</titre_actuel>\n<titres_possibles>\n${TITLE_OPTIONS[lang].join('\n')}\n</titres_possibles>\n<competences>\n${lines}\n</competences>\n\n<offre>\n${offerText}\n</offre>`,
    }],
  });
  const toolUse = message.content.find(b => b.type === 'tool_use');
  const tailoring = validateTailoring(toolUse?.input, cv, lang);
  // La règle sur l'intitulé l'emporte : c'est le mot que le recruteur a écrit lui-même
  const fromTitle = titleFromOfferTitle(offer.title, lang);
  if (fromTitle) tailoring.title = fromTitle !== cv.title ? fromTitle : null;
  return tailoring;
}

/** Résumé lisible des changements, pour la carte « Prête à envoyer ». */
export function describeTailoring(t: Tailoring | null, cv: CvStructure | null): string[] {
  if (!t || !cv) return [];
  const out: string[] = [];
  if (t.title) out.push(`Titre : « ${t.title} »`);
  for (const line of t.skills) {
    const before = cv.skills.find(s => s.label === line.label);
    if (before && before.items.join() !== line.items.join()) out.push(`${line.label} : ${line.items.slice(0, 3).join(', ')}… en tête`);
  }
  return out;
}
