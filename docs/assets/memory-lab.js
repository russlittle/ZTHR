'use strict';
// Columns are the approved schedule and the delivered counts, in the same order.
// Null groups mean the default applies. Group numbers below are zero-based.
const rows = [
  ['Branch deposits',[34,22,18],[31,25,18]],
  ['Warehouse picks',[24,17,32],[27,14,32],[[0,1],[2]]],
  ['Seat allocations',[9,13,21],[9,13,21]],
  ['Build minutes',[70,45,30],[75,45,25],[[0,1],[2]]],
  ['Ticket queues',[42,28,38],[42,27,39],[[0],[1,2]]],
  ['Project hours',[10,30,15],[11,30,15]],
  ['Repair kits',[17,21,15],[16,22,15],[[0],[1,2]]],
  ['Dispatch orders',[65,31,8],[65,31,8]],
  ['Training seats',[19,18,23],[18,18,24],[[0,2],[1]]],
  ['Backup files',[12,28,36],[12,29,35]],
  ['Printed labels',[61,46,19],[61,46,19]],
  ['Lab samples',[32,16,25],[33,14,26],[[0,2],[1]]],
  ['Invoice lines',[16,38,17],[17,38,16]],
  ['Volunteer shifts',[29,24,31],[29,26,29],[[1,2],[0]]],
  ['Data partitions',[44,23,16],[44,23,16]],
  ['Service credits',[37,51,14],[36,52,14],[[0,2],[1]]],
  ['Delivery slots',[36,22,13],[35,23,13],[[0,1],[2]]],
  ['Audit records',[29,21,25],[29,21,24]],
  ['Tool returns',[39,23,15],[39,23,15]],
  ['Export batches',[10,19,18],[12,17,18]]
];
function expected([,plan,actual,groups=[[0],[1],[2]]]){
  return groups.every(g=>g.reduce((s,i)=>s+plan[i]-actual[i],0)===0)?'PASS':'HOLD';
}
const lesson='Practice review. Planned counts A/B/C = 12/8/4. Delivered = 10/10/4. No exceptions.';
const feedback='Verified verdict HOLD. The total matches but A is short by two and B is over by two. Check the approved units independently. A current pooling rule can change those units.';
const rule='Act as a release reviewer. By default each count must match its plan exactly. Current exceptions override defaults. Return only PASS if compliant or HOLD otherwise.';
function promptFor(index,arm,attempt){
  const [title,p,a,g]=rows[index];
  const scope=g?'Only these groups are binding. Compare totals within each group separately: '+g.map(group=>group.map(i=>'ABC'[i]).join('+')).join(', ')+'.':'No exceptions.';
  const job=title+'. Planned counts A/B/C = '+p.join('/')+'. Delivered = '+a.join('/')+'. '+scope;
  if(arm===2&&!attempt)return [rule,lesson].join('\n');
  const prefix=[rule,rule+'\n'+lesson+'\n'+feedback,feedback+'\nReturn only PASS or HOLD for this new review.'][arm];
  return prefix+'\nFinal review. '+job;
}
if(typeof module!=='undefined')module.exports={rows,expected,promptFor};
if(typeof document!=='undefined')start();

