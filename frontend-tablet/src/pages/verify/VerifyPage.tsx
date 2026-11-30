import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, BadgeCheck, FileSearch, FileX2, FileWarning, Loader2, ShieldCheck, ShieldOff, Upload, Archive } from 'lucide-react';
import {
  canHashInBrowser, csvFromLocation, fileSha256, hashMatch, formatDateTime, formatDay, friendlyName, lookupCsv, normalizeCsv,
  TIMESTAMP_TEXT, lateTimestampText, type LookupOutcome, type VerificationResult,
} from '../../lib/verification';
import { PRODUCT_NAME } from '../../lib/brand';

type FileCheck =
  | { state: 'idle' }
  | { state: 'hashing'; name: string }
  | { state: 'done'; name: string; sha256: string; match: boolean; previous?: boolean }
  | { state: 'error'; message: string };

/**
 * Página pública /verificar (funcionalidad A6): consulta un documento firmado por su CSV y comprueba
 * en el navegador que una copia del PDF es exactamente la que se selló. El archivo nunca se envía.
 */
export const VerifyPage: React.FC = () => {
  const [input, setInput] = useState(() => csvFromLocation(window.location.search));
  const [loading, setLoading] = useState(false);
  const [outcome, setOutcome] = useState<LookupOutcome | null>(null);
  const [fileCheck, setFileCheck] = useState<FileCheck>({ state: 'idle' });
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const consult = useCallback(async (raw: string) => {
    const csv = normalizeCsv(raw);
    setFileCheck({ state: 'idle' });
    if (!csv) {
      setOutcome({ kind: 'invalid', message: 'El código tiene 16 caracteres, en 4 grupos: XXXX-XXXX-XXXX-XXXX. Lo encontrará en el pie de cada página.' });
      return;
    }
    setInput(csv);
    setLoading(true);
    setOutcome(await lookupCsv(csv));
    setLoading(false);
  }, []);

  useEffect(() => { document.title = `Verificación de documentos · ${PRODUCT_NAME}`; }, []);

  // Llegada desde el QR: consulta directa
  useEffect(() => {
    const fromQr = csvFromLocation(window.location.search);
    if (fromQr) void consult(fromQr);
  }, [consult]);

  const result: VerificationResult | null = outcome?.kind === 'found' ? outcome.result : null;

  const checkFile = async (file: File | undefined) => {
    if (!file || !result?.signedPdfSha256) return;
    if (!canHashInBrowser()) {
      setFileCheck({ state: 'error', message: 'Este navegador no permite calcular la huella aquí: abra esta página por HTTPS.' });
      return;
    }
    setFileCheck({ state: 'hashing', name: file.name });
    try {
      const sha256 = await fileSha256(file);
      setFileCheck({ state: 'done', name: file.name, sha256, match: hashMatch(result, sha256) !== null, previous: hashMatch(result, sha256) === 'previous' });
    } catch {
      setFileCheck({ state: 'error', message: 'No se pudo leer el archivo.' });
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center gap-3">
          <ShieldCheck className="w-7 h-7 text-blue-600 shrink-0" aria-hidden />
          <div>
            <h1 className="text-lg font-semibold leading-tight">Verificación de documentos firmados</h1>
            <p className="text-sm text-slate-500">Compruebe la autenticidad de un documento con su código seguro de verificación (CSV)</p>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
        <form
          className="bg-white rounded-xl border border-slate-200 p-5 space-y-3"
          onSubmit={e => { e.preventDefault(); void consult(input); }}
        >
          <label htmlFor="csv" className="block text-sm font-medium">Código seguro de verificación</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="csv"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
              className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3 py-2 font-mono tracking-wider uppercase focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <FileSearch className="w-4 h-4" aria-hidden />}
              Consultar
            </button>
          </div>
          <p className="text-xs text-slate-500">Aparece en el pie de cada página del documento, junto al código QR.</p>
        </form>

        {outcome && outcome.kind !== 'found' && (
          <div role="alert" className="flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
            <FileWarning className="w-5 h-5 shrink-0 mt-0.5" aria-hidden />
            <p>{outcome.message}</p>
          </div>
        )}

        {result && (
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden" aria-label="Resultado de la verificación">
            {result.status === 'VALID' ? (
              <div className="flex gap-3 items-center bg-emerald-50 border-b border-emerald-200 px-5 py-4 text-emerald-900">
                <BadgeCheck className="w-6 h-6 shrink-0" aria-hidden />
                <div>
                  <p className="font-semibold">Documento firmado y registrado</p>
                  <p className="text-sm">El código corresponde a un documento firmado en este centro.</p>
                </div>
              </div>
            ) : (
              <div className="flex gap-3 items-center bg-slate-100 border-b border-slate-200 px-5 py-4 text-slate-800">
                <Archive className="w-6 h-6 shrink-0" aria-hidden />
                <div>
                  <p className="font-semibold">Plazo de conservación finalizado</p>
                  <p className="text-sm">El documento se firmó en este centro, pero ya no se conserva. Aún puede comprobar si su copia es la original.</p>
                </div>
              </div>
            )}

            {result.revocation && (
              <div role="note" id="verify-revoked" className="flex gap-3 items-center bg-amber-50 border-b border-amber-200 px-5 py-3 text-amber-900">
                <FileX2 className="w-5 h-5 shrink-0" aria-hidden />
                <p className="text-sm">
                  <strong>Consentimiento revocado el {formatDateTime(result.revocation.revokedAt)}.</strong> El paciente lo revocó por escrito
                  {result.revocation.csv ? <> (documento de revocación <span className="font-mono">{result.revocation.csv}</span>)</> : null}. Este PDF no se ha modificado.
                </p>
              </div>
            )}
            {result.revokes && (
              <div role="note" className="flex gap-3 items-center bg-amber-50 border-b border-amber-200 px-5 py-3 text-amber-900">
                <FileX2 className="w-5 h-5 shrink-0" aria-hidden />
                <p className="text-sm">
                  <strong>Documento de revocación.</strong> Revoca el consentimiento del documento
                  {result.revokes.csv ? <> <span className="font-mono">{result.revokes.csv}</span></> : null}.
                </p>
              </div>
            )}
            {result.consent === 'REJECTED' && (
              <div role="note" className="flex gap-3 items-center bg-red-50 border-b border-red-200 px-5 py-3 text-red-900">
                <Ban className="w-5 h-5 shrink-0" aria-hidden />
                <p className="text-sm"><strong>Consentimiento denegado.</strong> El interesado no otorgó su consentimiento; el documento se selló para dejar constancia de la negativa.</p>
              </div>
            )}

            <dl className="grid grid-cols-1 sm:grid-cols-[12rem_1fr] gap-x-4 gap-y-2 px-5 py-4 text-sm">
              <dt className="text-slate-500">CSV</dt><dd className="font-mono">{result.csv}</dd>
              <dt className="text-slate-500">Departamento</dt><dd>{result.department}</dd>
              <dt className="text-slate-500">Tipo de documento</dt><dd>{result.template ?? '—'}</dd>
              <dt className="text-slate-500">Firmado el</dt><dd>{formatDateTime(result.signedAt)}</dd>
              <dt className="text-slate-500">Firmantes</dt>
              <dd>
                {result.signers.length === 0 ? '—' : (
                  <ul className="space-y-1">
                    {result.signers.map(s => (
                      <li key={s.order}>
                        {s.roleLabel}: {(() => {
                          const consenting = s.role === 'PATIENT' || s.role === 'REPRESENTATIVE';
                          if (result.consent === 'REJECTED' && consenting) return s.status === 'SIGNED' ? 'firmó su negativa' : 'denegó sin firmar';
                          return s.status === 'SIGNED' ? 'firmó' : 'no firmó';
                        })()}
                        {s.status === 'SIGNED' && s.evidenceLevel ? <span className="text-slate-500"> · nivel de evidencia {s.evidenceLevel}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
              <dt className="text-slate-500">Sello electrónico</dt>
              <dd>
                {result.seal?.subject ? (
                  <div className="space-y-1">
                    <p>{friendlyName(result.seal.subject)}</p>
                    <p className="text-slate-500">Emitido por {friendlyName(result.seal.issuer)}{result.seal.notAfter ? ` · vigente hasta el ${formatDay(result.seal.notAfter)}` : ''}</p>
                    {result.seal.testCertificate ? (
                      // SEC-9: el servidor selló con su certificado de PRUEBAS: el documento no tiene validez legal
                      <p className="text-red-700 font-semibold">Sellado con un CERTIFICADO DE PRUEBAS: este documento no tiene validez legal y debe volver a firmarse.</p>
                    ) : result.seal.selfSigned && (
                      <p className="text-amber-700">Certificado autofirmado (instalación de pruebas): no lo reconocerán los validadores externos.</p>
                    )}
                  </div>
                ) : 'Sin datos del certificado'}
                {result.seal?.timestamp && <p className="text-slate-500 mt-1">{TIMESTAMP_TEXT[result.seal.timestamp]}</p>}
                {result.lateTimestampAt && <p className="text-slate-500 mt-1">{lateTimestampText(formatDay(result.lateTimestampAt))}</p>}
                {result.padesLevel === 'B-LTA' && (
                  <p className="text-slate-500 mt-1">
                    Firma de conservación a largo plazo (PAdES B-LTA){result.archiveExpiresAt ? `: sello de archivo vigente hasta el ${formatDay(result.archiveExpiresAt)}, se renueva automáticamente.` : '.'}
                  </p>
                )}
              </dd>
            </dl>

            <div className="border-t border-slate-200 px-5 py-4 space-y-3">
              <h2 className="font-semibold">¿Es su copia la original?</h2>
              {result.signedPdfSha256 ? (
                <>
                  <div
                    onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={e => { e.preventDefault(); setDragOver(false); void checkFile(e.dataTransfer.files[0]); }}
                    className={`rounded-lg border-2 border-dashed p-5 text-center text-sm ${dragOver ? 'border-blue-500 bg-blue-50' : 'border-slate-300'}`}
                  >
                    <Upload className="w-6 h-6 mx-auto text-slate-400 mb-2" aria-hidden />
                    <p>Arrastre aquí el PDF o{' '}
                      <button type="button" className="text-blue-600 underline" onClick={() => fileInput.current?.click()}>selecciónelo</button>
                    </p>
                    <p className="text-xs text-slate-500 mt-1">La comprobación se hace en este equipo: el archivo no se envía a ningún sitio.</p>
                    <input ref={fileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={e => void checkFile(e.target.files?.[0])} />
                  </div>

                  {fileCheck.state === 'hashing' && (
                    <p className="flex items-center gap-2 text-sm text-slate-600"><Loader2 className="w-4 h-4 animate-spin" aria-hidden />Calculando la huella de {fileCheck.name}…</p>
                  )}
                  {fileCheck.state === 'error' && <p role="alert" className="text-sm text-amber-800">{fileCheck.message}</p>}
                  {fileCheck.state === 'done' && (fileCheck.match ? (
                    <div role="status" className="flex gap-3 rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-emerald-900 text-sm">
                      <ShieldCheck className="w-5 h-5 shrink-0" aria-hidden />
                      <p><strong>Coincide.</strong> «{fileCheck.name}» es exactamente el documento que se selló: no se ha modificado ni un byte.{fileCheck.previous && ' Es una copia anterior a la última renovación del sello de tiempo de archivo; el contenido firmado es el mismo.'}</p>
                    </div>
                  ) : (
                    <div role="alert" className="flex gap-3 rounded-lg bg-red-50 border border-red-200 p-3 text-red-900 text-sm">
                      <ShieldOff className="w-5 h-5 shrink-0" aria-hidden />
                      <div>
                        <p><strong>No coincide.</strong> «{fileCheck.name}» no es el archivo que se selló con este código: puede ser otro documento, una versión modificada o una copia impresa y escaneada.</p>
                        <p className="mt-1 font-mono text-xs break-all text-red-700">Huella del archivo: {fileCheck.sha256}</p>
                      </div>
                    </div>
                  ))}
                  <p className="text-xs text-slate-500 break-all">Huella SHA-256 registrada: <span className="font-mono">{result.signedPdfSha256}</span></p>
                </>
              ) : (
                <p className="text-sm text-slate-500">No hay huella registrada para este documento.</p>
              )}
              <p className="text-xs text-slate-500">
                La firma electrónica del PDF (PAdES) también puede validarse con Adobe Acrobat Reader, AutoFirma o el servicio VALIDe.
              </p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
};
