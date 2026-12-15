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
function plan(state,from,to,dept=''){if(from>to||shiftDiff(from,to)>34)throw Error('Период планирования должен быть не длиннее 35 дней');const draft=structuredClone(state);let warnings=[];const before=coverage(state,from,to,dept);const departments=departmentsOn(state,from,to).filter(d=>!dept||d===dept);
 for(let date=from;date<=to;date=shiftDate(date,1))for(const d of departments){const people=draft.employees.filter(e=>membershipOn(draft,e,date).dept===d);for(const e of people){const k=key(e.id,date),s=draft.schedule[k];if(s?.status==='vacation'||s?.status==='sick')continue;if(s?.status==='work'){const errs=violates(s,draft);if(errs.length)warnings.push(`${date} ${e.name}: ${errs.join(', ')}`)}draft.schedule[k]={date,id:e.id,status:'off',start:null,end:null,breakStart:null,breakEnd:null}}
 // Greedy: repeatedly choose one admissible employee shift with greatest deficit reduction.
 let iterations=0;while(iterations++<people.length){const cov=coverage(draft,date,date,d),base=cov.stats.deficitHours;if(base<=0)break;let best=null;
 for(const e of people){const k=key(e.id,date),s=draft.schedule[k];if(s?.status==='vacation'||s?.status==='sick'||s?.status==='work'||!activeOn(draft,e,date))continue;const duration=e.end-e.start,breakDur=e.breakEnd-e.breakStart,offset=e.breakStart-e.start;if(duration<=0||breakDur<=0)continue;
 for(let begin=draft.rules.open;begin+duration<=draft.rules.close;begin+=30){for(let breakOffset of [offset,Math.max(0,offset-30),offset+30]){const bs=begin+breakOffset,be=bs+breakDur;if(bs<begin||be>begin+duration||bs%30!==0)continue;const candidate={id:e.id,date,status:'work',start:begin,end:begin+duration,breakStart:bs,breakEnd:be};if(violates(candidate,draft).length)continue;draft.schedule[k]=candidate;let gain=0,extra=cov.stats.excessHours;for(const interval of cov.rows){if(interval.need===null||interval.start<begin||interval.start+30>begin+duration||interval.start<be&&interval.start+30>bs)continue;gain+=Math.min(1,Math.max(0,interval.need-interval.working))*.5;extra+=(Math.max(0,interval.working+1-interval.need)-Math.max(0,interval.working-interval.need))*.5}draft.schedule[k]=s;if(gain>1e-8&&(!best||gain>best.gain+1e-8||(Math.abs(gain-best.gain)<1e-8&&extra<best.extra)))best={k,candidate,gain,extra};}}
 }
 if(!best)break;draft.schedule[best.k]=best.candidate;}
 }
 const invalid=[];for(const s of Object.values(draft.schedule))if(s.status==='work'&&s.date>=from&&s.date<=to&&(!dept||membershipOn(draft,draft.employees.find(e=>e.id===s.id)||{id:s.id,dept:'',group:''},s.date).dept===dept)){let v=violates(s,draft);if(v.length)invalid.push(`${s.id} ${s.date}: ${v.join(', ')}`)}if(invalid.length)throw Error('Невозможно применить график с нарушениями: '+invalid.slice(0,4).join('; '));
 const after=coverage(draft,from,to,dept);draft.previous=before.stats;draft.latest=after.stats;draft.lastComparison={from,to,dept,before:before.stats,after:after.stats};return {draft,before:before.stats,after:after.stats,warnings:warnings.slice(0,20)};
}
function shiftDiff(a,b){return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)}
module.exports={parseImport,dateISO,minutes,clock,key,fkey,required,validSpan,violates,coverage,plan,exportSchedule,exportCoverage,shiftDate,shiftDiff,DEFAULTS,statuses,compare,activeOn,dateRangeActive,membershipOn,departmentsOn};
