export const providers = [
 {id:"codex",name:"Codex",glyph:"◉",auth:"Вход через Codex CLI",models:["gpt-6.1-sol","gpt-6.1-terra","gpt-6-luna","gpt-6.2-sol"],color:"#b8bdc9"},
 {id:"claude",name:"Claude Code",glyph:"▦",auth:"Вход через Claude Code",models:["claude-sonnet-5-5","claude-opus-5-5","claude-haiku-5-5"],color:"#ccad94"},
 {id:"antigravity",name:"Antigravity",glyph:"⋀",auth:"Вход через Google",models:["gemini-4-neon","gemini-4-hydrogen"],color:"#a6bfda"},
 {id:"qwen",name:"Qwen Code",glyph:"Q",auth:"Вход через Qwen Code",models:["qwen3.8-max","qwen3.7-plus"],color:"#b4a1d0"},
 {id:"kimi",name:"Kimi Code",glyph:"K",auth:"Вход через Kimi Code",models:["kimi-for-coding","k3-256k"],color:"#8ab4ce"},
 {id:"ollama",name:"Ollama",glyph:"◈",auth:"Локальное подключение",models:["qwen-local","llama-local"],color:"#a0bcaa"}
];
export const uid = (prefix="id") => prefix+"_"+crypto.randomUUID().slice(0,8);
export const provider = id => providers.find(p=>p.id===id) || providers[0];
export const stages = {queued:"В очереди",working:"В работе",review:"На ревью",done:"Готово",failed:"Возврат"};
export function makeRole(name,kind,pid,aid,x,y) {return {id:uid("role"),name,kind,provider:pid,account:aid,model:provider(pid).models[0],reasoning:"Medium",permission:kind==="worker"?"Подтверждать правки":"Только чтение",folder:kind==="orchestrator"?"Папка проекта":"Отдельная копия",x,y};}
export function makeTeam(name,project,accounts,full=false) {
 const roles=[makeRole("Оркестратор","orchestrator","codex",(accounts.codex[0]?.id||null),405,55),
 makeRole("Разработчик","worker","codex",accounts.codex[1]?.id||(accounts.codex[0]?.id||null),70,315),
 makeRole("Ревьюер","reviewer","claude",(accounts.claude[0]?.id||null),405,565)];
 if(full)roles.splice(2,0,makeRole("Исследователь","researcher","antigravity",(accounts.antigravity[0]?.id||null),285,315),makeRole("Тестировщик","tester","qwen",(accounts.qwen[0]?.id||null),500,315),makeRole("DevOps","worker","kimi",(accounts.kimi[0]?.id||null),715,315));
 const links=roles.filter(r=>r.kind!=="orchestrator").map(r=>({id:uid("edge"),from:roles[0].id,to:r.id}));
 const worker=roles.find(r=>r.kind==="worker").id;
 return {id:uid("team"),name,project,roles,links,status:"idle",mode:"hub",concurrency:3,tasks:[
 {id:uid("task"),title:"Исследовать сценарии и ограничения",status:"done",role:roles[0].id,detail:"Определить цель и критерии результата."},
 {id:uid("task"),title:"Подготовить реализацию",status:"queued",role:worker,detail:"Работа в отдельной копии проекта."},
 {id:uid("task"),title:"Проверить состояния и ошибки",status:"queued",role:roles.find(r=>r.kind==="tester")?.id||worker,detail:"Проверить успешный, пустой и ошибочный сценарии."},
 {id:uid("task"),title:"Провести ревью изменений",status:"queued",role:roles.find(r=>r.kind==="reviewer").id,detail:"Сопоставить результат с заданием и проверками."}
 ],events:[{id:uid(),time:Date.now(),text:"Команда подготовлена. Модели не запущены."}],memory:"Проверять результат перед завершением. Не изменять инфраструктуру без подтверждения."};
}
export function seed() {
 const accounts=Object.fromEntries(providers.map(p=>[p.id,[
 {id:uid("acc"),name:"Основной",status:"ready",quota:p.id==="ollama"?null:81,reset:"через 3 д 12 ч",route:"Напрямую",checked:Date.now(),default:true},
 ...(p.id==="codex"||p.id==="claude"?[{id:uid("acc"),name:"Рабочий",status:"ready",quota:46,reset:"через 1 д 8 ч",route:"Профиль проекта",checked:Date.now(),default:false}]:[])
 ]]));
 accounts.codex.push({id:uid("acc"),name:"Резервный",status:"login",quota:null,reset:"не получен",route:"Не назначен",checked:null,default:false});
 const teams=[makeTeam("Разработка продукта","nvp-infra-ctl",accounts,true),makeTeam("Проверка релиза","AI IDE",accounts)];
 const chat={id:uid("chat"),title:"Экран окружений",project:"nvp-infra-ctl",provider:"codex",account:(accounts.codex[0]?.id||null),model:providers[0].models[0],reasoning:"Medium",messages:[
 {role:"user",text:"Сделай экран окружений: состояние серверов, фильтрация и быстрые действия.",time:Date.now()-400000},
 {role:"assistant",text:"Экран собран вокруг состояния окружения. Проблемные узлы видны первыми, детали открываются справа. Проверены пустое окружение, недоступный сервер и выполняющаяся операция. Это пример ответа в прототипе — реальные файлы не изменены.",time:Date.now()-350000,checks:true}
 ]};
 return {version:2,accounts,teams,chats:[chat],automations:[{id:uid("auto"),name:"Проверка изменений",team:teams[1].id,schedule:"Каждый будний день · 10:00",enabled:false}],projects:["nvp-infra-ctl","AI IDE"],visibility:Object.fromEntries(providers.map(p=>[p.id,p.models])),favorites:[providers[0].models[0]],preferences:{accent:"#c48339",animations:true,sidebar:true,fallback:"ask",permission:"Спрашивать",advisor:false},draft:{project:"nvp-infra-ctl",machine:"Этот компьютер",copy:"Отдельная копия",branch:"main",team:"",provider:"codex",account:(accounts.codex[0]?.id||null),model:providers[0].models[0],text:"",skills:["ecc-engineering"],attachments:[]},publications:[]};
}
const key="ai-ide-interactive-v2";
export function load(){try{const d=JSON.parse(localStorage.getItem(key));if(d?.version===2&&Array.isArray(d.teams)&&d.accounts&&d.preferences&&d.draft)return d;}catch{}return seed();}
export function save(state){try{localStorage.setItem(key,JSON.stringify(state));return true;}catch{return false;}}
export function reset(){const d=seed();save(d);return d;}

