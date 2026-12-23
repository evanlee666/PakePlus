byId("sr-help").onclick=()=>byId("sr-guide").showModal();
(()=>{
 const host=window.chrome?.webview;
 if(!host)return;
 const post=s=>host.postMessage(s);
 let allow=false,canWrite=false,files=[],granted=new Set(),waiting,busy=false;
 const jobs=new Map(),tools=[],handlers=new Map();
 const panel=document.createElement('dialog');
 panel.id="sr-access";
 panel.innerHTML='<h2>银室 · MCP 本机授权</h2><p>仅授权下方选择的图片及指定的输出目录。连接的客户端可读取授权图片的低分辨率预览、编辑、同步和导出。客户端可能将预览转发给其模型。仅连接可信客户端。</p><input type="file" multiple id="sr-files" accept="image/*,.arw,.nef,.cr3,.dng,.raf"><label><input id="sr-picked" type="checkbox"> 同时授权当前照片条勾选的图片</label><p>本机输出目录（留空禁用导出）</p><input id="sr-dir" placeholder="选择或输入已有本地文件夹"><button class="button" id="sr-browse">浏览</button><p id="sr-note">未授权</p><button class="button" id="sr-enable">授权本次连接</button> <button class="button" id="sr-stop">撤销授权</button> <button class="button" id="sr-close">关闭</button>';
 const open=document.createElement("button");open.className="button";open.textContent="MCP";open.onclick=()=>panel.showModal();
 const check=(v,m="参数无效")=>{if(!v)throw Error(m)};
 const pending=msg=>new Promise((resolve,reject)=>{
   check(!waiting,"文件操作尚未完成");
   const timer=setTimeout(()=>{waiting=null;reject(Error("写入超时"))},30000);
   waiting=(ok,v)=>{clearTimeout(timer);waiting=null;ok?resolve(v):reject(Error("本地目录不可用或无写入权限"))};
   post(msg);
 });
 function connect(){
   document.body.append(panel);byId("sr-help").before(open);
   const note=byId("sr-note");
   byId("sr-browse").onclick=()=>post("browse");
   byId("sr-close").onclick=()=>panel.close();
   byId("sr-stop").onclick=()=>{
     allow=canWrite=false;files=[];granted.clear();jobs.clear();post("revoke");
     open.textContent="MCP";note.textContent="已撤销";byId("sr-files").value="";byId("sr-picked").checked=false;
   };
   byId("sr-enable").onclick=async()=>{
     if(busy||waiting){note.textContent="请等待任务完成";return}
     const chosen=byId("sr-picked").checked?importedPhotos.filter(x=>x.selected):[];
     const picks=Array.from(byId("sr-files").files);
     if(!chosen.length&&!picks.length){note.textContent="请先选择照片";return}
     allow=false;granted.clear();jobs.clear();
     try{
       const path=byId("sr-dir").value.trim();
       await pending("allow:"+path);
       files=picks.map(file=>({file,id:crypto.randomUUID()}));
       granted=new Set(chosen.map(x=>x.id));allow=true;canWrite=!!path;
       open.textContent="MCP ●";note.textContent="已授权 "+(files.length+chosen.length)+" 张 · "+(path?"允许导出":"只编辑");
       panel.close();
     }catch(e){note.textContent=e.message}
   };
   panel.showModal();
 }
 const num=(minimum,maximum)=>({type:"number",minimum,maximum}),str={type:"string",minLength:1,maxLength:100};
 const choice=(...values)=>({type:"string",enum:values});
 const ids={type:"array",items:str,minItems:1,maxItems:40,uniqueItems:true};
 function validate(v,s){
   if(s.type==="array"){
    check(Array.isArray(v)&&v.length>=s.minItems&&v.length<=s.maxItems&&new Set(v).size===v.length);
    v.forEach(x=>validate(x,s.items));
   }else if(s.type==="object"){
    check(v&&typeof v==="object"&&!Array.isArray(v));
    for(const k of s.required)check(Object.hasOwn(v,k),"缺少 "+k);
    for(const [k,x] of Object.entries(v)){check(Object.hasOwn(s.properties,k),"不支持该参数");validate(x,s.properties[k])}
   }else if(s.type==="string")check(typeof v==="string"&&(s.enum?s.enum.includes(v):v.length>=1&&v.length<=100));
   else check(Number.isFinite(v)&&v>=s.minimum&&v<=s.maximum&&(s.type!=="integer"||Number.isInteger(v)));
 }
 function tool(name,description,properties,required,fn){
   tools.push({name,description,inputSchema:{type:"object",properties,required,additionalProperties:false}});
   handlers.set(name,fn);
 }
 const list=()=>importedPhotos.filter(x=>granted.has(x.id));
 function current(){check(allow&&activePhoto&&granted.has(activePhoto.id),"请先选择已授权的照片");return activePhoto}
 function entries(a){
   const photos=list().filter(x=>a.ids.includes(x.id));check(photos.length===a.ids.length,"存在未授权的照片");return photos;
 }
 function status(){
   const item=list().find(x=>x===activePhoto);
   return {authorized:allow,exportEnabled:canWrite,inputs:allow?files.map(x=>x.id):[],photos:allow?list().map(x=>({id:x.id,sequence:x.sequence})):[],current:allow&&item?{id:item.id,settings:Darkroom.read(),format:activeFormat,frame:frameNumbers[gateKey]}:null};
 }
 tool("status","授权状态、待导入 ID、已授权照片、当前参数",{},[],status);
 tool("films","离线胶卷 ID、全名与类别",{},[],()=>FilmData.map(({id,name,group})=>({id,name,group:["彩色负片","反转片","电影负片","黑白"][group]})));
 tool("import_photos","按授权时选择的顺序导入输入 ID，返回任务 ID",{ids},["ids"],a=>{
   const batch=files.filter(f=>a.ids.includes(f.id));check(batch.length===a.ids.length,"无效输入 ID");
   return task(async j=>{
     await importFiles(batch.map(f=>f.file));
     check(allow);
     for(const e of importedPhotos)if(batch.some(f=>f.file===e.file))granted.add(e.id);
     files=files.filter(f=>!batch.includes(f));j.result=status().photos;
   })
 });
 tool("select_photo","按照片 ID 选择",{id:str},["id"],async a=>{
   const p=entries({ids:[a.id]})[0];await selectPhoto([p]);check(activePhoto===p,"无法解码");return status().current;
 });
 tool("grade","曝光为 EV，其余为归一化数值。stockId 取 films 中的 ID，off 关闭。",{exposure:num(-5,5),contrast:num(-1,1),temp:num(-1,1),tint:num(-1,1),saturation:num(-1,1),stockId:choice("off",...FilmData.map(x=>x.id)),amount:num(0,1),grain:num(0,1),halation:num(0,1),radius:num(0,1),paper:{type:"integer",minimum:0,maximum:2}},[],a=>{
   current();check(Object.keys(a).length);
   if(Darkroom.read().real)check(!["stockId","grain","halation","paper","amount","radius"].some(k=>k in a),"请先切换数码模式");
   if(a.stockId){a.look=0;if(a.stockId==="off")a.stockId=""}
   Darkroom.change(a);commitHistory();return status().current;
 });
 tool("mode","digital 数码、color 彩负、mono 黑白负片、positive 正片",{kind:choice("digital","color","mono","positive")},["kind"],a=>{
   current();showWorkspace("develop");Darkroom.setScan(a.kind!=="digital");
   if(a.kind!=="digital"&&Darkroom.read().real.kind!==a.kind){
    const el=byId("sr-type");el.value=["positive","color","mono"].indexOf(a.kind);el.dispatchEvent(new Event("change"));
   }
   commitHistory();return status().current;
 });
 tool("scan","负片自动取样、指定归一化矩形或点选灰点，亦可单独调冲印参数",{sample:choice("auto","rect"),preset:choice("auto","c41","fuji","ecn2","neutral"),x:num(0,1),y:num(0,1),right:num(0,1),bottom:num(0,1),grayX:num(0,1),grayY:num(0,1),black:num(-.2,.45),white:num(.3,3.5),red:num(-1,1),blue:num(-1,1),shadowR:num(-1,1),shadowB:num(-1,1),highR:num(-1,1),highB:num(-1,1),gain:num(-3,3)},[],async a=>{
   current();check(Darkroom.read().real,"需真实胶片模式");
   const {sample,preset,x,y,right,bottom,grayX,grayY,...rest}=a;
   if(sample==="rect")check(right>x&&bottom>y);else check([x,y,right,bottom].every(v=>v===undefined));
   if(grayX!==undefined||grayY!==undefined)check(grayX!==undefined&&grayY!==undefined);
   if(photo&&Develop.needsUnclipped(photo))await Develop.ensureUnclipped(photo);
   if(sample)check(Darkroom.calibrate(sample==="rect"?[x,y,right,bottom]:null,{preset}),"请重新选择片基");
   if(grayX!==undefined)check(Darkroom.pickGray(grayX,grayY),"灰点校准失败");
   if(Object.keys(rest).length)Darkroom.change({real:{...Darkroom.read().real,...rest}});commitHistory();return status().current;
 });
 tool("border","边框类型及帧号",{format:choice("135","120","instant"),frame:{type:"integer",minimum:1,maximum:9999}},["format"],a=>{
   current();showWorkspace("border");switchFormat(a.format);updateControls();
   if(a.frame){frame.value=a.frame;frame.dispatchEvent(new Event("input",{bubbles:true}));frame.dispatchEvent(new Event("change",{bubbles:true}))}
   commitHistory();return status().current;
 });
 tool("sync","同步当前照片调色或同卷校准到已授权照片",{ids,scope:choice("grade","roll")},["ids","scope"],a=>{
   current();const to=entries(a).filter(p=>p!==activePhoto);check(to.length);
   if(a.scope==="roll"){check(Darkroom.read().real);Darkroom.shareRoll(to)}
   else{
     const prev=importedPhotos.map(e=>e.selected);
     try{importedPhotos.forEach(e=>e.selected=to.includes(e));Darkroom.updateSelection();byId("dr-sync").click()}
     finally{importedPhotos.forEach((e,i)=>e.selected=prev[i]);updatePhotoQueue();commitHistory()}
   }
   return {count:to.length};
 });
 const b64=async blob=>new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result.split(",")[1]);reader.onerror=no;reader.readAsDataURL(blob)});
 tool("preview","当前照片调色后的 JPEG 预览，长边不超过 960",{},[],async()=>{
   current();const c=await Develop.process(photo,activePhoto.develop,{edge:960});
   check(allow);return {image:c.toDataURL("image/jpeg",.88).split(",")[1]};
 });
 function task(fn){
   const jobId=crypto.randomUUID(),job={jobId,state:"running",result:[]};
   jobs.set(jobId,job);busy=true;document.querySelector("main").inert=true;
   Promise.resolve().then(()=>fn(job)).then(()=>job.state="done",()=>{job.state="failed";job.error="处理失败，请检查授权、图片及输出目录"}).finally(()=>{busy=false;document.querySelector("main").inert=false});
   return {jobId};
 }
 tool("job","查询导入、拼图、批量导出进度与文件名",{jobId:str},["jobId"],a=>{check(jobs.has(a.jobId),"任务不存在");return jobs.get(a.jobId)});
 async function write(blob,format){
   check(allow&&canWrite&&blob?.size,"未允许写入");await pending("begin:"+format);
   for(let p=0;p<blob.size;p+=524288){check(allow);await pending("data:"+await b64(blob.slice(p,p+524288)))}
   return pending("finish");
 }
 tool("export_photos","按照片条顺序导出至用户指定目录。develop + tiff 保留 16 位。",{ids,format:choice("jpg","png","tiff"),content:choice("develop","border")},["ids","format","content"],a=>{
   const items=entries(a);check(canWrite,"未授权目录");
   return task(async j=>{
     const canvas=document.createElement("canvas");j.total=items.length;
     for(const item of items){
       check(allow&&granted.has(item.id));
       const blob=await exportOne(canvas,item,a.format,a.content==="develop",{checkpoint:async t=>{check(allow);j.progress=t}},j.result.length+1,j.total);
       j.result.push(await write(blob,a.format));
     }
   })
 });
 tool("collage","用已授权照片创建胶片或拍立得拼图并导出 JPG",{ids,mode:choice("film","instant")},["ids","mode"],a=>{
   const items=entries(a);check(canWrite);current();
   return task(async j=>{
     const old=collage;
     try{
       const temp=collage=makeCollage(items);temp.mode=a.mode;
       await loadCollageImages(temp,{checkpoint:async t=>{check(allow);j.progress=t}});
       check(temp===collage&&temp.cards.every(c=>!collagePhoto(c.file).failed));
       const canvas=document.createElement("canvas");renderCollage(canvas,2400);
       j.result.push(await write(await encodeCanvas(canvas,"jpg"),"jpg"));
     }finally{collage=old}
   });
 });
 let executing=false;
 async function rpc(line){
   let id=null;
   const send=obj=>post("rpc:"+JSON.stringify({jsonrpc:"2.0",id,...obj}));
   const failure=(code,message)=>send({error:{code,message}});
   try{
     const req=JSON.parse(line);
     if(!req||req.jsonrpc!=="2.0"||typeof req.method!=="string")return failure(-32600,"Invalid Request");
     if(req.id===undefined)return;
     id=req.id;
     const p=req.params||{};
     if(req.method==="initialize")return send({result:{protocolVersion:["2024-11-05","2025-03-26","2025-06-18","2025-11-25","2026-07-28"].includes(p.protocolVersion)?p.protocolVersion:"2025-11-25",capabilities:{tools:{}},serverInfo:{name:"silverroom",title:"银室 · Silverroom",version:"3.3.2"}}});
     if(req.method==="ping")return send({result:{}});
     if(req.method==="tools/list")return send({result:{tools}});
     if(req.method!=="tools/call")return failure(-32601,"Method not found");
     const def=tools.find(t=>t.name===p.name);
     if(!def)return failure(-32602,"Unknown tool");
     const args=p.arguments??{};
     try{validate(args,def.inputSchema)}catch(e){return failure(-32602,e.message)}
     const readOnly=["status","films","job"].includes(p.name);
     if(!readOnly){
       check(allow,"请先在银室 MCP 窗口授权");
       check(!busy&&!executing&&!loadingPhoto&&!switchingProject&&!replayingHistory&&!document.querySelector("dialog[open]"),"正在处理或等待界面确认");
       executing=true;
     }
     try{
       const v=await handlers.get(p.name)(args);
       if(!readOnly)check(allow);
       send({result:{content:[v?.image?{type:"image",data:v.image,mimeType:"image/jpeg"}:{type:"text",text:JSON.stringify(v)}]}});
     }finally{if(!readOnly)executing=false}
   }catch(e){
     if(e instanceof SyntaxError)return failure(-32700,"Parse error");
     send({result:{isError:true,content:[{type:"text",text:/^[\u4e00-\u9fff]/.test(e.message)?e.message:"操作失败，请检查当前照片或授权"}]}});
   }
 }
 host.addEventListener("message",e=>{
   const m=e.data;if(typeof m!=="string")return;
   if(m==="connect")connect();
   else if(m.startsWith("rpc:"))rpc(m.slice(4));
   else if(m.startsWith("path:"))byId("sr-dir").value=m.slice(5);
   else if(m==="failed"||m.startsWith("ok:"))waiting?.(m!=="failed",m.slice(3));
 });
})();



