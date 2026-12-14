"use client";

import {useEffect,useState} from "react";
import {API_BASE} from "@/lib/api";
import {programCategory,programKey,type OpportunityProgram} from "@/lib/opportunity-catalog";

type Hypothesis = {professionId?:string;catalogProfessionId?:string;title?:string;programs?:OpportunityProgram[];trials?:{id?:string;title?:string}[]};
type Progress = {status:"planned"|"in_progress"|"done"|"skipped";reflection:"useful"|"unsure"|"not_useful"|null;completedAt:string|null;updatedAt:string|null};
const initialProgress:Progress={status:"planned",reflection:null,completedAt:null,updatedAt:null};
export const statusLabels={planned:"Запланировано",in_progress:"В процессе",done:"Выполнено",skipped:"Пропущено"};
type Item = {key:string;kind:"program"|"trial"|"step"|"unknown";id:string;title?:string|null;sourceUrl?:string|null;progress?:Progress;sources:{routeId?:string;professionKey:string;savedId:string;version:number}[]};
export function routeItemAnchor(key:string) { return `route-item-${key}`; }
type State = {sessionId:string;kind:"error"} | {sessionId:string;kind:"ready";items:Item[]};

export function titleFor(item:Item,hypotheses:Hypothesis[],grade:number) {
  if(item.title!==undefined)return item.title||"Сохранённая возможность: подробности пока недоступны";
  if(grade>=6){
    for(const hypothesis of hypotheses){
      for(const program of hypothesis.programs??[]){
        if(grade<9 && programCategory(program)!=="clubs")continue;
        if(item.kind==="program" && programKey(program,hypothesis.professionId).toLowerCase()===item.key)
          return program.title||program.name||"Образовательная возможность";
      }
      if(item.kind==="trial"||item.kind==="unknown"){
        const trial=hypothesis.trials?.find(value=>String(value.id).toLowerCase()===item.id);
        if(trial?.title)return trial.title;
      }
    }
  }
  if(item.kind==="step"&&grade>=6)return "Самостоятельное задание";
  return "Сохранённая возможность: подробности пока недоступны";
}

export function useUnifiedRoute(
  sessionId: string | null,
  revision: number,
  canWrite: (sources: Item["sources"]) => boolean,
  onChanged: () => void,
) {
  const [state,setState]=useState<State | null>(null);
  const [retry,setRetry]=useState(0);
  const [pending,setPending]=useState<string|null>(null);
  const [notice,setNotice]=useState("");
  function refresh() {
    setRetry(value => value + 1);
  }
  async function change(item: Item, progress?: Pick<Progress, "status" | "reflection">) {
    if (!sessionId || pending) return;
    if (!canWrite(item.sources)) {
      setNotice("Сначала синхронизируй несохранённые изменения в исходном направлении.");
      return;
    }
    setPending(item.key);
    setNotice("");
    try {
      const response = await fetch(`${API_BASE}/api/education-route/unified`, {
        method: progress ? "PATCH" : "DELETE",
        headers: { "Content-Type": "application/json", "X-Session-ID": sessionId },
        body: JSON.stringify({ key: item.key, sources: item.sources, ...(progress ? { progress } : {}) }),
        cache: "no-store",
      });
      if (response.status === 409) {
        setNotice("Маршрут изменился. Проверь актуальный список и повтори действие.");
      } else {
        if (!response.ok) throw new Error("route_change_failed");
        if (!progress) {
          setState(previous => previous?.kind === "ready" && previous.sessionId === sessionId
            ? { ...previous, items: previous.items.filter(value => value.key !== item.key) }
            : previous);
        }
        setNotice(progress ? "Прогресс сохранён." : "Возможность убрана из общего маршрута.");
      }
      refresh();
      onChanged();
    } catch {
      setNotice(progress ? "Не удалось сохранить прогресс. Повтори действие." : "Не удалось убрать возможность. Обнови список и повтори действие.");
    } finally {
      setPending(null);
    }
  }
  useEffect(() => {
    setNotice("");
    setState(null);
  }, [sessionId]);
  useEffect(()=>{
    if(!sessionId)return;
    const controller=new AbortController();
    void fetch(`${API_BASE}/api/education-route/unified`,{headers:{"X-Session-ID":sessionId},cache:"no-store",signal:controller.signal})
      .then(async response=>{
        if(!response.ok)throw new Error("route_unavailable");
        const payload=await response.json() as {items?:Item[]};
        if(!Array.isArray(payload.items))throw new Error("invalid_route");
        if(!controller.signal.aborted)setState({sessionId,kind:"ready",items:payload.items});
      })
      .catch(()=>{if(!controller.signal.aborted)setState({sessionId,kind:"error"})});
    return()=>controller.abort();
  },[sessionId,revision,retry]);
  return { current: state?.sessionId === sessionId ? state : null, pending, notice, refresh, change };
}

