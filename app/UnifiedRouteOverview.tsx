"use client";

import {useEffect,useState} from "react";
import {API_BASE} from "@/lib/api";
import {programCategory,programKey,type OpportunityProgram} from "@/lib/opportunity-catalog";

type Hypothesis = {professionId?:string;catalogProfessionId?:string;title?:string;programs?:OpportunityProgram[];trials?:{id?:string;title?:string}[]};
type Item = {key:string;kind:"program"|"trial"|"step"|"unknown";id:string;sources:{professionKey:string;savedId:string;version:number}[]};
type State = {sessionId:string;kind:"loading"|"error"} | {sessionId:string;kind:"ready";items:Item[]};

function titleFor(item:Item,hypotheses:Hypothesis[],grade:number) {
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

export default function UnifiedRouteOverview({sessionId,hypotheses,grade,revision,onOpenProfession}:{sessionId:string;hypotheses:Hypothesis[];grade:number;revision:string;onOpenProfession:(id:string)=>void}){
  const [state,setState]=useState<State>({sessionId,kind:"loading"});
  const [retry,setRetry]=useState(0);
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
    <p>Здесь собраны синхронизированные возможности из всех исследованных направлений. Детали и изменения доступны в соответствующем направлении.</p>
    {!current||current.kind==="loading"?<p role="status">Загружаем общий список…</p>:current.kind==="error"?<><p role="status">Не удалось загрузить общий список. Сохранённые данные не удалены.</p><button className="pill outline" type="button" onClick={()=>setRetry(value=>value+1)}>Обновить общий список</button></>:current.kind==="ready"&&current.items.length===0?<p>Пока нет синхронизированных возможностей.</p>:current.kind==="ready"?<div className="vector-journey-recommendations">{current.items.map(item=><article className="vector-journey-recommendation" key={item.key}>
      <h3>{titleFor(item,hypotheses,grade)}</h3>
      {item.sources.map((source,index)=>{
        const hypothesis=hypotheses.find(h=>String(h.professionId)===source.professionKey||String(h.catalogProfessionId)===source.professionKey);
        return <div key={source.professionKey+":"+index}><p>{hypothesis?.title||"Ранее исследованное направление"}</p>{hypothesis?.professionId&&<button type="button" className="pill outline small" onClick={()=>onOpenProfession(String(hypothesis.professionId))}>Открыть направление</button>}</div>;
      })}
    </article>)}</div>:null}
  </section>;
}
