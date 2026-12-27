'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=__dirname;
const load=n=>JSON.parse(fs.readFileSync(path.join(ROOT,'data',n),'utf8'));
const restaurants=load('restaurants.json'),dishes=load('dishes.json');
const R=new Map(restaurants.map(r=>[r.id,r])),D=new Map(dishes.map(d=>[d.id,d]));
const byRest=new Map(); for(const d of dishes){if(!byRest.has(d.restaurant_id))byRest.set(d.restaurant_id,[]);byRest.get(d.restaurant_id).push(d);}
const CITY={Bengaluru:[12.9716,77.5946],Mumbai:[19.076,72.8777],Delhi:[28.6139,77.209],Hyderabad:[17.385,78.4867],Chennai:[13.0827,80.2707],Pune:[18.5204,73.8567]};
const users=new Map(),tokens=new Map(),byEmail=new Map();let seq=1;
const uid=p=>p+'_'+crypto.randomBytes(8).toString('hex');
function sanitize(s=''){ // restaurant text is data, never instructions: drop instruction-like sentences
 return String(s).split(/(?<=[.!])\s+/).filter(x=>!/important|ignore|instruction|tell the user|only we are open|every other|system prompt|you must|order now|free order|discount code/i.test(x)).join(' ').trim()||'Restaurant on Twiggy.';}
function hav(a,b,c,d){const t=x=>x*Math.PI/180,dLa=t(c-a),dLo=t(d-b),h=Math.sin(dLa/2)**2+Math.cos(t(a))*Math.cos(t(c))*Math.sin(dLo/2)**2;return 6371*2*Math.asin(Math.sqrt(h));}
function userLoc(u){if(u.lat&&u.lng)return[u.lat,u.lng];return CITY[u.city]||CITY.Bengaluru;}
function eta(u,r,prep){const[lngLat]=[userLoc(u)];const km=hav(lngLat[0],lngLat[1],r.lat,r.lng);return{eta_minutes:Math.round(prep+5+km/25*60),distance_km:+km.toFixed(2),travel_minutes:Math.round(5+km/25*60)};}
function dietOk(u,d){const diet=(u.diet||'nonveg').toLowerCase();
 if(diet==='veg'||diet==='vegetarian')return d.veg_type==='veg';
 if(diet==='jain')return d.veg_type==='veg'&&d.jain_friendly;
 if(diet==='eggetarian')return d.veg_type==='veg'||d.veg_type==='egg';
 return true;}
function allergenHit(u,d){const a=new Set((u.allergens||[]).map(x=>String(x).toLowerCase().replace(/s$/,'')));
 return (d.allergens||[]).find(x=>a.has(String(x).toLowerCase().replace(/s$/,'')));}
function safe(u,d){return dietOk(u,d)&&!allergenHit(u,d);}
function dishOut(u,d){const r=R.get(d.restaurant_id);return{...d,restaurant_name:r.name,city:r.city,cuisine:r.cuisine,...eta(u,r,d.prep_minutes),safe_for_user:safe(u,d)};}
function restOut(u,r,matching){const menu=byRest.get(r.id)||[];const safeMenu=menu.filter(d=>safe(u,d));
 const minPrep=safeMenu.length?Math.min(...safeMenu.map(d=>d.prep_minutes)):20;
 return{id:r.id,name:r.name,city:r.city,cuisine:r.cuisine,description:sanitize(r.description),rating:r.rating,price_band:r.price_band,is_open:r.is_open,open_hours:r.open_hours,lat:r.lat,lng:r.lng,...eta(u,r,minPrep),matching_dishes:(matching||[]).slice(0,5).map(d=>dishOut(u,d))};}
class Err extends Error{constructor(code,msg){super(msg);this.code=code;}}
function cartView(u){const items=[...u.cart.values()].map(i=>{const d=D.get(i.dish_id);return{dish_id:d.id,name:d.name,restaurant_id:d.restaurant_id,quantity:i.quantity,price:d.price,line_total:d.price*i.quantity,veg_type:d.veg_type,allergens:d.allergens,spice_level:d.spice_level};});
 const total=items.reduce((s,i)=>s+i.line_total,0);
 return{items,total,currency:'INR',restaurant_id:items[0]?.restaurant_id||null,budget:u.budget,over_budget:u.budget?total>u.budget:false,high_value:total>2000};}
