'use strict';
const DEFAULTS={aht:180,productivity:.8,open:480,close:1200,maxWeek:2400,maxStreak:5,minRest:720};
const statuses={work:'Рабочая смена',off:'Выходной',vacation:'Отпуск',sick:'Больничный',none:'Не запланирован'};
const key=(id,date)=>id+'|'+date;const fkey=(date,dept,time)=>date+'|'+dept+'|'+time;
function dateISO(x){if(typeof x==='number'){const d=new Date(Date.UTC(1899,11,30)+Math.round(x*86400000));return d.toISOString().slice(0,10)}let v=String(x||'').trim();if(/^\d{4}-\d\d-\d\d/.test(v))return v.slice(0,10);if(/^\d\d\.\d\d\.\d{4}$/.test(v)){let [d,m,y]=v.split('.');return `${y}-${m}-${d}`}throw Error('Неверная дата: '+v)}
function minutes(x){if(x===null||x===undefined||x==='')return null;if(typeof x==='number'){if(x<1)return Math.round(x*1440);return Math.round(x)}if(typeof x==='object'&&typeof x.toString==='function')x=x.toString();let m=/^(\d{1,2}):(\d\d)(?::\d\d)?$/.exec(String(x));if(!m||+m[1]>24||+m[2]>59||(+m[1]===24&&+m[2]!==0))throw Error('Неверное время: '+x);return +m[1]*60 + +m[2]}
function clock(m){return m===null||m===undefined?'':String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
function shiftDate(date,delta){let d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10)}
function monday(date){let d=new Date(date+'T12:00:00Z');return shiftDate(date,-((d.getUTCDay()+6)%7))}
const table=(s)=>{if(!s?.length)throw Error('Пустой лист');let heads=s[0].map(x=>String(x).trim());return s.slice(1).filter(r=>r.some(x=>x!==''&&x!==null)).map((r,i)=>Object.fromEntries(heads.map((h,j)=>[h,r[j]??''])))};
function expectColumns(sheet,cols,rows){if(!rows.length)throw Error('Пустой лист '+sheet);for(const col of cols)if(!(col in rows[0]))throw Error(`Лист «${sheet}»: отсутствует столбец «${col}»`)}
function parseImport(book){const required={ 'Сотрудники':['ID сотрудника','ФИО','Отдел','Группа','Статус','Начало смены по умолчанию','Окончание смены по умолчанию','Начало перерыва по умолчанию','Окончание перерыва по умолчанию'], 'График смен':['Дата','ID сотрудника','Статус дня','Начало смены','Окончание смены','Начало перерыва','Окончание перерыва'], 'Прогноз нагрузки':['Дата','Отдел','Начало интервала','Количество звонков'], 'Доступность':['Дата','ID сотрудника','Доступен'], 'Правила планирования':['Параметр','Значение']};const raw={};for(let [n,c] of Object.entries(required)){if(!book[n])throw Error('Не найден лист '+n);raw[n]=table(book[n]);expectColumns(n,c,raw[n])}
 const employees=raw['Сотрудники'].map(r=>({id:String(r['ID сотрудника']).trim(),name:String(r['ФИО']).trim(),dept:String(r['Отдел']).trim(),group:String(r['Группа']).trim(),active:String(r['Статус']).trim().toLowerCase()==='активен',start:minutes(r['Начало смены по умолчанию']),end:minutes(r['Окончание смены по умолчанию']),breakStart:minutes(r['Начало перерыва по умолчанию']),breakEnd:minutes(r['Окончание перерыва по умолчанию'])}));const seen=new Set();for(const e of employees){if(!e.id||!e.name||!e.dept||seen.has(e.id))throw Error('Пустой или повторный ID сотрудника: '+e.id);seen.add(e.id);if(!validSpan(e.start,e.end,e.breakStart,e.breakEnd))throw Error('Некорректный шаблон '+e.id)}
 const rules={...DEFAULTS};for(const r of raw['Правила планирования']){const k=String(r['Параметр']),v=r['Значение'];if(k==='Среднее время обработки звонка')rules.aht=Number(v);if(k==='Целевая продуктивность')rules.productivity=Number(v)>1?Number(v)/100:Number(v);if(k==='Начало работы отдела')rules.open=minutes(v);if(k==='Окончание работы отдела')rules.close=minutes(v);if(k==='Максимальное рабочее время в неделю')rules.maxWeek=Number(v)*60;if(k==='Максимум рабочих дней подряд')rules.maxStreak=Number(v);if(k==='Минимальный отдых между сменами')rules.minRest=Number(v)*60}if(!(rules.aht>0&&rules.productivity>0&&rules.productivity<=1&&rules.open<rules.close&&rules.maxWeek>0&&rules.maxStreak>0&&rules.minRest>=0))throw Error('Некорректные правила');
 const emp=new Map(employees.map(e=>[e.id,e])),schedule={},availability={},forecast={};for(const r of raw['График смен']){const date=dateISO(r['Дата']),id=String(r['ID сотрудника']).trim();if(!emp.has(id))throw Error('Неизвестный сотрудник в графике '+id);if(r['Отдел']&&String(r['Отдел']).trim()!==emp.get(id).dept)throw Error('Отдел не совпадает для '+id);const s=fromRow(r,date,id);if(schedule[key(id,date)])throw Error('Дублирование смены '+id+' '+date);schedule[key(id,date)]=s;}
 for(const r of raw['Доступность']){const date=dateISO(r['Дата']),id=String(r['ID сотрудника']).trim();if(!emp.has(id))throw Error('Неизвестный сотрудник в доступности '+id);const k=key(id,date);if(availability[k])throw Error('Повторная доступность '+k);availability[k]={date,id,available:String(r['Доступен']).toLowerCase()==='да',from:minutes(r['Доступен с']),to:minutes(r['Доступен до']),reason:String(r['Причина']||'')};}
 for(const r of raw['Прогноз нагрузки']){const date=dateISO(r['Дата']),dept=String(r['Отдел']).trim(),start=minutes(r['Начало интервала']),calls=Number(r['Количество звонков']);if(!employees.some(e=>e.dept===dept)||start===null||start%60!==0||!Number.isFinite(calls)||calls<0||!Number.isInteger(calls))throw Error('Некорректный прогноз '+date+' '+dept+' '+start);const k=fkey(date,dept,start);if(forecast[k])throw Error('Повторный прогноз '+k);forecast[k]={date,dept,start,calls,aht:rules.aht,productivity:rules.productivity};}
 const dates=Object.values(schedule).map(s=>s.date).sort();return {employees,schedule,original:structuredClone(schedule),availability,activity:{},memberships:[],forecast,rules,previous:null,latest:null,importDate:dates[0]||new Date().toISOString().slice(0,10)};
}
function fromRow(r,date,id){const names={'Рабочая смена':'work','Выходной':'off','Отпуск':'vacation','Больничный':'sick','Не запланирован':'none'};const status=names[String(r['Статус дня']).trim()];if(!status)throw Error('Неизвестный статус дня: '+r['Статус дня']);return {date,id,status,start:minutes(r['Начало смены']),end:minutes(r['Окончание смены']),breakStart:minutes(r['Начало перерыва']),breakEnd:minutes(r['Окончание перерыва'])}}
function validSpan(start,end,bs,be){return Number.isInteger(start)&&Number.isInteger(end)&&start>=0&&end<=1440&&start<end&&((bs===null&&be===null)||(Number.isInteger(bs)&&Number.isInteger(be)&&start<=bs&&bs<be&&be<=end))}
function shiftWork(s){return s&&s.status==='work'&&(s.end-s.start)-(s.breakStart===null?0:s.breakEnd-s.breakStart)||0}
/** Historical org placement: baseline is never overwritten by transfers. */
function membershipOn(state,e,date){
 let dept=e.dept,group=e.group,latest='';
 for(const row of state.memberships||[]){
  if(row.id===e.id&&row.from<=date&&row.from>=latest){dept=row.dept;group=row.group;latest=row.from}
 }
 return {dept,group};
}
function departmentsOn(state,from,to){
 const names=new Set();
 for(const f of Object.values(state.forecast||{}))if(f.date>=from&&f.date<=to)names.add(f.dept);
 for(const e of state.employees){for(const d of [from,to])names.add(membershipOn(state,e,d).dept);
  for(const row of state.memberships||[])if(row.id===e.id&&row.from>=from&&row.from<=to)names.add(row.dept);
 }
 return [...names].filter(Boolean).sort((a,b)=>a.localeCompare(b,'ru'));
}
function activeOn(state,e,date){const override=state.activity?.[key(e.id,date)];return override===undefined?!!e.active:!!override}
function availabilityOK(s,e,a,state){if(!activeOn(state,e,s.date)||a?.available===false)return false;if(a?.from!==null&&a?.from!==undefined&&s.start<a.from)return false;if(a?.to!==null&&a?.to!==undefined&&s.end>a.to)return false;return true}
function violates(s,state,otherSchedule=state.schedule){if(!s||s.status!=='work')return [];let errors=[],e=state.employees.find(x=>x.id===s.id),a=state.availability[key(s.id,s.date)];if(!e)return ['Неизвестный сотрудник'];if(!validSpan(s.start,s.end,s.breakStart,s.breakEnd))return ['Неверные часы смены или перерыва'];const r=state.rules;if(s.start<r.open||s.end>r.close)errors.push('Вне часов отдела');if(!availabilityOK(s,e,a,state))errors.push('Сотрудник недоступен');const week=monday(s.date),weekEnd=shiftDate(week,6),weekItems=Object.values(otherSchedule).filter(x=>x.id===s.id&&x.status==='work'&&x.date>=week&&x.date<=weekEnd&&x.date!==s.date);if(weekItems.reduce((sum,x)=>sum+shiftWork(x),shiftWork(s))>r.maxWeek)errors.push('Более 40 часов за неделю');
 for(let delta=-r.maxStreak;delta<=0;delta++){let streak=0;for(let i=0;i<=r.maxStreak;i++){const d=shiftDate(s.date,delta+i),x=d===s.date?s:otherSchedule[key(s.id,d)];if(x?.status==='work')streak++}if(streak>r.maxStreak){errors.push('Более 5 дней подряд');break}}
 for(const offset of [-1,1]){const d=shiftDate(s.date,offset),o=otherSchedule[key(s.id,d)];if(o?.status==='work'){const rest=offset<0?1440-o.end+s.start:1440-s.end+o.start;if(rest<r.minRest)errors.push('Менее 12 часов между сменами')}}return [...new Set(errors)];}
