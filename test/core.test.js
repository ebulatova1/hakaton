'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../core');
const date='2026-12-08';
const alice={id:'E1',name:'Алиса',dept:'Отдел А',group:'Группа 1',active:true,start:540,end:1080,breakStart:780,breakEnd:840};
function state(){return {employees:[structuredClone(alice)],schedule:{},original:{},availability:{},memberships:[],forecast:{},rules:{...C.DEFAULTS},previous:null,latest:null}}
const shift=(d=date,start=540,end=1080,bs=780,be=840)=>({id:'E1',date:d,status:'work',start,end,breakStart:bs,breakEnd:be});
function addForecast(s,d=date,h=9,calls=120){s.forecast[C.fkey(d,'Отдел А',h*60)]={date:d,dept:'Отдел А',start:h*60,calls,aht:180,productivity:.8}}
test('формула: 120 звонков => 8 человек в получасовом интервале',()=>{assert.equal(C.required(120,180,.8),8);assert.equal(C.required(0,180,.8),0);assert.equal(C.required(null,180,.8),null)});
test('перерыв не покрывает нагрузку; неизвестный прогноз не означает ноль',()=>{const s=state();s.schedule[C.key('E1',date)]=shift();addForecast(s,date,13,16);const c=C.coverage(s,date,date,'Отдел А');assert.equal(c.rows.find(x=>x.start===780).working,0);assert.equal(c.rows.find(x=>x.start===780).onBreak,1);assert.equal(c.rows.find(x=>x.start===540).need,null);assert.equal(c.rows.find(x=>x.start===780).shortage,1);assert.ok(c.stats.missing>0)});
test('недоступные и неактивные сотрудники не покрывают',()=>{const s=state();s.schedule[C.key('E1',date)]=shift();addForecast(s,date,9,16);assert.equal(C.coverage(s,date,date,'Отдел А').rows.find(x=>x.start===540).working,1);s.availability[C.key('E1',date)]={available:false,from:null,to:null};assert.equal(C.coverage(s,date,date,'Отдел А').rows.find(x=>x.start===540).working,0);s.availability={};s.employees[0].active=false;assert.equal(C.coverage(s,date,date,'Отдел А').rows.find(x=>x.start===540).working,0);assert.equal(C.coverage(s,date,date,'Отдел А').stats.employees,0)});
test('проверка границ перерыва, часов отдела и отдыха 12 часов',()=>{const s=state();assert.equal(C.validSpan(540,1080,500,600),false);assert.equal(C.violates(shift(date,420,960,700,760),s).includes('Вне часов отдела'),true);s.schedule[C.key('E1','2026-12-07')]=shift('2026-12-07',600,1200,900,960);assert.ok(C.violates(shift(date,450,1020,780,840),s).includes('Менее 12 часов между сменами'))});
test('ограничение 40 часов и пять дней подряд',()=>{const s=state();for(let day=7;day<=11;day++)s.schedule[C.key('E1',`2026-12-${day.toString().padStart(2,'0')}`)]=shift(`2026-12-${day.toString().padStart(2,'0')}`);const sixth=shift('2026-12-12');const errors=C.violates(sixth,s);assert.ok(errors.some(x=>x.includes('40 часов')));assert.ok(errors.some(x=>x.includes('5 дней')))});
test('автопланирование сохраняет отпуск, не трогает период за границами и соблюдает правила',()=>{const s=state();s.employees.push({...alice,id:'E2',name:'Боб'});s.schedule[C.key('E1','2026-12-07')]=shift('2026-12-07');s.schedule[C.key('E2',date)]={id:'E2',date,status:'vacation',start:null,end:null,breakStart:null,breakEnd:null};addForecast(s,date,9,120);const outside=structuredClone(s.schedule[C.key('E1','2026-12-07')]);const p=C.plan(s,date,date,'Отдел А');assert.deepEqual(p.draft.schedule[C.key('E1','2026-12-07')],outside);assert.equal(p.draft.schedule[C.key('E2',date)].status,'vacation');for(const v of Object.values(p.draft.schedule))if(v.date===date&&v.status==='work')assert.deepEqual(C.violates(v,p.draft),[]);assert.ok(p.after.deficitHours<=p.before.deficitHours)});
test('экспорт CSV: BOM, точка с запятой и защита Excel-формул',()=>{const s=state();s.employees[0].name='=HYPERLINK(1)';const v=C.exportSchedule(s,date,date);assert.equal(v.charCodeAt(0),0xfeff);assert.ok(v.includes(';'));assert.ok(v.includes("'=HYPERLINK"));assert.ok(v.includes('Не запланирован'))});

