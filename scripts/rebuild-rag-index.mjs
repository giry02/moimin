import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createPersistentSemanticIndex } from '../web/server/local/persistent-semantic-index.mjs';
import { createRagIndexSourceReader } from '../web/server/local/rag-index-sources.mjs';

const {values}=parseArgs({ options:{data:{type:'string'},batch:{type:'string',default:'128'},reset:{type:'boolean',default:false},stats:{type:'boolean',default:false},help:{type:'boolean',short:'h'}},strict:true });
if(values.help){console.log('Usage: node scripts/rebuild-rag-index.mjs --data <existing DB directory> [--batch 128] [--reset | --stats]');process.exit(0);}
if(!values.data)throw new Error('Specify the existing MOIMIN_DATA_DIR with --data.');
if(values.reset&&values.stats)throw new Error('Use either --reset or --stats.');
const directory=resolve(values.data), database=join(directory,'moimin.sqlite');
if(!statSync(database).isFile())throw new Error('The existing moimin.sqlite file is required. Start the backend to initialize its schema first.');
const batch=Number(values.batch);
if(!Number.isInteger(batch)||batch<1||batch>512)throw new Error('--batch must be 1–512.');
const db=new DatabaseSync(database);
try {
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON');
  const required=['entries','appointments','clubs','people','venue_feedback','venue_menus','registered_business_places','sample_catalog'];
  const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name));
  if(required.some(name=>!tables.has(name)))throw new Error('Run the current backend once to create the source schema.');
  const vectorIndex=createPersistentSemanticIndex(db,{onError:error=>{console.error('RAG index operation failed:',error.code||error.name);}});
  if(values.stats) {
    console.log(JSON.stringify(vectorIndex.stats(),null,2));
  } else {
    if(!vectorIndex.available)throw new Error('The pinned embedding model could not load.');
    if(values.reset)db.prepare('DELETE FROM rag_vector_documents').run();
    const source=createRagIndexSourceReader(db);
    let records=0,batches=0;
    for(const documents of source.documents(batch)){
      if(!documents.length)continue;
      vectorIndex.syncDocuments(documents);
      records+=documents.length;batches++;
    }
    vectorIndex.prune();
    // This reports the actual count and reuse/embedding statistics, never raw
    // text, member IDs, venue IDs or the contents of any stored vector.
    console.log(JSON.stringify({records,batches,...vectorIndex.stats()},null,2));
  }
} finally { db.close(); }
