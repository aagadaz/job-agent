import { z } from 'zod';
import { auth } from '@/auth';
import { getCvFile } from '@/db/cvs';
import { DOCX_MIME } from '@/lib/docx-cv';

// Téléchargement du fichier d'origine d'un CV (PDF ou Word). Requête filtrée par l'utilisateur de la SESSION :
// le CV d'un autre donne la même 404 qu'un CV inexistant.
export async function GET(_req: Request, { params }: { params: Promise<{ cvId: string }> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) return new Response('Non connecté', { status: 401 });
  const { cvId } = await params;
  if (!z.string().uuid().safeParse(cvId).success) return new Response('Introuvable', { status: 404 });

  const file = await getCvFile(userId, cvId);
  if (!file) return new Response('Introuvable', { status: 404 });
  const word = /\.docx$/i.test(file.fileName);
  return new Response(new Uint8Array(file.data), {
    headers: {
      'Content-Type': word ? DOCX_MIME : 'application/pdf',
      // PDF inline : s'ouvre dans l'aperçu du navigateur (Safari sur iPhone) ; Word : téléchargé.
      // Nom encodé (accents)
      'Content-Disposition': `${word ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
