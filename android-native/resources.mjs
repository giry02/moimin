// Native vector assets use the same licensed Lucide outlines as the web app.
import fs from 'node:fs';
import path from 'node:path';
import * as icons from 'lucide-react';
import { fileURLToPath } from 'node:url';
const cwd = path.dirname(fileURLToPath(import.meta.url));
const res = path.join(process.argv[2], 'drawable');
const assets = process.argv[3];
fs.mkdirSync(res,{recursive:true});
for (const name of 'House Compass Users MessageCircle CircleUserRound ArrowLeft ChevronRight ChevronDown CalendarDays CalendarPlus MapPin Search Bookmark Sparkles Plus LogOut Check Clock Share2 Bell Settings Map CalendarCheck Navigation SlidersHorizontal X UserRound Image MessageSquare Heart ArrowRight CircleCheck MapPinned ListFilter Send Eye EyeOff NotebookPen ClipboardList Star Menu Wallet ReceiptText TrainFront Car Footprints LocateFixed ArrowUpRight ChartNoAxesColumnIncreasing FolderOpen Smile MoreHorizontal Reply Copy Trash2 Flag AtSign Video RefreshCw Shield'.split(' ')) {
  const paths = icons[name].render({}).props.iconNode.map(([tag,n])=>{
    const {x,y,width:w,height:h,cx,cy,r}=n;
    if(tag==='path') {
      // SVG permits adjacent arc flags (e.g. 002). Android requires seven separate values.
      const d=n.d.replace(/([aA][\d.]+ [\d.]+ 0 )([01])([01])/g,'$1$2 $3 ');
      for(const segment of d.match(/[aA][^a-zA-Z]*/g)??[]){
        if((segment.match(/-?(?:\d*\.\d+|\d+)/g)??[]).length%7)throw Error('Invalid Android arc in '+name);
      }
      return d;
    }
    if(tag==='circle') return `M${+cx-r},${cy}a${r},${r} 0 1 0 ${2*r},0a${r},${r} 0 1 0 ${-2*r},0`;
    if(tag==='line') return `M${n.x1},${n.y1} L${n.x2},${n.y2}`;
    if(tag==='rect') {const k=+(n.rx||0);return `M${+x+k},${y}h${w-2*k}q${k},0 ${k},${k}v${h-2*k}q0,${k} ${-k},${k}h${2*k-w}q${-k},0 ${-k},${-k}v${2*k-h}q0,${-k} ${k},${-k}Z`;}
    if(tag==='polyline'||tag==='polygon')return 'M'+n.points+(tag==='polygon'?'Z':'');
    throw Error(tag+' '+name);
  });
  fs.writeFileSync(path.join(res,'ic_'+name.toLowerCase()+'.xml'), `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    ${paths.map(d=>`<path android:pathData="${d}" android:fillColor="#00000000" android:strokeWidth="1.9" android:strokeColor="#222222" android:strokeLineCap="round" android:strokeLineJoin="round"/>`).join('\n')}
  </vector>`);
}
fs.copyFileSync(path.join(cwd,'../node_modules/lucide-react/LICENSE'),path.join(assets,'lucide-license.txt'));
fs.cpSync(path.join(cwd,'../assets/semantic-search'), path.join(assets,'semantic-search'), {recursive:true});