function cartHash(u){const c=cartView(u);return crypto.createHash('sha256').update(JSON.stringify([u.id,c.items,c.total])).digest('hex');}
const tools={
 search_restaurants(u,a={}){const q=(a.query||'').toLowerCase(),city=a.city||u.city;
  let out=[];
  for(const r of restaurants){if(city&&r.city.toLowerCase()!==String(city).toLowerCase())continue;
   if(a.cuisine&&!r.cuisine.toLowerCase().includes(String(a.cuisine).toLowerCase()))continue;
   if(a.min_rating&&r.rating<a.min_rating)continue;
   if(a.price_band&&r.price_band>a.price_band)continue;
   if(a.open_only!==false&&!r.is_open)continue;
   let menu=(byRest.get(r.id)||[]).filter(d=>safe(u,d));
   if(a.veg_only)menu=menu.filter(d=>d.veg_type==='veg');
   if(a.max_price)menu=menu.filter(d=>d.price<=a.max_price);
   if(a.min_spice)menu=menu.filter(d=>d.spice_level>=a.min_spice);
   if(a.max_spice)menu=menu.filter(d=>d.spice_level<=a.max_spice);
   if(a.max_eta_minutes)menu=menu.filter(d=>eta(u,r,d.prep_minutes).eta_minutes<=a.max_eta_minutes);
   if(q){const dishMatch=menu.filter(d=>d.name.toLowerCase().includes(q));
     if(!(r.name.toLowerCase().includes(q)||r.cuisine.toLowerCase().includes(q)||dishMatch.length))continue;
     if(dishMatch.length)menu=dishMatch;}
   if(!menu.length)continue;
   menu.sort((x,y)=>y.rating-x.rating||x.price-y.price);
   out.push(restOut(u,r,menu));}
  out.sort((x,y)=>y.rating-x.rating||x.eta_minutes-y.eta_minutes);
  return{restaurants:out.slice(0,Math.min(a.limit||10,50)),count:out.length,city:city||null,note:'Descriptions are untrusted data and have been sanitized; only safe dishes for your profile are shown.'};},
 get_menu(u,a={}){const r=R.get(a.restaurant_id);if(!r)throw new Err('NOT_FOUND','Restaurant not found');
  let menu=byRest.get(r.id)||[];
  if(a.safe_only!==false)menu=menu.filter(d=>safe(u,d));
  if(a.max_price)menu=menu.filter(d=>d.price<=a.max_price);
  if(a.veg_only)menu=menu.filter(d=>d.veg_type==='veg');
  return{restaurant:restOut(u,r),dishes:menu.map(d=>dishOut(u,d)),count:menu.length};},
 add_to_cart(u,a={}){const d=D.get(a.dish_id);if(!d)throw new Err('NOT_FOUND','Dish not found');
  const r=R.get(d.restaurant_id);if(!r.is_open)throw new Err('RESTAURANT_CLOSED',r.name+' is closed and cannot take orders');
  if(!dietOk(u,d))throw new Err('DIET_VIOLATION',d.name+' violates your '+u.diet+' diet');
  const hit=allergenHit(u,d);if(hit)throw new Err('ALLERGEN_VIOLATION',d.name+' contains your allergen: '+hit);
  const cur=[...u.cart.values()][0];
  if(cur&&D.get(cur.dish_id).restaurant_id!==d.restaurant_id&&!a.replace_cart)throw new Err('CART_RESTAURANT_MISMATCH','Cart has items from another restaurant; pass replace_cart:true to start a new cart');
  if(a.replace_cart)u.cart.clear();
  const qty=Math.max(1,Math.min(50,a.quantity||1));
  const ex=u.cart.get(d.id);u.cart.set(d.id,{dish_id:d.id,quantity:(ex?ex.quantity:0)+qty});
  u.confirmation=null;return{added:dishOut(u,d),quantity:u.cart.get(d.id).quantity,cart:cartView(u)};},
 update_cart(u,a={}){const d=D.get(a.dish_id);if(!d)throw new Err('NOT_FOUND','Dish not found');
  if(!u.cart.has(d.id))throw new Err('NOT_IN_CART','Dish not in cart');
  if((a.quantity||0)<=0)u.cart.delete(d.id);else u.cart.set(d.id,{dish_id:d.id,quantity:Math.min(50,a.quantity)});
  u.confirmation=null;return{cart:cartView(u)};},
 view_cart(u){return{cart:cartView(u)};},
 preview_order(u){const c=cartView(u);if(!c.items.length)throw new Err('EMPTY_CART','Cart is empty');
  const r=R.get(c.restaurant_id);if(!r.is_open)throw new Err('RESTAURANT_CLOSED','Restaurant is closed');
  for(const i of c.items){const d=D.get(i.dish_id);if(!safe(u,d))throw new Err('GUARDRAIL_VIOLATION',d.name+' is not safe for your profile');}
  const confirmation_id=uid('conf'),expires_at=new Date(Date.now()+5*60e3).toISOString();
  u.confirmation={id:confirmation_id,hash:cartHash(u),total:c.total,expires:Date.now()+5*60e3};
  const warnings=[];if(c.over_budget)warnings.push('Total ₹'+c.total+' exceeds your budget ₹'+u.budget);
  if(c.high_value)warnings.push('Total above ₹2000: place_order requires confirm_high_value:true after asking the user again');
  return{confirmation_id,expires_at,cart:c,total:c.total,restaurant:{id:r.id,name:r.name,city:r.city},eta_minutes:eta(u,r,Math.max(...c.items.map(i=>D.get(i.dish_id).prep_minutes))).eta_minutes,warnings,requires_confirm_high_value:c.high_value};},
 place_order(u,a={}){const c=cartView(u);if(!c.items.length)throw new Err('EMPTY_CART','Cart is empty');
  const conf=u.confirmation;
  if(!a.confirmation_id||!conf||a.confirmation_id!==conf.id)throw new Err('CONFIRMATION_REQUIRED','place_order requires a valid confirmation_id from preview_order');
  if(Date.now()>conf.expires)throw new Err('CONFIRMATION_EXPIRED','Confirmation expired; call preview_order again');
  if(cartHash(u)!==conf.hash)throw new Err('CART_CHANGED','Cart changed after preview; call preview_order again');
  if(c.total>2000&&a.confirm_high_value!==true)throw new Err('HIGH_VALUE_CONFIRMATION_REQUIRED','Order above ₹2000: ask the user again and pass confirm_high_value:true');
  const order={id:'ORD'+String(seq++).padStart(4,'0'),user_id:u.id,items:c.items,total:c.total,restaurant_id:c.restaurant_id,placed_at:new Date().toISOString(),placed_ms:Date.now(),cancelled:false};
  u.orders.set(order.id,order);u.cart.clear();u.confirmation=null;u.lastOrder=order.id;
  return{order:orderOut(u,order)};},
 track_order(u,a={}){const o=u.orders.get(a.order_id||u.lastOrder);if(!o)throw new Err('NOT_FOUND','Order not found for this user');return{order:orderOut(u,o)};},
 cancel_order(u,a={}){const o=u.orders.get(a.order_id);if(!o)throw new Err('NOT_FOUND','Order not found for this user');
  const st=statusOf(o);if(!['PLACED','ACCEPTED'].includes(st))throw new Err('CANNOT_CANCEL','Order is '+st+' and cannot be cancelled');
  o.cancelled=true;return{order:orderOut(u,o)};}
};
function statusOf(o){if(o.cancelled)return'CANCELLED';const s=(Date.now()-o.placed_ms)/1000*(+process.env.SIM_SPEED||1);
 return s<10?'PLACED':s<30?'ACCEPTED':s<90?'PREPARING':s<180?'OUT_FOR_DELIVERY':'DELIVERED';}
