"use client";
import { useRef, useState } from 'react';
import { API_BASE } from '@/lib/api';
import { csrfToken } from '@/lib/auth-api';
import { savedRouteForExport, routeActionError } from '@/lib/route-actions';
import type { SessionScope } from '@/lib/session-store';

import RouteFeedback from "./RouteFeedback";

export default function RouteActions({ scope, storageKey, professionKey }: { scope: SessionScope; storageKey: string; professionKey: string }) {
  const [downloading, setDownloading] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailNotice, setEmailNotice] = useState('');
  const [emailError, setEmailError] = useState('');
  const emailRequest = useRef<{ key: string; requestId: string } | null>(null);
  const emailInFlight = useRef(false);
  async function download() {
    if (downloading) return;
    setDownloading(true); setPdfError('');
    try {
      const { routeId, version } = await savedRouteForExport(scope, storageKey, professionKey, localStorage);
      const response = await fetch(`${API_BASE}/api/route/export/pdf?route_id=${encodeURIComponent(routeId)}&version=${version}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(routeActionError(response.status));
      if (!response.headers.get('content-type')?.includes('application/pdf')) throw new Error('Сервер не вернул PDF. Попробуй позже.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url;
      const encoded=response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      let filename='vector-route.pdf';
      if(encoded)try{const decoded=decodeURIComponent(encoded);if(!/[\\/]/.test(decoded)&&decoded.endsWith('.pdf'))filename=decoded;}catch{}
      link.download=filename;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) { setPdfError(error instanceof Error ? error.message : 'Не удалось скачать маршрут.'); }
    finally { setDownloading(false); }
  }

  async function sendPdfEmail() {
    if (emailInFlight.current) return;
    emailInFlight.current = true; setEmailBusy(true); setEmailError(''); setEmailNotice('');
    try {
      const { routeId, version } = await savedRouteForExport(scope, storageKey, professionKey, localStorage);
      const metadataResponse=await fetch(`${API_BASE}/api/route/export/pdf?route_id=${encodeURIComponent(routeId)}&version=${version}&metadata=1`,{credentials:'same-origin',cache:'no-store'});
      if(!metadataResponse.ok)throw new Error(routeActionError(metadataResponse.status));
      const metadata=await metadataResponse.json();
      const unifiedVersion=Number(metadata.unifiedVersion);
      if(!Number.isSafeInteger(unifiedVersion)||unifiedVersion<1)throw new Error('Не удалось получить актуальную версию общего маршрута.');
      const key = routeId + ':' + version + ':' + unifiedVersion;
      if (emailRequest.current?.key !== key) emailRequest.current = { key, requestId: crypto.randomUUID() };
      const token = csrfToken();
      if (!token) throw new Error('Войди в личный кабинет и подтверди почту.');
      const response = await fetch(`${API_BASE}/api/route/export/pdf`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': token },
        body: JSON.stringify({ route_id: routeId, version, unified_version: unifiedVersion, request_id: emailRequest.current.requestId }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.status !== 'sent') throw new Error(result?.error === 'delivery_in_progress' ? 'Письмо уже отправляется. Повтори проверку позже.' : routeActionError(response.status));
      setEmailNotice('PDF отправлен на подтверждённую почту аккаунта.');
    } catch (error) { setEmailError(error instanceof Error ? error.message : 'Не удалось отправить PDF.'); }
    finally { emailInFlight.current = false; setEmailBusy(false); }
  }

  if (scope.mode === 'demo') return <section className="vector-journey-panel"><p>Это демонстрационный маршрут. Пройди свою диагностику, чтобы скачать личный маршрут и оставить отзыв.</p></section>;
  return <>
  <section className="vector-journey-panel route-actions">
    <h2>Сохрани свой маршрут</h2>
    <p>PDF содержит сохранённые шаги и выбранные возможности. Для скачивания <a href="/account">войди в кабинет</a> и привяжи диагностику.</p>
    <button type="button" className="pill primary" disabled={downloading} onClick={() => void download()}>{downloading ? 'Готовим PDF…' : 'Скачать маршрут PDF'}</button>
    {pdfError && <p role="alert">{pdfError}</p>}
    <button type="button" className="pill outline" disabled={emailBusy} onClick={() => void sendPdfEmail()}>{emailBusy ? 'Отправляем PDF…' : 'Отправить PDF на почту'}</button>
    {emailNotice && <p role="status">{emailNotice}</p>}
    {emailError && <p role="alert">{emailError}</p>}
  </section>
  <RouteFeedback />
  </>;
}
