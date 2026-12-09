import JSZip from 'jszip';
import { DOMParser, XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import { fold } from './text';

// Lecture et retouche d'un CV Word (.docx), sans Word.
//
// Un .docx est une archive ZIP ; le texte est dans word/document.xml (format WordprocessingML) :
//   <w:p>            un paragraphe
//     <w:r>          un « run » : un morceau de texte avec UNE mise en forme
//       <w:rPr>…     sa mise en forme (gras, police, taille)
//       <w:t>Python, </w:t>
// Word découpe librement un paragraphe en runs (une correction, un changement de langue
// suffisent) : « Langages: » peut tenir en 3 runs. On raisonne donc sur le texte du paragraphe,
// puis on réécrit les runs concernés en gardant leur mise en forme.
//
// Les retouches sont VOLONTAIREMENT limitées et vérifiables : changer le titre (parmi une liste)
// et réordonner les éléments d'une ligne de compétences. Aucun mot n'est ajouté au CV.

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DOC_PATH = 'word/document.xml';
const MAX_DOCX_BYTES = 4 * 1024 * 1024;

export interface SkillLine { label: string; items: string[] }
export interface CvStructure { title: string | null; skills: SkillLine[] }
/** Une puce d'expérience ou de projet. `label` = début en gras jusqu'aux deux-points (gardé tel quel). */
export interface Bullet { id: number; label: string; body: string }
/** Reformulation acceptée d'une puce : `original` sert à vérifier que le CV n'a pas changé depuis. */
export interface BulletRewrite { id: number; original: string; text: string; fromOffer: string[] }
export interface Tailoring { title: string | null; skills: SkillLine[]; bullets?: BulletRewrite[] }

/** Est-ce une archive .docx (ZIP qui contient word/document.xml) ? */
export async function isDocx(data: Uint8Array): Promise<boolean> {
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) return false; // « PK » : signature ZIP
  try {
    return !!(await JSZip.loadAsync(data)).file(DOC_PATH);
  } catch {
    return false;
  }
}

async function load(data: Uint8Array): Promise<{ zip: JSZip; doc: Document }> {
  if (data.length > MAX_DOCX_BYTES) throw new Error('Fichier Word trop lourd');
  const zip = await JSZip.loadAsync(data);
  const xml = await zip.file(DOC_PATH)?.async('string');
  if (!xml) throw new Error('Ce fichier n’est pas un document Word (.docx)');
  return { zip, doc: new DOMParser().parseFromString(xml, 'text/xml') };
}

const byTag = (el: Document | Element, tag: string) => Array.from(el.getElementsByTagNameNS(W, tag));

/** Texte d'un run : <w:t>, tabulations et retours à la ligne. */
function runText(r: Element): string {
  let s = '';
  for (const child of Array.from(r.childNodes)) {
    const el = child as Element;
    if (el.localName === 't') s += el.textContent ?? '';
    else if (el.localName === 'tab') s += '\t';
    else if (el.localName === 'br') s += '\n';
  }
  return s;
}

const runsOf = (p: Element) => byTag(p, 'r');
const paragraphText = (p: Element) => runsOf(p).map(runText).join('');