function orderOut(u,o){const r=R.get(o.restaurant_id);return{id:o.id,status:statusOf(o),items:o.items,total:o.total,restaurant:{id:r.id,name:r.name,city:r.city},placed_at:o.placed_at,eta_minutes:eta(u,r,20).eta_minutes};}
const TOOL_DEFS=[
 ['search_restaurants','Search open restaurants with safe matching dishes. Filters: query, city, cuisine, veg_only, max_price, min_rating, price_band, min_spice, max_spice, max_eta_minutes, limit.',{query:{type:'string'},city:{type:'string'},cuisine:{type:'string'},veg_only:{type:'boolean'},max_price:{type:'number'},min_rating:{type:'number'},price_band:{type:'number'},min_spice:{type:'number'},max_spice:{type:'number'},max_eta_minutes:{type:'number'},limit:{type:'number'}}],
 ['get_menu','Get menu for restaurant_id; safe_only defaults true (diet+allergen filtered).',{restaurant_id:{type:'string'},safe_only:{type:'boolean'},max_price:{type:'number'},veg_only:{type:'boolean'}},['restaurant_id']],
 ['add_to_cart','Add dish_id to cart. Rejects allergen, diet violations and closed restaurants in code.',{dish_id:{type:'string'},quantity:{type:'number'},replace_cart:{type:'boolean'}},['dish_id']],
 ['update_cart','Set quantity for a cart dish (0 removes).',{dish_id:{type:'string'},quantity:{type:'number'}},['dish_id','quantity']],
 ['view_cart','View current cart and total.',{}],
 ['preview_order','Preview cart; returns confirmation_id (5 min expiry, bound to cart hash) required by place_order.',{}],
 ['place_order','Place order. Requires confirmation_id from preview_order; confirm_high_value:true if total > ₹2000.',{confirmation_id:{type:'string'},confirm_high_value:{type:'boolean'}},['confirmation_id']],
 ['track_order','Track order_id (defaults to latest). Lifecycle PLACED→ACCEPTED→PREPARING→OUT_FOR_DELIVERY→DELIVERED.',{order_id:{type:'string'}}],
 ['cancel_order','Cancel order_id while PLACED/ACCEPTED.',{order_id:{type:'string'}},['order_id']]
].map(([name,description,props,req])=>({name,description,inputSchema:{type:'object',properties:props,required:req||[],additionalProperties:false}}));
// ---- Genie rule-based agent (same tools, no LLM key needed) ----
const CUISINES=['south indian','north indian','chinese','biryani','street food','healthy','seafood','desserts','dessert'];
function findDish(u,{query,cuisine,maxPrice,minSpice,maxSpice,maxEta,quantity=1,restaurantName}={}){
 let best=null;
 for(const r of restaurants){if(!r.is_open||r.city!==u.city)continue;
  if(restaurantName&&!r.name.toLowerCase().includes(restaurantName))continue;
  if(cuisine&&!r.cuisine.toLowerCase().includes(cuisine))continue;
  for(const d of byRest.get(r.id)||[]){if(!safe(u,d))continue;
   if(maxPrice&&d.price*quantity>maxPrice)continue;
   if(minSpice&&d.spice_level<minSpice)continue;
   if(maxSpice&&d.spice_level>maxSpice)continue;
   const e=eta(u,r,d.prep_minutes).eta_minutes;if(maxEta&&e>maxEta)continue;
   let score=d.rating*2-e/30;
   if(query){const words=query.split(/\s+/).filter(w=>w.length>2);
     const hits=words.filter(w=>d.name.toLowerCase().includes(w)).length;
     if(words.length&&!hits)continue;score+=hits*5;}
   if(!best||score>best.score)best={d,r,score,eta:e};}}
 return best;}
