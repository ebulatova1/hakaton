'use strict';
const zlib=require('node:zlib');
const MAX_COMPRESSED=12*1024*1024,MAX_UNZIPPED=48*1024*1024;
function unzip(buf){
 if(!Buffer.isBuffer(buf)||buf.length>MAX_COMPRESSED)throw Error('Размер XLSX превышает 12 МБ');
 const files=new Map();let at=0,total=0,n=0;
 while(at+4<=buf.length){const sig=buf.readUInt32LE(at);if(sig===0x04034b50){
  if(at+30>buf.length)throw Error('Повреждён ZIP');const flags=buf.readUInt16LE(at+6),method=buf.readUInt16LE(at+8),csize=buf.readUInt32LE(at+18),usize=buf.readUInt32LE(at+22),nl=buf.readUInt16LE(at+26),el=buf.readUInt16LE(at+28);
  if(flags&8)throw Error('Неподдерживаемый вариант ZIP с дескриптором');
  const start=at+30+nl+el;if(start+csize>buf.length)throw Error('Некорректная запись ZIP');
  const name=buf.subarray(at+30,at+30+nl).toString('utf8');if(!name||name.includes('..')||name.startsWith('/')||name.includes('\\'))throw Error('Опасный путь в XLSX');
  if(++n>250||usize>MAX_UNZIPPED||total+usize>MAX_UNZIPPED)throw Error('Лимит распаковки XLSX');
  if(files.has(name))throw Error('Дублирующийся элемент ZIP');
  if(method!==8&&method!==0)throw Error('Неподдерживаемое сжатие XLSX');
  const raw=buf.subarray(start,start+csize);const out=method===8?zlib.inflateRawSync(raw,{maxOutputLength:MAX_UNZIPPED-total+1}):raw;
  if(out.length!==usize)throw Error('Неверный размер ZIP-элемента');total+=out.length;files.set(name,out.toString('utf8'));at=start+csize;
 }else if(sig===0x02014b50||sig===0x06054b50)break;else throw Error('Некорректный архив XLSX');}
 return files;
}
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
function dec(s){return String(s??'').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_,x)=>x[0]==='#'?String.fromCodePoint(parseInt(x[1].toLowerCase()==='x'?x.slice(2):x.slice(1),x[1].toLowerCase()==='x'?16:10)):entities[x]||_)}
function attr(str,key){const x=new RegExp('(?:^|\\s)'+key+'="([^"]*)"').exec(str);return x?dec(x[1]):''}
function nodes(xml,tag){return [...xml.matchAll(new RegExp('<(?:[A-Za-z0-9_]+:)?'+tag+'\\b([^>]*?)(?:\\s*/>|>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_]+:)?'+tag+'>)','g'))].map(m=>({attr:m[1],body:m[2]||''}));}
function texts(xml){return nodes(xml,'t').map(x=>dec(x.body.replace(/<[^>]+>/g,''))).join('')}
function cellValue(node,shared){let type=attr(node.attr,'t');if(type==='inlineStr')return texts(node.body);const v=nodes(node.body,'v')[0];if(!v)return type==='str'?texts(node.body):'';let value=dec(v.body);if(type==='s'){const idx=Number(value);if(!Number.isInteger(idx)||!shared[idx]&&shared[idx]!=='')throw Error('Недопустимый индекс sharedStrings');return shared[idx]}
 if(type==='b')return value==='1';if(type==='e')throw Error('Ошибка в ячейке XLSX');if(type==='str')return value;return /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)?Number(value):value;}
function parseXlsx(buf){const z=unzip(buf);if([...z.keys()].some(n=>/vbaProject|externalLinks|embeddings|activeX|\.bin$/i.test(n)))throw Error('Макросы и внешние вложения не поддерживаются');const wb=z.get('xl/workbook.xml'),rel=z.get('xl/_rels/workbook.xml.rels');if(!wb||!rel)throw Error('Отсутствует структура workbook');
 const relationships=new Map(nodes(rel,'Relationship').map(x=>[attr(x.attr,'Id'),attr(x.attr,'Target')]));
 const shared=nodes(z.get('xl/sharedStrings.xml')||'','si').map(x=>texts(x.body));if(shared.length>100000)throw Error('Слишком много строк');
 const result={};for(const sheet of nodes(wb,'sheet')){const name=attr(sheet.attr,'name'),rid=attr(sheet.attr,'r:id');let target=relationships.get(rid);if(!target)throw Error('Отсутствует связь листа '+name);
 target=target.startsWith('/')?target.replace(/^\//,''):target.startsWith('xl/')?target:'xl/'+target.replace(/^\.\//,'');if(!/^xl\/worksheets\/[^/]+\.xml$/.test(target))throw Error('Неподдерживаемая ссылка листа');const xml=z.get(target);if(!xml)throw Error('Не найден лист '+name);const all=[];
 for(const row of nodes(xml,'row')){const o={};for(const c of nodes(row.body,'c')){const ref=attr(c.attr,'r'),m=/^([A-Z]+)\d+$/.exec(ref);if(!m)continue;let index=0;for(const letter of m[1])index=index*26+letter.charCodeAt(0)-64;index--;if(index>100)throw Error('Слишком широкий лист');o[index]=cellValue(c,shared)}const width=Math.max(0,...Object.keys(o).map(Number))+1;all.push(Array.from({length:width},(_,i)=>o[i]??''));if(all.length>100000)throw Error('Лимит строк XLSX');}
 if(result[name])throw Error('Дублирование листа '+name);result[name]=all;}
 return result;
}
module.exports={parseXlsx};
