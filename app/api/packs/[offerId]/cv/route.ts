import { z } from 'zod';
import { auth } from '@/auth';
import { getCvBytes, getPackForDownload } from '@/db/apply-packs';
import { DOCX_MIME, isDocx, tailorDocx } from '@/lib/docx-cv';

// CV d'une candidature préparée. Le fichier adapté n'est stocké nulle part : il est régénéré à
// chaque téléchargement à partir du CV d'origine et des retouches enregistrées (déterministe,
// et le CV d'origine reste la seule source à tenir à jour). Filtré par l'utilisateur de la session.
export async function GET(req: Request, { params }: { params: Promise<{ offerId: string }> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) return new Response('Non connecté', { status: 401 });
  const { offerId } = await params;
  if (!z.string().uuid().safeParse(offerId).success) return new Response('Introuvable', { status: 404 });

  const pack = await getPackForDownload(userId, offerId);
  const file = pack?.cvId ? await getCvBytes(userId, pack.cvId) : null;
  if (!pack || !file) return new Response('Introuvable', { status: 404 });

  const word = await isDocx(file.data);
  const body = word && pack.tailoring ? await tailorDocx(file.data, pack.tailoring) : file.data;
  // Nom lisible par le recruteur : « CV_Agadazi_Kering.docx » (base du fichier + entreprise)
  const base = file.fileName.replace(/\.(pdf|docx)$/i, '').replace(/\s+/g, '_').slice(0, 60);
  const company = pack.company.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const name = `${base}${company ? `_${company}` : ''}.${word ? 'docx' : 'pdf'}`;
  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': word ? DOCX_MIME : 'application/pdf',
      // ?inline=1 : PDF affiché dans l'aperçu de la plateforme (iframe) au lieu d'être téléchargé
      'Content-Disposition': `${!word && new URL(req.url).searchParams.get('inline') === '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
