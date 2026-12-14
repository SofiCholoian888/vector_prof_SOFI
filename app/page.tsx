"use client";
import { toggleClarificationChoice } from "../lib/clarification-selection";
import {useEffect,useRef,useState} from "react";
import Image from "next/image";
import Link from "next/link";
import VectorLogo from "./VectorLogo";
import {demoReturnHref} from "./about/content";
import PrimaryExperience from "./PrimaryExperience";
import RouteActions from "./RouteActions";
import RouteOpportunityCard from "./RouteOpportunityCard";
import RouteStageActions, { routeStageTitles } from "./RouteStageActions";
import UnifiedRouteOverview, { useUnifiedRoute } from "./UnifiedRouteOverview";
import StartChoices from "./StartChoices";
import DiagnosticsImport from "./DiagnosticsImport";
import WorkshopChat from "./WorkshopChat";
import SelfGuidedTrial from "./SelfGuidedTrial";
import FlowCrumbs from "./FlowCrumbs";
import { browserStorage, browserSessionId, readSessionId, rotateSessionId } from "@/lib/session-store";
import {readDiagnosticDraft, writeDiagnosticDraft, readImportDraft, writeImportDraft, type DiagnosticDraft} from "@/lib/diagnostic-draft";
import type { BvbPreliminaryResult } from "@/lib/diagnostics-import";
import OpportunityBrowser, {type OpportunityFilters} from "./OpportunityBrowser";
import {organizationName, programCategory, programKey, programWebsite, publicWebsite, type OpportunityProgram} from "@/lib/opportunity-catalog";
import {professionImage} from "@/lib/profession-images";
import {imageSize} from "@/lib/image-sizes";
import {catalogSkillNames} from "@/lib/catalog-skill-names";

import {demoProfiles} from "@/lib/demo-profiles";
import ClarificationStep from "./ClarificationStep";
import DiagnosticQuestion, {type DiagnosticQuestionData} from "./DiagnosticQuestion";
import GenerationStatus from "./GenerationStatus";
import {importPath, parseImportBody} from "@/lib/diagnostics-import";


import {generateDemoWithBackend,fetchDemoStudents,fetchClarificationQuestions,backendGet,generationErrorMessage,generationScreenFromResume,resumeStoredGeneration,retryBvbAnalysis,isTerminalJobError,type StudentDossier,type ClarificationQuestion,type GenerationQueueUpdate} from "@/lib/demo-backend";
import {professionKeyFor,adoptStoredServerRoute,persistEducationRoute,readLocalRoute,restoreEducationRoute,routeStorageKey,saveLocalRouteAfterConflict,writeLocalRoute,ROUTE_UNSYNCED_NOTICE,type RouteSyncResult} from "@/lib/education-route";
import {activityTitles,bandExplanation,gradeBand,GRADE_BANDS,hasActionableRoute,interestLabels,showsEducationPrograms,showsProfessions} from "@/lib/age-view";

type Option={value:string,label:string,allow_custom_text?:boolean};
type Q={question_id:string,text:string,type:string,options:Option[],max_selections?:number};
function diagnosticSelectionLimit(text:string):number{const t=text.toLowerCase();const m=t.match(/(?:до|от\s*\d+\s*до)\s*(\d+)\s*вариант/)||t.match(/(?:отметь|выбери)\s*1\s*[–-]\s*(\d+)/)||t.match(/1\s*[–-]\s*(\d+)\s*наиболее/);return m?Math.max(1,Number(m[1])):1;}
const VIEW_CRUMBS: Record<View, string> = {
  home: "Главная",
  start: "Начало · три входа",
  import: "Импорт PDF",
  bvbReview: "Предварительный результат",
  demo: "Демо-профили",
  track: "Выбор трека",
  demoQuiz: "Уточняющие вопросы",
  analysis: "Анализ ответов",
  profile: "Профиль интересов",
  results: "Профессиональные гипотезы",
  nextSteps: "Профиль профессии",
  opportunities: "Возможности по профессии",
  route: "Мой маршрут",
};

const OPPORTUNITY_CATEGORIES = [{id:"trials",icon:"⚗",title:"Профессиональные пробы",desc:"Попробовать профессию на практике"},{id:"clubs",icon:"✦",title:"Кружки и курсы",desc:"Развивать навыки"},{id:"universities",icon:"🎓",title:"Вузы и колледжи",desc:"Узнать, где учиться"},{id:"programs",icon:"▤",title:"Образовательные программы",desc:"Другие варианты обучения"}] as const;
type OpportunityCategory = typeof OPPORTUNITY_CATEGORIES[number]["id"];
type View="start"|"import"|"home"|"demo"|"track"|"demoQuiz"|"analysis"|"bvbReview"|"profile"|"results"|"nextSteps"|"opportunities"|"route";