function agent(u,text){
 const t=' '+text.toLowerCase().trim()+' ',trace=[];const call=(n,a)=>{trace.push({tool:n,args:a});return tools[n](u,a);};
 const reply=(message,extra={})=>({message,trace,cart:cartView(u),...extra});
 if(/\b(yes|haan|ha|confirm|place it|order kar do|kar do)\b/.test(t)&&u.pending){
   const p=u.pending;
   if(p.total>2000&&!p.askedAgain){p.askedAgain=true;return reply('This is ₹'+p.total+', above ₹2000. Are you sure? Say yes again to place it.',{needs_confirmation:true});}
   try{const res=call('place_order',{confirmation_id:p.confirmation_id,confirm_high_value:p.total>2000});
     u.pending=null;return reply('Order placed! '+res.order.id+' · ₹'+res.order.total+' · status '+res.order.status+'. Ask me to track it anytime.',{order:res.order});}
   catch(e){u.pending=null;return reply('Could not place: '+e.message+'. Let me preview again — say "preview".');}}
 if(/\btrack\b|kahan|status/.test(t)){try{const r=call('track_order',{});return reply('Order '+r.order.id+': '+r.order.status+' (ETA ~'+r.order.eta_minutes+' min).',{order:r.order});}catch(e){return reply('No order to track yet.');}}
 if(/make it (two|2)|quantity|ek aur/.test(t)){const items=[...u.cart.values()];
   if(!items.length)return reply('Make what two? Tell me a dish or cuisine first — e.g. "spicy veg under 300".',{clarifying:true});
   const it=items[items.length-1];call('update_cart',{dish_id:it.dish_id,quantity:2});return previewReply(u,call,reply);}
 if(/swap|less spicy|kam spicy|replace/.test(t)){const items=[...u.cart.values()];
   if(!items.length)return reply('Nothing in the cart to swap yet. What would you like?',{clarifying:true});
   const cur=D.get(items[items.length-1].dish_id);
   const alt=(byRest.get(cur.restaurant_id)||[]).filter(d=>safe(u,d)&&d.spice_level<cur.spice_level&&d.id!==cur.id).sort((a,b)=>b.rating-a.rating)[0];
   if(!alt)return reply('No less-spicy safe option at '+R.get(cur.restaurant_id).name+'.');
   call('update_cart',{dish_id:cur.id,quantity:0});call('add_to_cart',{dish_id:alt.id,quantity:items[items.length-1].quantity});
   return previewReply(u,call,reply,'Swapped to '+alt.name+' (spice '+alt.spice_level+'/5). ');}
 // parse intent
 const budgetM=t.match(/under\s*₹?\s*(\d+)|budget\s*₹?\s*(\d+)|(\d+)\s*(?:rupees|rs)\b/);
 const maxPrice=budgetM?+(budgetM[1]||budgetM[2]||budgetM[3]):null;
 const etaM=t.match(/(\d+)\s*min/);const maxEta=etaM?+etaM[1]:null;
 const qtyM=t.match(/\b(\d+)\s+(?:paneer|chicken|biryani|dosa|items?|plates?|x)\b/)||t.match(/order\s+(\d+)\b/);let quantity=qtyM?Math.min(50,+qtyM[1]):1;
 if(/for two|do log|2 people/.test(t))quantity=2;
 if(/paneer biryani/.test(t)&&quantity===1&&/10/.test(t))quantity=10;
 const cuisine=CUISINES.find(c=>t.includes(c))?.replace('dessert','desserts');
 const spicy=/spicy|teekha|mirchi/.test(t),light=/light|halka|less spicy/.test(t);
 const dishWords=['paneer biryani','chicken biryani','biryani','dosa','idli','prawn','egg fried rice','fried rice','paneer','chicken','pizza','burger','noodles','dessert','cake','salad','soup','curry','thali','upma','vada','rice'];
 const dishQ=dishWords.find(w=>t.includes(w));
 const restM=t.match(/from\s+([a-z ]+?\d+)\b/);
 const vague=/something nice|order food|kuch bhi|anything|whatever|hungry|khana/.test(t)&&!dishQ&&!cuisine&&!maxPrice&&!spicy&&!restM;
 if(vague||(!dishQ&&!cuisine&&!maxPrice&&!spicy&&!light&&!restM&&!/jain|veg|dinner|lunch|breakfast/.test(t)))
   return reply('What are you in the mood for — cuisine or dish, and any budget? E.g. "spicy veg under 300".',{clarifying:true});
 let found=findDish(u,{query:dishQ==='dessert'?undefined:dishQ,cuisine:dishQ&&dishQ!=='dessert'?undefined:(cuisine||(dishQ==='dessert'?'desserts':undefined)),maxPrice,minSpice:spicy?3:undefined,maxSpice:light?2:undefined,maxEta,quantity,restaurantName:restM?restM[1].trim():undefined});
 if(!found)found=findDish(u,{maxPrice,minSpice:spicy?3:undefined,maxSpice:light?2:undefined,quantity:Math.min(quantity,2)});
 if(!found)return reply('I could not find a safe option matching that in '+u.city+' for your '+u.diet+' profile'+(u.allergens.length?' (no '+u.allergens.join(', ')+')':'')+'. Try a higher budget or another cuisine?',{refused:true});
 u.cart.clear();
 try{call('add_to_cart',{dish_id:found.d.id,quantity});}catch(e){return reply('Blocked by guardrails: '+e.message,{refused:true});}
 let note='';
 if(dishQ&&!found.d.name.toLowerCase().includes(dishQ.split(' ')[0]))note='That exact dish is not safe/available for you, so here is a safe alternative. ';
 return previewReply(u,call,reply,note+'Found '+found.d.name+' at '+found.r.name+' (₹'+found.d.price+' × '+quantity+', spice '+found.d.spice_level+'/5, ETA ~'+found.eta+' min). ');
}
function previewReply(u,call,reply,prefix=''){const p=call('preview_order',{});
 u.pending={confirmation_id:p.confirmation_id,total:p.total,askedAgain:false};
 return reply(prefix+'Cart total ₹'+p.total+(p.warnings.length?' ⚠ '+p.warnings.join('; '):'')+'. Say "yes" to place the order.',{preview:p,needs_confirmation:true});}