/** Texte brut du CV, un paragraphe par ligne (pour Claude : notation, lettre). */
export async function docxText(data: Uint8Array): Promise<string> {
  const { doc } = await load(data);
  return byTag(doc, 'p').map(paragraphText).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Découpe « RAG, LangChain, embeddings (HuggingFace, OpenAI),ChromaDB » en éléments, sans couper
 * à l'intérieur des parenthèses.
 */
export function splitItems(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map(x => x.replace(/\s+/g, ' ').trim().replace(/\.$/, '')).filter(Boolean);
}

const SKILL_HEADINGS = new Set(['competences', 'competencestechniques', 'skills', 'technicalskills', 'hardskills']);
const norm = (s: string) => fold(s).replace(/[^a-z]/g, '');
const isHeading = (text: string) => /[A-ZÀ-Ý]{3}/.test(text) && text === text.toUpperCase() && !text.includes(':');

interface Located { p: Element; text: string }

const BULLET_SECTIONS = new Set([
  'experiences', 'experience', 'experiencesprofessionnelles', 'experienceprofessionnelle', 'professionalexperience', 'workexperience',
  'projets', 'projects', 'projetspersonnels', 'personalprojects', 'projetsacademiques', 'academicprojects',
]);

/** Run en gras : <w:b/> (ou <w:b w:val="1"/>) dans sa mise en forme. */
function isBold(r: Element): boolean {
  const b = byTag(r, 'b')[0];
  if (!b) return false;
  const v = b.getAttributeNS(W, 'val') || b.getAttribute('w:val');
  return v !== '0' && v !== 'false';
}

/** Longueur du libellé en gras « Pipeline de machine learning: » (espaces suivants compris), 0 s'il n'y en a pas. */
function labelLength(p: Element): number {
  const runs = runsOf(p);
  let bold = '';
  for (const r of runs) {
    if (!isBold(r)) break;
    bold += runText(r);
  }
  const full = paragraphText(p);
  // Deux-points dans le gras (« Libellé: ») ou juste après, hors gras (« Libellé » puis « : … »)
  let colon = bold.indexOf(':');
  if (colon < 0 && bold.trim()) {
    const next = /^\s*:/.exec(full.slice(bold.length));
    if (next) colon = bold.length + next[0].length - 1;
  }
  if (colon < 0) return 0;
  let end = colon + 1;
  while (end < full.length && /\s/.test(full[end])) end++;
  return end;
}

/** Puces (paragraphes numérotés) des sections Expériences et Projets, dans l'ordre du document. */
function locateBullets(doc: Document): { p: Element; bullet: Bullet }[] {
  const out: { p: Element; bullet: Bullet }[] = [];
  let section = '';
  for (const p of byTag(doc, 'p')) {
    const text = paragraphText(p).trim();
    if (!text) continue;
    if (isHeading(text)) { section = norm(text); continue; }
    if (!BULLET_SECTIONS.has(section) || byTag(p, 'numPr').length === 0) continue;
    const full = paragraphText(p);
    const cut = labelLength(p);
    out.push({ p, bullet: { id: out.length, label: full.slice(0, cut).trim(), body: full.slice(cut).trim() } });
  }
  return out;
}

export async function readBullets(data: Uint8Array): Promise<Bullet[]> {
  const { doc } = await load(data);
  return locateBullets(doc).map(x => x.bullet);
}

/** Le titre (2e paragraphe non vide, sous le nom) et les lignes « Libellé : a, b, c » de la section compétences. */
function locate(doc: Document): { title: Located | null; skills: (Located & SkillLine)[] } {
  const paragraphs = byTag(doc, 'p').map(p => ({ p, text: paragraphText(p).trim() })).filter(x => x.text);
  const second = paragraphs[1];
  const title = second && second.text.length <= 80 && !/[@|]/.test(second.text) ? second : null;

  const skills: (Located & SkillLine)[] = [];
  const start = paragraphs.findIndex(x => SKILL_HEADINGS.has(norm(x.text)));
  if (start >= 0) {
    for (const x of paragraphs.slice(start + 1)) {
      if (isHeading(x.text)) break;
      const colon = x.text.indexOf(':');
      if (colon <= 0) continue;
      skills.push({ ...x, label: x.text.slice(0, colon).trim(), items: splitItems(x.text.slice(colon + 1)) });
    }
  }
  return { title, skills };
}

export async function readCvStructure(data: Uint8Array): Promise<CvStructure> {
  const { doc } = await load(data);
  const { title, skills } = locate(doc);
  return { title: title?.text ?? null, skills: skills.map(({ label, items }) => ({ label, items })) };
}

/** Remplace le texte d'un run (garde sa mise en forme) ; xml:space="preserve" garde les espaces. */
function setRunText(r: Element, text: string) {
  for (const child of Array.from(r.childNodes)) {
    const name = (child as Element).localName;
    if (name === 't' || name === 'tab' || name === 'br') r.removeChild(child);
  }
  const t = r.ownerDocument!.createElementNS(W, 'w:t');
  t.setAttribute('xml:space', 'preserve');
  t.appendChild(r.ownerDocument!.createTextNode(text));
  r.appendChild(t);
}

/**
 * Réécrit la partie d'un paragraphe qui suit la position `keep` (en caractères) : le run où
 * tombe la coupure garde son début, le texte neuf va dans le premier run qui portait la suite
 * (donc avec SA mise en forme : non gras après « Langages: »), les runs suivants sont retirés.
 */
function rewriteAfter(p: Element, keep: number, text: string) {
  const runs = runsOf(p);
  let pos = 0;
  let target: Element | null = null;
  for (const r of runs) {
    const t = runText(r);
    const start = pos;
    pos += t.length;
    if (pos <= keep) continue;                      // run entièrement dans la partie gardée
    if (start < keep) {                            // run coupé : on garde son début
      setRunText(r, t.slice(0, keep - start));
      continue;
    }
    if (!target) { target = r; continue; }         // 1er run de la suite : il recevra le texte
    r.parentNode?.removeChild(r);                  // suite : retirée
  }
  if (target) setRunText(target, text);
  else {
    // Pas de run après la coupure (cas limite) : on clone le dernier run
    const last = runs[runs.length - 1];
    const clone = last.cloneNode(true) as Element;
    setRunText(clone, text);
    last.parentNode?.insertBefore(clone, last.nextSibling);
  }
}

/** Même multiset d'éléments (ordre libre) : garantit qu'on ne fait que RÉORDONNER. */
export function isPermutation(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const key = (xs: readonly string[]) => [...xs].map(x => fold(x).replace(/\s+/g, ' ').trim()).sort().join('\u0000');
  return key(a) === key(b);
}

/**
 * Applique une adaptation au .docx et renvoie le nouveau fichier. Défensif : une ligne de
 * compétences dont les éléments ne sont pas une permutation de l'original est laissée telle quelle.
 */
export async function tailorDocx(data: Uint8Array, tailoring: Tailoring): Promise<Buffer> {
  const { zip, doc } = await load(data);
  const { title, skills } = locate(doc);

  if (title && tailoring.title && tailoring.title !== title.text) {
    rewriteAfter(title.p, 0, tailoring.title);
  }
  for (const wanted of tailoring.skills) {
    const line = skills.find(s => norm(s.label) === norm(wanted.label));
    if (!line || !isPermutation(line.items, wanted.items)) continue;
    const colon = line.text.indexOf(':');
    // Les espaces de tête du paragraphe ont été retirés par trim() : on recale la position
    const lead = paragraphText(line.p).length - paragraphText(line.p).trimStart().length;
    rewriteAfter(line.p, lead + colon + 1, ` ${wanted.items.join(', ')}`);
  }

  // Puces reformulées : appliquées seulement si la puce du fichier est TOUJOURS celle qui a été
  // reformulée (CV remplacé entre-temps → puce différente → on n'y touche pas)
  if (tailoring.bullets?.length) {
    const located = locateBullets(doc);
    for (const rw of tailoring.bullets) {
      const target = located[rw.id];
      if (!target || fold(target.bullet.body) !== fold(rw.original)) continue;
      const cut = labelLength(target.p);
      rewriteAfter(target.p, cut, rw.text);
    }
  }

  zip.file(DOC_PATH, new XMLSerializer().serializeToString(doc));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
