import { useState } from 'react';
import { ArrowLeft, ExternalLink, Loader2, FileText, Calendar, Trash2, User, Filter, FileX2 } from 'lucide-react';
import { RevocationDialog } from '../../components/documents/RevocationDialog';
import type { Document } from '../../types';
import { PinVerification } from '../../components/auth/PinVerification';
import { FilterBar } from '../../components/ui/FilterBar';
import { useSignedDocuments } from '../../features/documents/hooks/useSignedDocuments';
import { notify } from '../../lib/notify';

interface SignedDocumentsListProps {
  onBack: () => void;
}

export function SignedDocumentsList({ onBack }: SignedDocumentsListProps) {
  const {
    documents,
    filteredDocuments,
    isLoading,
    hasMore,
    isLoadingMore,
    loadMore,
    pendingAction,
    setPendingAction,
    searchTerm,
    setSearchTerm,
    templateFilter,
    setTemplateFilter,
    pcFilter,
    setPcFilter,
    operatorFilter,
    setOperatorFilter,
    uniqueTemplates,
    uniquePcs,
    uniqueOperators,
    handleOpenPdfClick,
    handleDeleteClick,
    handlePinSuccess,
    getOperatorInfo
  } = useSignedDocuments();
  /** B5: documento cuya revocación se va a generar */
  const [revoking, setRevoking] = useState<Document | null>(null);

  return (
    <div className="flex h-full bg-surface-soft dark:bg-surface-dark font-sans p-8 overflow-y-auto w-full">
      {revoking && <RevocationDialog documentId={revoking.id} documentName={revoking.filename} onClose={() => setRevoking(null)}/>}
      <div className="max-w-7xl mx-auto w-full">
        {/* Back Button */}
        <div className="mb-6 block w-full">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-2 text-text-secondary hover:text-ink dark:text-text-neutral dark:hover:text-white transition-colors font-medium text-sm"
          >
            <ArrowLeft size={16} /> Volver a la Bandeja
          </button>
        </div>

        {/* Header */}
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-ink dark:text-white">Documentos Firmados</h1>
            <p className="text-text-secondary mt-1">Historial de documentos completados listos para descargar o imprimir</p>
          </div>
          <button
            onClick={() => notify.info("Los documentos firmados ahora se gestionan y sirven de forma segura desde la API privada de Clinical-Print-Air.")}
            className="bg-surface-strong hover:bg-hairline-soft dark:bg-surface-dark-elevated dark:hover:bg-surface-dark text-text-primary dark:text-text-muted px-5 py-2.5 rounded-xl font-medium flex items-center gap-2 transition-colors border border-hairline dark:border-hairline/50"
          >
            <ExternalLink size={18} /> Acceder a la Carpeta Local
          </button>
        </div>

        {/* Filters */}
        <FilterBar
          searchTerm={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder="Buscar documento, origen, profesional..."
          filters={[
            {
              id: 'template',
              value: templateFilter,
              onChange: setTemplateFilter,
              options: uniqueTemplates,
              allLabel: 'Todas las Plantillas'
            },
            {
              id: 'pc',
              value: pcFilter,
              onChange: setPcFilter,
              options: uniquePcs,
              allLabel: 'Todos los Orígenes'
            },
            {
              id: 'operator',
              value: operatorFilter,
              onChange: setOperatorFilter,
              options: uniqueOperators,
              allLabel: 'Todos los Profesionales'
            }
          ]}
        />

        {/* Content */}
        <div className="bg-white dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 overflow-x-auto mb-32">
          {isLoading ? (
            <div className="p-12 flex flex-col items-center justify-center text-text-neutral">
              <Loader2 className="animate-spin mb-4" size={32} />
              <p>Cargando documentos...</p>
            </div>
          ) : filteredDocuments.length === 0 ? (
            <div className="p-12 text-center">
              <div className="bg-surface-soft dark:bg-surface-dark w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                {documents.length === 0 ? <FileText className="text-text-neutral" size={24} /> : <Filter className="text-text-neutral" size={24} />}
              </div>
              <h3 className="text-lg font-semibold text-ink dark:text-white mb-2">{documents.length === 0 ? 'No hay documentos' : 'Sin resultados'}</h3>
              <p className="text-text-secondary max-w-sm mx-auto">
                {documents.length === 0 ? 'Aún no se ha firmado ningún documento. Los documentos completados aparecerán aquí.' : 'No hay documentos que coincidan con los filtros actuales.'}
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-soft dark:bg-surface-dark/50 border-b border-hairline dark:border-hairline/30">
                  <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
                    Documento
                  </th>
                  <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
                    Profesional
                  </th>
                  <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
                    Fecha de Firma
                  </th>
                  <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider text-right">
                    Acciones
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {filteredDocuments.map((doc) => (
                  <tr key={doc.id} className="hover:bg-surface-soft/50 dark:hover:bg-surface-dark-elevated/50 transition-colors">
                    <td className="py-2 px-6">
                      <div className="flex items-center gap-2">
                        <FileText className="text-green-500 dark:text-green-400" size={16} />
                        <span className="font-medium text-ink dark:text-white truncate max-w-[200px] md:max-w-[300px]" title={doc.filename}>
                          {doc.filename}
                        </span>
                        <span className="text-xs text-text-neutral ml-1">
                          #{doc.id.substring(0, 6)}
                        </span>
                        {doc.revokedAt && (
                          <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded" title="El paciente revocó este consentimiento">
                            Revocado el {new Date(doc.revokedAt).toLocaleDateString('es-ES')}
                          </span>
                        )}
                        {doc.revokesDocumentId && (
                          <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">Revocación</span>
                        )}
                        {doc.consentDecision === 'REJECTED' && (
                          <span className="text-[10px] font-semibold text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded" title="El interesado no otorgó su consentimiento">
                            Denegado
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-6">
                      <div className="flex items-center gap-2 text-sm text-text-primary dark:text-text-muted whitespace-nowrap">
                        <User size={14} className="text-text-neutral" />
                        <span className="font-medium">{getOperatorInfo(doc)}</span>
                      </div>
                    </td>
                    <td className="py-2 px-6">
                      <div className="flex items-center gap-2 text-text-secondary dark:text-text-muted text-sm whitespace-nowrap">
                        <Calendar size={14} />
                        <span>
                          {doc.signedAt 
                            ? new Date(doc.signedAt).toLocaleDateString('es-ES', { 
                                year: 'numeric', month: 'short', day: 'numeric', 
                                hour: '2-digit', minute: '2-digit'
                              }) 
                            : 'Desconocida'}
                        </span>
                      </div>
                    </td>
                    <td className="py-2 px-6 text-right space-x-2 flex justify-end whitespace-nowrap">
                      <button
                        onClick={() => handleOpenPdfClick(doc)}
                        disabled={!doc.signedPdfPath}
                        className="inline-flex items-center gap-1.5 text-brand-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-medium text-xs transition-colors bg-brand-500/10 hover:bg-blue-100 dark:bg-brand-500/10 dark:hover:bg-blue-900/50 px-3 py-1.5 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <ExternalLink size={14} /> Ver PDF
                      </button>
                      {!doc.revokedAt && !doc.revokesDocumentId && doc.consentDecision !== 'REJECTED' && doc.signedPdfPath && (
                        <button
                          onClick={() => setRevoking(doc)}
                          className="inline-flex items-center gap-1.5 text-amber-700 font-medium text-xs bg-amber-50 hover:bg-amber-100 px-3 py-1.5 rounded-md"
                          title="El paciente revoca por escrito su consentimiento"
                        >
                          <FileX2 size={14} /> Revocar
                        </button>
                      )}
                      <button
                        onClick={() => handleDeleteClick(doc)}
                        className="inline-flex items-center gap-1.5 text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300 font-medium text-xs transition-colors bg-red-50 hover:bg-red-100 dark:bg-red-900/30 dark:hover:bg-red-900/50 px-3 py-1.5 rounded-md"
                      >
                        <Trash2 size={14} /> Eliminar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {/* SEC-2: el histórico llega por páginas */}
          {!isLoading && hasMore && (
            <div className="p-4 flex justify-center border-t border-hairline">
              <button
                onClick={() => void loadMore()}
                disabled={isLoadingMore}
                className="inline-flex items-center gap-2 text-brand-600 font-medium text-sm bg-brand-500/10 hover:bg-brand-500/20 px-4 py-2 rounded-md disabled:opacity-50"
              >
                {isLoadingMore && <Loader2 className="animate-spin" size={16} />}
                Cargar más documentos
              </button>
            </div>
          )}
        </div>
      </div>

      {pendingAction && (
        <PinVerification 
          document={pendingAction.doc}
          title={pendingAction.type === 'delete' ? 'Eliminar Documento' : 'Ver Documento'}
          subtitle={
            pendingAction.type === 'delete' 
              ? 'Introduce tu PIN para confirmar la eliminación.'
              : 'Introduce tu PIN para ver este documento firmado.'
          }
          onSuccess={handlePinSuccess}
          onCancel={() => setPendingAction(null)}
        />
      )}
    </div>
  );
}