const stages=[["Диагностика","Разбираемся в твоих интересах и опыте"],["Профессиональные гипотезы","Подбираем направления для исследования"],["Проба","Находим реальные активности"],["Маршрут","Показываем возможности региона"],["Твой следующий шаг","Помогаем сделать выбор"]];
const tracks=[{id:"explore",title:"Не знаю, с чего начать",sub:"Поможем исследовать интересы"},{id:"interests",title:"У меня есть интересы",sub:"Разберёмся, куда они ведут"},{id:"known_direction",title:"Знаю направление",sub:"Проверим варианты развития"}];
export default function Home(){
 const [routeCompleted,setRouteCompleted]=useState<number[]>([]),[routeStage,setRouteStage]=useState<number|null>(null),[routeSaved,setRouteSaved]=useState<string[]>([]),[routeNotice,setRouteNotice]=useState(""),[routeConflict,setRouteConflict]=useState(false);
 const [opportunityCategory,setOpportunityCategory]=useState<OpportunityCategory>("trials"),[selectedProfessionId,setSelectedProfessionId]=useState<string|null>(null),[selectedTrialId,setSelectedTrialId]=useState<string|null>(null),[trialTab,setTrialTab]=useState("about");
 const [dossiers,setDossiers]=useState<StudentDossier[]>([]),[clarifications,setClarifications]=useState<ClarificationQuestion[]>([]),[ownStage,setOwnStage]=useState<"select"|"diagnostic">("select"),[mode,setMode]=useState<"demo"|"own">("demo"),[demoAiNotice,setDemoAiNotice]=useState(""),[demoAiBusy,setDemoAiBusy]=useState(false),[demoQuestion,setDemoQuestion]=useState(0),[demoAnswers,setDemoAnswers]=useState<Record<number,number[]>>({}),[demoFilter,setDemoFilter]=useState("all"),[demoSelected,setDemoSelected]=useState(1),[view,setViewState]=useState<View>("home"),[grade,setGrade]=useState(7),[track,setTrack]=useState("explore"),[busy,setBusy]=useState(false),[error,setError]=useState(""),[diagnostic,setDiagnostic]=useState<DiagnosticQuestionData[]>([]),[di,setDi]=useState(0),[dAnswers,setDAnswers]=useState<Record<string,string[]>>({}),[questions,setQuestions]=useState<Q[]>([]),[qi,setQi]=useState(0),[answers,setAnswers]=useState<Record<string,string[]>>({}),[custom,setCustom]=useState<Record<string,string>>({}),[result,setResult]=useState<any>(null),[savedDirections,setSavedDirections]=useState<string[]>([]);
 const [routeOverviewRevision,setRouteOverviewRevision]=useState(0);
 const [routeReloadRevision,setRouteReloadRevision]=useState(0);
 const [demoAiError,setDemoAiError]=useState("");
 const [opportunityFilters,setOpportunityFilters]=useState<Record<string,OpportunityFilters>>({});
 const [trialQuestion,setTrialQuestion]=useState<string|null>(null);
 const [trialBack,setTrialBack]=useState<"nextSteps"|"opportunities"|"route">("opportunities");
 const [contextReady,setContextReady]=useState(false);
 const [importId,setImportId]=useState<string|null>(null);
 const [bvbCustomAnswers,setBvbCustomAnswers]=useState<Record<string,string>>({});
 const [bvbRetryImportId,setBvbRetryImportId]=useState<string>();
 const [preliminaryBvbResult,setPreliminaryBvbResult]=useState<BvbPreliminaryResult | null>();
 const bvbRetryKey=useRef<string|null>(null);
 const [queueDisplay,setQueueDisplay]=useState<GenerationQueueUpdate|null>(null);
 const [importSessionId,setImportSessionId]=useState("");
 const [demoAttempt,setDemoAttempt]=useState(0);
 const [demoLoadError,setDemoLoadError]=useState("");
 const [clarificationAttempt,setClarificationAttempt]=useState(0);
 const [clarificationError,setClarificationError]=useState("");
 const [resumeRequested,setResumeRequested]=useState(false);
 const [showProjectReturn,setShowProjectReturn]=useState(false);
 const [canResume,setCanResume]=useState(false);
 const [diagnosticDraft,setDiagnosticDraft]=useState<DiagnosticDraft|null>(null);
 const restoredClarifications=useRef<DiagnosticDraft["clarification"]>(undefined);
 const previousView=useRef<View>("home");
 const requestedRoute=useRef(false);
 const generationPoll=useRef<AbortController|null>(null);
 const importRestore=useRef<AbortController|null>(null);
 function setView(next:View){
   setResumeRequested(false);
   importRestore.current?.abort();
   if(next!=="analysis")generationPoll.current?.abort();
   const url=new URL(window.location.href);
   if(["analysis","bvbReview","profile","results","nextSteps","opportunities","route"].includes(next))url.searchParams.set("resume","1");
   else url.searchParams.delete("resume");
   if(next==="route")url.searchParams.set("view","route");
   else url.searchParams.delete("view");
   if(next==="import"||(next==="demoQuiz"&&importId))url.searchParams.set("import","1");
   else url.searchParams.delete("import");
   if (next !== "demo") url.searchParams.delete("demo");
   else if (url.searchParams.get("from") === "about") url.searchParams.set("demo", "1");
   url.hash="";
   window.history.replaceState(window.history.state,"",url);
   setViewState(next);
 }
 function continueJourney(){
   const url=new URL(window.location.href);
   url.searchParams.set("resume","1");url.hash="";
   window.history.replaceState(window.history.state,"",url);
   setError("");setResumeRequested(true);
 }
 useEffect(()=>{
   const params = new URLSearchParams(window.location.search);
   setShowProjectReturn(params.get("from") === "about");
   try{
     setDiagnosticDraft(readDiagnosticDraft(sessionStorage));
     const c=JSON.parse(sessionStorage.getItem("vector-active-context")||"null");
     if(c&&(c.mode==="own"||c.mode==="demo")&&Number.isInteger(c.grade)&&c.grade>=1&&c.grade<=11){
       setMode(c.mode);setGrade(c.grade);
       if(Number.isInteger(c.studentId)&&c.studentId>=1&&c.studentId<=15)setDemoSelected(c.studentId);
     }
     requestedRoute.current=params.get("view")==="route";
     setResumeRequested(requestedRoute.current||params.get("resume")==="1");
   if (params.get("demo") === "1" && params.get("resume") !== "1" && params.get("import") !== "1") {
     setMode("demo");
     setViewState("demo");
   }
   if(params.get("import")==="1"){
     const sessionId=browserSessionId({mode:"own"});
     const draft=readImportDraft(sessionStorage,sessionId);
     setMode("own");setTrack("explore");setImportSessionId(sessionId);setImportId(draft?.importId??null);
     if(!draft?.clarification){setViewState("import")}
     else{
       const controller=new AbortController();importRestore.current=controller;
       void fetch(importPath(draft.importId),{credentials:"same-origin",cache:"no-store",headers:{"X-Session-ID":sessionId},signal:controller.signal})
         .then(async response=>response.ok?parseImportBody(await response.json()):null)
         .then(saved=>{
           if(controller.signal.aborted)return;
           if(!saved||saved.importId!==draft.importId||!saved.confirmedGrade||!["needs_clarification","ready","ready_limited"].includes(saved.profileReadiness)){
             setViewState("import");return;
           }
           restoredClarifications.current=draft.clarification;
           setGrade(saved.confirmedGrade);setViewState("demoQuiz");
         }).catch(()=>{if(!controller.signal.aborted)setViewState("import")});
     }
   }
   }catch{}
   setContextReady(true);
 },[]);
 useEffect(()=>{
   if(!contextReady)return;
   try{
     sessionStorage.setItem("vector-active-context",JSON.stringify({mode,grade,studentId:demoSelected}));
     const scope=mode==="demo"?{mode:"demo" as const,studentId:demoSelected}:{mode:"own" as const};
     setCanResume(Boolean(readSessionId(scope,browserStorage(scope))));
   }catch{setCanResume(false)}
 },[contextReady,mode,grade,demoSelected,view]);
 useEffect(()=>()=>{generationPoll.current?.abort();importRestore.current?.abort()},[]);
 useEffect(()=>{
   if(!contextReady||!resumeRequested)return;
   const scope=mode==="demo"?{mode:"demo" as const,studentId:demoSelected}:{mode:"own" as const};
   const controller=new AbortController();generationPoll.current=controller;
   setViewState("analysis");setDemoAiBusy(true);
   void resumeStoredGeneration(scope,{signal:controller.signal}).then(restored=>{
     if(controller.signal.aborted)return;
     const screen=generationScreenFromResume(restored,showsProfessions(grade));
     setDemoAiBusy(false);setQueueDisplay(null);setDemoAiNotice(screen.notice);
     setDemoAiError(screen.error);setResult(screen.result);
     setPreliminaryBvbResult(screen.preliminaryBvbResult);setBvbRetryImportId(screen.bvbRetryImportId);
     const openSavedRoute=requestedRoute.current;
     requestedRoute.current=false;
     const hypotheses=screen.result?.hypotheses;
     const firstHypothesis=Array.isArray(hypotheses)?hypotheses[0]:null;
     if(openSavedRoute&&screen.view==="profile"&&typeof firstHypothesis?.professionId==="string"){
       setSelectedProfessionId(firstHypothesis.professionId);
       setView("route");
     }else if(screen.view){setSelectedProfessionId(null);setView(screen.view)}
     else{setView("home");setError(screen.error||"Сохранённый результат пока недоступен. Можно начать новую диагностику.")}
   }).catch(()=>{
     if(controller.signal.aborted)return;
     requestedRoute.current=false;
     setDemoAiBusy(false);setView("home");setError("Не удалось восстановить диагностику. Попробуй продолжить ещё раз.");
   });
   return()=>controller.abort();
 },[contextReady,resumeRequested,mode,demoSelected,grade]);
 useEffect(()=>{
   if(view==="home"&&window.location.hash)return;
   window.scrollTo({top:0,behavior:"instant"});
 },[view,demoQuestion,di,selectedTrialId]);
 useEffect(()=>{
   if(previousView.current===view)return;
   previousView.current=view;
   document.getElementById("main-content")?.focus({preventScroll:true});
 },[view]);
 useEffect(()=>{
   if(mode!=="own"||importId||ownStage!=="diagnostic"||(view!=="track"&&view!=="demoQuiz"))return;
   const questionId=diagnostic[di]?.id;
   if(!questionId||(view==="demoQuiz"&&!clarifications[demoQuestion]))return;
   const draft:DiagnosticDraft={grade,track,questionId,answers:dAnswers};
   if(view==="demoQuiz")draft.clarification={
     questionId:clarifications[demoQuestion].question_id,
     answers:Object.fromEntries(clarifications.map((q,i)=>[q.question_id,(demoAnswers[i]||[]).flatMap(n=>q.options[n]?.value?[q.options[n].value]:[])])),
   };
   writeDiagnosticDraft(sessionStorage,draft);
   setDiagnosticDraft(draft);
 },[mode,importId,ownStage,view,diagnostic,di,grade,track,dAnswers,clarifications,demoQuestion,demoAnswers]);
 useEffect(()=>{
   if(mode!=="own"||view!=="demoQuiz"||!importId||!importSessionId||!clarifications[demoQuestion])return;
   writeImportDraft(sessionStorage,{
     sessionId:importSessionId,importId,
     clarification:{
       questionId:clarifications[demoQuestion].question_id,
       answers:Object.fromEntries(clarifications.map((question,index)=>[question.question_id,(demoAnswers[index]||[]).flatMap(position=>question.options[position]?.value?[question.options[position].value]:[])])),
     },
   });
 },[mode,view,importId,importSessionId,clarifications,demoQuestion,demoAnswers]);
 useEffect(()=>{
   if(view!=="demo"||dossiers.length===demoProfiles.length)return;
   let active=true;
   setDemoLoadError("");
   void fetchDemoStudents().then(students=>{if(active)setDossiers(students)}).catch(()=>{
     if(active)setDemoLoadError("Демопрофили временно недоступны. Можно попробовать загрузить их снова.");
   });
   return()=>{active=false};
 },[view,demoAttempt,dossiers.length]);
  useEffect(() => {
    if (view !== "demoQuiz") return;
    let active = true;
    setClarificationError("");
    void fetchClarificationQuestions(grade).then(questions => {
      if (!active) return;
      setClarifications(questions);
      const restored = restoredClarifications.current;
      if (!restored) return;
      restoredClarifications.current = undefined;
      setDemoQuestion(Math.max(0, questions.findIndex(question => question.question_id === restored.questionId)));
      setDemoAnswers(Object.fromEntries(questions.map((question,index) => {
        const values = restored.answers[question.question_id] || [];
        return [index,question.options.flatMap((option,position) => values.includes(option.value) ? [position] : [])];
      })));
    }).catch(() => {
      if (active) setClarificationError("Не удалось загрузить уточнения. Попробуй ещё раз.");
    });
    return () => { active = false; };
  }, [clarificationAttempt, grade, view]);
 async function start(draft?:DiagnosticDraft) {
   const targetGrade=draft?.grade??grade;
   const savedTrack=draft?.track??track;
   const selectedTrack=showsProfessions(targetGrade)&&tracks.some(item=>item.id===savedTrack)?savedTrack:"explore";
   setBusy(true);
   setError("");
   try {
     const response=await backendGet<{questionnaire:{blocks:Array<{questions:Array<{id:string;text:string;options?:string[]}>}>}}>("/api/diagnostic/questions?grade="+targetGrade);
     const items=response.questionnaire.blocks.flatMap(block=>block.questions).map(q=>({id:q.id,text:q.text,options:(q.options||[]).map(value=>({value,label:value})),maxSelections:diagnosticSelectionLimit(q.text)}));
     if(!items.length)throw new Error("Анкета для класса не найдена");
     setImportId(null);
     setMode("own");
     setGrade(targetGrade);
     setTrack(selectedTrack);
     setDiagnostic(items);
     setDi(draft?Math.max(0,items.findIndex(question=>question.id===draft.questionId)):0);
     setDAnswers(draft?Object.fromEntries(items.map(question=>[question.id,(draft.answers[question.id]||[]).filter(answer=>!question.options.length||question.options.some(option=>option.value===answer))])):{});
     setOwnStage("diagnostic");
     if(draft?.clarification){
       restoredClarifications.current=draft.clarification;
       setClarifications([]);setClarificationError("");setDemoQuestion(0);setDemoAnswers({});
       setView("demoQuiz");
     }else setView("track");
   }catch{setError("Не удалось загрузить диагностику. Попробуй ещё раз.")}
   finally{setBusy(false)}
 }
 function choose(id:string,value:string,multi:boolean,max?:number){const current=dAnswers[id]||[];setDAnswers(a=>({...a,[id]:multi?(current.includes(value)?current.filter(v=>v!==value):max&&current.length>=max?current:[...current,value]):[value]}))}
 function nextOwnDiagnostic(){if(di<diagnostic.length-1){setDi(v=>v+1);return}
 restoredClarifications.current=undefined;setMode("own");setClarifications([]);setClarificationError("");setDemoQuestion(0);setDemoAnswers({});setView("demoQuiz")}
 function startDemoQuiz() {
   restoredClarifications.current=undefined;
   const dossier = dossiers.find(item => item.studentId === demoSelected);
   if (!dossier) { setError("Анкета ученика ещё не загружена"); return; }
   setImportId(null);
   setMode("demo");
   setGrade(dossier.grade);
   setClarifications([]);
   setClarificationError("");
   setDemoAnswers({});
   setDemoQuestion(0);
   setError("");
   setView("demoQuiz");
 }
 function chooseDemoAnswer(option:number){const question=clarifications[demoQuestion];if(!question)return;setDemoAnswers(a=>({...a,[demoQuestion]:toggleClarificationChoice(question,a[demoQuestion]||[],option)}))}
 function nextDemoQuestion(){if(demoQuestion===clarifications.length-1){setDemoAiError("");setView("analysis");void requestDemoAi()}else setDemoQuestion(v=>v+1)}
 async function requestBvbRetry(importId:string){
   setView("bvbReview");
   const controller=new AbortController();
   generationPoll.current=controller;
   bvbRetryKey.current??=crypto.randomUUID();
   setBvbRetryImportId(importId);setDemoAiBusy(true);setDemoAiError("");setQueueDisplay(null);
   try{
     const generated=await retryBvbAnalysis(importId,bvbRetryKey.current,{signal:controller.signal,onProgress:setQueueDisplay});
     if(controller.signal.aborted)return;
     bvbRetryKey.current=null;
     setDemoAiBusy(false);
     setDemoAiNotice(generated.notice??"");setResult(generated.result);
     setSelectedProfessionId(null);setView("profile");
   }catch(error){
     if(controller.signal.aborted)return;
     if(isTerminalJobError(error))bvbRetryKey.current=null;
     setDemoAiError(error instanceof Error?error.message:"Не удалось получить рекомендации.");
   }finally{if(!controller.signal.aborted)setDemoAiBusy(false)}
 }
 async function requestDemoAi(){generationPoll.current?.abort();const controller=new AbortController();generationPoll.current=controller;setDemoAiBusy(true);setQueueDisplay(null);setDemoAiError("");setDemoAiNotice("");try{const dossier=mode==="demo"?dossiers.find(s=>s.studentId===demoSelected):undefined;const clarificationAnswers=clarifications.map((question,i)=>{const values=(demoAnswers[i]||[]).map(index=>question.options[index].value);const customText=bvbCustomAnswers[question.question_id]?.trim()??"";return {questionId:question.question_id,answer:importId&&values.includes("other")?{values,customText}:values}});if(clarificationAnswers.length!==6||clarificationAnswers.some(({answer})=>Array.isArray(answer)?!answer.length:!answer.customText))throw new Error("Ответь на все шесть вопросов и уточни вариант «Другое»");const diagnosticAnswers=diagnostic.map(q=>({questionId:q.id,answer:dAnswers[q.id]?.length===1?dAnswers[q.id][0]:dAnswers[q.id]||[]}));const generated=await generateDemoWithBackend({dossier,bvbImportId:importId??undefined,grade,track,diagnosticAnswers,clarificationAnswers,signal:controller.signal,onProgress:setQueueDisplay});if(controller.signal.aborted)return;setDemoAiBusy(false);if(mode==="own"){if(importId)writeImportDraft(sessionStorage,null);else{writeDiagnosticDraft(sessionStorage,null);setDiagnosticDraft(null)}}if(generated.bvbReview){setBvbRetryImportId(generated.bvbRetryImportId);setPreliminaryBvbResult(generated.bvbReview===true?null:generated.bvbReview);setResult(null);setView("bvbReview");return;}setDemoAiNotice(generated.notice??"");setResult(generated.result);setSelectedProfessionId(null);setView(!showsProfessions(grade)?"results":"profile")}catch(e:any){if(e instanceof DOMException&&e.name==="AbortError")return;setDemoAiNotice("");setDemoAiError(generationErrorMessage(e))}finally{if(!controller.signal.aborted)setDemoAiBusy(false)}}
 const routeScope=mode==="demo"?{mode:"demo" as const,studentId:demoSelected}:{mode:"own" as const};
 const [signedIn,setSignedIn]=useState(false);
 useEffect(()=>{let active=true;void backendGet("/api/auth/me").then((data:any)=>{if(active)setSignedIn(Boolean(data?.authenticated))}).catch(()=>{if(active)setSignedIn(false)});return()=>{active=false}},[]);
 const routeSessionId=contextReady?readSessionId(routeScope,browserStorage(routeScope)):null;
 const routeDirection=showsProfessions(grade)?selectedProfessionId:null;
 const routeKey=routeStorageKey(routeScope, routeDirection, routeSessionId);
 const activeRouteKey=useRef(routeKey);
 const [favoritesOnly,setFavoritesOnly]=useState(false);
 const favoritesKey=routeSessionId?`vector-hypotheses:${routeSessionId}`:null;
 useEffect(()=>{
   setFavoritesOnly(false);
   setSavedDirections([]);
   if(!favoritesKey)return;
   try{
     const stored=JSON.parse(browserStorage(routeScope).getItem(favoritesKey)||"[]");
     if(Array.isArray(stored))setSavedDirections(stored.filter((id):id is string=>typeof id==="string"));
   }catch{}
 },[favoritesKey]);
 function favoriteProfession(id:string){
   const next=savedDirections.includes(id)?savedDirections.filter(value=>value!==id):[...savedDirections,id];
   setSavedDirections(next);
   if(favoritesKey)try{browserStorage(routeScope).setItem(favoritesKey,JSON.stringify(next))}catch{}
 }
 const routeProfession=professionKeyFor(routeDirection);
 const routeContextReady=Boolean(result)&&["profile","results","nextSteps","opportunities","route"].includes(view);
 const plan = useUnifiedRoute(
   routeContextReady ? routeSessionId : null,
   routeOverviewRevision,
   sources => routeSessionId !== null && sources.every(source =>
     !readLocalRoute(browserStorage(routeScope), routeStorageKey(routeScope, source.professionKey, routeSessionId), source.professionKey).pending),
   () => setRouteReloadRevision(value => value + 1),
 );
 const planItems = plan.current?.kind === "ready" ? plan.current.items : [];
 const planSelections = new Map(planItems.map(item => [item.kind === "program" ? item.key : item.id, item]));
 const visibleRouteSaved = [...new Set([...planSelections.keys(), ...routeSaved])];
 useEffect(()=>{activeRouteKey.current=routeKey;if(!routeSessionId||!routeContextReady){setRouteCompleted([]);setRouteSaved([]);setRouteConflict(false);setRouteNotice("");return}const routeStorage=browserStorage(routeScope);const local=readLocalRoute(routeStorage,routeKey,routeProfession);setRouteCompleted(local.completed);setRouteSaved(local.saved);setRouteConflict(Boolean(local.remote));setRouteNotice(local.remote?"":local.pending?ROUTE_UNSYNCED_NOTICE:"");const controller=new AbortController();void restoreEducationRoute({scope:routeScope,storage:browserStorage(routeScope),storageKey:routeKey,professionKey:routeProfession,signal:controller.signal}).then((outcome)=>{if(controller.signal.aborted)return;const current=readLocalRoute(browserStorage(routeScope),routeKey,routeProfession);if(current.stamp!==local.stamp&&current.pending)return;setRouteCompleted(outcome.route.completed);setRouteSaved(outcome.route.saved);setRouteConflict(Boolean(outcome.route.remote));setRouteNotice(outcome.notice)}).catch(()=>{});return()=>controller.abort()},[routeKey,routeProfession,mode,demoSelected,routeSessionId,routeContextReady,routeReloadRevision]);
 function applyRouteOutcome(outcome:RouteSyncResult){setRouteOverviewRevision(value=>value+1);if(activeRouteKey.current!==routeKey)return;const current=readLocalRoute(browserStorage(routeScope),routeKey,routeProfession);if(current.pending&&current.stamp!==outcome.route.stamp)return;setRouteCompleted(outcome.route.completed);setRouteSaved(outcome.route.saved);setRouteConflict(Boolean(outcome.route.remote));setRouteNotice(outcome.notice)}
 function rememberRoute(){if(!routeSessionId)return;setRouteNotice(ROUTE_UNSYNCED_NOTICE);void persistEducationRoute({scope:routeScope,storage:browserStorage(routeScope),storageKey:routeKey,professionKey:routeProfession}).then(applyRouteOutcome).catch(()=>setRouteNotice(ROUTE_UNSYNCED_NOTICE))}
 function keepMyRoute(){if(!routeSessionId)return;void saveLocalRouteAfterConflict({scope:routeScope,storage:browserStorage(routeScope),storageKey:routeKey,professionKey:routeProfession}).then(applyRouteOutcome).catch(()=>setRouteNotice(ROUTE_UNSYNCED_NOTICE))}
 function keepServerRoute(){if(!routeSessionId)return;const route=adoptStoredServerRoute({storage:browserStorage(routeScope),storageKey:routeKey,professionKey:routeProfession});setRouteCompleted(route.completed);setRouteSaved(route.saved);setRouteConflict(false);setRouteNotice("")}
 function toggleRouteStage(index:number){if(!routeSessionId)return;try{const previous=readLocalRoute(browserStorage(routeScope),routeKey,routeProfession);const next=previous.completed.includes(index)?previous.completed.filter(item=>item!==index):[...previous.completed,index];writeLocalRoute(browserStorage(routeScope),routeKey,{...previous,completed:next,pending:true});setRouteCompleted(next)}catch{setRouteNotice(ROUTE_UNSYNCED_NOTICE);return}rememberRoute()}
 function toggleRouteSaved(id: string) {
   if (!routeSessionId || plan.pending) return;
   const selected = planSelections.get(id.toLowerCase());
   if (selected) {
     void plan.change(selected);
     return;
   }
   try {
     const previous = readLocalRoute(browserStorage(routeScope), routeKey, routeProfession);
     const next = previous.saved.includes(id) ? previous.saved.filter(item => item !== id) : [...previous.saved, id];
     writeLocalRoute(browserStorage(routeScope), routeKey, { ...previous, saved: next, pending: true });
     setRouteSaved(next);
   } catch {
     setRouteNotice(ROUTE_UNSYNCED_NOTICE);
     return;
   }
   rememberRoute();
 }
 function recoverRouteSaved(ids: string[]) {
   if (!routeSessionId || plan.pending) return;
   try {
     const storage = browserStorage(routeScope);
     const previous = readLocalRoute(storage, routeKey, routeProfession);
     const saved = [...new Set([...previous.saved, ...ids])];
     if (saved.length > 40) {
       setRouteNotice("Сначала убери из маршрута занятия, которые больше не нужны.");
       return;
     }
     writeLocalRoute(storage, routeKey, {...previous, saved, pending: true});
     setRouteSaved(saved);
     rememberRoute();
   } catch {
     setRouteNotice(ROUTE_UNSYNCED_NOTICE);
   }
 }
 const activeHypothesis=(result?.hypotheses||[]).find((h:any)=>String(h.professionId)===selectedProfessionId);
 const allRouteHypotheses=result?.hypotheses||[];
 const visibleHypotheses = (result?.hypotheses || []).slice(0, 5)
   .map((hypothesis: any, index: number) => ({ hypothesis, rank: index + 1 }))
   .filter(({ hypothesis }: { hypothesis: any }) => !favoritesOnly || savedDirections.includes(String(hypothesis.professionId)));
 const opportunityFilterKey = `${routeKey}:${opportunityCategory}`;
 const activeFilters = opportunityFilters[opportunityFilterKey] ?? {search:"",organization:"",page:1};
 function browseOrganization(organization:string){
   setOpportunityFilters(values=>({...values,[`${routeKey}:programs`]:{search:"",organization,page:1}}));
   openCategory("programs");
 }
 const availableCategories=OPPORTUNITY_CATEGORIES.filter(item=>showsEducationPrograms(grade)||item.id==="trials"||item.id==="clubs");
 function openProfession(id:string|null=selectedProfessionId){setTrialQuestion(null);setSelectedTrialId(null);setTrialTab("about");if(!id||!(result?.hypotheses||[]).some((h:any)=>String(h.professionId)===id)){setView("results");return}if(id!==selectedProfessionId){setSelectedProfessionId(id);setOpportunityCategory("trials");setRouteStage(null)}setView("nextSteps")}
 function openCategory(category:OpportunityCategory){if(!activeHypothesis){setView("results");return}if(!availableCategories.some(item=>item.id===category))return;setSelectedTrialId(null);setOpportunityCategory(category);setView("opportunities");if(view==="opportunities")window.scrollTo({top:0,behavior:"instant"})}
 function openRoute(){if(!activeHypothesis){setView("results");return}setSelectedTrialId(null);setView("route")}
 function openTrial(id:string,from:"nextSteps"|"opportunities"|"route"){if(!(activeHypothesis?.trials||[]).some((t:any)=>String(t.id)===id)){openCategory("trials");return}setTrialBack(from);setSelectedTrialId(id);setTrialTab("about");setView("nextSteps");window.scrollTo({top:0,behavior:"instant"})}
 function backFromTrial(){setSelectedTrialId(null);setTrialTab("about");if(trialBack==="opportunities"){setOpportunityCategory("trials");setView("opportunities")}else if(trialBack==="route")setView("route");else openProfession()}
 useEffect(()=>{
   if(!trialQuestion||view!=="nextSteps"||selectedTrialId)return;
   const title=document.getElementById("workshop-title");
   title?.focus({preventScroll:true});
   title?.scrollIntoView({block:"start"});
 },[trialQuestion,view,selectedTrialId]);
 const savedPrograms=(activeHypothesis?.programs??[] as OpportunityProgram[]).filter((program:OpportunityProgram)=>(showsEducationPrograms(grade)||programCategory(program)==="clubs")&&visibleRouteSaved.includes(programKey(program,activeHypothesis?.professionId)));


 const profileAnswers=mode==="demo"?(dossiers.find(s=>s.studentId===demoSelected)?.answers||[]).map(a=>({question:a.question,answers:Array.isArray(a.answer)?a.answer.map(String):[String(a.answer??"")]})):diagnostic.map(q=>({question:q.text,answers:dAnswers[q.id]||[]}));
 const clarificationFacts=clarifications.flatMap((q,i)=>{const chosen=(demoAnswers[i]||[]).map(index=>q.options[index]?.label).filter((v):v is string=>Boolean(v));return chosen.length?[{question:q.text,answers:chosen}]:[]});
 const profileEvidence=[...clarificationFacts,...profileAnswers].filter(f=>f.answers.some(a=>a.trim().length>0));
 const profileMatch=(patterns:RegExp[])=>profileEvidence.filter(f=>patterns.some(p=>p.test(f.question))).flatMap(f=>f.answers.filter(Boolean));
 const profileUnique=(values:string[])=>[...new Set(values.map(v=>v.trim()).filter(v=>v&&!/^(другое|other)$/i.test(v)))].slice(0,5);
 const profileInterests=profileUnique(profileMatch([/нравится делать/i,/интереснее всего решать/i,/интересу(ют|ет)/i,/школьные предметы/i,/свободное время/i,/увлечени/i]));
 const profileWays=profileUnique(profileMatch([/как.*решать задачи/i,/самостоятельно или/i,/в команде/i,/услови.*работ/i,/формат.*заняти/i]));
 const profileExperience=profileUnique(profileMatch([/уже пробовал/i,/мероприятиях участвовал/i,/профориентационн/i,/занимал(ся|ась)/i,/проект.*делал/i]));
 const profileStudy=profileUnique(profileMatch([/профильном или предпрофильном/i,/в каком.*класс/i,/какой.*класс/i,/направлени.*обучени/i]));
 const profileThemes:string[]=[...new Set<string>((result?.hypotheses||[]).map((h:any)=>String(h.industryName||"").trim()).filter(Boolean))].slice(0,5);
 const profileCards=[{icon:"🌿",title:"Твои интересы",lead:"Судя по твоим ответам, тебя привлекают:",items:profileInterests},{icon:"✨",title:"Как тебе комфортнее действовать",lead:"Ты отметил, что тебе близко:",items:profileWays},{icon:"🧭",title:"Что ты уже исследовал",lead:"У тебя уже был такой опыт:",items:profileExperience},{icon:"📚",title:"Твой учебный контекст",lead:"Из твоей анкеты мы знаем:",items:profileStudy}].filter(card=>card.items.length>0);
 const demoProfile=demoProfiles.find(p=>p.id===demoSelected)||demoProfiles[0];

 return <><a className="skip-to-main" href="#main-content">К основному содержанию</a><header className="topbar"><div className="nav-inner home-nav-inner"><button className="brand" onClick={()=>setView("home")}><VectorLogo/><small>Региональный навигатор<br/>образовательных и профессиональных возможностей</small></button><nav aria-label="Основная навигация"><a href="#about" onClick={()=>setView("home")}>О сервисе</a><a href="/how-it-works">Как это работает</a><a href="#ages" onClick={()=>setView("home")}>Для твоего класса</a><Link className="nav-about" href="/about">О проекте</Link></nav><div className="nav-actions"><button className="demo-pill" disabled={!contextReady} onClick={()=>setView("demo")}>Демо: 15 профилей</button><a className="account-entry" href="/account">Личный кабинет</a><button className="pill primary small" disabled={!contextReady} onClick={()=>{setOwnStage("select");setView("start")}}>Начать</button></div></div></header>
 {showProjectReturn&&view!=="home"&&<nav className="project-demo-return" aria-label="Демопоказ"><Link href={demoReturnHref}>← Вернуться к рассказу о проекте</Link></nav>}
 {view==="home"&&<main id="main-content" tabIndex={-1}><section className="hero" id="about"><div className="hero-copy"><span className="region">Для школьников Свердловской области</span><h1>Один сервис —<br/><em>несколько путей</em><br/>к твоему будущему</h1><p>Вектор помогает понять свои интересы, проверить профессиональные гипотезы на практике и построить реальный маршрут к профессии в регионе.</p><div className="hero-actions"><button className="pill primary" disabled={!contextReady} onClick={()=>{setOwnStage("select");setView("start")}}>Начать маршрут →</button><button className="pill outline" disabled={!contextReady} onClick={()=>{setError("");setView("demo")}}>Демо-версия →</button>{diagnosticDraft&&<button type="button" className="pill outline" disabled={busy} onClick={()=>void start(diagnosticDraft)}>Продолжить анкету →</button>}{canResume&&<button type="button" className="pill outline" onClick={continueJourney}>Продолжить диагностику →</button>}<a href="/how-it-works" className="play"><span className="play-icon" aria-hidden="true">▶</span><span>Как работает Вектор<small>1 минута</small></span></a></div><ul className="feature-row" aria-label="Возможности Вектора"><li><span aria-hidden="true">ϟ</span>ИИ-навигация</li><li><span aria-hidden="true">♧</span>Возможности региона</li><li><span aria-hidden="true">▱</span>Профпробы и практики</li><li><span aria-hidden="true">◇</span>Образовательные маршруты</li></ul>{error&&<p role="status" className="muted">{error}</p>}</div><div className="hero-image"><Image src="/assets/hero-clean.png" alt="Школьники, Снегурочка и Леший на фоне города" width={1344} height={876} priority sizes="(max-width: 700px) 94vw, (max-width: 1440px) 52vw, 750px" /></div></section>
 <section className="how" id="how" aria-labelledby="home-how-title"><div className="section-title"><h2 id="home-how-title">Как работает <em>Вектор</em></h2><a className="home-how-link" href="/how-it-works">Подробнее →</a></div><ol className="home-journey">{[{title:"Узнай себя",text:"Ответь на вопросы о своих интересах.",art:"/assets/mascots/snegurochka/snegurochka_thinking.png"},{title:"Найди направления",text:"ИИ предложит подходящие возможности.",art:"/assets/mascots/leshii/leshii_telescope.webp"},{title:"Попробуй на практике",text:"Исследуй профессии, кружки и профессиональные пробы.",art:"/assets/mascots/snegurochka/snegurochka_idea_left.png"},{title:"Построй маршрут",text:"Выбери следующие шаги к своему будущему.",art:"/assets/mascots/leshii/leshii_map.png"}].map(step=><li key={step.title}><Image src={step.art} alt="" {...imageSize(step.art)} sizes="(max-width: 700px) 40vw, 180px"/><h3>{step.title}</h3><p>{step.text}</p></li>)}</ol></section>
 <section className="ages" id="ages"><h2>Выбери свой маршрут</h2><p className="muted">Интерфейс и рекомендации учитывают возраст школьника</p><div className="age-grid">{[{label:"1–5 классы",title:"Пробую и открываю",desc:"Исследую интересы и знакомлюсь с занятиями",grade:1},{label:"6–8 классы",title:"Исследую и выбираю",desc:"Узнаю о направлениях и пробую разные занятия",grade:7},{label:"9–11 классы",title:"Строю конкретный маршрут",desc:"Изучаю обучение, практики и дальнейшие шаги",grade:10}].map((a,i)=><button className="age-card" key={a.label} disabled={!contextReady}  onClick={()=>{setGrade(a.grade);setOwnStage("select");setView("track")}}><Image className="age-character" src={`/assets/age-clean-${i+1}.png`} alt="" width={[531,558,591][i]} height={690} sizes="(max-width: 700px) 57vw, (max-width: 1100px) 22vw, 300px" /><span className="age-badge">{a.label}</span><strong>{a.title}</strong><span className="age-desc">{a.desc}</span><span className="age-arrow">→</span></button>)}</div></section>
 </main>}
 {view!=="home"&&<main id="main-content" tabIndex={-1} className={view==="demo"?"demo-workspace":"workspace"}><div className="workspace-head"><button className="back" onClick={()=>setView("home")}>← На главную</button></div><FlowCrumbs items={[{label:"Главная",onClick:()=>setView("home")},...((view==="nextSteps"||view==="opportunities"||view==="route")&&showsProfessions(grade)?[{label:"Гипотезы",onClick:()=>{setSelectedTrialId(null);setView("results")}}]:[]),...((view==="opportunities"||view==="route"||(view==="nextSteps"&&selectedTrialId))&&activeHypothesis?[{label:"Исследование профессии",onClick:()=>openProfession()}]:[]),{label:view==="nextSteps"&&selectedTrialId?"Профпроба":VIEW_CRUMBS[view]}]} />
 {view==="start"&&<StartChoices grade={grade} onGradeChange={setGrade} onStart={()=>{setMode("own");setOwnStage("select");setView("track")}} onDemo={()=>{setError("");setView("demo")}} onImport={()=>{setError("");setImportId(null);setMode("own");setGrade(g=>g<6?6:g);setView("import")}}/>}
 {view==="import"&&<DiagnosticsImport grade={grade} onGradeChange={next=>{setGrade(next);setImportId(null)}} onContinue={id=>{setImportSessionId(browserSessionId({mode:"own"}));setImportId(id);setBvbCustomAnswers({});setMode("own");setClarificationError("");setDemoQuestion(0);setDemoAnswers({});setDemoAiError("");setView("demoQuiz")}} onRetryAnalysis={requestBvbRetry} onStartQuestionnaire={()=>{setImportId(null);setMode("own");setOwnStage("select");setView("track")}} onOpenDemo={()=>{setError("");setView("demo")}}/>}
 {view==="demo"&&<section className="demo-screen"><div className="demo-banner demo-banner-with-text"><Image className="demo-mascot demo-mascot-snegurochka" src="/assets/mascots/snegurochka/snegurochka_tablet.png" alt="Снегурочка с планшетом" width={1254} height={1254} sizes="180px" /><div className="demo-banner-copy"><h1>Демо: <em>выбери профиль ученика</em></h1><p>Попробуй пройти весь путь в Векторе на одном из 15 тестовых профилей.</p></div><div className="demo-guide"><Image className="demo-mascot demo-mascot-leshii" src="/assets/mascots/leshii/leshii_wink_left.png" alt="Леший подмигивает" width={1312} height={1199} sizes="180px" /></div></div>{dossiers.length!==demoProfiles.length&&(demoLoadError?<p className="error" role="alert">{demoLoadError} <button type="button" className="pill outline" onClick={()=>setDemoAttempt(value=>value+1)}>Повторить загрузку</button></p>:<p role="status">Загружаем демопрофили…</p>)}<div className="demo-filters">{[{id:"all",label:`Все ${demoProfiles.length}`}, ...GRADE_BANDS.map(({band,label})=>({id:band,label:`${label} (${demoProfiles.filter(p=>gradeBand(dossiers.find(s=>s.studentId===p.id)?.grade??p.grade)===band).length})`}))].map(f=><button key={f.id} aria-pressed={demoFilter===f.id} className={`pill ${demoFilter===f.id?"primary":"outline"}`} onClick={()=>setDemoFilter(f.id)}>{f.label}</button>)}</div><div className="demo-grid">{demoProfiles.filter(p=>{const g=dossiers.find(s=>s.studentId===p.id)?.grade??p.grade;return demoFilter==="all"||gradeBand(g)===demoFilter}).map(p=><button key={p.id} aria-pressed={demoSelected===p.id} className={`demo-card ${demoSelected===p.id?"active":""}`} onClick={()=>setDemoSelected(p.id)}><Image src={p.avatar} alt={`Портрет: ${p.name}`} width={320} height={420} sizes="(max-width: 640px) 42vw, (max-width: 1100px) 22vw, 160px" /><div><strong>{p.name}</strong><span className="grade-chip">{dossiers.find(s=>s.studentId===p.id)?.grade??p.grade} класс</span>{dossiers.find(s=>s.studentId===p.id)?.city&&<span className="demo-card-city">📍 {dossiers.find(s=>s.studentId===p.id)?.city}</span>}<small>{p.interests.map(x=><span key={x}>{x}</span>)}</small></div>{demoSelected===p.id&&<span className="check-mark">✓</span>}</button>)}</div><div className="demo-next"><span aria-live="polite">Профиль: {demoProfile.name}</span><button className="pill primary" disabled={dossiers.length!==demoProfiles.length} onClick={startDemoQuiz}>Пройти 6 вопросов →</button></div></section>}
 {view==="demoQuiz"&&<ClarificationStep questions={clarifications} index={demoQuestion} selected={demoAnswers[demoQuestion]||[]} grade={grade} loadError={clarificationError} backLabel={mode==="demo"?"К демопрофилям":importId?"К импортированному PDF":"К анкете"} customAnswer={importId ? bvbCustomAnswers[clarifications[demoQuestion]?.question_id] ?? "" : undefined} onCustomAnswer={value=>{const id=clarifications[demoQuestion]?.question_id;if(id)setBvbCustomAnswers(answers=>({...answers,[id]:value}))}} onChoose={chooseDemoAnswer} onNext={nextDemoQuestion} onRetry={()=>setClarificationAttempt(n=>n+1)} onBack={()=>{if(demoQuestion>0){setDemoQuestion(n=>n-1);return}setOwnStage("diagnostic");setView(mode==="demo"?"demo":importId?"import":"track")}}/>}
 {view==="bvbReview"&&<section className="work-card">
   {preliminaryBvbResult ? <>
     <h1>Твой предварительный профиль интересов</h1>
     <p className="muted">В PDF не прочитался балл по шкале «{preliminaryBvbResult.unreadLearningProfile}». Остальные данные и твои ответы сохранены. Список профессий сейчас недоступен. Ты можешь начать с занятия ниже.</p>
     {preliminaryBvbResult.reportInterests.length > 0 && <>
       <h2>Интересы, которые выделились в отчёте</h2>
       <div className="vector-direction-tags">{preliminaryBvbResult.reportInterests.map((label) => <span key={label}>{label}</span>)}</div>
     </>}
     {preliminaryBvbResult.selectedActivities.length > 0 && <>
       <h2>Занятия, которые тебе интересны</h2>
       <div className="vector-direction-tags">{preliminaryBvbResult.selectedActivities.map((label) => <span key={label}>{label}</span>)}</div>
     </>}
     <h2>Что можно попробовать сейчас</h2>
     <p>{preliminaryBvbResult.nextStep}</p>
   </> : <>
     <h1>Результаты и уточнения сохранены</h1>
     <p role="status">Мы сохранили данные из PDF и твои ответы на шесть вопросов. Список профессий сейчас недоступен.</p>
   </>}
   {demoAiError&&<p role="alert" className="error">{demoAiError}</p>}
   {bvbRetryImportId&&<button className="pill primary" disabled={demoAiBusy} onClick={()=>void requestBvbRetry(bvbRetryImportId)}>
     {demoAiBusy ? "Собираем рекомендации…" : "Получить рекомендации ещё раз"}
   </button>}
   <button className="pill outline" onClick={()=>setView("home")}>На главную</button>
 </section>}
 {view==="analysis"&&<GenerationStatus busy={demoAiBusy} queue={queueDisplay} error={demoAiError} onRetry={requestDemoAi}
   onEdit={clarifications.length ? () => {setDemoQuestion(0);setDemoAiError("");setView("demoQuiz")} : undefined}/>}
 {view==="track"&&ownStage==="select"&&<section className={`work-card ${!showsProfessions(grade)?"primary-adventure":""}`}><span className="eyebrow">{!showsProfessions(grade)?"ПРИКЛЮЧЕНИЕ СО СНЕГУРОЧКОЙ И ЛЕШИМ":"НАЧАЛО ИССЛЕДОВАНИЯ"}</span><h1>{!showsProfessions(grade)?"Моё путешествие открытий":"Выбери способ тестирования"}</h1>{!showsProfessions(grade)&&<div className="primary-guides"><Image src="/assets/mascots/snegurochka/snegurochka_greet_left.png" alt="Снегурочка" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /><div className="primary-guide-bubble" role="note">Привет! Вместе мы узнаем, что тебе нравится. Отвечай так, как думаешь!</div><Image src="/assets/mascots/leshii/leshii_wave_left.png" alt="Леший" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /></div>}{<p className="muted">{!showsProfessions(grade)?"Исследуй свои интересы: вопросы анкеты «Билет в будущее» и 6 вопросов Снегурочки и Лешего. В конце тебя ждут идеи занятий и карта открытий.":"Можно пройти полную диагностику самостоятельно или выбрать готовую анкету одного из 15 демо-учеников."}</p>}{<div className="demo-quiz-actions"><button className="pill primary" onClick={()=>{setError("");setView("demo")}}>Демо: 15 готовых профилей →</button><span className="muted">В демо исходная анкета уже заполнена — останется 6 уточняющих вопросов.</span></div>}{<h3>Или пройди полную диагностику</h3>}<><label className="field-label" htmlFor="grade">В каком ты классе?</label><select id="grade" value={grade} onChange={e=>setGrade(+e.target.value)}>{Array.from({length:11},(_,i)=><option key={i} value={i+1}>{i+1} класс</option>)}</select><p className="muted">{bandExplanation(grade)}{grade===5?" Для пятого класса используется упрощённая анкета.":""}</p>{showsProfessions(grade)&&<><h3>Как хочешь начать?</h3><div className="option-list">{tracks.map(t=><button key={t.id} aria-pressed={track===t.id} className={`option ${track===t.id?"selected":""}`} onClick={()=>setTrack(t.id)}><strong>{t.title}</strong><small>{t.sub}</small></button>)}</div></>}<button className="pill primary" disabled={busy} onClick={()=>void start()}>{busy?"Загружаем…":"Продолжить →"}</button></></section>}
 {view==="track"&&ownStage==="diagnostic"&&diagnostic[di]&&<DiagnosticQuestion
   question={diagnostic[di]} index={di} count={diagnostic.length} grade={grade}
   selected={dAnswers[diagnostic[di].id]||[]}
   onChoose={value=>choose(diagnostic[di].id,value,diagnostic[di].maxSelections>1,diagnostic[di].maxSelections)}
   onText={value=>setDAnswers(answers=>({...answers,[diagnostic[di].id]:[value]}))}
   onBack={()=>di===0?setOwnStage("select"):setDi(value=>value-1)} onNext={nextOwnDiagnostic}/>}
 {view==="profile"&&<section className={`vector-results ${grade>=9?"vector-results-senior":"vector-results-explorer"}`}><div className="vector-results-hero"><Image src="/assets/mascots/snegurochka/snegurochka_celebrate.png" alt="Снегурочка" width={1182} height={1331} sizes="(max-width: 700px) 45vw, 300px" /><div className="vector-results-intro"><span className="vector-results-status">Диагностика завершена</span><h1>Мой профиль интересов</h1><p>{result?.summary||"Это твой первый портрет интересов на основе ответов. Он поможет исследовать разные направления."}</p><button className="pill primary small" onClick={()=>{setView("results")}}>Посмотреть гипотезы →</button>{demoAiNotice&&<p role="status" className="muted">{demoAiNotice}</p>}</div><Image src="/assets/mascots/leshii/leshii_checklist.png" alt="Леший" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /></div><div className="vector-profile-review"><div className="vector-profile-insights">{profileCards.map(card=><article className="vector-profile-insight" key={card.title}><div className="vector-profile-insight-icon" aria-hidden="true">{card.icon}</div><h3>{card.title}</h3><p>{card.lead}</p><ul>{card.items.map((item,i)=><li key={i}>{item}</li>)}</ul></article>)}{!profileCards.length&&<article className="vector-profile-insight"><h3>Пока недостаточно данных для резюме</h3><p>Мы не будем придумывать твои интересы. Перейди к гипотезам, чтобы изучить доступные направления.</p></article>}</div>{profileThemes.length>0&&<div className="vector-profile-directions"><h2>Что можно исследовать дальше</h2><p>Среди рекомендованных профессий есть такие сферы. Это направления для исследования, а не окончательный выбор.</p><div className="vector-direction-tags">{profileThemes.map(name=><span key={name}>{name}</span>)}</div></div>}<div className="vector-profile-next"><p>На следующем этапе увидишь конкретные профессии и объяснения, почему их стоит рассмотреть.</p><button className="pill primary" onClick={()=>{setView("results")}}>Посмотреть профессиональные гипотезы <span className="vector-profile-cta-arrow" aria-hidden="true">→</span></button></div></div><details><summary>Ответы анкеты</summary><div className="vector-profile-insights">{profileCards.map(card=><article className="vector-profile-insight" key={card.title}><div className="vector-profile-insight-icon" aria-hidden="true">{card.icon}</div><h3>{card.title}</h3><p>{card.lead}</p><ul>{card.items.map((item,i)=><li key={i}>{item}</li>)}</ul></article>)}{!profileCards.length&&<article className="vector-profile-insight"><h3>Пока недостаточно данных для резюме</h3><p>Мы не будем придумывать твои интересы. Перейди к гипотезам, чтобы изучить доступные направления.</p></article>}</div></details></section>}
 {view==="results"&&!showsProfessions(grade)&&<PrimaryExperience result={result} grade={grade} scope={routeScope} notice={demoAiNotice}
   plan={plan} savedIds={routeSaved} routeNotice={routeNotice} routeConflict={routeConflict}
   onToggleSaved={toggleRouteSaved} onRecoverSaved={recoverRouteSaved} onRetrySave={rememberRoute}
   onKeepMyRoute={keepMyRoute} onKeepServerRoute={keepServerRoute} onRestart={()=>setView("home")}/>}
  {view==="results"&&showsProfessions(grade)&&<section className="vector-results">
 <div className="vector-results-hero"><Image src="/assets/mascots/snegurochka/snegurochka_celebrate.png" alt="Снегурочка празднует" width={1182} height={1331} sizes="(max-width: 700px) 45vw, 300px" /><div className="vector-results-intro"><h1>{!showsProfessions(grade)?"Твои интересы":"Мои профессиональные гипотезы"}</h1><p>{result?.summary||"На основе твоих ответов мы подобрали направления, которые могут тебе подойти. Это не окончательный выбор, а старт для исследования и пробы!"}</p>{demoAiNotice&&<p role="status" className="muted">{demoAiNotice}</p>}</div><Image src="/assets/mascots/leshii/leshii_checklist.png" alt="Леший с чек-листом" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /></div>
 <div className="vector-results-layout"><aside className="vector-profile">{!showsProfessions(grade)?<><h2>◎ Твои интересы</h2><p>Здесь только интересы из ответа. Профессии для 1–4 классов не показываем.</p>{interestLabels(result?.interestTags).length?<div className="vector-direction-tags">{interestLabels(result?.interestTags).map((tag:string)=><span key={tag}>{tag}</span>)}</div>:<p className="muted">Подтверждённые интересы в ответе пока не пришли.</p>}</>:<><h2>◎ Сферы рекомендаций</h2><p>Диаграмма показывает, сколько предложенных профессий относится к каждой сфере. Это не процент совпадения и не оценка способностей.</p>{(()=>{const counts=new Map<string,number>();for(const h of (result?.hypotheses||[])){const name=typeof h.industryName==="string"?h.industryName.trim():"";if(name)counts.set(name,(counts.get(name)||0)+1)}const entries=[...counts.entries()].sort((a,b)=>b[1]-a[1]);const max=Math.max(1,...entries.map(x=>x[1]));return entries.length?<div className="vector-sector-chart" role="img" aria-label="Количество рекомендованных профессий по сферам">{entries.map(([name,count])=><div className="vector-sector-row" key={name}><div className="vector-sector-label"><strong>{name}</strong><span>{count} из {(result?.hypotheses||[]).length}</span></div><div className="vector-sector-track"><span style={{width:`${count/max*100}%`}}/></div></div>)}</div>:<p className="muted">Для диаграммы пока нет подтверждённых данных о сферах профессий. Мы не показываем выдуманные проценты.</p>})()}</>}</aside>
 <div className="vector-directions"><h2>{!showsProfessions(grade)?"Что можно попробовать":"Твои профессиональные гипотезы"}</h2><p className="vector-hypothesis-intro">Сравни, чем занимаются специалисты и что в твоих ответах подсказало это направление.</p>{(result?.hypotheses?.length ?? 0) > 0 && result.hypotheses.length < 5 && <p role="status">По твоим ответам удалось обосновать {result.hypotheses.length} из 5 гипотез.</p>}{(result?.hypotheses||[]).length>0&&<button type="button" className="pill outline" aria-pressed={favoritesOnly} onClick={()=>setFavoritesOnly(value=>!value)}>Сохранённые гипотезы ({(result?.hypotheses||[]).filter((h:any)=>savedDirections.includes(String(h.professionId))).length})</button>}{favoritesOnly&&!(result?.hypotheses||[]).some((h:any)=>savedDirections.includes(String(h.professionId)))&&<p role="status">Пока ничего не сохранено. Нажми на сердечко у интересующей гипотезы.</p>}{!showsProfessions(grade)?(activityTitles(result?.activities).length?<div className="vector-direction-list">{activityTitles(result?.activities).map(activity=><article className="vector-direction" key={activity.id}><div className="vector-direction-body"><span className="vector-match">Активность из каталога</span><h3>{activity.title}</h3></div></article>)}</div>:<p className="muted">Пока нет подходящих занятий из каталога. Попробуй вернуться к ответам.</p>):<div className="vector-direction-list">{visibleHypotheses.map(({hypothesis:h,rank}: {hypothesis:any;rank:number})=>{const name=String(h.title||"Направление");const category=/дизайн|твор|креатив|медиа|искус|контент/i.test(name)?"creative":/наук|исслед|био|хим|эколог|медицин/i.test(name)?"science":/програм|цифр|информац|it|айти|технолог|разработ/i.test(name)?"tech":"general";const artwork=professionImage(name,h.catalogProfessionId,h.professionId);const id=String(h.professionId);const saved=savedDirections.includes(id);return <article className="vector-direction" key={id}><div className={`vector-direction-art vector-art-${category}`} aria-hidden="true">{artwork?<Image className="vector-profession-image" src={artwork} alt="" fill sizes="(max-width: 600px) 90vw, 320px" />:<span>{category==="tech"?"⌘":category==="creative"?"✦":category==="science"?"⚗":"✧"}</span>}</div><div className="vector-direction-body"><span className="vector-match">{rank <= 3 ? "Основная гипотеза" : "Альтернативная гипотеза"}{h.industryName ? ` · ${h.industryName}` : ""}</span><h3>{name}</h3><p>{h.reason||"Изучи направление и попробуй подходящие активности."}</p>{Array.isArray(h.tags)&&<div className="vector-direction-tags">{h.tags.map((t:string)=><span key={t}>{t}</span>)}</div>}</div><button className="pill outline" onClick={()=>openProfession(String(h.professionId))}>Изучить профессию →</button><button className={`vector-favorite ${saved?"saved":""}`} aria-label={saved?"Убрать из избранного":"Добавить в избранное"} aria-pressed={saved} onClick={()=>favoriteProfession(id)}>{saved?"♥":"♡"}</button></article>})}</div>}{!showsProfessions(grade)?null:!(result?.hypotheses||[]).length&&<p className="muted">Гипотезы пока не получены. Повтори анализ, чтобы увидеть рекомендации из каталога.</p>}</div></div>
 <div className="vector-route-banner"><Image src="/assets/vector-stories/investigate-a-profession.webp" alt="" {...imageSize("/assets/vector-stories/investigate-a-profession.webp")} sizes="(max-width: 700px) 120px, 300px" /><div><h2>{!showsProfessions(grade)?"Интересы можно проверить на практике":"Сначала исследуй профессию"}</h2><p>{!showsProfessions(grade)?"Выше собраны интересы и занятия из результата диагностики.":"Выбери интересующую гипотезу, узнай о ней больше и посмотри реальные возможности. После этого можно построить маршрут."}</p></div><button className="pill primary" onClick={()=>{setView("profile")}}>← Мой профиль интересов</button></div>
 </section>}
 {view==="opportunities"&&plan.notice&&<p role="status">{plan.notice}</p>}
 {view==="opportunities"&&<OpportunityBrowser category={opportunityCategory} categories={availableCategories} professionId={activeHypothesis?.professionId} professionName={activeHypothesis?.title} trials={activeHypothesis?.trials||[]} programs={activeHypothesis?.programs||[]} filters={activeFilters} onFilters={filters=>setOpportunityFilters(values=>({...values,[opportunityFilterKey]:filters}))} saved={visibleRouteSaved} onSave={routeSessionId?toggleRouteSaved:undefined} onCategory={openCategory} onOrganization={browseOrganization} onProfession={()=>openProfession()} onTrial={id=>openTrial(id,"opportunities")} onRoute={openRoute}/>}
 {view==="route"&&<section className="vector-journey"><div className="vector-flow-nav"><span>Мой профессиональный маршрут</span><div className="vector-journey-nav-actions"><button className="pill outline" onClick={()=>openCategory(availableCategories.some(item=>item.id===opportunityCategory)?opportunityCategory:"trials")}>← К возможностям</button><button className="pill outline" onClick={()=>openProfession()}>К профессии</button><button className="pill outline" onClick={()=>{setSelectedTrialId(null);setView("results")}}>Все гипотезы</button></div></div>
 <div className="vector-journey-hero"><div className="vector-journey-intro"><span className="vector-journey-eyebrow">Мой маршрут</span><h1>{activeHypothesis?.title||"Выбери основное направление"}</h1><p>{activeHypothesis?"Сохраняй возможности и отмечай то, что уже попробовал. Возвращайся к любому этапу в своём темпе.":"Сначала выбери профессиональную гипотезу. Все другие рекомендации сохранятся."}</p>{routeNotice?<p className="muted" role="status">{routeNotice}</p>:null}{routeConflict?<div className="vector-route-conflict"><Image src="/assets/mascots/leshii/leshii_confused.webp" alt="" width={60} height={60} sizes="60px" /><button className="pill primary" type="button" onClick={keepMyRoute}>Сохранить мою версию</button><button className="pill outline" type="button" onClick={keepServerRoute}>Оставить серверную версию</button></div>:null}</div><Image className="vector-journey-art" src="/assets/vector-stories/build-your-route.webp" alt="" {...imageSize("/assets/vector-stories/build-your-route.webp")} sizes="(max-width: 700px) 85vw, 420px" /></div>
 <div className="vector-alternatives"><h2>Твои профессиональные гипотезы</h2><p>Можно переключить направление. Сохранённые возможности остаются в твоём плане.</p><div className="vector-alternatives-list">{allRouteHypotheses.map((h:any)=>{const isActive=String(h.professionId)===selectedProfessionId;return <button key={String(h.professionId)} type="button" aria-pressed={isActive} className={`vector-alternative ${isActive?"vector-alternative-active":""}`} onClick={()=>{if(isActive)return;setSelectedProfessionId(String(h.professionId));setSelectedTrialId(null);setTrialTab("about");setOpportunityCategory("trials");setRouteStage(null)}}><strong>{h.title}</strong><span>{isActive?"✓ Текущее направление":"Выбрать направление →"}</span></button>})}</div>{!activeHypothesis&&<button className="pill primary" onClick={()=>{setView("results")}}>Изучить все гипотезы →</button>}</div><div className="vector-journey-grid"><aside className="vector-journey-left"><div className="vector-journey-panel"><h2>Мой профиль</h2><div className="vector-journey-profile">{mode==="demo" ? <Image src={demoProfile.avatar} alt="Аватар профиля" width={320} height={420} sizes="96px" /> : <Image src="/assets/mascots/snegurochka/snegurochka_sit_notebook.png" alt="Аватар профиля" {...imageSize("/assets/mascots/snegurochka/snegurochka_sit_notebook.png")} sizes="96px" />}<div><strong>{mode==="demo"?demoProfile.name:"Мой маршрут"}</strong><span>{grade} класс</span><span>{(result?.interestTags||[]).length?"Интересы исследованы":"Исследователь"}</span></div></div></div><div className="vector-journey-panel"><h2>Моя активность</h2><div className="vector-journey-stat"><span>Сохранено возможностей</span><b>{plan.current?.kind==="ready"?visibleRouteSaved.length:"…"}</b></div><div className="vector-journey-stat"><span>Выполнено действий</span><b>{plan.current?.kind==="ready"?planItems.filter(item=>item.progress?.status==="done").length:"…"}</b></div><div className="vector-journey-stat"><span>Самостоятельные отметки по направлению</span><b>{routeCompleted.length} / 5</b></div></div><div className="vector-journey-panel"><h2>▦ Ближайшие события</h2><p className="vector-journey-muted">Подтверждённых дат пока нет. События появятся после подключения календаря организаторов.</p><button className="pill outline" onClick={()=>openProfession()}>Все возможности →</button></div></aside>
 <div className="vector-journey-right"><div className="vector-journey-panel vector-journey-map-panel"><div className="vector-journey-heading"><h2>Действия по маршруту</h2></div><div className="vector-journey-stage-list">{routeStageTitles.map((title,i)=><div key={title}>
  <button type="button" onClick={()=>setRouteStage(routeStage===i?null:i)} aria-controls={`route-stage-${i}`} aria-expanded={routeStage===i} className={`${routeStage===i?"selected":""} ${routeCompleted.includes(i)?"completed":""}`.trim()}>
    <span aria-hidden="true">{routeCompleted.includes(i)?"✓":i+1}</span><div><strong>{title}</strong></div><b>{routeStage===i?"Свернуть ↑":"Открыть этап ↓"}</b>
  </button>
  <div id={`route-stage-${i}`} hidden={routeStage!==i}>
    {routeStage===i&&<div className="vector-journey-stage-detail"><div><h3>{title}</h3><RouteStageActions stage={i} grade={grade} active={activeHypothesis} hypotheses={allRouteHypotheses} saved={visibleRouteSaved} plan={plan} onOpenProfession={openProfession} onOpenTrial={id=>openTrial(id,"route")} onOpenCategory={openCategory}/></div>
      <div><p className="muted">Отметка этапа не меняет статусы отдельных действий.</p><button type="button" className="pill outline" onClick={()=>toggleRouteStage(i)}>{routeCompleted.includes(i)?"Отменить отметку":"Отметить как пройденный"}</button></div>
    </div>}
  </div>
 </div>)}</div></div>
 {routeSessionId&&<UnifiedRouteOverview plan={plan} grade={grade} hypotheses={allRouteHypotheses} onOpenProfession={openProfession}/>}<RouteActions key={routeKey} scope={routeScope} professionKey={routeProfession} storageKey={routeKey} /><div className="vector-journey-bottom"><div id="route-self-guided"><SelfGuidedTrial key={routeKey} professionId={activeHypothesis?.catalogProfessionId?String(activeHypothesis.catalogProfessionId):selectedProfessionId} professionName={String(activeHypothesis?.title||"")} grade={grade} savedIds={visibleRouteSaved} onToggleSaved={routeSessionId?toggleRouteSaved:undefined} onlySaved onOpenTrial={(trialId)=>openTrial(trialId,"route")} /></div><div className="vector-journey-panel vector-journey-saved-programs">
  <h2>Мои образовательные возможности</h2>
  <div className="vector-journey-recommendations">{savedPrograms.map((program:OpportunityProgram)=>{
    const id=programKey(program,activeHypothesis?.professionId);
    return <RouteOpportunityCard key={id} title={program.title||program.name||"Образовательная возможность"} details={organizationName(program)} website={programWebsite(program)} selected onToggle={()=>toggleRouteSaved(id)}/>;
  })}{!savedPrograms.length&&<p>Пока нет сохранённых программ по этому направлению.</p>}</div>
 </div>
 <div className="vector-journey-panel">
  <h2>Рекомендуем тебе сейчас</h2>
  <div className="vector-journey-recommendations">{(activeHypothesis?.trials??[]).slice(0,3).map((item:{id:string;title:string;format?:string;municipality?:string})=>{
    const id=String(item.id);
    return <RouteOpportunityCard key={id} title={item.title} details={item.format||item.municipality} selected={visibleRouteSaved.includes(id)} onToggle={()=>toggleRouteSaved(id)} onOpen={()=>openTrial(id,"route")}/>;
  })}{!(activeHypothesis?.trials??[]).length&&<p>{hasActionableRoute(result)
    ? "По этому направлению пока нет подтверждённых проб. Посмотри другие направления или образовательные возможности."
    : "Подтверждённых проб пока нет. Вернись к рекомендациям и изучи интересующую профессию."}</p>}</div>
 </div><div className="vector-journey-help-guide"><div className="vector-journey-help-bubble"><span className="vector-journey-help-eyebrow">СОВЕТ ОТ ЛЕШЕГО</span><h2>Как двигаться дальше?</h2><p>Выбери интересную активность, добавь её в свой маршрут и отмечай пройденное. Необязательно делать всё сразу — двигайся в своём темпе!</p><small>Этапы можно проходить в любом порядке.</small></div><Image src="/assets/mascots/leshii/leshii_alternative.webp" alt="" width={512} height={512} sizes="(max-width: 700px) 140px, 250px" /></div></div></div></div></section>}
 {view==="nextSteps"&&<section className="vector-trial-screen"><div className="vector-flow-nav"><span>Исследование профессии</span></div>{(()=>{const hypothesis=(result?.hypotheses||[]).find((h:any)=>String(h.professionId)===selectedProfessionId);const artwork=professionImage(hypothesis?.title,hypothesis?.catalogProfessionId,hypothesis?.professionId);const trials=Array.isArray(hypothesis?.trials)?hypothesis.trials:[];const selectedTrial=trials.find((t:any)=>String(t.id)===selectedTrialId);const trialSite=publicWebsite(selectedTrial?.source_url);return <><button className="pill outline vector-profession-back" onClick={()=>{if(selectedTrialId)backFromTrial();else setView("results")}}>← {selectedTrialId?(trialBack==="route"?"К маршруту":trialBack==="nextSteps"?"К профессии":"К профессиональным пробам"):"Все гипотезы"}</button>{selectedTrialId&&trialBack!=="nextSteps"&&<button className="pill outline vector-profession-back" onClick={()=>openProfession()}>К исследованию профессии</button>}{selectedTrial?<><div className="vector-trial-hero vector-trial-hero-illustrated"><figure className={`vector-trial-art ${artwork?"vector-trial-art-profession":"vector-trial-art-guide"}`}><div className="vector-trial-art-frame"><Image src={artwork||"/assets/vector-stories/try-a-profession.webp"} alt="" fill sizes="(max-width: 650px) 90vw, 320px" /></div><figcaption>{artwork?"Иллюстрация направления":"Иллюстрация к профессиональной пробе"}</figcaption></figure><div className="vector-trial-title"><span className="eyebrow">ПРОФЕССИОНАЛЬНАЯ ПРОБА</span><h1>{selectedTrial.title}</h1><p>{selectedTrial.description||hypothesis?.reason||"Познакомься с направлением на практике."}</p></div><Image className="vector-trial-leshii" src="/assets/mascots/leshii/leshii_telescope.webp" alt="Леший изучает профессиональную пробу" width={1254} height={1254} sizes="(max-width: 700px) 45vw, 300px" /></div><div className="vector-trial-content"><div className="vector-trial-main"><div className="vector-trial-tabs" role="group" aria-label="Разделы профессиональной пробы">{[{id:"about",label:"О программе"},{id:"schedule",label:"Расписание"},{id:"organizer",label:"Организатор"},{id:"reviews",label:"Отзывы"},{id:"similar",label:"Похожие возможности"}].map(tab=><button type="button" key={tab.id} aria-pressed={trialTab===tab.id} className={trialTab===tab.id?"active":""} onClick={()=>setTrialTab(tab.id)}>{tab.label}</button>)}</div>{trialTab==="about"?<><h2>Что тебя ждёт</h2><p>{selectedTrial.description||"Подробную программу уточняй у организатора."}</p>{[["Порядок работы",selectedTrial.instructions],["Что пригодится",selectedTrial.materials],["Ожидаемый результат",selectedTrial.expected_result]].filter(([,text])=>typeof text==="string"&&text.trim()).map(([label,text])=><div key={label}><h3>{label}</h3><p>{text}</p></div>)}<h2>Какие навыки ты попробуешь</h2>{Array.isArray(selectedTrial.skills_checked)&&selectedTrial.skills_checked.length?<div className="vector-trial-skills">{selectedTrial.skills_checked.map((skill:string)=><span key={skill}>{skill}</span>)}</div>:<p>Список навыков пока не указан.</p>}</>:trialTab==="schedule"?<>{typeof selectedTrial.schedule==="string"&&selectedTrial.schedule.trim()?<p>{selectedTrial.schedule}</p>:<p>Расписание уточняй у организатора.</p>}{trialSite&&<a className="pill outline" href={trialSite} target="_blank" rel="noopener noreferrer">Сайт организатора ↗</a>}</>:trialTab==="organizer"?<p>{typeof selectedTrial.organization==="string"?selectedTrial.organization:selectedTrial.organization?.name||selectedTrial.organization_name||"Организатор пока не указан."}</p>:trialTab==="reviews"?<p>Проверенных отзывов пока нет.</p>:<div className="vector-trial-similar">{trials.filter((t:any)=>String(t.id)!==String(selectedTrial.id)).map((t:any)=><button key={t.id} onClick={()=>{setSelectedTrialId(String(t.id));setTrialTab("about")}}>{t.title} →</button>)}{trials.length<=1&&<p>Другие профпробы по этому направлению пока не найдены.</p>}</div>}</div><aside className="vector-trial-aside"><h2>Информация о пробе</h2>{selectedTrial.format&&<p><b>Формат</b><span>{selectedTrial.format}</span></p>}{selectedTrial.duration_minutes!=null&&<p><b>Продолжительность</b><span>{selectedTrial.duration_minutes} мин.</span></p>}{selectedTrial.municipality&&<p><b>Город</b><span>{selectedTrial.municipality}</span></p>}{selectedTrial.cost!=null&&<p><b>Стоимость</b><span>{selectedTrial.cost}</span></p>}<p><b>Дата и адрес</b><span>Уточняются у организатора</span></p><button className="pill primary" disabled={!routeSessionId} aria-pressed={visibleRouteSaved.includes(String(selectedTrial.id))} onClick={()=>toggleRouteSaved(String(selectedTrial.id))}>{visibleRouteSaved.includes(String(selectedTrial.id))?"✓ Добавлено в план":"＋ Сохранить в план"}</button>{trialSite&&<a className="pill outline" href={trialSite} target="_blank" rel="noreferrer">Сайт организатора ↗</a>}<button type="button" className="pill outline" onClick={()=>{openProfession();setTrialQuestion(`Что стоит обсудить после пробы «${String(selectedTrial.title).slice(0,160)}»?`)}}>Обсудить пробу в примерочной</button><button type="button" className="pill outline" onClick={()=>{openRoute();setRouteStage(1)}}>Отметить практику в маршруте</button><p className="vector-trial-action-note">Адрес и условия записи уточняй у организатора.</p></aside></div><div className="vector-trial-why"><Image src="/assets/mascots/snegurochka/snegurochka_idea_left.png" alt="Снегурочка с идеей" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /><div><h2>Почему это полезно?</h2><p>{hypothesis?.reason||"Профессиональная проба помогает проверить интерес на практике и лучше понять свои сильные стороны."}</p></div></div></>:<><div className="vector-trial-hero vector-profession-hero"><div className="vector-profession-hero-copy"><div className="vector-trial-title"><span className="eyebrow">ПРОФИЛЬ ПРОФЕССИИ</span><h1>{hypothesis?.title||"Выбери профессию"}</h1></div></div>{artwork&&<div className="vector-profession-hero-image"><Image src={artwork} alt="" fill sizes="(max-width: 700px) 90vw, 420px" className="vector-profession-hero-artwork" /></div>}</div><div className="vector-profession-story"><section className="vector-profession-story-card vector-profession-why"><h2>Почему стоит присмотреться?</h2>{hypothesis?.reason&&hypothesis.reason!=="Эта профессия связана с твоими ответами."?<p>{hypothesis.reason}</p>:<p>Узнай, чем занимается специалист, и сравни задачи с тем, что нравится тебе.</p>}<p className="vector-profession-note">Эту гипотезу можно проверить с помощью пробы.</p></section><section className="vector-profession-story-card"><h2>Что делает специалист?</h2>{hypothesis?.whatDoes&&<p>{hypothesis.whatDoes}</p>}{hypothesis?.description&&hypothesis.description!==hypothesis.whatDoes?<p>{hypothesis.description}</p>:!hypothesis?.whatDoes&&<p>Подробное описание пока не представлено в проверенном каталоге.</p>}</section><section className="vector-profession-story-card"><h2>Какие навыки пригодятся?</h2>{(()=>{const raw=[...(Array.isArray(hypothesis?.skills)?hypothesis.skills:[]),...trials.flatMap((t:any)=>Array.isArray(t.skills_checked)?t.skills_checked:[])];const names=[...new Set<string>(raw.map((item:any)=>{const id=typeof item==="string"?item:String(item?.skill_id||item?.id||"");const label=typeof item==="object"?String(item?.name||item?.title||""):String(item);return catalogSkillNames[id]||(/^(skill[_-]?\d+|\d+)$/i.test(label)?"":label)}).filter((name:string)=>name&&!/^skill[_-]?\d+$/i.test(name)))].slice(0,12);return names.length?<div className="vector-profession-skill-grid">{names.map((skill:string)=><span key={skill}>✦ {skill}</span>)}</div>:<p>Подтверждённые названия навыков пока недоступны.</p>})()}<p className="vector-profession-note">Необязательно владеть этими навыками заранее — их можно развивать постепенно.</p></section><SelfGuidedTrial professionId={hypothesis?.catalogProfessionId?String(hypothesis.catalogProfessionId):selectedProfessionId} professionName={String(hypothesis?.title||"")} grade={grade} onOpenTrial={(trialId)=>openTrial(trialId,"nextSteps")} onOpenRoute={openRoute} savedIds={visibleRouteSaved} onToggleSaved={routeSessionId?toggleRouteSaved:undefined} /><section className="vector-profession-story-card vector-profession-explore"><h2>Куда отправимся дальше?</h2><p>Выбери пробу или занятие по этой профессии.</p><div className="vector-profession-category-grid">{availableCategories.map(item=><button className="vector-profession-category" key={item.id} onClick={()=>openCategory(item.id)}><span className="vector-profession-category-icon" aria-hidden="true"><svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{item.id==="trials"?<><path d="M12 5h8M14 5v9L6 25a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2l-8-11V5M10 21h12"/><circle cx="14" cy="24" r="1"/></>:item.id==="clubs"?<><circle cx="16" cy="10" r="4"/><circle cx="6" cy="22" r="3"/><circle cx="26" cy="22" r="3"/><path d="M13 14 8 19m11-5 5 5M10 24h12"/></>:item.id==="universities"?<><path d="m3 12 13-7 13 7-13 7-13-7Zm6 4v7c4 4 10 4 14 0v-7m6-4v10"/></>:<><rect x="7" y="5" width="18" height="22" rx="3"/><path d="M12 11h8m-8 5h8m-8 5h5"/></>}</svg></span><strong>{item.title}</strong><small>{item.desc}</small><span className="vector-profession-category-arrow">→</span></button>)}</div><div className="vector-journey-nav-actions vector-profession-route-action"><button type="button" className="pill primary" onClick={openRoute}>Мой профессиональный маршрут →</button></div><div className="vector-profession-bottom-mascots"><Image src="/assets/mascots/snegurochka/snegurochka_idea_left.png" alt="Снегурочка предлагает идеи" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /><Image src="/assets/mascots/leshii/leshii_compass_left.png" alt="Леший с компасом" width={1312} height={1199} sizes="(max-width: 700px) 45vw, 300px" /></div></section></div>{showsProfessions(grade) && <WorkshopChat professionId={hypothesis?.catalogProfessionId||selectedProfessionId} professionName={String(hypothesis?.title||"")} sessionId={browserSessionId(routeScope)} grade={grade} authenticated={signedIn} defaultOpen={grade>=9||Boolean(trialQuestion)} trialQuestion={trialQuestion??undefined}/>}<div className="vector-legacy-opportunities" hidden><h2>Профессиональные пробы</h2><p>Нажми на карточку, чтобы посмотреть подробности конкретного занятия.</p>{trials.length?<div className="vector-trial-list">{trials.map((t:any)=><article key={t.id} className="vector-trial-preview"><div className="vector-trial-preview-art">✦</div><div><h3>{t.title}</h3><p>{t.description||"Познакомься с профессией на практике."}</p><button className="pill primary" onClick={()=>{setSelectedTrialId(String(t.id));setTrialTab("about")}}>Подробнее о пробе →</button></div></article>)}</div>:<p className="vector-trial-empty">Подтверждённых профпроб по этой гипотезе пока нет. Мы не будем показывать вымышленные мероприятия.</p>}{!hypothesis&&<div className="result-grid">{(result?.nextStepOptions||[]).map((o:any,i:number)=><article className="result-item" key={i}><h3>{o.title||"Возможность"}</h3><p>{o.note||o.organization||"Информация уточняется"}</p>{o.available&&o.url&&<a href={o.url} target="_blank" rel="noreferrer">Подробнее ↗</a>}</article>)}</div>}<section className="vector-profession-section"><h2>Кружки, курсы и образовательные возможности</h2><p className="vector-journey-muted">Здесь показаны только программы, связанные с выбранной профессией в каталоге.</p>{Array.isArray(hypothesis?.programs)&&hypothesis.programs.length>0&&<div className="vector-profession-options">{hypothesis.programs.map((program:any)=><article key={String(program.id)}><span>{program.level||"Образовательная программа"}</span><h3>{program.title}</h3><p>{program.organization||"Организатор не указан"}</p>{typeof program.website==="string"&&/^https?:\/\//i.test(program.website)&&<a href={program.website} target="_blank" rel="noopener noreferrer">Сайт образовательной организации ↗</a>}<small>Связано с профессией в справочнике</small></article>)}</div>}<div className="vector-profession-options">{(hypothesis?.opportunities||[]).filter((o:any)=>o.available).map((o:any,i:number)=><article key={String(o.id||o.title||i)}><span>{o.type==="club"?"Кружок":o.type==="college"?"Образовательная программа":o.type==="online_course"?"Онлайн-курс":"Возможность"}</span><h3>{o.title}</h3><p>{o.note||o.organization||"Подробности у организатора"}</p>{o.url&&<a href={o.url} target="_blank" rel="noreferrer">Подробнее ↗</a>}</article>)}</div>{!(hypothesis?.opportunities||[]).some((o:any)=>o.available)&&!(hypothesis?.programs||[]).length&&<p>Подтверждённых образовательных возможностей для этой профессии пока нет.</p>}</section><button className="pill primary" onClick={openRoute}>Перейти к плану развития →</button></div></>}</>})()}</section>}
 {error&&<div role="alert" className="error">{error}</div>}</main>}
 <footer id="footer"><VectorLogo/><span>Региональный навигатор образовательных и профессиональных возможностей</span><a href="/how-it-works">Как работает «Вектор»</a><Link href="/about">О проекте</Link></footer></>}
