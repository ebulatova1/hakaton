'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {openStore}=require('../storage');
const C=require('../core');
function fixture(){const id='E1',date='2026-12-08';const e={id,name:'Тестовый сотрудник',dept:'Отдел А',group:'Группа 1',active:true,start:540,end:1080,breakStart:780,breakEnd:840};const shift={id,date,status:'work',start:540,end:1080,breakStart:780,breakEnd:840};return {employees:[e],schedule:{[C.key(id,date)]:shift},original:{[C.key(id,date)]:structuredClone(shift)},activity:{},memberships:[],availability:{[C.key(id,date)]:{id,date,available:true,from:null,to:null,reason:''}},forecast:{[C.fkey(date,e.dept,540)]:{date,dept:e.dept,start:540,calls:120,aht:180,productivity:.8}},rules:{...C.DEFAULTS},previous:null,latest:null,importDate:date};}
function sandbox(fn){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wfm-sqlite-'));try{return fn(dir)}finally{fs.rmSync(dir,{recursive:true,force:true})}}
test('SQLite: полное сохранение реляционных данных и восстановление после повторного открытия',()=>sandbox(dir=>{
 const file=path.join(dir,'wfm.db');let s=openStore({file});const state=fixture();s.save(state,'import','Тестовый импорт',{employees:1});s.close();s=openStore({file});assert.deepEqual(s.read(),state);assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM employees').get().n,1);assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM forecasts').get().n,1);assert.equal(s.count(),1);s.close();
}));
test('SQLite: полная история, сохранение старой версии, откат с новой записью',()=>sandbox(dir=>{
 const s=openStore({file:path.join(dir,'wfm.db')});const old=fixture();const first=s.save(old,'import','Исходный график',{});const modified=structuredClone(old);modified.schedule[C.key('E1','2026-12-08')].status='off';const second=s.save(modified,'shift','Изменён статус',{before:'work',after:'off'});assert.equal(s.history()[0].id,second);assert.equal(s.history()[0].changes.after,'off');assert.equal(s.read().schedule[C.key('E1','2026-12-08')].status,'off');const v=s.restore(first);assert.equal(v.state.schedule[C.key('E1','2026-12-08')].status,'work');assert.equal(s.count(),3);assert.equal(s.history()[0].restoreFrom,first);s.close();
}));
test('SQLite: миграция JSON только при пустой базе, старый файл остаётся нетронутым',()=>sandbox(dir=>{
 const file=path.join(dir,'wfm.db'),legacy=path.join(dir,'wfm.json'),old=fixture();fs.writeFileSync(legacy,JSON.stringify(old));let s=openStore({file,legacy});assert.deepEqual(s.read(),old);assert.equal(s.history()[0].action,'migration');const edited=structuredClone(old);edited.employees[0].name='Новое имя';s.save(edited,'employee','Смена ФИО');s.close();s=openStore({file,legacy});assert.equal(s.read().employees[0].name,'Новое имя');assert.equal(JSON.parse(fs.readFileSync(legacy)).employees[0].name,'Тестовый сотрудник');assert.equal(s.count(),2);s.close();
}));
test('SQLite: ошибка импорта не стирает состояние и не создаёт версию',()=>sandbox(dir=>{
 const s=openStore({file:path.join(dir,'wfm.db')});const state=fixture();s.save(state,'import','Первый импорт');const changed=structuredClone(state);changed.employees.push({...changed.employees[0],id:'E1'});assert.throws(()=>s.save(changed,'import','Неправильный импорт'),/UNIQUE constraint/);assert.deepEqual(s.read(),state);assert.equal(s.count(),1);s.close();
}));

test('SQLite: периодная активность сохраняется в реляционной таблице и истории',()=>sandbox(dir=>{const file=path.join(dir,'wfm.db');let st=openStore({file});const s=fixture();s.activity[C.key('E1','2026-12-08')]=false;st.save(s,'activity','Деактивация',{id:'E1'});assert.equal(st.sql.prepare('SELECT active FROM employee_activity').get().active,0);st.close();st=openStore({file});assert.equal(st.read().activity[C.key('E1','2026-12-08')],false);const h=st.history();assert.equal(h[0].action,'activity');st.close();}));

test('SQLite: история переводов сохраняется после перезапуска и восстанавливается из версии',()=>sandbox(dir=>{
 const file=path.join(dir,'wfm.db');let st=openStore({file});const s=fixture();
 const initial=st.save(s,'import','До перевода');
 s.memberships.push({id:'E1',from:'2026-12-09',dept:'Отдел Б',group:'Группа 2'});
 st.save(s,'employee','Перевод',{id:'E1',effectiveFrom:'2026-12-09'});
 st.close();st=openStore({file});
 assert.equal(st.sql.prepare('SELECT COUNT(*) AS n FROM employee_memberships').get().n,1);
 assert.deepEqual(st.read().memberships,s.memberships);
 assert.equal(st.history()[0].action,'employee');
 st.restore(initial);
 assert.deepEqual(st.read().memberships,[]);
 st.close();
}));
test('SQLite: обновление структуры БД с версии 1 до 2',()=>sandbox(dir=>{
 const file=path.join(dir,'wfm.db');let st=openStore({file});const s=fixture();st.save(s,'import','Импорт');
 st.sql.exec('UPDATE schema_versions SET version=1');st.close();
 st=openStore({file});assert.equal(st.sql.prepare('SELECT version FROM schema_versions').get().version,2);
 assert.equal(st.read().employees[0].name,'Тестовый сотрудник');st.close();
}));
