'use strict';
/** Durable local WFM store. No external dependencies: Node.js built-in node:sqlite. */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const VERSION = 2;
function textJSON(value){return JSON.stringify(value ?? null)}
function parseJSON(value, fallback=null){return value == null ? fallback : JSON.parse(value)}
function openStore(options={}){
  const file=options.file || path.join(__dirname,'data','wfm.db');
  const legacy=options.legacy || path.join(path.dirname(file),'wfm.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const sql=new DatabaseSync(file);
  sql.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, dept TEXT NOT NULL, group_name TEXT NOT NULL,
      active INTEGER NOT NULL CHECK(active IN (0,1)), start_min INTEGER, end_min INTEGER,
      break_start INTEGER, break_end INTEGER
    );
    CREATE TABLE IF NOT EXISTS shifts (
      employee_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL, status TEXT NOT NULL,
      start_min INTEGER, end_min INTEGER, break_start INTEGER, break_end INTEGER,
      PRIMARY KEY(employee_id,date)
    );
    CREATE TABLE IF NOT EXISTS original_shifts (
      employee_id TEXT NOT NULL, date TEXT NOT NULL, status TEXT NOT NULL,
      start_min INTEGER, end_min INTEGER, break_start INTEGER, break_end INTEGER,
      PRIMARY KEY(employee_id,date)
    );
    CREATE TABLE IF NOT EXISTS availability (
      employee_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL,
      available INTEGER NOT NULL CHECK(available IN (0,1)), start_min INTEGER, end_min INTEGER,
      reason TEXT NOT NULL DEFAULT '', PRIMARY KEY(employee_id,date)
    );
    CREATE TABLE IF NOT EXISTS employee_activity (
      employee_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL,
      active INTEGER NOT NULL CHECK(active IN (0,1)), PRIMARY KEY(employee_id,date)
    );
    CREATE TABLE IF NOT EXISTS employee_memberships (
      employee_id TEXT NOT NULL REFERENCES employees(id), effective_from TEXT NOT NULL,
      dept TEXT NOT NULL, group_name TEXT NOT NULL, PRIMARY KEY(employee_id,effective_from)
    );
    CREATE TABLE IF NOT EXISTS forecasts (
      date TEXT NOT NULL, dept TEXT NOT NULL, start_min INTEGER NOT NULL,
      calls INTEGER NOT NULL, aht REAL NOT NULL, productivity REAL NOT NULL,
      PRIMARY KEY(date,dept,start_min)
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS event_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, action TEXT NOT NULL,
      description TEXT NOT NULL, changes_json TEXT NOT NULL, snapshot BLOB NOT NULL,
      restore_from INTEGER
    );
    CREATE INDEX IF NOT EXISTS events_by_action ON event_history(action,id);
    CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY);
  `);
  if(!sql.prepare('SELECT version FROM schema_versions LIMIT 1').get()){
    sql.prepare('INSERT INTO schema_versions(version) VALUES (?)').run(VERSION);
  }
  const currentVersion=sql.prepare('SELECT MAX(version) AS version FROM schema_versions').get().version;
  if(currentVersion===1)sql.exec('UPDATE schema_versions SET version=2 WHERE version=1');
  else if(currentVersion!==VERSION)throw Error('Несовместимая версия базы WFM');
  // Preserve the original JSON as backup; read it only on first-ever database initialization.
  const hasState=!!sql.prepare("SELECT 1 AS found FROM settings WHERE key='importDate'").get();
  if(!hasState && fs.existsSync(legacy)){
    const old=JSON.parse(fs.readFileSync(legacy,'utf8'));
    validateShape(old);
    save(old,'migration','Перенос существующих данных из JSON',{source:'wfm.json',employees:old.employees.length});
  }
  function transact(fn){sql.exec('BEGIN IMMEDIATE');try{const value=fn();sql.exec('COMMIT');return value}catch(e){sql.exec('ROLLBACK');throw e}}
  function validateShape(state){
    if(!state || !Array.isArray(state.employees) || !state.schedule || !state.forecast || !state.availability || !state.rules || !state.importDate)throw Error('Некорректная структура состояния для сохранения');
  }
  function persist(state){
    const del=['shifts','original_shifts','availability','employee_activity','employee_memberships','forecasts','employees','settings'];
    for(const table of del)sql.exec(`DELETE FROM ${table}`);
    const employee=sql.prepare('INSERT INTO employees VALUES(?,?,?,?,?,?,?,?,?)');
    for(const e of state.employees)employee.run(e.id,e.name,e.dept,e.group||'',e.active?1:0,e.start,e.end,e.breakStart,e.breakEnd);
    const shift=sql.prepare('INSERT INTO shifts VALUES(?,?,?,?,?,?,?)');
    const original=sql.prepare('INSERT INTO original_shifts VALUES(?,?,?,?,?,?,?)');
    function putShifts(items,stmt){for(const s of Object.values(items||{}))stmt.run(s.id,s.date,s.status,s.start??null,s.end??null,s.breakStart??null,s.breakEnd??null)}
    putShifts(state.schedule,shift);putShifts(state.original,original);
    const availability=sql.prepare('INSERT INTO availability VALUES(?,?,?,?,?,?)');
    for(const a of Object.values(state.availability))availability.run(a.id,a.date,a.available?1:0,a.from??null,a.to??null,a.reason||'');
    const activity=sql.prepare('INSERT INTO employee_activity VALUES(?,?,?)');
    for(const [k,v] of Object.entries(state.activity||{})){const ix=k.lastIndexOf('|');activity.run(k.slice(0,ix),k.slice(ix+1),v?1:0)}
    const membership=sql.prepare('INSERT INTO employee_memberships VALUES(?,?,?,?)');
    for(const m of state.memberships||[])membership.run(m.id,m.from,m.dept,m.group);
    const forecast=sql.prepare('INSERT INTO forecasts VALUES(?,?,?,?,?,?)');
    for(const f of Object.values(state.forecast))forecast.run(f.date,f.dept,f.start,f.calls,f.aht,f.productivity);
    const setting=sql.prepare('INSERT INTO settings VALUES(?,?)');
    for(const key of ['rules','previous','latest','lastComparison','importDate'])setting.run(key,textJSON(state[key]));
    if(state.leaveAvailability&&Object.keys(state.leaveAvailability).length)setting.run('leaveAvailability',textJSON(state.leaveAvailability));
  }
  function save(state,action='update',description='',changes={},restoreFrom=null){
    validateShape(state);
    const snapshot=zlib.gzipSync(Buffer.from(textJSON(state),'utf8'));
    if(snapshot.length>12*1024*1024)throw Error('Снимок расписания превышает 12 МБ');
    return transact(()=>{
      persist(state);
      const record=sql.prepare('INSERT INTO event_history(created_at,action,description,changes_json,snapshot,restore_from) VALUES(?,?,?,?,?,?)')
        .run(new Date().toISOString(),action,description,textJSON(changes),snapshot,restoreFrom);
      return Number(record.lastInsertRowid);
    });
  }
  function read(){
    if(!sql.prepare("SELECT 1 AS found FROM settings WHERE key='importDate'").get())return null;
    const state={employees:[],schedule:{},original:{},availability:{},activity:{},memberships:[],forecast:{}};
    for(const r of sql.prepare('SELECT * FROM employees ORDER BY id').all())state.employees.push({id:r.id,name:r.name,dept:r.dept,group:r.group_name,active:!!r.active,start:r.start_min,end:r.end_min,breakStart:r.break_start,breakEnd:r.break_end});
    function getShift(table,target){for(const r of sql.prepare(`SELECT * FROM ${table}`).all()){const s={id:r.employee_id,date:r.date,status:r.status,start:r.start_min,end:r.end_min,breakStart:r.break_start,breakEnd:r.break_end};target[s.id+'|'+s.date]=s}}
    getShift('shifts',state.schedule);getShift('original_shifts',state.original);
    for(const r of sql.prepare('SELECT * FROM availability').all()){const a={id:r.employee_id,date:r.date,available:!!r.available,from:r.start_min,to:r.end_min,reason:r.reason};state.availability[a.id+'|'+a.date]=a}
    for(const r of sql.prepare('SELECT * FROM employee_activity').all())state.activity[r.employee_id+'|'+r.date]=!!r.active;
    for(const r of sql.prepare('SELECT * FROM employee_memberships ORDER BY employee_id,effective_from').all())state.memberships.push({id:r.employee_id,from:r.effective_from,dept:r.dept,group:r.group_name});
    for(const r of sql.prepare('SELECT * FROM forecasts').all()){const f={date:r.date,dept:r.dept,start:r.start_min,calls:r.calls,aht:r.aht,productivity:r.productivity};state.forecast[f.date+'|'+f.dept+'|'+f.start]=f}
    for(const r of sql.prepare('SELECT * FROM settings').all()){const value=parseJSON(r.value_json);if(r.key==='lastComparison' && value===null)continue;state[r.key]=value}
    return state;
  }
  function history(limit=50,offset=0){
    if(!Number.isSafeInteger(limit)||limit<1||limit>200||!Number.isSafeInteger(offset)||offset<0)throw Error('Неверные параметры истории');
    return sql.prepare('SELECT id,created_at AS createdAt,action,description,changes_json AS changes,restore_from AS restoreFrom FROM event_history ORDER BY id DESC LIMIT ? OFFSET ?').all(limit,offset).map(r=>({...r,changes:parseJSON(r.changes,{})}));
  }
  function restore(id){
    if(!Number.isSafeInteger(id)||id<1)throw Error('Неверный номер версии');
    const row=sql.prepare('SELECT snapshot FROM event_history WHERE id=?').get(id);
    if(!row)throw Error('Версия расписания не найдена');
    const state=JSON.parse(zlib.gunzipSync(row.snapshot).toString('utf8'));state.memberships ||= [];
    const version=save(state,'restore',`Восстановление версии #${id}`,{restoredVersion:id},id);
    return {state,version};
  }
  function lastVersion(){return Number(sql.prepare('SELECT MAX(id) AS id FROM event_history').get().id||0)}
  function undo(expectedVersion){
    const latest=sql.prepare('SELECT id,action,description FROM event_history ORDER BY id DESC LIMIT 1').get();
    if(!latest||latest.id!==expectedVersion)throw Error('Состояние изменилось. Откройте историю и повторите проверку.');
    if(!['shift','availability','activity','employee','forecast','plan'].includes(latest.action))throw Error('Последняя операция не поддерживает быструю отмену. Воспользуйтесь историей.');
    const before=sql.prepare('SELECT snapshot FROM event_history WHERE id<? ORDER BY id DESC LIMIT 1').get(latest.id);
    if(!before)throw Error('Предыдущее состояние не найдено');
    const state=JSON.parse(zlib.gunzipSync(before.snapshot).toString('utf8'));
    state.memberships ||= [];state.activity ||= {};state.leaveAvailability ||= {};
    const version=save(state,'undo',`Отмена действия #${latest.id}: ${latest.description}`,{undoneVersion:latest.id},latest.id);
    return {state,version,undoneVersion:latest.id};
  }
  function count(){return sql.prepare('SELECT COUNT(*) AS n FROM event_history').get().n}
  return {sql,read,save,restore,undo,lastVersion,history,count,close:()=>sql.close(),file};
}
module.exports={openStore};
