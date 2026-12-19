import { Icon } from "@/components/icons";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionaries";
import { buildNav } from "@/server/navigation";
import { getDb } from "@/server/db";
import { listMyTenants } from "@/server/data/tenants";
import { listClasses } from "@/server/services/classes";
import { canCreateClass, canCreateSession, canManageEnrollment } from "@/server/authz/live-class";
import type { Actor } from "@/server/authz/policy";
import styles from "./launcher.module.css";

const actions = {
  next: ["Somo lijalo","Next lesson","الدرس القادم","M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2"],
  centre: ["Markaz","Markaz","المركز","M3 21h18M5 18V9h14v9M3 9l9-6 9 6M9 18v-6m6 6v-6"],
  create: ["Ongeza darasa","New class","إضافة فصل","M12 4v16M4 12h16"],
  invite: ["Mialiko","Invitations","الدعوات","M2 5h20v14H2z M2 5l10 8 10-8"],
  roster: ["Wanachama","Members","الأعضاء","M3 5h18v14H3z M7 10h2m-2 4h2m4-4h4m-4 4h4"],
  students: ["Wanafunzi","Students","الطلاب","M14 21v-2a6 6 0 0 0-12 0v2 M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M18 7v8m-4-4h8"],
  lesson: ["Andaa somo","Plan lesson","إعداد درس","M3 4h18v14H3z M8 22l4-4 4 4M10 8l5 3-5 3z"],
  books: ["Pakia kitabu","Upload book","رفع كتاب","M18 15v6H4V3h10M18 13V3m-4 4 4-4 4 4M8 16h5"],
  schedule: ["Ratiba","Schedule","الجدول","M3 5h18v16H3z M3 10h18M7 3v4m10-4v4M8 15h3"],
  corrections: ["Masahihisho","Corrections","التصحيحات","M4 4h10M4 9h7M4 14h4M9 20l1-5L19 6l3 3-9 10z"],
  attendance: ["Mahudhurio","Attendance","الحضور","M5 4h14v17H5z M9 3h6v4H9z M8 14l3 3 5-6"],
  children: ["Watoto wangu","My children","أطفالي","M12 21 3 12C-2 5 7 0 12 6c5-6 14-1 9 6z"],
  add: ["Ongeza Markaz","New Markaz","إضافة مركز","M3 21V9l9-6 9 6v12z M12 10v8M8 14h8"],
  requests: ["Maombi","Requests","الطلبات","M3 5h18v15H3z M3 13h5l2 3h4l2-3h5"],
  capacity: ["Uwezo wa mfumo","Capacity","السعة","M3 18a10 10 0 1 1 18 0z M12 16l5-7"],
  grants: ["Ruhusa","Permissions","الصلاحيات","M12 2l9 4v6q0 6-9 10-9-4-9-10V6z M8 12l3 3 5-6"],
  review: ["Usimamizi wa Qur’ani","Manage Qur’an","إدارة القرآن","M3 3h18v18H3z M7 8h10M7 14l3 3 6-6"],
} as const;

