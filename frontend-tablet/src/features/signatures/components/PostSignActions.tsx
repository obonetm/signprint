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
 <div className="flex flex-col items-center justify-center h-full gap-8 p-8 bg-surface-soft animate-in fade-in duration-300">
 
 <div className="text-center">
 <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-emerald-100 mb-6">
 <CheckCircle2 size={40} className="text-emerald-500"/>
 </div>
 <h2 className="text-3xl font-bold text-ink mb-2">Documento Firmado</h2>
 <p className="text-text-secondary">¿Desea realizar alguna acción adicional?</p>
 </div>

 <div className="w-full max-w-md space-y-4">
 
 {/* Action: Print */}
 <button
 onClick={handlePrint}
 disabled={isPrinting}
 className="w-full flex items-center justify-between p-5 rounded-xl bg-white border border-hairline hover:border-brand-500 hover: transition-all group disabled:opacity-50"
 >
 <div className="flex items-center gap-4">
 <div className="w-12 h-12 rounded-full bg-orange-50 text-orange-500 flex items-center justify-center group- transition-transform">
 {isPrinting ? <Loader2 className="animate-spin"size={24} /> : <Printer size={24} />}
 </div>
 <div className="text-left">
 <p className="font-semibold text-ink text-lg">Imprimir copia</p>
 <p className="text-sm text-text-secondary">Enviar a la impresora de la planta</p>
 </div>
 </div>
 <ChevronRight className="text-text-neutral group-hover:text-brand-500 transition-colors"/>
 </button>

 <div className="pt-6 border-t border-hairline mt-8">
 <button
 onClick={onClose}
 disabled={isPrinting}
 className="w-full py-4 text-text-secondary hover:text-ink font-medium rounded-xl hover:bg-hairline-soft/50 transition-colors"
 >
 Finalizar sin hacer nada más
 </button>
 </div>

 </div>
 </div>
 );
}