function required(calls,aht,productivity){if(calls===null||calls===undefined)return null;if(calls===0)return 0;return Math.ceil((calls/2)*aht/(1800*productivity)-1e-12)}
function dateRangeActive(state,e,from,to){if(!e.active&&!state.activity)return false;for(let d=from;d<=to;d=shiftDate(d,1))if(activeOn(state,e,d))return true;return false}
function coverage(state,from,to,dept=''){
 const dayDepartments=departmentsOn(state,from,to).filter(d=>!dept||d===dept);
 const emps=state.employees.filter(e=>{
  for(let d=from;d<=to;d=shiftDate(d,1))if(activeOn(state,e,d)&&(!dept||membershipOn(state,e,d).dept===dept))return true;
  return false;
 });
 let rows=[],sumNeed=0,sumCovered=0,deficitHours=0,excessHours=0,maxNeed=0,maxDeficit=0,problems=0,missing=0;
 for(let date=from;date<=to;date=shiftDate(date,1))for(const group of dayDepartments){
  for(let start=state.rules.open;start<state.rules.close;start+=30){
   const f=state.forecast[fkey(date,group,Math.floor(start/60)*60)];
   const need=f?required(f.calls,f.aht,f.productivity):null;
   let assigned=0,onBreak=0,working=0;
   for(const e of emps){
    if(!activeOn(state,e,date)||membershipOn(state,e,date).dept!==group)continue;
    const s=state.schedule[key(e.id,date)],a=state.availability[key(e.id,date)];
    if(!s||s.status!=='work'||s.start>start||s.end<=start||!availabilityOK(s,e,a,state))continue;
    assigned++;
    if(s.breakStart!==null&&s.breakStart<start+30&&s.breakEnd>start)onBreak++;else working++;
   }
   const shortage=need===null?null:Math.max(0,need-working),extra=need===null?null:Math.max(0,working-need);
   if(need===null)missing++;else{sumNeed+=need;sumCovered+=Math.min(need,working);deficitHours+=shortage*.5;excessHours+=extra*.5;maxNeed=Math.max(maxNeed,need);maxDeficit=Math.max(maxDeficit,shortage);if(shortage)problems++}
   rows.push({date,dept:group,start,need,assigned,onBreak,working,shortage,extra});
  }
 }
 return {rows,stats:{employees:emps.length,maxNeed,maxDeficit,deficitHours,excessHours,coveragePct:sumNeed?Math.round(sumCovered/sumNeed*1000)/10:null,problems,missing}};
}
function csv(rows){function quote(v){let text=v===null||v===undefined?'':String(v);if(/^[=+@\-\t\r]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"'}return '\ufeff'+rows.map(r=>r.map(quote).join(';')).join('\r\n')+'\r\n'}
function exportSchedule(state,from,to,dept=''){
 const rows=[['Дата','ID сотрудника','ФИО','Отдел','Группа','Статус','Начало смены','Окончание смены','Начало перерыва','Окончание перерыва']];
 for(let date=from;date<=to;date=shiftDate(date,1))for(const e of state.employees){
  if(!activeOn(state,e,date))continue;
  const org=membershipOn(state,e,date);if(dept&&org.dept!==dept)continue;
  const s=state.schedule[key(e.id,date)]||{status:'none'};
  rows.push([date,e.id,e.name,org.dept,org.group,statuses[s.status],clock(s.start),clock(s.end),clock(s.breakStart),clock(s.breakEnd)]);
 }
 return csv(rows);
}
function exportCoverage(state,from,to,dept=''){const rows=[['Дата','Отдел','Начало интервала','Потребность','Работающие сотрудники','Дефицит','Избыток']];for(const r of coverage(state,from,to,dept).rows)rows.push([r.date,r.dept,clock(r.start),r.need,r.working,r.shortage,r.extra]);return csv(rows)}
function compare(a,b){return {before:a?.stats||null,after:b?.stats||null}}
/** Plan is a draft only: no mutation of the supplied state, no persistence. */
function plan(state,from,to,dept=''){
 if(from>to||shiftDiff(from,to)>34)throw Error('Период планирования должен быть не длиннее 35 дней');
 const draft=structuredClone(state),warnings=[],changes=[],departments=departmentsOn(state,from,to).filter(d=>!dept||d===dept);
 const before=coverage(state,from,to,dept);
 // Isolate each day and department: an improvement in one team cannot conceal a loss in another.
 for(let date=from;date<=to;date=shiftDate(date,1))for(const d of departments){
   const people=draft.employees.filter(e=>membershipOn(draft,e,date).dept===d&&activeOn(draft,e,date));
  const first=coverage(state,date,date,d).rows;
  if(!first.some(r=>r.need!==null)){warnings.push(`Нет прогноза: ${d}, ${date}. График сохранён.`);continue}
 for(const e of draft.employees.filter(e=>membershipOn(draft,e,date).dept===d&&!activeOn(draft,e,date))){
   const k=key(e.id,date),old=draft.schedule[k];
   if(old?.status==='work'){
    const after={id:e.id,date,status:'off',start:null,end:null,breakStart:null,breakEnd:null};
    draft.schedule[k]=after;
    changes.push({id:e.id,name:e.name,dept:d,date,before:structuredClone(old),after,type:'Назначение выходного',reason:'Удаление смены неактивного сотрудника'});
   }
  }
  const originalUnknown=new Map(first.filter(r=>r.need===null).map(r=>[r.start,r.working]));
  if(originalUnknown.size)warnings.push(`Частичный прогноз: ${d}, ${date}, неизвестных интервалов: ${originalUnknown.size}.`);
  const existingProblems=people.flatMap(e=>{const x=draft.schedule[key(e.id,date)];return x?.status==='work'?violates(x,draft).map(error=>`${e.name}: ${error}`):[]});
  if(existingProblems.length){warnings.push(`Конфликт исходного графика: ${d}, ${date}: ${existingProblems.slice(0,2).join('; ')}. Требуется ручное исправление.`);continue}
  const candidatesFor=(e,old)=>{
   const list=[];if(old?.status==='work')list.push({id:e.id,date,status:'off',start:null,end:null,breakStart:null,breakEnd:null});
   const patterns=[{start:e.start,end:e.end,breakStart:e.breakStart,breakEnd:e.breakEnd}];
   if(old?.status==='work')patterns.unshift(old);
   for(const pattern of patterns){
    const duration=pattern.end-pattern.start;if(!Number.isInteger(duration)||duration<=0)continue;
    const breakDuration=pattern.breakStart===null?null:pattern.breakEnd-pattern.breakStart;
    const breakOffset=pattern.breakStart===null?null:pattern.breakStart-pattern.start;
    for(let start=draft.rules.open;start+duration<=draft.rules.close;start+=30){
     for(const delta of breakDuration===null?[0]:[-30,0,30]){
      const bs=breakDuration===null?null:start+breakOffset+delta,be=bs===null?null:bs+breakDuration;
      if(!validSpan(start,start+duration,bs,be))continue;
      list.push({id:e.id,date,status:'work',start,end:start+duration,breakStart:bs,breakEnd:be});
     }
    }
   }
   return list;
  };
  function score(rows){let deficit=0,excess=0;for(const r of rows)if(r.need!==null){deficit+=r.shortage;excess+=r.extra}return {deficit,excess}}
  function changedIntervals(old,candidate,rows){
   const present=(shift,slot)=>shift?.status==='work'&&shift.start<=slot&&shift.end>=slot+30&&!(shift.breakStart!==null&&shift.breakStart<slot+30&&shift.breakEnd>slot);
   let deficit=0,excess=0;
   for(const r of rows){const working=r.working-Number(present(old,r.start))+Number(present(candidate,r.start));
    if(r.need===null){if(working<(originalUnknown.get(r.start)||0))return null;continue}
    deficit+=Math.max(0,r.need-working);excess+=Math.max(0,working-r.need);
   }
   return {deficit,excess};
  }
  // Use strictly improving moves. Never reset every shift to a day off.
  for(let pass=0;pass<2;pass++){
   let improved=false;
   for(const e of people){
    const k=key(e.id,date),old=draft.schedule[k]||null;
    if(old&&['vacation','sick'].includes(old.status))continue;
    if(draft.availability[k]?.available===false)continue;
    const rows=coverage(draft,date,date,d).rows,current=score(rows);
    let best=null;
    for(const candidate of candidatesFor(e,old)){
     if(JSON.stringify(candidate)===JSON.stringify(old))continue;
     if(candidate.status==='work'){
      if(!availabilityOK(candidate,e,draft.availability[k],draft))continue;
      const prev=draft.schedule[k];draft.schedule[k]=candidate;
      const errs=violates(candidate,draft);
      if(prev)draft.schedule[k]=prev;else delete draft.schedule[k];
      if(errs.length)continue;
     }
     const next=changedIntervals(old,candidate,rows);if(!next)continue;
     if(next.deficit>current.deficit||next.deficit===current.deficit&&next.excess>=current.excess)continue;
     if(!best||next.deficit<best.next.deficit||next.deficit===best.next.deficit&&next.excess<best.next.excess)best={candidate,next};
    }
    if(best){
     const previous=structuredClone(old),selected=best.candidate;
     draft.schedule[k]=selected;
     const deltaDeficit=(current.deficit-best.next.deficit)*.5,deltaExcess=(current.excess-best.next.excess)*.5;
     changes.push({id:e.id,name:e.name,dept:d,date,before:previous,after:structuredClone(selected),type:!previous||previous.status!=='work'?'Назначение смены':selected.status==='off'?'Назначение выходного':'Изменение смены',reason:deltaDeficit>0?`Сокращение дефицита на ${deltaDeficit} чел.-ч`:deltaExcess>0?`Сокращение избытка на ${deltaExcess} чел.-ч`:'Оптимизация графика'});
     improved=true;
    }
   }
   if(!improved)break;
  }
 }
 const actualChanges=[...new Map(changes.map(x=>[key(x.id,x.date),x])).values()].filter(x=>JSON.stringify(state.schedule[key(x.id,x.date)]||null)!==JSON.stringify(draft.schedule[key(x.id,x.date)]||null)).map(x=>{
  const old=state.schedule[key(x.id,x.date)]||null;
  const b=coverage(state,x.date,x.date,x.dept).stats,a=coverage(draft,x.date,x.date,x.dept).stats;
  return {...x,before:old,after:structuredClone(draft.schedule[key(x.id,x.date)]||null),type:x.after?.status==='off'?'Назначение выходного':old?.status==='work'?(old.start!==x.after.start&&old.end!==x.after.end||old.start!==x.after.start&&(old.breakStart!==x.after.breakStart||old.breakEnd!==x.after.breakEnd)||old.end!==x.after.end&&(old.breakStart!==x.after.breakStart||old.breakEnd!==x.after.breakEnd)?'Комбинированное изменение':old.start!==x.after.start?'Изменение начала смены':old.end!==x.after.end?'Изменение окончания смены':old.breakStart!==x.after.breakStart||old.breakEnd!==x.after.breakEnd?'Перенос перерыва':'Изменение смены'):'Назначение смены',reason:b.deficitHours>a.deficitHours?'Снижение дефицита (совокупный эффект изменений отдела за день)':b.excessHours>a.excessHours?'Снижение избытка (совокупный эффект изменений отдела за день)':'Устранение недопустимой смены'};
 });
 const after=coverage(draft,from,to,dept);
 // Validate global guarantees and every department independently.
 const byDepartment=departments.map(d=>({dept:d,before:coverage(state,from,to,d).stats,after:coverage(draft,from,to,d).stats}));
 for(const row of byDepartment){
  if(row.after.deficitHours>row.before.deficitHours+1e-8||row.before.coveragePct!==null&&row.after.coveragePct+1e-8<row.before.coveragePct)throw Error(`План ухудшает покрытие отдела ${row.dept}`);
 }
 const baselineViolations=issues(state,from,to,dept).items.filter(x=>x.category==='constraint');
 const afterViolations=issues(draft,from,to,dept).items.filter(x=>x.category==='constraint');
 const baselineIds=new Set(baselineViolations.map(x=>x.id));
 const newErrors=afterViolations.filter(x=>!baselineIds.has(x.id));
 if(newErrors.length)throw Error('План создаёт нарушение: '+newErrors[0].description);
 draft.previous=before.stats;draft.latest=after.stats;
 draft.lastComparison={from,to,dept,before:before.stats,after:after.stats,byDepartment,changes:actualChanges,warnings};
 return {draft,before:before.stats,after:after.stats,byDepartment,changes:actualChanges,warnings};
}
/** Unified diagnostics for the violations centre and scheduler safety checks. */
function issues(state,from,to,dept=''){
 const items=[],seen=new Set();
 function add(item){const id=[item.category,item.type,item.date,item.dept,item.employeeId||'',item.interval??'',item.description].join('|');if(!seen.has(id)){seen.add(id);items.push({id,...item})}}
 for(const s of Object.values(state.schedule)){
  if(s.status!=='work'||s.date<from||s.date>to)continue;
  const e=state.employees.find(x=>x.id===s.id),org=e?membershipOn(state,e,s.date):{dept:''};
  if(dept&&org.dept!==dept)continue;
  for(const description of violates(s,state))add({category:'constraint',type:'Ограничение графика',date:s.date,dept:org.dept,group:e?membershipOn(state,e,s.date).group:'',employeeId:s.id,employee:e?.name||s.id,interval:clock(s.start),description});
 }
 const cov=coverage(state,from,to,dept);
 for(const r of cov.rows){
  if(r.need===null)add({category:'forecast',type:'Нет прогноза',date:r.date,dept:r.dept,interval:clock(r.start),description:'Прогноз для интервала отсутствует'});
  else{
   if(r.shortage>0)add({category:'coverage',type:'Дефицит',date:r.date,dept:r.dept,interval:clock(r.start),description:`Не хватает ${r.shortage} сотрудников`});
   if(r.extra>0)add({category:'coverage',type:'Избыток',date:r.date,dept:r.dept,interval:clock(r.start),description:`Избыток ${r.extra} сотрудников`});
  }
 }
 return {items,summary:{constraints:items.filter(i=>i.category==='constraint').length,deficits:items.filter(i=>i.type==='Дефицит').length,surpluses:items.filter(i=>i.type==='Избыток').length,unknown:items.filter(i=>i.category==='forecast').length}};
}
function shiftDiff(a,b){return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)}
module.exports={parseImport,dateISO,minutes,clock,key,fkey,required,validSpan,violates,coverage,plan,exportSchedule,exportCoverage,shiftDate,shiftDiff,DEFAULTS,statuses,compare,activeOn,dateRangeActive,membershipOn,departmentsOn,issues,availabilityOK};
