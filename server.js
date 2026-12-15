'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {parseXlsx}=require('./xlsx');const C=require('./core');const {openStore}=require('./storage');
const PORT=Number(process.env.PORT)||3000,HOST='127.0.0.1',root=__dirname;
const storage=openStore({file:process.env.WFM_DB_PATH||path.join(root,'data','wfm.db')});
let db=storage.read();const previews=new Map();if(db)console.log('Данные загружены из SQLite data/wfm.db');
const MAX=12*1024*1024;
function assert(x,message){if(!x)throw Error(message)}
function isDate(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&C.dateISO(x)===x&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x}
function validRange(query){const from=query.from,to=query.to;assert(isDate(from)&&isDate(to),'Укажите корректные даты');assert(from<=to,'Начало периода позже окончания');assert(C.shiftDiff(from,to)<=62,'Максимум 63 дня');const dept=query.dept||'';assert(!dept||C.departmentsOn(db,from,to).includes(dept),'Неизвестный отдел');return {from,to,dept}}
function json(res,obj,status=200){const body=JSON.stringify(obj);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body)}
function error(res,e){console.error(e.message);json(res,{error:e.message||'Ошибка сервера'},e.status||400)}
function readBody(req){return new Promise((resolve,reject)=>{let b=[],size=0;req.on('data',x=>{size+=x.length;if(size>MAX){reject(Error('Размер запроса больше 12 МБ'));req.destroy()}else b.push(x)});req.on('end',()=>resolve(Buffer.concat(b)));req.on('error',reject)})}
function obj(buffer){let v;try{v=JSON.parse(buffer.toString('utf8'))}catch{throw Error('Некорректный JSON')};assert(v&&typeof v==='object'&&!Array.isArray(v),'Ожидался объект');return v}
function commit(next,action='update',description='',changes={}){const version=storage.save(next,action,description,changes);db=next;previews.clear();return version}
function statsSnapshot(state,from,to,dept=''){return C.coverage(state,from,to,dept).stats}
function impact(before,after,from,to){const depts=[...new Set([...C.departmentsOn(before,from,to),...C.departmentsOn(after,from,to)])];return depts.map(dept=>({dept,before:statsSnapshot(before,from,to,dept),after:statsSnapshot(after,from,to,dept)}))}
function checkNewlyActive(before,after,e,dates){const bad=[],prior=before.employees.find(x=>x.id===e.id)||e,current=after.employees.find(x=>x.id===e.id)||e;for(const date of dates){if(C.activeOn(before,prior,date)||!C.activeOn(after,current,date))continue;for(let i=-7;i<=7;i++){const day=C.shiftDate(date,i),assignment=after.schedule[C.key(e.id,day)];if(assignment?.status!=='work')continue;const errors=C.violates(assignment,after);if(errors.length)bad.push(day+': '+errors.join(', '))}}assert(!bad.length,'Активация отклонена. Конфликтующие смены: '+[...new Set(bad)].slice(0,8).join('; '))}
function setComparison(before,after,from,to,dept){after.previous=before;after.latest=statsSnapshot(after,from,to,dept);after.lastComparison={from,to,dept,before,after:after.latest}}
function deptExists(name){return C.departmentsOn(db,db.importDate,C.shiftDate(db.importDate,365)).includes(name)}
function validateEmployee(raw,old){let x={id:String(raw.id||'').trim(),name:String(raw.name||'').trim(),dept:String(raw.dept||'').trim(),group:String(raw.group||'').trim(),active:Boolean(raw.active),start:C.minutes(raw.start),end:C.minutes(raw.end),breakStart:C.minutes(raw.breakStart),breakEnd:C.minutes(raw.breakEnd)};
 assert(/^[-\wА-Яа-яЁё]{1,32}$/.test(x.id),'ID: 1–32 буквы, цифры, дефис или подчёркивание');assert(x.name.length>1&&x.name.length<=100&&x.dept.length>0&&x.dept.length<=60&&x.group.length<=60,'Проверьте ФИО, отдел и группу');assert(C.validSpan(x.start,x.end,x.breakStart,x.breakEnd),'Некорректный шаблон смены');assert(x.start%30===0&&x.end%30===0&&x.breakStart%30===0&&x.breakEnd%30===0,'Шаблон должен иметь шаг 30 минут');assert(!old||old.id===x.id,'ID изменять нельзя');return x}