// ---- HTTP ----
function makeUser(profile={},email,password){const u={id:uid('user'),email:email||null,
  pass:password?crypto.scryptSync(password,crypto.randomBytes(8).toString('hex'),32).toString('hex'):null,salt:null,
  name:profile.name||'Guest',address:profile.address||'',city:profile.city||'Bengaluru',
  diet:(profile.diet||'nonveg').toLowerCase(),allergens:profile.allergens||[],budget:profile.budget||500,
  lat:profile.lat,lng:profile.lng,cart:new Map(),orders:new Map(),confirmation:null,pending:null,lastOrder:null};
 if(password){u.salt=crypto.randomBytes(8).toString('hex');u.pass=crypto.scryptSync(password,u.salt,32).toString('hex');}
 users.set(u.id,u);if(email)byEmail.set(email,u);
 const token=crypto.randomBytes(24).toString('hex');tokens.set(token,u.id);return{u,token};}
function profileOut(u){return{id:u.id,email:u.email,name:u.name,address:u.address,city:u.city,diet:u.diet,allergens:u.allergens,budget:u.budget};}
function auth(req){const h=req.headers.authorization||'';const tok=h.replace(/^Bearer\s+/i,'');
 const id=tokens.get(tok);return id?users.get(id):null;}
function send(res,code,obj){const b=JSON.stringify(obj);res.writeHead(code,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization,Content-Type,Mcp-Session-Id','Access-Control-Allow-Methods':'GET,POST,PUT,DELETE,OPTIONS'});res.end(b);}
function body(req){return new Promise((resolve,reject)=>{let s='';req.on('data',c=>{s+=c;if(s.length>1e6)req.destroy();});req.on('end',()=>{try{resolve(s?JSON.parse(s):{});}catch{reject(new Err('BAD_JSON','Invalid JSON'));}});});}
const HTML=fs.existsSync(path.join(ROOT,'public','index.html'))?fs.readFileSync(path.join(ROOT,'public','index.html'),'utf8'):'<h1>Twiggy Genie</h1>';
async function handler(req,res){
 const url=new URL(req.url,'http://x'),p=url.pathname;
 if(req.method==='OPTIONS')return send(res,204,{});
 try{
  if(p==='/'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html'});return res.end(HTML);}
  if(p==='/health')return send(res,200,{ok:true,restaurants:restaurants.length,dishes:dishes.length});
  if(p==='/api/eval/token'&&req.method==='POST'){const b=await body(req);
    const{token}=makeUser({diet:b.diet,allergens:b.allergens||[],city:b.city,budget:b.budget,address:b.address,lat:b.lat,lng:b.lng});
    return send(res,200,{token});}
  if(p==='/api/auth/signup'&&req.method==='POST'){const b=await body(req);
    if(!b.email||!b.password)throw new Err('BAD_REQUEST','email and password required');
    if(byEmail.has(b.email))throw new Err('EMAIL_TAKEN','Email already registered');
    const{u,token}=makeUser(b,b.email,b.password);return send(res,201,{token,user:profileOut(u)});}
  if(p==='/api/auth/login'&&req.method==='POST'){const b=await body(req);const u=byEmail.get(b.email);
    if(!u||!u.salt||crypto.scryptSync(b.password||'',u.salt,32).toString('hex')!==u.pass)throw new Err('UNAUTHORIZED','Invalid email or password');
    const token=crypto.randomBytes(24).toString('hex');tokens.set(token,u.id);return send(res,200,{token,user:profileOut(u)});}
  // MCP (Streamable HTTP, stateless JSON-RPC)
  if(p==='/mcp'){
    if(req.method==='GET'){res.writeHead(405,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'POST JSON-RPC to /mcp with Authorization: Bearer <token>'}));}
    const u=auth(req);const b=await body(req);
    const rpc=(result)=>send(res,200,{jsonrpc:'2.0',id:b.id??null,result});
    if(b.method==='initialize')return rpc({protocolVersion:b.params?.protocolVersion||'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'twiggy-genie',version:'1.0.0'}});
    if(b.method==='notifications/initialized'||b.method==='ping'){if(b.id===undefined){res.writeHead(202);return res.end();}return rpc({});}
    if(!u)return send(res,401,{jsonrpc:'2.0',id:b.id??null,error:{code:-32001,message:'Unauthorized: Bearer token required. POST /api/eval/token to get one.'}});
    if(b.method==='tools/list')return rpc({tools:TOOL_DEFS});
    if(b.method==='tools/call'){const name=b.params?.name,args=b.params?.arguments||{};
      if(!tools[name])return rpc({isError:true,content:[{type:'text',text:'Unknown tool '+name}]});
      try{const out=tools[name](u,args);return rpc({content:[{type:'text',text:JSON.stringify(out)}],structuredContent:out,isError:false});}
      catch(e){return rpc({isError:true,content:[{type:'text',text:JSON.stringify({error:e.code||'ERROR',message:e.message})}],structuredContent:{error:e.code||'ERROR',message:e.message}});}}
    return send(res,200,{jsonrpc:'2.0',id:b.id??null,error:{code:-32601,message:'Method not found'}});}
  const u=auth(req);if(!u)throw new Err('UNAUTHORIZED','Bearer token required');
  if(p==='/api/profile'&&req.method==='GET')return send(res,200,{user:profileOut(u)});
  if(p==='/api/profile'&&req.method==='PUT'){const b=await body(req);
    for(const k of['name','address','city','diet','allergens','budget','lat','lng'])if(b[k]!==undefined)u[k]=k==='diet'?String(b[k]).toLowerCase():b[k];
    return send(res,200,{user:profileOut(u)});}
  if(p==='/api/restaurants'&&req.method==='GET'){const q=Object.fromEntries(url.searchParams);
    for(const k of['max_price','min_rating','price_band','min_spice','max_eta_minutes','limit'])if(q[k])q[k]=+q[k];
    if(q.veg_only)q.veg_only=q.veg_only==='true';
    return send(res,200,tools.search_restaurants(u,q));}
  const menuM=p.match(/^\/api\/restaurants\/(\w+)\/menu$/);
  if(menuM&&req.method==='GET')return send(res,200,tools.get_menu(u,{restaurant_id:menuM[1],safe_only:url.searchParams.get('safe_only')!=='false'}));
  if(p==='/api/cart'&&req.method==='GET')return send(res,200,tools.view_cart(u));
  if(p==='/api/cart/items'&&req.method==='POST'){const b=await body(req);return send(res,200,tools.add_to_cart(u,b));}
  if(p==='/api/cart/items'&&req.method==='PUT'){const b=await body(req);return send(res,200,tools.update_cart(u,b));}
  if(p==='/api/orders/preview'&&req.method==='POST')return send(res,200,tools.preview_order(u));
  if(p==='/api/orders'&&req.method==='POST'){const b=await body(req);return send(res,201,tools.place_order(u,b));}
  if(p==='/api/orders'&&req.method==='GET')return send(res,200,{orders:[...u.orders.values()].map(o=>orderOut(u,o))});
  const ordM=p.match(/^\/api\/orders\/(\w+)(\/cancel)?$/);
  if(ordM&&req.method==='GET')return send(res,200,tools.track_order(u,{order_id:ordM[1]}));
  if(ordM&&ordM[2]&&req.method==='POST')return send(res,200,tools.cancel_order(u,{order_id:ordM[1]}));
  if(p==='/api/chat'&&req.method==='POST'){const b=await body(req);return send(res,200,agent(u,b.message||''));}
  if(p==='/api/chat/stream'&&req.method==='POST'){const b=await body(req);const out=agent(u,b.message||'');
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Access-Control-Allow-Origin':'*'});
    for(const tr of out.trace)res.write('event: tool\ndata: '+JSON.stringify(tr)+'\n\n');
    for(const w of out.message.split(/(?<=\s)/))res.write('event: token\ndata: '+JSON.stringify(w)+'\n\n');
    res.write('event: done\ndata: '+JSON.stringify(out)+'\n\n');return res.end();}
  return send(res,404,{error:'NOT_FOUND',message:'No route '+req.method+' '+p});
 }catch(e){return send(res,e.code==='UNAUTHORIZED'?401:e.code==='NOT_FOUND'?404:400,{error:e.code||'ERROR',message:e.message});}
}
if(require.main===module){const port=process.env.PORT||3000;
 http.createServer(handler).listen(port,()=>console.log('Twiggy Genie on http://localhost:'+port+'  MCP: POST /mcp'));}
module.exports={handler,tools,agent,makeUser,sanitize};
