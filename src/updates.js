(()=>{
 const host=window.chrome?.webview;
 const currentVer=[3,3,2];
 const btn=byId("sr-check"),info=byId("sr-release"),install=byId("sr-install");
 const isNewer=tag=>{
  if(!/^v(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(tag))return false;
  const d=tag.slice(1).split(".").map((x,i)=>Number(x)-currentVer[i]).find(x=>x!==0);
  return d>0;
 };
 function showUpdateBadge(tag){
  if(byId("sr-update-badge"))return;
  const help=byId("sr-help");
  if(!help)return;
  const badge=document.createElement("button");
  badge.type="button";
  badge.id="sr-update-badge";
  badge.className="button primary";
  badge.textContent="发现新版本 "+tag;
  badge.title="点击查看更新详情并安装";
  badge.onclick=()=>{byId("sr-guide")?.showModal();btn.click();};
  help.before(badge);
 }
 if(host)host.addEventListener("message",e=>{
  if(typeof e.data!=="string"||!e.data.startsWith("update:"))return;
  const result=JSON.parse(e.data.slice(7));
  info.textContent=result.message;install.hidden=!result.install;
  const m=result.message?.match(/v\d+\.\d+\.\d+/);
  if(result.install&&m)showUpdateBadge(m[0]);
 });
 install.onclick=async()=>{install.hidden=true;await flushSession();host.postMessage("install")};
 btn.onclick=async()=>{
  install.hidden=true;info.textContent="正在检查…";
  if(host&&location.hostname==="editor.film-rebate.example"){host.postMessage("check");return}
  try{
   const res=await fetch("https://api.github.com/repos/evanlee666/film-rebate/releases/latest",{redirect:"error",credentials:"omit",cache:"no-store"});
   if(!res.ok)throw Error();
   const r=await res.json();
   if(!/^v(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(r.tag_name))throw Error();
   const newer=isNewer(r.tag_name);
   if(newer)showUpdateBadge(r.tag_name);
   info.textContent=(newer?"发现 "+r.tag_name+"\n"+r.body:"当前已是最新稳定版")+"\n网页版本仅支持检查，请通过宿主更新。";
  }catch{info.textContent="检查失败，可稍后重试。网页版本不支持安装。"}
 };
 // Quiet background update check after startup so users are notified automatically when a new release is out.
 setTimeout(async()=>{
  try{
   const res=await fetch("https://api.github.com/repos/evanlee666/film-rebate/releases/latest",{redirect:"error",credentials:"omit",cache:"no-store"});
   if(!res.ok)return;
   const r=await res.json();
   if(isNewer(r.tag_name))showUpdateBadge(r.tag_name);
  }catch{}
 },2500);
})();