function saveShift(input){return saveShiftRange({...input,from:input.date,to:input.date})}
function updateForecast(input){const date=input.date,dept=String(input.dept||''),start=C.minutes(input.start),calls=Number(input.calls),aht=Number(input.aht),productivity=Number(input.productivity);assert(isDate(date)&&deptExists(dept),'Некорректная дата или отдел');assert(Number.isInteger(start)&&start%60===0&&start>=db.rules.open&&start<db.rules.close,'Неверный час прогноза');assert(Number.isSafeInteger(calls)&&calls>=0&&calls<=1e7,'Количество звонков — целое неотрицательное число');assert(aht>0&&aht<=3600&&productivity>0&&productivity<=1,'Некорректное AHT или продуктивность');const before=statsSnapshot(db,date,date,dept),next=structuredClone(db);next.forecast[C.fkey(date,dept,start)]={date,dept,start,calls,aht,productivity};setComparison(before,next,date,date,dept);commit(next,'forecast','Изменён прогноз '+dept+' на '+date,{date,dept,start,before:db.forecast[C.fkey(date,dept,start)]||null,after:next.forecast[C.fkey(date,dept,start)]});return {success:true,comparison:next.lastComparison}}
function updateAvailability(input){const id=String(input.id||''),date=input.date,available=input.available;assert(isDate(date)&&typeof available==='boolean','Неверная дата или доступность');const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');const from=C.minutes(input.from),to=C.minutes(input.to);assert((from===null&&to===null)||(from!==null&&to!==null&&from<to&&from>=0&&to<=1440),'Укажите корректный интервал доступности');const before=statsSnapshot(db,date,date,''),next=structuredClone(db),k=C.key(id,date),s=next.schedule[k];
 if(available&&(s?.status==='vacation'||s?.status==='sick'))throw Error('Сначала отмените отпуск или больничный в календаре');
 next.availability[k]={date,id,available,from,to,reason:available?'':String(input.reason||'Недоступен').slice(0,100)};if(available&&s?.status==='work'){const errors=C.violates(s,next);assert(!errors.length,errors.join('; '))}setComparison(before,next,date,date,'');next.lastComparison.byDepartment=impact(db,next,date,date);commit(next,'availability','Изменена доступность сотрудника '+id+' на '+date,{id,date,before:db.availability[k]||null,after:next.availability[k]});return {success:true,comparison:next.lastComparison,warning:s?.status==='work'&&!available?'Назначенная смена не покрывает нагрузку: сотрудник недоступен.':null}}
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
 const to=C.shiftDate(date,34);
 if(old&&!old.active&&x.active){const dates=Object.values(next.schedule).filter(s=>s.id===id&&s.status==='work').map(s=>s.date);checkNewlyActive(db,next,old,dates)}
 const before=statsSnapshot(db,date,to,'');
 setComparison(before,next,date,to,'');next.lastComparison.byDepartment=impact(db,next,date,to);
 commit(next,'employee',changedOrg?'Перевод сотрудника '+id+' с '+date+' в '+x.dept+' / '+x.group:'Изменён профиль сотрудника '+id,
  {id,effectiveFrom:date,before:old||null,after:x,beforeOrg,afterOrg:{dept:x.dept,group:x.group},changedOrg});
 return {success:true,comparison:next.lastComparison,transferred:changedOrg};
}
function validEditPeriod(from,to){assert(isDate(from)&&isDate(to),'Укажите корректные даты периода');assert(from<=to,'Начало периода позже окончания');assert(C.shiftDiff(from,to)<=365,'Максимум 366 дней для одного изменения')}
function changeDay(next,id,date,status,input,times){
 const k=C.key(id,date),old=next.schedule[k],a=next.availability[k];
 const wasLeave=['vacation','sick'].includes(old?.status),isLeave=['vacation','sick'].includes(status);
 next.leaveAvailability ||= {};
 if(isLeave){
  if(!wasLeave)next.leaveAvailability[k]={previous:a===undefined?null:structuredClone(a)};
  next.availability[k]={id,date,available:false,from:null,to:null,reason:C.statuses[status]};
 }else if(wasLeave){
  if(Object.hasOwn(next.leaveAvailability,k)){
   const backup=next.leaveAvailability[k];
   if(backup.previous===null)delete next.availability[k];else next.availability[k]=backup.previous;
   delete next.leaveAvailability[k];
  }else{
   // Older imported leave days do not have a trustworthy earlier availability record.
   const restored=input.restoreAvailability;
   assert(restored&&typeof restored.available==='boolean',`${date}: предыдущая доступность неизвестна. Укажите доступность явно перед отменой отсутствия.`);
   const from=C.minutes(restored.from),to=C.minutes(restored.to);
   assert((from===null&&to===null)||(from!==null&&to!==null&&from<to),`${date}: неверный интервал восстанавливаемой доступности`);
   next.availability[k]={id,date,available:restored.available,from,to,reason:restored.available?'':String(restored.reason||'Недоступен').slice(0,100)};
  }
 }
 const shift={id,date,status,start:status==='work'?times.start:null,end:status==='work'?times.end:null,breakStart:status==='work'?times.breakStart:null,breakEnd:status==='work'?times.breakEnd:null};
 if(status==='none')delete next.schedule[k];else next.schedule[k]=shift;
}
function saveShiftRange(input){
 const id=String(input.id||''),from=input.from||input.date,to=input.to||from,status=input.status;
 validEditPeriod(from,to);
 assert(['work','off','vacation','sick','none'].includes(status),'Неизвестный статус');
 const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');
 const next=structuredClone(db),before=statsSnapshot(db,from,to,'');
 const times={start:C.minutes(input.start),end:C.minutes(input.end),breakStart:C.minutes(input.breakStart),breakEnd:C.minutes(input.breakEnd)};
 if(status==='work'){
  assert(C.validSpan(times.start,times.end,times.breakStart,times.breakEnd),'Проверьте время смены и перерыва');
  assert([times.start,times.end].every(v=>v%30===0)&&[times.breakStart,times.breakEnd].every(v=>v===null||v%30===0),'Время должно быть кратно 30 минутам');
 }
 const modified=[];
 for(let date=from;date<=to;date=C.shiftDate(date,1)){
  changeDay(next,id,date,status,input,times);
  if(status==='work'){
   assert(C.activeOn(next,e,date),`Сотрудник неактивен ${date}`);
   const problems=C.violates(next.schedule[C.key(id,date)],next);
   assert(!problems.length,`${date}: ${problems.join('; ')}`);
  }
  modified.push(date);
 }
 // Verify neighbor dates affected by new hours, not only the edited dates.
 for(let i=-7;i<=7;i++)for(const pivot of [from,to]){
  const d=C.shiftDate(pivot,i);if(d>=from&&d<=to)continue;
  const s=next.schedule[C.key(id,d)];if(s?.status!=='work')continue;
  const beforeProblems=C.violates(db.schedule[C.key(id,d)],db),afterProblems=C.violates(s,next);
  const added=afterProblems.filter(x=>!beforeProblems.includes(x));
  assert(!added.length,`${d}: ${added.join('; ')}`);
 }
 setComparison(before,next,from,to,'');next.lastComparison.byDepartment=impact(db,next,from,to);
 commit(next,'shift','Изменён график '+id+' за '+from+' — '+to,{id,from,to,status,count:modified.length});
 return {success:true,modified:modified.length,comparison:next.lastComparison};
}
function saveActivityRange(input){
 const id=String(input.id||''),from=input.from,to=input.to;
 validEditPeriod(from,to);assert(typeof input.active==='boolean','Укажите активность');
 const e=db.employees.find(x=>x.id===id);assert(e,'Сотрудник не найден');
 const next=structuredClone(db),before=statsSnapshot(db,from,to,'');
 next.activity ||= {};
 const dates=[];for(let d=from;d<=to;d=C.shiftDate(d,1)){next.activity[C.key(id,d)]=input.active;dates.push(d)}
 if(input.active)checkNewlyActive(db,next,e,dates);
 setComparison(before,next,from,to,'');next.lastComparison.byDepartment=impact(db,next,from,to);
 commit(next,'activity','Активность '+id+' '+from+' — '+to+': '+(input.active?'активен':'неактивен'),{id,from,to,active:input.active,count:dates.length});
 return {success:true,modified:dates.length,comparison:next.lastComparison};
}
function sendCSV(res,body,name){res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store'});res.end(body)}
function serve(req,res,pathname){let file=pathname==='/'?'index.html':pathname.replace(/^\//,'');if(!['index.html','app.js','style.css'].includes(file)){res.writeHead(404);res.end('Not found');return}const ext=path.extname(file);res.writeHead(200,{'Content-Type':ext==='.js'?'text/javascript; charset=utf-8':ext==='.css'?'text/css; charset=utf-8':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});fs.createReadStream(path.join(root,'public',file)).pipe(res)}
const server=http.createServer(async(req,res)=>{try{
 if(req.headers.origin&&req.headers.origin!==`http://${HOST}:${PORT}`){let e=Error('Запрос с другого сайта запрещён');e.status=403;throw e}
 const u=new URL(req.url,`http://${HOST}:${PORT}`),p=u.pathname;if(!p.startsWith('/api/')){if(req.method!=='GET')throw Error('Метод не поддерживается');return serve(req,res,p)}
 if(req.method==='GET'&&p==='/api/state')return json(res,{loaded:!!db,data:db,version:storage.lastVersion(),undo:storage.history(1,0)[0]||null});
 if(req.method==='POST'&&p==='/api/import'){const bytes=await readBody(req);const book=parseXlsx(bytes);const next=C.parseImport(book);commit(next,'import','Импорт исходных данных Excel',{employees:next.employees.length,shifts:Object.keys(next.schedule).length,forecasts:Object.keys(next.forecast).length});return json(res,{success:true,employees:next.employees.length,shifts:Object.keys(next.schedule).length,forecast:Object.keys(next.forecast).length,date:next.importDate});}
 if(!db){let e=Error('Сначала импортируйте XLSX');e.status=409;throw e}
 if(req.method==='GET'&&p==='/api/history'){const limit=Number(u.searchParams.get('limit')||50),offset=Number(u.searchParams.get('offset')||0);return json(res,{events:storage.history(limit,offset),total:storage.count()})}
 if(req.method==='GET'&&p==='/api/issues'){const {from,to,dept}=validRange(Object.fromEntries(u.searchParams));const data=C.issues(db,from,to,dept);const category=u.searchParams.get('category')||'',group=u.searchParams.get('group')||'',employee=u.searchParams.get('employee')||'',type=u.searchParams.get('type')||'';const matched=data.items.filter(x=>(!category||x.category===category)&&(!group||x.group===group)&&(!employee||x.employeeId===employee)&&(!type||x.type===type));const page=Math.max(1,Number(u.searchParams.get('page')||1)),pageSize=Math.min(100,Math.max(1,Number(u.searchParams.get('pageSize')||50)));assert(Number.isInteger(page)&&Number.isInteger(pageSize),'Некорректная страница');return json(res,{items:matched.slice((page-1)*pageSize,page*pageSize),total:matched.length,summary:data.summary,page,pageSize})}
 if(req.method==='GET'&&p==='/api/coverage'){const {from,to,dept}=validRange(Object.fromEntries(u.searchParams));return json(res,C.coverage(db,from,to,dept))}
 if(req.method==='GET'&&p==='/api/export'){const q=Object.fromEntries(u.searchParams),{from,to,dept}=validRange(q);assert(q.type==='schedule'||q.type==='coverage','Неизвестный формат выгрузки');return sendCSV(res,q.type==='schedule'?C.exportSchedule(db,from,to,dept):C.exportCoverage(db,from,to,dept),`wfm-${q.type}-${from}-${to}.csv`)}
 if(req.method==='GET'&&p==='/api/violations'){const date=u.searchParams.get('date');assert(isDate(date),'Неверная дата');const violations=C.issues(db,date,date).items.filter(i=>i.category==='constraint').map(i=>({id:i.employeeId,date,errors:[i.description]}));return json(res,{violations})}
 if(req.method==='POST'){const v=obj(await readBody(req));if(p==='/api/shift')return json(res,saveShiftRange(v));if(p==='/api/shift-range')return json(res,saveShiftRange(v));if(p==='/api/activity-range')return json(res,saveActivityRange(v));if(p==='/api/availability')return json(res,updateAvailability(v));if(p==='/api/forecast')return json(res,updateForecast(v));if(p==='/api/employee')return json(res,updateEmployee(v));if(p==='/api/restore'){assert(Number.isSafeInteger(v.version),'Неверная версия');const result=storage.restore(v.version);db=result.state;previews.clear();return json(res,{success:true,version:result.version,restoredFrom:v.version})}
 if(p==='/api/undo'){assert(Number.isSafeInteger(v.version),'Укажите версию действия');const result=storage.undo(v.version);db=result.state;previews.clear();return json(res,{success:true,version:result.version,undoneVersion:result.undoneVersion})}
 if(p==='/api/plan'||p==='/api/plan-preview'){
  const {from,to,dept}=validRange(v);assert(C.shiftDiff(from,to)<=34,'Автопланирование: максимум 35 дней');
  const version=storage.lastVersion(),result=C.plan(db,from,to,dept),token=randomUUID();
  if(previews.size>=20)previews.delete(previews.keys().next().value);
  previews.set(token,{version,from,to,dept,result,created:Date.now()});
  return json(res,{success:true,preview:true,token,version,from,to,dept,before:result.before,after:result.after,byDepartment:result.byDepartment,changes:result.changes,warnings:result.warnings,changed:result.changes.length,rowsBefore:C.coverage(db,from,to,dept).rows,rowsAfter:C.coverage(result.draft,from,to,dept).rows});
 }
 if(p==='/api/plan-apply'){
  const entry=previews.get(String(v.token||''));assert(entry,'Предварительный вариант не найден. Запустите планирование заново.');
  if(entry.version!==storage.lastVersion()||Date.now()-entry.created>10*60*1000){previews.delete(String(v.token));const e=Error('Данные изменились или срок просмотра истёк. Запустите планирование заново.');e.status=409;throw e}
  assert(entry.result.changes.length,'Вариант не содержит изменений');
  const check=C.plan(db,entry.from,entry.to,entry.dept);
  assert(JSON.stringify(check.draft.schedule)===JSON.stringify(entry.result.draft.schedule),'Данные или результат планирования изменились. Создайте новый вариант.');
  const result=entry.result;
  result.draft.lastComparison.rowsBefore=C.coverage(db,entry.from,entry.to,entry.dept).rows;
  result.draft.lastComparison.rowsAfter=C.coverage(result.draft,entry.from,entry.to,entry.dept).rows;
  const version=commit(result.draft,'plan','Автопланирование '+entry.from+' — '+entry.to+(entry.dept?' / '+entry.dept:''),{from:entry.from,to:entry.to,dept:entry.dept,before:result.before,after:result.after,byDepartment:result.byDepartment,changes:result.changes,changedShifts:result.changes.length,warnings:result.warnings});
  return json(res,{success:true,version,comparison:result.draft.lastComparison,changed:result.changes.length});
 }}
 let e=Error('Маршрут не найден');e.status=404;throw e;
 }catch(e){if(!res.headersSent)error(res,e)}});
if(require.main===module)server.listen(PORT,HOST,()=>console.log(`WFM запущен: http://${HOST}:${PORT}`));
module.exports={server};
