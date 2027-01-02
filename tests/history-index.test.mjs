import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {FuelStore} from '../dist/store.js';

test('existing observations upgrade to kind/time index without changing missing and zero values',()=>{
 const dir=mkdtempSync(join(tmpdir(),'fuel-history-index-')); const file=join(dir,'old.sqlite');
 try {
  const raw=new DatabaseSync(file);
  raw.exec("CREATE TABLE events (id TEXT PRIMARY KEY, session TEXT NOT NULL, turn INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX events_scope ON events(session,turn,at); CREATE INDEX events_time ON events(at); CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
  const add=raw.prepare('INSERT INTO events VALUES (?,?,?,?,?,?)');
  add.run('u','s',1,3,'call',JSON.stringify({provider:'fixture',model:'flash',usage:null,usd:null}));
  add.run('z','s',1,3,'call',JSON.stringify({provider:'fixture',model:'flash',usage:{total:0},usd:0}));
  add.run('t','s',1,3,'result',JSON.stringify({usage:{total:42}}));
  raw.exec("INSERT INTO settings VALUES ('config','{\"mode\":\"observe\"}')");
  raw.close();
  const store=new FuelStore(file);
  try{
   assert.deepEqual(store.usageBetween(3,3).map(x=>[x.usage,x.usd]),[[null,null],[{total:0},0]]);
   assert.deepEqual(store.all({kind:'call'}).map(x=>x.id),['u','z']);
   assert.deepEqual(store.setting('config'),{mode:'observe'});
   const check=new DatabaseSync(file,{readOnly:true});
   try{
    const index=check.prepare('PRAGMA index_info(events_kind_time)').all();
    assert.deepEqual(index.map(x=>x.name),['kind','at']);
   } finally {check.close()}
  } finally {store.close()}
 } finally {rmSync(dir,{recursive:true,force:true})}
});
