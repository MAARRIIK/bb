// HTML fragments below use only fixed demo fixtures and locally defined SVG paths; search input only filters rows.
const services = [
 {name:"gateway-api",label:"API Gateway",version:"v2.18.0",status:"deploy",text:"Обновляется",pods:"6 / 8",latency:"42 ms",time:"сейчас",kind:"api"},
 {name:"checkout-web",label:"Checkout",version:"v2.17.3",status:"ok",text:"Работает",pods:"4 / 4",latency:"68 ms",time:"12 мин назад",kind:"web"},
 {name:"billing-worker",label:"Billing worker",version:"v1.9.2",status:"warn",text:"Предупреждение",pods:"2 / 3",latency:"124 ms",time:"38 мин назад",kind:"job"},
 {name:"auth-service",label:"Authentication",version:"v3.4.1",status:"ok",text:"Работает",pods:"3 / 3",latency:"18 ms",time:"1 ч назад",kind:"api"},
 {name:"notifications",label:"Notifications",version:"v1.12.0",status:"ok",text:"Работает",pods:"2 / 2",latency:"31 ms",time:"2 ч назад",kind:"job"},
 {name:"media-storage",label:"Media storage",version:"v2.3.8",status:"ok",text:"Работает",pods:"3 / 3",latency:"26 ms",time:"3 ч назад",kind:"db"}
];
const glyphs={box:'<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',rocket:'<path d="M12 16 8 12c3-7 7-9 13-9 0 6-2 10-9 13Z"/><path d="m8 12-4 1-1-5 7-2m2 10-1 4 5 1 2-7M6 17l-3 4m5-2-2 2"/><circle cx="16" cy="8" r="1.5"/>',activity:'<path d="M2 12h5l3-8 4 16 3-8h5"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',chevron:'<path d="m9 5 7 7-7 7"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',check:'<path d="m5 12 4 4L19 6"/>',branch:'<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 7v10m0-4h5a7 7 0 0 0 7-5"/>',settings:'<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',bell:'<path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5l-2 3Zm5 3h4"/>',terminal:'<path d="m4 5 6 6-6 6m8 1h8"/>',external:'<path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',plus:'<path d="M12 4v16M4 12h16"/>'};
const icon=(name)=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(glyphs[name]||glyphs.box)+'</svg>';
document.querySelectorAll('[data-icon]').forEach(el=>{el.innerHTML=icon(el.dataset.icon)});
if(document.body.classList.contains('twenty')){
 const release=document.querySelector('#release-section');
 release.classList.add('featured-release');
 document.querySelector('#main').insertBefore(release,document.querySelector('.metrics'));
}
function render(){
 const q=document.querySelector('#search').value.toLowerCase();
 const filter=document.querySelector('#filter').value;
 const rows=services.filter(s=>(s.name+' '+s.label).toLowerCase().includes(q)&&(filter==='all'||s.status===filter));
 const tbody=document.querySelector('#services');
 tbody.replaceChildren();
 for(const s of rows){
  const tr=document.createElement('tr');
  tr.className=s.status==='deploy'?'selected':'';
  tr.innerHTML='<td><span class="service-icon">'+icon(s.kind==='job'?'terminal':'box')+'</span><span class="service-name">'+s.name+'<small>'+s.label+'</small></span></td><td class="mono version">'+s.version+'</td><td><span class="status '+s.status+'"><i></i>'+s.text+'</span></td><td class="mono pods">'+s.pods+'</td><td class="mono latency">'+s.latency+'</td><td class="last-change">'+s.time+'</td><td><button class="row-action" aria-label="Подробнее о '+s.name+'" data-service="'+s.name+'">'+icon('chevron')+'</button></td>';
  tbody.append(tr);
 }
 if(!rows.length){const tr=document.createElement('tr');const td=document.createElement('td');td.colSpan=7;td.className='empty';td.textContent='Сервисы не найдены';tr.append(td);tbody.append(tr)}
 document.querySelector('#result-count').textContent=rows.length+' сервисов';
}
document.querySelector('#search').addEventListener('input',render);
document.querySelector('#filter').addEventListener('change',render);
const modal=document.querySelector('#modal');
let restoreFocus=null;
function openModal(title,body){restoreFocus=document.activeElement;document.querySelector('#modal-title').textContent=title;document.querySelector('#modal-body').textContent=body;modal.hidden=false;document.querySelector('#close-modal').focus()}
function closeModal(){modal.hidden=true;restoreFocus?.focus()}
document.querySelectorAll('[data-release]').forEach(b=>b.addEventListener('click',()=>openModal('Новый релиз','Демонстрационный макет. checkout-web · v2.18.1 → production. В реальной системе здесь будет проверка изменений и подтверждение запуска. Никакие сервисы не изменены.')));
document.querySelectorAll('[data-logs]').forEach(b=>b.addEventListener('click',()=>openModal('Журнал gateway-api','14:32:01  Build #1842 completed\n14:32:18  187 tests passed\n14:33:04  Canary healthy\n14:34:12  Traffic rollout: 68%\n\nДемонстрационные данные.')));
document.querySelector('#services').addEventListener('click',e=>{const b=e.target.closest('[data-service]');if(!b)return;const s=services.find(x=>x.name===b.dataset.service);openModal(s.name,s.version+' · '+s.text+'\nРеплики: '+s.pods+'\nЗадержка: '+s.latency+'\n\nДемонстрационные данные.')});
document.querySelector('#close-modal').addEventListener('click',closeModal);
modal.addEventListener('click',e=>{if(e.target===modal)closeModal()});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();if(e.key==='/'&&modal.hidden&&!['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)){e.preventDefault();document.querySelector('#search').focus()}if(e.key==='Tab'&&!modal.hidden){e.preventDefault();document.querySelector('#close-modal').focus()}});
document.querySelector('#mobile-menu').addEventListener('click',()=>{const open=document.body.classList.toggle('nav-open');document.querySelector('#mobile-menu').setAttribute('aria-expanded',String(open))});
render();
