import { z } from 'zod';

export const uploadDocumentSchema = z.object({
  originPc: z.string()
    .min(1, 'El campo originPc es obligatorio')
    // Removemos <, > y otros caracteres potencialmente peligrosos de XSS
    .transform(val => val.replace(/[<>'"/;`%]/g, '').trim()),
  filename: z.string()
    .min(1, 'El campo filename es obligatorio')
    // Removemos caracteres peligrosos pero dejamos puntos y guiones
    .transform(val => val.replace(/[<>'"/;`%]/g, '').trim()),
  templateId: z.string().optional()
});
