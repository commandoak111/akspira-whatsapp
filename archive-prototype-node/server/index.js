import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {keywordReply,parseWebhook} from './webhook.js';
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','public');
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript'};
const json=(res,o,s=200)=>{res.writeHead(s,{'content-type':'application/json'});res.end(JSON.stringify(o))};
http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x');
  if(u.pathname==='/webhook'&&req.method==='GET'){
    if(u.searchParams.get('hub.mode')==='subscribe'&&u.searchParams.get('hub.verify_token')===(process.env.WEBHOOK_VERIFY_TOKEN))
      return res.end(u.searchParams.get('hub.challenge')||'ok');
    res.writeHead(403);return res.end('forbidden');
  }
  let body='';for await(const c of req)body+=c;
  if(u.pathname==='/webhook'&&req.method==='POST'){
    let p={};try{p=JSON.parse(body)}catch{}
    const events=parseWebhook(p);console.log('webhook',events);
    return json(res,{ok:true,events,replies:events.filter(e=>e.body).map(e=>keywordReply(e.body))});
  }
  if(u.pathname==='/api/send'&&req.method==='POST'){
    let p={};try{p=JSON.parse(body)}catch{}
    return json(res,{ok:true,mock:true,message_id:'mock_'+Date.now(),to:p.to||null,reply:keywordReply(p.text||'')});
  }
  const file=path.join(root,u.pathname==='/'?'index.html':u.pathname);
  if(!file.startsWith(root)||!fs.existsSync(file)){res.writeHead(404);return res.end('not found')}
  res.writeHead(200,{'content-type':types[path.extname(file)]||'text/plain'});res.end(fs.readFileSync(file));
}).listen(process.env.PORT||4173,()=>console.log('Akspira WhatsApp MVP http://localhost:'+(process.env.PORT||4173)));
