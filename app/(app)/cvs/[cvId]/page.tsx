import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { requireUserId } from '@/lib/session';
import { getCvBytes } from '@/db/apply-packs';
import { docxPreview, isDocx } from '@/lib/docx-cv';
import { CvPreview } from '../../../components/CvPreview';

// Aperçu d'un CV de la bibliothèque (Profil → Mes CV). Un PDF s'ouvre déjà dans le navigateur :
// on y renvoie. Un Word est affiché ici, sans téléchargement.
export default async function CvPage({ params }: { params: Promise<{ cvId: string }> }) {
  const userId = await requireUserId();
  const { cvId } = await params;
  if (!z.string().uuid().safeParse(cvId).success) notFound();
  const file = await getCvBytes(userId, cvId);
  if (!file) notFound();
  if (!(await isDocx(file.data))) redirect(`/api/cvs/${cvId}`);
  const blocks = await docxPreview(file.data);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/profile#cv" className="text-sm text-gray-500 hover:text-gray-900">← Mes CV</Link>
          <h1 className="text-lg font-semibold">{file.name}</h1>
        </div>
        <a href={`/api/cvs/${cvId}`} className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white">Télécharger (Word)</a>
      </div>
      <CvPreview blocks={blocks} />
    </div>
  );
}