type Target = { href:string; name:string };
type Key = keyof typeof actions;
export async function Launcher({actor,locale,dict,student,parent,studyClasses}:{studyClasses:Target[];actor:Actor;locale:Locale;dict:Dictionary;student:boolean;parent:boolean}) {
  const lang = {sw:0,en:1,ar:2}[locale];
  const nav = buildNav(actor,locale);
  const db = getDb();
  const tenants = await listMyTenants(db,actor);
  const areas = await Promise.all(tenants.filter(t=>t.roles.includes("TEACHER") || t.roles.includes("MARKAZ_ADMIN")).map(async t=>{
    const base = "/"+locale+"/markaz/"+t.id;
    const admin = canCreateClass(actor,t.id);
    const classes = (await listClasses(db,actor,t.id)).map(c=>{
      const ctx = {tenantId:t.id,teachers:c.teachers};
      return {href:base+"/classes/"+c.id,name:t.name+" · "+c.name,teach:canCreateSession(actor,ctx),enrol:canManageEnrollment(actor,ctx),active:c.status==="ACTIVE"};
    });
    return {...t,base,admin,classes};
  }));
  const classes = areas.flatMap(a=>a.classes);
  const tiles: {key:string;label:string;icon:React.ReactNode;targets:Target[]}[] = [];
  function add(key:Key,to:string|Target[]) {
    const targets = typeof to==="string"?[{href:to,name:""}]:to;
    if(targets.length) tiles.push({key,targets,label:actions[key][lang],icon:<svg width="30" height="30" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" fill="none" aria-hidden="true"><path d={actions[key][3]}/></svg>});
  }
  function standard(account:boolean) {
    for(const n of nav) {
      if(n.key==="home" || (n.key==="account")!==account) continue;
      const targets = tenants.filter(t=>buildNav(actor,locale,t.id).some(i=>i.key===n.key && i.href.startsWith("/"+locale+"/markaz/"+t.id))).map(t=>({name:t.name,href:buildNav(actor,locale,t.id).find(i=>i.key===n.key)!.href}));
      tiles.push({key:n.key,label:dict.nav.items[n.key],icon:<Icon name={n.key} size={31}/>,targets:targets.length?targets:[{name:"",href:n.href}]});
    }
  }
  standard(false);
  const admins = (suffix:string)=>areas.filter(a=>a.admin).map(a=>({name:a.name,href:a.base+suffix}));
  const links = (suffix:string,test:(c:typeof classes[number])=>boolean)=>classes.filter(test).map(c=>({name:c.name,href:c.href+suffix}));
  add("create",admins("/classes#new-class"));
  add("invite",admins("#join-links"));
  add("roster",admins("#roster"));
  add("students",links("#students",c=>c.enrol && c.active));
  add("lesson",links("#sessions",c=>c.teach && c.active));
  add("books",links("/materials",c=>c.teach && c.active));
  const schedules = [...links("#schedule",c=>c.teach && c.active), ...studyClasses];
  add("schedule",Array.from(new Map(schedules.map(t=>[t.href,t])).values()));
  if(student){
    add("corrections","/"+locale+"/account#my-corrections");
    add("attendance","#my-attendance");
    if (!nav.some(n=>n.key==="markaz")) add("centre","/"+locale+"/account#my-markaz");
    add("next","#next-class");
  }
  if(parent) add("children","#my-children");
  if(actor.isPlatformAdmin){
    const p="/"+locale+"/platform";
    add("add",p+"#create-markaz");
    add("requests",p+"#requests");
    add("capacity",p+"#capacity");
    add("grants",p+"#grants");
    add("review",p+"/quran");
  }
  standard(true);
  const sidebar = !areas.some(a=>a.roles.includes("TEACHER")) && (areas.length>0 || actor.isPlatformAdmin);
  const grid = <nav aria-label={dict.dashboard.quickLinksHeading} className={styles.grid}>
    {tiles.map(({key,label,icon,targets})=>{
      const body=<><span>{icon}</span>{label}</>;
      return targets.length===1?<a key={key} href={targets[0].href}>{body}</a>:
        <details key={key}><summary>{body}</summary>{targets.map(t=><a key={t.href} href={t.href}>{t.name}</a>)}</details>;
    })}
  </nav>;
  if (!sidebar) return grid;
  const recent = classes.filter(c=>c.active).slice(0,6);
  return <div className={styles.management}>{grid}<aside className={styles.side}>
    <h2>{recent.length ? dict.nav.items.classes : areas.length ? dict.nav.items.markaz : dict.nav.items.platform}</h2>
    {recent.length ? recent.map(c=><a key={c.href} href={c.href}>{c.name}</a>) : areas.length ? areas.map(a=><a key={a.base} href={a.base}>{a.name}</a>) : tiles.filter(t=>t.targets[0].href.includes("/platform")).map(t=><a key={t.key} href={t.targets[0].href}>{t.label}</a>)}
  </aside></div>;
}
