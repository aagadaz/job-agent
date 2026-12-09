import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { requireUserId } from '@/lib/session';
import { getCvBytes, getPackForDownload } from '@/db/apply-packs';
import { docxPreview, isDocx, previewParagraphs, tailorDocx } from '@/lib/docx-cv';
import { CvPreview } from '../../../../components/CvPreview';

// Aperçu du CV ADAPTÉ d'une candidature préparée, sans téléchargement. Même génération que le
// téléchargement (CV d'origine + retouches), puis comparaison avec l'original pour surligner
// ce qui a été adapté pour cette offre.
export default async function PackCvPage({ params }: { params: Promise<{ offerId: string }> }) {
  const userId = await requireUserId();
  const { offerId } = await params;
  if (!z.string().uuid().safeParse(offerId).success) notFound();
  const pack = await getPackForDownload(userId, offerId);
  const file = pack?.cvId ? await getCvBytes(userId, pack.cvId) : null;
  if (!pack || !file) notFound();

  const word = await isDocx(file.data);
  const tailored = word && pack.tailoring ? await tailorDocx(file.data, pack.tailoring) : file.data;
  const blocks = word ? await docxPreview(tailored, file.data) : null;
  const changed = blocks ? previewParagraphs(blocks).filter(p => p.changed).length : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/apply" className="text-sm text-gray-500 hover:text-gray-900">← À envoyer</Link>
          <h1 className="text-lg font-semibold">CV pour « {pack.title} » · {pack.company}</h1>
          <p className="text-sm text-gray-500">
            {word
              ? changed > 0
                ? <><span className="rounded px-1" style={{ backgroundColor: '#fef3c7', color: '#92400e' }}>Surligné</span> : {changed} passage{changed > 1 ? 's' : ''} adapté{changed > 1 ? 's' : ''} pour cette offre. Le surlignage n&apos;apparaît pas dans le fichier.</>
                : 'Aucune adaptation pour cette offre : c’est ton CV d’origine.'
              : 'CV PDF : joint tel quel.'}
          </p>
        </div>
        <a href={`/api/packs/${offerId}/cv`} className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white">
          Télécharger ({word ? 'Word' : 'PDF'})
        </a>
      </div>
      {blocks ? <CvPreview blocks={blocks} highlight /> : (
        <iframe src={`/api/packs/${offerId}/cv?inline=1`} title="CV" className="h-[80vh] w-full rounded-md border" />
      )}
    </div>
  );
}
