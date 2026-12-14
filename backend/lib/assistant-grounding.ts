// A deliberately conservative deterministic layer, not a proof of entailment.
// Concrete numbers and explicitly named institutions/programs must be in the trusted
// catalogue context. The separate semantic judge still checks meaning and support.
const canonical=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/\p{Cf}/gu,"").replace(/\s+/g," ").trim();
function collectStrings(value:unknown,out:string[],depth=0){
 if(depth>8)return;
 if(typeof value==="string"){out.push(canonical(value));return;}
 if(Array.isArray(value)){for(const x of value)collectStrings(x,out,depth+1);return;}
 if(value&&typeof value==="object")for(const [k,v] of Object.entries(value))if(!/^(?:id|profession_id|program_id|trial_id|grade)$/i.test(k))collectStrings(v,out,depth+1);
}
export function groundingViolation(answer:string,facts:unknown):"unverified_quantity"|"unverified_named_entity"|"generated_link_or_contact"|null{
 const a=canonical(answer);const evidence:string[]=[];collectStrings(facts,evidence);
 // URL and personal contact details must never originate from generated text.
 if(/(?:https?:|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[a-z0-9-]+\.)+(?:ru|com|org|net|edu|рф)(?![\w])|(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2})/iu.test(a))return "generated_link_or_contact";
 const quantities=a.matchAll(/\d(?:[\d\s.,–—-]*\d)?\s*(?:₽|руб(?:л[еяйь]{0,4})?\.?|тыс(?:яч[аи]?)?\.?|млн\.?|балл(?:а|ов)?|%|год(?:а|ов)?|лет|месяц(?:а|ев)?|недел(?:я|и|ь)|час(?:а|ов)?)/giu);
 const compact=(s:string)=>s.replace(/[\s\u00a0]+/g,"").replace(/[–—]/g,"-");
 for(const m of quantities)if(!evidence.some(e=>compact(e).includes(compact(m[0]))))return "unverified_quantity";
 // Named entities explicitly introduced as a quoted institution/program. Unquoted
 // and paraphrased claims are still evaluated by the semantic judge.
 for(const m of a.matchAll(/(?:университет|колледж|институт|академия|техникум|программа|курс)\s*[«"“]([^»"”]{2,150})[»"”]/giu))
  if(!evidence.some(e=>e.includes(canonical(m[1]))))return "unverified_named_entity";
 return null;
}
