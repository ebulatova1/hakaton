'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {parseXlsx}=require('./xlsx');const C=require('./core');const {openStore}=require('./storage');
const PORT=Number(process.env.PORT)||3000,HOST='127.0.0.1',root=__dirname;
const storage=openStore({file:process.env.WFM_DB_PATH||path.join(root,'data','wfm.db')});
let db=storage.read();if(db)console.log('Данные загружены из SQLite data/wfm.db');
const MAX=12*1024*1024;
function assert(x,message){if(!x)throw Error(message)}
function isDate(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&C.dateISO(x)===x&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x}
function validRange(query){const from=query.from,to=query.to;assert(isDate(from)&&isDate(to),'Укажите корректные даты');assert(from<=to,'Начало периода позже окончания');assert(C.shiftDiff(from,to)<=62,'Максимум 63 дня');const dept=query.dept||'';assert(!dept||C.departmentsOn(db,from,to).includes(dept),'Неизвестный отдел');return {from,to,dept}}
function json(res,obj,status=200){const body=JSON.stringify(obj);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body)}
function error(res,e){console.error(e.message);json(res,{error:e.message||'Ошибка сервера'},e.status||400)}
function readBody(req){return new Promise((resolve,reject)=>{let b=[],size=0;req.on('data',x=>{size+=x.length;if(size>MAX){reject(Error('Размер запроса больше 12 МБ'));req.destroy()}else b.push(x)});req.on('end',()=>resolve(Buffer.concat(b)));req.on('error',reject)})}
function obj(buffer){let v;try{v=JSON.parse(buffer.toString('utf8'))}catch{throw Error('Некорректный JSON')};assert(v&&typeof v==='object'&&!Array.isArray(v),'Ожидался объект');return v}
function commit(next,action='update',description='',changes={}){const version=storage.save(next,action,description,changes);db=next;return version}
function statsSnapshot(state,from,to,dept=''){return C.coverage(state,from,to,dept).stats}
function setComparison(before,after,from,to,dept){after.previous=before;after.latest=statsSnapshot(after,from,to,dept);after.lastComparison={from,to,dept,before,after:after.latest}}
function deptExists(name){return C.departmentsOn(db,db.importDate,C.shiftDate(db.importDate,365)).includes(name)}
function validateEmployee(raw,old){let x={id:String(raw.id||'').trim(),name:String(raw.name||'').trim(),dept:String(raw.dept||'').trim(),group:String(raw.group||'').trim(),active:Boolean(raw.active),start:C.minutes(raw.start),end:C.minutes(raw.end),breakStart:C.minutes(raw.breakStart),breakEnd:C.minutes(raw.breakEnd)};
 assert(/^[-\wА-Яа-яЁё]{1,32}$/.test(x.id),'ID: 1–32 буквы, цифры, дефис или подчёркивание');assert(x.name.length>1&&x.name.length<=100&&x.dept.length>0&&x.dept.length<=60&&x.group.length<=60,'Проверьте ФИО, отдел и группу');assert(C.validSpan(x.start,x.end,x.breakStart,x.breakEnd),'Некорректный шаблон смены');assert(x.start%30===0&&x.end%30===0&&x.breakStart%30===0&&x.breakEnd%30===0,'Шаблон должен иметь шаг 30 минут');assert(!old||old.id===x.id,'ID изменять нельзя');return x}
function saveShift(input){const id=String(input.id||''),date=input.date,status=input.status;assert(isDate(date),'Неверная дата');assert(['work','off','vacation','sick','none'].includes(status),'Неизвестный статус');const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');assert(typeof input.available==='boolean','Укажите доступность сотрудника');const next=structuredClone(db),k=C.key(id,date);const prev=statsSnapshot(db,date,date,e.dept);
 const s={id,date,status,start:null,end:null,breakStart:null,breakEnd:null};if(status==='work'){
  s.start=C.minutes(input.start);s.end=C.minutes(input.end);s.breakStart=C.minutes(input.breakStart);s.breakEnd=C.minutes(input.breakEnd);
  assert(C.validSpan(s.start,s.end,s.breakStart,s.breakEnd),'Проверьте время смены и перерыва');assert([s.start,s.end,s.breakStart,s.breakEnd].every(v=>v%30===0),'Время должно быть кратно 30 минут');assert(input.available,'Нельзя назначить недоступного сотрудника');}
 let a=next.availability[k]||{id,date,available:true,from:null,to:null,reason:''};a.available=['vacation','sick'].includes(status)?false:input.available;
 if(status==='vacation'||status==='sick'){a.reason=C.statuses[status];a.from=null;a.to=null}else if(a.available){a.reason='';if(input.from!==undefined)a.from=C.minutes(input.from);if(input.to!==undefined)a.to=C.minutes(input.to)}
 next.availability[k]=a;
 if(status==='none')delete next.schedule[k];else next.schedule[k]=s;
 if(status==='work'){const problems=C.violates(s,next);assert(!problems.length,problems.join('; '))}
 setComparison(prev,next,date,date,e.dept);commit(next,'shift','Изменён график сотрудника '+id+' на '+date,{id,date,before:db.schedule[k]||null,after:next.schedule[k]||null,availabilityBefore:db.availability[k]||null,availabilityAfter:next.availability[k]||null});return {success:true,comparison:next.lastComparison};}
