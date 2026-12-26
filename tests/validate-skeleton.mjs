import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const required = ['README.md','backend/Akspira.WhatsApp.Api/Program.cs','backend/Akspira.WhatsApp.Api/Controllers/WebhookController.cs','frontend/package.json','frontend/src/app/app.routes.ts','db/migrations/001_init.sql','docs/architecture.md'];
let ok = true;
for (const f of required) { const exists = fs.existsSync(path.join(root,f)); console.log(exists?'OK':'MISSING', f); ok &&= exists; }
JSON.parse(fs.readFileSync(path.join(root,'frontend/package.json'),'utf8'));
JSON.parse(fs.readFileSync(path.join(root,'backend/Akspira.WhatsApp.Api/appsettings.json'),'utf8'));
console.log('JSON OK'); if(!ok) process.exit(1);