test('неактивный сотрудник отсутствует в экспорте смен, но его отдел сохраняет дефицит',()=>{const s=state();s.employees[0].active=false;addForecast(s,date,9,120);assert.ok(!C.exportSchedule(s,date,date).includes('Алиса'));const c=C.coverage(s,date,date,'Отдел А');assert.equal(c.stats.employees,0);assert.equal(c.rows.find(x=>x.start===540).need,8);assert.equal(c.rows.find(x=>x.start===540).shortage,8);});
test('активность по диапазону дат переопределяет базовый статус и исключает из планирования',()=>{const s=state();s.activity={[C.key('E1',date)]:false};s.schedule[C.key('E1',date)]=shift();addForecast(s,date,9,120);assert.equal(C.activeOn(s,s.employees[0],date),false);assert.equal(C.coverage(s,date,date,'Отдел А').stats.maxDeficit,8);const planned=C.plan(s,date,date,'Отдел А');assert.notEqual(planned.draft.schedule[C.key('E1',date)].status,'work');s.activity[C.key('E1',date)]=true;assert.equal(C.activeOn(s,s.employees[0],date),true);});
test('временная активация ранее неактивного сотрудника',()=>{const s=state();s.employees[0].active=false;s.activity={[C.key('E1',date)]:true};assert.equal(C.activeOn(s,s.employees[0],date),true);assert.equal(C.activeOn(s,s.employees[0],'2026-12-09'),false);});

test('перевод сотрудника между отделами действует только с даты и сохраняет старое покрытие',()=>{
 const s=state(),before='2026-12-07',after='2026-12-08';
 s.schedule[C.key('E1',before)]=shift(before);
 s.schedule[C.key('E1',after)]=shift(after);
 for(const d of [before,after])for(const dept of ['Отдел А','Отдел Б'])s.forecast[C.fkey(d,dept,540)]={date:d,dept,start:540,calls:16,aht:180,productivity:.8};
 s.memberships=[{id:'E1',from:after,dept:'Отдел Б',group:'Группа 2'}];
 assert.deepEqual(C.membershipOn(s,s.employees[0],before),{dept:'Отдел А',group:'Группа 1'});
 assert.deepEqual(C.membershipOn(s,s.employees[0],after),{dept:'Отдел Б',group:'Группа 2'});
 assert.equal(C.coverage(s,before,before,'Отдел А').rows.find(x=>x.start===540).working,1);
 assert.equal(C.coverage(s,after,after,'Отдел А').rows.find(x=>x.start===540).working,0);
 assert.equal(C.coverage(s,after,after,'Отдел Б').rows.find(x=>x.start===540).working,1);
 assert.equal(C.coverage(s,after,after,'Отдел А').rows.find(x=>x.start===540).shortage,1);
 const csvBefore=C.exportSchedule(s,before,before),csvAfter=C.exportSchedule(s,after,after);
 assert.ok(csvBefore.includes('Отдел А'));assert.ok(csvAfter.includes('Отдел Б'));assert.ok(csvAfter.includes('Группа 2'));
});
test('автопланирование распределяет переведённого сотрудника только в новый отдел',()=>{
 const s=state();s.memberships=[{id:'E1',from:date,dept:'Отдел Б',group:'Группа 2'}];
 s.forecast[C.fkey(date,'Отдел Б',540)]={date,dept:'Отдел Б',start:540,calls:120,aht:180,productivity:.8};
 s.forecast[C.fkey(date,'Отдел А',540)]={date,dept:'Отдел А',start:540,calls:120,aht:180,productivity:.8};
 const result=C.plan(s,date,date,'Отдел Б');
 assert.equal(result.draft.schedule[C.key('E1',date)].status,'work');
 assert.ok(result.after.deficitHours<result.before.deficitHours);
 assert.equal(C.coverage(result.draft,date,date,'Отдел А').rows.find(x=>x.start===540).working,0);
});