export default function UnifiedRouteOverview({plan,hypotheses,grade,onOpenProfession}:{
  plan: ReturnType<typeof useUnifiedRoute>; hypotheses: Hypothesis[]; grade: number; onOpenProfession: (id:string)=>void;
}) {
  const { current, pending, notice, change, refresh } = plan;
  return <section id="saved-route-opportunities" className="vector-journey-panel" aria-label="Единый список сохранённых возможностей">
    <h2>Все сохранённые возможности</h2>
    <p>Здесь собраны синхронизированные возможности из всех исследованных направлений. Можно убрать возможность сразу из всех направлений.</p>
    {notice&&<p role="status">{notice}</p>}
    {current?.kind==="ready"&&current.items.filter(item=>["planned","in_progress"].includes((item.progress??initialProgress).status)).length>7&&<p role="status">Маршрут перегружен: в нём больше семи активных возможностей. Можно продолжать добавление, но выбери ближайшие шаги.</p>}
    {!current?<p role="status">Загружаем общий список…</p>:current.kind==="error"?<><p role="status">Не удалось загрузить общий список.</p><button className="pill outline" type="button" onClick={refresh}>Обновить общий список</button></>:current.items.length===0?<p>Пока нет синхронизированных возможностей.</p>:<div className="vector-journey-recommendations">{current.items.map(item=>{const progress=item.progress??initialProgress;const title=titleFor(item,hypotheses,grade);return <article id={routeItemAnchor(item.key)} className="vector-journey-recommendation" key={item.key}>
      <h3>{title}</h3>
      {[...new Set(item.sources.map(source=>source.professionKey))].map(professionKey=>{
        const hypothesis=hypotheses.find(h=>String(h.professionId)===professionKey||String(h.catalogProfessionId)===professionKey);
        return <div key={professionKey}><p>{hypothesis?.title||"Ранее исследованное направление"}</p>{hypothesis?.professionId&&<button type="button" className="pill outline small" onClick={()=>onOpenProfession(String(hypothesis.professionId))}>Открыть направление</button>}</div>;
      })}
      <label>Статус <select aria-label={`Статус: ${title}`} value={progress.status} disabled={pending!==null} onChange={event=>void change(item,{status:event.target.value as Progress["status"],reflection:progress.reflection})}>{Object.entries(statusLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      {progress.completedAt&&<p>Выполнено: {new Date(progress.completedAt).toLocaleDateString("ru-RU")}</p>}
      {(progress.status==="done"||progress.status==="skipped"||progress.reflection)&&<label>Рефлексия (необязательно) <select aria-label={`Рефлексия: ${title}`} value={progress.reflection??""} disabled={pending!==null} onChange={event=>void change(item,{status:progress.status,reflection:(event.target.value||null) as Progress["reflection"]})}><option value="">Не выбрана</option><option value="useful">Полезно</option><option value="unsure">Пока не уверен</option><option value="not_useful">Не пригодилось</option></select></label>}
      <button type="button" className="pill outline small" disabled={pending!==null} onClick={()=>void change(item)}>Убрать из общего маршрута</button>
    </article>})}</div>}
  </section>;
}
