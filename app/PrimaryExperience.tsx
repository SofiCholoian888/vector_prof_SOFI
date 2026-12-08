"use client";
import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";

import { useEffect, useMemo, useState } from "react";
import { API_BASE } from "@/lib/api";
import { activityTitles, interestCards } from "@/lib/age-view";
import { browserStorage, sessionHeader, type SessionScope } from "@/lib/session-store";
import "./primary-experience.css";

type Activity = { id: string; title: string; description: string; steps: string[]; duration: string; adult: boolean; organization?: string; municipality?: string; cost?: string; format?: string; sourceUrl?: string };
type Stage = "interests" | "activities" | "route" | "reflection" | "complete";
type Reflection = { feeling: "useful" | "unsure" | "not_useful"; difficulty: string; next: string };
const icons = ["🌿","⚙️","🎨","🤝","🔎","🎲"];
const initialReflection: Reflection = {feeling:"useful",difficulty:"clear",next:"try"};

function Guides({message, snow="snegurochka_pointing", lesh="leshii_gesture"}:{message:string;snow?:string;lesh?:string}) {
  const leshPath = `/assets/mascots/leshii/${lesh.endsWith(".webp") ? lesh : `${lesh}.png`}`;
  return <div className="primary-guides">
    <Image src={`/assets/mascots/snegurochka/${snow}.png`} alt="Снегурочка" {...imageSize(`/assets/mascots/snegurochka/${snow}.png`)} sizes="(max-width: 700px) 45vw, 240px" />
    <div className="primary-guide-bubble" role="note"><span aria-hidden="true">✦ </span>{message}</div>
    <Image src={leshPath} alt="Леший" {...imageSize(leshPath)} sizes="(max-width: 700px) 45vw, 240px" />
  </div>;
}

