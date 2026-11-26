import { useState } from 'react';
import { Printer, CheckCircle2, ChevronRight, Loader2 } from 'lucide-react';
import api from '../../../lib/api';
import { notify } from '../../../lib/notify';

interface PostSignActionsProps {
 documentId: string;
 onClose: () => void;
}

export function PostSignActions({ documentId, onClose }: PostSignActionsProps) {
 const [isPrinting, setIsPrinting] = useState(false);

 const handlePrint = async () => {
 try {
 setIsPrinting(true);
 await api.post(`/api/documents/${documentId}/print`);
 onClose();
 } catch (err) {
 console.error('Error al imprimir:', err);
 notify.error('Error al enviar a la impresora. Verifique la configuración IT.');
 } finally {
 setIsPrinting(false);
 }
 };

 return (
 <div className="flex flex-col items-center justify-center h-full gap-8 p-8 bg-surface-soft dark:bg-surface-dark animate-in fade-in duration-300">
 
 <div className="text-center">
 <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-emerald-100 dark:bg-emerald-900/30 mb-6">
 <CheckCircle2 size={40} className="text-emerald-500"/>
 </div>
 <h2 className="text-3xl font-bold text-ink dark:text-white mb-2">Documento Firmado</h2>
 <p className="text-text-secondary dark:text-text-neutral">¿Desea realizar alguna acción adicional?</p>
 </div>

 <div className="w-full max-w-md space-y-4">
 
 {/* Action: Print */}
 <button
 onClick={handlePrint}
 disabled={isPrinting}
 className="w-full flex items-center justify-between p-5 rounded-xl bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 hover:border-brand-500 dark:hover:border-brand-500 hover: transition-all group disabled:opacity-50"
 >
 <div className="flex items-center gap-4">
 <div className="w-12 h-12 rounded-full bg-orange-50 dark:bg-orange-900/20 text-orange-500 flex items-center justify-center group- transition-transform">
 {isPrinting ? <Loader2 className="animate-spin"size={24} /> : <Printer size={24} />}
 </div>
 <div className="text-left">
 <p className="font-semibold text-ink dark:text-white text-lg">Imprimir copia</p>
 <p className="text-sm text-text-secondary dark:text-text-neutral">Enviar a la impresora de la planta</p>
 </div>
 </div>
 <ChevronRight className="text-text-neutral group-hover:text-brand-500 transition-colors"/>
 </button>

 <div className="pt-6 border-t border-hairline dark:border-hairline/30/60 mt-8">
 <button
 onClick={onClose}
 disabled={isPrinting}
 className="w-full py-4 text-text-secondary hover:text-ink dark:text-text-neutral dark:hover:text-white font-medium rounded-xl hover:bg-hairline-soft/50 dark:hover:bg-surface-dark-elevated transition-colors"
 >
 Finalizar sin hacer nada más
 </button>
 </div>

 </div>
 </div>
 );
}
