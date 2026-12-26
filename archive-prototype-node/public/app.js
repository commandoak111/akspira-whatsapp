const pages=['Dashboard','Inbox','Contacts','Flows','Templates','Campaigns','Settings'];
const contacts=[['Priya','+91 98XXX XX210','Booked','Cleaning · Tomorrow 11 AM'],['Arun','+91 97XXX XX882','New Lead','Price enquiry'],['Meena','+91 96XXX XX431','Review Asked','Root canal done'],['Kavin','+91 95XXX XX119','Follow-up','Braces consultation']];
const nav=document.querySelector('#nav'),view=document.querySelector('#view'),title=document.querySelector('#title');
pages.forEach(p=>{const b=document.createElement('button');b.textContent=p;b.onclick=()=>show(p);nav.append(b)});
function show(p){title.textContent=p;[...nav.children].forEach(b=>b.classList.toggle('on',b.textContent===p));views[p]()}
const card=(t,v,s='')=>`<div class="card"><div class="muted">${t}</div><b>${v}</b><div class="muted">${s}</div></div>`;
const views={
Dashboard(){view.innerHTML=`<div class="grid">${card('Enquiries today',18,'+6 vs yesterday')}${card('Bookings',7,'2 reminders due')}${card('No-reply saved',11,'Night enquiries answered')}${card('Reviews asked',5,'Google review flow')}</div><br><div class="card"><h3>Setup checklist</h3><p>✅ Demo flow & catalogue<br>⏳ KYC / display name approval<br>⬜ Client WABA connect<br>⬜ Go-live training</p></div><br><div class="card"><h3>Recent leads</h3>${contacts.map(c=>`<p><b>${c[0]}</b> <span class="tag">${c[2]}</span><br><span class="muted">${c[3]}</span></p>`).join('')}</div>`},
Inbox(){view.innerHTML=`<div class="grid"><div class="card"><h3>Conversations</h3>${contacts.map(c=>`<p><b>${c[0]}</b><br><span class="muted">${c[3]}</span></p>`).join('')}</div><div class="card"><h3>Priya</h3><div class="chat" id="chat"><div class="msg">Hi, cleaning price?</div><div class="msg me">Vanakkam Priya! Cleaning Rs.999. Book pannalama?</div></div><input id="reply" placeholder="Type mock reply"><button class="cta" onclick="sendMock()">Send mock</button></div><div class="card"><h3>Customer</h3><p>Tag <span class="tag green">Booked</span></p><p class="muted">Treatment: Cleaning<br>Date: Tomorrow 11 AM<br>Stage: Confirmed</p></div></div>`},
Contacts(){view.innerHTML=`<div class="card"><input placeholder="Search contacts" oninput="document.querySelectorAll('tbody tr').forEach(r=>r.style.display=r.textContent.toLowerCase().includes(this.value.toLowerCase())?'':'none')"><table><thead><tr><th>Name</th><th>Mobile</th><th>Tag</th><th>Note</th></tr></thead><tbody>${contacts.map(c=>`<tr><td><b>${c[0]}</b></td><td>${c[1]}</td><td><span class="tag">${c[2]}</span></td><td>${c[3]}</td></tr>`).join('')}</tbody></table></div>`},
Flows(){view.innerHTML=`<div class="card"><h3>Booking flow simulator</h3><p class="muted">Try: hi → tap Book Appointment → type name, treatment, date one by one.</p><div class="chat" id="sim"></div><input id="simIn" placeholder="Type hi"><button class="cta" onclick="simSend()">Send</button></div>`;simState={step:0,data:{}};simMsg('Customer phone ready. Type hi to start.','')},
Templates(){view.innerHTML=`<div class="grid">${[['appointment_confirmation','Utility','Pending'],['appointment_reminder','Utility','Pending'],['review_request','Utility','Pending']].map(t=>`<div class="card"><span class="tag amber">${t[2]}</span><h3>${t[0]}</h3><p class="muted">${t[1]} · Tamil/English · Meta approval required</p></div>`).join('')}</div>`},
Campaigns(){view.innerHTML=`<div class="card"><h3>Broadcast draft</h3><select><option>Old customers — opted in</option><option>New leads</option></select><textarea>Festival offer: Cleaning Rs.999, indha week mattum. Book panna reply pannunga.</textarea><p class="muted">Estimate 500 marketing messages × ~Rs.0.86 = ~Rs.430 + GST (Meta actuals separate)</p><button class="cta" onclick="alert('Draft saved (mock). No message sent.')">Save draft</button></div>`},
Settings(){view.innerHTML=`<div class="grid">${card('Project','Akspira Demo','Client owns number/data')}${card('WABA','Not connected','KYC pending')}${card('Catalogue','4 services','Dental demo')}${card('Package','Growth','Rs.4,999/month')}</div><br><div class="card"><h3>Security</h3><p class="muted">No credentials in code. Tokens via secure vault/env only. Opt-out STOP honoured.</p></div>`}
};
window.sendMock=async()=>{const i=document.querySelector('#reply');if(!i.value)return;document.querySelector('#chat').innerHTML+=`<div class="msg me">${i.value}</div>`;await fetch('/api/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({to:'demo',text:i.value})});i.value=''};
let simState={step:0,data:{}};
function simMsg(t,cls){document.querySelector('#sim').innerHTML+=`<div class="msg ${cls}">${t}</div>`}
window.simTap=t=>{simMsg(t,'me');simHandle(t)};
window.simSend=()=>{const i=document.querySelector('#simIn');if(!i.value)return;simMsg(i.value,'me');simHandle(i.value);i.value=''};
function simHandle(t){const s=simState;const low=t.toLowerCase();
 if(s.step===0){simMsg('Vanakkam! Akspira Dental Care (Demo) ku welcome nga.<div class="btns"><button onclick="simTap(\'Price List\')">Price List</button><button onclick="simTap(\'Book Appointment\')">Book Appointment</button><button onclick="simTap(\'Location & Timings\')">Location & Timings</button></div>','');return}
 if(low.includes('price'))return simMsg('Cleaning Rs.999 · Filling Rs.1,500 onwards · Root Canal Rs.4,500 onwards · Braces Consultation FREE','');
 if(low.includes('location'))return simMsg('Anna Nagar, Chennai. 10 AM-8 PM, Sunday holiday.','');
 if(low.includes('book')){s.step=1;return simMsg('Super nga! Unga peru type pannunga.','')}
 if(s.step===1){s.data.name=t;s.step=2;return simMsg('Enna treatment venum? Cleaning / Filling / Root Canal / Braces','')}
 if(s.step===2){s.data.treatment=t;s.step=3;return simMsg('Enna date & time? Eg: Tomorrow 11 AM','')}
 if(s.step===3){s.data.when=t;s.step=0;return simMsg(`Super ${s.data.name}! Appointment request kedachiruchu. ${s.data.treatment}, ${s.data.when}. Team confirm pannuvanga. Tag: Booked ✅`,'')}
}
show('Dashboard');