function updateForecast(input){const date=input.date,dept=String(input.dept||''),start=C.minutes(input.start),calls=Number(input.calls),aht=Number(input.aht),productivity=Number(input.productivity);assert(isDate(date)&&deptExists(dept),'Некорректная дата или отдел');assert(Number.isInteger(start)&&start%60===0&&start>=db.rules.open&&start<db.rules.close,'Неверный час прогноза');assert(Number.isSafeInteger(calls)&&calls>=0&&calls<=1e7,'Количество звонков — целое неотрицательное число');assert(aht>0&&aht<=3600&&productivity>0&&productivity<=1,'Некорректное AHT или продуктивность');const before=statsSnapshot(db,date,date,dept),next=structuredClone(db);next.forecast[C.fkey(date,dept,start)]={date,dept,start,calls,aht,productivity};setComparison(before,next,date,date,dept);commit(next,'forecast','Изменён прогноз '+dept+' на '+date,{date,dept,start,before:db.forecast[C.fkey(date,dept,start)]||null,after:next.forecast[C.fkey(date,dept,start)]});return {success:true,comparison:next.lastComparison}}
function updateAvailability(input){const id=String(input.id||''),date=input.date,available=input.available;assert(isDate(date)&&typeof available==='boolean','Неверная дата или доступность');const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');const from=C.minutes(input.from),to=C.minutes(input.to);assert((from===null&&to===null)||(from!==null&&to!==null&&from<to&&from>=0&&to<=1440),'Укажите корректный интервал доступности');const before=statsSnapshot(db,date,date,e.dept),next=structuredClone(db),k=C.key(id,date),s=next.schedule[k];
 if(available&&(s?.status==='vacation'||s?.status==='sick'))throw Error('Сначала отмените отпуск или больничный в календаре');
 next.availability[k]={date,id,available,from,to,reason:available?'':String(input.reason||'Недоступен').slice(0,100)};setComparison(before,next,date,date,e.dept);commit(next,'availability','Изменена доступность сотрудника '+id+' на '+date,{id,date,before:db.availability[k]||null,after:next.availability[k]});return {success:true,comparison:next.lastComparison,warning:s?.status==='work'&&!available?'Назначенная смена не покрывает нагрузку: сотрудник недоступен.':null}}