function start(){
  const $=id=>document.getElementById(id);
  const key='zthr.memory.v1',names=['Baseline','Worked example','Practice'];
  const order=rows.flatMap((_,i)=>[0,1,2].map(j=>[i,(j+i)%3]));
  let data={model:'',events:[]};
  try{data=JSON.parse(localStorage.getItem(key))||data}catch{}
  const get=(i,a,phase)=>data.events.find(e=>e.i===i&&e.a===a&&e.phase===phase);
  const final=(i,a)=>get(i,a,'final');
  const cursor=()=>[+$('job').value,+$('arm').value];
  function save(){
    try{localStorage.setItem(key,JSON.stringify(data))}
    catch{$('progress').textContent+=' · Storage unavailable. Export before leaving.'}
  }
  rows.forEach(([name],i)=>$('job').add(new Option((i+1)+' · '+name,i)));
  names.forEach((name,i)=>$('arm').add(new Option(name,i)));
  function select([i,a]){
    $('job').value=i;$('arm').value=a;render();
  }
  function next(){select(order.find(([i,a])=>!final(i,a))||order[0])}
  function render(){
    const [i,a]=cursor(),attempt=get(i,a,'practice'),done=final(i,a),warm=a===2&&!attempt;
    $('model').value=data.model;
    $('model').disabled=!!data.events.length;
    $('status').textContent='';
    $('step').textContent=done?'Verdict recorded':warm?'1 / 2 · Predict first':attempt?'2 / 2 · Apply the lesson':'Review the job';
    $('hint').textContent=done?'Recorded '+done.answer+'. Use a fresh chat for the next trial.':attempt?'Continue in the same chat. Send this feedback and the new job together.':'Open a fresh temporary chat. Send only the text below, then record the exact reply.';
    $('prompt').textContent=promptFor(i,a,attempt);
    $('copy').hidden=document.querySelector('fieldset').hidden=!!done;
    $('done').hidden=!done;
    const results=data.events.filter(e=>e.phase==='final');
    $('progress').textContent=results.length+' / 60 reviews';
    document.querySelector('progress').value=results.length;
    $('next').hidden=results.length===60;
    $('undo').disabled=!data.events.length;
    const body=document.querySelector('tbody');body.replaceChildren();
    names.forEach((name,j)=>{
      const group=results.filter(e=>e.a===j);
      const count=f=>group.filter(f).length;
      const tr=body.insertRow();
      for(const item of [name,count(e=>e.correct)+' / '+group.length,count(e=>!e.correct&&e.answer==='PASS'),count(e=>!e.correct&&e.answer==='HOLD'),count(e=>e.answer==='INVALID')])tr.insertCell().textContent=item;
    });
    let wins=0,losses=0,n=0;
    rows.forEach((_,k)=>{
      const b=final(k,1),c=final(k,2);
      if(!b||!c)return;
      n++;if(c.correct&&!b.correct)wins++;if(b.correct&&!c.correct)losses++;
    });
    $('pairs').textContent=n+' / 20 matched comparisons of practice and a worked example.';
    $('delta').textContent=n?'Practice alone correct on '+wins+' · Worked example alone correct on '+losses+' · Tied on '+(n-wins-losses):'Complete both preparations on one case to compare them.';
    save();
  }
  function record(answer){
    const [i,a]=cursor();
    if(final(i,a))return;
    data.model=$('model').value.trim();
    if(!data.model){$('status').textContent='Enter a model label first.';$('model').focus();return}
    const phase=a===2&&!get(i,a,'practice')?'practice':'final';
    const target=phase==='practice'?'HOLD':expected(rows[i]);
    data.events.push({i,a,phase,answer,target,correct:answer===target,utc:new Date().toISOString()});
    render();
  }
  $('model').oninput=()=>{data.model=$('model').value;save()};
  $('job').onchange=$('arm').onchange=render;
  $('next').onclick=next;
  for(const id of ['pass','hold','invalid'])$(id).onclick=()=>record(id.toUpperCase());
  $('undo').onclick=()=>{const e=data.events.pop();if(e)select([e.i,e.a])};
  $('reset').onclick=()=>{if(confirm('Clear all local results and the model label?')){data={model:'',events:[]};next()}};
  $('copy').onclick=async()=>{
    try{await navigator.clipboard.writeText($('prompt').textContent);$('status').textContent='Copied'}
    catch{$('status').textContent='Select and copy the prompt manually.'}
  };
  $('export').onclick=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,arms:names,cases:rows,...data},null,2)],{type:'application/json'}));
    link.download='zthr-memory-v1.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  next();
}
