"use client";

import {useEffect,useState} from "react";
import {API_BASE} from "@/lib/api";
import {programCategory,programKey,type OpportunityProgram} from "@/lib/opportunity-catalog";

type Hypothesis = {professionId?:string;catalogProfessionId?:string;title?:string;programs?:OpportunityProgram[];trials?:{id?:string;title?:string}[]};
type Progress = {status:"planned"|"in_progress"|"done"|"skipped";reflection:"useful"|"unsure"|"not_useful"|null;completedAt:string|null;updatedAt:string|null};
const initialProgress:Progress={status:"planned",reflection:null,completedAt:null,updatedAt:null};
const statusLabels={planned:"Запланировано",in_progress:"В процессе",done:"Выполнено",skipped:"Пропущено"};
type Item = {key:string;kind:"program"|"trial"|"step"|"unknown";id:string;title?:string|null;progress?:Progress;sources:{professionKey:string;savedId:string;version:number}[]};
type State = {sessionId:string;kind:"loading"|"error"} | {sessionId:string;kind:"ready";items:Item[]};

function titleFor(item:Item,hypotheses:Hypothesis[],grade:number) {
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

export default function UnifiedRouteOverview({sessionId,hypotheses,grade,revision,onOpenProfession,onRemoved,canRemove}:{sessionId:string;hypotheses:Hypothesis[];grade:number;revision:string;onOpenProfession:(id:string)=>void;onRemoved:()=>void;canRemove:(sources:Item["sources"])=>boolean}){
  const [state,setState]=useState<State>({sessionId,kind:"loading"});
  const [retry,setRetry]=useState(0);
  const [removing,setRemoving]=useState<string|null>(null);
  const [notice,setNotice]=useState("");
  async function remove(item:Item){
    if(removing)return;
    if(!canRemove(item.sources)){setNotice("Сначала синхронизируй несохранённые изменения в исходном направлении.");return;}
    setRemoving(item.key);setNotice("");
    try{
      const response=await fetch(`${API_BASE}/api/education-route/unified`,{method:"DELETE",headers:{"Content-Type":"application/json","X-Session-ID":sessionId},body:JSON.stringify({key:item.key,sources:item.sources}),cache:"no-store"});
      if(response.status===409){setNotice("Маршрут изменился. Проверь актуальный список и повтори действие.");setRetry(v=>v+1);onRemoved();return;}
      if(!response.ok)throw new Error("remove_failed");
      setState(previous=>previous.kind==="ready"&&previous.sessionId===sessionId?{...previous,items:previous.items.filter(value=>value.key!==item.key)}:previous);
      setNotice("Возможность убрана из общего маршрута.");setRetry(v=>v+1);onRemoved();
    }catch{setNotice("Не удалось убрать возможность. Обнови список и повтори действие.");}finally{setRemoving(null);}
  }
  async function changeProgress(item:Item,progress:Pick<Progress,"status"|"reflection">){
    if(removing)return;
    if(!canRemove(item.sources)){setNotice("Сначала синхронизируй несохранённые изменения в исходном направлении.");return;}
    setRemoving(item.key);setNotice("");
    try{
      const response=await fetch(`${API_BASE}/api/education-route/unified`,{method:"PATCH",headers:{"Content-Type":"application/json","X-Session-ID":sessionId},body:JSON.stringify({key:item.key,sources:item.sources,progress}),cache:"no-store"});
      if(response.status===409){setNotice("Маршрут изменился. Проверь актуальный список и повтори действие.");setRetry(v=>v+1);onRemoved();return;}
      if(!response.ok)throw new Error("progress_failed");
      setNotice("Прогресс сохранён.");setRetry(v=>v+1);onRemoved();
    }catch{setNotice("Не удалось сохранить прогресс. Повтори действие.");}finally{setRemoving(null);}
  }
  useEffect(()=>{
    const controller=new AbortController();
    setState({sessionId,kind:"loading"});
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
  const current=state.sessionId===sessionId?state:null;
  return <section className="vector-journey-panel" aria-label="Единый список сохранённых возможностей">
    <h2>Все сохранённые возможности</h2>
    <p>Здесь собраны синхронизированные возможности из всех исследованных направлений. Можно убрать возможность сразу из всех направлений.</p>
    {notice&&<p role="status">{notice}</p>}
    {current?.kind==="ready"&&current.items.filter(item=>["planned","in_progress"].includes((item.progress??initialProgress).status)).length>7&&<p role="status">Маршрут перегружен: в нём больше семи активных возможностей. Можно продолжать добавление, но выбери ближайшие шаги.</p>}
    {!current||current.kind==="loading"?<p role="status">Загружаем общий список…</p>:current.kind==="error"?<><p role="status">Не удалось загрузить общий список. Сохранённые данные не удалены.</p><button className="pill outline" type="button" onClick={()=>setRetry(value=>value+1)}>Обновить общий список</button></>:current.kind==="ready"&&current.items.length===0?<p>Пока нет синхронизированных возможностей.</p>:current.kind==="ready"?<div className="vector-journey-recommendations">{current.items.map(item=>{const progress=item.progress??initialProgress;const title=titleFor(item,hypotheses,grade);return <article className="vector-journey-recommendation" key={item.key}>
      <h3>{title}</h3>
      {item.sources.map((source,index)=>{
        const hypothesis=hypotheses.find(h=>String(h.professionId)===source.professionKey||String(h.catalogProfessionId)===source.professionKey);
        return <div key={source.professionKey+":"+index}><p>{hypothesis?.title||"Ранее исследованное направление"}</p>{hypothesis?.professionId&&<button type="button" className="pill outline small" onClick={()=>onOpenProfession(String(hypothesis.professionId))}>Открыть направление</button>}</div>;
      })}
      <label>Статус <select aria-label={`Статус: ${title}`} value={progress.status} disabled={removing!==null} onChange={event=>void changeProgress(item,{status:event.target.value as Progress["status"],reflection:progress.reflection})}>{Object.entries(statusLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      {progress.completedAt&&<p>Выполнено: {new Date(progress.completedAt).toLocaleDateString("ru-RU")}</p>}
      {(progress.status==="done"||progress.status==="skipped"||progress.reflection)&&<label>Рефлексия (необязательно) <select aria-label={`Рефлексия: ${title}`} value={progress.reflection??""} disabled={removing!==null} onChange={event=>void changeProgress(item,{status:progress.status,reflection:(event.target.value||null) as Progress["reflection"]})}><option value="">Не выбрана</option><option value="useful">Полезно</option><option value="unsure">Пока не уверен</option><option value="not_useful">Не пригодилось</option></select></label>}
      <button type="button" className="pill outline small" disabled={removing!==null} onClick={()=>void remove(item)}>{removing===item.key?"Убираем…":"Убрать из общего маршрута"}</button>
    </article>})}</div>:null}
  </section>;
}