export default function PrimaryExperience({result, grade, scope, notice, onRestart}:{
  result: Record<string, unknown> | null; grade: number; scope: SessionScope; notice?: string; onRestart:()=>void
}) {
  const [stage,setStage]=useState<Stage>("interests");
  const [hydrated,setHydrated]=useState(false);
  const [selected,setSelected]=useState<string[]>([]);
  const [completed,setCompleted]=useState<string[]>([]);
  const [reflection,setReflection]=useState<Reflection>(initialReflection);
  const [saving,setSaving]=useState(false);
  const [saveState,setSaveState]=useState<"idle"|"saved"|"error">("idle");
  const [expanded,setExpanded]=useState<string|null>(null);
  const key = "vector:primary:journey:" + (scope.mode==="demo" ? "demo:"+scope.studentId : "own") + ":" + String(result?.recommendationId ?? "current");
  const interests = useMemo(()=>interestCards(result?.interestTags),[result]);
  const activities = useMemo<Activity[]>(()=>{
    const records = Array.isArray(result?.activities) ? result.activities : [];
    const allowed = new Set(activityTitles(records).map(item=>item.id));
    return records.flatMap((value):Activity[]=>{
      if(!value || typeof value!=="object")return [];
      const item=value as Record<string,unknown>;
      if(typeof item.id!=="string" || !allowed.has(item.id) || typeof item.title!=="string")return [];
      const org=item.organization && typeof item.organization==="object" ? item.organization as Record<string,unknown> : null;
      return [{id:item.id,title:item.title,description:typeof item.description==="string"?item.description:"",
        steps:[],duration:typeof item.durationMinutes==="number"?item.durationMinutes+" мин":"",
        adult:true,organization:typeof org?.name==="string"?org.name:undefined,
        municipality:typeof item.municipality==="string"?item.municipality:undefined,
        cost:typeof item.cost==="string"?item.cost:undefined,
        format:typeof item.format==="string"?item.format:undefined,
        sourceUrl:typeof item.sourceUrl==="string" && /^https:\/\//.test(item.sourceUrl)?item.sourceUrl:undefined}];
    });
  },[result]);
  const hasCatalogActivities = activities.length>0;

  useEffect(()=>{
    setHydrated(false);
    try {
      const raw=browserStorage(scope).getItem(key); if(!raw)return;
      const data=JSON.parse(raw);
      if(Array.isArray(data.selected))setSelected(data.selected.filter((v:unknown)=>typeof v==="string"));
      if(Array.isArray(data.completed))setCompleted(data.completed.filter((v:unknown)=>typeof v==="string"));
      if(data.reflection && typeof data.reflection==="object")setReflection({...initialReflection,...data.reflection});
      if(["interests","activities","route","reflection","complete"].includes(data.stage))setStage(data.stage);
      if(data.saveState==="saved")setSaveState("saved");
    }catch{}finally{setHydrated(true)}
  },[key]);
  useEffect(()=>{if(!hydrated)return;try{browserStorage(scope).setItem(key,JSON.stringify({selected,completed,reflection,stage,saveState}))}catch{}},[hydrated,key,selected,completed,reflection,stage,saveState]);

  const go=(next:Stage)=>{setStage(next);window.scrollTo({top:0,behavior:"smooth"})};
  const chosen=activities.filter(a=>selected.includes(a.id));
  const toggle=(id:string)=>setSelected(prev=>prev.includes(id)?prev.filter(v=>v!==id):[...prev,id]);
  const toggleDone=(id:string)=>setCompleted(prev=>prev.includes(id)?prev.filter(v=>v!==id):[...prev,id]);
  async function submitReflection(){
    if(saving)return;
    setSaving(true);setSaveState("idle");
    try {
      const headers=sessionHeader(scope,browserStorage(scope));
      if(!headers)throw new Error("Сессия не найдена. Рефлексия сохранена только в этом браузере.");
      const response=await fetch(API_BASE+"/api/reflection",{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify({
        rating:reflection.feeling,
        comment:JSON.stringify({version:"primary-v1",grade,difficulty:reflection.difficulty,next:reflection.next,activityIds:selected,completedIds:completed})
      })});
      if(!response.ok)throw new Error("Сервер не подтвердил сохранение.");
      setSaveState("saved");go("complete");
    }catch{setSaveState("error");go("complete")}finally{setSaving(false)}
  }
  const stages:[Stage,string][]=[["interests","Мои интересы"],["activities","Что попробовать"],["route","Мой маршрут"],["reflection","Дневник открытий"]];
  return <section className="primary-world">
    <div className="primary-world-head"><span className="primary-chip">1–5 классы · {grade} класс</span><span className="primary-chip secondary">✦ Моё путешествие открытий</span></div>
    <div className="primary-world-steps" aria-label="Этапы путешествия">{stages.map(([id,title],index)=><button key={id} type="button" className={stage===id?"active":""} onClick={()=>go(id)}><span>{index+1}</span>{title}</button>)}</div>
    {stage==="interests"&&<><div className="primary-world-hero">
      <Image src="/assets/mascots/snegurochka/snegurochka_checkpoint.webp" alt="" width={512} height={512} sizes="(max-width: 700px) 40vw, 260px" />
      <div><span className="primary-kicker">✓ Результаты диагностики</span><h1>Тебе интересно многое!</h1><p>{typeof result?.summary==="string"?result.summary:"Ты исследовал свои интересы. Теперь можно попробовать разные занятия и узнать о себе ещё больше."}</p>{notice&&<p className="primary-note">{notice}</p>}</div>
      <Image src="/assets/mascots/leshii/leshii_surprise.webp" alt="Леший с блокнотом" width={512} height={512} sizes="(max-width: 700px) 40vw, 260px" />
    </div><Guides message="Твои интересы — это подсказки, а не оценки. Можно попробовать разные занятия!" snow="snegurochka_idea_left" lesh="leshii_gesture"/><div className="primary-panel"><h2>♡ Твои интересы</h2>{interests.length?<div className="primary-interest-grid">{interests.map((item,i)=><article key={item.label} className="primary-interest-card"><span aria-hidden="true">{icons[i%icons.length]}</span><h3>{item.label}</h3>{item.why && <p>{item.why}</p>}</article>)}</div>:<p>AI пока не выделил подтверждённые интересы. Можно выбрать занятие для свободного исследования — это не персональная рекомендация.</p>}</div><div className="primary-actions"><button className="primary-cta" onClick={()=>go("activities")}>Что можно попробовать →</button></div></>}
    {stage==="activities"&&<><div className="primary-page-heading"><Image src="/assets/mascots/leshii/leshii_map.png" alt="Леший с картой" width={1312} height={1199} sizes="(max-width: 700px) 40vw, 260px" /><div><span className="primary-kicker">Следующий шаг</span><h1>Выбери приключение!</h1><p>{hasCatalogActivities?"Здесь активности, полученные из каталога рекомендаций.":"Пока AI не подобрал подходящие занятия из каталога. Попробуй вернуться к вопросам или обсуди интересы со взрослым."}</p></div></div>
      <Guides message="Выбери то, что хочется попробовать. Можно взять несколько заданий!" snow="snegurochka_pointing" lesh="leshii_map"/>{!activities.length&&<div className="primary-panel"><p>Подходящих занятий пока нет. Мы не будем придумывать рекомендации вместо каталога.</p></div>}<div className="primary-activity-grid">{activities.map(a=><article key={a.id} className="primary-activity-card"><h3>{a.title}</h3>{a.description.trim()&&!/^[-–—]+$/.test(a.description.trim())&&<p>{a.description}</p>}<div className="primary-activity-meta">{a.duration&&<span>◷ {a.duration}</span>}{a.municipality&&<span>{a.municipality}</span>}{a.cost&&<span>{a.cost}</span>}{a.organization&&<span>{a.organization}</span>}{a.format&&<span>{a.format}</span>}{a.adult&&<span>С участием взрослого</span>}</div>{a.sourceUrl&&<a href={a.sourceUrl} target="_blank" rel="noopener noreferrer">Подробнее у организатора ↗</a>}<button type="button" className={selected.includes(a.id)?"primary-outline chosen":"primary-outline"} aria-pressed={selected.includes(a.id)} onClick={()=>toggle(a.id)}>{selected.includes(a.id)?"✓ В моём маршруте":"+ Добавить в маршрут"}</button></article>)}</div>
      <div className="primary-actions"><button className="primary-outline" onClick={()=>go("interests")}>← Интересы</button><button className="primary-cta" disabled={!selected.length} onClick={()=>go("route")}>Мой маршрут ({selected.length}) →</button></div></>}
    {stage==="route"&&<><div className="primary-page-heading"><Image src="/assets/mascots/snegurochka/snegurochka_sit_notebook.png" alt="Снегурочка с блокнотом" width={1199} height={1312} sizes="(max-width: 700px) 40vw, 260px" /><div><span className="primary-kicker">Мои открытия</span><h1>Мой маршрут</h1><p>Выбирай, что попробовать. Отмечай выполненное только после настоящего задания.</p></div></div>
      <Guides message="Задания можно выполнять в своём темпе. Попроси взрослого помочь, если понадобится!" snow="snegurochka_sit_notebook" lesh="leshii_checklist"/>{chosen.length?<div className="primary-route-list">{chosen.map((a,i)=><article key={a.id} className="primary-route-item"><div className="primary-route-number">{i+1}</div><div><h3>{a.title}</h3>{a.description.trim()&&!/^[-–—]+$/.test(a.description.trim())&&<p>{a.description}</p>}<button className="primary-text-button" onClick={()=>setExpanded(expanded===a.id?null:a.id)}>{expanded===a.id?"Скрыть шаги":"Как выполнить задание ↓"}</button>{expanded===a.id&&(a.steps.length?<ol>{a.steps.map(step=><li key={step}>{step}</li>)}</ol>:<p>Подробные шаги не предоставлены каталогом. Открой ссылку организатора для условий участия.</p>)}</div><label className="primary-done"><input type="checkbox" checked={completed.includes(a.id)} onChange={()=>toggleDone(a.id)}/> Выполнено</label></article>)}</div>:<div className="primary-panel"><p>В маршруте ещё нет заданий.</p><button className="primary-outline" onClick={()=>go("activities")}>Выбрать задание</button></div>}
      <div className="primary-actions"><button className="primary-outline" onClick={()=>go("activities")}>← К заданиям</button><button className="primary-cta" onClick={()=>go("reflection")}>Заполнить дневник →</button></div></>}
    {stage==="reflection"&&<><div className="primary-page-heading"><Image src="/assets/mascots/leshii/leshii_encourage.webp" alt="" width={512} height={512} sizes="(max-width: 700px) 40vw, 260px" /><div><span className="primary-kicker">Последний этап</span><h1>Дневник открытий</h1><p>Расскажи, как прошло путешествие. Здесь нет неправильных ответов!</p></div></div>
      <Guides message="Расскажи, что тебе понравилось. Любой ответ подходит!" snow="snegurochka_thinking" lesh="leshii_thinking"/><div className="primary-panel primary-reflection"><h2>Как тебе путешествие?</h2><div className="primary-choice-row">{([["useful","😍","Очень понравилось"],["unsure","🙂","Было интересно"],["not_useful","😐","Не очень понравилось"]] as const).map(([id,emoji,label])=><button key={id} className={reflection.feeling===id?"selected":""} onClick={()=>setReflection(v=>({...v,feeling:id}))}><span>{emoji}</span>{label}</button>)}</div>
      <h2>Что было сложным?</h2><div className="primary-radio-list">{[["clear","Всё было понятно"],["choose","Было трудно выбирать"],["questions","Некоторые вопросы были непонятны"]].map(([id,label])=><label key={id}><input type="radio" checked={reflection.difficulty===id} onChange={()=>setReflection(v=>({...v,difficulty:id}))}/>{label}</label>)}</div>
      <h2>Что хочешь делать дальше?</h2><div className="primary-radio-list">{[["try","Попробовать новое задание"],["share","Показать открытия взрослому"],["later","Вернуться позже"]].map(([id,label])=><label key={id}><input type="radio" checked={reflection.next===id} onChange={()=>setReflection(v=>({...v,next:id}))}/>{label}</label>)}</div></div>
      <div className="primary-actions"><button className="primary-outline" onClick={()=>go("route")}>← Мой маршрут</button><button className="primary-cta" disabled={saving} onClick={submitReflection}>{saving?"Сохраняем…":"Завершить путешествие →"}</button></div></>}
    {stage==="complete"&&<><div className="primary-world-hero primary-finale"><Image src="/assets/mascots/snegurochka/snegurochka_goal.webp" alt="Снегурочка" width={512} height={512} sizes="(max-width: 700px) 40vw, 260px" /><div><span className="primary-kicker">★ Путешествие завершено</span><h1>Моя карта открытий</h1><p>Ты исследовал свои интересы и выбрал, что попробовать дальше. Твои интересы могут меняться — и это здорово!</p></div><Image src="/assets/mascots/leshii/leshii_goal.webp" alt="Леший" width={512} height={512} sizes="(max-width: 700px) 40vw, 260px" /></div>
      <Guides message="Это твоя карта открытий! Сохрани идеи и возвращайся к ним, когда захочешь." snow="snegurochka_celebrate" lesh="leshii_goal.webp"/><div className="primary-panel"><h2>Мои интересы</h2>{interests.length?<div className="primary-tags">{interests.map(({label})=><span key={label}>{label}</span>)}</div>:<p>Пока нет подтверждённых направлений.</p>}<h2>Мои задания</h2>{chosen.length?<ul>{chosen.map(a=><li key={a.id}>{a.title} — {completed.includes(a.id)?"выполнено":"хочу попробовать"}</li>)}</ul>:<p>Пока ничего не выбрано.</p>}{saveState==="saved"?<p role="status" className="primary-success">✓ Рефлексия сохранена на сервере.</p>:<p role="alert" className="primary-warning">Не удалось подтвердить сохранение на сервере. Выборы остались в этом браузере — можно повторить отправку.</p>}</div>
      <div className="primary-actions"><button className="primary-outline" onClick={()=>go("reflection")}>← К дневнику</button>{saveState!=="saved"&&<button className="primary-cta" onClick={submitReflection}>Повторить сохранение</button>}<button className="primary-outline" onClick={onRestart}>На главную</button></div></>}
  </section>;
}
