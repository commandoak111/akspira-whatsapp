export function keywordReply(text=''){
  const t=text.trim().toLowerCase();
  if(['hi','hello','hii','vanakkam','menu','start'].includes(t))
    return {type:'buttons',body:'Vanakkam! Akspira Dental Care (Demo) ku welcome nga. Eppadi help pannanum?',buttons:['Price List','Book Appointment','Location & Timings']};
  if(t.includes('price')||t.includes('cost'))
    return {type:'text',body:'Cleaning Rs.999, Filling Rs.1,500 onwards, Root Canal Rs.4,500 onwards, Braces Consultation FREE. (Sample demo)'};
  if(t.includes('book')||t.includes('appointment'))
    return {type:'text',body:'Super nga! Unga peru type pannunga please.'};
  if(t.includes('location')||t.includes('timing'))
    return {type:'text',body:'12, 2nd Avenue, Anna Nagar, Chennai 600040. 10 AM-8 PM, Sunday holiday. (Sample demo)'};
  return {type:'text',body:"Puriyala nga, 'hi' type pannunga, menu varum."};
}
export function parseWebhook(payload){
  const out=[];
  for(const e of payload?.entry||[]) for(const c of e.changes||[]){
    for(const m of c.value?.messages||[]) out.push({from:m.from,type:m.type,body:m.text?.body||m.button?.text||'',id:m.id});
    for(const s of c.value?.statuses||[]) out.push({status:s.status,id:s.id,recipient:s.recipient_id});
  }
  return out;
}