function updateEmployee(input){
 const id=String(input.id||''),old=db?.employees.find(e=>e.id===id);
 const next=structuredClone(db),x=validateEmployee(input,old);
 next.memberships ||= [];
 const date=input.effectiveFrom || db.importDate;
 assert(isDate(date),'Неверная дата начала перевода');
 const beforeOrg=old?C.membershipOn(db,old,date):null;
 const changedOrg=!!old&&(beforeOrg.dept!==x.dept||beforeOrg.group!==x.group);
 // The baseline department/group belong to the imported historical profile;
 // later transfers must not rewrite them or alter earlier calendar records.
 if(old){
  next.employees[next.employees.findIndex(e=>e.id===id)]={...x,dept:old.dept,group:old.group};
  if(changedOrg){
   next.memberships=next.memberships.filter(m=>!(m.id===id&&m.from===date));
   next.memberships.push({id,from:date,dept:x.dept,group:x.group});
  }
 }else{
  assert(next.employees.length<500,'Лимит сотрудников — 500');next.employees.push(x);
 }
 const to=C.shiftDate(date,6);
 const before=statsSnapshot(db,date,to,'');
 setComparison(before,next,date,to,'');
 commit(next,'employee',changedOrg?'Перевод сотрудника '+id+' с '+date+' в '+x.dept+' / '+x.group:'Изменён профиль сотрудника '+id,
  {id,effectiveFrom:date,before:old||null,after:x,beforeOrg,afterOrg:{dept:x.dept,group:x.group},changedOrg});
 return {success:true,comparison:next.lastComparison,transferred:changedOrg};
}
function validEditPeriod(from,to){assert(isDate(from)&&isDate(to),'Укажите корректные даты периода');assert(from<=to,'Начало периода позже окончания');assert(C.shiftDiff(from,to)<=365,'Максимум 366 дней для одного изменения')}
function saveShiftRange(input){
 const id=String(input.id||''),from=input.from||input.date,to=input.to||from,status=input.status;
 validEditPeriod(from,to);
 assert(['work','off','vacation','sick','none'].includes(status),'Неизвестный статус');
 const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');
 assert(typeof input.available==='boolean','Укажите доступность сотрудника');
 const next=structuredClone(db),before=statsSnapshot(db,from,to,e.dept);
 const start=C.minutes(input.start),end=C.minutes(input.end),breakStart=C.minutes(input.breakStart),breakEnd=C.minutes(input.breakEnd);
 if(status==='work'){
  assert(C.validSpan(start,end,breakStart,breakEnd),'Проверьте время смены и перерыва');
  assert([start,end,breakStart,breakEnd].every(v=>v%30===0),'Время должно быть кратно 30 минутам');
  assert(input.available,'Нельзя назначить недоступного сотрудника');
 }
 const modified=[];for(let d=from;d<=to;d=C.shiftDate(d,1)){
  const k=C.key(id,d),old=next.schedule[k],a=next.availability[k];
  if(status==='work'){
   assert(C.activeOn(next,e,d),`Сотрудник неактивен ${d}`);
   assert(!(a?.available===false&&!['vacation','sick'].includes(old?.status)),`Сотрудник недоступен ${d}: сначала восстановите доступность`);
  }
  const ss={id,date:d,status,start:status==='work'?start:null,end:status==='work'?end:null,breakStart:status==='work'?breakStart:null,breakEnd:status==='work'?breakEnd:null};
  if(status==='none')delete next.schedule[k];else next.schedule[k]=ss;
  next.availability[k]={id,date:d,available:['vacation','sick'].includes(status)?false:input.available,from:null,to:null,reason:['vacation','sick'].includes(status)?C.statuses[status]:input.available?'':String(input.reason||a?.reason||'Недоступен').slice(0,100)};
  modified.push(d);
 }
 if(status==='work')for(const d of modified){const errors=C.violates(next.schedule[C.key(id,d)],next);assert(!errors.length,`${d}: ${errors.join('; ')}`)}
 // Recheck adjacent existing shifts; a range modification must be atomic.
 for(const neighbor of [C.shiftDate(from,-1),C.shiftDate(to,1)]){const s=next.schedule[C.key(id,neighbor)];if(s?.status==='work'){const was=C.violates(db.schedule[C.key(id,neighbor)],db);const now=C.violates(s,next);const added=now.filter(x=>!was.includes(x));assert(!added.length,`${neighbor}: ${added.join('; ')}`)}}
 setComparison(before,next,from,to,e.dept);
 commit(next,'shift','Изменён график '+id+' за '+from+' — '+to,{id,from,to,status,count:modified.length});
 return {success:true,modified:modified.length,comparison:next.lastComparison};
}
function saveActivityRange(input){
 const id=String(input.id||''),from=input.from,to=input.to;
 validEditPeriod(from,to);assert(typeof input.active==='boolean','Укажите активность');
 const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');
 const next=structuredClone(db),before=statsSnapshot(db,from,to,e.dept);
 next.activity ||= {};
 let count=0;for(let d=from;d<=to;d=C.shiftDate(d,1)){
  next.activity[C.key(id,d)]=input.active;count++;
 }
 setComparison(before,next,from,to,e.dept);
 commit(next,'activity','Активность '+id+' '+from+' — '+to+': '+(input.active?'активен':'неактивен'),{id,from,to,active:input.active,count});
 return {success:true,modified:count,comparison:next.lastComparison};
}
function sendCSV(res,body,name){res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store'});res.end(body)}
function serve(req,res,pathname){let file=pathname==='/'?'index.html':pathname.replace(/^\//,'');if(!['index.html','app.js','style.css'].includes(file)){res.writeHead(404);res.end('Not found');return}const ext=path.extname(file);res.writeHead(200,{'Content-Type':ext==='.js'?'text/javascript; charset=utf-8':ext==='.css'?'text/css; charset=utf-8':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});fs.createReadStream(path.join(root,'public',file)).pipe(res)}
const server=http.createServer(async(req,res)=>{try{
 if(req.headers.origin&&req.headers.origin!==`http://${HOST}:${PORT}`){let e=Error('Запрос с другого сайта запрещён');e.status=403;throw e}
 const u=new URL(req.url,`http://${HOST}:${PORT}`),p=u.pathname;if(!p.startsWith('/api/')){if(req.method!=='GET')throw Error('Метод не поддерживается');return serve(req,res,p)}
 if(req.method==='GET'&&p==='/api/state')return json(res,{loaded:!!db,data:db});
 if(req.method==='POST'&&p==='/api/import'){const bytes=await readBody(req);const book=parseXlsx(bytes);const next=C.parseImport(book);commit(next,'import','Импорт исходных данных Excel',{employees:next.employees.length,shifts:Object.keys(next.schedule).length,forecasts:Object.keys(next.forecast).length});return json(res,{success:true,employees:next.employees.length,shifts:Object.keys(next.schedule).length,forecast:Object.keys(next.forecast).length,date:next.importDate});}
 if(!db){let e=Error('Сначала импортируйте XLSX');e.status=409;throw e}
 if(req.method==='GET'&&p==='/api/history'){const limit=Number(u.searchParams.get('limit')||50),offset=Number(u.searchParams.get('offset')||0);return json(res,{events:storage.history(limit,offset),total:storage.count()})}
 if(req.method==='GET'&&p==='/api/coverage'){const {from,to,dept}=validRange(Object.fromEntries(u.searchParams));return json(res,C.coverage(db,from,to,dept))}
 if(req.method==='GET'&&p==='/api/export'){const q=Object.fromEntries(u.searchParams),{from,to,dept}=validRange(q);assert(q.type==='schedule'||q.type==='coverage','Неизвестный формат выгрузки');return sendCSV(res,q.type==='schedule'?C.exportSchedule(db,from,to,dept):C.exportCoverage(db,from,to,dept),`wfm-${q.type}-${from}-${to}.csv`)}
 if(req.method==='GET'&&p==='/api/violations'){const date=u.searchParams.get('date');assert(isDate(date),'Неверная дата');const violations=Object.values(db.schedule).filter(s=>s.date===date&&s.status==='work'&&C.activeOn(db,db.employees.find(e=>e.id===s.id)||{id:s.id,active:false},date)).map(s=>({id:s.id,date,errors:C.violates(s,db)})).filter(s=>s.errors.length);return json(res,{violations})}
 if(req.method==='POST'){const v=obj(await readBody(req));if(p==='/api/shift')return json(res,saveShiftRange(v));if(p==='/api/shift-range')return json(res,saveShiftRange(v));if(p==='/api/activity-range')return json(res,saveActivityRange(v));if(p==='/api/availability')return json(res,updateAvailability(v));if(p==='/api/forecast')return json(res,updateForecast(v));if(p==='/api/employee')return json(res,updateEmployee(v));if(p==='/api/restore'){assert(Number.isSafeInteger(v.version),'Неверная версия');const result=storage.restore(v.version);db=result.state;return json(res,{success:true,version:result.version,restoredFrom:v.version})}if(p==='/api/plan'){const {from,to,dept}=validRange(v);assert(C.shiftDiff(from,to)<=34,'Автопланирование: максимум 35 дней');const result=C.plan(db,from,to,dept);commit(result.draft,'plan','Автопланирование '+from+' — '+to+(dept?' / '+dept:''),{from,to,dept,before:result.before,after:result.after,warnings:result.warnings,changedShifts:Object.keys(result.draft.schedule).filter(k=>JSON.stringify(result.draft.schedule[k])!==JSON.stringify(db.schedule[k])).length});return json(res,{success:true,comparison:result.draft.lastComparison,warnings:result.warnings})}}
 let e=Error('Маршрут не найден');e.status=404;throw e;
 }catch(e){if(!res.headersSent)error(res,e)}});
if(require.main===module)server.listen(PORT,HOST,()=>console.log(`WFM запущен: http://${HOST}:${PORT}`));
module.exports={server};
